/* LibreFace 2.0 ORT Web WASM worker. No product UI; failures are returned to main. */
importScripts("../../vendor/ort/ort.wasm.min.js");
const ORT = self.ort;
ORT.env.wasm.wasmPaths = new URL("../../vendor/ort/", self.location).href;
ORT.env.wasm.numThreads = 1;
ORT.env.wasm.simd = true;
ORT.env.logLevel = "error";

const EMOTION_KEYS = ["neutral", "happiness", "sadness", "surprise", "fear", "disgust", "anger", "contempt"];
const AU_INTENSITY_KEYS = ["1", "2", "4", "5", "6", "9", "12", "15", "17", "20", "25", "26"];
const AU_PRESENCE_KEYS = ["1", "2", "4", "6", "7", "10", "12", "14", "15", "17", "23", "24"];
const MEAN = [0.485, 0.456, 0.406];
const STD = [0.229, 0.224, 0.225];
let sessions = null;
let modelConfig = null;

function imageTensor(rgb) {
  // Producer contract: alignFace returns RGB24 (3 bytes/pixel); never RGBA here.
  const n = 224 * 224;
  if (rgb?.length !== 3 * n) {
    throw new Error(`expected RGB24 buffer (${3 * n} bytes), got ${rgb?.length}`);
  }
  const out = new Float32Array(3 * n);
  for (let i = 0; i < n; i++) {
    for (let c = 0; c < 3; c++) {
      const v = rgb[i * 3 + c] / 255;
      out[c * n + i] = (v - MEAN[c]) / STD[c];
    }
  }
  return new ORT.Tensor("float32", out, [1, 3, 224, 224]);
}

function featureTensor(feature) {
  const data = feature?.data;
  if (!data) throw new Error("missing AU feature");
  return new ORT.Tensor("float32", data instanceof Float32Array ? data : new Float32Array(data), [1, 512]);
}

async function load(config) {
  modelConfig = config;
  if (sessions) return { ok: true, cached: true, provider: "wasm", loadMs: 0 };
  const loadMs = {};
  const t0 = performance.now();
  try {
    sessions = {};
    for (const [key, meta] of Object.entries(config.models)) {
      const t = performance.now();
      sessions[key] = await ORT.InferenceSession.create(meta.url, { executionProviders: ["wasm"] });
      loadMs[key] = performance.now() - t;
    }
    return { ok: true, cached: false, provider: "wasm", loadMs, totalLoadMs: performance.now() - t0 };
  } catch (error) {
    sessions = null;
    return { ok: false, provider: "wasm", error: String(error), loadMs, totalLoadMs: performance.now() - t0 };
  }
}

async function infer(rgb) {
  if (!sessions) return { ok: false, error: "models not loaded" };
  const t0 = performance.now();
  try {
    const input = imageTensor(rgb);
    const feStart = performance.now();
    const fe = await sessions.fe.run({ image: input });
    const feMs = performance.now() - feStart;

    const auStart = performance.now();
    const encoded = await sessions.encoder.run({ image: input });
    const feature = featureTensor(encoded.feature);
    const intensity = await sessions.intensity.run({ feature });
    const presence = await sessions.presence.run({ feature });
    const auMs = performance.now() - auStart;

    // FE 图末尾已是 Sigmoid：FEs 是 8 个独立 0..1 多标签输出，不是概率分布。
    // 保留 raw sigmoid；显示用 emotion 做 L1 相对分布，绝不再做 softmax。
    // 此归一化逻辑必须与 labels.js 的 normalizeEmotion 保持一致。
    const raw = EMOTION_KEYS.map((_, i) => {
      const value = Number(fe.FEs.data?.[i]);
      return Number.isFinite(value) && value > 0 ? value : 0;
    });
    const emotionSum = raw.reduce((a, b) => a + b, 0);
    const uniform = 1 / EMOTION_KEYS.length;
    const normalized = emotionSum > 0 && Number.isFinite(emotionSum)
      ? raw.map((value) => value / emotionSum)
      : raw.map(() => uniform);
    const auIntensity = {};
    const auPresence = {};
    AU_INTENSITY_KEYS.forEach((key, i) => {
      const value = Number(intensity.au_intensity.data[i]) * 5;
      auIntensity[key] = Math.max(0, Math.min(5, Number.isFinite(value) ? value : 0));
    });
    AU_PRESENCE_KEYS.forEach((key, i) => {
      const value = Number(presence.au_presence.data[i]);
      auPresence[key] = { raw: Number.isFinite(value) ? value : null, present: value >= 0.5 };
    });
    const top3 = EMOTION_KEYS
      .map((key, i) => ({ key, score: normalized[i] }))
      .sort((a, b) => b.score - a.score)
      .slice(0, 3);
    return {
      ok: true,
      provider: "wasm",
      emotion: Object.fromEntries(EMOTION_KEYS.map((key, i) => [key, normalized[i]])),
      emotionRaw: Object.fromEntries(EMOTION_KEYS.map((key, i) => [key, raw[i]])),
      emotionSum,
      top3,
      auIntensity,
      auPresence,
      latency: { feMs, auMs, totalMs: performance.now() - t0 },
    };
  } catch (error) {
    return { ok: false, error: String(error), latency: { totalMs: performance.now() - t0 } };
  }
}

self.onmessage = async (event) => {
  const msg = event.data || {};
  const { id } = msg;
  try {
    if (msg.type === "load") {
      const result = await load(msg.config);
      self.postMessage({ type: "loaded", id, ...result });
      return;
    }
    if (msg.type === "infer") {
      const result = await infer(new Uint8ClampedArray(msg.rgb));
      self.postMessage({ type: "result", id, ...result });
      return;
    }
    self.postMessage({ type: "error", id, error: "unknown worker message" });
  } catch (error) {
    self.postMessage({ type: "error", id, error: String(error) });
  }
};
