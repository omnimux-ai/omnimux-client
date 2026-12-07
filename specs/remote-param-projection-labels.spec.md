# Fix Spec: 远端参数投影、选项展示标签与跨插件真实渲染回归门禁 (Issue #769)

## 问题背景与根因

1. **选项展示标签缺失导致视频控件渲染空白**：网关 `effective_video` 原始参数枚举值仅返回裸值（如 `"16:9"`、`"720p"`），客户端投影边界 `toLocalParameter()` 未生成 `{ value, label }` 中的 `label` 字段，而画布端 `CfgAspectGrid` / `SegmentControls` 按“完全消费 Hub 投影对象”设计直接渲染 `opt.label`，致使按钮渲染为空白且现有源码字符串扫描单测无法拦截。
2. **本地视频 YAML 残留覆盖与多选项默认伪造**：Hub `gateway-contract.js` 仍将本地 `specs/video-models.yaml` 的 `parameters` 合并进网关视频模型（污染远端契约并泄漏未声明字段），且在网关刻意省略多选项默认值（如 `seedance-2-5` 必选的 `duration` / `resolution` / `aspect_ratio`）时伪造 `options[0]` 默认值；音频模型中 `suno` / `doubao-asr-bigmodel` / `seedasr-auc` 在网关侧尚下发空 `parameters: []`，需保留音频本地合并并补齐历史标量选项标签。
3. **缺少必填参数提示暴露原始英文字段名**：`SubmitGuard`（`guard.js`）与画布适配层（`videoParamAdapter.ts`）直接输出 `请设置参数「duration」` 等未映射键名。

## 修复原则与兄弟路径排查

- **单一投影边界与零兜底**：所有视频参数严格来自远端网关契约，禁止回落本地视频 YAML 与 UI 层 `??` 兜底，禁止在多选项未声明 `default` 时伪造默认值。
- **全目录标签与 Schema 收口**：
  - 在 `plugins/plugins/omnimux/src/catalog/gateway-contract.js` 的 `toLocalParameter()` 与 `resolutionFromOutputSizes()` 统一通过确定性 `formatOptionLabel()` 产出非空 `label`；视频家族禁止混入本地 `parameters`，多选项枚举仅在单项可选时收窄为默认选中，不捏造多选项 `defaultValue`。
  - 在 `plugins/plugins/omnimux/src/catalog/contract/schemas/parameterSchema.js` 收紧对象选项必须带非空字符串 `label`。
  - 将 `plugins/plugins/omnimux/src/catalog/specs/audio-models.yaml` 中 5 处历史标量字符串 `options`（`doubao-asr-bigmodel`、`seedasr-auc`、`seed-audio-1.0`、`gemini-3.8-flash-tts`、`whisper-1`）统一补全为显式 `{ value, label }` 对象，使 `verifyProjectedOptionLabels` 与 `gateway-contract.test.js` 对全目录所有模型、操作及变体选项强制校验非空字符串 `label`。
  - 统一 `plugins/plugins/omnimux/src/catalog/contract/submit-guard/guard.js` 与 `plugins/plugins/omnimux-workflow/src/shared/validation/lineConstraints.ts`（`formatRequiredParameterLabel`）的缺失必填参数中文名称映射，并在 `videoParamAdapter.ts`、`executionReadiness.ts` 与 `workflow/seam/submitGuard.ts` 全数复用（保留 `field` 规范键名不变）；同时在 `lineConstraints.ts` 的 `applyParameterConstraint()` 为仅声明 `range` 后被 `fixed` 收窄的选项补全非空 `label`。
- **跨插件真实渲染回归门禁**：新增 `plugins/plugins/omnimux-workflow/tests/gateway-catalog-param-popover.e2e.test.mjs`，把 Hub 真实归一化与目录构建输出喂给真实 `VideoParamPopover` / `ImageParamPopover` 组件与 `fast-check` 属性样本（零子控件 Mock），并与 `verifyProjectedOptionLabels` 一起接入 `plugins/package.json` 的 `verify:model-contracts`。

