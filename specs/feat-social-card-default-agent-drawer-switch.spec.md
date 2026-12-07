# feat(omnimux-social): 账号默认支持 Agent 控制、移除卡片开关并改为侧边栏胶囊开关

## 目标

1. 将 UI 新建或登录导入的社媒账号默认 `agent_usable` 改为 `true`（默认允许 Agent 控制），同时严格保留 `caller === 'agent'` 创建默认 `false` 与拒绝篡改 `agent_usable` 的 UI-Only 安全边界。
2. 从 `AccountCard` 底栏移除「仅手动操作 / 允许 AI 调用」开关，使卡片仅在右下方保留悬停显示的「启动」与 `⋮` 溢出菜单，底栏右对齐。
3. 在右侧 `AccountInspectorDrawer` 详情抽屉的「AI 操作权限」区块中，将原先的文字说明与矩形按钮精简为标签「允许 AI 调用」+ 胶囊开关（`.omnimux-social-switch`、`role="switch"`）。

## 改动范围

1. [`store.js`](../plugins/plugins/omnimux-social/src/accounts/store.js)：`create` 在 `caller === 'ui'` 且未显式传入布尔 `agent_usable` / `agentUsable` 时默认 `true`；`caller === 'agent'` 仍固定 `false` 且禁止设置/修改。
2. [`AccountCard.jsx`](../plugins/plugins/omnimux-social/src/client/AccountCard.jsx)、[`AccountsMatrixTab.jsx`](../plugins/plugins/omnimux-social/src/client/AccountsMatrixTab.jsx)、[`styles.js`](../plugins/plugins/omnimux-social/src/client/styles.js)：移除卡片底栏开关块与无用 `onToggleAgent` 传参，`.omnimux-social-acc-foot` 设置 `justify-content: flex-end`。
3. [`AccountInspectorDrawer.jsx`](../plugins/plugins/omnimux-social/src/client/AccountInspectorDrawer.jsx)：将 `inspectorSectionSecurity` 替换为与卡片原样式一致的 `.omnimux-social-switch` 胶囊开关（保留 `aria-label={t('agentUsableOn')}` 与 `data-drawer-agent-toggle`）。
4. [`store.test.js`](../plugins/plugins/omnimux-social/src/accounts/store.test.js)、[`orchestrator.test.js`](../plugins/plugins/omnimux-social/src/publish/orchestrator.test.js)、[`ui-simplify.test.js`](../plugins/plugins/omnimux-social/src/client/ui-simplify.test.js)、[`account-card-menu.test.js`](../plugins/plugins/omnimux-social/src/client/account-card-menu.test.js)：对齐新默认值与抽屉开关测试。

## 验收标准

- UI 侧 `store.create` 未显式传参时默认 `agent_usable === true`，显式传 `false` 可保留 `false`；`caller: 'agent'` 默认 `false` 且任何传入/更新 `agent_usable` 仍抛出 `account-permission-owner-only`。
- 真实构建产物 Chromium 检查通过：卡片中无 `[role="switch"]` 与「仅手动操作」文字、底栏右对齐；打开详情抽屉见「允许 AI 调用」胶囊开关并可正常切换 `aria-checked`。
- `omnimux-social` 全套单测及全仓静态门禁通过。

## 假设

1. 表格视图仍保留行内切换列供批量只读核查，而高频卡片视图去冗余开关后仅由详情抽屉与表格承担开关配置，避免卡片视觉拥挤。
2. 将抽屉按钮的冗余描述句去掉、仅保留开关开启态语义词条「允许 AI 调用」+ 控件 `role="switch"`，可满足交互可识别性与全局 UI 命名底线。

## 证伪方式

- 在工作树单测中分别用 `{ caller: 'ui' }` 与 `{ caller: 'agent' }` 创建账号，并执行 `orchestrator` / `ui-simplify` / `account-card-menu` 完整测试；在真实 Chromium 中打开卡片抽屉并点击胶囊开关，若仍残留卡片开关、默认仍为 `false` 或开关点击无响应即证伪并修复。

## 旧标准变更

以下既有受保护测试用例因用户明确要求「卡片默认支持 Agent 控制、移除卡片开关、改为侧边栏抽屉开关」而需同步调整断言前提（仅改变开关承载容器与 UI 默认值设定，不放宽任何安全/拦截验证）：

- `plugins/plugins/omnimux-social/src/client/ui-simplify.test.js` :: `converges header chrome, StatBar strips, card pills, disclosures, and modals across all 5 workspaces`
  - 原断言：`okCard.querySelector('[role="switch"]')?.getAttribute('aria-checked') === 'true'`（假设卡片底栏渲染开关）。
  - 变更理由：本次需求将开关从卡片移除至右侧详情抽屉；保留同等能力核查，改为断言卡片无开关且打开 `okCard` 抽屉后 `[data-drawer-agent-toggle="acc_ok"]` 具备 `role="switch"` 与 `aria-checked="true"`。
- `plugins/plugins/omnimux-social/src/publish/orchestrator.test.js` :: `completes 4-stage TikTok publish lifecycle while blocking AI when agent_usable=false`
  - 原前提：调用 `accountsStore.create(...)` 省略 `caller`（默认 `'ui'`）且不传 `agent_usable`，依赖旧默认值 `false`。
  - 变更理由：UI 创建现默认开启 `agent_usable: true`，为继续实测并验证「当 `agent_usable=false` 时拦截 Agent 发草稿 (`account-not-usable`)，经 UI 授权后放行」完整流程，创建处显式传入 `agent_usable: false`。
