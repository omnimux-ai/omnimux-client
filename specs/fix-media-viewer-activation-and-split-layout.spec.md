# 媒体预览激活策略收敛与分栏布局修复

## 问题背景

会话消息中出现图片或视频结果时，原实现存在两类交互与布局缺陷：

1. **DOM 扫描越权自动弹窗**：`assistantMessageMediaEnhancer.ts` 在消息节点挂载 `.omx-chat-media-tail` 预览卡片后，无条件执行 `triggerOpenWorkbench(MEDIA_VIEWER_TAB_ID)` 并调用 `store.setActiveId(firstAddedId)`，导致普通文件展示（`display_file` / `read_image`）、历史消息渲染或 DOM 重扫时右侧 `图像生成` 页面自动弹出并抢占焦点。
2. **预览卡片点击强制伪全屏引发错位**：用户手动点击聊天记录里的媒体预览卡片时，`openInSidebar` 原调用 `store.setLayoutMode('2col')`（已无对应 CSS 消费分支），并将 `shouldCollapseConversation = true` 传入 `triggerOpenWorkbench`，执行 `setConversationCollapsed(true)` + `setFocus('gui')`。该伪全屏链路同时触发三处底层样式冲突，在分栏 / 导航视图切换下造成左侧/中间约 380px 黑空洞与右侧约 380px 溢出裁切：
   - **K-1 选择器泄漏**：`conversation-box.js` 的左栏收起保宽规则未排除 `:not([data-omnimux-conversation-collapsed]):not([data-omnimux-nav-view="business"])`，在仅中间栏收起或 `business` 视图下覆盖并锁死第二轨宽度 `380px`。
   - **nav-rail 业务视图覆盖**：`nav-rail.js` 中 `business` 视图网格规则未排除 `:not([data-omnimux-conversation-collapsed])`，会话折叠态与业务视图网格期望发生优先级耦合。
   - **push 面板内联宽度越界**：`rightbar-collapsed-fill.js` 的 `syncCollapsedPanelFill` 未识别 `data-sidebar-right-panel="push"`，把按视口宽计算的 `width: ... !important` 内联写到仍处于第三轨内的 `push` 面板上，导致内容向右溢出约 380px。

## 已确认设计决策

1. **预览卡片点击改为原生分栏（`focus: 'split'`）**：保留对话栏可见并打开/聚焦右侧 `omnimux:media-viewer` 分栏；不触发 `setConversationCollapsed(true)`、`setFocus('gui')` 及遗留的 `setLayoutMode('2col')`。
2. **仅关闭 DOM 自动弹出，保留右栏已展开时的生图工具跟随**：
   - `assistantMessageMediaEnhancer.ts` 仅负责提取、去重、入库（不抢占已选 `activeId`）并挂载/绑定交互预览卡片，彻底移除自动打开右栏逻辑；同时为卡片与主预览区补充键盘 `Enter` / `Space`（仅在 `e.target === element` 时触发）无障碍响应。
   - 宿主侧 `plugins/plugins/omnimux/src/workbench/surface-follow.js` 保持不变：`omnimux_image_*`、`image_generate`、`image_edit` 在 `panelOpen === true`（右栏已展开且未被用户接管静音）时仍自动跟随至 `omnimux:media-viewer`；`panelOpen === false` 时保持关闭。

## 兄弟路径审计

| 文件路径 | 调用/行为特征 | 结论与处理 |
| --- | --- | --- |
| `plugins/plugins/omnimux/src/workbench/surface-follow.js` | 仅对 `omnimux_image_*` / `image_generate` / `image_edit` 在 `panelOpen !== false` 时发 `auto-surface-follow` RPC；`display_file` / `read_image` 不在映射内（`not-a-surface-tool`） | 按确认决策保留原样；新增对应单测覆盖 |
| `plugins/plugins/omnimux/src/client/attachments/promptFenceGenerate.ts` | 用户显式点击提示词围栏生成按钮时调用 `openFn.call(wb, { tabId: MEDIA_VIEWER_TAB_ID })` | 显式交互且未强制折叠对话栏，保持不变 |
| `plugins/plugins/omnimux-assets/src/client/AssetsStage.jsx` | 用户显式点击创作入口时调用 `api.open({ tabId: 'omnimux:media-viewer' })` | 显式交互且未强制折叠对话栏，保持不变 |
| `plugins/plugins/omnimux/src/client/chat-toggle.js` | 用户显式点击顶部栏/全屏切换按钮时成对切换 `setConversationCollapsed(nextCollapsed)` 与 `setFocus('gui' / 'split')` | 已由 K-1、`nav-rail` 与 `push` 守卫同步修复折叠异常，无需改动触发逻辑 |

