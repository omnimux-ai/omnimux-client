# 修复左栏切会话自动收起与分屏窄右栏拥挤（P0 + P1）

## 背景与问题定义

- **关联 Issue**：#784
- **根因证据（实测/源码核查）**：
  1. `plugins/plugins/omnimux/src/client/nav-rail.js` 中 `runSyncPass` 在 `state.view === 'home' && !wasSplit && state.isSplit` 边缘无条件调用 `setSecondarySidebarCollapsed(doc, true)`（原 D8 策略）。当用户在首页左侧会话栏展开状态下点击任意附带右栏面板的会话（chat → split），或从分屏会话切到另一分屏会话（`SidebarRight.tsx` 卸载瞬态触发 `syncPresentation({ shown: false })` 使 `prevSplit` 闪落 `false` 后再变为 `true`），次级侧栏均被强制自动折叠。
  2. `sidebar-toggle-topbar.js` 的 `explicitLeftCollapseIntent` 同时被系统 `business` 视图自动收起（`nav-rail.js`）与用户手动点击顶栏折叠钮写入，导致切到全屏业务页再退回时无法区分「业务视图临时隐藏」与「用户手动首页收起」。
  3. 上游桌面壳 `app/deepseek-harness/packages/client/ui-sidebar-right/src/client/shell/SidebarRight.tsx` 在 `!canShow` 时永久写回 `actions.setExpanded(sessionId, false)`；而 `ui-layout` 的 `computeColumns` 在三栏并行时若用户曾将左栏拖宽（如 `340–420px`），会在 `1076–1172px` 中等窗口把 `available = viewport - s - 400` 压到 `< 300`，直接触发 `canShow === false`。
  4. 右栏工作台默认分屏宽度（约 `440–680px`）下，`omnimux-workflow`（创作画布）、`omnimux-assets`（资产库）、`omnimux-inspiration`（灵感社区）仍依赖视口 `@media` 断点而非组件自身 `@container` 宽度断点，导致 1440px 整窗下窄右栏仍按宽屏规则排布，出现二级 tab 裁切、搜索框挤压及卡片多列拥挤。

## 研究依据与设计决策

- **行业对标（Linear / Notion / Slack / VS Code / macOS Finder）**：侧边栏展开/收起属于用户工作区布局偏好（WorkspaceChromeState），导航行为（点击/切换会话或打开详情分栏）不得反向覆盖用户已显式维持的侧边栏展开态；当业务全屏模式必须临时隐藏侧栏时，应独立保存 `businessForcedLeftCollapse` 而非覆写 `userHomeCollapsed`。
- **关键不变量**：
  - 点击/切换任意会话（chat → chat、chat → split、split → split、Bot/群聊/项目会话）均不改变首页左栏展开/收起态。
  - 上游 DSH `< 1024px` 窄屏 `openRightbar` 自动收起保护与 `< 768px` 抽屉模式保持原样（严禁移除），防止 `canShow === false` 破坏会话右栏 `expanded` 状态。
  - 扩展现有 `DP-007`（`app/patches/dsh-client-ui-layout@0.2.3-alpha.2.patch`）：在三栏并行且非居中折叠屏（`sidebar > 0 && !centeredSidebar && rightbar > 0`）且视口满足三栏最小值之和（`viewport >= SIDEBAR_MIN + CENTER_MIN + RIGHTBAR_MIN = 964`）时，`computeColumns` 仅对**有效渲染列宽**做安全上限钳位 `s = Math.min(s, Math.max(SIDEBAR_MIN, viewport - CENTER_MIN - RIGHTBAR_MIN))`，**不覆盖持久化偏好 `layoutInfo.sidebar`**；窗口拉宽后自动恢复原拖宽宽度。
  - 左栏默认宽度维持 `280px`（`SIDEBAR_DEFAULT`）；切入 `business` 全屏临时隐藏后若仅由会话仲裁（未点固定轨「首页」）回到 `home`，尊重既有 `userHomeCollapsed`（默认展开），而显式点击固定轨「首页」（`activateHomeView`）保持幂等展开（D6）。

## 变更范围

### P0：左栏状态机解耦与三栏防挤压

1. `plugins/plugins/omnimux/src/client/sidebar-toggle-topbar.js`：
   - 新增模块状态 `businessForcedLeftCollapse`（及 `setBusinessForcedLeftCollapse`、`getBusinessForcedLeftCollapse`），与用户手动/首页状态 `explicitLeftCollapseIntent` 隔离；在 `syncLeftCollapsedHtmlAttr`、`computeChromeLayout` 与 teardown 中同步处理并重置。
   - 用户点击顶栏折叠钮时显式清除 `businessForcedLeftCollapse` 并更新 `explicitLeftCollapseIntent`。
