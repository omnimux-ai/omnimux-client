# 左侧边栏收敛：移除顶部「新对话」并在项目栏右侧插入「新会话」（Issue #772）

## 目标与设计

在不修改上游 `@deepseek-ai/*` 与 `app/deepseek-harness/` 的前提下，将左侧边栏展开态顶部的全宽「新对话」按钮隐藏，并在「项目」标题栏（`[data-sidebar-workspace-header]`）的「添加工作区」按钮右侧新增紧凑的「新对话」图标按钮：

1. **顶部 `.newSessionRow` 保活隐藏（`plugins/plugins/omnimux/src/client/projects-collapse.js`）**：
   - 在宽栏且存在官方「新对话」控件时为 `.newSessionRow` / `.omnimux-sidebar-inline-row` 写入 `data-omnimux-top-new-session-hidden="1"` 并用 CSS（`(0,3,0)`，零 `!important`）隐藏；不从 DOM 销毁该按钮，以保证收起态顶栏「新对话」图标与 React 状态继续复用官方真源。
   - 切换为窄栏（`rail`）或卸载 `dispose()` 时立即恢复属性，避免误伤官方 rail 轨。
2. **项目栏右侧插入「新对话」图标钮（`projects-collapse.js` + 协同模块）**：
   - 作为 `[data-sidebar-workspace-header]` 末尾子节点追加（CSS `order: 1`），排在 `headerActions` 末尾「添加工作区」右侧；匹配官方 `.iconButton` `28x28` 尺寸、圆角、`--dsw-alias-*` 语义色板、悬停与聚焦环，`svg` 采用 `14x14` 官方 `IconNewChatOutline16` 路径，并动态同步官方按钮的 `aria-label`、`title` 与 `aria-keyshortcuts`。
   - 点击项目栏「新对话」钮时委托触发隐藏官方按钮（兼容 `__reactProps$` 与原生 click），不展开已折叠的「项目」列表，并放行冒泡到 `conversation-box.js`（`shellNewSessionControl` 识别 `data-omnimux-projects-new-session`），确保处于 `omnimux-bots:room` 等产品舞台时能退出舞台开启新对话；同时在 `sidebar-toggle-topbar.js` 与 `sidebar-coordinator.js` 显式排除注入按钮以防误匹配。

## 改动范围

- `plugins/plugins/omnimux/src/client/projects-collapse.js`、`projects-collapse.test.js`
- `plugins/plugins/omnimux/src/client/sidebar-toggle-topbar.js`、`sidebar-toggle-topbar.test.js`
- `plugins/plugins/omnimux/src/client/sidebar-coordinator.js`、`conversation-box.js`
- `app/dsh-desktop-next/e2e/support/bots-m3-flow.ts`
- `ui-demo/sidebar-move-new-session-demo.html`、`bundle.lock.json`

## 验证计划

- `omnimux`、`omnimux-bots` 与 `plugins` 全量构建、静态门禁（含 `silent-catch-delta`、`verify-dsw-tokens`、`verify-next-shell-selectors`、`guard-no-transparent-popover`、`auto-qa-gate`、`bundle-lock`、`workspace-check`）；
- 桌面 `app` `typecheck`、`build`、`verify:frontend` 与全量 `test`；
- Desktop Golden E2E `03`、`04`、`06`、`09`（`zh` 与 `en`）及 Clean-HEAD arm64 `dist:mac-smoke` 实包 M1–M6 验收与明暗双主题/窄屏截图核验。

## 假设

1. 保持官方 `<div className={css.newSessionRow}>` 挂载在 React 树中并用 CSS `display: none` 隐藏，可完整保留收起态顶栏 `[data-omnimux-topbar-new-session="1"]` 对官方按钮的点击代理与多语言快捷键值读取，同时不会扰动 `SidebarRoot` 内部节点协调顺序。
2. `[data-omnimux-projects-new-session="1"]` 作为 `[data-sidebar-workspace-header]` 末尾第二个合成子节点（`[..., toggleBtn, newSessionBtn]`）且仅由属性同步，点击委托兼顾 React synthetic `__reactProps$` 与 DOM 冒泡，能够在宽栏全界面稳定开启新对话并在搜索展开与窄轨切换时零闪烁隐藏。

## 证伪方式

1. 若 `sidebar-toggle-topbar.test.js`、`nav-rail` 测试、或 Golden E2E `03`/`04` 出现顶栏或窄轨「新对话」按钮丢失、匹配成项目栏注入钮、或出现空洞间距，则假设 1 证伪。
2. 若 `projects-collapse.test.js` 或 Golden E2E `06`/`09` 中点击 `[data-omnimux-projects-new-session="1"]` 无法从群聊舞台回到对话页、错误展开已折叠「项目」、或在搜索展开/明暗 390px 界面发生溢出或残影，则假设 2 证伪。
