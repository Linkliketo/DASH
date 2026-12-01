import test from "node:test";
import assert from "node:assert/strict";
import {
  AU_INTENSITY_KEYS,
  AU_PRESENCE_KEYS,
  EMOTION_KEYS,
  EMOTION_LABELS,
  softmax,
  feProbabilities,
  topEmotions,
  emotionToCats,
  clampAu,
  auPresence,
} from "../src/emotion/labels.js";
import { eyePairTransform } from "../src/emotion/align.js";
import { LiveGate } from "../src/emotion/runtime.js";

test("emotion contract keeps all 8 classes including contempt", () => {
  assert.equal(EMOTION_KEYS.length, 8);
  assert.ok(EMOTION_KEYS.includes("contempt"));
  assert.equal(EMOTION_LABELS.contempt, "Contempt");
  assert.equal(new Set(EMOTION_KEYS).size, 8);
});

test("FE sigmoid probabilities are used directly, not softmaxed", () => {
  const raw = [0.10, 0.22, 0.08, 0.11, 0.09, 0.12, 0.14, 0.14];
  assert.deepEqual(feProbabilities(raw), raw);
  // A softmax of these probabilities would change values; contract must not.
  const transformed = softmax(raw);
  assert.notDeepEqual(transformed, raw);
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
