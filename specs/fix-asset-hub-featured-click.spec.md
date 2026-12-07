# 修复素材工作台精选卡片点击选择无响应（Issue #733）

## 1. 背景与现象

在已有对话历史的非空白会话中打开右侧「素材工作台（`AssetHubPanel`）」，点击「精选（`featured`）」页签下的应用卡或模板卡时，界面无任何响应：中间会话输入框既没有填入预置提示词、也没有获得焦点，且卡片本身没有任何选中/勾选视觉反馈。

## 2. 根因分析

1. **主根因：`LIBRARY_STAGE_PROMPT_EVENT` 在非空白会话无人消费**：`adaptCardToAttachmentPayload()` 对 `featured` 与 `skills` 返回 `null`（纯 Prompt 卡片，不产生物理附件），`AssetHubPanel.handleAttach()` 依赖派发 `omnimux:library-stage:prompt`（`LIBRARY_STAGE_PROMPT_EVENT`）写入提示词。此前全仓唯一监听者是 `BlankSessionGuide`（`SessionGuide.jsx`），但 `SessionGuide` 在非空白会话下 `return null` 卸载，事件派发后直接落空。同类兄弟路径：`Skills` 页签卡片同样无任何响应；`assets` / `inspiration` / `products` / `trending` 四路的附带提示词注入以及 `composer-add/install.js` 也存在同样断链。
2. **会话 ID 读取退化（Issue #3806 同类）**：`AssetHubPanel.jsx` 仍通过 `props.sessions?.list?.getSnapshot?.()?.current` 读取会话 ID（在 DSH rc.3+ 恒为 `undefined`），进而回落到 `'default'`，导致即使在空白会话中也因 `detail.sessionId !== sessionId` 被误过滤。
3. **纯 Prompt 卡片缺少选中态同步与反选撤回**：`AssetHubPanel` 仅将 `AttachmentStore` 的 `attachedIds` 传给 `AssetHubGrid`，`featured` / `skills` 卡片不进入 `AttachmentStore`，因此始终显示未选态且无法二次点击撤销。
4. **编辑器聚焦选择器缺口与全屏态未露出对话**：`AssetHubPanel` 聚焦仅查 `[data-composer-input="true"]`（遗漏真实 Lexical/contenteditable 选择器 `[data-composer-card] [contenteditable="true"]`）；且全屏态点击卡片时未调 `workbench.ensureConversationVisible()` 切回分屏露出输入框。

## 3. 设计方案与兄弟路径排查

1. **`plugins/plugins/omnimux/src/client/composer-add/library-prompt.js` + `library-stage-model.js`**：
   - 抽取零依赖提示词拼接/移除/匹配原语（`LIBRARY_STAGE_PROMPT_EVENT`、`COMPOSER_DRAFT_CHANGED_EVENT`、`mergeLibraryPrompt`、`removeLibraryPrompt`、`draftContainsLibraryPrompt`），由 `library-stage-model.js` 原样重导出，避免 `AttachmentSubmitBridge` 引入 `featured-skills.json` 等大型静态数据。
2. **`plugins/plugins/omnimux/src/client/composer-add/AttachmentSubmitBridge.jsx`**：
   - 在已有草稿桥 `useLayoutEffect` 中接管 `LIBRARY_STAGE_PROMPT_EVENT`：支持按 `sessionId` 路由（忽略 `'default'`）、`phase === 'plain'` 守卫、普通草稿 `setDraft` 与原生 `occurrences` 草稿 `insertText`（基于 `detectOffset` 末尾追加，不扁平化引用）、快速连击即时同步 `live.current`、`mode === 'remove'` 精准撤销行（带原生引用时拒绝覆写），消费成功调用 `event.preventDefault()` 并聚焦作用域编辑器。
   - 每次 `input.draft` 变更及写入/撤销成功时广播 `COMPOSER_DRAFT_CHANGED_EVENT`。
3. **`plugins/plugins/omnimux/src/client/composer-add/install.js` 与 `plugins/plugins/omnimux-inspiration/src/explore/SessionGuide.jsx`**：
   - `install.js` 派发 `LIBRARY_STAGE_PROMPT_EVENT` 时统一过滤 `'default'` 并标记 `cancelable: true`。
   - `SessionGuide.jsx` 首行检查 `event.defaultPrevented`，防止空白会话下 `AttachmentSubmitBridge` 与 `BlankSessionGuide` 重复处理；同时支持 `mode === 'remove'` 与 `'default'` 会话规范化，并在成功写入后调用 `event.preventDefault()`。
