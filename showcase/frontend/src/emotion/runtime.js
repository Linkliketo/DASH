import { alignFace } from "./align.js?v=23";
import { EMOTION_MODELS, EMOTION_MODEL_BYTES, LIBREFACE_LICENSE } from "./models.js";

const LIVE_INTERVAL_MS = 250;
const SLOW_INTERVAL_MS = 500;
const MAX_FAILURES = 3;
// 四份 ONNX 合计约 90.6 MB；公网首次加载可能超过 20 s，必须与推理超时分离。
const MODEL_LOAD_TIMEOUT_MS = 300000;

export class LiveGate {
  constructor() { this.busy = false; }
  tryStart() {
    if (this.busy) return false;
    this.busy = true;
    return true;
  }
  finish() { this.busy = false; }
}

function percentile(values, p) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))];
}

export class EmotionRuntime {
  constructor({ onStatus } = {}) {
    this.onStatus = onStatus || (() => {});
    this.worker = null;
    this.loadPromise = null;
    this.pending = new Map();
    this.nextId = 1;
    this.lastResult = null;
    this.lastAt = 0;
    this.nextAllowedAt = 0;
    this.liveGate = new LiveGate();
    this.disabled = false;
    this.generation = 0;
    this.latencies = [];
    this.failures = 0;
    this.intervalMs = LIVE_INTERVAL_MS;
    this.stats = {
      provider: null,
      license: LIBREFACE_LICENSE,
      modelBytes: EMOTION_MODEL_BYTES,
      loadMs: null,
      updates: 0,
      fallbacks: 0,
      failures: 0,
      disabled: false,
      p50Ms: null,
      p95Ms: null,
      hz: null,
      intervalMs: LIVE_INTERVAL_MS,
    };
    this._expose();
  }

  _expose() {
    if (typeof window !== "undefined") window.__emotionStats = this.stats;
  }

  _ensureWorker() {
    if (this.worker) return;
    this.worker = new Worker(new URL("./worker.js?v=23", import.meta.url), { name: "libreface-emotion" });
    this.worker.onmessage = (event) => {
      const msg = event.data || {};
      const pending = this.pending.get(msg.id);
      if (!pending) return;
      this.pending.delete(msg.id);
      clearTimeout(pending.timer);
      if (msg.ok === false || msg.type === "error") pending.reject(msg);
      else pending.resolve(msg);
    };
    this.worker.onerror = (event) => {
      for (const pending of this.pending.values()) {
        clearTimeout(pending.timer);
        pending.reject({ error: event.message || "emotion worker error" });
      }
      this.pending.clear();
      this._fail("情感 Worker 失败，已回退 52 表情代理");
    };
  }

  _request(message, transfer, timeoutMs) {
    this._ensureWorker();
    return new Promise((resolve, reject) => {
      const id = this.nextId++;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject({ error: `情感推理超时（${message.type}）` });
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.worker.postMessage({ ...message, id }, transfer || []);
    });
  }

  async ensure() {
    if (this.disabled) return false;
    if (this.loadPromise) return this.loadPromise;
    this.onStatus("loading");
    this.loadPromise = this._request(
      { type: "load", config: { models: EMOTION_MODELS } },
      [],
      MODEL_LOAD_TIMEOUT_MS,
    ).then((result) => {
      this.stats.provider = result.provider || "wasm";
      this.stats.loadMs = result.totalLoadMs ?? null;
      this.stats.cached = !!result.cached;
      this.onStatus("ready");
      return true;
    }).catch((error) => {
      this.loadPromise = null;
      this._fail(`情感模型加载失败，已回退 52 表情代理：${error?.error || error}`);
      return false;
    });
    return this.loadPromise;
  }

  _fail(message) {
    this.failures++;
    this.stats.failures = this.failures;
    this.stats.fallbacks++;
    if (this.failures >= MAX_FAILURES) {
      this.disabled = true;
      this.stats.disabled = true;
      this.onStatus("disabled", message);
    } else {
      this.onStatus("error", message);
    }
  }

  _record(latency) {
    const total = Number(latency?.totalMs);
    if (!Number.isFinite(total) || total <= 0) return;
    this.latencies.push(total);
    if (this.latencies.length > 20) this.latencies.shift();
    this.stats.p50Ms = percentile(this.latencies, 0.5);
    this.stats.p95Ms = percentile(this.latencies, 0.95);
    this.stats.hz = this.stats.p50Ms ? 1000 / this.stats.p50Ms : null;
    const p95 = this.stats.p95Ms ?? 0;
    this.intervalMs = p95 > 500 ? SLOW_INTERVAL_MS : LIVE_INTERVAL_MS;
    this.stats.intervalMs = this.intervalMs;
  }

  // Live camera: throttled, one in flight; never fabricate an intermediate value.
  // Photo/video precompute: force=true, caller awaits each sample.
  async analyze(source, landmarks, { force = false, timestampMs = null } = {}) {
    if (this.disabled) return null;
    if (!landmarks?.length || !source) return null;
    const now = performance.now();
    const live = !force;
    if (live) {
      if (now < this.nextAllowedAt) return null;
      if (!this.liveGate.tryStart()) return null;
      this.nextAllowedAt = now + this.intervalMs;
    }

    const generation = this.generation;
    try {
      if (!(await this.ensure())) return null;
      const aligned = alignFace(source, landmarks);
      const result = await this._request(
        { type: "infer", rgb: aligned.rgb },
        [aligned.rgb.buffer],
        15000,
      );
      if (generation !== this.generation) return null;
      if (result.ok === false) {
        this._fail(result.error || "情感推理失败");
        return null;
      }
      this.failures = 0;
      this.stats.failures = 0;
      this._record(result.latency);
      const normalized = {
        ...result,
        timestampMs,
        aligned: aligned.meta,
        receivedAt: performance.now(),
      };
      this.lastResult = normalized;
      this.lastAt = now;
      this.stats.updates++;
      return normalized;
    } catch (error) {
      if (generation === this.generation) this._fail(error?.error || String(error));
      return null;
    } finally {
      if (live) this.liveGate.finish();
    }
  }

  reset() {
    this.generation++;
    this.lastResult = null;
    this.lastAt = 0;
    this.nextAllowedAt = 0;
  }
}