## 回归验证

### 缺陷一：Hub 投影选项缺少非空 label 导致画布视频/图片弹窗渲染空白按钮

- 输入范围：`seedance-2-5` `effective_video` 全量 7 组 × 4 操作（`first_frame` / `first_last_frame` / `text_to_video` / `video_multi_ref`）、`catalog.json` 示例分组、内置快照全量在售视频/图片模型及操作，以及 `fast-check` 生成的任意有效 `aspect_ratio` / `resolution` / `duration` 枚举与范围组合。
- 性质：对任意通过网关快照或内置契约构建的目录投影，所有模型、操作与渠道组变体 `options[]` 均包含非空字符串 `label`，且真实挂载 `VideoParamPopover` / `ImageParamPopover` 渲染出的全部 `role="radio"` 控件与 `.wf-cfg-aspect-card__label` / `.wf-cfg-seg__label` 文本非空，零原始字段名泄漏。
- 属性用例：`plugins/plugins/omnimux-workflow/tests/gateway-catalog-param-popover.e2e.test.mjs`
- 撤回后失败：在 `plugins/plugins/omnimux/src/catalog/gateway-contract.js` 临时撤回 `toLocalParameter()` 中的 `label: formatOptionLabel(name, ...)` 赋值后，运行 `node --test plugins/plugins/omnimux-workflow/tests/gateway-catalog-param-popover.e2e.test.mjs plugins/scripts/verify-model-contracts.test.mjs` 退出码 1（14 项用例 4 项失败）：`seedance-2-5` 真实渲染出现 `<span class="wf-cfg-aspect-card__label"></span>` 与 `<span class="wf-cfg-seg__label"></span>`，断言 `blank radio button rendered for seedance-2-5-1080p-plus/first_frame` 失败，`property` 属性测试与 `verifyProjectedOptionLabels` 门禁（`projected_option_label_missing`）均同步报错。
- 恢复后通过：恢复 `gateway-contract.js` 标签投影、补齐 `audio-models.yaml` 全部 `{ value, label }` 选项并启用 `verifyProjectedOptionLabels` 全量校验后，重跑上述命令与 `corepack pnpm --dir plugins run verify:model-contracts` 均退出码 0（离线全量通过）；另经只读实测 `GET https://omnimux.ai/api/pricing`（69 个模型）验证 `labelIssuesCount=0`、73 个视觉操作弹窗零空白。

### 缺陷二：视频模型严格遵循远端网关参数（禁止本地 YAML 泄漏与多选项默认伪造）

- 输入范围：包含 `seedance-2-0`、`wan-3.0`、`minimax-h3-video` 在内的网关视频模型及多选项未声明 `default` 的有效操作变体（含可选分辨率与比例枚举、受限 `duration.range`）。
- 性质：网关视频模型的参数集合、`range` 边界与 `options` 仅来源于远端契约；本地视频 YAML 参数（如 `watermark` / `returnLastFrame` / `webSearch` / `nsfwCheck`）不得混入，未声明 `default` 的多选项参数（`options.length > 1`）不得伪造 `options[0]` 默认值或写入发包请求体。
- 属性用例：`plugins/plugins/omnimux/src/catalog/gateway-contract.test.js`
- 撤回后失败：在 `plugins/plugins/omnimux/src/catalog/gateway-contract.js` 临时恢复 `family === 'video'` 本地参数合并与 `normalizedValues.length > 0` 多选项默认回填后，运行 `node --test plugins/plugins/omnimux/src/catalog/gateway-contract.test.js plugins/plugins/omnimux/src/catalog/gateway-video-group-contract.test.js` 退出码 1（19 项 2 项失败）：触发 `AssertionError: wan-3.0 should not inherit local watermark` 且在未传 `resolution` 时向请求体伪造了 `resolution: '480p'`。
- 恢复后通过：恢复 `family === 'audio'` 隔离与 `normalizedValues.length === 1` 单项收窄守卫并启用全量 `scanParams` 校验后，上述 19 项测试全数通过（退出码 0）。

