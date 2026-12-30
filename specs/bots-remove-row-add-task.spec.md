# 移除侧栏 Bot 行内「新建任务」按钮

## 目标

移除侧栏 Bot 行悬停操作区（`.omx-bot-row-end-controls`）中的 `+`（「新建任务」）按钮，仅保留展开/折叠箭头；同步收紧 Bot 行悬停渐隐遮罩宽度以贴合单个箭头按钮。Bot 右键菜单与 Bot 详情面板中的「新建任务」入口保持不变。

## 假设

移除 `.omx-bot-add-task-btn` 并将 `.omx-bot-row-body` 悬停/聚焦时的渐隐遮罩从 `transparent 58px, currentColor 78px` 收紧至 `transparent 30px, currentColor 50px` 后，侧栏 Bot 行在悬停与聚焦态仅展示单个展开/折叠箭头、不再提前隐去多余文字，且右键菜单与 Bot 详情面板的新建任务入口继续可用、无运行时报错。

## 证伪方式

将 `.omx-bot-add-task-btn` 恢复到 `tree.jsx` 的 `.omx-bot-row-end-controls` 内，或将 `styles.css` 中 `.omx-bot-row-body` 的悬停渐隐遮罩改回 `transparent 58px, currentColor 78px`，执行 `plugins/plugins/omnimux-bots/src/client/sidebar-1to1-align.e2e.test.js` 中的回归断言必须失败；还原改动后必须重新通过。

## 免调研声明

本改动为 L1 单一按钮移除与配套悬停遮罩宽度收紧，由用户明确指定移除侧栏 Bot 行内「新建任务」入口。不涉及新交互范式、公共契约、工具面、存储 Schema 或依赖变更，继续复用既有 `SidebarContextMenu` 与 `BotInspector` 的任务创建流程。

## 验收标准

1. 侧栏任意 `.omx-bot-line .omx-bot-row-end-controls` 仅包含 1 个按钮，且该按钮为 `.omx-bot-fold-btn`（展开/折叠箭头），不存在 `.omx-bot-add-task-btn` 或 `aria-label="新建任务"` / `aria-label="New task"`。
2. 悬停或聚焦 `.omx-bot-line` 时，`.omx-bot-row-body` 使用 `linear-gradient(to left, transparent 30px, currentColor 50px)`，不再使用 `58px..78px`。
3. `SidebarContextMenu` 右键菜单与 `BotInspector` 面板的「新建任务」入口和只读禁用行为保持完整可用。
4. 交互演示 `ui-demo/bots-sidebar-1to1-align-demo.html` 同步移除行内 `+` 按钮并收紧遮罩，深浅双主题目视核验无多余留白或误裁文字。

## 旧标准变更

- `plugins/plugins/omnimux-bots/src/client/bot-team-ui.e2e.test.js` :: `M5 BotInspector and BotTree keep Overview createTask/editBot and mutating buttons disabled in readOnly window`
  - 原断言：要求 `.omx-bot-line button[aria-label="新建任务"]` 至少存在 1 个且处于 `disabled` 状态。
  - 变更理由：本需求明确要求从侧栏 Bot 行移除「新建任务」按钮，不再保留行内入口。
  - 新期望与证据：断言 `.omx-bot-line button[aria-label="新建任务"]` 数量为 `0`，同时继续保留 BotInspector 概览/任务标签页与顶部「新建」菜单在只读窗口下的禁用断言。
- `plugins/plugins/omnimux-bots/src/client/bot-team-ui.e2e.test.js` :: `Modal UI standard (#728): TeamSettingsDialog omits footer Close and locks teamOnly MemoryPanel, and sibling modals unify widths and button hierarchy`
  - 原断言：通过点击 `.omx-bot-line button[aria-label="新建任务"]` 打开新建任务 `CreateDialog`。
  - 变更理由：侧栏 Bot 行内「新建任务」按钮已移除，原入口不再存在。
  - 新期望与证据：改为在 Bot 行触发右键菜单并点击 `.omx-bot-context-menu` 中的「新建任务」菜单项打开同一 `CreateDialog`，继续校验表单结构、页脚分离与按钮层级标准。

## 回归验证

- **受影响端到端测试（均已通过）**：
  - `plugins/plugins/omnimux-bots/src/client/sidebar-1to1-align.e2e.test.js`：3/3 通过（含真实 Chromium 布局/对比度/浮层校验）。
  - `plugins/plugins/omnimux-bots/src/client/bot-team-ui.e2e.test.js`：`M5 BotInspector and BotTree...` 与 `Modal UI standard (#728)` 2/2 通过。
  - `plugins/plugins/omnimux-bots/src/client/worker-dock-orca.e2e.test.js`：4/4 通过。
- **回退证伪**：临时将 `plugins/plugins/omnimux-bots/src/client/styles.css` 中 `.omx-bot-row-body` 的悬停遮罩改回 `transparent 58px, currentColor 78px`，执行 `sidebar-1to1-align.e2e.test.js` 的 `BotTree 1:1 header...` 用例失败（`exit 1`，正则断言精确拦截旧遮罩）；还原为 `transparent 30px, currentColor 50px` 后重跑通过（`exit 0`）。
- **未改动兄弟路径**：`SidebarContextMenu` 右键「新建任务」菜单项、`BotInspector` 概览/任务页「新建任务」按钮及 `CreateDialog` 弹窗逻辑保持原状并由 `#728` 用例继续覆盖。
