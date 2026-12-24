# 限制右侧侧边栏标签页最大宽度并启用原生省略截断（Issue #1183）

- **关联 Issue**：`omnimux-ai/omnimux-client#1183`
- **影响范围**：`plugins/plugins/omnimux`

## 背景与根因

`plugins/plugins/omnimux/src/client/sidebar-toggle-topbar.js` 的 `RIGHTBAR_CHROME_STYLES` 同时给 `[data-dockkit-tab]` / `[data-dockkit-tab-title]` 声明了 `min-width: max-content !important` 与 `overflow: visible !important`。按 CSS Sizing 规则，`min-width` 优先级高于 `max-width`，导致上游 `ui-dockkit`（`170px`）与本地（`200px`）的 `max-width` 全部失效，长网页标题或长文件名会无限撑宽标签页并挤出 `+` 和同排标签。

同时存在两处选择器与渲染问题：

1. 裸 `[class*="_tabTitle"]` 会命中 `ui-sidebar-right` 内层 `display: contents` 的 occurrence 包装节点 `[data-sidebar-right-tab]`。
2. 裸 `[class*="_tab_"]` 会外溢到 `dockkit` 之外的 `SegmentedTabs` / `SegmentedControl` / `ConversationRoot` `.tab` 元素，并给无关闭按钮的静默单标签（`[data-dockkit-tab-quiet]`）和浮窗标题（`[data-dockkit-float-title]`）误加 `padding-right: 28px`。

## 真实运行时 DOM 与方案

实际右侧栏标签 DOM 为四层结构：

`[data-dockkit-tab]` → `<span data-dockkit-tab-title>` → `<span class="_tabTitle_..." data-sidebar-right-tab>`（`display: contents`）→ `<div data-slot="sidebar.right.pane.tab.title">`（`display: contents`）→ `<svg>` + 纯文本节点（`BrowserTitle` / `GuideTitle` / `FilesTitle` / `TextTitle` / `SummaryTitle` / `PlanTitle` / `ScheduleTaskTabTitle`），或 `<svg>` + 可选 `<span class="_badge_">` + `<span class="_title_">` / `<input class="_name_">`（`TerminalTitle`）。

方案如下：

- 仅作用于 `[data-dockkit-strip]` 与 `[data-dockkit-float-title]` 作用域内，移除裸 `[class*="_tabTitle"]` 与裸 `[class*="_tab_"]`；`[data-dockkit-strip] [class*="_tab_"]` 保留兼容。
- `[data-dockkit-tab]` 设为 `box-sizing: border-box !important`、`min-width: 80px !important`、`max-width: 200px !important`、`padding-right: 28px !important`。
- `[data-dockkit-tab][data-dockkit-tab-quiet]` 与 `[data-dockkit-float-title]` 设为 `min-width: 0 !important`、`max-width: 200px !important`、`padding-right: 10px !important`，保持无关闭按钮时的对称留白与最大宽度。
- `[data-dockkit-tab-title]` 改为 `display: block !important`、`min-width: 0 !important`、`max-width: 100% !important`、`overflow: hidden !important`、`text-overflow: ellipsis !important`、`white-space: nowrap !important`，继续保留 `mask-image: none !important` 以防短标题被渐变遮罩虚化。
- 由于宿主 Tailwind preflight 含 `svg { display: block }`，使用后代选择器 `[data-dockkit-tab-title] svg` 显式设为 `display: inline-block !important` 并居中对齐，补齐原 flex `gap: 5px`；终端重命名态 `[data-dockkit-tab-title]:has(input)` 恢复 `display: flex !important; align-items: center !important; gap: 5px !important`，前置图标与徽章设为 `flex: none`，`<input>` 设为 `flex: 1 1 0; min-width: 48px; max-width: 100%`，避免徽章与输入框叠加时右侧被裁切。
- 新增导出辅助函数 `syncTabTitleTooltip(titleEl)` 并在 `installSidebarToggleTopbar` 中注册 `mouseover` 事件委托：仅当 `scrollWidth > clientWidth + 1` 且内部不含重命名 `<input>` 时写入完整文本到 `title` 属性（优先取 `[class*="_title_"]` 避免拼接终端前置徽章文本），文本为空或未截断时移除 `title` 属性，并在卸载时注销监听。

