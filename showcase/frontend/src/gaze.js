// P2.1 gaze：MediaPipe 478 虹膜几何 + 头部姿态补偿。
// 输入 landmarks 为 MediaPipe 归一化坐标；camera 方向用于画面箭头，
// headLocal 方向用于 VRM lookAt。LibreFace gaze 仍不接入。
const LEFT_EYE_CORNERS = [33, 133];
const RIGHT_EYE_CORNERS = [362, 263];
const LEFT_IRIS = [468, 469, 470, 471, 472];
const RIGHT_IRIS = [473, 474, 475, 476, 477];

const clamp = (v, min, max) => Math.max(min, Math.min(max, v));

function avg(points, indices) {
  let x = 0, y = 0, z = 0;
  for (const i of indices) {
    const p = points[i];
    if (!p) return null;
    x += p.x; y += p.y; z += p.z;
  }
  const n = indices.length;
  return { x: x / n, y: y / n, z: z / n };
}

function unit(x, y, z) {
  const length = Math.hypot(x, y, z);
  if (!Number.isFinite(length) || length < 1e-9) return null;
  return { x: x / length, y: y / length, z: z / length };
}

function anglesFromDirection(direction) {
  if (!direction) return null;
  const yaw = Math.atan2(direction.x, -direction.z) * 180 / Math.PI;
  const pitch = Math.asin(clamp(direction.y, -1, 1)) * 180 / Math.PI;
  return { yawDeg: yaw, pitchDeg: pitch };
}

function directionFromAngles(yawDeg, pitchDeg) {
  const yaw = (yawDeg * Math.PI) / 180;
  const pitch = (pitchDeg * Math.PI) / 180;
  return unit(
    Math.sin(yaw) * Math.cos(pitch),
    Math.sin(pitch),
    -Math.cos(yaw) * Math.cos(pitch),
  );
}

function rotationFromMatrix(data) {
  if (!data || data.length < 16) return null;
  const d = Array.from(data);
  // MediaPipe Tasks JS 的 16 个浮点是列主序；转成 row-major R。
  const r = [
    [d[0], d[4], d[8]],
    [d[1], d[5], d[9]],
    [d[2], d[6], d[10]],
  ];
  if (!r.flat().every(Number.isFinite)) return null;
  return r;
}


// eulerFromMatrix 的逆：head->camera 矩阵为 Rz(z)Ry(y)Rx(x)。
function rotationFromEuler(e) {
  if (!e || ![e.x, e.y, e.z].every(Number.isFinite)) return null;
  const x = (e.x * Math.PI) / 180;
  const y = (e.y * Math.PI) / 180;
  const z = (e.z * Math.PI) / 180;
  const cx = Math.cos(x), sx = Math.sin(x);
  const cy = Math.cos(y), sy = Math.sin(y);
  const cz = Math.cos(z), sz = Math.sin(z);
  return [
    [cz * cy, cz * sy * sx - sz * cx, cz * sy * cx + sz * sx],
    [sz * cy, sz * sy * sx + cz * cx, sz * sy * cx - cz * sx],
    [-sy, cy * sx, cy * cx],
  ];
}

function headToCameraInverse(rotation, camera) {
  if (!rotation || !camera) return null;
  // R = head->camera；R^T * camera = head-local。
  const x = rotation[0][0] * camera.x + rotation[1][0] * camera.y + rotation[2][0] * camera.z;
  const y = rotation[0][1] * camera.x + rotation[1][1] * camera.y + rotation[2][1] * camera.z;
  const z = rotation[0][2] * camera.x + rotation[1][2] * camera.y + rotation[2][2] * camera.z;
  return unit(x, y, z);
}

/**
 * MediaPipe 虹膜几何 fallback。
 * - origin.x/y：478 点包围盒中心
 * - origin.z：0..467 face landmarks 的平均 z
 * - yaw/pitch：虹膜中心相对眼睛中心的偏移；正 yaw 指向画面右，正 pitch 指向画面上
 * - direction：yaw/pitch 转单位向量，+x 右、+y 上、-z 前方
 * 返回 null 表示不可用；调用方保留 52 eyeLook 或上一帧。
 */
