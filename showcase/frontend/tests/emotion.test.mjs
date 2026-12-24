import test from "node:test";
import assert from "node:assert/strict";
import {
  AU_INTENSITY_KEYS,
  AU_PRESENCE_KEYS,
  EMOTION_KEYS,
  EMOTION_LABELS,
  softmax,
  feSigmoidRaw,
  normalizeEmotion,
  topEmotions,
  emotionToCats,
  clampAu,
  auPresence,
} from "../src/emotion/labels.js";
import { ALIGN_SIZE, alignFace, eyePairTransform, rgbaToRgb } from "../src/emotion/align.js";
import { LiveGate } from "../src/emotion/runtime.js";

test("emotion contract keeps all 8 classes including contempt", () => {
  assert.equal(EMOTION_KEYS.length, 8);
  assert.ok(EMOTION_KEYS.includes("contempt"));
  assert.equal(EMOTION_LABELS.contempt, "Contempt");
  assert.equal(new Set(EMOTION_KEYS).size, 8);
});

test("FE raw sigmoid is retained and display uses L1 relative distribution", () => {
  const raw = [0.10, 0.22, 0.08, 0.11, 0.09, 0.12, 0.14, 0.14];
  assert.deepEqual(feSigmoidRaw(raw), raw);
  const result = normalizeEmotion(raw);
  assert.deepEqual(Object.values(result.emotionRaw), raw);
  assert.ok(Math.abs(result.emotionSum - raw.reduce((a, b) => a + b, 0)) < 1e-9);
  const normalized = Object.values(result.emotion);
  assert.ok(Math.abs(normalized.reduce((a, b) => a + b, 0) - 1) < 1e-9);
  assert.deepEqual(normalized, raw.map((value) => value / result.emotionSum));
  // FE output is multi-label sigmoid; never apply softmax to it.
  assert.notDeepEqual(normalized, softmax(raw));
  assert.ok(normalized.every(Number.isFinite));
});

test("normalized emotion top3 and readout cats stay consistent", () => {
  const result = normalizeEmotion([0.05, 0.9, 0.02, 0.3, 0.01, 0.01, 0.6, 0.02]);
  const cats = emotionToCats(EMOTION_KEYS.map((key) => result.emotion[key]));
  const top = topEmotions(cats.map((c) => c.score), 3);
  assert.deepEqual(result.top3.map((item) => item.key), ["happiness", "anger", "surprise"]);
  assert.deepEqual(top.map((item) => item.key), result.top3.map((item) => item.key));
  for (const item of result.top3) {
    assert.ok(Math.abs(item.score - result.emotion[item.key]) < 1e-9);
  }
});

test("extreme sigmoid values stay finite and normalized", () => {
  for (const raw of [
    [0, 0, 0, 0, 0, 0, 0, 0],
    [0, 1, 0, 0, 0, 0, 0, 0],
    [1, 1, 1, 1, 1, 1, 1, 1],
  ]) {
    const result = normalizeEmotion(raw);
    const values = Object.values(result.emotion);
    assert.ok(values.every(Number.isFinite));
    assert.ok(Math.abs(values.reduce((a, b) => a + b, 0) - 1) < 1e-9);
    assert.equal(result.emotionSum, raw.reduce((a, b) => a + b, 0));
  }
  const zero = normalizeEmotion([0, 0, 0, 0, 0, 0, 0, 0]);
  assert.ok(Object.values(zero.emotion).every((value) => Math.abs(value - 0.125) < 1e-9));
  const single = normalizeEmotion([0, 1, 0, 0, 0, 0, 0, 0]);
  assert.equal(single.emotion.happiness, 1);
  assert.equal(single.top3[0].key, "happiness");
  const ones = normalizeEmotion([1, 1, 1, 1, 1, 1, 1, 1]);
  assert.ok(Object.values(ones.emotion).every((value) => Math.abs(value - 0.125) < 1e-9));
});

test("raw above one is preserved and not clamped before normalization", () => {
  const result = normalizeEmotion([0, 2, 0, 0, 0, 0, 0, 0]);
  assert.equal(result.emotionRaw.happiness, 2);
  assert.equal(result.emotion.happiness, 1);
  assert.equal(result.emotionSum, 2);
});

test("live gate blocks concurrent calls during delayed ensure", async () => {
  const gate = new LiveGate();
  let active = 0;
  let maxActive = 0;
  async function delayedCall() {
    if (!gate.tryStart()) return;
    active++;
    maxActive = Math.max(maxActive, active);
    await new Promise((resolve) => setTimeout(resolve, 10)); // simulate ensure()
    active--;
    gate.finish();
  }
  await Promise.all([delayedCall(), delayedCall(), delayedCall()]);
  assert.equal(maxActive, 1);
});