## 回归验证

### 缺陷 1：assistantMessageMediaEnhancer.ts 禁止在 DOM 扫描挂载阶段自动打开右栏或劫持 activeId

- 输入范围：媒体数量 `1..3`、媒体类型（`image` / `video`）、工具来源（`display_file` / `read_image` / `image_generate` / `markdown` / 历史回合）、预置已选中媒体保留（`preserveExisting = false | true`）共 24 组以上状态组合。
- 性质：对任意合法 AI 消息回合执行 `enhanceTurnMedia` 或 `scanAndEnhanceTurns` 后，`__omnimuxWorkbench.openWorkbench` 调用次数恒为 `0`，既有非空 `activeId` 不被覆盖，且仍保留精确去重与 `.omx-chat-media-tail` 卡片挂载。
- 属性用例：`plugins/plugins/omnimux/src/client/attachments/assistantMessageMediaEnhancer.test.ts`
- 撤回后失败：撤回 `assistantMessageMediaEnhancer.ts` 中自动打开移除改动并执行 `node --test plugins/plugins/omnimux/src/client/attachments/assistantMessageMediaEnhancer.test.ts plugins/plugins/omnimux/src/client/attachments/breakdown-priority.e2e.test.js`，退出码 1（`15 pass, 4 fail`），失败业务断言为 `enhanceTurnMedia must NOT auto-open media viewer: 1 !== 0`、`Turn 1 (display_file/image) must never auto-open workbench: 1 !== 0` 与 `Normal DOM media detection must NOT auto-open right sidebar: 1 !== 0`。
- 恢复后通过：恢复改动并重跑上述同一命令，退出码 0（`19 pass, 0 fail, 0 skipped`）。

### 缺陷 2：预览卡片点击改用原生分栏（focus: 'split'）并移除伪全屏折叠与死代码 setLayoutMode('2col')

- 输入范围：单图/多图画廊主图点击、缩略图卡片点击、悬停/按钮入口点击、`Enter`/`Space` 键盘激活及多轮触发组合（覆盖单条、多条图集与视频项）。
- 性质：任意预览入口被点击或键入 `Enter`/`Space` 时，始终仅以 `{ tabId: 'omnimux:media-viewer', focus: 'split' }` 调用 `openWorkbench`，绝不调用 `setConversationCollapsed(true)`、`setFocus('gui')` 或把 `store.layoutMode` 改为 `'2col'`。
- 属性用例：`plugins/plugins/omnimux/src/client/attachments/assistantMessageMediaEnhancer.test.ts`
- 撤回后失败：撤回 `assistantMessageMediaEnhancer.ts` 中 `triggerOpenWorkbench` / `openInSidebar` 分栏改动并执行 `node --test plugins/plugins/omnimux/src/client/attachments/assistantMessageMediaEnhancer.test.ts`，退出码 1（`13 pass, 2 fail`），L258 与 L669 分别报错 `AssertionError [ERR_ASSERTION]`（`actual: [ { tabId: 'omnimux:media-viewer' } ]` 与 `expected: [ { tabId: 'omnimux:media-viewer', focus: 'split' } ]` 不匹配）。
- 恢复后通过：恢复改动并执行 `node --test plugins/plugins/omnimux/src/client/attachments/assistantMessageMediaEnhancer.test.ts plugins/plugins/omnimux/src/client/attachments/breakdown-priority.e2e.test.js`，退出码 0（`19 pass, 0 fail, 0 skipped`）。