## 假设

1. 移除 `min-width: max-content !important` 与 `overflow: visible !important`、将 `[data-dockkit-tab-title]` 设为 `display: block` 并将后代 `svg` 设回 `inline-block` 后，四层 DOM 内的各类标签标题都能在不触发断行的前提下按 `200px` 上限原生省略号截断，且短标题（如 `资产库`、`创作画布`、`文件`）不截断也不虚化。
2. 将选择器收窄到 `[data-dockkit-strip]` 与 `[data-dockkit-float-title]` 后，`ui-sidebar-right` 内层 `data-sidebar-right-tab` 维持 `display: contents`，且 `dockkit` 之外的 `.SegmentedTabs_tab_*` 不再被误加 `padding-right: 28px` 或 `max-width: 200px`。
3. 基于 `scrollWidth > clientWidth + 1` 的委托 `mouseover` 提示能在长标题被截断时按需补齐完整 `title`，在短标题或终端重命名态移除 `title`，且卸载清理后不再响应。

## 证伪方式

1. 在无头 Chromium 端到端测试 `plugins/plugins/omnimux/src/client/sidebar-tab-max-width.e2e.test.js` 中，还原四层 DOM、宿主 `svg { display: block }` 与 `border-box` / `content-box` 盒模型，若长浏览器标题宽度超过 `200px`、前置图标被强制断行、标题压住关闭按钮、短标题被截断、窄栏 `390px` 无法收缩或 `+` 溢出顶栏、静默单标签/浮窗标题超过 `200px` 或右边距不为 `10px`、或者 `dockkit` 之外 `.SegmentedTabs_tab_xyz` 被命中覆盖，即证伪当前方案。
2. 在同一测试文件下执行双向证伪：临时将 `sidebar-toggle-topbar.js` 撤回至 `origin/main` 后运行测试必须出现业务断言失败（证明用例真实捕获原缺陷），恢复修复后重跑全部通过。

## 回归验证

### 右侧栏标签页最大宽度限制与选择器隔离

- 输入范围：四层 DOM 结构下的长网页标题浏览器标签、短中文/带图标标签（`资产库`、`创作画布`、`文件`）、带 `Agent` 徽章的超长终端标签与带徽章重命名 `<input>` 终端标签、`content-box` 重置容器、`390px` 窄栏多长标签、静默单标签、浮窗长标题及 `dockkit` 之外的 `.SegmentedTabs_tab_xyz`。
- 性质：带关闭按钮标签宽度收敛在 `[80px, 200px]` 且 `box-sizing: border-box`、单行原生省略号截断、前置 `<svg>` 在宿主 `svg { display: block }` 下保持 `inline-block` 单行对齐、标题不压住关闭按钮、短标题不截断且无 `mask-image` 虚化、仅截断态在 `mouseover` 写入完整 `title`（终端标签排除前置徽章文本、重命名 `<input>` 清除 `title` 且输入框右侧不溢出）、静默单标签与浮窗标题上限 `200px` 且 `padding-right: 10px`、`dockkit` 之外的 `[class*="_tab_"]` 不受影响。
- 属性用例：`plugins/plugins/omnimux/src/client/sidebar-tab-max-width.e2e.test.js`
- 撤回后失败：临时撤回 `plugins/plugins/omnimux/src/client/sidebar-toggle-topbar.js` 至 `origin/main` 后运行 `node --test plugins/plugins/omnimux/src/client/sidebar-tab-max-width.e2e.test.js`，退出码 `1`，`0` 通过 `1` 失败，业务断言报 `long browser tab width should be ~200px, got 618.3`。
- 恢复后通过：恢复修改后运行同一命令退出码 `0`，`1/1` 用例全部通过。
