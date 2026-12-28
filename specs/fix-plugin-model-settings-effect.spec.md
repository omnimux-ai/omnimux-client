# 修复插件模型设置不生效与下架型号回落问题

关联 Issue：#1387

## 调研依据与豁免说明

本次属于现有中枢（`omnimux`）、视频（`omnimux-video`）与工作流（`omnimux-workflow`）插件接缝内的确定性缺陷修复，不新增插件子包、不引入第三方依赖、不修改公共协议格式，按项目触发矩阵豁免额外开源选型调研。

## 根因清单

1. `executeOmnimuxText` 校验多模态默认模型时读取了 `compatible.input`，而 `buildModelCatalog()` 产出的目录行将输入模态放在 `compatible.inputCapability.modalities` 上，导致多模态默认分析模型被误判为仅支持 `text`。
2. `resolveTextRoute` 与 `executePinnedTextLane` 未按实时网关快照（`usableSnapshotModels(snapshot)`）过滤本地 `CHAT_MODELS` 回落与白名单命中判定，已从实时网关下架的 `gemini-3.8-flash` 仍可能作为默认项被选中或放行。
3. 优先级冲突：中枢在 `toolModel` 未设置或为 `auto` 时直接跳进会话模型，使设置页显式保存的 `defaultAnalysisModel` 与 `defaultTextModel` 在实际桌面会话中无法生效（且接入本机 CLI 后写入的 `scenarioBindings.text = { channel: 'agent' }` 会拦截显式 `defaultTextModel`）；反向地，`omnimux-workflow` 的 5 个分析服务显式固定了 `catalog.defaults.analysis`，绕过了已配置的 `omnimux.toolModel`。此外，中枢直连 HTTP（带账号密钥解析器或复杂媒体）在探测图片引用时仍误传 `requireAttachments: true`，导致无 `ctx.attachments` 场景无法执行已设置的 `defaultAnalysisModel`。
4. `omnimux-video` 的 `video_analyze` 与 `video_reverse_prompt` 未向 `headlessSkill.run` 透传 `sessionId`，且在 `understand.defaultModel` 为空时参数说明渲染出 `(default )`。
5. `directorAssistant.select()` 按原始目录顺序取首个候选，忽略 `catalog.defaults.analysis` 与 `catalog.defaults.image`。
6. `mountMedia` 的 `resolveRequestedModel()` 与 `evaluateCatalogMediaCost()` 未校验会话固定模型的媒体类型，跨类型固定（例如视频模型固定）会覆盖其他类型的默认模型设置或误算预估积分。
7. `model-sync-coordinator` 在 `settings/document-updated`（`omnimux`）时未广播 `omnimux:model-catalog-updated` 与 `omnimux/model-catalog-updated`，也未对延迟注入的 `settings` 标记事件失效；`registerTextCompleteRoutes` 提前固化了 `settings`/`credentials` 且回落分支硬编码 `'gemini-3.8-flash'`；`omnimux_models_list` 缺少 `defaults.analysis` 与已配置的 `toolModel`。

## 统一解析优先级

当调用方未显式传入 `model`、`group`、`strategy` 或 `allowedGroups` 时，中枢按以下顺序解析：

1. 插件设置 `omnimux.toolModel`（非空且非 `auto`），在 Hub 与 `omnimux-workflow` 的 5 个分析服务中同时生效。
2. 用户显式保存的 `defaultAnalysisModel`（存在媒体引用时）或 `defaultTextModel`（纯文本时），前提是在实时目录中可执行且覆盖全部输入模态；显式官方型号不再被 `scenarioBindings.text = { channel: 'agent' }` 劫持。
3. 当前会话模型（`agents.get(sessionId)` → `agents.currentInitiator()` → `agentDefaultModel.currentSelection()`）；若指向已从实时网关快照下架的本地 `CHAT_MODEL_IDS` 型号，显式抛出 `omnimux-model-unavailable`。
4. 实时网关快照约束内的目录默认型号（不再回落到已下架的本地 `CHAT_MODELS[0]`）。

## 旧标准变更

- `plugins/plugins/omnimux/src/text/tool-model-fallback.test.js` :: `when toolModel is auto or unset, execution follows agentDefaultModel and ignores legacy scenarioBindings`
  - 原断言：在 `toolModel` 为 `''` 或 `'auto'` 且同时显式传入 `defaultTextModel: 'seed-evolving'`、`defaultAnalysisModel: 'gemini-3.8-flash'` 时，断言 `agentDefaultModel` 优先于这两个设置。
  - 变更原因：该旧标准保留自早期“仅跟随会话模型”改动，直接造成设置页中已暴露的「默认模型」与「多模态理解任务」下拉项在真实桌面会话里完全无法生效。
  - 新期望与证据：当 `defaultTextModel` 与 `defaultAnalysisModel` 也未设置或为 `'auto'` 时，`toolModel` 为空/`'auto'` 仍跟随 `agentDefaultModel` 并忽略遗留 `scenarioBindings`；当用户显式设置 `defaultTextModel` 或 `defaultAnalysisModel` 时，按上述统一优先级生效并由同文件新增用例验证。