test("softmax and top3 never drop the eighth class", () => {
  const p = softmax([0, 0, 0, 0, 0, 0, 0, 10]);
  assert.equal(p.length, 8);
  assert.ok(Math.abs(p.reduce((a, b) => a + b, 0) - 1) < 1e-9);
  const top = topEmotions(p, 3);
  assert.equal(top[0].key, "contempt");
  assert.equal(top.length, 3);
});

test("emotionToCats preserves fixed track order", () => {
  const p = Array.from({ length: 8 }, (_, i) => i / 28);
  const cats = emotionToCats(p);
  assert.deepEqual(cats.map((c) => c.categoryName), EMOTION_KEYS);
});

test("AU intensity and presence label sets are distinct", () => {
  assert.notDeepEqual(AU_INTENSITY_KEYS, AU_PRESENCE_KEYS);
  assert.equal(AU_INTENSITY_KEYS.length, 12);
  assert.equal(AU_PRESENCE_KEYS.length, 12);
  assert.ok(AU_INTENSITY_KEYS.includes("5"));
  assert.ok(!AU_INTENSITY_KEYS.includes("7"));
  assert.ok(AU_PRESENCE_KEYS.includes("7"));
  assert.ok(!AU_PRESENCE_KEYS.includes("5"));
});

test("AU intensity clamps to 0..5 and does not invent values", () => {
  const out = clampAu([-1, 0.4, 9, null], ["1", "2", "4", "5"]);
  assert.equal(out["1"], 0);
  assert.equal(out["2"], 0.4);
  assert.equal(out["4"], 5);
  assert.equal(out["5"], null);
});

test("AU presence threshold is 0.5", () => {
  const out = auPresence([0.49, 0.5, 0.8, null], ["1", "2", "4", "6"]);
  assert.equal(out["1"], false);
  assert.equal(out["2"], true);
  assert.equal(out["4"], true);
  assert.equal(out["6"], null);
});

test("eye-pair transform rotates, scales and centers", () => {
  const lm = new Array(478);
  lm[33] = { x: 0.4, y: 0.5 };
  lm[263] = { x: 0.6, y: 0.5 };
  const t = eyePairTransform(lm, 100, 100, 74);
  assert.equal(t.angle, 0);
  assert.equal(t.eyeDistance, 20);
  assert.equal(t.scale, 74 / 20);
  assert.equal(t.midX, 50);
  assert.equal(t.midY, 50);
});

test("eye-pair transform rejects missing or degenerate eyes", () => {
  assert.throws(() => eyePairTransform([], 100, 100), /eye landmarks/);
  const lm = new Array(478);
  lm[33] = { x: 0.5, y: 0.5 };
  lm[263] = { x: 0.5, y: 0.5 };
  assert.throws(() => eyePairTransform(lm, 100, 100), /eye distance/);
});

test("rgbaToRgb drops alpha and preserves RGB order", () => {
  const rgba = new Uint8ClampedArray([10, 20, 30, 255, 40, 50, 60, 128]);
  assert.deepEqual(Array.from(rgbaToRgb(rgba, 2)), [10, 20, 30, 40, 50, 60]);
  assert.throws(() => rgbaToRgb(new Uint8ClampedArray(4), 2), /invalid RGBA/);
});

test("alignFace returns RGB24 buffer, not canvas RGBA", () => {
  const n = ALIGN_SIZE * ALIGN_SIZE;
  const rgba = new Uint8ClampedArray(n * 4);
  for (let i = 0; i < n; i++) {
    rgba[i * 4] = i & 255;
    rgba[i * 4 + 1] = (i * 3) & 255;
    rgba[i * 4 + 2] = (i * 7) & 255;
    rgba[i * 4 + 3] = 255;
  }
  const ctx = {
    setTransform() {}, fillRect() {}, translate() {}, rotate() {}, scale() {},
    drawImage() {}, getImageData() { return { data: rgba }; },
  };
  const canvas = { width: 0, height: 0, getContext() { return ctx; } };
  const lm = [];
  lm[33] = { x: 0.4, y: 0.5 };
  lm[263] = { x: 0.6, y: 0.5 };
  const out = alignFace({ width: 100, height: 100 }, lm, { canvas });
  assert.equal(out.rgb.length, n * 3);
  assert.equal(out.rgb.length, ALIGN_SIZE * ALIGN_SIZE * 3);
  assert.equal(out.meta.pixelFormat, "RGB24");
  assert.deepEqual(Array.from(out.rgb.slice(0, 9)), [0, 0, 0, 1, 3, 7, 2, 6, 14]);
});
