# 修复视频模型不支持报错归类、headlessSkill 前置校验与可执行引导

- 关联工单：[#1835](https://github.com/omnimux-ai/omnimux-client/issues/1835)
- 产品契约：严格保持方案 A（默认跟随当前会话模型，不自动切换模型、不产生意外计费、不做静默回退）。

## 背景与根因

1. **缺陷 A（`omnimux-video` 错误归类失真）**：执行中枢拒绝不支持视频输入的会话模型时返回中文报错（如 `当前模型（omnimux:deepseek-v4-flash）不支持视频输入……`），而 `plugins/plugins/omnimux-video/src/understand/hub-errors.js` 仅匹配英文文本 `does not accept video input`，导致误映射为 `video-invalid-input`，上游与工作流误导用户更换视频文件。
2. **缺陷 B（`headlessSkill` 视频前置白耗）**：`plugins/plugins/omnimux/src/headless/execute.js` 在读取本地视频与调用 `video_inline_analysis_prepare` 压缩大视频（`prepareHeadlessTransport`）之后才执行 `textComplete.execute`，导致目标锁定模型不支持视频输入时仍白耗大视频读取与压缩时间。
3. **缺陷 C（缺少可执行引导）**：保持不自动切换模型的前提下，模型模态不支持报错缺少明确的下一步指引（先调用 `omnimux_models_list` 查看支持视频的模型后显式传入 `model` 参数，或在插件设置中指定工具模型 `toolModel` 重试，且不要退回命令行拼帧绕行）。

## 方案

1. 新增 `plugins/plugins/omnimux/src/text/modality-error.js`，统一构造携带 `details.reason: 'model-modality-unsupported'`、`details.model`、`details.unsupportedModalities`、`remediation` 与 `nextAction: 'omnimux_models_list'` 的 `OmnimuxError('omnimux-invalid-request', ...)`。文案使用 `、` 而非 `/`（避免下游路径脱敏正则将文案替换为 `<path>`）、不使用中点 `·`，长度控制在 200 字符以内；视频模态明确提示不自动切换模型、调用 `omnimux_models_list` 后显式传 `model` 或在插件设置中指定 `toolModel` 重试，并提示勿退回命令行拼帧绕行。非视频模态不附带拼帧提示。`official-dispatch.js` 复用并重导出 `MEDIA_TYPE_LABELS` 与 `describeMediaTypes`，`catalog.js` 与 `pinned-lane.js` 全部改用该统一构造函数。
2. 在 `plugins/plugins/omnimux/src/text/pinned-lane.js` 抽取 `validatePinnedTargetModalities`，复用禁用检查、下架检查、白名单路由校验、未列名官方模型契约校验与非官方复杂媒体协议校验；在 `plugins/plugins/omnimux/src/text/execute.js` 与 `executeOmnimuxText` 共用 `normalizeAgentAlias`、`resolveTextTargetState` 与 `resolveOfficialDefaultText`，导出零文件读取、零凭据解析、零网络请求的 `preflightOmnimuxTextModalities`。`mountTextComplete` 暴露 `preflight(req)`，`executeHeadlessSkill` 在 `skills.get` 之后、`prepareHeadlessTransport` 之前调用 `textComplete.preflight`（同步透传可选 `request.snapshot` 保证前置校验与执行使用同一份网关快照）。
3. 在 `plugins/plugins/omnimux-video/src/understand/hub-errors.js` 优先依据结构化 `details.reason === 'model-modality-unsupported'`（若 `unsupportedModalities` 为非空数组则要求包含 `'video'`）判定，同时兼容中英文与中英混排文本回退（涵盖 `视频输入`、`图片、视频输入`、`图片 / 视频输入`、`视频（video）输入`、`does not accept/support video input` 与 `video input is not supported`），并透传 `remediation` 至 `VideoError.hint`，不误伤仅不支持图片或视频文件本身不合规的错误。
4. 同步更新 `plugins/docs/contracts/headless-skill-execution.md`。不修改 `omnimux-workflow` 下游映射（其已原生处理 `video-understand-unsupported` 并透传 200 字符脱敏摘要）。

## 回归验证

### omnimux-video 中英文与结构化视频不支持错误归类

- 输入范围：中文、中英混排与英文模型拒收文本，携带 `details.reason: 'model-modality-unsupported'`（含 `['video']` 与仅 `['image']`）的结构化错误，以及视频文件不合规或仅接受文本与图片的错误；覆盖 `mapHubError`、`executeVideoAnalyze` 与 `executeVideoReversePrompt`。
- 性质：模型不支持视频输入时稳定映射为 `video-understand-unsupported`（保留 `upstreamCode`、原文 `message` 与可选 `hint`），仅不支持图片或视频文件自身不合规时保持 `video-invalid-input`。
- 属性用例：`plugins/plugins/omnimux-video/src/understand/understand.test.js`
- 撤回后失败：修复前运行 `node --test plugins/plugins/omnimux-video/src/understand/understand.test.js`，退出码 1（19 通过 / 2 失败）：中文样本返回 `video-invalid-input` 而非预期的 `video-understand-unsupported`。
- 恢复后通过：同一命令退出码 0（21/21 通过，补充了多模态 `defaults` 尾部 `（video）`、文本模态、`model-modality-unsupported` 非视频与无 `details` 边界、`：`/文件损坏防误判及 `VideoError.hint` 透传）；`npm --prefix plugins/plugins/omnimux-video test` 全量 317/317 通过，`hub-errors.test.mjs` 7/7 通过。

### headlessSkill 大视频读取与压缩前置模型校验

- 输入范围：10MB 本地 MP4，分别搭配未列名官方会话模型 `omnimux:deepseek-v4-flash`、非官方 `anthropic-messages` 会话模型、显式覆盖的非视频 `toolModel`，省略 `request.snapshot` 复用前置校验返回的单份快照，以及在变异 Contract v2 快照中新增的未知视频模型 `video-preview-2027` 显式覆盖纯文本会话模型。
- 性质：目标锁定模型不支持视频输入时，在 `prepareHeadlessTransport` 执行本地读取与 `video_inline_analysis_prepare` 压缩之前立即失败并返回可执行中文引导（`videoProcess.execute` 调用 0 次且不发出 `preparing-media` 事件）；未显式传 `snapshot` 时前置校验与执行/修复复用同一份网关快照；显式传入支持视频的模型时正常通过前置校验并执行媒体准备。
- 属性用例：`plugins/plugins/omnimux/src/headless/headless.test.js`
- 撤回后失败：修复前运行 `node --test plugins/plugins/omnimux/src/headless/headless.test.js`，退出码 1（21 通过 / 1 失败）：未在前置阶段拒绝，返回错误缺少 `details.reason === 'model-modality-unsupported'`（实际为 `undefined`）。
- 恢复后通过：同一命令退出码 0（22/22 通过）；3 种不支持视频的目标模型场景均满足 `videoProcess.execute` 调用 0 次且不发出 `preparing-media` 事件（场景 1 另断言 `httpCalls === 0`），单快照复用与变异快照新增未知视频模型场景均通过。

### 执行中枢结构化模态错误与可执行引导文案

- 输入范围：未列名官方模型拒收视频、未列名官方模型拒收图片、非官方 `anthropic-messages`（含模型 ID 中 `/`）拒收视频、变异 Contract v2 快照中白名单模型移除视频输入、以及默认池无任何视频模型可用 5 条路径。
- 性质：保持不自动切换模型与零 HTTP 调用，统一抛出携带 `details.reason: 'model-modality-unsupported'`、`details.model`（保留原始值）、`details.unsupportedModalities`、`remediation` 与 `nextAction: 'omnimux_models_list'` 的 `omnimux-invalid-request`；文案含 `omnimux_models_list`、`model`、`toolModel`、`不会自动切换模型`，视频场景另含 `请勿退回命令行拼帧绕行`（非视频场景不含 `拼帧`），不含 `/`（模型 ID 中 `/` 在文案展示时转为空格以防下游脱敏正则截断引导句）或 `·`，长度不超过 200 字符（默认池保留 `video` 关键词）。
- 属性用例：`plugins/plugins/omnimux/src/text/tool-model-fallback.test.js`
- 撤回后失败：修复前运行 `node --test plugins/plugins/omnimux/src/text/tool-model-fallback.test.js`，退出码 1（16 通过 / 1 失败）：实际错误缺少 `details.reason === 'model-modality-unsupported'`（实际为 `undefined`）。
- 恢复后通过：同一命令退出码 0（17/17 通过）；5 条模态拒绝路径均通过 `details.model`、结构化字段、引导文案（含 `/` 模型名防截断）与零 HTTP 调用断言。
- 兄弟路径排查：已检索全仓 `headlessSkill.run` 与模型不支持多模态报错站点，所有消费者均经 Hub `headlessSkill` 执行并在前置校验阶段统一拦截；`catalog.js` 与 `pinned-lane.js` 的 4 处模态拒绝全部收口至 `modality-error.js`；`omnimux-video` 的 `analyze.js` 与 `reverse.js` 均经 `mapHubError` 统一归类；`omnimux-workflow/src/workflow/videoAnalyzeFailure.ts` 已原生处理 `video-understand-unsupported` 并透传 200 字符无 `/` 脱敏摘要。
