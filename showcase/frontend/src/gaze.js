// P2 gaze：LibreFace 2.0 权重当前不可达，先用 MediaPipe 478 虹膜几何 fallback。
// 输入 landmarks 为 MediaPipe 归一化坐标；输出固定 gaze 契约。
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

/**
 * MediaPipe 虹膜几何 fallback。
 * - origin.x/y：478 点包围盒中心
 * - origin.z：0..467 face landmarks 的平均 z
 * - yaw/pitch：虹膜中心相对眼睛中心的偏移；正 yaw 指向画面右，正 pitch 指向画面上
 * - direction：yaw/pitch 转单位向量，+x 右、+y 上、-z 前方
 * 返回 null 表示不可用；调用方保留 52 eyeLook 或上一帧。
 */
export function estimateIrisGaze(landmarks) {
  if (!Array.isArray(landmarks) || landmarks.length < 478) return null;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity, zSum = 0;
  for (let i = 0; i < 478; i++) {
    const p = landmarks[i];
    if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y)) return null;
    minX = Math.min(minX, p.x);
    minY = Math.min(minY, p.y);
    maxX = Math.max(maxX, p.x);
    maxY = Math.max(maxY, p.y);
    if (i < 468 && Number.isFinite(p.z)) zSum += p.z;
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

  const leftDx = (leftIris.x - leftCorners.x) / leftEyeW;
  const leftDy = (leftIris.y - leftCorners.y) / leftEyeW;
  const rightDx = (rightIris.x - rightCorners.x) / rightEyeW;
  const rightDy = (rightIris.y - rightCorners.y) / rightEyeW;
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

  return {
    origin: {
      x: (minX + maxX) / 2,
      y: (minY + maxY) / 2,
      z: zSum / 468,
    },
    direction,
    yawDeg,
    pitchDeg,
    source: "iris",
    confidence: clamp(confidence, 0.3, 1),
    valid: true,
  };
}

// test-only helper；主路径使用 Avatar.setGaze 的 mirror 参数 + CSS 镜像。
export function mirrorGaze(gaze) {
  if (!gaze) return null;
  const yawDeg = -gaze.yawDeg;
  const pitchDeg = gaze.pitchDeg;
  const yaw = (yawDeg * Math.PI) / 180;
  const pitch = (pitchDeg * Math.PI) / 180;
  return {
    ...gaze,
    yawDeg,
    pitchDeg,
    direction: unit(
      Math.sin(yaw) * Math.cos(pitch),
      Math.sin(pitch),
      -Math.cos(yaw) * Math.cos(pitch),
    ),
    valid: true,
  };
}
