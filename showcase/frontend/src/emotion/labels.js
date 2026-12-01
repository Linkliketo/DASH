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

export function feProbabilities(values) {
  return EMOTION_KEYS.map((_, i) => {
    const value = Number(values?.[i]);
    return Number.isFinite(value) ? value : 0;
  });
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
