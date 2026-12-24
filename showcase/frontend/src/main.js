// 状态机与组装：landing / stage(camera|photo|video)
// 感知全部在浏览器本地（MediaPipe Tasks JS），服务器只是静态托管 + 模型分发。
import { Avatar } from "./avatar.js?v=23";
import { MeshOverlay } from "./mesh.js?v=23";
import { Readout, GROUPS_A, GROUPS_B } from "./readout.js?v=23";
import { SourceInput } from "./input.js?v=23";
import { poseMetrics, handMetrics } from "./metrics.js?v=23";
import { ensureEntry, ensureModel, blobToBuffer, fetchManifest, modelKind } from "./modelstore.js?v=23";
import * as perception from "./perception.js?v=23";
import { GazeTracker } from "./gaze.js?v=23";
import { createBenchmarkPanel } from "./benchmark.js?v=23";
import { createAdapter } from "./adapters/registry.js?v=23";
import { blendshapeScores, hasOutput, neutralHeadEuler, normalizeBlendshapes } from "./adapters/adapter.js?v=23";
import { processVideo } from "./video/pipeline.js?v=23";
import { EmotionRuntime } from "./emotion/runtime.js?v=23";
import { EmotionUI } from "./emotion/ui.js?v=23";

const $ = (id) => document.getElementById(id);
const els = {
  statusText: $("status-text"),
  fps: $("fps"),
  stopBtn: $("stop-btn"),
  dropzone: $("dropzone"),
  fileInput: $("file-input"),
  btnCamera: $("btn-camera"),
  btnBrowse: $("btn-browse"),
  btnSecondary: $("btn-secondary"),
  sourceView: $("source-view"),
  sourceBox: $("source-box"),
  sourceImage: $("source-image"),
  sourceVideo: $("source-video"),
  meshCanvas: $("mesh-canvas"),
  nofaceBadge: $("noface-badge"),
  renderIdle: $("render-idle"),
  modelSelect: $("model-select"),
  faceModeSelect: $("face-mode-select"),
  avatarSelect: $("avatar-select"),
  avatarProgress: $("avatar-progress"),
  avatarProgressText: $("avatar-progress-text"),
  avatarProgressBar: $("avatar-progress-bar"),
  avatarError: $("avatar-error"),
  meshToggle: $("mesh-toggle"),
  stripTitle: $("strip-title"),
  stripTag: $("strip-tag"),
  polaroidRow: $("polaroid-row"),
  readoutEl: $("readout"),
  emotionReadoutEl: $("emotion-readout"),
  emotionOverlay: $("emotion-overlay"),
  emotionDebug: $("emotion-debug"),
  auDebug: $("au-debug"),
  auIntensityBody: $("au-intensity-body"),
  auPresenceBody: $("au-presence-body"),
  auStats: $("au-stats"),
  gazeDebug: $("gaze-debug"),
  expressionDebug: $("expression-debug"),
  overlay: $("overlay"),
  overlayText: $("overlay-text"),
  overlayBtn: $("overlay-btn"),
  benchScope: $("bench-scope"),
};

let state = "landing"; // landing | camera | photo | video
let camRunning = false;
let lastFacePresentAt = 0;
let frameCount = 0;
let videoFrames = []; // video 模式：本地批处理的逐帧结果
let videoEmotionFrames = []; // 每 250 ms 的情感样本，独立于 52 维表情
let ready = false;    // 推理引擎 + 模型就绪前，三个输入按钮全部拦截

// 感知实例（boot 时创建；切模型时重建）
let activeAdapter = null;
let activeModelName = "face_landmarker";
let availableModels = [];
let videoAbort = null;
let videoRunId = 0;
let photoRunId = 0;
let processing = false;
let cameraBusy = false;
let cameraLoopActive = false;
let modelSwitching = false;

// B 模式 body 状态；实验性，仅手动启用。
let poseLmVideo = null;
let poseLmImage = null;
let handLmVideo = null;
let handLmImage = null;
let fullBodyReady = false;
let fullBodyLoading = null;
let modeLoading = false;
let lastPose = null;
let lastHands = null;
let bodyFrame = 0;
let lastBodyTiming = { poseMs: 0, handMs: 0, totalMs: 0 };
let lastGaze = null;
const gazeTracker = new GazeTracker();
const gazeStats = { samples: [], fallbacks: 0, headNone: 0, skips: 0, p50Ms: null, p95Ms: null };
if (typeof window !== "undefined") window.__gazeStats = gazeStats;
const expressionDiag = {
  model: null, landmarks: 0, blendshapeLen: 0, blendshapeNonzero: 0,
  hasBlendshapes: false, hasOutput: false, lastMapping: false,
  setBlendshapesError: null, avatarReady: false,
};
if (typeof window !== "undefined") window.__expressionDiag = expressionDiag;

function recordGaze(gaze, ms) {
  if (Number.isFinite(ms)) {
    gazeStats.samples.push(ms);
    if (gazeStats.samples.length > 200) gazeStats.samples.shift();
    const sorted = [...gazeStats.samples].sort((a, b) => a - b);
    gazeStats.p50Ms = sorted[Math.floor(sorted.length * 0.5)];
    gazeStats.p95Ms = sorted[Math.floor(sorted.length * 0.95)];
  }
  if (!gaze?.valid) gazeStats.fallbacks++;
  else if (gaze.headCompensation === "none") gazeStats.headNone++;
  if (gaze?.meta?.skipped || gaze?.skipped) gazeStats.skips++;
}

// 皮套人：manifest 条目 + 懒加载（首次需要时才下载/解析）
const FALLBACK_AVATAR = {
  name: "vrm-girl",
  kind: "avatar",
  label: "少女（默认）",
  url: "assets/three-vrm-girl.vrm",
  version: "1.0.0",
  default: true,
};
let avatarEntries = [];
let activeAvatarName = FALLBACK_AVATAR.name;
let loadedAvatarName = null;
let avatarLoadingPromise = null;
let manifestCache = null;
let benchActive = false;
let bench = null;

// 版本：A 面部（当前）；B 全身（二期，按钮置灰）
const MODE_VIEWS = { a: ["head"], b: ["head", "half", "full"] };
let mode = "a";
let faceMode = "preset"; // preset | custom