### 缺陷三：缺失必填参数提示映射本地化名称并保留规范 `field`

- 输入范围：缺省必填参数的受管视频分组提交校验（`SubmitGuard` `validateDeclaredParameters`）与画布端 `resolveEffectiveVideoParams` 阻塞提示，覆盖 `duration` / `aspectRatio` / `resolution` 等必填字段。
- 性质：当远端声明参数 `required: true` 且用户尚未设置值时，`blocked[].field` 保持规范英文字段名用于表单高亮与校验，同时面向用户的 `message` 返回可读中文名称（如 `请设置参数「时长」`），杜绝原始英文键名直接暴露在界面报错条中。
- 属性用例：`plugins/plugins/omnimux/src/catalog/gateway-video-group-contract.test.js`
- 撤回后失败：在 `plugins/plugins/omnimux/src/catalog/contract/submit-guard/guard.js` 与 `plugins/plugins/omnimux-workflow/src/canvas/editor/components/MaterialNode/ConfigPanel/videoParams/videoParamAdapter.ts` 临时恢复裸字段拼接 `请设置参数「${field}」` 后，运行 `node --test plugins/plugins/omnimux/src/catalog/gateway-video-group-contract.test.js plugins/plugins/omnimux-workflow/tests/gateway-catalog-param-popover.e2e.test.mjs` 退出码 1（11 项 2 项失败）：断言 `raw key leaked in blocked alert: 请设置参数「duration」` 与正则 `/请设置参数「时长」/` 匹配 `'请设置参数「duration」'` 均触发 `ERR_ASSERTION`。
- 恢复后通过：恢复 `guard.js` 与 `lineConstraints.ts` 映射表（及 `videoParamAdapter.ts` / `executionReadiness.ts` / `submitGuard.ts` 调用）后重跑上述测试退出码 0（全部通过）。

### 缺陷四：网关 `inputGroups`（`minTotal -> min`）透传与 fail-closed 校验

- 输入范围：包含 `inputGroups`（如 `["reference_images", "reference_videos", "reference_audios"]` 至少 `1` 项、`minTotal >= 1`）的 `effective_video` 多模态变体及畸形/未知槽位/文本槽位异常 `inputGroups` 声明。
- 性质：Hub `toLocalOperation()` 必须将网关 `minTotal` 翻译为运行时契约 `min` 并写入 `effectiveOperations[].inputGroups`；畸形结构或引用未知/文本槽位时严格 fail-closed 拒绝该变体；`SubmitGuard` 与画布就绪校验共同按组合下限放行纯视频或纯音频参考并拦截全空输入。
- 属性用例：`plugins/plugins/omnimux/src/catalog/gateway-video-group-contract.test.js`
- 撤回后失败：在 `plugins/plugins/omnimux/src/catalog/gateway-contract.js` 临时屏蔽 `parsedInputGroups.inputGroups` 写入后，运行两项测试均退出码 1（2 项失败）：`gateway-video-group-contract.test.js` 无法保留并校验 `inputGroups`，`plugins/plugins/omnimux-workflow/tests/gateway-catalog-param-popover.e2e.test.mjs` 在 `minimax-h3-video` 零参考素材就绪校验时未返回 `min_unsatisfied`。
- 恢复后通过：恢复 `parseGatewayInputGroups()` 与 `toLocalOperation()` 透传后两项测试退出码 0（11/11 与 6/6 全过）。

### 缺陷五：`minimax-h3-video` 在受管 `openai_video` 协议下的准入、发包、托管与 `/content` 下载

