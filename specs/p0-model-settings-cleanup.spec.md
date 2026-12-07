# P0 模型设置页无效与冗余控件收口

## 背景

OmniMux 插件「模型设置」页（`ModelsSettingsCard` 与 `RuntimeModeSection`）经过多轮架构演进，保留了三处已在当前运行态失效或职责错位的控件：

1. **「思考等级」（`defaultTextReasoning`）**：仅存在于配置 schema 与前端卡片中，运行时（聊天、画布文本节点、`textComplete`、`headlessSkill`）没有任何消费点，属于 100% 死控件。
2. **「用途分流」（`ScenarioSelection`）中的「文字工具」（`text`）与「素材理解」（`analysis`）行**：桌面运行态默认挂载 `agentDefaultModel` 与会话模型，`executeOmnimuxText` 在前置阶段即通过 `toolModel` 或当前会话模型短路执行，极少落入 `scenarioBindings.text`；且 `ScenarioSelection` 使用草稿保存（`useStagedConfigScope`），与同页即时保存的本地 CLI / BYOK 面板并排呈现，导致用户修改后既误以为实时生效又实际被会话模型绕过。而 `image` / `video` / `audio` 三项媒体分流由 `media/execution-plan.js` 真实消费，需继续保留。
3. **「媒体生成提供商」（`ProviderConfigPanel`）Tab 内的「文字工具」与「素材理解」输入框**：Tab 定位明确为媒体生成供应商配置，混入文本与理解模型输入不仅与 Tab 语义冲突，也会将无处消费或被会话模型绕过的字段暴露在表单中。

P0 阶段聚焦最小且边界清晰的 UI 收口：清理死控件与非媒体用途分流入口，同时完整保留后端配置 schema、历史路由及跨插件兼容性，确保零破坏现有用户配置。

## 假设

- 移除前端的「思考等级」（`defaultTextReasoning`）下拉框后，不会影响任何聊天、画布生成或无头文本补全行为，因为运行态代码从未读取该配置字段；同时保留 `settings/schema.js` 中的 `defaultTextReasoning` 定义，老配置文件反序列化不会报错。
- 将 `ScenarioSelection` 收敛为仅渲染媒体用途（`MEDIA_SCENARIOS = ['image', 'video', 'audio']`）后，图片/视频/音频的官方与 BYOK 分流继续正常工作；不再渲染 `omnimux-scenario-text` 与 `omnimux-scenario-analysis`，`byokProviders` 仅含 `text`/`analysis` 能力且无媒体能力时，`ScenarioSelection` 不渲染空卡片。
- 将 `ProviderConfigPanel` 的模型输入框收敛为 `MEDIA_SCENARIOS`（图片生成、视频生成、音频生成）后，既可正常保存媒体提供商的图像/视频/音频模型，又会在内存中保留已保存记录里原有的非媒体 `models` 键值（编辑媒体配置时不意外擦除旧数据），而新建或仅配置媒体模型的记录仅提交媒体能力键。
- 更新 `locales.js` 中英文文案（`models.toolAuto`、`runtime.cardDesc`、`runtime.serviceHint`）清晰传达「工具模型默认跟随当前对话」及「仅配置图片/视频/音频服务」，移除不再使用的 `models.rowReasoning` / `models.reasoning.*` 键，保持中英文键严格对称且不使用中点分隔符。

## 范围

- `plugins/plugins/omnimux/src/settings/runtime-mode.js`：新增导出 `MEDIA_SCENARIOS = Object.freeze(['image', 'video', 'audio'])`；保留 `CONSUMPTION_SCENARIOS` 与既有解析函数不变。
- `plugins/plugins/omnimux/src/client/ScenarioSelection.jsx`：改用 `MEDIA_SCENARIOS`，移除 `text`/`analysis` 选项构建与 `scenario === 'text'` 的 `runtime.agent` 分支。
- `plugins/plugins/omnimux/src/client/ProviderConfigPanel.jsx`：模型输入行改用 `MEDIA_SCENARIOS`（仅展示图片/视频/音频三项）。
- `plugins/plugins/omnimux/src/client/ModelsSettingsCard.jsx`：移除 `defaultTextReasoning` 行及相关选项/默认值计算逻辑。
- `plugins/plugins/omnimux/src/settings/schema.js`：保留字段与默认值以兼容老配置，补充 `defaultTextReasoning` 已退场注释。
- `plugins/plugins/omnimux/src/client/locales.js`：更新 `models.toolAuto`、`runtime.cardDesc`、`runtime.serviceHint` 中英文文案，清理未使用的 `models.rowReasoning` 与 `models.reasoning.*`。
- `plugins/docs/contracts/local-agent-connection.md`：同步说明设置页用途选择器仅覆盖媒体生成场景，文字工具不再暴露于用途切换器。
- 重新构建 `plugins/plugins/omnimux/lib/client.js` 与 `bundle.lock.json`。

不做（留待后续阶段）：不迁移 `composerHiddenModels` 位置，不合并 `ScenarioSelection` 与 `ProviderConfigPanel`，不移除后端 `scenarioBindings.text`/`analysis` 字段或 `/omnimux/analysis/service` 路由，不改动 `TextKeyPanel` 及其他业务插件。

## 证伪方式