export function estimateIrisGaze(landmarks, options = {}) {
  if (!Array.isArray(landmarks) || landmarks.length < 478) return null;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (let i = 0; i < 478; i++) {
    const p = landmarks[i];
    if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y)) return null;
    minX = Math.min(minX, p.x);
    minY = Math.min(minY, p.y);
    maxX = Math.max(maxX, p.x);
    maxY = Math.max(maxY, p.y);
  }
  const leftCorners = avg(landmarks, LEFT_EYE_CORNERS);
  const rightCorners = avg(landmarks, RIGHT_EYE_CORNERS);
  const leftIris = avg(landmarks, LEFT_IRIS);
  const rightIris = avg(landmarks, RIGHT_IRIS);
  if (!leftCorners || !rightCorners || !leftIris || !rightIris) return null;

  const faceW = Math.max(1e-6, maxX - minX);
  const leftEyeW = Math.hypot(
    landmarks[LEFT_EYE_CORNERS[0]].x - landmarks[LEFT_EYE_CORNERS[1]].x,
    landmarks[LEFT_EYE_CORNERS[0]].y - landmarks[LEFT_EYE_CORNERS[1]].y,
  );
  const rightEyeW = Math.hypot(
    landmarks[RIGHT_EYE_CORNERS[0]].x - landmarks[RIGHT_EYE_CORNERS[1]].x,
    landmarks[RIGHT_EYE_CORNERS[0]].y - landmarks[RIGHT_EYE_CORNERS[1]].y,
  );
  if (leftEyeW < faceW * 0.015 || rightEyeW < faceW * 0.015) return null;

  // P5b: eye-width baseline protection. Blink/eye closure must not shrink
  // the denominator into a direction spike; tracker can hold low-open frames.
  const baseline = options?.eyeWidthBaseline;
  const leftBase = Number.isFinite(baseline?.left) && baseline.left > 0 ? baseline.left : null;
  const rightBase = Number.isFinite(baseline?.right) && baseline.right > 0 ? baseline.right : null;
  const leftDen = leftBase ? Math.max(leftEyeW, leftBase * 0.85) : leftEyeW;
  const rightDen = rightBase ? Math.max(rightEyeW, rightBase * 0.85) : rightEyeW;
  const leftOpen = leftBase ? leftEyeW / leftBase : 1;
  const rightOpen = rightBase ? rightEyeW / rightBase : 1;
  const lowEyeOpen = !!baseline && (leftOpen < 0.65 || rightOpen < 0.65);
  const leftDx = (leftIris.x - leftCorners.x) / leftDen;
  const leftDy = (leftIris.y - leftCorners.y) / leftDen;
  const rightDx = (rightIris.x - rightCorners.x) / rightDen;
  const rightDy = (rightIris.y - rightCorners.y) / rightDen;
  const dx = (leftDx + rightDx) / 2;
  const dy = (leftDy + rightDy) / 2;
  if (![dx, dy].every(Number.isFinite) || Math.hypot(dx, dy) > 1.2) return null;

  // 标定前的经验增益；后续用箭头和四方向 smoke 校准。
  const yawDeg = clamp(dx * 45, -30, 30);
  const pitchDeg = clamp(-dy * 35, -20, 20);
  const yaw = (yawDeg * Math.PI) / 180;
  const pitch = (pitchDeg * Math.PI) / 180;
  const direction = unit(
    Math.sin(yaw) * Math.cos(pitch),
    Math.sin(pitch),
    -Math.cos(yaw) * Math.cos(pitch),
  );
  if (!direction) return null;
  const confidence = 1 - Math.hypot(dx, dy) * 1.2;
  // 几何边缘/低置信度不写 lookAt，也不画箭头；交给 52 eyeLook 或上一帧。
  if (confidence < 0.3) return null;

  const camera = {
    direction,
    yawDeg,
    pitchDeg,
  };
  const matrixRotation = rotationFromMatrix(options?.headMatrix);
  const eulerRotation = matrixRotation ? null : rotationFromEuler(options?.headEuler);
  const headRotation = matrixRotation || eulerRotation;
  const headDirection = headRotation ? headToCameraInverse(headRotation, direction) : direction;
  const headAngles = anglesFromDirection(headDirection);
  const headCompensation = matrixRotation ? "matrix" : (eulerRotation ? "euler" : "none");
  const headLocal = headDirection && headAngles
    ? { direction: headDirection, yawDeg: headAngles.yawDeg, pitchDeg: headAngles.pitchDeg }
    : { ...camera };
  const headEuler = options?.headEuler;
  return {
    origin: {
      // P5b: midpoint of eye centers, using only 33/133 and 362/263 corners.
      x: (leftCorners.x + rightCorners.x) / 2,
      y: (leftCorners.y + rightCorners.y) / 2,
      z: (leftCorners.z + rightCorners.z) / 2,
    },
    // 兼容 P2：顶层 direction/yaw/pitch 仍是 camera 方向。
    direction,
    yawDeg,
    pitchDeg,
    camera,
    headLocal,
    headCompensation,
    meta: {
      headCompensation,
      originMethod: "eye-center-midpoint",
      eyeWidths: { left: leftEyeW, right: rightEyeW },
      eyeOpen: { left: leftOpen, right: rightOpen },
      lowEyeOpen,
      headYawDeg: Number.isFinite(headEuler?.y) ? headEuler.y : null,
      headPitchDeg: Number.isFinite(headEuler?.x) ? headEuler.x : null,
    },
    source: "iris",
    confidence: clamp(confidence, 0.3, 1),
    valid: true,
  };
}


