# 全屏创作页切回首页穿模修复

## 假设

1. 全屏打开创作画布时，`rightbar-collapsed-fill.js` 会在原生右栏面板上写入 `width: <spanPx> !important; transition: none !important;` 并打标 `data-omnimux-collapsed-fill="1"`。点击首页（或直接收起全屏面板、切换会话隐藏旧会话面板）时，DSH 原生 `SidebarRight` 会移除 `data-sidebar-right-open` 并给面板本身写入 `aria-hidden="true"`（或给外层 `[data-sidebar-right-session]` 写入 `hidden`）。`currentRightbarPanel()` 按既有契约排除 `aria-hidden="true"` / `hidden` 的面板并返回 `null` 或另一会话面板，导致 `syncCollapsedPanelFill()` 在 `if (!panel) return false` 处提前退出、`releaseCollapsedPanelFill()` 无法找到已打标面板，全屏内联宽度永久滞留。随后 `--dsh-sidebar-width` 切回分栏宽，`[data-dockkit-host="dock"]` 只右移一个分栏宽，导致隐藏画布主体大面积停留在首页对话区之上。
2. DSH 收起停靠右栏依赖 `[data-dockkit-host="dock"]` 的 `visibility: hidden`，而 React Flow 节点（内联 `style="visibility: visible"`、SVG `visibility="visible"`）及部分插件规则显式声明 `visibility: visible` 会穿透祖先隐藏；且 `RIGHTBAR_CHROME_STYLES` 对 `[data-sidebar-right-panel="fullscreen"]` 无条件设置了 `border-left` 细线，在收起态会残留竖线。

只要在不改动 `current-panel.js` / `host-fullscreen.js` 既有可见性契约的前提下，让 `rightbar-collapsed-fill.js` 按 `data-omnimux-collapsed-fill="1"` 回收所有非当前持锁面板的内联样式，并在 `RIGHTBAR_CHROME_STYLES` 中仅对收起态停靠右栏将上述显式 `visibility: visible` 节点降回 `visibility: inherit !important` 且隐藏未展开全屏面板的左边框，即可消除穿模与残留竖线，同时不波及打开态面板与独立浮窗 `[data-dockkit-float]`。

## 证伪方式

1. 固定单元测试、属性测试与真实 Chromium E2E 测试，先在含修复的工作树验证全部通过，再临时仅撤回 `plugins/plugins/omnimux/src/client/rightbar-collapsed-fill.js` 与 `plugins/plugins/omnimux/src/client/sidebar-toggle-topbar.js` 的核心修复重跑同一命令，必须观察到业务断言真实失败（内联 `width` 未释放、面板宽度停留在全屏跨度、`.react-flow__node` / SVG / `.wf-slot-wells svg` 仍为 `visibility: visible` 且左缘落入视口内重叠对话区、收起态全屏面板左边框未透明）。
2. 覆盖兄弟路径：直接收起全屏面板（保持 `fullscreen` 模式不切回 `push`）、跨会话切换隐藏旧会话面板、打开态恢复以及独立浮窗 `[data-dockkit-float]` 不受影响。
3. 合并同步共享 Dev 后，若真实桌面端从全屏创作页切回首页仍出现画布节点残留或边框竖线，则本方案被证伪。

## 回归验证

### 全屏工作台切回首页或跨会话隐藏时未释放内联宽度

- 输入范围：视口宽度 960/1280/1440/1728/1920、导航轨启用与否、收起后面板模式为 `push` 或 `fullscreen`，以及多会话切换时旧会话外层带 `hidden` 标记的真实 DOM 状态。
- 性质：只要面板不再处于「对话折叠且面板展开且非 `push`」持锁条件，所有带 `data-omnimux-collapsed-fill="1"` 的面板（含 `aria-hidden="true"` 与后台 `hidden` 会话面板）都必须立即清除内联 `width`、`transition` 与持锁标记，且重复调用保持幂等。
- 属性用例：`plugins/plugins/omnimux/src/client/rightbar-collapsed-fill.test.js`
- 撤回后失败：运行 `node --test plugins/plugins/omnimux/src/client/rightbar-collapsed-fill.test.js plugins/plugins/omnimux/src/client/rightbar-collapsed-fill.e2e.test.js plugins/plugins/omnimux/src/client/sidebar-toggle-topbar.test.js`，撤回修复后 155 pass / 6 fail（退出码 1）：`rightbar-collapsed-fill.test.js` 中属性测试报 `960/false/push: 收起后必须清空内联 width`、观察者测试报内联 `width` 未清空、多会话切换报 `closed: 后台会话 A 必须释放内联 width`；`rightbar-collapsed-fill.e2e.test.js` 中暗色桌面与亮色/窄屏报 `切回首页后必须清空内联 width`。
- 恢复后通过：恢复修复后重跑同一命令，161/161 全部通过（退出码 0）。

### 收起态停靠右栏内显式 visibility:visible 节点穿透隐藏层

- 输入范围：DSH `0.3.0-rc.5` `SidebarRight` 收起态与展开态 DOM（含 `.react-flow__node` 内联 `style="visibility: visible"`、SVG `visibility="visible"`、`.wf-slot-wells svg` 与独立浮窗 `[data-dockkit-float]`）。
- 性质：面板无 `data-sidebar-right-open` 时，停靠区 `[data-dockkit-host="dock"]` 内显式声明 `visibility: visible` 的节点继承父级 `hidden` 状态，未展开的 `fullscreen` 面板左边框透明；独立浮窗 `[data-dockkit-float]` 与重新展开后的停靠节点保持 `visible`。
- 属性用例：`plugins/plugins/omnimux/src/client/rightbar-collapsed-fill.e2e.test.js`
- 撤回后失败：运行 `node --test plugins/plugins/omnimux/src/client/rightbar-collapsed-fill.test.js plugins/plugins/omnimux/src/client/rightbar-collapsed-fill.e2e.test.js plugins/plugins/omnimux/src/client/sidebar-toggle-topbar.test.js`，撤回修复后 155 pass / 6 fail（退出码 1）：`sidebar-toggle-topbar.test.js` 报 `closed docked panels must inherit hidden visibility for explicit-visible descendants`，`rightbar-collapsed-fill.e2e.test.js` 报 `切回首页后必须清空内联 width`。
- 恢复后通过：恢复修复后重跑同一命令，161/161 全部通过（退出码 0）。