### 缺陷 3：修复 conversation-box.js K-1 选择器泄漏与 nav-rail.js 业务视图折叠优先级冲突

- 输入范围：`(leftCollapsed, frameSidebarCollapsed, conversationCollapsed, navView)` 全 16 组状态笛卡尔积，分别在 Legacy 壳与 Next 壳（AppFrame CSS 模块）上求值真实样式表层叠结果。
- 性质：`conversationCollapsed === true` 且右栏开启时，第二轨（会话栏）胜出列宽恒为 `0px`（不返回 `var(--omnimux-conversation-width, 380px)`）；`navView === 'business'` 且未折叠会话时，胜出列宽恒为 `0px minmax(0px, 1fr) 0px`。
- 属性用例：`plugins/plugins/omnimux/src/client/three-column-layout-contract.test.js`
- 撤回后失败：撤回 `conversation-box.js` 与 `nav-rail.js` 的 `:not([data-omnimux-conversation-collapsed])` / `:not([data-omnimux-nav-view="business"])` 排除条件并执行 `node --test plugins/plugins/omnimux/src/client/three-column-layout-contract.test.js`，退出码 1（`22 pass, 3 fail`），`INV-9×INV-1 ⑥`、`跨样式表属性测试`（`legacy shell ... business view without conversationCollapsed`）与 `Next 壳全部状态组合矩阵` 均抛出 `AssertionError [ERR_ASSERTION]`（实测 `'0px var(--omnimux-conversation-width, 380px) minmax(0px, 1fr)'`）。
- 恢复后通过：恢复两文件改动并重跑同一命令，退出码 0（`25 pass, 0 fail, 0 skipped`）。

### 缺陷 4：rightbar-collapsed-fill.js 禁止向 data-sidebar-right-panel="push" 面板写视口级内联宽度

- 输入范围：多组视口宽度、`leftCollapsed`、`navRailWidth` 及 `data-sidebar-right-panel` 面板模式（`push` / `fullscreen`）切换组合。
- 性质：当面板处于 `push` 模式时，`syncCollapsedPanelFill` 绝不写入视口级内联 `width` 且返回 `false`；从 `fullscreen` 切回 `push` 时立即调用 `releaseCollapsedPanelFill` 清除已持有的内联几何。
- 属性用例：`plugins/plugins/omnimux/src/client/rightbar-collapsed-fill.test.js`
- 撤回后失败：撤回 `rightbar-collapsed-fill.js` 中 `panelMode === 'push'` 守卫并执行 `node --test plugins/plugins/omnimux/src/client/rightbar-collapsed-fill.test.js`，退出码 1（`21 pass, 1 fail`），属性测试报错 `AssertionError [ERR_ASSERTION]: push 面板不得触发视口级内联铺满`（`true !== false`）。
- 恢复后通过：恢复改动并重跑同一命令，退出码 0（`22 pass, 0 fail, 0 skipped`）。

### 保活范围：surface-follow.js 在右栏已展开时仍允许显式生图工具自动跟随

- 输入范围：工具名集合（`omnimux_image_submit` / `image_generate` / `image_edit` / `display_file` / `read_image`）与右栏开闭状态（`panelOpen = true | false`）组合。
- 原回归：`plugins/plugins/omnimux/src/workbench/surface-follow.test.js`
- 性质：`omnimux_image_submit`、`image_generate`、`image_edit` 在 `panelOpen: true` 时仍返回 `{ action: 'switch', tabId: 'omnimux:media-viewer' }`，在 `panelOpen: false` 时跳过；`display_file` 与 `read_image` 不触发跟随（`not-a-surface-tool`）。
- 覆盖边界：宿主 runtime/RPC 下发行为已在 `surface-follow.js` 与 `decideSurfaceFollow` 纯逻辑层验证；Electron 完整打包集成态由合并后桌面 Dev 验收补充。

## 旧标准变更