- 输入范围：`minimax-h3-video` `effective_video`（`gateway_protocol: "openai_video"`）全部分组，覆盖 `digital_human`（`H3 数字人口播`）、`first_last_frame`、`video_multi_ref`、本地素材上传及 OpenAI Video `/v1/videos/:id/content` 取片路径。
- 性质：`digital_human` 仅在 `openai_video` 白名单中准入（不放开 `video_generations`）；受管模式下仍启用 H3 `metadata` 映射、对口型免 prompt 与本地 `metadata.*` 托管上传；轮询 `GET /v1/videos/:id` 完成响应携带 `object: "video"` 但省略直链 URL 时自动拼接 `.../videos/:id/content` 下载成片。
- 属性用例：`plugins/plugins/omnimux/src/catalog/gateway-video-group-contract.test.js`
- 撤回后失败：从 `OPENAI_VIDEO_OPERATIONS` 临时移除 `'digital_human'` 后运行 `gateway-video-group-contract.test.js` 退出码 1（11 项 1 项失败）：`minimax-h3-video` 分组列表丢失 `minimax-h3-video-digital-human`（实际仅剩 `['default', 'minimax-h3-video-first-last-frame']`）。
- 恢复后通过：恢复 `gateway-contract.js`、`guard.js`、`map.js`、`execute.js` 与 `openai-media.js` 后全套测试退出码 0（11/11 全过）。

### 缺陷六：`wan-3.0` 文档与网页参考槽位规范化且不误伤非文档同名槽位

- 输入范围：网关 `wan-3.0-standard` / `wan-3.0-prime` 发布的标量必填输入 `{ slot: "file", type: "file", required: true }`、`{ slot: "url", type: "url", required: true }`，以及非文档类的 LLM `{ slot: "pdf", type: "pdf" }` 与 ASR `{ slot: "file", type: "audio" }` 槽位。
- 性质：`file` / `url` 文档槽位在受管 `video_generations` 下规范化为 `file_url` / `link_url`（`type: "document"`、`source: "node_field"`、`min: 1, max: 1`），并可从模型顶层同名或规范槽位继承上传限制；同时保持 LLM `pdf` 槽位名及非文档类型同名槽位原样不变，`openai_video` 协议保持 fail-closed。
- 属性用例：`plugins/plugins/omnimux/src/catalog/gateway-video-group-contract.test.js`
- 撤回后失败：在 `plugins/plugins/omnimux/src/catalog/gateway-contract.js` 的 `normalizeInputType()` 临时移除 `'file'` 映射后运行两项测试（含 `plugins/plugins/omnimux-workflow/tests/gateway-catalog-param-popover.e2e.test.mjs`）均退出码 1：`wan-3.0-standard` 丢失 `document_to_video` 操作，画布端 `wf-video-file-url-section` 文档地址输入框缺失。
- 恢复后通过：恢复 `canonicalDocumentSlot()` 与 `resolveCanonicalInputDescriptor()`（仅限 `document` 类型重写）后全部测试退出码 0（11/11 与 6/6 全过）。

### 缺陷七：未选模式诚实摘要与零死点击、跨模型合法模式保留、固定自动时长去冗余开关

- 输入范围：多模式受管分组未选 `operation` 状态、跨模型切换合法 `operation` 继承场景，以及仅支持 `duration: -1`（如 `seedance-2-5-flash` `video_edit`）的浮层时长区域。
- 性质：未选模式时摘要胶囊显示「选择模式」（英文「Choose mode」），不伪造「文生视频」标签，且参数浮层仅渲染模式按钮而隐藏其余无效点击区；跨模型切换时仅在目标分组支持同一 `operation` 时保留模式并清空旧参数值；仅支持 `-1` 自动时长时不渲染冗余「自定义 | 自动」切换。
- 属性用例：`plugins/plugins/omnimux-workflow/tests/gateway-catalog-param-popover.e2e.test.mjs`
- 撤回后失败：在 `lineConstraints.ts`、`summaryFormatter.ts` 与 `VideoParamPopover.tsx` 临时撤回上述三处修复后运行 `gateway-catalog-param-popover.e2e.test.mjs` 退出码 1（6 项 2 项失败）：`modeText` 退化为空串且 `VideoParamPopover` 暴露冗余控件。
- 恢复后通过：恢复后 `gateway-catalog-param-popover.e2e.test.mjs` 退出码 0（6/6 全过）。