const input = new SourceInput({ box: els.sourceBox, image: els.sourceImage, video: els.sourceVideo });
const mesh = new MeshOverlay(els.meshCanvas);
const readout = new Readout(els.readoutEl);
const emotionUI = new EmotionUI({
  overlay: els.emotionOverlay,
  readout: els.emotionReadoutEl,
  auDebug: els.auDebug,
  auIntensityBody: els.auIntensityBody,
  auPresenceBody: els.auPresenceBody,
  stats: els.auStats,
  debug: els.emotionDebug,
});
const emotionRuntime = new EmotionRuntime({
  onStatus: (status, message) => {
    if (status === "loading") emotionUI.setLoading();
    else if (status === "disabled") emotionUI.setDisabled(message);
    else if (status === "error") emotionUI.setUnavailable(message);
    else if (status === "ready") emotionUI.setStats(emotionRuntime.stats);
  },
});
window.__emotionRuntime = emotionRuntime;
window.__emotionUI = emotionUI;
let avatar = null;

/* ---------------- 工具 ---------------- */
function setStatus(text) {
  els.statusText.textContent = text;
  els.statusText.title = text;
}

function showOverlay(text, withRetry) {
  els.overlayText.textContent = text;
  els.overlayBtn.hidden = !withRetry;
  els.overlay.hidden = false;
}

/* ---------------- 皮套人：manifest 下拉 + 懒加载 + 进度 ---------------- */

function entryLabel(entry) {
  return entry.label || entry.name;
}

function setAvatarProgress(pct, text) {
  if (!text) {
    els.avatarProgress.hidden = true;
    return;
  }
  els.avatarProgress.hidden = false;
  els.avatarProgressText.textContent = text;
  els.avatarProgressBar.classList.toggle("indeterminate", pct == null);
  els.avatarProgressBar.style.transform = pct == null ? "" : `scaleX(${Math.max(0, Math.min(100, pct)) / 100})`;
}

function setAvatarError(text) {
  els.avatarError.textContent = text || "";
  els.avatarError.hidden = !text;
}

function syncModeUi() {
  document.querySelectorAll(".mode-btn").forEach((btn) => {
    const active = btn.dataset.mode === mode;
    btn.classList.toggle("active", active);
    btn.setAttribute("aria-pressed", active ? "true" : "false");
  });
  const views = MODE_VIEWS[mode];
  const saved = localStorage.getItem(mode === "b" ? "dash.view.body" : "dash.view");
  const view = views.includes(saved) ? saved : (mode === "b" ? "half" : "head");
  document.querySelectorAll(".view-btn").forEach((btn) => {
    const visible = views.includes(btn.dataset.view);
    btn.hidden = !visible;
    btn.classList.toggle("active", visible && btn.dataset.view === view);
  });
  avatar?.setView(view);
  if (els.benchScope) {
    els.benchScope.textContent = mode === "b"
      ? "A 模式 benchmark（face-only；B 模式 pose/hand 不计入结果）"
      : "A 模式 benchmark · face + avatar";
  }
}

// 全身模型只在 B 模式首次启用时加载；失败只降级 B，不影响 face。
async function ensureFullBodyModels() {
  if (fullBodyReady) return true;
  if (fullBodyLoading) return fullBodyLoading;
  fullBodyLoading = (async () => {
    setStatus("正在加载全身模型…");
    const [pose, hand] = await Promise.all([
      ensureModel("pose_landmarker_lite"),
      ensureModel("hand_landmarker"),
    ]);
    const poseBuf = await blobToBuffer(pose.blob);
    const handBuf = await blobToBuffer(hand.blob);
    const created = [];
    try {
      const pv = await perception.createPoseLandmarker(poseBuf, "VIDEO");
      created.push(pv);
      const pi = await perception.createPoseLandmarker(poseBuf, "IMAGE");
      created.push(pi);
      const hv = await perception.createHandLandmarker(handBuf, "VIDEO");
      created.push(hv);
      const hi = await perception.createHandLandmarker(handBuf, "IMAGE");
      created.push(hi);
      poseLmVideo = pv;
      poseLmImage = pi;
      handLmVideo = hv;
      handLmImage = hi;
      fullBodyReady = true;
      return true;
    } catch (error) {
      for (const detector of created) {
        try { detector.close(); } catch {}
      }
      throw error;
    }
  })();
  try {
    return await fullBodyLoading;
  } catch (error) {
    fullBodyReady = false;
    poseLmVideo = poseLmImage = handLmVideo = handLmImage = null;
    setStatus(`全身模型加载失败，继续仅面部：${error.message || error}`);
    return false;
  } finally {
    fullBodyLoading = null;
  }
}

async function setMode(next) {
  if (modeLoading || (next !== "a" && next !== "b") || next === mode) return;
  if (processing) {
    setStatus("视频处理中，暂不能切换模式");
    return;
  }
  modeLoading = true;
  document.querySelectorAll(".mode-btn").forEach((btn) => { btn.disabled = true; });
  try {
    if (next === "b" && !(await ensureFullBodyModels())) {
      syncModeUi();
      return;
    }
    mode = next;
    lastPose = null;
    lastHands = null;
    bodyFrame = 0;
    avatar?.setPose(null, null);
    avatar?.setHands({ left: null, right: null });
    readout.rebuild(mode === "b" ? GROUPS_B : GROUPS_A);
    syncModeUi();
    // 实验性 B 模式不持久化：每次打开默认 A，避免低帧率模式自动进入。
    setStatus(mode === "b" ? "全体识别 · 全身模式（实验）" : "仅面部识别 · 面部模式");
  } finally {
    modeLoading = false;
    document.querySelectorAll(".mode-btn").forEach((btn) => { btn.disabled = false; });
  }
}


