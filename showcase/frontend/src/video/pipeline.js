import { bodySchedule, toHands, toPose } from "../perception.js?v=21";
import { GazeTracker } from "../gaze.js?v=21";

function abortError() {
  return new DOMException("Aborted", "AbortError");
}

export async function processVideo(video, adapter, options = {}) {
  const {
    strideMs = 66,
    signal,
    onProgress,
    seekTimeoutMs = 2500,
    poseLandmarker = null,
    handLandmarker = null,
    emotionSampler = null,
    emotionSampleMs = 250,
  } = options;

  if (!Number.isFinite(strideMs) || strideMs <= 0) {
    throw new Error("strideMs must be greater than 0");
  }
  if (!Number.isFinite(seekTimeoutMs) || seekTimeoutMs < 0) {
    throw new Error("seekTimeoutMs must be zero or greater");
  }
  if (adapter.capabilities?.temporal && typeof adapter.reset !== "function") {
    throw new Error("temporal adapter requires reset()");
  }

  if (adapter.reset) await adapter.reset();

  const frames = [];
  const durationMs = video.duration * 1000;
  if (!Number.isFinite(durationMs) || durationMs <= 0) return frames;
  const videoAspect = Number.isFinite(video.videoWidth) && Number.isFinite(video.videoHeight) && video.videoWidth > 0 && video.videoHeight > 0
    ? video.videoWidth / video.videoHeight
    : null;
  const total = Math.ceil(durationMs / strideMs);
  video.pause();

  const waitForSeek = () =>
    new Promise((resolve, reject) => {
      let timer = null;

      const cleanup = () => {
        video.removeEventListener("seeked", onSeeked);
        signal?.removeEventListener("abort", onAbort);
        if (timer) clearTimeout(timer);
      };

      const onSeeked = () => {
        cleanup();
        resolve();
      };

      const onAbort = () => {
        cleanup();
        reject(abortError());
      };

      video.addEventListener("seeked", onSeeked, { once: true });

      if (signal) {
        if (signal.aborted) {
          cleanup();
          reject(abortError());
          return;
        }
        signal.addEventListener("abort", onAbort, { once: true });
      }

      if (seekTimeoutMs > 0) {
        timer = setTimeout(() => {
          cleanup();
          reject(new Error("video seek timed out"));
        }, seekTimeoutMs);
      }
    });

  let lastPose = null;
  let lastHands = null;
  let nextEmotionAt = 0;
  const gazeTracker = new GazeTracker();
  for (let t = 0, i = 0; t < durationMs; t += strideMs, i++) {
    if (signal?.aborted) throw abortError();

    const target = t / 1000;
    if (Math.abs(video.currentTime - target) > 1e-3) {
      video.currentTime = target;
      await waitForSeek();
    }

    const frame = await adapter.infer(video, Math.round(t));
    if (signal?.aborted) throw abortError();

    // B 模式 body 使用 IMAGE detector；与 face 一样按视频相对时间回放。
    const schedule = bodySchedule(i);
    if (poseLandmarker && schedule.pose) {
      try { lastPose = toPose(poseLandmarker.detect(video)); } catch {}
    }
    if (handLandmarker && schedule.hand) {
      try { lastHands = toHands(handLandmarker.detect(video)); } catch {}
    }

    // 视频批处理使用请求的视频相对时间，避免 adapter 的 performance.now 基准污染回放。
    const timestampMs = Math.round(t);
    const item = { frame: i, timestampMs, ok: !!frame };

    if (frame) {
      item.blendshapes = frame.blendshapes;
      item.landmarks = frame.landmarks;
      item.headEuler = frame.headEuler;
      item.headMatrix = frame.headMatrix;
      item.aspect = Number.isFinite(frame.aspect) && frame.aspect > 0 ? frame.aspect : videoAspect;
    }
    if (lastPose) {
      item.poseImage = lastPose.poseImage;
      item.poseWorld = lastPose.poseWorld;
    }
    if (lastHands) item.hands = lastHands;
    if (frame?.landmarks) {
      const gaze = gazeTracker.update(frame.landmarks, {
        headMatrix: frame.headMatrix,
        headEuler: frame.headEuler,
      });
      if (gaze?.valid) item.gaze = gaze;
    } else {
      // Do not carry tracker state across a no-face segment.
      gazeTracker.update(null);
    }

    // 情感/AU 按 250 ms 采样；视频回放只使用这些样本，不伪造中间值。
    if (emotionSampler && frame?.landmarks?.length && t >= nextEmotionAt) {
      nextEmotionAt = t + emotionSampleMs;
      try {
        const emotion = await emotionSampler(video, frame, timestampMs);
        if (emotion) item.emotion = emotion;
      } catch {}
      if (signal?.aborted) throw abortError();
    }

    frames.push(item);
    if (onProgress) onProgress(frames.length, total);
  }

  return frames;
}
