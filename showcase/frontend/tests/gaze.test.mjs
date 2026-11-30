import test from "node:test";
import assert from "node:assert/strict";
import { estimateIrisGaze, mirrorGaze } from "../src/gaze.js";

function baseLandmarks() {
  const points = Array.from({ length: 478 }, (_, i) => ({
    x: 0.35 + (i % 10) * 0.02,
    y: 0.35 + Math.floor(i / 10) * 0.02,
    z: -0.01,
  }));
  const set = (i, x, y) => { points[i] = { x, y, z: -0.01 }; };
  // left eye corners 33/133; right 362/263
  set(33, 0.38, 0.50); set(133, 0.46, 0.50);
  set(362, 0.54, 0.50); set(263, 0.62, 0.50);
  for (let i = 468; i <= 472; i++) set(i, 0.42, 0.50);
  for (let i = 473; i <= 477; i++) set(i, 0.58, 0.50);
  return points;
}

function shiftIris(points, dx, dy) {
  for (let i = 468; i <= 477; i++) points[i] = { ...points[i], x: points[i].x + dx, y: points[i].y + dy };
  return points;
}

test("iris gaze signs: right positive yaw, up positive pitch", () => {
  const right = estimateIrisGaze(shiftIris(baseLandmarks(), 0.01, 0));
  assert.equal(right.source, "iris");
  assert.equal(right.valid, true);
  assert.ok(right.yawDeg > 0);
  assert.ok(Math.abs(right.pitchDeg) < 1e-6);
  assert.ok(Math.abs(Math.hypot(right.direction.x, right.direction.y, right.direction.z) - 1) < 1e-6);

  const up = estimateIrisGaze(shiftIris(baseLandmarks(), 0, -0.01));
  assert.ok(up.pitchDeg > 0);

  const left = estimateIrisGaze(shiftIris(baseLandmarks(), -0.01, 0));
  assert.ok(left.yawDeg < 0);
});

test("iris gaze mirror flips yaw but not pitch", () => {
  const gaze = estimateIrisGaze(shiftIris(baseLandmarks(), 0.01, -0.01));
  const mirrored = mirrorGaze(gaze);
  assert.equal(mirrored.yawDeg, -gaze.yawDeg);
  assert.equal(mirrored.pitchDeg, gaze.pitchDeg);
  assert.equal(mirrored.source, "iris");
  assert.ok(Math.abs(Math.hypot(mirrored.direction.x, mirrored.direction.y, mirrored.direction.z) - 1) < 1e-6);
});

test("low-confidence or edge iris geometry returns null", () => {
  const points = shiftIris(baseLandmarks(), 0.05, 0);
  assert.equal(estimateIrisGaze(points), null);
});

test("iris gaze returns null without valid irises", () => {
  const points = baseLandmarks();
  points[468] = undefined;
  assert.equal(estimateIrisGaze(points), null);
  assert.equal(estimateIrisGaze([]), null);
});
