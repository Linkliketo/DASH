// LibreFace 2.0 官方契约：8 类 emotion、12 AU intensity、12 AU presence。
// 注意：presence 与 intensity 的 AU 标签集不同，不能混表。
export const EMOTION_KEYS = [
  "neutral",
  "happiness",
  "sadness",
  "surprise",
  "fear",
  "disgust",
  "anger",
  "contempt",
];

export const EMOTION_LABELS = {
  neutral: "Neutral",
  happiness: "Happiness",
  sadness: "Sadness",
  surprise: "Surprise",
  fear: "Fear",
  disgust: "Disgust",
  anger: "Anger",
  contempt: "Contempt",
};

export const AU_INTENSITY_KEYS = ["1", "2", "4", "5", "6", "9", "12", "15", "17", "20", "25", "26"];
export const AU_PRESENCE_KEYS = ["1", "2", "4", "6", "7", "10", "12", "14", "15", "17", "23", "24"];

export const EMOTION_GROUPS = [
  { title: "情感 EMOTION", tracks: EMOTION_KEYS },
];

// Legacy utility used only to contrast with the FE contract; never applied to FE output.
export function softmax(values) {
  if (!values?.length) return [];
  const max = Math.max(...values);
  const exps = Array.from(values, (v) => Math.exp(v - max));
  const sum = exps.reduce((a, b) => a + b, 0);
  return exps.map((v) => v / sum);
}

export function topEmotions(probabilities, n = 3) {
  return EMOTION_KEYS
    .map((key, i) => ({ key, label: EMOTION_LABELS[key], score: probabilities[i] ?? 0 }))
    .sort((a, b) => b.score - a.score)
    .slice(0, n);
}

// FE 最后一层是 Sigmoid：8 个值是独立 0..1 多标签输出，不是概率分布。
// 保留 raw；非有限/负数按 0 处理，不把 >1 的值截断成 1。
export function feSigmoidRaw(values) {
  return EMOTION_KEYS.map((_, i) => {
    const value = Number(values?.[i]);
    return Number.isFinite(value) && value > 0 ? value : 0;
  });
}

// Backward-compatible alias; callers must not treat this as a probability vector.
export const feProbabilities = feSigmoidRaw;

// 显示用 L1 相对分布：s_i / sum(s)。sum=0 时用均匀 1/8 作为安全 fallback，
// 并在 emotionSum 中保留真实 0，避免 NaN 和静默伪造原始证据。
export function normalizeEmotion(values) {
  const raw = feSigmoidRaw(values);
  const sum = raw.reduce((a, b) => a + b, 0);
  const uniform = 1 / EMOTION_KEYS.length;
  const normalized = sum > 0 && Number.isFinite(sum)
    ? raw.map((value) => value / sum)
    : raw.map(() => uniform);
  return {
    emotion: emotionToScores(normalized),
    emotionRaw: emotionToScores(raw),
    emotionSum: sum,
    top3: topEmotions(normalized, 3).map(({ key, score }) => ({ key, score })),
  };
}

export function emotionToCats(probabilities) {
  return EMOTION_KEYS.map((key, i) => ({
    categoryName: key,
    score: probabilities?.[i] ?? 0,
  }));
}

export function emotionToScores(probabilities) {
  const scores = {};
  EMOTION_KEYS.forEach((key, i) => { scores[key] = probabilities?.[i] ?? 0; });
  return scores;
}

export function clampAu(values, keys) {
  const out = {};
  keys.forEach((key, i) => {
    const raw = values?.[i];
    const value = raw == null ? null : Number(raw);
    out[key] = Number.isFinite(value) ? Math.max(0, Math.min(5, value)) : null;
  });
  return out;
}

export function auPresence(values, keys) {
  const out = {};
  keys.forEach((key, i) => {
    const raw = values?.[i];
    const value = raw == null ? null : Number(raw);
    out[key] = Number.isFinite(value) ? value >= 0.5 : null;
  });
  return out;
}
