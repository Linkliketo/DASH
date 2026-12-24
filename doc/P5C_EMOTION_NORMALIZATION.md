# P5c：LibreFace FE 输出语义修正与 ZONE1 静态文案清理

## 根因

- 官方 `LibreFace_FE.onnx` 最后一层是 **Sigmoid**：输出 8 个独立的 0..1 多标签值，不是 8 类概率分布。
- P3b-2 之前的 `emotion` 直接使用 `FEs` 原始值，`EmotionUI` 又按概率显示；于是 8 个显示值之和不保证为 1，`happiness` 常被截到 `1.00`，`neutral` 约 `0.28`，其余接近 0。
- 这是输出语义/显示契约 bug，不是 P4b VRM 映射 bug。P3b-1 记录“FEs 是 logits、要 softmax”是误判；对 Sigmoid 输出再做 softmax 会扭曲相对关系。

## P5c 契约

Worker 结果保留三层：

- `emotionRaw`：FE Sigmoid 原始 8 类（0..1；非有限/负数按 0；不截断 >1）。
- `emotionSum`：`sum(raw)`；全 0 时保留真实 0。
- `emotion`：显示用 L1 相对分布 `raw_i / sum(raw)`；`sum=0` 时用均匀 `1/8` 安全 fallback，避免 NaN。
- `top3`：按归一化后的 `emotion` 排序，overlay/readout 同源。

约束：

- 不对 Sigmoid 输出做 softmax。
- 不把 raw 当概率；不在显示前把 >1 截断成 1。
- AU intensity/presence 标签和映射不变。
- 52→VRM、gaze、VRM 资产不变。

## UI / 诊断

- `EmotionUI` 的 overlay、`emotion-readout`、视频 playback scores 全部使用归一化 `emotion`。
- 新增 `#emotion-debug`（默认隐藏，结果出现后显示）：
  - `raw` 8 类
  - `sum`
  - `normalized` 8 类
- `window.__emotionDebug` 保存当前帧 `{ raw, sum, normalized, top3 }`；`window.__emotionRuntime.lastResult` 保留 worker 完整结果。
- overlay 的 `dataset.emotion` / `dataset.emotionRaw` / `dataset.emotionSum` 保留对应值，便于 smoke 检查。

## 样本诊断（本地 P5c，真实 FE 权重）

样本：neutral 为本地自拍；happy 为 Wikimedia Commons `Happy Young Smiling Teenage Boy.jpg`；angry 为 Commons `No-angry-young-man.jpg` 左侧人脸裁剪。

| 样本 | raw sum | raw neutral | raw happiness | normalized sum | normalized happiness / neutral |
|---|---:|---:|---:|---:|---|
| neutral | 1.398 | 0.370 | 0.99998 | 1.000 | 0.715 / 0.265 |
| happy | 1.934 | 0.923 | 0.99978 | 1.000 | 0.517 / 0.477 |
| angry | 1.310 | 0.126 | 0.99986 | 1.000 | 0.763 / 0.096 |

结论：

- UI 修复有效：三个样本 normalized 和均为 1.000，`happiness` 不再固定显示 1.00，overlay/readout/debug 一致。
- **P5d 后续结论**：P5c 时这三个 raw 数值来自 `alignFace` 返回 RGBA、worker 按 RGB stride 3 错读的输入布局 bug；P5d 精确复现后已确认根因，P5e 修复为 RGB24。上述 raw 数值是错误输入证据，不代表正确 RGB 下的模型输出；正确 RGB 复验见 `doc/P5E_RGB_INPUT.md`。
- 证据：`D:/P5c-evidence/p5c_samples_local.json`、`D:/P5c-evidence/p5c_{neutral,happy,angry}.png`。

## ZONE1 静态文案清理（同一 PR）

删除 ZONE1 中三个静态可见元素：

- `#body-mode-note`
- `#gaze-source-note`
- `#input-hint`

保留 `#mode-switch`、`#gaze-debug`、`#expression-debug`、`#btn-secondary` 及动态状态/隐私提示。静态测试 `tests/ui-cleanup.test.mjs` 断言三者不存在且保留元素仍在。

## 验证

```text
node --check 全部通过
node --test tests/*.test.mjs：77/77
```

覆盖：normalized 和为 1、无 NaN、top3/readout/overlay 一致、raw 极值全 0/单类 1/全 1、raw >1 不截断、AU 两表不变、52/gaze/VRM 回归、ZONE1 静态元素删除。
