import test from "node:test";
import assert from "node:assert/strict";
import { estimateIrisGaze, GazeTracker, constrainGazeEllipse, GAZE_TRACKER_DEFAULTS } from "../src/gaze.js";

function baseLandmarks() {
  const points = Array.from({ length: 478 }, (_, i) => ({
    x: 0.35 + (i % 10) * 0.02,
    y: 0.35 + Math.floor(i / 10) * 0.02,
    z: -0.01,
  }));
  const set = (i, x, y, z = -0.01) => { points[i] = { x, y, z }; };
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

test("P5b origin is eye-center midpoint and ignores mouth/cheek landmarks", () => {
  const a = baseLandmarks();
  const b = baseLandmarks();
  b[13] = { x: 0.90, y: 0.90, z: 0.2 }; // mouth
  b[1] = { x: 0.20, y: 0.20, z: -0.2 }; // nose
  const ga = estimateIrisGaze(a);
  const gb = estimateIrisGaze(b);
  assert.equal(ga.meta.originMethod, "eye-center-midpoint");
  assert.ok(Math.abs(ga.origin.x - (0.38 + 0.46 + 0.54 + 0.62) / 4) < 1e-9);
  assert.ok(Math.abs(ga.origin.y - 0.5) < 1e-9);
  assert.ok(Math.abs(ga.origin.z - gb.origin.z) < 1e-9);
  assert.ok(Math.abs(ga.origin.x - gb.origin.x) < 1e-9);
});

test("P5b ellipse constraint is radial, not independent axis clamp", () => {
  const c = constrainGazeEllipse(30, 20, 30, 20);
  assert.equal(c.limited, true);
  assert.ok(Math.hypot(c.yawDeg / 30, c.pitchDeg / 20) <= 1 + 1e-9);
  assert.ok(c.yawDeg < 30 && c.pitchDeg < 20);
  const inside = constrainGazeEllipse(10, 5, 30, 20);
  assert.equal(inside.limited, false);
});

test("P5b tracker bounds single-step origin/camera/head jumps", () => {
  const tracker = new GazeTracker();
  let prev = null;
  let last = null;
  for (let i = 0; i < 8; i++) {
    const pts = shiftIris(baseLandmarks(), 0.02 * (i % 2), 0);
    const g = tracker.update(pts, { headEuler: { x: i * 8, y: i * 10, z: 0 } });
    assert.ok(g && Number.isFinite(g.origin.x) && Number.isFinite(g.camera.yawDeg) && Number.isFinite(g.headLocal.yawDeg));
    if (prev) {
      assert.ok(Math.abs(g.origin.x - prev.origin.x) <= GAZE_TRACKER_DEFAULTS.maxOriginStep + 1e-9);
      assert.ok(Math.abs(g.camera.yawDeg - prev.camera.yawDeg) <= GAZE_TRACKER_DEFAULTS.maxCameraStep + 1e-9);
      assert.ok(Math.abs(g.headLocal.yawDeg - prev.headLocal.yawDeg) <= GAZE_TRACKER_DEFAULTS.maxHeadStep + 1e-9);
    }
    prev = g; last = g;
  }
  assert.ok(last.camera && last.headLocal && last.raw);
});

test("P5b low eye opening holds smoothed direction and reports skip reason", () => {
  const tracker = new GazeTracker();
  const open = baseLandmarks();
  const g1 = tracker.update(open);
  const narrowed = baseLandmarks();
  // move corners closer -> eye opening below baseline 0.65
  narrowed[133] = { ...narrowed[133], x: 0.40 };
  narrowed[263] = { ...narrowed[263], x: 0.60 };
  const g2 = tracker.update(narrowed);
  assert.equal(g2.meta.skipReason, "low-eye-open");
  assert.equal(g2.camera.yawDeg, g1.camera.yawDeg);
  assert.equal(g2.headLocal.yawDeg, g1.headLocal.yawDeg);
});

test("P5b no-face resets tracker and no-head falls back to camera", () => {
  const tracker = new GazeTracker();
  assert.equal(tracker.update(null), null);
  const g = tracker.update(baseLandmarks());
  assert.equal(g.headCompensation, "none");
  assert.equal(g.headLocal.yawDeg, g.camera.yawDeg);
  assert.ok(Number.isFinite(g.origin.z));
});

test("P5b no-face reset prevents next face from reusing old tracker state", () => {
  const tracker = new GazeTracker();
  const a = shiftIris(baseLandmarks(), 0.02, 0);
  const b = shiftIris(baseLandmarks(), -0.02, 0);
  const first = tracker.update(a);
  assert.ok(first);
  assert.equal(tracker.update(null), null);
  const afterGap = tracker.update(b);
  assert.ok(afterGap);
  // After a reset the first face must be raw, not EMA-blended with the old face.
  assert.ok(Math.abs(afterGap.origin.x - afterGap.raw.origin.x) < 1e-9);
  assert.ok(Math.abs(afterGap.origin.y - afterGap.raw.origin.y) < 1e-9);
});
