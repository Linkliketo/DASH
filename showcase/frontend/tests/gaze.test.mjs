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

function headYawMatrix(yawDeg, pitchDeg = 0) {
  const y = (yawDeg * Math.PI) / 180;
  const p = (pitchDeg * Math.PI) / 180;
  const cy = Math.cos(y), sy = Math.sin(y);
  const cp = Math.cos(p), sp = Math.sin(p);
  // R = Ry(yaw) * Rx(pitch), row-major 4x4; head -> camera.
  // MediaPipe head->camera: +yaw maps forward [0,0,-1] to +x (R = Ry(-yaw)).
  const r = [
    [cy, -sy * sp, -sy * cp, 0],
    [0, cp, -sp, 0],
    [sy, cy * sp, cy * cp, 0],
    [0, 0, 0, 1],
  ];
  // JS MediaPipe data is column-major; return it in that layout.
  return [
    r[0][0], r[1][0], r[2][0], r[3][0],
    r[0][1], r[1][1], r[2][1], r[3][1],
    r[0][2], r[1][2], r[2][2], r[3][2],
    r[0][3], r[1][3], r[2][3], r[3][3],
  ];
}

test("head compensation removes a matched head yaw", () => {
  const points = shiftIris(baseLandmarks(), 0.0355, 0);
  const camera = estimateIrisGaze(points);
  assert.ok(camera.yawDeg > 15 && camera.yawDeg < 25);
  const compensated = estimateIrisGaze(points, {
    headMatrix: headYawMatrix(camera.yawDeg),
    headEuler: { x: 0, y: camera.yawDeg, z: 0 },
  });
  assert.equal(compensated.headCompensation, "matrix");
  assert.ok(Math.abs(compensated.headLocal.yawDeg) < 0.5);
  assert.ok(Math.abs(compensated.camera.yawDeg - camera.yawDeg) < 1e-6);
  assert.ok(Math.abs(compensated.headLocal.direction.y) < 1e-6);
});

test("head compensation fallback uses headEuler and marks the method", () => {
  const points = shiftIris(baseLandmarks(), 0.0355, 0);
  const camera = estimateIrisGaze(points);
  const compensated = estimateIrisGaze(points, { headEuler: { x: 0, y: camera.yawDeg, z: 0 } });
  assert.equal(compensated.headCompensation, "euler");
  assert.ok(Math.abs(compensated.headLocal.yawDeg) < 0.5);
});

test("no head pose keeps headLocal equal to camera and never produces NaN", () => {
  const gaze = estimateIrisGaze(shiftIris(baseLandmarks(), 0.01, -0.01));
  assert.equal(gaze.headCompensation, "none");
  assert.equal(gaze.headLocal.yawDeg, gaze.camera.yawDeg);
  assert.ok(Number.isFinite(gaze.headLocal.yawDeg));
  const invalid = estimateIrisGaze(shiftIris(baseLandmarks(), 0.01, 0), { headMatrix: new Array(16).fill(NaN) });
  assert.equal(invalid.headCompensation, "none");
  assert.ok(Number.isFinite(invalid.headLocal.yawDeg));
});

test("mirror flips both camera and headLocal yaw", () => {
  const points = shiftIris(baseLandmarks(), 0.02, -0.01);
  const gaze = estimateIrisGaze(points, { headEuler: { x: 0, y: 10, z: 0 } });
  const mirrored = mirrorGaze(gaze);
  assert.equal(mirrored.camera.yawDeg, -gaze.camera.yawDeg);
  assert.equal(mirrored.headLocal.yawDeg, -gaze.headLocal.yawDeg);
  assert.equal(mirrored.camera.pitchDeg, gaze.camera.pitchDeg);
  assert.equal(mirrored.headLocal.pitchDeg, gaze.headLocal.pitchDeg);
});

test("head compensation removes a matched head pitch", () => {
  const points = shiftIris(baseLandmarks(), 0, -0.01);
  const camera = estimateIrisGaze(points);
  assert.ok(camera.pitchDeg > 0);
  const compensated = estimateIrisGaze(points, {
    headMatrix: headYawMatrix(0, camera.pitchDeg),
    headEuler: { x: -camera.pitchDeg, y: 0, z: 0 },
  });
  assert.equal(compensated.headCompensation, "matrix");
  assert.ok(Math.abs(compensated.headLocal.pitchDeg) < 0.5);
  assert.ok(Math.abs(compensated.headLocal.yawDeg) < 0.5);
});