// P5b: camera/headLocal each use an ellipse/unit-circle constraint, not independent box clamps.
export function constrainGazeEllipse(yawDeg, pitchDeg, maxYaw = 30, maxPitch = 20) {
  if (![yawDeg, pitchDeg].every(Number.isFinite) || !(maxYaw > 0) || !(maxPitch > 0)) {
    return { yawDeg: 0, pitchDeg: 0, limited: false };
  }
  const u = yawDeg / maxYaw;
  const v = pitchDeg / maxPitch;
  const radius = Math.hypot(u, v);
  if (radius <= 1) return { yawDeg, pitchDeg, limited: false };
  const k = 1 / radius;
  return { yawDeg: yawDeg * k, pitchDeg: pitchDeg * k, limited: true };
}

export const GAZE_TRACKER_DEFAULTS = Object.freeze({
  originAlpha: 0.30,
  cameraAlpha: 0.35,
  headAlpha: 0.15,
  maxOriginStep: 0.012,
  maxCameraStep: 2.5,
  maxHeadStep: 3.5,
  cameraMaxYaw: 30,
  cameraMaxPitch: 20,
  headMaxYaw: 30,
  headMaxPitch: 20,
  holdMs: 500,
});

export class GazeTracker {
  constructor(options = {}) {
    this.options = { ...GAZE_TRACKER_DEFAULTS, ...options };
    this.reset();
  }

  reset() {
    this.last = null;
    this.lastAt = 0;
    this.eyeBaseline = null;
  }

  _smooth(prev, next, alpha, maxStep) {
    if (!Number.isFinite(prev)) return next;
    if (!Number.isFinite(next)) return prev;
    const target = prev + (next - prev) * alpha;
    const delta = Math.max(-maxStep, Math.min(maxStep, target - prev));
    return prev + delta;
  }

  _smoothVec(prev, next) {
    return {
      x: this._smooth(prev?.x, next.x, this.options.originAlpha, this.options.maxOriginStep),
      y: this._smooth(prev?.y, next.y, this.options.originAlpha, this.options.maxOriginStep),
      z: this._smooth(prev?.z, next.z, this.options.originAlpha, this.options.maxOriginStep),
    };
  }

  _smoothAngles(prev, yawDeg, pitchDeg, alpha, maxStep) {
    return {
      yawDeg: this._smooth(prev?.yawDeg, yawDeg, alpha, maxStep),
      pitchDeg: this._smooth(prev?.pitchDeg, pitchDeg, alpha, maxStep),
    };
  }

  _makeGaze(origin, cameraAngles, headAngles, raw, extraMeta = {}) {
    const camera = constrainGazeEllipse(cameraAngles.yawDeg, cameraAngles.pitchDeg, this.options.cameraMaxYaw, this.options.cameraMaxPitch);
    const head = constrainGazeEllipse(headAngles.yawDeg, headAngles.pitchDeg, this.options.headMaxYaw, this.options.headMaxPitch);
    const cameraDirection = directionFromAngles(camera.yawDeg, camera.pitchDeg);
    const headDirection = directionFromAngles(head.yawDeg, head.pitchDeg);
    if (!cameraDirection || !headDirection) return null;
    return {
      origin,
      direction: cameraDirection,
      yawDeg: camera.yawDeg,
      pitchDeg: camera.pitchDeg,
      camera: { direction: cameraDirection, yawDeg: camera.yawDeg, pitchDeg: camera.pitchDeg },
      headLocal: { direction: headDirection, yawDeg: head.yawDeg, pitchDeg: head.pitchDeg },
      headCompensation: raw.headCompensation,
      raw: {
        origin: raw.origin,
        camera: raw.camera,
        headLocal: raw.headLocal,
        headCompensation: raw.headCompensation,
        eyeWidths: raw.meta?.eyeWidths,
        eyeOpen: raw.meta?.eyeOpen,
        lowEyeOpen: raw.meta?.lowEyeOpen,
      },
      meta: {
        ...raw.meta,
        originMethod: "eye-center-midpoint",
        smoothed: true,
        skipped: false,
        skipReason: raw.meta?.lowEyeOpen ? "low-eye-open" : null,
        limits: {
          camera: [this.options.cameraMaxYaw, this.options.cameraMaxPitch],
          headLocal: [this.options.headMaxYaw, this.options.headMaxPitch],
        },
        ellipseLimited: {
          camera: camera.limited,
          headLocal: head.limited,
        },
        ...extraMeta,
      },
      source: "iris",
      confidence: raw.confidence,
      valid: true,
    };
  }

