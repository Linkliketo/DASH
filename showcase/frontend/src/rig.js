// 骨骼驱动层：Kalidokit（规则式 IK）landmarks → VRM 骨骼旋转。
// 骨骼映射表照搬自已验证的 viewer/index.html。
// 注意：kalidokit.es.js 的导出名是 Pose / Hand（不是 PoseSolver / HandSolver）。
import { Hand, Pose } from "../vendor/kalidokit.es.js";

const BONES = {
  Hips: "hips",
  Spine: "spine",
  Chest: "chest",
  Neck: "neck",
  Head: "head",
  LeftUpperArm: "leftUpperArm",
  LeftLowerArm: "leftLowerArm",
  LeftHand: "leftHand",
  RightUpperArm: "rightUpperArm",
  RightLowerArm: "rightLowerArm",
  RightHand: "rightHand",
  LeftUpperLeg: "leftUpperLeg",
  LeftLowerLeg: "leftLowerLeg",
  RightUpperLeg: "rightUpperLeg",
  RightLowerLeg: "rightLowerLeg",
};

const FINGERS = ["Thumb", "Index", "Middle", "Ring", "Little"];

function handMap(side) {
  const m = { [side + "Wrist"]: side === "Left" ? "leftHand" : "rightHand" };
  for (const f of FINGERS) {
    for (const s of ["Proximal", "Intermediate", "Distal"]) {
      m[side + f + s] = (side === "Left" ? "left" : "right") + f + s;
    }
  }
  return m;
}
const HAND_LEFT = handMap("Left");
const HAND_RIGHT = handMap("Right");

// flat [x,y,z(,visibility)...] → Kalidokit 需要的 [{x,y,z,...}]
function toPoints(flat, stride) {
  if (!flat) return null;
  const out = [];
  for (let i = 0; i + stride <= flat.length; i += stride) {
    const p = { x: flat[i], y: flat[i + 1], z: flat[i + 2] };
    if (stride === 4) p.visibility = flat[i + 3];
    out.push(p);
  }
  return out;
}

function setBone(node, rot) {
  if (!node || !rot) return;
  node.rotation.set(rot.x ?? 0, rot.y ?? 0, rot.z ?? 0);
  node.quaternion.setFromEuler(node.rotation);
}

export class Rig {
  constructor(vrm) {
    this.vrm = vrm;
  }

  _bone(name) {
    return this.vrm.humanoid?.getNormalizedBoneNode(name) ?? null;
  }

  resetBody() {
    for (const boneName of Object.values(BONES)) {
      setBone(this._bone(boneName), { x: 0, y: 0, z: 0 });
    }
  }

  resetHands() {
    for (const map of [HAND_LEFT, HAND_RIGHT]) {
      for (const boneName of Object.values(map)) {
        setBone(this._bone(boneName), { x: 0, y: 0, z: 0 });
      }
    }
  }

  // poseImage / poseWorld: flat 33×4（契约 v2）
  applyPose(poseImageFlat, poseWorldFlat) {
    const image = toPoints(poseImageFlat, 4);
    const world = toPoints(poseWorldFlat, 4);
    if (!image || !world || !this.vrm) {
      this.resetBody();
      return;
    }
    // 关键驱动点（双肩 + 双髋）可见度不足时回静止，防垃圾姿态炸网格
    const keyVis = [11, 12, 23, 24].reduce((s, i) => s + (image[i]?.visibility ?? 0), 0) / 4;
    if (keyVis < 0.5) {
      this.resetBody();
      return;
    }
    try {
      const rigged = Pose.solve(world, image, { runtime: "mediapipe" });
      if (!rigged) {
        this.resetBody();
        return;
      }
      // 不应用 Hips 位移：demo 场景人始终在镜头前居中，世界坐标噪声会把模型推出画面；
      // 转身 / 前倾由 Hips / Spine 旋转表达已经足够。
      for (const [key, boneName] of Object.entries(BONES)) {
        const part = rigged[key];
        if (part) setBone(this._bone(boneName), part.rotation || part);
      }
    } catch {
      this.resetBody();
    }
  }

  // hands: {left: flat 21×3 | null, right: flat 21×3 | null}
  applyHands(hands) {
    if (!this.vrm) return;
    for (const [side, map] of [["left", HAND_LEFT], ["right", HAND_RIGHT]]) {
      const pts = toPoints(hands?.[side], 3);
      if (!pts || pts.some((p) => !Number.isFinite(p.x) || !Number.isFinite(p.y) || !Number.isFinite(p.z))) {
        for (const boneName of Object.values(map)) setBone(this._bone(boneName), { x: 0, y: 0, z: 0 });
        continue;
      }
      try {
        const kalidoSide = side === "left" ? "Left" : "Right";
        const rigged = Hand.solve(pts, kalidoSide);
        if (!rigged) {
          for (const boneName of Object.values(map)) setBone(this._bone(boneName), { x: 0, y: 0, z: 0 });
          continue;
        }
        for (const [key, boneName] of Object.entries(map)) {
          const part = rigged[key];
          if (part) setBone(this._bone(boneName), part.rotation || part);
        }
      } catch {
        for (const boneName of Object.values(map)) setBone(this._bone(boneName), { x: 0, y: 0, z: 0 });
      }
    }
  }
}
