# 视频节点一键转文字（串联本地提取音频与语音识别）

## 目标与边界

- 关联工单：Issue #1416。
- 在 `omnimux-workflow` 中为视频节点新增「转文字」工具栏入口（默认收纳在「更多」级联子菜单中，可固定到 5 槽顶栏），包含两个一键动作：「提取 SRT 字幕」与「提取纯文本」。
- 后端新增 `POST /omnimux-workflow/api/workspaces/:id/transcribe-video`，内部串联既有本地 `videoProcess`（`audio_extract`）与既有中枢 `speechToText` 服务，结束后清理临时音频文件，不新建永久中间音频节点。
- 源视频节点零写入；每次点击在右侧无重叠槽位新建独立下游文本卡片并建立非执行血缘连线（`video_transcribe -> text`）。SRT 输出写入 `contentFormat: 'srt'` 以复用 `.srt` 导出与折叠生成面板行为；纯文本输出不设 `contentFormat` 以便直接编辑或接入下游提示词。
- 失败或中断后支持在下游卡片原地重试并保留原始格式（`transcribeFormat`），源视频删除后不补建悬空连线。
- 严格限定改动在 `plugins/plugins/omnimux-workflow/` 与本规格文件；**不修改** `plugins/plugins/omnimux/` 或 `plugins/plugins/omnimux-video/`。

## 假设

假设现有工作流宿主的 `videoProcess` 能力（`audio_extract`）可以在无音轨视频上稳定返回 `no_audio_stream: true`、在有音轨视频上输出可被 `speechToText` 服务直接读取的非空本地音频文件，且 `omnimux` 的 `speechToText` 接缝已支持可选 `language` 参数与 `srt` / `text` 两种 `response_format`。

## 证伪方式

在独立自动化测试中使用确定性 `audio_extract` 适配器桩（对齐 `omnimux-video` `audio_extract` 返回契约：非静音音频写入非空 MP3 且不返回 `result.duration`，静音视频返回 `no_audio_stream: true`；遵守跨插件边界门禁且避免 CI 无 `ffmpeg` 导致失败），同时本机已使用真实 `ffmpeg`/`ffprobe` 实测提取验证，挂接模拟 `speechToText` 接缝，验证：① 有音轨视频能产出非空 MP3 并被正确转写为 `srt` 与 `text`，随后临时目录被清理；② 静音视频返回 `422 no-audio-stream` 并清理临时目录；③ 缺少 `speechToText` 接缝时在调用 `audio_extract` 之前即返回 `503 needs-provider`；④ 跨来源、私网地址、非白名单协议、虚拟媒体 `?path=` 走私与逃逸符号链接均返回拒收状态码；⑤ 在真实浏览器验证 `更多 -> 转文字 >` 级联子菜单、固定到顶栏下拉、390px 窄屏无横向溢出、下游卡片独立生成与错误原地重试不产生重复节点。

## 开源对标与方案决策

- 决策级别：L2-Light
- 决策类型：ux-paradigm
- 决策边界：在保持源视频零侵入、不新增中间音频节点和不修改兄弟插件的前提下，以最少的点击步数完成视频到字幕或纯文本的转换，同时复用工作流既有的派生任务生命周期与安全路径校验。

### 对标 1：LibTV 视频悬浮工具栏级联子菜单与一键派生卡片

- 来源：LibTV 画布视频节点悬浮工具栏公开交互观察（与本仓视频工具栏调研同批）
- 固定版本：2026-12-27 公开网页端实测记录
- 证据引用：视频节点悬浮胶囊顶栏与「更多」下拉菜单中 `分离音视频 >`、`去字幕 v`、`片段截图 v` 级联二级入口，以及 `提示词反推` 的零弹窗一键派生下游卡片模式
- 证据等级：official-doc
- 借鉴点：使用二级子菜单直接区分输出格式（`提取 SRT 字幕` / `提取纯文本`），避免额外弹窗阻断高频单步操作；默认收在「更多」中并支持固定到顶栏，与现有 5 槽自定义工具栏一致；点击后立即在右侧派生独立文本卡片，不锁定源视频节点。
- 不采用及原因：不复制第三方图标、配色或文案资产，完全使用 `DESIGN.md` v3.0 令牌与现有 `FloatingTopPill` 级联菜单；不引入需要重度 GPU 的本地 Whisper 模型推理，复用已有中枢 `speechToText` 接缝。
- 反面样本或已知限制：当前中枢 `speechToText` 不支持在离线无凭据环境执行真实云端识别，需在失败态给出可本地化的明确错误提示并支持卡片内原地重试。

