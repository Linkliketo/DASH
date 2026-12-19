import test from "node:test";
import assert from "node:assert/strict";
import { processVideo } from "../src/video/pipeline.js";
import { blendshapeScores } from "../src/adapters/adapter.js";
import { estimateIrisGaze } from "../src/gaze.js";

class FakeVideo {
  constructor({ duration = 0.2, emitSeek = true } = {}) {
    this.duration = duration;
    this.videoWidth = 640;
    this.videoHeight = 480;
    this._currentTime = 0;
    this._emitSeek = emitSeek;
    this._listeners = new Map();
  }

  get currentTime() {
    return this._currentTime;
  }

  set currentTime(value) {
    this._currentTime = value;
    if (this._emitSeek) {
      queueMicrotask(() => this._emit("seeked"));
    }
  }

  pause() {}

  addEventListener(type, listener) {
    this._listeners.set(type, listener);
  }

  removeEventListener(type) {
    this._listeners.delete(type);
  }

  _emit(type) {
    const listener = this._listeners.get(type);
    if (listener) listener();
  }
}

const adapter = {
  async infer(video, timestampMs) {
    return {
      timestampMs,
      blendshapes: [{ categoryName: "jawOpen", score: 0.5 }],
    };
  },
};

test("processVideo samples timestamps and reports progress", async () => {
  const video = new FakeVideo();
  const progress = [];
  const frames = await processVideo(video, adapter, {
    strideMs: 66,
    onProgress: (done, total) => progress.push([done, total]),
  });

  assert.equal(frames.length, 4);
  assert.deepEqual(
    frames.map((frame) => frame.timestampMs),
    [0, 66, 132, 198],
  );
  assert.equal(frames[0].ok, true);
  assert.equal(frames[0].blendshapes[0].categoryName, "jawOpen");
  assert.deepEqual(progress, [
    [1, 4],
    [2, 4],
    [3, 4],
    [4, 4],
  ]);
});

test("processVideo stops when aborted", async () => {
  const video = new FakeVideo();
  const controller = new AbortController();
  controller.abort();

  await assert.rejects(
    () => processVideo(video, adapter, { signal: controller.signal }),
    (error) => error.name === "AbortError",
  );
});

test("processVideo rejects when seeking times out", async () => {
  const video = new FakeVideo({ emitSeek: false });

  await assert.rejects(
    () => processVideo(video, adapter, { strideMs: 66, seekTimeoutMs: 10 }),
    /seek timed out/,
  );
});

test("processVideo uses the requested video-relative timestamps", async () => {
  const video = new FakeVideo();
  const timedAdapter = {
    async infer(video, timestampMs) {
      return { timestampMs: timestampMs + 1000, blendshapes: { jawOpen: 0.4 } };
    },
  };

  const frames = await processVideo(video, timedAdapter, { strideMs: 66 });
  assert.deepEqual(
    frames.map((frame) => frame.timestampMs),
    [0, 66, 132, 198],
  );
});

test("processVideo stops when aborted mid-run", async () => {
  const video = new FakeVideo();
  const controller = new AbortController();
  let calls = 0;
  const abortingAdapter = {
    async infer() {
      calls++;
      return { blendshapes: { jawOpen: 0.4 } };
    },
  };

  await assert.rejects(
    () =>
      processVideo(video, abortingAdapter, {
        signal: controller.signal,
        onProgress: () => controller.abort(),
      }),
    (error) => error.name === "AbortError",
  );
  assert.equal(calls, 1);
});

test("processVideo aborts a pending seek immediately", async () => {
  const video = new FakeVideo({ emitSeek: false });
  const controller = new AbortController();
  setTimeout(() => controller.abort(), 5);

  await assert.rejects(
    () =>
      processVideo(video, adapter, {
        signal: controller.signal,
        seekTimeoutMs: 1000,
      }),
    (error) => error.name === "AbortError",
  );
});

test("processVideo validates stride", async () => {
  await assert.rejects(
    () => processVideo(new FakeVideo(), adapter, { strideMs: 0 }),
    /strideMs must be greater than 0/,
  );
});

test("processVideo resets adapters and rejects temporal adapters without reset", async () => {
  const resetCalls = [];
  const resettable = {
    async reset() {
      resetCalls.push("reset");
    },
    async infer() {
      return { blendshapes: { jawOpen: 0.4 } };
    },
  };
  await processVideo(new FakeVideo(), resettable, { strideMs: 66 });
  assert.deepEqual(resetCalls, ["reset"]);

  await assert.rejects(
    () =>
      processVideo(
        new FakeVideo(),
        { capabilities: { temporal: true }, async infer() {} },
        { strideMs: 66 },
      ),
    /temporal adapter requires reset/,
  );
});

test("processVideo preserves record blendshapes for the score path", async () => {
  const objectAdapter = {
    async infer() {
      return { blendshapes: { jawOpen: 0.4, smile: 0.2 } };
    },
  };
  const frames = await processVideo(new FakeVideo(), objectAdapter, { strideMs: 66 });
  assert.deepEqual(frames[0].blendshapes, { jawOpen: 0.4, smile: 0.2 });
  assert.deepEqual(blendshapeScores(frames[0].blendshapes), { jawOpen: 0.4, smile: 0.2 });
});

test("processVideo preserves adapter aspect and falls back to video dimensions", async () => {
  const withAspect = {
    async infer() {
      return { aspect: 1.25, blendshapes: [] };
    },
  };
  const framed = await processVideo(new FakeVideo(), withAspect, { strideMs: 66 });
  assert.equal(framed[0].aspect, 1.25);

  const noAspect = {
    async infer() {
      return { blendshapes: [] };
    },
  };
  const fallback = await processVideo(new FakeVideo(), noAspect, { strideMs: 66 });
  assert.equal(fallback[0].aspect, 640 / 480);
});

function gazeLandmarks(shift = 0) {
  const points = Array.from({ length: 478 }, () => ({ x: 0.5, y: 0.5, z: -0.01 }));
  const set = (i, x, y) => { points[i] = { x, y, z: -0.01 }; };
  set(33, 0.38, 0.50); set(133, 0.46, 0.50);
  set(362, 0.54, 0.50); set(263, 0.62, 0.50);
  for (let i = 468; i <= 472; i++) set(i, 0.42 + shift, 0.50);
  for (let i = 473; i <= 477; i++) set(i, 0.58 + shift, 0.50);
  return points;
}

test("processVideo resets gaze tracker on a no-face segment", async () => {
  const a = gazeLandmarks(0.01);
  const b = gazeLandmarks(-0.02);
  const video = new FakeVideo({ duration: 0.2 });
  const faces = {
    0: a,
    66: null,
    132: b,
    198: null,
  };
  const mixed = {
    async infer(_video, timestampMs) {
      const landmarks = faces[timestampMs];
      return landmarks
        ? { blendshapes: [], landmarks }
        : { blendshapes: [] };
    },
  };
  const frames = await processVideo(video, mixed, { strideMs: 66 });
  assert.ok(frames[0].gaze);
  assert.equal(frames[1].gaze, undefined);
  assert.ok(frames[2].gaze);
  assert.equal(frames[3].gaze, undefined);
  const rawB = estimateIrisGaze(b);
  assert.ok(Math.abs(frames[2].gaze.origin.x - rawB.origin.x) < 1e-9);
});
