# P1 全身识别模型资产

B 模式只按需加载以下两个 MediaPipe 模型。二进制文件不进入仓库；本地测试或部署前需要放到 `showcase/frontend/models/`。

| 文件 | 大小 | SHA-256 |
|---|---:|---|
| `pose_landmarker_lite.task` | 5,777,746 B | `59929e1d1ee95287735ddd833b19cf4ac46d29bc7afddbbf6753c459690d574a` |
| `hand_landmarker.task` | 7,819,105 B | `fbc2a30080c3c557093b5ddfc334698132eb341044ccee322ccf8bcf3607cde1` |

## 本地测试

```powershell
cd D:\DASH\p1-fullbody
Copy-Item D:\DASH\V0FastTest\models\pose_landmarker_lite.task showcase\frontend\models\
Copy-Item D:\DASH\V0FastTest\models\hand_landmarker.task showcase\frontend\models\
```

## 部署

将上述两个文件上传到服务器的：

```text
/var/www/dash-frontend/models/
```

同时确保 `models/manifest.json` 中的 aux 条目已部署。face 模型和 VRM 资产仍按原有流程上传。

B 模型缺失时，页面会提示“全身模型加载失败，继续仅面部”，A 模式和 face 52 维路径不受影响。


## 实验性边界

- B 模式（pose/hand）当前标记为实验性，**不宣称 30 FPS / 33ms 达标**。
- 实测参考：Intel Arc D3D11 真实渲染器约 8 FPS、body 约 105ms；SwiftShader 约 17-18 FPS、body 约 70ms。
- 每次打开页面默认 A 模式；B 模式不做自动恢复，必须由用户手动点击“全体识别（实验）”。
- 真实摄像头左/右/上/下手势和镜像方向尚未验收；当前只有 fake camera 单侧持卡 smoke。
- 若验收要求 B 模式 30 FPS 或真实摄像头方向，需要继续优化/补测，不能按达标结项。
