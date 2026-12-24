import { Readout } from "../readout.js";
import {
  AU_INTENSITY_KEYS,
  AU_PRESENCE_KEYS,
  EMOTION_GROUPS,
  EMOTION_KEYS,
  EMOTION_LABELS,
  emotionToCats,
  emotionToScores,
  topEmotions,
} from "./labels.js";

function format(value, digits = 2) {
  return Number.isFinite(value) ? value.toFixed(digits) : "—";
}

export class EmotionUI {
  constructor({ overlay, readout, auDebug, auIntensityBody, auPresenceBody, stats, debug }) {
    this.overlay = overlay;
    this.readoutEl = readout;
    this.auDebug = auDebug;
    this.statsEl = stats;
    this.debugEl = debug;
    this.readout = new Readout(readout, EMOTION_GROUPS);
    this.intensityCells = new Map();
    this.presenceCells = new Map();
    this._buildAU(auIntensityBody, auPresenceBody);
    this.reset();
  }

  _buildAU(intensityBody, presenceBody) {
    intensityBody.innerHTML = "";
    presenceBody.innerHTML = "";
    for (const key of AU_INTENSITY_KEYS) {
      const tr = document.createElement("tr");
      tr.innerHTML = `<th>AU${key}</th><td>—</td>`;
      intensityBody.appendChild(tr);
      this.intensityCells.set(key, tr.querySelector("td"));
    }
    for (const key of AU_PRESENCE_KEYS) {
      const tr = document.createElement("tr");
      tr.innerHTML = `<th>AU${key}</th><td>—</td><td>—</td>`;
      presenceBody.appendChild(tr);
      this.presenceCells.set(key, {
        raw: tr.querySelectorAll("td")[0],
        present: tr.querySelectorAll("td")[1],
      });
    }
  }

  _setAU(result) {
    for (const key of AU_INTENSITY_KEYS) {
      const value = result?.auIntensity?.[key];
      this.intensityCells.get(key).textContent = Number.isFinite(value) ? value.toFixed(2) : "—";
    }
    for (const key of AU_PRESENCE_KEYS) {
      const entry = result?.auPresence?.[key];
      const cells = this.presenceCells.get(key);
      cells.raw.textContent = Number.isFinite(entry?.raw) ? entry.raw.toFixed(3) : "—";
      cells.present.textContent = typeof entry?.present === "boolean" ? (entry.present ? "true" : "false") : "—";
    }
  }

  _normalized(result) {
    return EMOTION_KEYS.map((key) => {
      const value = Number(result?.emotion?.[key]);
      return Number.isFinite(value) ? value : 0;
    });
  }

  _setDebug(result) {
    const raw = result?.emotionRaw || {};
    const normalized = result?.emotion || {};
    const sum = result?.emotionSum;
    const top = result?.emotion ? topEmotions(this._normalized(result), 3) : null;
    if (typeof window !== "undefined") {
      window.__emotionDebug = result?.emotion ? {
        raw,
        sum,
        normalized,
        top3: top?.map(({ key, score }) => ({ key, score })) || null,
      } : null;
    }
    if (!this.debugEl) return;
    if (!result?.emotion) {
      this.debugEl.hidden = true;
      this.debugEl.textContent = "";
      return;
    }
    const fmtMap = (map) => EMOTION_KEYS.map((key) => `${key} ${format(Number(map?.[key]), 3)}`).join(" ");
    this.debugEl.textContent = `raw ${fmtMap(raw)}\nsum ${format(Number(sum), 3)}\nnormalized ${fmtMap(normalized)}`;
    this.debugEl.hidden = false;
  }

