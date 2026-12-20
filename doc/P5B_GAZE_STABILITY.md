# P5b gaze 稳定性 + 表情诊断

## 改动范围

只改 gaze 稳定链路和表情诊断；不改 P4b 映射、不改 52 契约、不换 VRM、不改 emotion/AU。

## Gaze

- **origin**：改用双眼中心中点（33/133 与 362/263 眼角中心），x/y/z 都来自眼部；不再使用 478 点 bbox 中心。
- **眼宽保护**：维护左右眼宽 baseline；分母取 `max(current, baseline*0.85)`；眼开度低于 baseline 0.65 时 `lowEyeOpen`，tracker 保持上一帧方向并记录 skip。
- **方向约束**：camera/headLocal 都使用 `constrainGazeEllipse` 径向缩放（单位椭圆），不是独立矩形 clamp；camera/headLocal 使用各自 limits（默认 both 30/20）。
- **时间稳定**：`GazeTracker` 对 origin、camera yaw/pitch、headLocal yaw/pitch 做 EMA + 单步限速；camera 不再每 3 帧才重算，主循环每帧更新；video pipeline 每段视频独立 tracker。
- **头姿异常**：沿用 matrix/euler fallback；meta 保留 `headCompensation`、`originMethod`、`eyeWidths/eyeOpen/lowEyeOpen`、`ellipseLimited`、`skipReason`；raw 与 smoothed 同时保留。
- **箭头**：继续固定长度，只改方向；起点为稳定 origin；VRM lookAt 继续使用 headLocal 与既有 clip。
- **诊断**：`#gaze-debug` 显示 origin、camera/headLocal、raw/smoothed、ellipse、skip reason、mirror；保留 `window.__lastGaze` 与 `window.__gazeStats`，新增 `skips`。

## 45 帧回放对比（同一录制视频、同一 0.2s 采样、42 有脸帧）

| 指标 | P5a 基线 | P5b | 目标 |
|---|---:|---:|---:|
| origin Δ p95 / max | .077 / .159 | **.0179 / .0193** | <= .03 / <= .08 |
| camera Δ p95 / max | 11.61° / 14.45° | **2.38° / 3.27°** | <= 6° / <= 12° |
| headLocal Δ p95 / max | 43.89° / 48.14° | **4.52° / 4.90°** | <= 12° / <= 20° |
| origin p50 | .036 | .0139 | — |
| camera p50 | 3.71° | 0.47° | — |
| headLocal p50 | 15.56° | 1.67° | — |

p95 使用 42 个有脸样本之间的相邻差；回放无 NaN，无单帧超限。视频无脸帧仍为 2.4/6.8/7.8s，不产生 gaze。

## 表情诊断

- `Avatar.setBlendshapes` 的 mapper catch 记录 `lastBlendshapeError`，首次 console.warn；不再空吞。
- `#expression-debug` 显示：model、landmarks、blendshape 长度/非零数、hasBlendshapes、hasOutput、lastMapping、err。
- `hasLandmarks=true` 且 `hasBlendshapes=false` 时 readout 显示“检测到人脸但无 52 表情输出”，不再混成“该模型无表情输出”。
- `window.__expressionDiag` 保存同一份诊断对象。
- P4b preset/custom 映射未改；P5a 42/42 有脸帧表情证据保持不变。

## 验证

- `node --check` 全前端 JS/MJS
- `node --test tests/*.test.mjs`: 70/70
- 新增 gaze-stability 测试：眼中心 origin、椭圆约束、单步限速、低眼开度保持、无脸/无头 fallback
- 生产页 photo：`#gaze-debug` 和 `#expression-debug` 均显示；无 page error
- fake camera 镜像：debug 带 mirror，headLocal 受限；readout 正常；无 page error
- video：143 帧处理/播放，skip low-eye-open 正常；无 page error
- 未改 P4b 映射/资产/52/emotion/AU

## 限制

- 45 帧回放是录制视频的 5 Hz 样本；真实 30 FPS 摄像头下 EMA/限速更细，但真实摄像头四方向与受控头转仍需人工复核。
- EMA/单步限速是稳定性优先的默认值；可用 `GAZE_TRACKER_DEFAULTS` 调整。
- P5a 的“有人脸无表情”在当前环境仍无法复现；本轮只增加诊断，未盲改映射。