// 拉 manifest，填充两个下拉；旧条目没有 kind 时按感知模型处理
async function refreshModels(manifest) {
  try {
    manifest = manifest || await fetchManifest();
    manifestCache = manifest;
  } catch {
    manifest = { models: [FALLBACK_AVATAR] };
    manifestCache = manifest;
    setAvatarError("manifest 读取失败，皮套人使用内置默认条目");
  }

  const perceptions = manifest.models.filter((m) => modelKind(m) === "perception");
  availableModels = perceptions;
  els.modelSelect.innerHTML = "";
  for (const m of perceptions) {
    const opt = document.createElement("option");
    opt.value = m.name;
    opt.textContent = m.name === "face_landmarker" ? "mediapipe-task" : m.name;
    opt.selected = m.name === activeModelName;
    els.modelSelect.appendChild(opt);
  }
  if (!perceptions.length) els.modelSelect.innerHTML = "<option>manifest 读取失败</option>";
  els.modelSelect.disabled = perceptions.length < 2;

  avatarEntries = manifest.models.filter((m) => modelKind(m) === "avatar");
  if (!avatarEntries.length) avatarEntries = [FALLBACK_AVATAR];
  const saved = localStorage.getItem("dash.avatar");
  const fallback = avatarEntries.find((e) => e.default) || avatarEntries[0];
  activeAvatarName = avatarEntries.some((e) => e.name === saved) ? saved : fallback.name;

  els.avatarSelect.innerHTML = "";
  for (const entry of avatarEntries) {
    const opt = document.createElement("option");
    opt.value = entry.name;
    opt.textContent = entryLabel(entry);
    opt.selected = entry.name === activeAvatarName;
    els.avatarSelect.appendChild(opt);
  }
  els.avatarSelect.disabled = avatarEntries.length < 2;
}

// 真正需要驱动/显示皮套人时再加载；并发调用共享同一个 Promise
async function ensureAvatarLoaded() {
  if (avatar && avatar.ready && loadedAvatarName === activeAvatarName) return true;
  if (avatarLoadingPromise) return avatarLoadingPromise;

  const entry = avatarEntries.find((e) => e.name === activeAvatarName) || FALLBACK_AVATAR;
  els.avatarSelect.disabled = true;
  avatarLoadingPromise = (async () => {
    setAvatarError("");
    try {
      const { blob, fromCache } = await ensureEntry(entry, (recv, total) => {
        const pct = total ? Math.round((recv / total) * 100) : null;
        const size = `${(recv / 1048576).toFixed(1)}${total ? ` / ${(total / 1048576).toFixed(1)}` : ""} MB`;
        const text = pct == null ? `下载皮套人 ${size}` : `下载皮套人 ${pct}% · ${size}`;
        setAvatarProgress(pct, text);
        setStatus(text);
      });
      setAvatarProgress(null, "解析皮套人模型…");
      setStatus("解析皮套人模型…");
      await avatar.loadFromBlob(blob);
      loadedAvatarName = entry.name;
      els.renderIdle.hidden = true;
      setAvatarProgress(null, null);
      setStatus(`皮套人就绪：${entryLabel(entry)}${fromCache ? "（本地缓存）" : ""}`);
      return true;
    } catch (e) {
      const raw = String(e.message || e);
      const msg = /Failed to fetch|NetworkError|Load failed/i.test(raw)
        ? `网络错误，未能下载 ${entryLabel(entry)}`
        : raw;
      setAvatarProgress(null, null);
      setAvatarError(`皮套人加载失败：${msg}（继续使用当前模型）`);
      setStatus(`皮套人加载失败：${msg}`);
      return false;
    } finally {
      avatarLoadingPromise = null;
      els.avatarSelect.disabled = avatarEntries.length < 2;
    }
  })();
  return avatarLoadingPromise;
}

async function onAvatarChange() {
  const next = els.avatarSelect.value;
  if (next === activeAvatarName && avatar.ready) return;
  const prev = activeAvatarName;
  activeAvatarName = next;
  els.avatarSelect.disabled = true;
  const ok = await ensureAvatarLoaded();
  if (ok) {
    localStorage.setItem("dash.avatar", next);
  } else {
    activeAvatarName = prev;
    els.avatarSelect.value = prev;
  }
  els.avatarSelect.disabled = avatarEntries.length < 2;
}

function setBusy(busy) {
  els.btnCamera.disabled = busy;
  els.btnBrowse.disabled = busy;
  els.btnSecondary.disabled = busy;
  els.fileInput.disabled = busy;
  els.modelSelect.disabled = busy || availableModels.length < 2;
}

async function closeAdapter(adapter) {
  try {
    await adapter?.close();
  } catch {}
}

async function initAdapter(entry, options) {
  const adapter = await createAdapter(entry);
  try {
    const result = await adapter.init(options);
    return { adapter, result };
  } catch (error) {
    await closeAdapter(adapter);
    throw error;
  }
}

function mediaPipeEntry(models) {
  return models.find((m) => m.kind === "mediapipe-task" || m.name === "face_landmarker");
}

async function initDefaultAdapter(manifest, options) {
  const models = (manifest.models || []).filter((m) => modelKind(m) === "perception");
  const preferred = models.find((m) => m.default) || models[0];
  if (!preferred) throw new Error("manifest 中没有模型");
  try {
    return { entry: preferred, fallback: false, ...(await initAdapter(preferred, options)) };
  } catch (error) {
    const fallback = mediaPipeEntry(models);
    if (!fallback || fallback === preferred) throw error;
    return { entry: fallback, fallback: true, ...(await initAdapter(fallback, options)) };
  }
}

function resetOutputState() {
  videoFrames = [];
  videoEmotionFrames = [];
  mesh.clear();
  readout.reset();
  emotionRuntime.reset();
  emotionUI.reset();
  gazeTracker.reset();
  lastGaze = null;
  if (els.gazeDebug) {
    els.gazeDebug.hidden = true;
    els.gazeDebug.textContent = "";
  }
  if (els.expressionDebug) {
    els.expressionDebug.hidden = true;
    els.expressionDebug.textContent = "";
  }
  avatar?.resetPose();
}

function flatLandmarks(lm) {
  if (!lm) return null;
  if (Array.isArray(lm[0])) return lm.flat(); // photo API 时代的嵌套数组
  if (typeof lm[0] === "object" && lm[0] !== null && "x" in lm[0]) {
    const out = new Array(lm.length * 3);
    for (let i = 0; i < lm.length; i++) {
      out[i * 3] = lm[i].x;
      out[i * 3 + 1] = lm[i].y;
      out[i * 3 + 2] = lm[i].z;
    }
    return out;
  }
  return lm; // 已是 flat
}

function resetGazeForNoFace() {
  gazeTracker.reset();
  lastGaze = null;
  if (typeof window !== "undefined") window.__lastGaze = null;
  if (els.gazeDebug) {
    els.gazeDebug.hidden = true;
    els.gazeDebug.textContent = "";
  }
}

