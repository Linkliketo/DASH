import test from "node:test";
import assert from "node:assert/strict";
import { ARKIT_BLENDSHAPES, FaceMapper, buildProfile } from "../src/vrm_face/facemap.mjs";
import { buildCustomProfile, CustomFaceMapper } from "../src/vrm_face/morphscan.mjs";

const EXPRESSIONS = ["aa","ih","ou","ee","oh","blink","blinkLeft","blinkRight","angry","relaxed","happy","sad","Surprised","lookUp","lookDown","lookLeft","lookRight"];
const MORPHS = [
  "Face.M_F00_000_00_Fcl_BRW_Angry","Face.M_F00_000_00_Fcl_BRW_Fun","Face.M_F00_000_00_Fcl_BRW_Joy","Face.M_F00_000_00_Fcl_BRW_Sorrow","Face.M_F00_000_00_Fcl_BRW_Surprised",
  "Face.M_F00_000_00_Fcl_EYE_Close_L","Face.M_F00_000_00_Fcl_EYE_Close_R","Face.M_F00_000_00_Fcl_EYE_Joy_L","Face.M_F00_000_00_Fcl_EYE_Joy_R","Face.M_F00_000_00_Fcl_EYE_Sorrow","Face.M_F00_000_00_Fcl_EYE_Angry","Face.M_F00_000_00_Fcl_EYE_Surprised",
  "Face.M_F00_000_00_Fcl_MTH_A","Face.M_F00_000_00_Fcl_MTH_Joy","Face.M_F00_000_00_Fcl_MTH_Fun","Face.M_F00_000_00_Fcl_MTH_Sorrow","Face.M_F00_000_00_Fcl_MTH_U","Face.M_F00_000_00_Fcl_MTH_O","Face.M_F00_000_00_Fcl_MTH_I","Face.M_F00_000_00_Fcl_MTH_Down","Face.M_F00_000_00_Fcl_MTH_Up","Face.M_F00_000_00_Fcl_MTH_Close","Face.M_F00_000_00_Fcl_MTH_Angry",
];
const profile = buildProfile({ expressions: EXPRESSIONS, morphTargets: MORPHS, lookAtType: "bone", format: "VRM0" });
const customProfile = buildCustomProfile({ expressions: EXPRESSIONS, morphTargets: MORPHS, lookAtType: "bone", format: "VRM0" });
const makePreset = () => new FaceMapper(profile, { calibrationFrames: 0, smoothing: false });
const makeCustom = () => new CustomFaceMapper(customProfile, { calibrationFrames: 0, smoothing: false });

test("P4b soft limit keeps smile detail instead of hard normalization", () => {
  const out = makePreset().update({ mouthSmileLeft: 1 }, { dt: 1 / 30 }).expressions;
  assert.equal(out.happy, 0.7);
  assert.equal(out.relaxed, 0.5);
});

test("P4b browInnerUp alone no longer drives Sorrow/EyeSorrow at full", () => {
  const out = makeCustom().update({ browInnerUp: 1 }, { dt: 1 / 30 }).expressions;
  assert.equal(out.arkit_browInnerUp, 1);
  assert.ok(out.arkit_browSorrow <= 0.16);
  assert.ok(out.arkit_eyeSorrow <= 0.16);
});

test("P4b browInnerUp with sad mouth evidence drives brow sorrow", () => {
  const out = makeCustom().update({ browInnerUp: 1, mouthFrownLeft: 1 }, { dt: 1 / 30 }).expressions;
  assert.equal(out.arkit_browSorrow, 1);
  assert.equal(out.arkit_eyeSorrow, 1);
  assert.equal(out.arkit_mouthFrown, 1);
});

test("P4b uses MTH_Fun for mouthDimple without duplicate target", () => {
  const out = makeCustom().update({ mouthDimpleLeft: 1 }, { dt: 1 / 30 }).expressions;
  assert.equal(out.arkit_mouthDimple, 1);
  assert.equal(customProfile.usedTargets.filter((t) => t.includes("MTH_Fun")).length, 1);
});

test("P4b keeps split blink and does not fake missing cheek target", () => {
  const out = makeCustom().update({ eyeBlinkLeft: 1 }, { dt: 1 / 30 }).expressions;
  assert.equal(out.arkit_eyeBlinkLeft, 1);
  assert.equal(out.arkit_eyeBlinkRight, 0);
  assert.equal(customProfile.skipped.some((s) => s.id === "cheekSquint"), true);
  assert.equal(customProfile.usedTargets.some((t) => /CHEEK/i.test(t)), false);
});

test("P4b impulse is monotonic across all 52 channels and both modes", () => {
  for (const mapper of [makePreset(), makeCustom()]) {
    for (const channel of ARKIT_BLENDSHAPES) {
      const outputs = [0.25, 0.5, 1].map((v) => mapper.update({ [channel]: v }, { dt: 1 / 30 }).expressions);
      const names = new Set(outputs.flatMap((o) => Object.keys(o)));
      for (const name of names) {
        const seq = outputs.map((o) => o[name] ?? 0);
        assert.ok(seq.every(Number.isFinite), `${channel}/${name} NaN`);
        assert.ok(seq[1] + 1e-9 >= seq[0], `${channel}/${name} decrease 1`);
        assert.ok(seq[2] + 1e-9 >= seq[1], `${channel}/${name} decrease 2`);
      }
    }
  }
});
