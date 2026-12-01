# Fix macOS Electron Top-Left Sidebar Collapse Toggle Unclickable (#516)

## 背景与根因

在 DSH `0.2.3-alpha.2`（`dsh-desktop-next`）桌面端 macOS 窗口中，展开左侧工作区会话栏时，左上角注入的收起侧边栏按钮（`[data-omnimux-sidebar-toggle-topbar="1"]`）在界面上可见，但点击无反应并表现为拖拽窗口：

1. DSH `0.2.3-alpha.2` 右栏工作台由 `ui-dockkit` 驱动（`[data-dockkit-strip]` / `_tabStrip`），已不存在旧版 `dsh-better-sidebar` 的 `[class*="tabBar"]`，因此 `findTopbarAnchor()` 回退命中 `[class*="sidebarCol"] [class*="topStrip"]`，把注入的折叠按钮挂进了 `.topStrip` 内部。
2. 在上游 `SidebarRoot` 中，`.topStrip`（带 `data-window-drag`）在 DOM 序中位于 `.logoRow`（带 `data-window-drag`）之前；`dsh-desktop-next` 将 `.logoRow` 上移覆盖顶部 52px 区域（窗口化 `margin-top: -52px; height: 52px; padding-left: 80px; margin-right: 44px`，全屏 `margin-right: 0; padding-left: 44px`）。
3. PR `#442` 引入 52px 固定左轨后，窗口化展开态的折叠按钮坐标从侧栏右侧移至红绿灯右侧（`left: 84px`，即 `x: 84..116, y: 4..36`），正好落入 `.logoRow` 的 `padding-left: 80px` 边框盒内；全屏展开态（`margin-right: 0`）下位于侧栏右侧的折叠按钮同样落入 `.logoRow` 盒内。
4. macOS Electron 按文档流 DOM 序 + 元素边界盒几何合成 `-webkit-app-region`，完全忽略 `z-index`。由于 `[data-omnimux-sidebar-toggle-topbar="1"]` 在 DOM 序中排在 `.logoRow` 之前，`.logoRow` 的 `drag` 区域在原生层覆写了按钮的 `no-drag` 区域，导致点击被窗口拖拽吞掉。

## 假设

当 `findTopbarAnchor()` 返回的可见工作区锚点位于侧栏列内（`.sidebarCol` / `[data-pane="sidebar"]` / `.dshDesktopSidebarSurface` / `.topStrip` / `.logoRow`）或 DOM 序先于任意 `[data-window-drag]` 元素时，将顶栏注入按钮（`[data-omnimux-sidebar-toggle-topbar="1"]` 与 `[data-omnimux-topbar-new-session="1"]`）直接作为 `document.body` 的子元素挂载到 `#root` 之后，即可在不包裹全屏容器、不破坏 `.logoRow` 空白区域窗口拖拽的前提下，使 macOS Electron 的 DOM-order `-webkit-app-region` 命中判定在窗口化/全屏展开态、折叠态与分屏态下均将按钮中心判为 `no-drag` 可点击；同时将顶栏按钮 `z-index` 从 `2147483647` / `9999` 调整为 `310`，使其稳居主舞台/固定左轨/右上按钮簇之上、并让位于 `>= 1000` 的设置弹窗与模态层。

## 证伪方式