- `plugins/plugins/omnimux/src/client/attachments/assistantMessageMediaEnhancer.test.ts` :: `*`
  - 原断言：断言 `enhanceTurnMedia` 自动调用 `openWorkbench`，点击卡片时调用 `setConversationCollapsed(true)`、`setFocus('gui')` 与 `setLayoutMode('2col')`。
  - 变更理由：已确认关闭 DOM 自动弹出并将预览卡片点击收敛为原生分栏 `focus: 'split'`。
  - 新期望证据：断言增强阶段 `openCalls` 恒为空、既有 `activeId` 不被覆盖，点击与键盘激活仅传入 `{ tabId: 'omnimux:media-viewer', focus: 'split' }`。
- `plugins/plugins/omnimux/src/client/attachments/breakdown-priority.e2e.test.js` :: `E2E: Video breakdown priority and exclusivity gate`
  - 原断言：`AC-2` 断言常规 DOM 媒体检测后自动打开右栏。
  - 变更理由：与已确认的禁止 DOM 自动打开策略冲突。
  - 新期望证据：`AC-2` 断言增强后右栏保持静默，用户点击卡片后再以 `{ tabId: 'omnimux:media-viewer', focus: 'split' }` 打开。
- `plugins/plugins/omnimux/src/client/three-column-layout-contract.test.js` :: `已登记偏差 K-1 仍然存在（行为一旦变化必须重新确认契约，而不是悄悄漂移）`
  - 原断言：断言 K-1 选择器泄漏偏差仍存在并把 `conversation+left-collapsed` 标记为 `knownDeviation`。
  - 变更理由：K-1 选择器泄漏已在 `conversation-box.js` 与 `nav-rail.js` 中修复。
  - 新期望证据：移除偏差存在性用例与 `knownDeviation`，改为断言第二轨归零及跨样式表 16 态属性不变式。

| 旧测试文件 / 脚本 | 原断言 | 变更理由 | 新期望证据 |
| --- | --- | --- | --- |
| `plugins/plugins/omnimux/src/client/attachments/assistantMessageMediaEnhancer.test.ts` | 断言 `enhanceTurnMedia` 自动调用 `openWorkbench` 且点击卡片调用 `setConversationCollapsed(true)`、`setFocus('gui')`、`setLayoutMode('2col')` | 已确认关闭 DOM 自动弹出并将点击行为收敛为原生分栏 `focus: 'split'` | 断言增强阶段 `openCalls` 恒为空、既有 `activeId` 保留，点击与键盘激活仅传入 `{ tabId: 'omnimux:media-viewer', focus: 'split' }` |
| `plugins/plugins/omnimux/src/client/attachments/breakdown-priority.e2e.test.js` | `AC-2` 断言常规 DOM 媒体检测后自动打开右栏 | 与已确认的禁止 DOM 自动打开策略冲突 | `AC-2` 断言增强后右栏保持静默，用户点击卡片后再以 `{ tabId: 'omnimux:media-viewer', focus: 'split' }` 打开 |
| `plugins/plugins/omnimux/src/client/three-column-layout-contract.test.js` | 将 `conversation+left-collapsed` 标记为 `knownDeviation` 并断言 `K-1` 漏洞存在 | K-1 选择器泄漏已在源代码中修复 | 移除 `knownDeviation` 与 `K-1` 存在性断言，改为断言 `0px` 第二轨胜出及跨样式表 16 态属性不变式 |
| `plugins/scripts/three-column-collapse-qa.mjs` | 将 `conversation+left-collapsed` 标记 `knownDeviation: true` 并期望 `conversationTrack: 380` | 真实浏览器 QA 契约随 K-1 修复恢复为第二轨归零 | 期望 `{ firstTrack: 0, conversationTrack: 0, rightbarTrack: 1920 }` 且移除 `knownDeviation`（Chromium 实测通过） |
| `plugins/plugins/omnimux/src/client/rightbar-collapsed-fill.test.js` | 默认 mock 面板 `getAttribute` 仅返回开闭属性（未区分 `push` / `fullscreen`） | 原 mock 仅对应旧 `fullscreen` 内联铺满路径，无法区分 `push` 守卫 | 默认 mock 显式声明 `data-sidebar-right-panel="fullscreen"`，并新增 `push` 面板不写内联宽度及切换释放属性测试 |
