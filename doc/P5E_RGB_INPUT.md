# P5e：LibreFace 输入布局修复（RGB24）与回归

## 根因（P5d 确认）

- `showcase/frontend/src/emotion/align.js` 的 `alignFace()` 之前返回 `ctx.getImageData(...).data`：**RGBA**，4 字节/像素，长度 `224*224*4`。
- `showcase/frontend/src/emotion/worker.js` 的 `imageTensor(rgb)` 按 **RGB stride 3** 读取 `rgb[i*3+c]`。
- 结果是把 RGBA 流按 3 字节步长错位读取；P5d 精确模拟该错读时，neutral raw happiness 为 `0.999981`，与 P5c 线上值一致。该 bug 让 neutral/happy/angry 全部落到 `happiness≈1`。

## P5e 修复

- `alignFace()` 现在通过 `rgbaToRgb(rgba, pixelCount)` 丢弃 alpha，返回 **RGB 24bpp** 3 字节 buffer：
  - `rgb.length === ALIGN_SIZE * ALIGN_SIZE * 3`（224*224*3）
  - `meta.pixelFormat = "RGB24"`，`meta.channels = 3`
- `worker.imageTensor(rgb)` 保持 RGB stride 3，并增加显式长度校验：非 `224*224*3` 的 buffer 抛出错误，避免再次静默错读。
- 未改模型、权重、UI/显示契约、Softmax、52→VRM、gaze、VRM 资产；raw/sum/normalized debug 保留。

## 回归测试

`showcase/frontend/tests/emotion.test.mjs` 新增：

- `rgbaToRgb` 丢弃 alpha 并保持 RGB 顺序；
- `alignFace` 输出长度 `224*224*3`、RGB 采样顺序正确、`meta.pixelFormat === "RGB24"`；
- 原有 eye-pair/emotion/UI-cleanup/gaze/P4b/video 测试全部保留。

```text
node --check 通过
node --test tests/*.test.mjs：79/79
```

## 真实样本复验（本地权重，P5e 页面）

样本：neutral 本地自拍；happy Wikimedia `Happy Young Smiling Teenage Boy.jpg`；angry 替换为 Wikimedia `Angry woman.jpg`（明显愤怒表情，替代 P5d 中标签强度不足的严肃裁剪）。

| 样本 | raw sum | top1 raw | normalized sum | overlay top | 结果 |
|---|---:|---|---:|---|---|
| neutral | 1.027005 | neutral 0.999980 | 1.000000 | Neutral 0.974 / Sadness 0.024 | 不再误判 happiness |
| happy | 1.006523 | happiness 0.999974 | 1.000000 | Happiness 0.993 / Surprise 0.002 | 仍判 happiness |
| angry | 1.020528 | anger 0.999976 | 1.000000 | Anger 0.980 / Disgust 0.011 | 明确愤怒样本判 anger |

P5c 回归：

- `normalized sum = 1.000`；overlay / `emotion-readout` / `#emotion-debug` 一致；
- AU intensity/presence 行数 12/12，数值正常；
- expression debug：`land 478 · blendshape 52`，`hasBs true · out true · map true`；
- gaze 有效（photo 模式有 `#gaze-debug` 与 `window.__lastGaze`）；
- VRM 正常加载/映射，无 page error；
- ZONE1 三静态元素仍不存在，动态元素保留。

证据：`D:/P5e-evidence/p5e_samples_local.json`、`p5e_{neutral,happy,angry}.png`。

## 备注

- P5d 发现的 NuGet `ExpressionOutput.cs` 对 `FEs` 再做 Softmax 与 ONNX 末层 Sigmoid 的不一致，按计划留给 P5f 单独设计确认；P5e 不改 Softmax、不把 raw 当概率。
- P5e 仍使用 eye-pair 对齐，不改官方对齐器；本次只修像素布局契约。
