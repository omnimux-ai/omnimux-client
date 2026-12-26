# 兄弟路径快照一致性、BYOK 模态真源与音频/文本分组透传修复

关联 Issue：[#1234](https://github.com/omnimux-ai/omnimux-client/issues/1234)（续 [#1231](https://github.com/omnimux-ai/omnimux-client/issues/1231) / [#1232](https://github.com/omnimux-ai/omnimux-client/pull/1232)）

## 背景与问题

在 #1232 修复文字与媒体执行入口单次调用快照分裂后，对 `omnimux` 与 `omnimux-workflow` 全量调用点做兄弟路径排查，确认仍存在 6 处同源隐患：

1. `submit-guard/guard.js`：`guardSubmit` 在入口处只读一次快照并存入 `suggestionCtx.snapshot`，但 `validateAndMapSubmission` 调用 `gatewayMembershipRejection(modelAdmit.modelId, opts)` 时未传入该快照，导致未显式传入 `opts.snapshot` 的调用触发第二次全局快照读取。
2. `media/generation-mapping.js`：单次映射在 `getModelChannelGroups` 与 `resolveMediaRoute` 间读取两次全局快照。
3. `catalog/generation-products.js`：`createGenerationProducts.snapshot()` 在遍历模型与分组时未共享同一份快照。
4. `catalog/serving/byok-channels.js`、`channel-groups.js` 与 `omnimux-workflow` `channelGroups.ts`：能力/模态判断忽略网关快照契约并缺少近期上线模型族（`seedream-5-5`、`mj-v8-2`、`happywan`、`happywan-task`、`magi-2`、`vidu-q3`、`pixverse-v6`、`seedasr-auc`、`bigasr-auc`）；`tiktok-`/`youtube-`/`instagram-`/`x-` 社交数据前缀与仅含 `output.type: 'data'` 而无 `contract.family` 的模型须识别为 `data`（在工作流无快照路径直接拦截媒体 BYOK），防止返回空值绕过模态过滤导致视频、图片和音频 BYOK 均被误挂载。
5. `media/speech.js` 与 `media/execute.js`：同步 `/v1/audio/speech` 未通过 `withRoutingGroup` 透传 `X-Omnimux-Group` 请求头，且调用 `generateSpeech` 时未统一使用 `guardPlan.modelId`。
6. `omnimux-workflow` `materialGatewayExecutor.ts`、`materialSlotInputs.ts`、`prepareExecutionSlotGraph.ts` 与 `canvasSlotRecompute.ts`：将 `@group` 拆解与 `pinnedGroup` 透传限制在 `image`/`video` 节点，导致 `text`/`audio` 节点的内联 `model@group` 被拒（`model-not-allowed`）或显式单线分组被静默丢弃。

## 回归验证

### SubmitGuard 内部二次读取快照

- 输入范围：未显式传 `opts.snapshot` 的 `assertGuardSubmit` 调用（`seedance-2-0`、`text_to_video`），全局快照解析器在第 1 次返回随包快照、第 2 次翻转为无模型空快照。
- 性质：`guardSubmit` 在准入与成员资格校验之间只读取 1 次全局快照，使用首份快照放行。
- 属性用例：`plugins/plugins/omnimux/src/catalog/contract/submit-guard/submit-guard-execute.test.js`
- 撤回后失败：运行隔离 `DSH_HOME` 的 `node --test plugins/plugins/omnimux/src/catalog/contract/submit-guard/submit-guard-execute.test.js`，抛出 `OmnimuxError: 该模型已下架：模型「seedance-2-0」不在网关当前在售目录中，请重新选择在售模型。`（`code: 'omnimux-invalid-request'`，`guardCode: 'not_listed'`，`reason: 'gateway-delisted'`）。
- 恢复后通过：同一命令与输入通过（`guardSubmit reads the global snapshot once across admission and membership checks`，`resolverCalls === 1`，整组 `110/110` 退出码 0）。

### 生成映射与产品列表单次快照共享

- 输入范围：无显式快照的 `createGenerationMapping(media)(imgCandidate)` 与 `createGenerationProducts({ readMapping: createGenerationMapping(media) }).list()`，全局解析器第 2 次起翻转为无模型空快照。
- 性质：单次映射与单次产品列表查询各自仅读取 1 次全局快照，且所有候选校验复用同一份快照视图。
- 属性用例：`plugins/plugins/omnimux/src/media/generation-mapping.test.js`
- 撤回后失败：运行隔离 `DSH_HOME` 的 `node --test plugins/plugins/omnimux/src/media/generation-mapping.test.js`，`assert.ok(mapped)` 失败（`actual: null`，`expected: true`）。
- 恢复后通过：同一命令与输入通过（`resolverCalls === 1` 覆盖映射与列表两段，整组 `110/110` 退出码 0）。

### 网关快照契约优先于启发式能力判断（BYOK 隔离）

- 输入范围：带 `contract.family` 的网关快照样本（`seedream-5-5` `image`、`happywan` `video`、`gemini-4-hydrogen` `llm`、`tiktok-video` `data`）、无 `contract.family` 但操作输出为 `output.type: 'data'` 的 `custom-scraper`，以及无快照的新模型族与社交数据前缀（`mj-v8-2`、`happywan-task`、`magi-2`、`seedasr-auc`、`tiktok-video`、`youtube-video`、`instagram-reel`、`x-post`），配合仅视频、仅图片或仅音频 BYOK 配置。
- 性质：有快照时优先使用网关 `contract.family`（缺省再读操作 `output.type`，含 `'data'`）；社交数据前缀无快照时返回 `'data'`；仅视频/图片/音频 BYOK 均不得挂载到 `data` 模型（含缺 `contract.family` 与空快照路径），仅图片 BYOK 挂载到 `seedream-5-5` 时保留 `{ inputs: { image: { max: 1 } } }` 默认约束且不得挂载到视频模型。
- 属性用例：`plugins/plugins/omnimux/src/catalog/serving/channel-groups.test.js`
- 撤回后失败：运行隔离 `DSH_HOME` 的 `node --test plugins/plugins/omnimux/src/catalog/serving/channel-groups.test.js`，`inferCapabilityFromModel('seedream-5-5', snapshot)` 断言失败（`actual: ''`，`expected: 'image'`）。
- 恢复后通过：同一命令与输入通过（整组 `110/110` 退出码 0）。

### 同步 TTS 透传 X-Omnimux-Group 请求头

- 输入范围：官方显式分组 TTS（`group: 'tts-fallback'`、`candidates: ['seed-tts-3.0@tts-pro']`）、未指定分组官方 TTS 与 `guardPlan.byok: true` 的 BYOK TTS。
- 性质：官方显式路由通过 `X-Omnimux-Group` 发送选定线路（`tts-pro`）且请求体保持裸模型名，未指定分组与 BYOK 请求不携带该请求头。
- 属性用例：`plugins/plugins/omnimux/src/media/speech.test.js`
- 撤回后失败：运行隔离 `DSH_HOME` 的 `node --test plugins/plugins/omnimux/src/media/speech.test.js`，`assert.deepEqual(seen, ...)` 失败（首条请求 `actual groupHeader: null`，`expected groupHeader: 'tts-pro'`）。
- 恢复后通过：同一命令与输入通过（整组 `110/110` 退出码 0）。

### 画布模态识别对齐近期视频/ASR 模型与社交数据前缀隔离

- 输入范围：`tiktok-video`、`youtube-video`、`instagram-reel`、`x-post` 社交数据模型与 `happywan`、`happywan-task`、`magi-2`、`vidu-q3`、`pixverse-v6`、`seedasr-auc`、`bigasr-auc`、`doubao-asr-bigmodel` 新上线模型族，以及仅视频/图片/音频 BYOK 设置。
- 性质：社交数据前缀的 `detectModelModality` 固定返回 `null` 且 `resolveModelChannelGroups` 排除所有仅覆盖 `image`/`video`/`audio` 的自备媒体渠道；新上线生成式视频与 ASR 音频族分别准确返回 `'video'` 与 `'audio'`，现有负例（`software-wan-demo`、`illumina`、`bespeech-tool`、`unspeechable-model`）保持 `null`。
- 属性用例：`plugins/plugins/omnimux-workflow/src/canvas/editor/components/MaterialNode/ConfigPanel/channelGroups.test.mjs`
- 撤回后失败：运行 `node --import ./plugins/plugins/omnimux-workflow/test-setup.mjs --test plugins/plugins/omnimux-workflow/src/canvas/editor/components/MaterialNode/ConfigPanel/channelGroups.test.mjs`，`tiktok-video` 断言失败（`'video' !== null`），`happywan` 断言失败（`null !== 'video'`）。
- 恢复后通过：同一命令与输入通过（整组 `57/57` 退出码 0）。

### 工作流文本与音频节点保留显式分组与内联 model@group

- 输入范围：`text` 节点传 `routing: { channelGroupId: 'gpt-codex-pro' }` 与内联 `model: 'gpt-6.3-astra@gpt-codex-lite'`，`audio` 节点传 `routing: { group: 'tts-pro' }`。
- 性质：非视觉节点同样剥离 `@group` 供目录校验并将显式单线或内联分组透传为 `allowedGroups`。
- 属性用例：`plugins/plugins/omnimux-workflow/src/workflow/execution/materialSubmission.test.mjs`
- 撤回后失败：运行 `node --import ./plugins/plugins/omnimux-workflow/test-setup.mjs --test plugins/plugins/omnimux-workflow/src/workflow/execution/materialSubmission.test.mjs`，抛出 `SeamGatewayError: [omnimux:model-not-allowed] 请选择当前目录中的可用模型`（`model: 'gpt-6.3-astra'`，`group: 'gpt-codex-lite'`）。
- 恢复后通过：同一命令与输入通过（整组 `57/57` 退出码 0）。

## 兄弟路径排查

- `plugins/plugins/omnimux/src/text/mount.js`：工具枚举在挂载时从 `enabledTextModels(hub.text, gate, getGatewayTextRows())` 读取，属于既有 #3527 / `apply.test.js` 约定契约，本次不改变挂载枚举行为。
- `plugins/plugins/omnimux/src/media/collect.js`：`assertEffectiveVideoRouteCurrent` 在提交受管视频前刻意重读实时快照以拦截账号/规则/价格漂移，保留不变。
- `plugins/plugins/omnimux/src/media/stt.js`：已在入口用单次 `runtimeContractIndex = getRuntimeContractIndex({ snapshot: input.snapshot })` 贯通传给 `resolveMediaRoute` 和 `assertGuardSubmit`，无需改动。
- `plugins/plugins/omnimux/src/media/execute.js`、`plugins/plugins/omnimux/src/media/execution-plan.js`、`plugins/plugins/omnimux/src/text/execute.js`、`plugins/plugins/omnimux/src/text/pinned-lane.js`：已于 #1232 收口单次快照透传，本次仅补 `execute.js` 向 `generateSpeech` 传入 `guardPlan.modelId`。
- `plugins/plugins/omnimux/src/catalog/serving/channel-groups.js`：`isOfficialChannelId(id, undefined)` 维持 fail-closed，不放行无快照未知分组。
- `plugins/plugins/omnimux-workflow/src/shared/validation/channelRouting.ts` 与 `plugins/plugins/omnimux-workflow/src/workflow/seam/omnimuxGateway.ts`：已对全模态透传 `allowedGroups` / `strategy` 并解析 `model@group`。
