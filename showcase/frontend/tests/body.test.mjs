import test from "node:test";
import assert from "node:assert/strict";
import { bodySchedule, toHands, toPose } from "../src/perception.js";
import { processVideo } from "../src/video/pipeline.js";
import { modelKind, verifyEntry } from "../src/modelstore.js";

function posePoints(count = 33) {
  return Array.from({ length: count }, (_, i) => ({
    x: i / 100,
    y: i / 200,
    z: -i / 300,
    visibility: i % 2 ? 0.75 : 0.25,
  }));
}

test("toPose returns flat 33x4 image/world and null for no pose", () => {
  const pose = toPose({ landmarks: [posePoints()], worldLandmarks: [posePoints()] });
  assert.equal(pose.poseImage.length, 33 * 4);
  assert.equal(pose.poseWorld.length, 33 * 4);
  assert.equal(pose.poseImage[3], 0.25);
  assert.equal(pose.poseImage[7], 0.75);
  assert.equal(toPose({ landmarks: [] }), null);
});

test("toHands handles no hand, one hand, and two hands", () => {
  assert.deepEqual(toHands({}), { left: null, right: null });
  assert.deepEqual(toHands({ landmarks: [] }), { left: null, right: null });

  const one = toHands({
    landmarks: [posePoints(21)],
    handednesses: [[{ categoryName: "Left" }]],
  });
  assert.equal(one.left.length, 21 * 3);
  assert.equal(one.right, null);

  const noHandedness = toHands({ landmarks: [posePoints(21)] });
  assert.equal(noHandedness.left.length, 21 * 3);
  assert.equal(noHandedness.right, null);

  const two = toHands({
    landmarks: [posePoints(21), posePoints(21)],
    handednesses: [[{ categoryName: "Left" }], [{ categoryName: "Right" }]],
  });
  assert.equal(two.left.length, 21 * 3);
  assert.equal(two.right.length, 21 * 3);
});

class FakeVideo {
  constructor() {
    this.duration = 0.8;
    this.videoWidth = 640;
    this.videoHeight = 480;
    this.currentTime = 0;
    this.listeners = new Map();
  }
  pause() {}
  addEventListener(type, fn) { this.listeners.set(type, fn); }
  removeEventListener(type) { this.listeners.delete(type); }
  set currentTime(value) {
    this._currentTime = value;
    queueMicrotask(() => this.listeners.get("seeked")?.());
  }
  get currentTime() { return this._currentTime ?? 0; }
}

test("processVideo staggers pose/hand and keeps face timestamps", async () => {
  const poseCalls = [];
  const handCalls = [];
  const faceCalls = [];
  const face = {
    async infer(_video, ts) {
      faceCalls.push(ts);
      return { landmarks: [{ x: 0.5, y: 0.5, z: 0 }], blendshapes: [], headEuler: null };
    },
  };
  const pose = {
    detect(_video) {
      poseCalls.push(1);
      return { landmarks: [posePoints()], worldLandmarks: [posePoints()] };
    },
  };
  const hand = {
    detect(_video) {
      handCalls.push(1);
      return { landmarks: [posePoints(21)], handednesses: [[{ categoryName: "Left" }]] };
    },
  };
  const frames = await processVideo(new FakeVideo(), face, {
    strideMs: 66,
    poseLandmarker: pose,
    handLandmarker: hand,
  });
  assert.equal(faceCalls.length, 13);
  assert.equal(poseCalls.length, 5); // i = 0, 3, 6, 9, 12
  assert.equal(handCalls.length, 4); // i = 1, 4, 7, 10
  assert.equal(frames[0].poseImage.length, 33 * 4);
  assert.equal(frames[0].hands, undefined);
  assert.equal(frames[1].hands.left.length, 21 * 3);
  assert.equal(frames[3].poseImage.length, 33 * 4);
});

test("aux pose/hand entries stay out of the face model selector", () => {
  assert.equal(modelKind({ kind: "perception" }), "perception");
  assert.equal(modelKind({ kind: "avatar" }), "avatar");
  assert.equal(modelKind({ kind: "aux", role: "pose" }), "aux");
  assert.equal(modelKind({ kind: "aux", role: "hand" }), "aux");
});

test("bodySchedule never schedules pose and hand on the same frame", () => {
  let poses = 0;
  let hands = 0;
  for (let i = 0; i < 12; i++) {
    const schedule = bodySchedule(i);
    assert.equal(schedule.pose && schedule.hand, false, `frame ${i}`);
    if (schedule.pose) poses++;
    if (schedule.hand) hands++;
  }
  assert.equal(poses, 4);
  assert.equal(hands, 4);
});

test("manifest-backed model integrity checks size and SHA-256", async () => {
  const blob = new Blob([new TextEncoder().encode("abc")]);
  assert.equal(await verifyEntry({ sizeBytes: 3 }, blob), true);
  assert.equal(await verifyEntry({ sizeBytes: 4 }, blob), false);
  assert.equal(await verifyEntry({
    sizeBytes: 3,
    sha256: "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
  }, blob), true);
  assert.equal(await verifyEntry({ sizeBytes: 3, sha256: "00" }, blob), false);
});

test("processVideo honors an aborted video run", async () => {
  const controller = new AbortController();
  controller.abort();
  const face = { async infer() { throw new Error("should not run"); } };
  await assert.rejects(
    () => processVideo(new FakeVideo(), face, { signal: controller.signal }),
    (error) => error.name === "AbortError",
  );
});