function resetExpressionForNoFace() {
  expressionDiag.landmarks = 0;
  expressionDiag.blendshapeLen = 0;
  expressionDiag.blendshapeNonzero = 0;
  expressionDiag.hasBlendshapes = false;
  expressionDiag.hasOutput = false;
  expressionDiag.lastMapping = !!avatar?.lastMapping;
  expressionDiag.setBlendshapesError = avatar?.lastBlendshapeError || null;
  if (els.expressionDebug) {
    els.expressionDebug.hidden = true;
    els.expressionDebug.textContent = "";
  }
}

function updateGaze(landmarks, force = false, head = {}) {
  if (!landmarks) {
    resetGazeForNoFace();
    gazeStats.fallbacks++;
    return null;
  }
  const t0 = performance.now();
  lastGaze = gazeTracker.update(landmarks, {
    headMatrix: head.headMatrix,
    headEuler: head.headEuler,
  });
  recordGaze(lastGaze, performance.now() - t0);
  return lastGaze;
}

function gazeScores(gaze) {
  if (!gaze?.valid) return {};
  return {
    gazeYaw: gaze.camera?.yawDeg ?? gaze.yawDeg,
    gazePitch: gaze.camera?.pitchDeg ?? gaze.pitchDeg,
    gazeCameraYaw: gaze.camera?.yawDeg ?? gaze.yawDeg,
    gazeCameraPitch: gaze.camera?.pitchDeg ?? gaze.pitchDeg,
    gazeHeadYaw: gaze.headLocal?.yawDeg ?? gaze.yawDeg,
    gazeHeadPitch: gaze.headLocal?.pitchDeg ?? gaze.pitchDeg,
  };
}

function updateGazeDebug(gaze, mirror = false) {
  if (!els.gazeDebug) return;
  if (!gaze?.valid) {
    els.gazeDebug.hidden = true;
    return;
  }
  const camera = gaze.camera || { yawDeg: gaze.yawDeg, pitchDeg: gaze.pitchDeg };
  const head = gaze.headLocal || camera;
  const rawCamera = gaze.raw?.camera || camera;
  const rawHead = gaze.raw?.headLocal || head;
  const fmt = (v) => Number.isFinite(v) ? v.toFixed(1) : "—";
  const fmtOrigin = (v) => Number.isFinite(v) ? v.toFixed(3) : "—";
  const ellipse = gaze.meta?.ellipseLimited;
  const limitText = ellipse ? `ellipse ${ellipse.camera ? "C" : "-"}${ellipse.headLocal ? "H" : "-"}` : "ellipse -";
  const skip = gaze.meta?.skipReason || gaze.meta?.skipped && "skipped" || "none";
  els.gazeDebug.textContent = `origin ${fmtOrigin(gaze.origin?.x)},${fmtOrigin(gaze.origin?.y)} · camera ${fmt(camera.yawDeg)}/${fmt(camera.pitchDeg)} (raw ${fmt(rawCamera.yawDeg)}/${fmt(rawCamera.pitchDeg)}) · headLocal ${fmt(head.yawDeg)}/${fmt(head.pitchDeg)} (raw ${fmt(rawHead.yawDeg)}/${fmt(rawHead.pitchDeg)}) · ${gaze.headCompensation || "none"} · ${limitText} · skip ${skip}${mirror ? " · mirror" : ""}`;
  els.gazeDebug.hidden = false;
}

function bodyExtras(frame) {
  const extras = {};
  if (frame?.poseImage) Object.assign(extras, poseMetrics(frame.poseImage) || {});
  const left = handMetrics(frame?.hands?.left);
  const right = handMetrics(frame?.hands?.right);
  if (left) {
    extras.indexCurlL = left.indexCurl;
    extras.fistL = left.fist;
  }
  if (right) {
    extras.indexCurlR = right.indexCurl;
    extras.fistR = right.fist;
  }
  return extras;
}

function updateExpressionDiag(frame, rawBlendshapes, hasBlendshapes, facePresent, landmarkCount) {
  const bs = Array.isArray(rawBlendshapes) ? rawBlendshapes : [];
  expressionDiag.model = activeModelName;
  expressionDiag.landmarks = landmarkCount;
  expressionDiag.blendshapeLen = bs.length;
  expressionDiag.blendshapeNonzero = bs.filter((x) => Number(x?.score) > 1e-4).length;
  expressionDiag.hasBlendshapes = hasBlendshapes;
  expressionDiag.hasOutput = facePresent;
  expressionDiag.lastMapping = !!avatar?.lastMapping;
  expressionDiag.avatarReady = !!avatar?.ready;
  expressionDiag.setBlendshapesError = avatar?.lastBlendshapeError || null;
  if (!els.expressionDebug) return;
  if (!landmarkCount && !facePresent) {
    els.expressionDebug.hidden = true;
    els.expressionDebug.textContent = "";
    return;
  }
  const fmt = (v) => v == null ? "—" : String(v);
  els.expressionDebug.textContent = `表情 ${fmt(activeModelName)} · land ${landmarkCount} · blendshape ${bs.length}/${expressionDiag.blendshapeNonzero} · hasBs ${hasBlendshapes} · out ${facePresent} · map ${expressionDiag.lastMapping}${expressionDiag.setBlendshapesError ? ` · err ${expressionDiag.setBlendshapesError}` : ""}`;
  els.expressionDebug.hidden = false;
}