2. `plugins/plugins/omnimux/src/client/nav-rail.js`：
   - 删除 `prevSplit` 与 `runSyncPass` 中 `state.view === 'home' && !wasSplit && state.isSplit` 边缘自动收起逻辑。
   - `setSecondarySidebarCollapsed(doc, collapsed, { source = 'user' } = {})` 区分 `source === 'business'`（写 `businessForcedLeftCollapse`，不改写 `userHomeCollapsed`）与 `source === 'user' | 'home'`（清除 `businessForcedLeftCollapse`，更新 `userHomeCollapsedByDoc` 与 `explicitLeftCollapseIntent`）。
   - 从 `business` 返回 `home` 时（非点击「首页」入口）自动释放 `business` 临时强制折叠并按 `userHomeCollapsedByDoc` 还原用户首页状态；`activateHomeView` 继续以 `source: 'home'` 幂等展开。
3. `app/patches/dsh-client-ui-layout@0.2.3-alpha.2.patch`、`app/yarn.lock` 与 `docs/desktop-patches.md`：
   - 在 `DP-007` 补丁的 `computeColumns` 增加三栏并行（`viewport >= 964` 且非抽屉/非折叠屏）左栏渲染宽度安全钳位并导出 `exports.computeColumns = computeColumns` 供契约单测直接校验。

### P1：分屏窄右栏容器查询适配

4. `plugins/plugins/omnimux-workflow/src/client/styles.js`：
   - `.omnimux-workflow-library-page` 启用 `container-type: inline-size; container-name: workflow-library;`；筛选栏折行规则切换为 `@container workflow-library (max-width: 720px)`，小尺寸内边距与窄网格规则切换为 `@container workflow-library (max-width: 580px)`；保证 `min-width: 0` 与 `flex-shrink: 0` 防二级 tab 文字截断。
5. `plugins/plugins/omnimux-assets/src/client/styles.js`：
   - `.omnimux-assets-stage` 启用 `container-type: inline-size; container-name: assets-stage;`；在 `@container assets-stage (max-width: 680px)` 下令工具栏与 `.omnimux-assets-tools-cluster` / 搜索框折行自适应，并在 `@container assets-stage (max-width: 580px)` 下收紧内边距、网格列保持合理宽度与零水平溢出，同时保留既有 `.omx-stage-sticky` / `.omx-stage-scroll` 与 `assets-list` 表格容器规则。
6. `plugins/plugins/omnimux-inspiration/src/client/styles.js` 与 `plugins/plugins/omnimux-inspiration/src/client/rival-styles.js`：
   - `.omnimux-inspiration-stage` 启用 `container-type: inline-size; container-name: inspiration-stage;`；骨架屏列数与阶段工具栏（非弹出层组件）的响应式规则切换为 `@container inspiration-stage (...)`（列表 `max-width: 780px` / `560px`、工具栏 `max-width: 760px`）；账号监控两栏 `.omnimux-rival-layout` 在 `@container inspiration-stage (max-width: 620px)` 收敛为单栏并在 `@container inspiration-stage (max-width: 760px)` 隐藏次要跳栏控件、放开工具栏窄屏换行的同时维持下拉浮层 `overflow: visible !important`。
   - `omnimux-clip` 已采用 `container: clip-stage / inline-size`，本任务不改产品样式，仅验证既有与窄栏回归用例。

## 假设

1. 将首页分屏边缘自动折叠移除并把 `business` 视图临时隐藏与 `userHomeCollapsed` 解耦后，用户在首页展开态下点击任意会话（含从纯对话切入分屏会话或从分屏会话切向另一分屏会话，覆盖 `SidebarRight` 卸载→重建瞬态）时，左侧次级会话栏与 `html[data-omnimux-left-collapsed]` 全程维持展开态；而用户在首页手动收起或进入 `business` 全屏视图的行为保持原样。
2. 在不移除上游 `< 1024px` 保护的前提下，通过 `DP-007` 的 `computeColumns` 仅对三栏并行态有效渲染左栏宽做下限不低于 `264px` 的安全钳位（不写回持久化偏好）并将创作画布、资产库、灵感社区从视口 `@media` 升级为阶段 `@container` 查询，可在 `>= 1076px` 中等窗口防右栏被挤掉且消除 `440–680px` 分屏右栏的 Tab 裁切、溢出与拥挤，同时不影响全屏视图、`Position: sticky` 吸顶及下拉浮层定位。

## 证伪方式