## 回归验证

### 显式默认分析与文本模型优先于会话模型及下架快照拦截

- 输入范围：纯文本、图片与视频引用；`toolModel` 为空/`auto`/显式指定；`defaultAnalysisModel`/`defaultTextModel` 显式设置或留空；实时快照剔除 `gemini-3.8-flash`。
- 性质：显式 `defaultAnalysisModel`/`defaultTextModel` 在实时目录可执行且覆盖输入模态时优先于会话模型与本机 CLI 文本绑定，显式 `toolModel` 与显式 `@agent` 仍具更高优先级；实时快照已下架 `gemini-3.8-flash` 时，省略模型与固定该旧型号均不再向其派发。
- 属性用例：`plugins/plugins/omnimux/src/text/tool-model-fallback.test.js`
- 撤回后失败：暂存产品改动后执行 `node --test` 返回 `REVERTED_EXIT=1`，新增两项用例失败（显式 `defaultAnalysisModel`/`defaultTextModel` 未覆盖会话模型；实时快照剔除 `gemini-3.8-flash` 后仍落入 `guardCode: 'not_listed', modelId: 'gemini-3.8-flash', reason: 'gateway-delisted'`）。
- 恢复后通过：恢复产品改动后同组 12 个测试文件全部通过（`tests 160 / pass 160 / fail 0`）。

### 目录默认回落不选中已下架本地型号

- 输入范围：实时快照不含 `gemini-3.8-flash` 且额外提供 `gemini-4-argon` 与 `seed-evolving`（仅声明 `inputCapability.modalities`）的视频理解路由请求。
- 性质：`resolveTextRoute` 在未指定 `model` 时仅从实时快照在售集合选取默认项，并正确读取 `inputCapability.modalities`。
- 属性用例：`plugins/plugins/omnimux/src/text/catalog.test.js`
- 撤回后失败：暂存产品改动后 `never defaults to a delisted local CHAT_MODEL_IDS row when the live snapshot sells other text models` 失败。
- 恢复后通过：恢复产品改动后同组 12 个测试文件全部通过（`tests 160 / pass 160 / fail 0`）。

### 文本 HTTP 回退分支动态读取设置默认模型

- 输入范围：`POST /omnimux/text/complete` 未挂载 `textComplete` 接缝且通过 `getSettings` 返回 `defaultTextModel: 'seed-evolving'`。
- 性质：回退分支懒读取设置并从实时目录解析默认文本模型，不再硬编码 `'gemini-3.8-flash'`。
- 属性用例：`plugins/plugins/omnimux/src/text/http.test.js`
- 撤回后失败：暂存产品改动后 `fallback direct branch resolves default model lazily from settings instead of hardcoding gemini-3.8-flash` 失败。
- 恢复后通过：恢复产品改动后同组 12 个测试文件全部通过（`tests 160 / pass 160 / fail 0`）。

### 媒体工具忽略跨类型会话固定

- 输入范围：`image`、`video`、`audio` 三类提交，分别搭配跨类型与同类型会话固定模型（`seedance-2-5`、`gpt-image-2.5`）。
- 性质：跨类型会话固定被忽略以让对应类型默认模型生效，同类型会话固定保持生效。
- 属性用例：`plugins/plugins/omnimux/src/media/mount-session-model.test.js`
- 撤回后失败：暂存产品改动后 `ignores cross-kind session pins so default image, video, and audio models apply` 失败。
- 恢复后通过：恢复产品改动后同组 12 个测试文件全部通过（`tests 160 / pass 160 / fail 0`）。

### 成本守卫忽略跨类型会话固定

- 输入范围：`evaluateCatalogMediaCost` 在 `image` 与 `video` 能力下搭配 `sessionModelId: 'seedance-2-5'`。
- 性质：跨类型会话固定不参与积分估算（返回 `model-unresolved`），同类型会话固定保持参与估算。
- 属性用例：`plugins/plugins/omnimux/src/tools/runtime-guard.test.js`
- 撤回后失败：暂存产品改动后 `evaluateCatalogMediaCost ignores cross-kind session pins while keeping same-kind pins` 失败（`actual: undefined, expected: 'model-unresolved'`）。
- 恢复后通过：恢复产品改动后同组 12 个测试文件全部通过（`tests 160 / pass 160 / fail 0`）。

### 设置更新即时广播与目录导出 `toolModel`