4. **`plugins/plugins/omnimux-assets/src/asset-hub/AssetHubPanel.jsx`**：
   - 会话解析优先读取 `window.__omnimuxWorkbench?.getCurrentSessionId?.()`（并订阅 `workbench.subscribe`），再回落 `props.sessions?.list` 与 `attachmentStore.getActiveSessionId()`，消除 `'default'` 漂移。
   - 通过 `COMPOSER_DRAFT_CHANGED_EVENT` 与 `__omnimuxComposerActions?.getDraft?.()` 同步当前会话草稿，将匹配到提示词的 `featured` / `skills` 卡片并入 `selectedCardIds` 传给 `AssetHubGrid` 展示勾选态与激活态。
   - 点击已选 `featured` / `skills` 卡片派发 `mode: 'remove'` 反选撤回；若无消费方响应或编辑器不可用则失败显式提示「当前会话输入框未就绪」且不虚标选中；全屏态选卡自动调 `ensureConversationVisible()` 切回分屏；拓展完整编辑器聚焦选择器（覆盖 `[data-composer-card] [contenteditable="true"]` 等）。
5. **兄弟路径排查**：`featured`（7 款内置应用卡 + 创意模板卡）、`skills`、以及 `assets` / `inspiration` / `products` / `trending` 四路附件伴随提示词注入与 `composer-add/install.js`、`SessionGuide.jsx` 全链路核对并同步覆盖。

## 回归验证

### 纯 Prompt 工具原语与提交桥全相位消费

- 输入范围：`fast-check`（seed `733`，50 组随机多行草稿与单行非空提示词）及真实打包 `AttachmentSubmitBridge` 在非空白活跃会话、`occurrences` 原生引用、`busy`/`claimed` 相位、快速连击、`mode: 'remove'` 与跨会话隔离矩阵。
- 性质：`mergeLibraryPrompt` 对任意非空提示词保持包含性与幂等性并保留原有非空行，`removeLibraryPrompt` 精准移除目标行；`AttachmentSubmitBridge` 在活跃会话下将 `LIBRARY_STAGE_PROMPT_EVENT` 写入草稿、触发 `COMPOSER_DRAFT_CHANGED_EVENT`、标记 `defaultPrevented` 并聚焦编辑器，对原生引用仅走 `insertText` 不扁平化，对非 `plain` 相位与异会话事件拒绝污染。
- 属性用例：`plugins/plugins/omnimux/src/client/composer-add/library-prompt.test.js`
- 撤回后失败：撤回 `AttachmentSubmitBridge.jsx`、`install.js`、`SessionGuide.jsx`、`AssetHubPanel.jsx` 核心修复后执行 `node --test plugins/plugins/omnimux/src/client/composer-add/library-prompt.test.js`，`fast-check` 工具原语通过，2 项真实 `AttachmentSubmitBridge` 挂载测试全部失败（pass 1, fail 2, exit 1）：非空白活跃会话与 `occurrences` + `default` 会话测试均在 `ev.defaultPrevented` 断言报错 `false !== true`。
- 恢复后通过：恢复核心修复后同一命令 3 项全部通过（pass 3, fail 0, exit 0）。

### 素材工作台精选、技能与跨库卡片点击选择端到端链路

- 输入范围：真实打包 `AssetHubPanel`、`AttachmentSubmitBridge` 与 `SessionGuide`，覆盖真实 `FEATURED_APPS_LIST` 应用卡、真实 `CREATIVE_TEMPLATES_RAW` 模板卡、真实 `FEATURED_SKILLS_JSON` 技能卡、本地资产卡、`sessions.list.current === undefined`（Issue #3806）、空白会话双挂载防重、右栏全屏态揭示与无可用输入框 fail-loud。
- 性质：非空白活跃会话点击精选/技能卡片必将预置提示词写入并聚焦真实 `[data-composer-card] [contenteditable="true"]`、卡片呈现勾选/激活态并支持再次点击撤回与随草稿清空自动失活；资产卡同步附加与写提示词；空白会话下仅写入一次不重复；全屏态触发 `ensureConversationVisible`；无输入框时不虚标选中并提示错误。
- 属性用例：`plugins/plugins/omnimux-assets/src/asset-hub/featured-card-click.e2e.test.js`
- 撤回后失败：撤回 `AttachmentSubmitBridge.jsx`、`install.js`、`SessionGuide.jsx`、`AssetHubPanel.jsx` 核心修复后执行 `node --test plugins/plugins/omnimux-assets/src/asset-hub/featured-card-click.e2e.test.js`，全部 3 项端到端用例失败（pass 0, fail 3, exit 1）：非空白活跃会话点击「精选」应用卡草稿仍为 `''`（预期 `请基于模板「手机与网页交互实机演示」，结合我的产品卖点生成对应视频脚本。`）；「Skills」卡片点击草稿仍为 `''`（预期 `为我运行技能「复刻爆款视频」，指导下一步创作流程。`）；空白对话因 `'default'` 会话未规范化导致 `setDraftCalls` 计数 `0 !== 1`。
- 恢复后通过：恢复核心修复后同一命令 3 项全部通过（pass 3, fail 0, exit 0）。
