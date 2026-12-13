# 修复 indextts-2 text_to_speech 参考音频字段与托管链

- **影响范围**：`plugins/plugins/omnimux`
- **追踪豁免**：本改动针对网关契约联合复核发现的跨端单字段错配缺陷直接实施定向修复，变更边界仅限 `indextts-2` 同步语音参考音频字段映射、托管上传与防泄漏护栏，全部证据与回归验证记录于本文档与对应 PR。

## 问题与根因

1. **字段名错配**：线上网关为 `indextts-2` `text_to_speech` 挂载的 `openai_audio_speech` 协议（`POST /v1/audio/speech`）在 `autodl` 插件中读取 `reference_audio`（及兼容别名 `prompt_simple`、`ref_audio`、`ref_audio_0`、`audio`、`audios`），并在网关契约中声明 `inputs[].slot = "reference_audio"`（`required: true, min: 1`）。但客户端 `map.js` 与 `vendors/omnimux.js` 对所有 `text_to_speech` 统一发出 `references: [{ audio_url }]`，网关侧并不解析 `references[0].audio_url`，导致实请求必然被拦截返回 400。
2. **本地音频托管缺失**：`execute.js` 的 `text_to_speech` 分支原先直接调用 `generateSpeech` 而跳过 `hostLocalAssetsIfNeeded` 与 `prepareReferencePayload`，同时 `gateway-upload.js` 与 `prepare.js` 未处理顶层 `reference_audio` 字符串字段，使本地 WAV 路径无法自动上传换取公网链接或在禁用上传时触发前置拦截。

## 回归验证

### indextts-2 text_to_speech 输出 reference_audio 并拦截未托管本地路径

- 输入范围：随机生成公网 `http://` / `https://` 音频 URL（`.wav` / `.mp3`）与非空白文稿字符串、本地 WAV 音频文件路径及缺省参考音频样本。
- 性质：当操作契约声明 `reference_audio` 槽位（或模型为 `indextts-2`）时，`guardSubmit`、`mapOmnimuxInput` 与 `executeOmnimuxMedia` 必须输出顶级 `reference_audio` 字段且不得附带 `references`；缺省参考音频必须触发 `min_unsatisfied`；本地路径默认走预签名/引用存储上传后再发往 `POST /v1/audio/speech`，关闭上传时必须在 HTTP 前按本地路径拒绝；非 `reference_audio` 槽位的既有语音模型保留 `references` 载荷形态，`voice_clone` 保留 `/v1/tasks/autodl` 与 `prompt_simple`。
- 属性用例：`plugins/plugins/omnimux/src/catalog/contract/submit-guard/indextts2-speech.test.js`
- 撤回后失败：暂退 `plugins/plugins/omnimux/src/catalog/contract/submit-guard/map.js` 中 `usesReferenceAudioSlot` 向 `vendor.reference_audio` 写入分支后，执行 `node --test plugins/plugins/omnimux/src/catalog/contract/submit-guard/indextts2-speech.test.js` 退出码 `1`，属性用例断言 `vendorPayload.reference_audio` 为 `undefined`（期望 `http://cdn.example.test/voice-1.wav`），端到端断言实际载荷携带 `references: [{ audio_url }]` 而缺少 `reference_audio`。
- 恢复后通过：恢复 `map.js` 改动后重新执行 `node --test plugins/plugins/omnimux/src/catalog/contract/submit-guard/indextts2-speech.test.js` 退出码 `0`，3 组用例（25 次属性采样、公网 URL / 本地预签名上传 / 未托管失败闭环、回退与兄弟路径）全部通过。
