# P2 眼神方向：iris fallback 与 LibreFace 2.0 阻塞记录

## 当前实现

- 输入：MediaPipe FaceLandmarker 478 landmarks。
- 输出契约：

```js
{
  origin: { x, y, z },       // x/y: 478 点包围盒中心；z: 0..467 平均 z
  direction: { x, y, z },    // 单位向量；+x 画面右，+y 画面上，-z 前方
  yawDeg, pitchDeg,          // 度；正 yaw 右，正 pitch 上
  source: "iris",
  confidence,
  valid: true
}
```

- 虹膜：468–472 / 473–477；眼角：33/133、362/263。
- P2.1 已加入头姿补偿：顶层 camera 仍供箭头，新增 `headLocal` 供 VRM；优先用 facialTransformationMatrix，缺失时用 headEuler，再缺失回退 camera。
- 无虹膜、低可见度或几何异常返回 `null`，不写 `lookAt`；由既有 52 eyeLook 或上一帧接管。
- 2D 箭头画在源画面上并使用 camera 方向；VRM 通过单一 `lookAt` writer 消费 headLocal。
- P2.1 详细验收见 `doc/P2.1_GAZE.md`。
- camera 约每 3 帧更新一次；photo/video 每帧更新。

## LibreFace 2.0 探测结论

- 官方 `libreface/gaze_estimation` 是 MediaPipe 468×3 = 1404 维输入的 MLP。
- 正确 `mlp.pt` 由官方从 Google Drive 下载；本地与 workbench 访问 Google Drive 均超时。
- 仓库自带 `checkpoints_mlp/mlp_unfiltered.pt` 是 822 维（274×3）输入，与官方 1404 维契约不一致，不能冒充。
- NuGet LibreFace 2.0 包只含 AU/FE ONNX，没有 gaze ONNX。
- 因此 LibreFace 2.0 尚未接入；当前只实现 `source:"iris"` fallback。

## 后续接入条件

只有拿到官方 1404 维 `mlp.pt`、官方预处理、输入/输出契约和 SHA 后，才单独接 ORT Web；不和 iris fallback 混在一个 PR。

## 许可

LibreFace 代码/权重为 USC research / non-commercial 许可；页面标注“虹膜几何近似（LibreFace 未加载）”。若未来接入，必须继续标注 research / non-commercial，不商用。