在真实 headless Chromium E2E（`plugins/plugins/omnimux/src/client/nav-rail.e2e.test.js`）中注入与 `base.css`（`data-platform="darwin"` 的 `app-region` 规则与 `body > :not(#root) { -webkit-app-region: no-drag }`）和 `dsh-desktop-next/src/client/styles.ts`（窗口化与全屏 `.logoRow` 上移负边距）一致的样式与 `SidebarRoot` DOM 结构，并按上游 `window-drag/regions.ts` 同款 DOM-order `isDraggableAt(x, y)` 算法评测按钮中心坐标与 `.logoRow` 空白品牌区域：
1. 临时将 `resolveTopbarMountHost()` 退回为直接返回 `anchor`（使按钮重回 `.topStrip`）：Chromium E2E 必须在折叠按钮中心断言失败（`isDraggableAt(cx, cy)` 返回 `true` 且 `.logoRow` 在 DOM 序位于按钮之后）；
2. 恢复 `resolveTopbarMountHost()` 修复：窗口化展开分屏、折叠态（含新对话钮）、全屏展开态下按钮中心 `isDraggableAt === false` 且点击触发折叠/展开状态切换，`.logoRow` 空白品牌区仍保持 `isDraggableAt === true`，且 `z-index: 1000` 模态遮罩打开时按钮不遮挡模态点击。

## 兄弟路径盘点

1. `injectTopbarToggleButton` 与 `injectTopbarNewSessionButton`：折叠态下的 `new-session` 按钮共享同一 `findTopbarAnchor` / `resolveTopbarMountHost` 挂载链，需同步挂到 `#root` 之后避免同样被后续 `[data-window-drag]`（如对话头/右栏条）覆盖。
2. `collectOfficialSidebarToggleCandidates`：DSH `0.2.3-alpha.2` 原生折叠钮带 `button[data-sidebar-toggle]` / `button[data-sidebar-opener]`，需补充对应选择器以兼容所有语言环境。
3. `isInjectedControlVisible`：当按钮已挂载到 `document.body` 时（含 jsdom 零盒环境），可见性回退判定须参考有效工作区锚点显隐，防止在引导期/隐藏宿主下误判定。
4. `bindGuideObserver`：`document.body` 上增删顶栏按钮自身节点不应触发无意义的自我重同步循环。
5. `conversation-box.js` 与 `TOPBAR_TOGGLE_Z_INDEX`：两者必须统一在 `310`（低于 `1000` 模态层、高于 `250` 固定左轨与 `300` 右上按钮簇）。

## 验收标准

- AC-1：窗口化展开态与全屏展开态下，左上角收起工作区按钮 `isDraggableAt === false`（可点击），点击后收起侧栏；`.logoRow` 空白品牌区仍为 `isDraggableAt === true`（可拖拽窗口）。
- AC-2：折叠态下展开钮与「新对话」钮均为 `isDraggableAt === false`，点击可恢复展开与新建会话。
- AC-3：引导态（`data-omnimux-runtime-guide` / `data-omnimux-native-runtime` / `data-desktop-onboarding-surface` / `#root[inert]`）隐藏并移除注入控件的 `#67` 门控保持不变。
- AC-4：顶栏按钮 `z-index` 为 `310`（`< 1000`），不遮挡 `SettingsRoot` / `Modal` / `ImageLightbox`。
- AC-5：跨语言环境可稳定定位 `button[data-sidebar-toggle]` / `button[data-sidebar-opener]` 原生触发器。
- AC-6：合并后同步至共享 `OmniMux Dev.app`，在真实桌面窗口复验点击收起与重新展开侧边栏。

## 旧标准变更

- `plugins/plugins/omnimux/src/client/apps-stage-box.test.js` :: `hides the session header and selected-row highlight while a product stage is active`
  - 原断言：校验 `PRODUCT_STAGE_CHROME` 顶栏按钮样式匹配 `/z-index:\s*(50|9999)/`。
  - 变更理由：由于顶栏折叠/新对话按钮从侧栏子树迁至 `document.body` 根层级后，若保留 `z-index: 9999` 会盖住上游 `z-index: 1000` 的设置弹窗、模态对话框与图片灯箱，因此将其收敛为 `310`（高于 `250` 固定轨与 `300` 右上按钮簇，低于 `1000` 模态层）。
  - 新期望证据：该用例更新为断言 `/z-index:\s*310\b/`，并在 Chromium E2E 中新增 `z-index: 1000` 模态遮罩覆盖顶栏按钮的实测断言。