1. **死控件彻底退场**：挂载 `ModelsSettingsCard`（即使目录模型声明了 `executionProfile.reasoningEfforts`），DOM 中不存在 `#omnimux-defaultTextReasoning` / `[data-testid="omnimux-defaultTextReasoning"]`，文本分组仍正常展示「默认模型」「多模态理解任务」「工具模型（自动（跟随当前对话））」。
2. **用途选择器仅限媒体**：当配置仅含已校验的本地 Agent（`runtimeAgentId` + `runtimeAgentVerified`）和仅声明 `text`/`analysis` 的 BYOK 提供商时，`ScenarioSelection` 渲染为空且不出现 `#omnimux-scenario-text` / `#omnimux-scenario-analysis`；当配置含 `image`/`video`/`audio` 能力的 BYOK 提供商时，正常渲染对应媒体下拉选项并支持 staged save 与 409 冲突重试。
3. **媒体提供商品牌表单收口**：挂载 `ProviderConfigPanel` 时，仅渲染图片生成、视频生成、音频生成三项模型输入框，不出现文字工具或素材理解输入框；当读取的既有配置仍包含 `models.text` 时，修改图片/视频配置并保存不会误丢既有键值。
4. **双主题与窄屏真实浏览器验证**：在真实无头/桌面 Chromium 中渲染真实打包后的 React 组件与 `dsh-ui-kit` 样式，核验亮/暗双主题、下拉菜单打开态不透明背景与窄屏布局无溢出。

## 旧标准变更

- `plugins/plugins/omnimux/src/client/ux-overhaul-hub.test.js` :: `H-11: ScenarioSelection omits single-option scenarios and separates provider/model with slash`
  - 原断言：用 `{ capabilities: ['text'], models: { text: 'gpt-5' } }` 构造多选项断言 `openai / gpt-5`。
  - 变更理由：按本规格，`ScenarioSelection` 不再渲染 `text` 与 `analysis` 用途行，仅负责 `image` / `video` / `audio` 媒体分流。
  - 新期望证据：多选项用例改用 `{ capabilities: ['image'], models: { image: 'gpt-image-1' } }` 验证 `openai / gpt-image-1` 与斜杠分隔，并补充负向断言确认传入 `runtimeAgentId` 与 `text`/`analysis` BYOK 提供商时仍返回空内容。
- `plugins/plugins/omnimux/src/client/provider-config-state.test.js` :: `F4: first custom read renders the saved endpoint and unknown model without revealing a key`
- `plugins/plugins/omnimux/src/client/provider-config-state.test.js` :: `F2: a delayed save response cannot clear the draft or announce success after a newer config`
- `plugins/plugins/omnimux/src/client/provider-config-state.test.js` :: `F2: an older completed refresh cannot decrease the confirmed revision after a newer event`
- `plugins/plugins/omnimux/src/client/provider-config-state.test.js` :: `F3: scenario change and a 409 check refresh the revision and allow an explicit retry without saving`
  - 原断言：通过 `runtime.scenario.text runtime.model` 输入框与 `#omnimux-scenario-text` 选择器验证草稿刷新与 409 冲突重试。
  - 变更理由：按本规格，`ProviderConfigPanel` 与 `ScenarioSelection` 均已收敛为仅管理 `image` / `video` / `audio` 媒体场景，页面不再渲染 `text` 输入框与下拉框。
  - 新期望证据：将上述用例夹具与选择器迁移至 `image` 场景（`runtime.scenario.image runtime.model` 与 `#omnimux-scenario-image`），在 `initial` 断言不渲染 `text`/`analysis` 输入框与选择器，并在 `unknown` 用例中断言不渲染 `#omnimux-defaultTextReasoning`。
- `plugins/plugins/omnimux/tests/e2e/models-settings-default-mode.e2e.test.mjs` :: `renders four grouped cards with concise row labels and no auto prefix in mode select`
- `plugins/plugins/omnimux/tests/e2e/models-settings-default-mode.e2e.test.mjs` :: `uses the gateway default reasoning effort when the model publishes one`
  - 原断言：断言存在 `[data-testid="omnimux-defaultTextReasoning"]` 并展示 `低/中/高/最高` 及网关默认 `reasoningEffort`，且测试夹具的 `dsh-ui-kit` 桩未包含 `ConfirmModal`（导致渲染 `RuntimeModeSection` 报错）。
  - 变更理由：按本规格，`defaultTextReasoning` 属于运行时零消费的死控件，已从 `ModelsSettingsCard` 文本分组移除；补齐 `ConfirmModal` 桩使真实组件正常挂载验收。
  - 新期望证据：断言 `[data-testid="omnimux-defaultTextReasoning"]` 为 `null`（即使目录模型发布 `executionProfile.reasoningEfforts` 也不再渲染），并验证文本分组渲染 `[data-testid="omnimux-toolModel"]` 及其默认项 `自动（跟随当前对话）` 与会话工具列表。
- `plugins/plugins/omnimux/tests/e2e/model-settings-staged-save.journey.mjs` :: `*`
  - 原断言：通过点击 `#omnimux-defaultTextReasoning` 触发草稿修改条并验证顶部「保存」流程。
  - 变更理由：按本规格，`#omnimux-defaultTextReasoning` 已从设置卡片移除。
  - 新期望证据：改为操作真实存在且走同一套草稿保存链路的 `#omnimux-defaultTextModel` 下拉框完成脏状态触发、保存与保存条消失验证。

## 验收

- `corepack pnpm --dir plugins run build:all`
- `node scripts/bundle-lock.mjs`
- `node scripts/workspace-check.mjs --check`
- `corepack pnpm --filter omnimux test`
- `node --test plugins/plugins/omnimux/tests/e2e/models-settings-default-mode.e2e.test.mjs`
- `corepack pnpm --dir plugins verify:product-baseline`
- `corepack pnpm --dir plugins verify:stages`
- `node --test plugins/scripts/verify-anti-slop.test.mjs`
- `node plugins/scripts/i18n-lint.mjs`
- `node plugins/scripts/doc-lint.mjs`
- `git diff --check`
- 真实浏览器（亮/暗双主题、下拉打开态、窄屏视口）对照验证