### 对标 2：仓内既有派生工具模式（`videoReversePrompt` 与 `speechToText`）

- 来源：`plugins/plugins/omnimux-workflow/src/`
- 固定版本：当前基准提交（Issue #1416 分支起点）
- 证据引用：`src/workflow/videoReversePrompt/service.ts`（`resolveContainedVideoRef` 异步安全路径校验）、`src/canvas/editor/utils/videoReversePromptRunner.ts`（独立于源节点挂载周期的异步取消与结算）、`src/canvas/editor/utils/planSpeechToTextDownstream.ts`（`contentFormat: 'srt'` 下游字幕节点契约）
- 证据等级：source-read
- 借鉴点：严格异步文件 I/O、请求取消信号透传、按源节点存在性防悬空连线、工作区切换或删除目标节点时立刻中断结算，以及错误码对称中英文翻译不透传后端中文报错。
- 不采用及原因：不复用 `speechToTextRoutes` 直接接受外部 `audioPath` 的旧式同步路径解析逻辑（该逻辑存在 `existsSync` 与宽松匹配），改为独立的严格异步 `resolveStrictTranscribeVideoRef`。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（基于现状最小改动） | 前端先调 `extract-audio` 建音频节点，再自动调 `speech-to-text` 建字幕节点，无新后端路由 | 画布上强制多出一个用户不需要的临时音频节点和两条连线；中途切换页面或删除中间节点会遗留半成品状态，重试链路分散在两个节点上 | 用户只想从 10 秒视频直接拿 SRT 或文案时，画布迅速被冗余音频节点塞满 | 放弃 |
| 方案 B（推荐方案） | 新增后端 `transcribe-video` 路由在服务端临时目录完成 `audio_extract` → `speechToText` → 清理，前端复用级联菜单一键直出 SRT 或纯文本卡片 | 需新增一个薄路由与对应异步 runner 和单测 | 若视频无音轨、时长极长或中枢语音识别服务未启用，需明确返回结构化错误码并清理临时文件，支持下游卡片原地重试 | 采用 |

### 证伪条件与最小验证

- 推翻条件：若真实 `omnimux-video` 的 `audio_extract` 输出无法直接被 `speechToText` 读取，或静音 MP4 不返回 `no_audio_stream: true`，或跨插件模型对齐检查报漂移，则停止铺开并重评方案。
- 最小实验：在 `videoTranscribe.test.mjs` 中使用确定性 `audio_extract` 适配器桩对齐契约（本机另行用真实 `ffmpeg`/`ffprobe` 完成提取验证）并挂接模拟 `speechToText`，验证 `srt`、`text` 与静音 `422 no-audio-stream` 三条主路径与临时目录清理。
- 原创与许可证声明：全部代码与交互界面均为本仓原创实现，未复制第三方源码或视觉资产；默认转写模型继续引用既有常量 `DEFAULT_SPEECH_TO_TEXT_MODEL`。

## 旧标准变更

- `plugins/plugins/omnimux-workflow/src/canvas/editor/utils/toolbarDerivedTaskContract.test.mjs` :: `TOOLBAR_DERIVED_ACTION_REGISTRY: 覆盖全部 24 个工具栏派生操作并满足统一契约`
  - 原断言：断言 `TOOLBAR_DERIVED_ACTION_REGISTRY` 长度与唯一 `id` 数量均为 `24`。
  - 变更理由：本次新增第 25 个视频工具栏派生操作 `video-transcribe`（`origin: 'video_transcribe'`），需同步更新注册表计数与用例名并补齐对应规划器测试。
  - 新期望证据：同名递增为 `TOOLBAR_DERIVED_ACTION_REGISTRY: 覆盖全部 25 个工具栏派生操作并满足统一契约`，已在本分支通过全部契约与连点不重叠测试。
