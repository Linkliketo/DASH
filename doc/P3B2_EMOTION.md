# P3b-2 LibreFace emotion / AU 集成说明

## 模型与许可

- 官方 NuGet：`LibreFace 2.0.0`
- 权重：`LibreFace_FE.onnx`、`LibreFace_AU_Encoder.onnx`、`LibreFace_AU_Intensity.onnx`、`LibreFace_AU_Presence.onnx`
- 总大小：90,645,157 B
- SHA-256、URL 见 `showcase/frontend/src/emotion/models.js`
- 许可：USC research / non-commercial；商用需 USC Stevens 授权。
- 权重不进入 git；部署时放入 `showcase/frontend/models/libreface/`，该目录被 `.gitignore` 忽略。

## 运行时

- Web Worker + ORT Web 1.22.0 WASM；不使用 WebGPU。
- 输入 RGB 224x224 NCHW，ImageNet mean/std。
- `FE` 输出 8 类独立 Sigmoid 多标签值（0..1，ONNX 图末尾为 Sigmoid）；不是概率分布，不做 softmax。P5c 起 worker 保留 `emotionRaw`/`emotionSum`，显示层用 L1 相对分布 `emotion = raw_i / sum(raw)`；`AU Encoder` -> `AU Intensity [1,12]` + `AU Presence [1,12]`。
- 8 类固定顺序：neutral, happiness, sadness, surprise, fear, disgust, anger, contempt。
- intensity 标签：1,2,4,5,6,9,12,15,17,20,25,26。
- presence 标签：1,2,4,6,7,10,12,14,15,17,23,24；两表分开。
- 目标 4 Hz（250 ms）；最近 p95 > 500 ms 时切到 2 Hz（500 ms）。
- 模型懒加载：不阻塞首屏；在第一次有脸输入时加载。
- 模型加载超时 300 s；四份 ONNX 首次公网下载可能较慢，超时后显示 fallback，不阻塞 52/face。

## 对齐

- 默认 eye-pair 相似变换：33/263 眼角、目标眼距 74 px、224x224、无额外 crop。
- 详细数据和风险见 `doc/P3B2_ALIGNMENT.md`。
- five-point 仅作备选，不进入默认路径。

## UI 行为

- 右上角 HTML overlay：完整 8 类中 top-3 + 相对分布条；Contempt 参与排序；不画进 canvas；`pointer-events: none`。
- 独立 emotion readout：8 条轨道、10 s 窗口，位于现有 52 维 readout 之前；不混入 52 条轨道。
- 显示值为 L1 相对分布，不是官方 Sigmoid 原始概率；`#emotion-debug` 显示 raw / sum / normalized，供 P5d 诊断。
- AU 调试区默认折叠：intensity 与 presence 分表，不在主界面铺 24 条。
- 无结果/加载失败：隐藏 overlay/AU 数值，readout 显示不可用；不把 null 当 0。
- 摄像头：约 4 Hz 实时更新；照片：完成后一次；视频：处理时每 250 ms 采样，回放只使用样本，回拖用最近样本。
- 视频无当前时刻样本时显示“该时段无情感样本”，不伪造中间值。

## Fallback

- Worker 加载失败、推理失败或超时：emotion/AU 返回 null，不阻塞 478/52/gaze/VRM。
- 连续失败达到 3 次后禁用 LibreFace 分支，保留 52 代理。
- WebGPU 不尝试；WASM 失败也不静默伪装，显示回退信息。

## 本地验证

- P3b-1 WASM：加载约 0.6–0.8 s；FE+AU p50 约 216–233 ms，p95 约 290–327 ms；约 4.2–4.6 Hz。
- P3b-2 本地 smoke：加载约 0.62–0.79 s；photo p50 约 249 ms；camera p50 约 228 ms / p95 约 327 ms / 4.39 Hz；video p50 约 234 ms / p95 约 297 ms / 4.27 Hz，142 帧中 36 个 250 ms 情感样本。
- P3b-2 browser smoke：photo、camera、video 三种模式均无 page error；video 142 帧，情感采样约每 250 ms。
- 权重/许可/SHA 已在 P3b-1/P3b-2 核对；未提交权重。
