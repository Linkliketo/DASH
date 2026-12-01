# P3b-2 本地验收记录

## 自动测试

```text
node --check：全部通过
node --test tests/*.test.mjs：53/53 通过
```

## 浏览器 smoke

本地临时服务：`showcase/frontend`，`127.0.0.1:8781`，COOP/COEP；权重只在本地 ignored 目录。

| 场景 | 结果 |
|---|---|
| photo | `photo · 本地推理完成`；overlay top-3；8 类完整；AU 两表有值；无 page error |
| camera（fake Y4M） | `● 运行中（camera · 本地推理）`；约 4.39 Hz；无 page error |
| video | 142 帧；36 个 250 ms 情感样本；播放时 top-3/读数更新；无 page error |
| no face | `没有检测到人脸`；overlay 隐藏；情感读数显示加载/无结果；无 page error |
| emotion model 404 | 情感 fallback 文案可见；52/face 仍完成；无 page error |
| mobile 390x844 | overlay 宽 190 px，页面 scrollWidth=390，无横向溢出 |

## 观测

- 加载约 0.62–0.79 s。
- photo p50 约 249 ms。
- camera p50 约 228 ms / p95 约 327 ms / 4.39 Hz。
- video p50 约 234 ms / p95 约 297 ms / 4.27 Hz。
- AU debug 默认折叠；intensity 与 presence 分表。
- 失败时 `emotion/AU` 为 null，不写 0；不阻塞 478/52/gaze/VRM。