  _setOverlay(result) {
    if (!result?.emotion) {
      this.overlay.hidden = true;
      return;
    }
    // Always derive overlay from normalized emotion; never display raw sigmoid.
    const top = topEmotions(this._normalized(result), 3);
    this.overlay.innerHTML = `<div class="emotion-overlay-title mono">EMOTION · TOP3</div><div class="emotion-overlay-rows"></div>`;
    const rows = this.overlay.querySelector(".emotion-overlay-rows");
    for (const item of top) {
      const row = document.createElement("div");
      row.className = "emotion-overlay-row";
      const label = document.createElement("span");
      label.className = "emotion-overlay-label";
      label.textContent = EMOTION_LABELS[item.key] || item.key;
      const track = document.createElement("span");
      track.className = "emotion-overlay-track";
      const fill = document.createElement("i");
      fill.style.transform = `scaleX(${Math.max(0, Math.min(1, item.score || 0))})`;
      track.appendChild(fill);
      const value = document.createElement("span");
      value.className = "emotion-overlay-value mono";
      value.textContent = format(item.score, 3);
      row.append(label, track, value);
      rows.appendChild(row);
    }
    this.overlay.dataset.emotion = JSON.stringify(result.emotion);
    this.overlay.dataset.emotionRaw = JSON.stringify(result.emotionRaw || {});
    this.overlay.dataset.emotionSum = String(result.emotionSum ?? "");
    this.overlay.hidden = false;
  }

  showResult(result) {
    if (!result?.emotion) {
      this.setUnavailable("无情感结果");
      return;
    }
    this.status = "ready";
    this.statusMessage = "";
    this.readoutEl.classList.remove("is-unavailable");
    this.readout.clearUnavailable();
    this.readout.update(emotionToCats(this._normalized(result)));
    this._setOverlay(result);
    this._setDebug(result);
    this._setAU(result);
    if (this.auDebug) this.auDebug.hidden = false;
  }

  // Video playback: timeline follows video time; overlay/AU use the latest sample.
  renderPlayback(frames, tMs, sample = null) {
    if (!frames.length) {
      // 模型失败/禁用时，playback 不能把 fallback 文案覆盖成“加载中”。
      if (this.status === "disabled" || this.status === "error") return;
      this.setUnavailable("情感样本加载中…");
      return;
    }
    if (!sample?.emotion) {
      if (this.status === "disabled" || this.status === "error") return;
      this.setUnavailable("该时段无情感样本");
      return;
    }
    this.readoutEl.classList.remove("is-unavailable");
    this.readout.clearUnavailable();
    this.readout.renderPlayback(frames, tMs);
    this._setOverlay(sample);
    this._setDebug(sample);
    this._setAU(sample);
    if (this.auDebug) this.auDebug.hidden = false;
  }

  playbackScores(result) {
    return emotionToScores(EMOTION_KEYS.map((key) => result?.emotion?.[key] ?? 0));
  }

  _showUnavailable(message, status) {
    this.status = status;
    this.statusMessage = message || "";
    this.readoutEl.classList.add("is-unavailable");
    this.readout.setUnavailable(message);
    this._setOverlay(null);
    this._setDebug(null);
    this._setAU(null);
  }

  setLoading() {
    if (this.status === "disabled") return;
    this._showUnavailable("情感模型加载中…", "loading");
  }

  setUnavailable(message) {
    this._showUnavailable(message, "error");
  }

  setDisabled(message) {
    this._showUnavailable(message || "情感模型不可用，已回退 52 表情代理", "disabled");
  }

  setStats(stats) {
    if (!this.statsEl || !stats) return;
    const load = Number.isFinite(stats.loadMs) ? `${Math.round(stats.loadMs)} ms` : "—";
    const p50 = Number.isFinite(stats.p50Ms) ? `${Math.round(stats.p50Ms)} ms` : "—";
    const p95 = Number.isFinite(stats.p95Ms) ? `${Math.round(stats.p95Ms)} ms` : "—";
    const hz = Number.isFinite(stats.hz) ? `${stats.hz.toFixed(1)} Hz` : "—";
    this.statsEl.textContent = `${stats.provider || "wasm"} · load ${load} · p50 ${p50} · p95 ${p95} · ${hz} · fallback ${stats.fallbacks || 0}`;
  }

  reset() {
    this.status = "idle";
    this.statusMessage = "";
    this.readout.reset();
    this.readoutEl.classList.add("is-unavailable");
    this.readout.setUnavailable("情感模型未启动");
    this.overlay.hidden = true;
    this.overlay.innerHTML = "";
    this._setDebug(null);
    this._setAU(null);
    if (this.auDebug) this.auDebug.hidden = true;
  }
}
