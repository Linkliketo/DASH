// 浏览器内感知层：MediaPipe Tasks JS FaceLandmarker。
// 与 Python 后端是同一模型（face_landmarker.task），输出对齐现有 applyFrame 契约：
//   { blendshapes: [{categoryName, score}], landmarks: [{x,y,z}×478], headEuler: {x,y,z} }
// headEuler 来自 Tasks JS 的 facialTransformationMatrixes（4x4 变换矩阵），
// 比服务端的 solvePnP 近似更准。
import {
  FaceLandmarker,
  FilesetResolver,
  HandLandmarker,
  PoseLandmarker,
} from "../vendor/vision/vision_bundle.mjs?v=22";

let _fileset = null;

async function fileset() {
  if (!_fileset) {
    _fileset = await FilesetResolver.forVisionTasks("vendor/vision/wasm");
  }
  return _fileset;
}

// modelBuffer: Uint8Array（modelstore 下载/缓存的 .task 内容）
export async function createFaceLandmarker(modelBuffer, runningMode) {
  const fs = await fileset();
  return FaceLandmarker.createFromOptions(fs, {
    baseOptions: { modelAssetBuffer: modelBuffer, delegate: "CPU" },
    runningMode, // "VIDEO" | "IMAGE"
    numFaces: 1,
    outputFaceBlendshapes: true,
    outputFacialTransformationMatrixes: true,
  });
}

// PoseLandmarker / HandLandmarker：全身模式按需创建，不影响 FaceLandmarker。
export async function createPoseLandmarker(modelBuffer, runningMode) {
  const fs = await fileset();
  return PoseLandmarker.createFromOptions(fs, {
    baseOptions: { modelAssetBuffer: modelBuffer, delegate: "CPU" },
    runningMode,
    numPoses: 1,
    minPoseDetectionConfidence: 0.5,
    minPosePresenceConfidence: 0.5,
    minTrackingConfidence: 0.5,
    outputSegmentationMasks: false,
  });
}

export async function createHandLandmarker(modelBuffer, runningMode) {
  const fs = await fileset();
  return HandLandmarker.createFromOptions(fs, {
    baseOptions: { modelAssetBuffer: modelBuffer, delegate: "CPU" },
    runningMode,
    numHands: 2,
    minHandDetectionConfidence: 0.5,
    minHandPresenceConfidence: 0.5,
    minTrackingConfidence: 0.5,
  });
}

function flattenPoints(points, stride) {
  if (!Array.isArray(points) || !points.length) return null;
  const out = new Float32Array(points.length * stride);
  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    out[i * stride] = p.x;
    out[i * stride + 1] = p.y;
    out[i * stride + 2] = p.z;
    if (stride === 4) out[i * stride + 3] = Number.isFinite(p.visibility) ? p.visibility : 1;
  }
  return out;
}

export function toPose(result) {
  const image = result?.landmarks?.[0];
  if (!image) return null;
  return {
    poseImage: flattenPoints(image, 4),
    poseWorld: flattenPoints(result.worldLandmarks?.[0], 4),
  };
}

// B 模式调度：pose 与 hand 互斥；两者都保持 3 帧级更新。
export function bodySchedule(index) {
  return { pose: index % 3 === 0, hand: index % 3 === 1 };
}

export function toHands(result) {
  const list = result?.landmarks;
  if (!Array.isArray(list) || !list.length) return { left: null, right: null };
  const handedness = result.handednesses ?? result.handedness ?? [];
  const hands = { left: null, right: null };
  for (let i = 0; i < list.length; i++) {
    const side = handedness[i]?.[0]?.categoryName;
    const flat = flattenPoints(list[i], 3);
    if (!flat) continue;
    if (side === "Left" && !hands.left) hands.left = flat;
    else if (side === "Right" && !hands.right) hands.right = flat;
    else if (!hands.left) hands.left = flat;
    else if (!hands.right) hands.right = flat;
  }
  return hands;
}


// 4x4 列主序变换矩阵 → 头部欧拉角（度）
function eulerFromMatrix(data) {
  if (!data || data.length < 16) return null;
  const deg = 180 / Math.PI;
  return {
    x: Math.atan2(data[6], data[10]) * deg,
    y: Math.atan2(-data[2], Math.hypot(data[0], data[1])) * deg,
    z: Math.atan2(data[1], data[0]) * deg,
  };
}

// Tasks JS 结果 → 前端通用帧格式；无人脸返回 null
// aspect 用于 GNM 等依赖图像宽高比的 backend；MediaPipe adapter 会从输入媒体计算。
export function toFrame(result, aspect = null) {
  const face = result?.faceLandmarks?.[0];
  if (!face) return null;
  return {
    blendshapes: result.faceBlendshapes?.[0]?.categories ?? null,
    landmarks: face,
    // 头姿补偿优先使用原始 4x4；headEuler 仅作 fallback。
    headMatrix: result.facialTransformationMatrixes?.[0]?.data ?? null,
    headEuler: eulerFromMatrix(result.facialTransformationMatrixes?.[0]?.data),
    aspect: Number.isFinite(aspect) && aspect > 0 ? aspect : null,
  };
}
