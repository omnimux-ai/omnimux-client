# 草稿冲突覆盖或取消确认规格（Issue #1703）

## 背景与目标

在灵感社区通过「整理创作参考」点击「带入新会话」，或通过卡片/列表/菜单触发「立即复刻」「存为配方」以及「账号监控」→「AI 拆解」→「带入新会话」时，若复用的目标空白会话已存在未发送草稿或附件，现行链路直接返回 `draft-protected` 并弹出红色错误提示，用户无法在当前流程选择覆盖或取消。

本需求将冲突处理改为显式二选一确认：**覆盖**或**取消**（默认聚焦「取消」，支持 `Escape` 与遮罩点击取消），并严格区分可编辑空白态（`phase === 'plain'`）与发送锁定态（非 `plain` phase）。

## 用户操作旅程

1. **右侧详情栏 / 全屏预览弹窗「整理创作参考」→「带入新会话」**：
   - 目标新会话已有未发送草稿或附件且处于 `phase === 'plain'` 时，不弹红色错误提示或内联红字，而是在当前抽屉上方弹出确认框（全屏预览弹窗场景下必须挂载到原生 `<dialog>` 内部以确保位于顶层）。
   - 点击「取消」/ 按 `Escape` / 点击遮罩：仅关闭确认框，保持「整理创作参考」抽屉打开，目标会话草稿与附件保持原样，无错误提示。
   - 点击「覆盖」：按钮进入加载态并屏蔽重复点击、关闭、编辑与 `Escape`；清空目标会话原有草稿、行内引用芯片、原生附件与 OmniMux 会话附件后挂载新参考并写入新草稿（不自动发送），读回校验通过后关闭抽屉与详情面板。
2. **卡片/列表/菜单「立即复刻」与「存为配方」**：
   - 目标新会话冲突时在页面层弹出 `ConfirmModal`（默认聚焦「取消」）。
   - 取消保持原会话与原页面状态不变；覆盖完成附件清理、新参考挂载与新草稿写入，不自动发送。
   - 从详情抽屉发起时由 `InspirationPostDetail` 接管确认框，`useReplicateToChat` 不得重复弹窗。
3. **「账号监控」→「AI 拆解」→「带入新会话」**：
   - `RivalAccountsPanel` 的 `handleInspirationReplicate` 透传 `overwrite` 与 `handleDraftProtected`，行为与主灵感库一致。
4. **只读发送锁定态（非 `plain` phase）**：
   - `sending` / `submitting` / `adjudicating` / `claimed` 状态下严禁提示覆盖或改动输入栏；`replace` / `overwrite` 路径统一返回 `composer-busy`，映射为显式重试提示。

## 假设

1. 根因假设：点击「带入新会话」或「立即复刻」复用已有空白会话时，宿主 `SessionPrefillConsumer` 仅检查目标会话非空草稿或原生附件即返回 `draft-protected`，同时遗漏了对 `window.__omnimuxAttachments` 会话附件的保护，且未区分「可编辑态草稿冲突」与「发送锁定态」。
2. 设计假设：在 `session-prefill` 接缝新增显式 `overwrite: true` 与 `phase !== 'plain'` 分流，覆盖前同时清理原生附件与 OmniMux 附件可避免误报 `quota-exceeded` 与旧附件串入；在 `InspirationPostDetail` 使用 `createPortalSafe(..., container)` 复用现有 `.omnimux-post-discard-*` 模态层可在原生 `<dialog>.showModal()` 顶层之上正常显示并隔离键盘焦点。
3. 兼容假设：不传 `handleDraftProtected` 与 `overwrite` 的既有调用方以及 `append` 模式保持原有返回值不变，不破坏存量单测与提示文案契约。

## 证伪方式

以下任一可观测结果均证明上述假设错误：

1. 点击「带入新会话」遇到可编辑态草稿冲突时仍出现红色错误 toast、内联错误文字或双层确认弹窗。
2. 点击「取消」或按 `Escape` 后，目标会话原有草稿、行内引用芯片、原生附件或 OmniMux 附件发生任何增删改，或在全屏弹窗中误关闭了底层详情弹窗。
3. 点击「覆盖」后旧附件仍残留导致新附件报 `quota-exceeded` 或混入新草稿，或者目标会话草稿文本与新草稿相同时在 `requireReadback: true` 下超时 6 秒并回滚附件。
4. 目标会话处于 `sending` / `submitting` / `adjudicating` / `claimed` 时弹出了覆盖确认或改动了草稿/附件。
5. 运行以下命令出现失败或未预期跳过：
   - `corepack pnpm --dir plugins run build:all`
   - `node --test plugins/plugins/omnimux/src/client/session-prefill/session-prefill.test.js plugins/plugins/omnimux/src/client/session-prefill/session-prefill-consumer.test.js plugins/plugins/omnimux/src/client/session-prefill/session-prefill-consumer-overwrite.test.js`
   - `corepack pnpm --filter omnimux test`
   - `corepack pnpm --filter omnimux-inspiration test`
   - `corepack pnpm --dir plugins run verify:stages && corepack pnpm --dir plugins run verify:dsw-tokens && corepack pnpm --dir plugins run guard:popover && corepack pnpm --dir plugins run lint:i18n && node --test plugins/scripts/verify-anti-slop.test.mjs && corepack pnpm --dir plugins run verify:decision-research && corepack pnpm prepush:check`

## 开源对标与方案决策

- 决策级别：L2-Light
- 决策类型：ux-paradigm
- 决策边界：解决灵感社区跨入口「带入新会话」遭遇目标空白会话已有草稿/附件时的冲突确认交互，覆盖 `omnimux` `session-prefill` 与 `omnimux-inspiration`；要求不破坏既有 `draft-protected` 契约、不新增依赖、不自动发送、覆盖双主题与窄屏 `390px`。