- **P0 会话切换与瞬态重挂证伪**：在 `nav-rail.test.js`、`sidebar-toggle-topbar.test.js` 与 `nav-rail-reentrancy.test.js` 中，将左栏置于展开态，模拟 chat→split、split→unmount→split 瞬态重挂、跨会话快速点击（含 `fast-check` 属性测试对比「保留旧 D8 自动折叠 vs 修复后」）；若任一会话切换导致 `data-sidebar-collapsed` 被置位、左栏宽度跌落或丢失用户在 `business` 往返前的首页折叠偏好，即证伪实现。
- **P0 三栏钳位与 `< 1024px` 保护证伪**：在 `app/dsh-desktop-next/tests/ui-layout-contract.spec.ts` 中实测 `computeColumns(1076, 360, 440, 0, false)` 与宽屏恢复 `computeColumns(1440, 360, 440, 0, false)`，若中等窗口 `rightbar === 0`（导致 `canShow === false` 破坏右栏状态）或 `sidebar < 264`，即证伪；同时验证 `< 1024px` 时 `openRightbar` 仍置 `narrowExpanded = false`。
- **P1 窄分栏真实浏览器渲染证伪**：在无头 Chromium 中以整窗 `1440×900` 内嵌宽度 `460px` / `580px` / `680px` / `1200px` 的右侧工作台容器分别渲染创作画布、资产库、灵感社区与剪辑（亮/暗双主题、无全局盒模型重置），校验：① 一级/二级 Tab 文本零裁切（`scrollWidth <= clientWidth`、`getBoundingClientRect().width` 不小于文字宽）；② `scrollWidth <= clientWidth`（零水平溢出）；③ sticky 吸顶正常且弹出菜单实底完整可见（零半透明底、零被容器裁切）；④ 卡片网格在合理宽度维持 `>= 2` 列；任意一项不达标即证伪。

## 旧标准变更

- `plugins/plugins/omnimux/src/client/nav-rail.test.js` :: `分屏模式下固定轨高亮「首页」，进入分屏时默认收起一次且不阻断手动展开（D8）`
  - 原断言：从纯对话进入 `isSplit` 分屏态时断言 `frame.hasAttribute('data-sidebar-collapsed') === true`（要求进入分屏默认自动收起一次次级会话栏）。
  - 必须改的理由：D8 规范修订为「分屏与切会话不再自动收起次级会话栏」，改由用户手动折叠偏好控制；否则每次点击附带右栏面板的会话都会强制隐藏左栏，直接复现本缺陷。
  - 新期望证据：从对话切入分屏及分屏切至下一分屏瞬态卸载重建后，保持 `frame.hasAttribute('data-sidebar-collapsed') === false` 且顶栏折叠钮保持可见与可手动收起/展开。
- `plugins/plugins/omnimux/src/client/nav-rail.test.js` :: `从全屏业务页首次点「首页」回到 push 分栏态时，次级侧栏保持展开而不被 syncAll 重折，而干净首页首开分栏仍折叠`
  - 原断言：第二场景断言「全屏回到干净首页后 400ms 内首开 push 分栏仍须按 D8 自动折叠」（`frame2.hasAttribute('data-sidebar-collapsed') === true`）。
  - 必须改的理由：同上，点击「首页」明确展开次级会话栏后，随后在首页打开 push 分栏属于首页内工作区操作，不得再由 D8 自动折叠破坏用户刚建立的展开意图。
  - 新期望证据：第一场景保持从全屏点首页回到分栏态时次级栏保持展开且仅 1 次 toggle；第二场景改为验证全屏回首页后再首开 push 分栏时，次级会话栏继续保持展开（`false`）且零多余折叠点击。
- `plugins/plugins/omnimux/src/client/nav-rail.test.js` :: `首页分栏打开触发同步 notifyWorkbenchChange 时先锁重入与 prevSplit，不发生栈溢出与重复点击`
  - 原断言：在首页展开 push 右栏并同步触发 `notifyWorkbenchChange` 时断言 `sidebarClicks === 1` 且 `frame.hasAttribute('data-sidebar-collapsed') === true`。
  - 必须改的理由：首页打开右栏分屏不再触发次级会话栏自动收起，重入锁改由进入 `business` 全屏视图场景验证。
  - 新期望证据：首页开启 push 分栏不再触发折叠点击（`sidebarClicks === 0` 且侧栏保持展开），且同步重入切入 `business` 全屏视图时仅点击 1 次官方折叠钮并完成折叠。
