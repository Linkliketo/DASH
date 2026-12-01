# P4b mapping-only 优化与验收

## 范围

只改 preset/custom 映射层；不换 VRM 资产、不改 52 契约、不改 P2.1 gaze 或 P3b-2 emotion/AU。

## 改动

1. **移除整组硬归一化**
   - `facemap.mjs` 的 MOUTH/EMOTION 从 `normalizeGroup` 改为 `softLimitGroup`，软上限 1.25。
   - 输入 `mouthSmileLeft=1` 时，preset 从 `happy 0.583 / relaxed 0.417` 变为 `happy 0.7 / relaxed 0.5`。
   - `mouthStretchLeft=1` 从 `ih 0.455 / ee 0.545` 变为 `ih 0.5 / ee 0.6`。
   - 超过软上限时仍按比例轻度压缩，避免 VRM 多重 morph 过驱动。

2. **browInnerUp 上下文路由**
   - custom 的 `sadBrow` 乘上 sad-mouth 证据（frown/lowerDown/press）。
   - 单独 `browInnerUp=1`：`browSorrow/eyeSorrow` 从 1.0 降到 0.15，`browInnerUp` 仍为 1.0。
   - `browInnerUp + mouthFrown`：`browSorrow/eyeSorrow` 回到 1.0，保留悲伤表情。
   - 这是上下文路由，不是删除通道。

3. **细嘴型**
   - 新增 custom `mouthDimple` -> 已有 `MTH_Fun` target；避免 MTH_Fun 闲置。
   - 其余已有 MTH A/I/U/E/O/Joy/Sorrow/Down/Up/Close/Angry 等继续使用。
   - 未新增 target；cheekSquint 仍按既有规则 skipped。

4. **左右通道**
   - blink、custom eyeSquint L/R 保留左右独立。
   - brow/mouth 左右不可分是资产 target 限制，继续 max；没有伪造左右 target。

## P4a 回归

| 项 | P4a baseline | P4b |
|---|---|---|
| preset mapped channels | 28/52 + 10 eyeLook via lookAt | 28/52 + 10 eyeLook via lookAt |
| custom mapped channels | 27/52 + 10 eyeLook | 29/52 + 10 eyeLook |
| custom defs | 21 | 22（mouthDimple） |
| custom skipped | 1（cheekSquint） | 1（cheekSquint） |
| monotonicity violations | 0 | 0 |
| preset smile 1.0 | happy .583 / relaxed .417 | happy .7 / relaxed .5 |
| custom browInnerUp alone | browSorrow 1 / eyeSorrow 1 | 0.15 / 0.15 |

52 通道 impulse（0.25/0.5/1.0）new tests cover:
- all channels monotonic in both modes;
- `browInnerUp` context;
- smile soft limit;
- mouthDimple/MTH_Fun;
- blink split and cheek target absence.

## 性能

Synthetic 52-channel mapping benchmark, no smoothing/calibration:

| mode | P4a baseline p50/p95 | P4b p50/p95 |
|---|---:|---:|
| preset | 0.0097 / 0.0171 ms | 0.0057 / 0.0116 ms |
| custom | 0.0134 / 0.0189 ms | 0.0053 / 0.0089 ms |

P4b 不超过 baseline 110%；这里只测 mapping 层，不含浏览器渲染/推理。

## 视觉 A/B

- 录制视频：`single_face_vedio_every_position.mp4`，1280×720，30 fps，9.47 s；9 个时间段（0.2/1.2/2.0/3.0/4.0/5.0/6.0/7.0/8.5 s）。
- 截图由 agent 在无 emotion 的本地页面生成；A/B 标签先隐藏，评分后解码：A=preset，B=custom。
- 证据：`D:/P4b-evidence/`（contact sheets + individual shots）。
- 这是 agent 视觉 A/B，不是独立人类盲评；分数应视为 provisional，不能宣称已通过真人盲评。
- 标签不是独立盲评：评分由 agent 完成，A/B 映射只在评分表生成后写入报告。

| t(s) | 嘴 A/B | 眉 A/B | 眼 A/B | 脸颊 A/B | 整体 A/B |
|---:|---:|---:|---:|---:|---:|
| 0.2 | 3/3 | 3/3 | 3/3 | 1/1 | 3/3 |
| 1.2 | 3/3 | 3/3 | 3/2.5 | 1/1 | 3.5/3 |
| 2.0 | 3/3.5 | 3/3.5 | 3/3.5 | 1/1 | 3/3.5 |
| 3.0 | 3/3.5 | 3/3.5 | 3/3.5 | 1/1 | 3/3.5 |
| 4.0 | 3/3.5 | 3/3.5 | 3/3.5 | 1/1 | 3/3.5 |
| 5.0 | 3/3.5 | 3/3.5 | 3/3.5 | 1/1 | 3/3.5 |
| 6.0 | 3/3.5 | 3/3.5 | 3/3.5 | 1/1 | 3.5/3.5 |
| 7.0 | 3/3.5 | 3/3.5 | 3/3.5 | 1/1 | 3.5/3.5 |
| 8.5 | 3/3.5 | 3/3.5 | 3/3.5 | 1/1 | 3.5/3.5 |

平均：嘴 3.0/3.39，眉 3.0/3.39，眼 3.17/3.28，脸颊 1.0/1.0，整体 3.17/3.33。custom 在 brow/mouth 细节上更明显，但部分眨眼帧更夸张；cheek/nose 两者均受资产限制。因此本次不强制把 custom 设为默认。

## 结论

- mapping-only 有可测收益：软上限保留 smile/stretch 细节，browInnerUp 不再三重全量驱动，mouthDimple 使用 MTH_Fun。
- 硬限制仍在：无 cheek/nose target、brow/mouth 无 L/R target；这些只能通过资产替换解决，属于 P4c 候选，不在 P4b 扩范围。
- 默认模式保持 preset；custom 仍是可选实验模式。若后续真人盲评确认 custom 明显更优，再单独建议切换。