### 对标 1：仓内既有 `ConfirmModal` 与 `omnimux-post-discard-dialog` 确认模式

- 来源：plugins/packages/dsh-ui-kit/src/dialog/Dialog.tsx 与 plugins/plugins/omnimux-inspiration/src/client/InspirationPostDetail.jsx
- 固定版本：66dc8ccd5
- 证据引用：plugins/packages/dsh-ui-kit/src/dialog/Dialog.tsx:108-159 与 plugins/plugins/omnimux-inspiration/src/client/InspirationPostDetail.jsx:807-854
- 证据等级：source-read
- 借鉴点：沿用危险操作默认聚焦「取消」（`variant="outline"`）与右侧危险确认按钮（`variant="danger"`）、加载态禁用关闭与重复提交的交互规则；在原生 `<dialog>` 内沿用 `createPortalSafe(..., container)` 与 `.omnimux-post-discard-*` 模态层确保位于顶层。
- 不采用及原因：不在 `InspirationPostDetail` 内直接复用 `dsh-ui-kit` 的 `ConfirmModal`，因为其底层 `Modal` 固定 portal 到 `document.body`，在 `PreviewModalLayer` 的 `<dialog>.showModal()` 顶层下会被遮挡且失去焦点陷阱；而在 `InspirationSection` 页面层没有 `<dialog>` 遮挡，直接复用 `ConfirmModal`。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（基于现状最小改动：仅改文案引导用户手动清空） | 零接口变动，风险最小 | 用户仍需切回新会话手动删草稿和附件再重试，流程中断，未解决核心诉求 | 复用空白会话带附件或长草稿时依然弹出红错死胡同 | 放弃 |
| 方案 B（显式覆盖/取消确认 + 接缝 `overwrite` 与附件全量清理） | 就地完成决策，兼容既有契约，区分可编辑态与发送锁定态，全屏弹窗不遮挡 | 需联动 Hub `session-prefill` 与灵感插件 4 个宿主入口并处理相同文本读回边界 | 发送锁定态不得覆盖；若未清理 OmniMux 附件或未处理相同文本读回会导致旧附件串入或 6s 超时 | 采用 |

### 证伪条件与最小验证

- 推翻条件：若在真机/浏览器运行态下 `__omnimuxComposerFiles[sessionId].removeByNames` + `inputActions.removeAttachment` 无法彻底移除原生附件（残留幽灵卡片），或 `InspirationPreviewModal` 内确认框仍被 `<dialog>` 遮挡，则停下重新评估方案。
- 最小实验：先在独立 HTML 原型与真实打包组件浏览器夹具中实测亮/暗主题、`390px` 窄屏与原生 `<dialog>` 顶层交互，再跑通 `session-prefill` 单测、消费端集成测与端到端测试。
- 原创与许可证声明：完全基于仓内既有组件与约定原创实现，未复制第三方代码或视觉资产。

## 测试覆盖与兄弟入口排查

- 输入范围：目标空白会话包含纯文本草稿、含行内芯片草稿、原生附件（`attachmentIds` / `imageIds`）、OmniMux 会话附件（`window.__omnimuxAttachments`）、草稿文本与新提示词完全相同、以及非 `plain` 发送锁定态（`sending` / `submitting` / `adjudicating` / `claimed`）。
- 关键性质：默认（不传 `overwrite`）严格保护既有草稿/附件并返回 `draft-protected`；传入 `handleDraftProtected` 时不弹红错 toast 且交由 UI 确认；`取消` 零写入且不关闭抽屉；`覆盖` 在写入新附件前清理全部旧附件且支持同文读回；非 `plain` phase 在 `replace`/`overwrite` 下返回 `composer-busy` 且零副作用。
- 兄弟入口排查：覆盖 `InspirationDetailSidebar`、`InspirationPreviewModal`（`InspirationSection` 与 `preview-service`）、`InspirationSection` 卡片「立即复刻」与「存为配方」、以及 `RivalAccountsPanel` 的「AI 拆解」→「带入新会话」。
- 自动化用例落点：`plugins/plugins/omnimux/src/client/session-prefill/session-prefill.test.js`、`plugins/plugins/omnimux/src/client/session-prefill/session-prefill-consumer.test.js`、`plugins/plugins/omnimux/src/client/session-prefill/session-prefill-consumer-overwrite.test.js`、`plugins/plugins/omnimux-inspiration/src/client/replicate-to-chat.test.js`、`plugins/plugins/omnimux-inspiration/src/client/creation-handoff.test.js`、`plugins/plugins/omnimux-inspiration/src/client/draft-overwrite-confirm.e2e.test.js`。

## 旧标准变更

- `plugins/plugins/omnimux-inspiration/src/client/save-recipe.test.js` :: `keeps the in-progress replicate status out of the recipe path but lets failures through`
  - 原断言：`assert.match(source, /saveRecipeToChat\(row, \{ onStatus \}\)/)`，假定 `handleSaveRecipe` 调用 `saveRecipeToChat` 时仅传单一 `onStatus` 字段。
  - 必须改的理由：Issue #1703 为「存为配方」新增草稿冲突覆盖确认，`handleSaveRecipe` 需向 `saveRecipeToChat` 透传 `overwrite` 或 `handleDraftProtected` 选项，同时保持 `onStatus: withoutReplicatingStatus(...)` 过滤契约不变。
  - 新期望证据：断言调整为 `assert.match(source, /saveRecipeToChat\(row,\s*\{\s*onStatus\b/)` 并原样保留 `assert.match(source, /withoutReplicatingStatus\(/)`，`omnimux-inspiration` 全量单测（2093 + 265）与 `draft-overwrite-confirm.e2e.test.js`（3/3）均通过。