- `plugins/plugins/omnimux/src/client/nav-rail-reentrancy.test.js` :: `prevents duplicate collapse clicks across re-entrant notifications while DOM commit is deferred and on split entry`
  - 原断言：在首页将右栏置为 `data-sidebar-right-open="true"` 后通过 `notifyWorkbenchChange()` 断言进入分屏触发 `getClickCount() === 1` 并完成折叠。
  - 必须改的理由：首页开启右栏分屏现保留次级会话栏当前状态、不再自动触发折叠点击；延迟 DOM 提交期间的重入防抖继续由切入 `business` 视图验证。
  - 新期望证据：首页右栏打开（`split entry`）产生 `0` 次折叠点击且不自动折叠，随后在 DOM 提交延迟下切入 `business` 视图即使重入通知也仅产生 `1` 次折叠点击。

## 回归验证

### P0 首页切会话/分屏瞬态保留左栏展开状态与 business 偏好隔离

- 输入范围：首页初始展开态及经 `fast-check` 生成的任意长度为 3–14 的动作序列（覆盖纯对话 `chat`、打开工作流/资产/灵感分屏 `split-*`、`SidebarRight` 卸载→重建瞬态 `unmount-split`、手动折叠/展开 `toggle`、`business` 全屏临时隐藏与返回及点击固定轨「首页」`home-btn`）。
- 性质：任何首页内会话切换（含 chat→split 与 split→unmount→split）均不得改变 `userHomeCollapsed`（`0` 次折叠点击），`business` 全屏临时隐藏不得覆写 `explicitLeftCollapseIntent`，非点击「首页」回到首页时按用户偏好恢复状态，点击「首页」幂等展开。
- 属性用例：`plugins/plugins/omnimux/src/client/nav-rail.test.js`
- 撤回后失败：暂时在 `plugins/plugins/omnimux/src/client/nav-rail.js` 恢复 `prevSplit` 与 `if (state.view === 'home' && !wasSplit && state.isSplit && !wasHomeExit)` 分屏自动折叠逻辑后执行 `node --test plugins/plugins/omnimux/src/client/nav-rail.test.js`，5 条用例失败，其中 `属性测试（TC-P0-03）` 在反例 `[["chat","chat","split-assets"]]` 断言 `step=split-assets failed collapsed invariant` 失败（`true !== false`，位于 `nav-rail.test.js:1920:18`），`点击或切换分屏会话（含 SidebarRight 卸载重挂瞬态）...` 断言 `true !== false` 失败（位于 `nav-rail.test.js:1797:14`），`首页分栏打开触发同步 notifyWorkbenchChange...` 断言 `1 !== 0` 失败（位于 `nav-rail.test.js:1484:14`）。
- 恢复后通过：恢复 `nav-rail.js` 修复后执行同一命令 `node --test plugins/plugins/omnimux/src/client/nav-rail.test.js`，全部 `30/30` 用例通过（退出码 0）。

### P0 DP-007 中等视口三栏并行左栏渲染安全钳位（防挤压右栏 `canShow`）

- 输入范围：桌面布局纯函数 `computeColumns(viewport, sidebar, rightbar, collapsedWidth, centeredSidebar)` 在中等窗口宽拖宽左栏（`1076px` 下 `sidebar=420, rightbar=440` 与 `1024px` 下 `sidebar=360, rightbar=440`）、放宽回 `1440px` 恢复态、纯对话（`rightbar=0`）以及 `< 1024px` 窄屏 `openRightbar`。
- 性质：`viewport >= 964` 且三栏并行（`sidebar > 0 && !centeredSidebar && rightbar > 0`）时渲染左栏列宽应夹紧至 `Math.max(264, viewport - 400 - 300)` 以保证 `rightbar >= 300`（`canShow === true`）与 `center >= 400`，窗口拉宽后无损还原原 `sidebar` 值，同时保持 `< 964px` 上游零右栏回退与 `< 1024px` `openRightbar` 收起保护。
- 属性用例：`app/dsh-desktop-next/tests/ui-layout-contract.spec.ts`
- 撤回后失败：暂时撤回 `app/patches/dsh-client-ui-layout@0.2.3-alpha.2.patch` 的 `computeColumns` 钳位（直接置 `const s = rawSidebar`）并执行 `cd app && corepack yarn install && cd dsh-desktop-next && corepack yarn vitest run tests/ui-layout-contract.spec.ts`，用例 `DP-007 computeColumns clamps expanded sidebar...` 断言 `expected { sidebar: 420, center: 656, rightbar: 0 } to deeply equal { sidebar: 376, center: 400, rightbar: 300 }` 失败（位于 `tests/ui-layout-contract.spec.ts:253:58`）。
- 恢复后通过：恢复 `DP-007` 补丁钳位并执行同一命令，全部 `5/5` 用例通过（退出码 0）。