function applyFrame(frame, { advanceReadout = true, mirror = false, snap = false } = {}) {
  const blendshapes = normalizeBlendshapes(frame.blendshapes);
  const hasBlendshapes = !!(blendshapes && blendshapes.length > 0);
  const facePresent = hasOutput(frame);
  const landmarkCount = frame.landmarks?.length || 0;
  const activeGaze = frame.gaze?.valid
    ? frame.gaze
    : updateGaze(frame.landmarks, snap, frame);
  if (facePresent) {
    lastFacePresentAt = performance.now();
    els.nofaceBadge.hidden = true;
    // 先声明 gaze writer，再让 facemap 写入 52 维表情；避免 lookAt 双写。
    avatar.setGaze(activeGaze, { mirror });
    avatar.setBlendshapes(hasBlendshapes ? blendshapes : [], { mirror, snap });
    // 没有 headEuler 的模型也要把头回中性，不能保留上一帧姿态
    avatar.setHeadEuler(neutralHeadEuler(frame.headEuler), { mirror });
    els.renderIdle.hidden = true;
  }
  updateExpressionDiag(frame, blendshapes, hasBlendshapes, facePresent, landmarkCount);
  if (mode === "b") {
    avatar.setPose(frame.poseImage, frame.poseWorld);
    avatar.setHands(frame.hands || { left: null, right: null });
  }
  if (frame.landmarks && activeAdapter?.capabilities?.mesh === true) {
    mesh.draw(flatLandmarks(frame.landmarks));
  } else {
    mesh.clear();
  }
  mesh.drawGaze(activeGaze);
  if (typeof window !== "undefined") window.__lastGaze = activeGaze;
  updateGazeDebug(activeGaze, mirror);
  if (advanceReadout) {
    const extras = { ...(mode === "b" ? bodyExtras(frame) : {}), ...gazeScores(activeGaze) };
    if (hasBlendshapes) {
      readout.clearUnavailable();
      readout.update(blendshapes, extras);
    } else {
      readout.update([], extras);
      readout.setUnavailable(landmarkCount > 0
        ? "检测到人脸但无 52 表情输出"
        : "该模型无表情输出");
    }
  }
}

// 预计算一帧的读数分（视频回放模式用：读数跟随视频进度而非墙钟）
function buildScores(frame) {
  const scores = { ...blendshapeScores(frame.blendshapes) };
  if (mode === "b") Object.assign(scores, bodyExtras(frame));
  if (frame.gaze?.valid) Object.assign(scores, gazeScores(frame.gaze));
  return scores;
}

// P3b-2：LibreFace 只在有 478 landmarks 时运行；失败置 null，不影响 52/gaze/VRM。
async function analyzeEmotionFor(source, landmarks, options = {}) {
  if (!landmarks?.length || !source) {
    emotionUI.setUnavailable("无脸，情感未更新");
    return null;
  }
  const result = await emotionRuntime.analyze(source, landmarks, options);
  if (!result) {
    if (emotionRuntime.disabled) emotionUI.setDisabled("情感模型不可用，已回退 52 表情代理");
    return null;
  }
  emotionUI.showResult(result);
  emotionUI.setStats(emotionRuntime.stats);
  return result;
}

async function emotionSampler(source, frame, timestampMs) {
  if (!frame?.landmarks?.length) return null;
  const result = await emotionRuntime.analyze(source, frame.landmarks, { force: true, timestampMs });
  if (result) emotionUI.setStats(emotionRuntime.stats);
  return result;
}

/* ---------------- 状态切换 ---------------- */
function enterStage(mode_) {
  state = mode_;
  els.dropzone.hidden = true;
  els.sourceView.hidden = false;
  els.polaroidRow.hidden = true;
  els.readoutEl.hidden = false;
  els.emotionReadoutEl.hidden = false;
  els.auDebug.hidden = false;
  emotionUI.setLoading();
  els.stopBtn.hidden = false;
  els.btnSecondary.hidden = mode_ === "camera";
  els.btnSecondary.textContent = mode_ === "photo" ? "换一张" : "换一个";
  els.stripTitle.textContent = "实时表情读数";
  els.stripTag.textContent = "LIVE BLENDSHAPES";
  readout.reset();
  if (window.gsap) {
    gsap.fromTo(els.sourceView, { autoAlpha: 0, y: 16 }, { autoAlpha: 1, y: 0, duration: 0.48, ease: "power3.out" });
    gsap.fromTo(els.readoutEl, { autoAlpha: 0 }, { autoAlpha: 1, duration: 0.4, delay: 0.1 });
  }
}

function backToLanding() {
  state = "landing";
  camRunning = false;
  videoAbort?.abort();
  videoAbort = null;
  videoRunId++;
  photoRunId++;
  processing = false;
  setBusy(false);
  input.stop(); // 会停掉 getUserMedia 的 tracks
  mesh.clear();
  readout.reset();
  emotionRuntime.reset();
  emotionUI.reset();
  videoFrames = [];
  videoEmotionFrames = [];
  lastPose = null;
  lastHands = null;
  bodyFrame = 0;
  gazeTracker.reset();
  lastGaze = null;
  if (els.gazeDebug) {
    els.gazeDebug.hidden = true;
    els.gazeDebug.textContent = "";
  }
  if (els.expressionDebug) {
    els.expressionDebug.hidden = true;
    els.expressionDebug.textContent = "";
  }
  if (avatar) {
    avatar.setPose(null, null);
    avatar.setHands({ left: null, right: null });
    avatar.resetPose();
    avatar.setView("head");
  }
  document.querySelectorAll(".view-btn").forEach((b) =>
    b.classList.toggle("active", b.dataset.view === "head")
  );
  els.sourceView.hidden = true;
  els.dropzone.hidden = false;
  els.polaroidRow.hidden = false;
  els.readoutEl.hidden = true;
  els.emotionReadoutEl.hidden = true;
  els.auDebug.hidden = true;
  els.stopBtn.hidden = true;
  els.btnSecondary.hidden = true;
  els.nofaceBadge.hidden = true;
  els.renderIdle.hidden = !!(avatar && avatar.ready);
  els.stripTitle.textContent = "了解更多";
  els.stripTag.textContent = "LEARN MORE";
  setStatus("待机");
  els.fps.textContent = "";
}

/* ---------------- camera 模式（本地推理） ---------------- */
async function startCamera() {
  if (!ready) {
    setStatus("推理引擎还在加载，稍候几秒再点…");
    return;
  }
  if (!(await ensureAvatarLoaded())) return;
  enterStage("camera");
  setStatus("正在打开摄像头…");
  try {
    await input.startCamera();
  } catch (e) {
    const insecure = !(location.protocol === "https:" || ["localhost", "127.0.0.1"].includes(location.hostname));
    setStatus(insecure
      ? "裸 HTTP 页面浏览器禁用了摄像头——请用照片/视频，或在 localhost 打开"
      : "摄像头没权限。点「换一个」改用照片试试");
    console.warn(e);
    return;
  }
  setStatus("● 运行中（camera · 本地推理）");
  camRunning = true;
  cameraLoop();
}