  update(landmarks, { headMatrix, headEuler } = {}) {
    if (!Array.isArray(landmarks) || landmarks.length < 478) {
      this.last = null;
      this.lastAt = 0;
      return null;
    }
    const now = performance.now();
    const raw = estimateIrisGaze(landmarks, {
      headMatrix,
      headEuler,
      eyeWidthBaseline: this.eyeBaseline,
    });
    if (!raw) {
      if (this.last && now - this.lastAt <= this.options.holdMs) {
        return {
          ...this.last,
          meta: { ...this.last.meta, skipped: true, skipReason: "low-confidence-or-iris" },
          skipped: true,
        };
      }
      return null;
    }
    if (raw.meta.eyeWidths) {
      if (!this.eyeBaseline) {
        this.eyeBaseline = { left: raw.meta.eyeWidths.left, right: raw.meta.eyeWidths.right };
      } else if (!raw.meta.lowEyeOpen) {
        this.eyeBaseline.left = 0.9 * this.eyeBaseline.left + 0.1 * raw.meta.eyeWidths.left;
        this.eyeBaseline.right = 0.9 * this.eyeBaseline.right + 0.1 * raw.meta.eyeWidths.right;
      }
    }
    const prev = this.last;
    const origin = this._smoothVec(prev?.origin, raw.origin);
    const low = !!raw.meta.lowEyeOpen && !!prev;
    const cameraTarget = low ? prev.camera : raw.camera;
    const headTarget = low ? prev.headLocal : raw.headLocal;
    const cameraAngles = this._smoothAngles(prev?.camera, cameraTarget.yawDeg, cameraTarget.pitchDeg, this.options.cameraAlpha, this.options.maxCameraStep);
    const headAngles = this._smoothAngles(prev?.headLocal, headTarget.yawDeg, headTarget.pitchDeg, this.options.headAlpha, this.options.maxHeadStep);
    const result = this._makeGaze(origin, cameraAngles, headAngles, raw, {
      skipped: !!raw.meta.lowEyeOpen,
      skipReason: raw.meta.lowEyeOpen ? "low-eye-open" : null,
    });
    if (!result) return prev || null;
    this.last = result;
    this.lastAt = now;
    return result;
  }
}

// test-only helper；主路径使用 Avatar.setGaze 的 mirror 参数 + CSS 镜像。
export function mirrorGaze(gaze) {
  if (!gaze) return null;
  const cameraYaw = gaze.camera?.yawDeg ?? gaze.yawDeg;
  const headYaw = gaze.headLocal?.yawDeg ?? cameraYaw;
  const cameraDirection = directionFromAngles(-cameraYaw, gaze.camera?.pitchDeg ?? gaze.pitchDeg);
  const headDirection = directionFromAngles(-headYaw, gaze.headLocal?.pitchDeg ?? gaze.pitchDeg);
  return {
    ...gaze,
    yawDeg: -gaze.yawDeg,
    pitchDeg: gaze.pitchDeg,
    direction: cameraDirection,
    camera: {
      ...(gaze.camera || {}),
      yawDeg: -cameraYaw,
      pitchDeg: gaze.camera?.pitchDeg ?? gaze.pitchDeg,
      direction: cameraDirection,
    },
    headLocal: {
      ...(gaze.headLocal || {}),
      yawDeg: -headYaw,
      pitchDeg: gaze.headLocal?.pitchDeg ?? gaze.pitchDeg,
      direction: headDirection,
    },
    valid: true,
  };
}