- 输入范围：`settings/document-updated`（`ns === 'omnimux'`）变更 `toolModel` 与 `defaultAnalysisModel`。
- 性质：设置变更即时失效缓存、更新目录投影并广播 `omnimux:model-catalog-updated` 与 `omnimux/model-catalog-updated`。
- 属性用例：`plugins/plugins/omnimux/src/host/apply.test.js`
- 撤回后失败：暂存产品改动后 `emits omnimux:model-catalog-updated and exposes updated toolModel/defaults on settings/document-updated` 失败。
- 恢复后通过：恢复产品改动后同组 12 个测试文件全部通过（`tests 160 / pass 160 / fail 0`）。

### `omnimux_models_list` 暴露分析默认项与当前工具模型

- 输入范围：`omnimux_models_list` 无筛选、`kind: 'text'` 与 `kind: 'video'` 查询。
- 性质：无筛选或 `kind: 'text'` 时返回 `defaults.analysis` 与非空 `toolModel`，`kind: 'video'` 时仅返回 `defaults.video`，无 `undefined` 字段且声明体积 `< 700` 字符。
- 属性用例：`plugins/plugins/omnimux/src/catalog/models-tool.test.js`
- 撤回后失败：暂存产品改动后 `returns live defaults, ready models, operations, and channel groups with zero undefined values` 失败。
- 恢复后通过：恢复产品改动后同组 12 个测试文件全部通过（`tests 160 / pass 160 / fail 0`）。

### 视频插件透传会话标识并修正空默认值说明

- 输入范围：`video_analyze` 与 `video_reverse_prompt` 工具定义及带 `exec.agent.session.id` 的调用。
- 性质：默认模型为空时参数说明不包含 `(default )`，并把 `sessionId` 透传到 `headlessSkill.run`。
- 属性用例：`plugins/plugins/omnimux-video/src/understand/understand.test.js`
- 撤回后失败：暂存产品改动后 `registers process + understand + depth tools and drops retired prompt overrides` 与 `forwards sessionId from tool exec into headlessSkill.run for video_analyze and video_reverse_prompt` 均失败。
- 恢复后通过：恢复产品改动后同组 12 个测试文件全部通过（`tests 160 / pass 160 / fail 0`）。

### 画布分析模型解析尊重 `toolModel`（含畸形值 fail-loud）

- 输入范围：`selectVideoAnalyzeModel` 面对合法 `toolModel`、`auto` 与畸形 `toolModel`（`'missing-colon'`）。
- 性质：合法或畸形非空非 `auto` 的 `toolModel` 均返回 `deferToHub: true` 交由中枢统一执行或显式报错；`auto` 走常规目录选择。
- 属性用例：`plugins/plugins/omnimux-workflow/src/workflow/analyzeModel.test.mjs`
- 撤回后失败：暂存产品改动后 `selectVideoAnalyzeModel defers to Hub when a valid toolModel is configured` 失败。
- 恢复后通过：恢复产品改动后同组 12 个测试文件全部通过（`tests 160 / pass 160 / fail 0`）。

### 视频与图片反推在 `toolModel` 变更时失效指纹并回传实际模型

- 输入范围：`videoReversePrompt` 与 `imageReversePrompt` 收到配置了 `toolModel` 的目录，且运行途中变更 `toolModel`。
- 性质：调用 `headlessSkill.run` 时省略显式 `model`，`verifyFingerprint()` 重读目录并在 `toolModel` 变化后返回 `false`，`imageReversePrompt` 返回实际生效模型 `response.model`。
- 属性用例：`plugins/plugins/omnimux-workflow/src/workflow/videoReversePrompt/videoReversePrompt.test.mjs`
- 撤回后失败：暂存产品改动后 `reverse-prompt-video` 用例失败；同批 `plugins/plugins/omnimux-workflow/src/workflow/imageReversePrompt/service.test.mjs` 用例亦失败。
- 恢复后通过：恢复产品改动后定向测试全过（同文件与 `imageReversePrompt/service.test.mjs` 均绿）。

### 导演助手尊重 `defaults.analysis`、`defaults.image` 与 `toolModel`

- 输入范围：多候选目录搭配 `defaults.analysis`、`defaults.image`、`default: true` 分组与 `toolModel`。
- 性质：未配 `toolModel` 时按默认模型与默认分组选择；配置 `toolModel` 时省略 `headlessSkill.run` 的显式 `model`。
- 属性用例：`plugins/plugins/omnimux-workflow/src/workflow/director/directorAssistant.test.mjs`
- 撤回后失败：暂存产品改动后 `directorAssistant honors catalog.defaults.analysis and catalog.defaults.image over raw candidate order` 失败。
- 恢复后通过：恢复产品改动后同组定向测试全部通过。