async function cameraLoop() {
  if (cameraLoopActive) return;
  cameraLoopActive = true;
  const video = els.sourceVideo;
  try {
    while (camRunning && state === "camera" && !benchActive && !modelSwitching) {
      if (video.readyState >= 2 && activeAdapter && !cameraBusy) {
        cameraBusy = true;
        try {
          const ts = performance.now();
          const slot = bodyFrame++;
          if (mode === "b" && fullBodyReady) {
            const bodyStart = performance.now();
            let poseMs = 0;
            let handMs = 0;
            const schedule = perception.bodySchedule(slot);
            if (schedule.pose) {
              const t0 = performance.now();
              try { lastPose = perception.toPose(poseLmVideo.detectForVideo(video, ts)); } catch { lastPose = null; }
              poseMs = performance.now() - t0;
            }
            if (schedule.hand) {
              const t0 = performance.now();
              try { lastHands = perception.toHands(handLmVideo.detectForVideo(video, ts)); } catch { lastHands = null; }
              handMs = performance.now() - t0;
            }
            if (schedule.pose || schedule.hand) {
              lastBodyTiming = { poseMs, handMs, totalMs: performance.now() - bodyStart };
              els.fps.title = `body pose ${lastBodyTiming.poseMs.toFixed(1)} ms / hand ${lastBodyTiming.handMs.toFixed(1)} ms`;
            }
          }
          const frame = await activeAdapter.infer(video, ts);
          frameCount++;
          const body = { ...(lastPose || {}), hands: lastHands };
          if (frame && hasOutput(frame)) {
            applyFrame({ ...frame, ...body }, { mirror: true });
            if (frame.landmarks?.length) void analyzeEmotionFor(els.sourceVideo, frame.landmarks);
          } else if (mode === "b" && (lastPose || lastHands)) {
            applyFrame(body, { mirror: true });
            resetGazeForNoFace();
            resetExpressionForNoFace();
            emotionUI.setUnavailable("无脸，情感未更新");
          } else {
            mesh.clear();
            resetGazeForNoFace();
            resetExpressionForNoFace();
            readout.update([], {}); // 零值推进，轨道不冻结
            emotionUI.setUnavailable("无脸，情感未更新");
          }
        } catch {
          // 时间戳回退等瞬时错误跳过这一帧
        } finally {
          cameraBusy = false;
        }
      }
      await new Promise((r) => requestAnimationFrame(r));
    }
  } finally {
    cameraLoopActive = false;
  }
}

/* ---------------- photo 模式（本地推理） ---------------- */
async function startPhoto(file) {
  if (!ready) {
    setStatus("推理引擎还在加载，稍候几秒再试…");
    return;
  }
  if (!(await ensureAvatarLoaded())) return;
  const runId = ++photoRunId;
  gazeTracker.reset();
  emotionRuntime.reset();
  enterStage("photo");
  setStatus("分析照片中…（本地推理）");
  try {
    input.setPhoto(file);
    const bitmap = await createImageBitmap(file);
    const frame = await activeAdapter.infer(bitmap, 0);
    if (runId !== photoRunId) return; // 连续换图时丢弃旧结果
    if (!frame || !hasOutput(frame)) {
      setStatus("没有检测到人脸，换一张试试");
      return;
    }
    let body = {};
    if (mode === "b" && poseLmImage && handLmImage) {
      try {
        body = {
          ...(perception.toPose(poseLmImage.detect(bitmap)) || {}),
          hands: perception.toHands(handLmImage.detect(bitmap)),
        };
      } catch {}
    }
    applyFrame({ ...frame, ...body }, { snap: true });
    await analyzeEmotionFor(bitmap, frame.landmarks, { force: true, timestampMs: 0 });
    if (runId !== photoRunId) return;
    setStatus("photo · 本地推理完成");
  } catch (e) {
    if (runId === photoRunId) setStatus(String(e.message || e));
  }
}

/* ---------------- video 模式（本地批处理 + 回放读数） ---------------- */
function waitForMetadata(video, signal) {
  if (video.readyState >= 1) return Promise.resolve();
  return new Promise((resolve, reject) => {
    let timer = null;

    const cleanup = () => {
      video.removeEventListener("loadedmetadata", onLoaded);
      video.removeEventListener("error", onError);
      signal?.removeEventListener("abort", onAbort);
      if (timer) clearTimeout(timer);
    };

    const onLoaded = () => {
      cleanup();
      resolve();
    };

    const onError = () => {
      cleanup();
      reject(new Error("视频无法读取"));
    };

    const onAbort = () => {
      cleanup();
      reject(new DOMException("Aborted", "AbortError"));
    };

    video.addEventListener("loadedmetadata", onLoaded, { once: true });
    video.addEventListener("error", onError, { once: true });

    if (signal) {
      if (signal.aborted) {
        onAbort();
        return;
      }
      signal.addEventListener("abort", onAbort, { once: true });
    }

    timer = setTimeout(() => {
      cleanup();
      reject(new Error("视频元数据加载超时"));
    }, 10000);
  });
}

async function startVideo(file) {
  if (!ready) {
    setStatus("推理引擎还在加载，稍候几秒再试…");
    return;
  }
  if (!(await ensureAvatarLoaded())) return;

  const runId = ++videoRunId;
  videoAbort?.abort();
  const controller = new AbortController();
  videoAbort = controller;
  processing = true;
  setBusy(true);

  enterStage("video");
  videoFrames = [];
  const video = els.sourceVideo;

  try {
    input.setVideo(file);
    await waitForMetadata(video, controller.signal);
    if (runId !== videoRunId) return;

    setStatus("本地逐帧处理中…");
    let bodyReady = mode === "b";
    if (bodyReady && !(await ensureFullBodyModels())) bodyReady = false;
    if (runId !== videoRunId) return;
    const frames = await processVideo(video, activeAdapter, {
      strideMs: 66,
      signal: controller.signal,
      ...(bodyReady ? { poseLandmarker: poseLmImage, handLandmarker: handLmImage } : {}),
      emotionSampler,
      emotionSampleMs: 250,
      onProgress: (done, total) => {
        if (runId === videoRunId) setStatus(`本地逐帧处理中… ${done}/${total}`);
      },
    });
    if (runId !== videoRunId) return;

    videoFrames = [];
    videoEmotionFrames = [];
    for (const item of frames) {
      if ((item.ok && hasOutput(item)) || item.poseImage || item.hands) {
        item.scores = buildScores(item);
        videoFrames.push(item);
        if (item.emotion) {
          videoEmotionFrames.push({
            timestampMs: item.timestampMs,
            scores: emotionUI.playbackScores(item.emotion),
            emotion: item.emotion,
          });
        }
      }
    }
    window.__p3b2Debug = { videoFrames: videoFrames.length, emotionSamples: videoEmotionFrames.length };
    setStatus(`video · 已处理 ${videoFrames.length} 帧 · 播放即同步`);
  } catch (e) {
    if (e.name !== "AbortError" && runId === videoRunId) {
      setStatus(`视频处理失败：${e.message || e}`);
    }
  } finally {
    if (runId === videoRunId) {
      processing = false;
      videoAbort = null;
      setBusy(false);
    }
  }
}