- `plugins/plugins/omnimux/src/client/sidebar-toggle-topbar.test.js` :: `includes topbar toggle fixed geometry, visual-0 rail, tabBar padding, blue dot`
  - 原断言：校验 `PRODUCT_STAGE_CHROME` 匹配 `/z-index:\s*9999/`。
  - 变更理由：同上，顶栏按钮挂至 `document.body` 后收敛为 `z-index: 310!important` 以避免遮挡 `>= 1000` 模态层。
  - 新期望证据：该用例更新为断言 `/z-index:\s*310!important/`。

- `plugins/plugins/omnimux/src/client/sidebar-toggle-topbar.test.js` :: `injects into a visible sidebarCol topStrip and then hides the native toggle`
  - 原断言：断言注入按钮直接挂载为 `.x_topStrip` 子节点（`btn.parentElement === topStrip`）。
  - 变更理由：在 DSH `0.2.3-alpha.2` 中，`.topStrip` 位于 `.logoRow[data-window-drag]` 之前，按 Electron DOM 序规则把按钮挂在 `.topStrip` 内会被 `.logoRow` 拖拽区域覆写吞点击；现改为以 `topStrip` 作为可见锚点校验，并将按钮直接挂载到 `#root` 之后的 `document.body`（重命名为 `resolves body mount after #root for sidebar topStrip anchors and hides the native toggle`）。
  - 新期望证据：保留 `findTopbarAnchor(doc) === topStrip` 与原生按钮隐藏断言，并新增 `resolveTopbarMountHost(doc, topStrip) === doc.body` 与 `#root` 之后 DOM 序断言及 Chromium Electron 拖拽区点击回归测试。

- `plugins/plugins/omnimux/src/client/sidebar-toggle-topbar.test.js` :: `re-injects when the visible topStrip is replaced`
  - 原断言：替换 `.x_topStrip` 后断言按钮重新插进 `nextStrip` 内部。
  - 变更理由：按钮现在常驻挂载于 `#root` 之后的 `document.body`，不再挂回 `topStrip`；但仍必须监控 `topStrip` 替换并把新出现的原生触发器标记隐藏（重命名为 `re-hides native toggle when the visible topStrip is replaced`）。
  - 新期望证据：断言新 `nextStrip` 中的原生 `button[data-sidebar-toggle]` 在替换后被标记 `data-omnimux-original-sidebar-toggle="1"` 且设为 `display: none`，同时注入按钮保持挂载在 `doc.body`。

- `plugins/plugins/omnimux/src/client/sidebar-toggle-topbar.test.js` :: `restores when a visible topStrip mounts after the retry window`
  - 原断言：晚挂载的 `topStrip` 出现后把按钮从 `doc.body` 搬进 `topStrip`。
  - 变更理由：侧栏内的 `topStrip` 锚点现在统一经 `resolveTopbarMountHost` 挂载至 `#root` 之后的 `doc.body`，不能再迁回 `.topStrip` 内部被 `.logoRow` 拖拽区域覆盖（重命名为 `restores visibility and hides late native toggle when a visible topStrip mounts after the retry window`）。
  - 新期望证据：断言晚挂载的 `topStrip` 出现后原生按钮被自动标记隐藏，而注入按钮保持位于 `doc.body` 且处于 `#root` 之后。

- `plugins/plugins/omnimux/src/client/sidebar-toggle-topbar.test.js` :: `stays anchored to body and expands cleanly when explicitLeftCollapseIntent holds collapse after shell auto-expands`
  - 原断言：点击展开后断言 `btn.parentElement === topStrip`。
  - 变更理由：展开后锚点虽回到 `topStrip`，按修复后契约按钮仍须保持在 `doc.body` 顶层以避开 `.logoRow[data-window-drag]` 拖拽区。
  - 新期望证据：展开后继续断言 `btn.parentElement === doc.body`、`officialClicks === 0` 及清除 `data-omnimux-left-collapsed`，并由 Chromium E2E 实测窗口化/全屏展开态可点击。

