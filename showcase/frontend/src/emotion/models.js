// 官方 NuGet LibreFace 2.0.0 ONNX 元数据。权重不进入 git；部署时放到 models/libreface/。
// 来源：https://www.nuget.org/packages/LibreFace/2.0.0
// 许可：USC research / non-commercial；商用需 USC Stevens 授权。
export const LIBREFACE_LICENSE = "USC research / non-commercial";

export const EMOTION_MODELS = {
  fe: {
    url: "/models/libreface/LibreFace_FE.onnx",
    bytes: 45183115,
    sha256: "83ffa44dcdb902361685aad01097f75582126e4e512e6925d763fe5a5f42cf75",
  },
  encoder: {
    url: "/models/libreface/LibreFace_AU_Encoder.onnx",
    bytes: 44883922,
    sha256: "2eaf01eb6dffe3b6f50f8e84eb1ecf315e332c972fd77e12187a7bb956575d8c",
  },
  intensity: {
    url: "/models/libreface/LibreFace_AU_Intensity.onnx",
    bytes: 289061,
    sha256: "9c0c23a826e326ff6a5c9545e9792ec1624d0254588e5f3ab3bfef0e270dc374",
  },
  presence: {
    url: "/models/libreface/LibreFace_AU_Presence.onnx",
    bytes: 289059,
    sha256: "a789de833cfb69a54e7706dd30a0935faa04e6a7273449ff5e564aeb61e99087",
  },
};

export const EMOTION_MODEL_BYTES = Object.values(EMOTION_MODELS).reduce((sum, m) => sum + m.bytes, 0);
