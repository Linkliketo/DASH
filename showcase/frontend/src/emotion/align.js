// LibreFace 输入对齐：P3b-2 默认 eye-pair similarity。
// 与 P3b-1/对齐报告一致：33/263 眼角 -> 旋转 + 缩放 + 平移 -> 224x224。
// 不是官方 FaceImageAligner；不做透视/头姿补偿，风险见 doc/P3B2_ALIGNMENT.md。
export const ALIGN_SIZE = 224;
export const EYE_TARGET_DISTANCE = 74;

export function eyePairTransform(landmarks, width, height, targetEyeDistance = EYE_TARGET_DISTANCE) {
  const left = landmarks?.[33];
  const right = landmarks?.[263];
  if (!left || !right) throw new Error("eye landmarks missing");
  const lx = left.x * width;
  const ly = left.y * height;
  const rx = right.x * width;
  const ry = right.y * height;
  const dx = rx - lx;
  const dy = ry - ly;
  const eyeDistance = Math.hypot(dx, dy);
  if (!(eyeDistance > 1)) throw new Error("invalid eye distance");
  const angle = Math.atan2(dy, dx);
  return {
    angle,
    eyeDistance,
    scale: targetEyeDistance / eyeDistance,
    midX: (lx + rx) / 2,
    midY: (ly + ry) / 2,
    targetEyeDistance,
  };
}

export function alignFace(source, landmarks, options = {}) {
  const width = source?.videoWidth || source?.naturalWidth || source?.width;
  const height = source?.videoHeight || source?.naturalHeight || source?.height;
  if (!(width > 0) || !(height > 0)) throw new Error("invalid source dimensions");
  const t = eyePairTransform(landmarks, width, height, options.targetEyeDistance);
  const canvas = options.canvas || document.createElement("canvas");
  canvas.width = ALIGN_SIZE;
  canvas.height = ALIGN_SIZE;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = "#000";
  ctx.fillRect(0, 0, ALIGN_SIZE, ALIGN_SIZE);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.translate(ALIGN_SIZE / 2, ALIGN_SIZE / 2);
  ctx.rotate(-t.angle);
  ctx.scale(t.scale, t.scale);
  ctx.translate(-t.midX, -t.midY);
  ctx.drawImage(source, 0, 0, width, height);

  return {
    rgb: ctx.getImageData(0, 0, ALIGN_SIZE, ALIGN_SIZE).data,
    width: ALIGN_SIZE,
    height: ALIGN_SIZE,
    meta: {
      method: "eye-pair",
      landmarks: landmarks.length,
      source: [width, height],
      eyeDistance: t.eyeDistance,
      angleDeg: (t.angle * 180) / Math.PI,
      scale: t.scale,
      targetEyeDistance: t.targetEyeDistance,
      crop: "none",
    },
  };
}