### P1 创作画布窄分屏容器查询（Toolbar 折行、二级 Tab 零裁切、窄网格与吸顶）

- 输入范围：在 `1600px` 视口、`dark` 与 `light` 双主题下渲染内嵌 `460px`（窄分栏）与 `1100px`（宽全屏）的 `.omnimux-workflow-library-page`（真实 `WORKFLOW_CSS` 与 `dsh-ui-kit` 编译样式），含 `本地项目` / `AI应用` 页签、搜索与筛选器及四张卡片。
- 性质：`460px` 窄分栏下 `AI应用` 与 `本地项目` 页签不得裁切（`scrollWidth <= clientWidth`），`.omnimux-workflow-library-filter` 自动折行、零水平溢出、sticky 吸顶生效且卡片维持 `>= 2` 列；`1100px` 仍为单行工具栏。
- 属性用例：`plugins/plugins/omnimux-workflow/src/client/narrow-split-layout.e2e.test.js`
- 撤回后失败：暂时将 `plugins/plugins/omnimux-workflow/src/client/styles.js` 的 `@container workflow-library` 回退为 `@media (max-width: 820px / 720px)` 后执行 `node --test plugins/plugins/omnimux-workflow/src/client/narrow-split-layout.e2e.test.js`，`dark` 与 `light` 两条测试均断言 `rightWrappedBelowTabs === true` 失败（实际 `false !== true`，位于 `narrow-split-layout.e2e.test.js:141:12`）。
- 恢复后通过：恢复 `@container workflow-library` 规则后执行同一命令，`2/2` 用例通过（退出码 0）。

### P1 资产库窄分屏容器查询（Toolbar 折行、四项一级 Tab 零裁切与窄网格）

- 输入范围：在 `1600px` 视口、`dark` 与 `light` 双主题下分别渲染 `460px`（窄分栏）与 `1100px`（宽全屏）的 `.omnimux-assets-stage`（真实 `ASSETS_CSS` 与 `dsh-ui-kit` 编译样式），包含 `本地` / `公共` / `产品库` / `AI生成` 四项一级页签与搜索集群。
- 性质：窄分栏下工具栏自适应换行、`4` 个一级资产页签零裁切、搜索框与集群零水平溢出、sticky 吸顶生效且卡片维持 `>= 2` 列；`1100px` 仍为单行工具栏。
- 属性用例：`plugins/plugins/omnimux-assets/src/client/narrow-split-layout.e2e.test.js`
- 撤回后失败：暂时将 `plugins/plugins/omnimux-assets/src/client/styles.js` 的 `@container assets-stage` 回退为视口 `@media (max-width: 820px / 720px)` 后执行 `node --test plugins/plugins/omnimux-assets/src/client/narrow-split-layout.e2e.test.js`，`dark` 与 `light` 两条测试均在 `narrow-split-layout.e2e.test.js:139:12` 断言 `narrowToolbarWrapped` 失败（`false !== true`）。
- 恢复后通过：恢复 `@container assets-stage` 规则后执行同一命令，全部 `2/2` 用例通过（退出码 0）。

### P1 灵感社区窄分屏容器查询（工具栏自适应、下拉防裁切与单栏监控）

- 输入范围：在 `1600px` 视口、`dark` 与 `light` 双主题下分别渲染 `480px`（窄分栏）与 `1100px`（宽全屏）的 `.omnimux-inspiration-stage`（真实 `INSPIRATION_CSS` + `RIVAL_CSS` + `dsh-ui-kit` 编译样式）。
- 性质：窄分栏下工具栏自适应换行、页签零裁切、零水平溢出、骨架屏缩为 `2` 列且 `.omnimux-rival-layout` 收敛为单栏，同时保留工具栏 `overflow: visible` 使下拉菜单完整溢出不被裁切。
- 属性用例：`plugins/plugins/omnimux-inspiration/src/client/narrow-split-layout.e2e.test.js`
- 撤回后失败：暂时将 `plugins/plugins/omnimux-inspiration/src/client/styles.js` 与 `rival-styles.js` 的 `@container inspiration-stage` 回退为视口 `@media` 后执行 `node --test plugins/plugins/omnimux-inspiration/src/client/narrow-split-layout.e2e.test.js`，`dark` 与 `light` 两条均在 `narrow-split-layout.e2e.test.js:148:12` 断言 `narrowOverflowX` 失败（`true !== false`）。
- 恢复后通过：恢复全部 `@container inspiration-stage` 规则后执行同一命令，全部 `2/2` 用例通过（退出码 0）。

