# 修复三栏分屏右侧分割线偏移与无法拖拽（Issue #719）

## 1. 背景与现象

在桌面端（DSH `AppFrame` + `SidebarRight`）打开三栏分屏工作台后，中间对话栏与右侧工作区之间的分割线 `[data-side="rightbar"]` 在真实分割线位置上无法拖动、拖动后瞬时回弹，或拖动态出现大跨度偏离。

## 2. 根因分析

1. **左栏展开首帧实测为 0 引发把手 `-123px` / `-23px` 偏移（RC-1）**：`officialSessionSidebarWidth()` 在判断 `isOfficialSidebarCollapsed(doc)` 之前先检查 `width <= 0` 返回 `0`。左侧栏从 `display: none` 切回展开首帧时，`sidebarCol` 实测宽仍瞬时为 `0`，`reconcileRightbarFromRatio` 误按未扣左栏的舞台宽度算出过大的 `rightbar` 目标宽并写回外壳；因几何钩子只在折叠布尔翻转时触发，句柄长期停留在会话栏内部（如 `1728px` 下 `ratio=0.56` 时偏移 `-123px`）。
2. **外壳 `CENTER_MIN=400` / `RIGHTBAR_MAX_RATIO=0.7` 夹紧与插件 `!important` 轨道分叉（RC-2）**：`omnimux` 允许中间会话栏下探至 `360px` 且左栏收起态允许右栏超过视口 `70%`，但 `[data-side="rightbar"]` 仍由外壳按被夹紧后的 `viewport - normal.rightbar` 定位（`1440px` 偏移 `+40px`、左栏收起 `+84px`），且以被夹紧的 `rightbar` 作为 delta 起点导致首帧跳变。
3. **左栏收起态拖拽双减释放宽与回弹（RC-3）**：Next 壳收起左栏时内联第一轨已为 `0px`，外壳推导通道仍扣减 `releasedRailPx`，造成拖动 `+200px` 中间栏仅移动数像素并在 `pointerup` 后回弹。
4. **Next 原生 `SidebarRight` 路径松手结算跳过（RC-4）**：`settleConversationRatioAfterDrag()` 仅校验有 `better-sidebar` 状态才允许结算，Next 原生右栏未挂载 `better-sidebar` 时 `liveSnapshot()?.state === undefined` 被直接跳过，比例无法在松手瞬间落盘。

## 3. 设计方案与兄弟路径排查

1. **`plugins/plugins/omnimux/src/client/conversation-box.js`**：
   - 在 `PRODUCT_STAGE_CHROME` 中为三栏展开态（`calc(var(--omnimux-sidebar-width, 280px) + var(--omnimux-conversation-width, 380px))`）与左栏收起分屏态（`var(--omnimux-conversation-width, 380px)`）显式钉齐 `[data-side="rightbar"]` 并设置 `-webkit-app-region: no-drag !important`；排除中栏收起、右栏收起、右栏全屏、抽屉态及全屏业务页。
   - 新增 `html[data-omnimux-rightbar-dragging]` 拖拽过渡屏蔽规则，防止 React 重渲染擦除帧内无过渡态。
2. **`plugins/plugins/omnimux/src/client/workbench/geometry.js`**：
   - `officialSessionSidebarWidth()` 先判定收起状态；未收起且实测 `width <= 0` 时回退外壳内联第一轨 `readShellRailWidthPx(doc)`（仅当其 `>= WORKBENCH_LEFT_RAIL_EXPANDED_MIN_PX`），消除左栏展开首帧放大舞台导致的错算。
3. **`plugins/plugins/omnimux/src/client/sidebar-toggle-topbar.js`**：
   - 导出 `PLUGIN_RIGHTBAR_DRAGGING_ATTR`、`isPluginRightbarDragging`、`syncResolvedConversationRatio`、`getExpandedLeftRailBaselinePx`；在插件主导右分割线拖拽期间禁止 `applyTopbarToggleCssVars` 与 `ResizeObserver` 用外壳旧 authored 栅格覆写 `--omnimux-conversation-width`。
   - 兄弟路径排查：`isShellSplitDragging()` 区分左侧栏分割线 `[data-side="sidebar"][data-dragging]` 与右侧分割线 `[data-side="rightbar"][data-dragging]`，确保拖动左侧栏不被误拦截或污染对话比例；`installSidebarToggleTopbar` 同步监听 `--omnimux-sidebar-width` 变化并在非右侧拖拽期触发几何钩子。
4. **`plugins/plugins/omnimux/src/client/workbench/split-layout.js`**：
   - 新增捕获阶段右分割线拖拽控制器（`pointerdown` → rAF 写入 `--omnimux-conversation-width` → `pointerup`/`pointercancel`/`blur` 立即结算比例、同步缓存、`applyTopbarToggleCssVars` 与 `reconcileRightbarFromRatio`），实现 0px 起手跳变与 0px 松手回弹。
   - 抽取 `isSplitLayoutActive()` 让 `settleConversationRatioAfterDrag()` 与 `reconcileRightbarFromRatio()` 共用 Next 原生 `SidebarRight` 状态判据。

## 回归验证

### 右侧分割线 `[data-side="rightbar"]` 把手定位、0px 起手捕获取代拖拽、左栏收起/窄屏与左栏展开首帧纠偏

- 输入范围：`fast-check`（seed `719`，24 组）与边界矩阵覆盖 `frameWidthPx ∈ [1280, 2560]`、`sidebarWidthPx ∈ [220, 360]`、左栏展开与收起（含展开首帧 `rect.width = 0`）、初始比例 `ratio ∈ [0.15, 0.72]`、拖拽位移 `dx ∈ [-450, 450]`、异常中断（`pointercancel` / `lostpointercapture` / `blur`）、左栏分割线 `[data-side="sidebar"]`、Next 原生 `SidebarRight` 与已挂载 `betterSidebar`/`panelOpen:false` 兼容，以及右栏闭合/`drawer`/`rightbar-fullscreen`/`business` 视图排除。
- 性质：三栏分屏与左栏收起分屏态下 `PRODUCT_STAGE_CHROME` 始终将 `[data-side="rightbar"]` 的 `left` 钉齐视觉分割线并排除非分屏/抽屉态；左栏展开首帧 `rect.width === 0` 时返回真实 `280px` 轨道并协调出精确右栏宽；Next 原生 `push` 面板可见时不因无关或关闭的垂直/底栏 store 失活，而面板关闭或命中排除视图时绝不误结算；任意合法输入下拉动右分割线起手跳变为 `0px`、拖中不被 `ResizeObserver` 覆写、松手立即结算并回放 `<= 1px` 零回弹，且不误拦左栏分割线拖拽。
- 属性用例：`plugins/plugins/omnimux/src/client/rightbar-splitter-drag.test.js`
- 撤回后失败：撤回上述 4 个产品源码文件的核心修复后执行 `node --test plugins/plugins/omnimux/src/client/rightbar-splitter-drag.test.js`，9 项业务断言全部失败（pass 0, fail 9, exit 1）：CSS 规则缺失（`false == true`）、左栏首帧 `0 !== 280`、矩阵与 `seed 719` 反例 `[1280,220,false,0.15,0]` 均报错 `pointerdown must always be intercepted in split modes`（`false !== true`）、左栏拖拽误判（`true !== false`）以及 Next 原生结算返回 `null`。
- 恢复后通过：同一命令与 `seed 719` 全部 9 项测试通过（pass 9, fail 0, exit 0）。