function onVideoTime() {
  if (state !== "video" || !videoFrames.length) return;
  const t = els.sourceVideo.currentTime * 1000;
  let lo = 0, hi = videoFrames.length - 1, best = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (videoFrames[mid].timestampMs <= t) { best = mid; lo = mid + 1; }
    else hi = mid - 1;
  }
  if (best >= 0 && t - videoFrames[best].timestampMs < 600) {
    applyFrame(videoFrames[best], { advanceReadout: false, snap: true });
  }
  readout.renderPlayback(videoFrames, t); // 52 维读数轴跟随视频进度（可回拖）
  let emotionSample = null;
  for (const sample of videoEmotionFrames) {
    if (sample.timestampMs > t) break;
    emotionSample = sample;
  }
  emotionUI.renderPlayback(videoEmotionFrames, t, emotionSample?.emotion || null);
}

/* ---------------- 感知模型下拉（客户端切换；蒸馏 ONNX 二期加入） ---------------- */
async function onModelChange() {
  if (modelSwitching) {
    els.modelSelect.value = activeModelName;
    return;
  }
  const name = els.modelSelect.value;
  if (name === activeModelName) return;
  if (processing) {
    els.modelSelect.value = activeModelName;
    setStatus("视频处理中，暂不能切换模型");
    return;
  }
  const entry = availableModels.find((m) => m.name === name);
  if (!entry) {
    setStatus(`未找到模型：${name}`);
    els.modelSelect.value = activeModelName;
    return;
  }
  const resumeCamera = camRunning && state === "camera" && !benchActive;
  if (resumeCamera) camRunning = false;
  modelSwitching = true;
  const waitStart = performance.now();
  while (cameraBusy) {
    if (performance.now() - waitStart > 3000) {
      modelSwitching = false;
      els.modelSelect.value = activeModelName;
      setStatus("摄像头推理未结束，已取消模型切换");
      if (resumeCamera && state === "camera" && !benchActive) {
        camRunning = true;
        cameraLoop();
      }
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  setBusy(true);
  setStatus(`正在切换模型：${name}…`);
  let next = null;
  try {
    const initialized = await initAdapter(entry, {
      onProgress: (received, total) => {
        setStatus(`正在切换模型：${name}… ${Math.round(received / 1024)}KB / ${Math.round((total || 0) / 1024)}KB`);
      },
    });
    next = initialized.adapter;
    await closeAdapter(activeAdapter);
    activeAdapter = next;
    activeModelName = name;
    resetOutputState();
    setStatus(`模型已切换：${name}`);
  } catch (e) {
    await closeAdapter(next);
    const fallbackEntry = mediaPipeEntry(availableModels);
    if (fallbackEntry && fallbackEntry.name !== activeModelName) {
      try {
        const fallback = await initAdapter(fallbackEntry);
        await closeAdapter(activeAdapter);
        activeAdapter = fallback.adapter;
        activeModelName = fallback.entry.name;
        resetOutputState();
        setStatus(`模型切换失败，已回退 MediaPipe：${e.message || e}`);
      } catch {
        setStatus(`模型切换失败：${e.message || e}`);
      }
    } else {
      setStatus(`模型切换失败，继续使用 ${activeModelName}：${e.message || e}`);
    }
    els.modelSelect.value = activeModelName;
  } finally {
    setBusy(false);
    modelSwitching = false;
    if (resumeCamera && state === "camera" && !benchActive) {
      camRunning = true;
      cameraLoop();
    }
  }
}

/* ---------------- 事件绑定 ---------------- */
function bindEvents() {
  els.btnCamera.addEventListener("click", startCamera);
  els.btnBrowse.addEventListener("click", () => els.fileInput.click());
  els.btnSecondary.addEventListener("click", () => els.fileInput.click());
  els.stopBtn.addEventListener("click", backToLanding);
  document.querySelectorAll(".mode-btn").forEach((btn) => {
    btn.addEventListener("click", () => setMode(btn.dataset.mode));
  });
  els.modelSelect.addEventListener("change", onModelChange);
  els.faceModeSelect.addEventListener("change", () => {
    faceMode = els.faceModeSelect.value === "custom" ? "custom" : "preset";
    localStorage.setItem("dash.faceMode", faceMode);
    avatar?.setFaceMode(faceMode);
    setStatus(faceMode === "custom"
      ? "面部映射：custom（实验）"
      : "面部映射：preset");
  });
  els.avatarSelect.addEventListener("change", onAvatarChange);
  els.meshToggle.addEventListener("change", () => {
    mesh.enabled = els.meshToggle.checked;
    if (!mesh.enabled) mesh.clear();
  });
  document.querySelectorAll(".view-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll(".view-btn").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      avatar.setView(btn.dataset.view);
      localStorage.setItem(mode === "b" ? "dash.view.body" : "dash.view", btn.dataset.view);
    });
  });
  els.fileInput.addEventListener("change", () => {
    const f = els.fileInput.files[0];
    if (f) routeFile(f);
    els.fileInput.value = "";
  });
  for (const ev of ["dragover", "dragleave", "drop"]) {
    els.dropzone.addEventListener(ev, (e) => {
      e.preventDefault();
      els.dropzone.classList.toggle("dragover", ev === "dragover");
      if (ev === "drop" && e.dataTransfer.files.length) routeFile(e.dataTransfer.files[0]);
    });
  }
  els.sourceVideo.addEventListener("loadedmetadata", () => mesh.fitTo(els.sourceVideo));
  els.sourceVideo.addEventListener("timeupdate", onVideoTime);
  els.sourceImage.addEventListener("load", () => mesh.fitTo(els.sourceImage));
  window.addEventListener("resize", () => mesh.fitTo(input.activeMedia()));
  els.overlayBtn.addEventListener("click", () => location.reload());
}