## 旧标准变更

- `plugins/plugins/omnimux-workflow/src/workflow/execution/managedVideoExecution.test.mjs` :: `managed submission rejects an unpinned group or a parameter valid only in a different group`
  - 原断言仅校验 `parameter_required` 错误码。
  - 新期望同时校验缺失必填 `duration` 时输出可读中文提示 `请设置参数「时长」`（与画布/readiness 统一）。
- `plugins/plugins/omnimux/src/catalog/gateway-contract.test.js` :: `Gateway Contract v2 fills text and image buckets without local YAML`
  - 原断言期望 `gpt-image-2.5` 投影选项仅为 `{ value: 'medium' }` / `{ value: '1K' }`（无 `label`）。
  - 新期望校验单点投影边界补齐显式非空 `label`（`{ value: 'medium', label: 'medium' }` / `{ value: '1K', label: '1K' }`）。
- `plugins/plugins/omnimux/src/catalog/gateway-video-group-contract.test.js` :: `the gateway-generated examples retain whole group variants and required parameters without defaults`
  - 原断言匹配原始键名 `/duration/` 且预设了本地回填的 `resolution: '480p'`。
  - 新期望校验中文必填提示 `/请设置参数「时长」/` 且当远端变体未声明 `default` 时不得向请求体伪造 `resolution` 默认值。
- `plugins/plugins/omnimux/src/media/candidate-intent-constraints.test.js` :: `3312: an omitted resolution cannot carry the head default of 720p into a fixed-480p tail`
  - 原用例依赖内置快照在 `seedance-2-5` 未声明远端 `default` 时由本地多选项回填 `'720p'` 作为 head 默认分辨率。
  - 现显式在克隆快照上注入远端 `resolution.default = '720p'`（并在 `finally` 还原快照解析器），继续保留原 `assertVideoCall` 与 tail 拒绝回归语义。
- `plugins/plugins/omnimux/src/media/candidate-intent-constraints.test.js` :: `3312: the default 720p tier keeps a legal submission with the original logical intent and accepted task record`
  - 原断言经 `assertVideoCall` 假定未传 `resolution` 时由本地多选项回填 `'720p'`。
  - 现保留 `assertVideoCall`（并让未显式声明默认值的 tail 用例显式注入 `default: '720p'` 覆盖该分支），本用例直接验证未传且远端无默认时 `calls[0].input.resolution` 保持 `undefined`。
- `plugins/plugins/omnimux/src/media/h3-autodl-submit.test.mjs` :: `H3 can infer lip-sync from the original saved slot IDs`
  - 原 `expectedLipSync` 期望混入本地视频 YAML 残留的 `resolution: '768p'` 与 `aspect_ratio: '16:9'` 默认值。
  - 新期望验证 `digital_human` 严格遵循远端契约不伪造未声明默认值，并新增显式传入 `{ resolution: '768p', aspectRatio: '16:9' }` 时完整透传的第二笔断言。
- `plugins/plugins/omnimux/src/media/muse-video-openai-video.test.mjs` :: `keeps seedance-2-5 frame and text payloads on the existing image_with_roles + size shape`
  - 原期望断言混入本地 `video-models.yaml` 的 `watermark` / `return_last_frame` / `nsfw_check` 与回退 `mp4` / `generate_audio: true`。
  - 新期望对齐网关真实 `effective_video` 契约：仅发送远端声明字段（`generate_audio: false`），并补充显式 `outputFormat: 'mov'` 的透传断言。
- `plugins/plugins/omnimux/src/media/muse-video-openai-video.test.mjs` :: `keeps wan-3.0 text payload on the existing size shape`
  - 原期望断言混入本地 `video-models.yaml` 的 `watermark` / `nsfw_check` 与回退 `audio: true`。
  - 新期望对齐 `wan-3.0` 远端契约：`audio: false` 且无本地 YAML 泄漏字段。
