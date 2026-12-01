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

function rotationMatrix(yawDeg, pitchDeg = 0, rollDeg = 0) {
  const y = (yawDeg * Math.PI) / 180;
  const p = (pitchDeg * Math.PI) / 180;
  const r = (rollDeg * Math.PI) / 180;
  const cy = Math.cos(y), sy = Math.sin(y);
  const cp = Math.cos(p), sp = Math.sin(p);
  const cr = Math.cos(r), sr = Math.sin(r);
  const matrix = [
    [cr * cy, cr * sy * sp - sr * cp, cr * sy * cp + sr * sp, 0],
    [sr * cy, sr * sy * sp + cr * cp, sr * sy * cp - cr * sp, 0],
    [-sy, cy * sp, cy * cp, 0],
    [0, 0, 0, 1],
  ];
  // MediaPipe Tasks data is column-major.
  return [
    matrix[0][0], matrix[1][0], matrix[2][0], matrix[3][0],
    matrix[0][1], matrix[1][1], matrix[2][1], matrix[3][1],
    matrix[0][2], matrix[1][2], matrix[2][2], matrix[3][2],
    matrix[0][3], matrix[1][3], matrix[2][3], matrix[3][3],
  ];
}

function eulerFromMatrixData(data) {
  const deg = 180 / Math.PI;
  return {
    x: Math.atan2(data[6], data[10]) * deg,
    y: Math.atan2(-data[2], Math.hypot(data[0], data[1])) * deg,
    z: Math.atan2(data[1], data[0]) * deg,
  };
}

test("head compensation removes a matched head yaw", () => {
  const points = shiftIris(baseLandmarks(), 0.0355, 0);
  const camera = estimateIrisGaze(points);
  assert.ok(camera.yawDeg > 15 && camera.yawDeg < 25);
  const matrix = rotationMatrix(-camera.yawDeg);
  const compensated = estimateIrisGaze(points, {
    headMatrix: matrix,
    headEuler: eulerFromMatrixData(matrix),
  });
  assert.equal(compensated.headCompensation, "matrix");
  assert.ok(Math.abs(compensated.headLocal.yawDeg) < 0.5);
  assert.ok(Math.abs(compensated.camera.yawDeg - camera.yawDeg) < 1e-6);
  assert.ok(Math.abs(compensated.headLocal.direction.y) < 1e-6);
});

test("head compensation fallback uses headEuler and marks the method", () => {
  const points = shiftIris(baseLandmarks(), 0.0355, 0);
  const camera = estimateIrisGaze(points);
  const matrix = rotationMatrix(-camera.yawDeg);
  const compensated = estimateIrisGaze(points, { headEuler: eulerFromMatrixData(matrix) });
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
  const matrix = rotationMatrix(0, camera.pitchDeg);
  const compensated = estimateIrisGaze(points, {
    headMatrix: matrix,
    headEuler: eulerFromMatrixData(matrix),
  });
  assert.equal(compensated.headCompensation, "matrix");
  assert.ok(Math.abs(compensated.headLocal.pitchDeg) < 0.5);
  assert.ok(Math.abs(compensated.headLocal.yawDeg) < 0.5);
});


test("matrix and euler fallback agree for combined yaw pitch roll", () => {
  const points = shiftIris(baseLandmarks(), 0.01, -0.008);
  const matrix = rotationMatrix(24, 17, 9);
  const euler = eulerFromMatrixData(matrix);
  const byMatrix = estimateIrisGaze(points, { headMatrix: matrix });
  const byEuler = estimateIrisGaze(points, { headEuler: euler });
  assert.equal(byMatrix.headCompensation, "matrix");
  assert.equal(byEuler.headCompensation, "euler");
  assert.ok(Math.abs(byMatrix.headLocal.yawDeg - byEuler.headLocal.yawDeg) < 1e-6);
  assert.ok(Math.abs(byMatrix.headLocal.pitchDeg - byEuler.headLocal.pitchDeg) < 1e-6);
});