function routeFile(file) {
  if (processing) {
    videoAbort?.abort();
    videoAbort = null;
    videoRunId++;
    processing = false;
    setBusy(false);
  }
  if (file.type.startsWith("image/")) startPhoto(file);
  else if (file.type.startsWith("video/")) startVideo(file);
  else setStatus("这不是照片或视频文件");
}

/* ---------------- 周期任务：FPS 与无人脸检测 ---------------- */
setInterval(() => {
  if (state !== "camera") return;
  const fps = (frameCount / 2).toFixed(0);
  els.fps.textContent = mode === "b"
    ? `● ${fps} FPS · B body ${lastBodyTiming.totalMs.toFixed(0)}ms`
    : `● ${fps} FPS`;
  els.fps.dataset.bodyWorkMs = lastBodyTiming.totalMs.toFixed(1);
  els.fps.dataset.poseMs = lastBodyTiming.poseMs.toFixed(1);
  els.fps.dataset.handMs = lastBodyTiming.handMs.toFixed(1);
  frameCount = 0;
  if (performance.now() - lastFacePresentAt > 800 && lastFacePresentAt > 0) {
    els.nofaceBadge.hidden = false;
  }
}, 2000);

/* ---------------- 入场动效（§6.5：被钉上板的感觉） ---------------- */
function entrance() {
  if (!window.gsap) return;
  const tl = gsap.timeline({ defaults: { ease: "power3.out" } });
  tl.from("#statusbar", { y: -30, autoAlpha: 0, duration: 0.48 })
    .from("#input-card", { y: 40, autoAlpha: 0, rotation: -1.2, duration: 0.6 }, "-=0.2")
    .from("#output-card", { y: 40, autoAlpha: 0, rotation: 1.1, duration: 0.6 }, "-=0.45")
    .from("#strip", { y: 24, autoAlpha: 0, duration: 0.5 }, "-=0.35")
    .from(".pushpin", { scale: 0, duration: 0.35, ease: "back.out(3)", stagger: 0.08 }, "-=0.2")
    .from(".link-card", { y: 16, autoAlpha: 0, stagger: 0.08, duration: 0.4 }, "-=0.3")
    .from(".rail-box", { autoAlpha: 0, y: -8, stagger: 0.1, duration: 0.35 }, "-=0.2");
  // 后台标签页里 rAF 冻结会导致入场停在透明态：超时后清掉动画内联样式兜底
  setTimeout(() => {
    gsap.set("#statusbar, #input-card, #output-card, #strip, .pushpin, .link-card, .rail-box",
             { clearProps: "all" });
  }, 3000);
}

/* ---------------- 启动 ---------------- */
async function boot() {
  bindEvents();
  const savedFaceMode = localStorage.getItem("dash.faceMode");
  faceMode = savedFaceMode === "custom" ? "custom" : "preset";
  els.faceModeSelect.value = faceMode;
  entrance();
  try {
    avatar = new Avatar($("avatar-canvas"));
    avatar.setFaceMode(faceMode, { reapply: false });
    syncModeUi();
  } catch {
    showOverlay("这个浏览器不支持 WebGL，换 Chrome / Edge 试试", false);
    return;
  }
  bench = createBenchmarkPanel({
    ensureAvatar: ensureAvatarLoaded,
    // benchmark 只驱动皮套人，不干扰 ZONE 01 的网格 / 读数
    applyFrame: (frame, opts = {}) => {
      if (!frame) return;
      const blendshapes = normalizeBlendshapes(frame.blendshapes);
      avatar.setBlendshapes(blendshapes || [], opts);
      avatar.setHeadEuler(neutralHeadEuler(frame.headEuler), opts);
    },
    getLandmarker: () => activeAdapter,
    getAvatar: () => avatar,
    getInfo: () => {
      const model = manifestCache?.models?.find((m) => m.name === activeModelName);
      const av = avatarEntries.find((e) => e.name === activeAvatarName);
      return {
        model: { name: activeModelName, version: model?.version || "unknown" },
        avatar: { name: activeAvatarName, version: av?.version || "unknown" },
      };
    },
    getActiveCamera: () => (state === "camera" && els.sourceVideo.readyState >= 2
      ? { video: els.sourceVideo }
      : null),
    onStart: () => { benchActive = true; },
    onEnd: () => {
      benchActive = false;
      if (camRunning && state === "camera") cameraLoop();
    },
  });
  // 模型就绪：IndexedDB 有缓存则零网络，否则带进度下载
  setStatus("首次加载推理引擎（wasm 约 13MB，仅第一次慢）…");
  let modelCacheHit = false;
  try {
    const manifest = await fetchManifest();
    availableModels = manifest.models || [];
    const initialized = await initDefaultAdapter(manifest, {
      onProgress: (received, total) => {
        setStatus(`首次下载模型中… ${Math.round(received / 1024)}KB / ${Math.round((total || 0) / 1024)}KB`);
      },
    });
    activeAdapter = initialized.adapter;
    activeModelName = initialized.entry.name;
    const fromCache = initialized.result?.fromCache;
    modelCacheHit = !!fromCache;
    ready = true;
    setStatus(
      initialized.fallback
        ? "自定义模型初始化失败，已回退 MediaPipe"
        : fromCache
          ? "待机（模型来自本地缓存）"
          : "待机（模型已更新）",
    );
    await refreshModels(manifest);
  } catch (e) {
    await closeAdapter(activeAdapter);
    activeAdapter = null;
    showOverlay(`模型没加载成功：${e.message || e}`, true);
    return;
  }
  setStatus(`待机（${modelCacheHit ? "模型来自本地缓存" : "模型已更新"} · 皮套人按需加载）`);
  bench?.setReady(true);
  // 实验性 B 模式不自动恢复；每次打开默认 A。
}

boot();
