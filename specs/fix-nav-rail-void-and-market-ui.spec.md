# 修复全屏业务页左侧 280px 空白带、首页全屏退出失效及「技能/专家」对比度与响应式栅格（Issue #487）

## 1. 问题定义与实测证据

在运行中的桌面端与本地预览页面中，「技能/专家」全屏业务页及导航切换链路存在两类真实缺陷：

### 1.1 P0 壳层导航与布局状态机缺陷

1. **业务全屏态左侧残留 280px 空白黑洞带**
   - 表现：左侧 `52px` 固定导航轨（`#omnimux-nav-rail`）已高亮「技能/专家」，次级会话栏已被 `data-omnimux-nav-view="business"` 隐藏为 `0px`，但右侧全屏面板仍被偏移到 `left: 332px`（`52 + 280`），中间露出 `280px` 宽的空白区域（若开启底部面板还会露出残角）。
   - 根因（两处叠加）：
     - **触发源（同帧双重 toggle 抵消）**：在全屏业务页点击固定轨「首页」时，`plugins/plugins/omnimux/src/client/nav-rail.js` `activateHomeView()` 先调用 `exitHostRightSidebarFullscreen(doc)`，同一同步 tick 内又调用 `ensureConversationVisible()` 再次调用 `exitHostRightSidebarFullscreen(doc)`。官方全屏模式按钮绑定的是翻转函数 `toggleFullscreen`，React 尚未提交首帧即收到两次点击导致 `true → false → true` 互相抵消，全屏未能退出；随后 `setSecondarySidebarCollapsed(doc, false)` 展开了次级栏并移除 `data-omnimux-left-collapsed`，最终形成「仍处于 `business` 全屏且隐藏 `.sidebarCol`，但 `--omnimux-sidebar-width` 保持 `280px`」的死锁态。
     - **结构不变量未对齐**：`nav-rail.js` 根据 `data-omnimux-nav-view="business"` 无条件隐藏次级栏，但 `sidebar-toggle-topbar.js`（`--omnimux-sidebar-width` 与全屏面板坐标规则）和 `rightbar-collapsed-fill.js` 只检查 `data-omnimux-left-collapsed`，未将 `data-omnimux-nav-view="business"` 等同处理；同时 `nav-rail.js` `syncAll()` 只在 `prevView !== state.view` 边缘触发收起，滞留在 `business` 态时无法自愈。
2. **全屏切 Tab 偶发撕出左侧 360px 对话列**
   - 表现：从「项目」全屏切至「技能/专家」后，面板仍带 `data-sidebar-right-panel="fullscreen"`，但 `data-omnimux-conversation-collapsed` 丢失，命中 `split-layout.js` 的 `WORKBENCH_SPLIT_MIN_CSS`（`max-width: min(100vw, var(--omnimux-workbench-split-max, 100vw))`），将全屏面板夹窄至 `1508px`，左侧露出一整列 `360px` 对话轨迹。
   - 根因：`WORKBENCH_SPLIT_MIN_CSS` 未排除 `[data-sidebar-right-panel="fullscreen"]`，且 `fullscreen-collapse-sync.js` 未监听自身属性在全屏期间被外部清掉的情况。
3. **从干净首页点击「技能/专家」落成分屏而非全屏**
   - 表现：在首页右栏关闭态点击固定轨「技能/专家」，结果停留在 `mode="push"` 分屏且左轨仍高亮「首页」。
   - 根因：`sidebar-controller.js` `openWorkbench()` 仅在 `resolved.needsNavigation` 为真时等待全屏按钮挂载，同会话内从右栏关闭态首开时跳过等待，`enterHostRightSidebarFullscreen()` 在控件尚未渲染完成时静默失手。

### 1.2 P1「技能/专家」页可读性与响应式问题

1. **亮/暗双主题文本对比度不达标**
   - `dsh-ui-kit` `SearchField` / `InputField` 的 placeholder 及 `omnimux-market` `.search-box > input::placeholder` 消费 `--dsw-alias-label-dimmed` / `--dsw-alias-label-caption`，在暗色背景下仅 `1.90:1`，亮色背景下仅 `1.26:1`；亮色模式下「场景分类」、分区标题及卡片分类标签同样低于 WCAG AA `4.5:1`（实测 `2.13:1`–`3.55:1`）。
2. **视口断点在 1440px 下制造 4+1 孤卡，卡片内部空洞大且简介截断**
   - `.cards-grid` 使用 `@media (max-width: 1440px)` 切为 4 列而非按 `.sh-mkt` 容器宽度响应，在常见 `1440×900` 桌面窗口将「热门精选」「新品上市」各 5 张卡片拆成 `4 + 1` 两行，第二行只挂 1 张孤卡。
   - `.omx-skill-card` 硬锁 `aspect-ratio: 3 / 2`，宽屏下简介与底栏间留出 ~29% 空白；同时 `火柴人视频导演` 简介长达 38 字，在 5 列与 4 列卡宽下持续触发 2 行省略号截断。
3. **分区标题字阶倒挂与「查看全部 >」误导滚动**
   - 「热门精选」「新品上市」「探索更多」内联写死 `fontSize: 11px`，小于旁边 `13px` 的数字计数 `26`；「新品上市」右侧 `查看全部 >` 点击后滚动到下方的「探索更多」而非展开更多新品，语义误导。

## 2. 修复方案设计

### 2.1 P0 壳层状态机与全屏几何修复（`plugins/plugins/omnimux`）

1. **`workbench/host-fullscreen.js`**：为 `exitHostRightSidebarFullscreen` 与 `enterHostRightSidebarFullscreen` 增加同帧幂等防重入守卫（按 `Document` 记录最近一次尚未提交的 `target: 'push' | 'fullscreen'` 与目标面板，在微任务或 DOM 状态翻转时自动释放），确保同 tick 内重复调用仅触发一次官方 `toggleFullscreen` 点击。
2. **`nav-rail.js`**：
   - `activateHomeView()` 在 `business` 分支仅通过 `ensureConversationVisible()` 统一执行一次全屏退出与会话恢复，移除前一行重复的 `exitHostRightSidebarFullscreen()` 调用。
   - `syncAll()` 补充同态自愈：只要 `state.view === 'business'` 且 `!isLeftSidebarCollapsed(doc)`，立即调用 `setSecondarySidebarCollapsed(doc, true)`。
3. **`sidebar-toggle-topbar.js`**：
   - `applyTopbarToggleCssVars()` 计算 `--omnimux-sidebar-width` 时将 `inBusinessView`（`navRailW > 0 && data-omnimux-nav-view === 'business'`）与 `layout.collapsed` 等同置为 `0`。
   - `RIGHTBAR_CHROME_STYLES` 补齐 `html[data-omnimux-nav-rail-active="1"][data-omnimux-nav-view="business"]` 下的全屏面板规则：`left: var(--omnimux-nav-rail-width, 52px) !important; width: calc(100vw - var(--omnimux-nav-rail-width, 52px)) !important; border-left: none !important;`，并保持 macOS 红绿灯安全区 `padding-left: 34px` 避让规则。
4. **`rightbar-collapsed-fill.js`**：`measureEnv()` 将 `inBusinessView` 视为 `leftCollapsed` 语义，并在 `MutationObserver` 的 `attributeFilter` 增加 `'data-omnimux-nav-view'`。
5. **`workbench/split-layout.js` & `workbench/fullscreen-collapse-sync.js`**：
   - `WORKBENCH_SPLIT_MIN_CSS` 选择器追加 `:not([data-sidebar-right-panel="fullscreen"])`，全屏面板绝不受分屏 `max-width` 夹窄。
   - `fullscreen-collapse-sync.js` 监听 `data-omnimux-conversation-collapsed`，若全屏态下被外部错误清除则自动补回。
6. **`workbench/sidebar-controller.js`**：`openWorkbench()` 在 `targetMode === WORKBENCH_FOCUS.gui` 且 `!isHostRightSidebarFullscreen(doc)` 时始终等待全屏控件就绪（有宿主外壳 DOM 时才等，离线单测立即放行）。

### 2.2 P1「技能/专家」可读性、容器响应式栅格与简介精简

1. **双主题对比度达标（≥ 4.5:1）**：
   - `packages/dsh-ui-kit/src/search/SearchField.module.css` 与 `Field/InputField.module.css`：将 `.input::placeholder` 亮色用 `var(--dsw-alias-label-secondary)`、暗色用 `var(--dsw-alias-label-tertiary)`。
   - `plugins/plugins/omnimux-market/src/client/css.js`（以及兄弟模块 `omnimux/src/client/session-guide/styles.js` 中的同类标题/分类徽章）：统一亮色 `var(--dsw-alias-label-secondary)`、暗色 `var(--dsw-alias-label-tertiary)` / `secondary`，同时保持 `.sh-plaza-body .sh-mkt { padding: 12px 20px 32px }` 与 `.search-box` 去边框规则契约不变。
2. **分区标题字阶与去误导按钮**：
   - `PlazaCardGrid.jsx`：用 `.omx-plaza-section-title`（`13px / 600`）替代内联 `11px` 样式，计数 `.regular-title-count` 收紧为 `12px`；移除点击后跳转「探索更多」的 `.see-all-btn`（`查看全部 >`），并同步检查 `SkillsPanel.jsx` 兄弟路径。
3. **容器查询响应式栅格与紧凑卡片**：
   - `.cards-grid, .featured-grid` 保持默认 5 列（`>= 1060px` 容器宽度覆盖 `1280px` / `1440px` / `1920px` 全屏桌面），基于 `.sh-mkt` 的 `@container (max-width: 1059px)` 将普通网格降为 3 列（`<=720px` 为 2 列、`<=460px` 为 1 列），并将置顶 5 卡分区（`.featured-section .cards-grid`）在 `< 1060px` 转为单行横向滚动轨道，彻底消除 `4+1` 与 `3+2` 孤卡。
   - `.omx-skill-card` 取消 `aspect-ratio: 3 / 2`，改为紧凑自适应高度 `min-height: 136px; height: 100%;`。
4. **超长简介精简**：
   - 将 `sk-omx-stickman-video-director` 简介精简至 24 字以内并同步 `catalog/index.json`、`catalog/preset-skills.json` 与 `featured-skills.json`（运行 `generate-featured-skills.mjs` 并校验 `--check` 与 `verify:skill-bilingual`）。

## 3. 验收标准

- **AC-1**：业务全屏页（「技能/专家」「项目」等）`left === 52px`、`width === calc(100vw - 52px)`，`--omnimux-sidebar-width === 0px`，在初始打开、切 Tab 与缩放视口下左侧零空白带。
- **AC-2**：全屏业务页点击固定轨「首页」仅触发 1 次全屏退出，回到 `home` 视图并展开次级会话栏。
- **AC-3**：从干净「首页」（右栏关闭）点击「技能/专家」稳定以 `fullscreen` 打开，左轨高亮切换至 `market`。
- **AC-4**：从「项目」全屏切至「技能/专家」不撕出 `360px` 对话列。
- **AC-5**：macOS 窗口态（`data-platform="darwin"`）下 `[data-dockkit-strip]` 保留红绿灯安全区避让。
- **AC-6**：亮/暗双主题下搜索占位文案、场景分类、分区标题与卡片分类对比度均 `>= 4.5:1`，分区标题字号 `13px >= 计数 12px`，无「查看全部 >」误导按钮。
- **AC-7**：`1280px` / `1440px` / `1920px` 桌面全屏下置顶分区保持 5 列满行零孤卡；`< 1060px` 分屏/窄屏下置顶分区保持单行横向滚动零孤卡，页面零横向溢出。
- **AC-8**：`火柴人视频导演` 简介在 5 列卡片中无 2 行省略号截断，卡片高度紧凑无多余垂直空白。

## 假设

- 假设「技能/专家」与「项目」全屏态共享同一组宿主机全屏面板与导航栏布局契约：`data-omnimux-nav-view="business"` 时次级会话栏固定隐藏，且全屏退出按钮绑定的 `toggleFullscreen` 在微任务窗口内仅需一次点击即可由全屏切回分屏。
- 假设将 `.cards-grid` 从 `@media (max-width: 1440px)` 迁移至基于 `.sh-mkt` 容器宽度的 `@container (max-width: 1059px)`，并把占位符/次级标签提升至 `--dsw-alias-label-secondary`（亮色）/ `--dsw-alias-label-tertiary`（暗色）后，既能在主流桌面全屏维持 5 列零孤卡，又不破坏 `stage-inset`、`dsw-tokens` 与 `skills-expert-overflow` 门禁。

## 证伪方式

- 在工作树单测与真实 Chromium DOM 探针中构造同帧双击 `exitHostRightSidebarFullscreen`、滞留 `business` 态、项目全屏切技能广场、同会话首开右栏及 960/1280/1440px 与亮/暗主题用例；执行临时回退核心修复代码后新测试必失败（双向证伪），恢复后全绿并完成端到端 Dev 验证。

## 旧标准变更

- `plugins/plugins/omnimux-market/tests/e2e/market-cards-5-columns.spec.js` :: `E2E-2 响应式阶梯衰减断点验证：平滑兼容不同尺寸视口`
  - 原断言：校验 `css.js` 使用基于视口宽度的 `@media (max-width: 1440px)` / `1100px` / `768px` / `480px` 逐级降为 4/3/2/1 列。
  - 变更理由：按视口 `1440px` 降为 4 列会导致「热门精选」与「新品上市」的 5 张置顶卡片折成 `4+1` 孤卡，且不能响应分屏容器宽度；改为基于 `.sh-mkt` 的 `@container (max-width: 1059px)` / `720px` / `460px` 断点，宽桌面全屏（含 `1440px`）保持 5 列满行，`<1060px` 时置顶分区走单行横向滚动消除孤卡。
  - 新期望证据：`E2E-2` 校验 `@container` 断点与置顶单行横滚声明，并在真实 Chromium 测量 `1440px` 5 列满行与 `960px` 零孤卡无横向溢出。

- `plugins/plugins/omnimux-market/tests/e2e/market-creatify-cards.spec.js` :: `css.js 确保网格布局为严格一行五个 (repeat(5, minmax(0, 1fr)))`
  - 原断言：正匹配 `.omx-skill-card { ... aspect-ratio:3 / 2 }`。
  - 变更理由：锁定 `3 / 2` 宽高比在宽屏卡片上留出 29% 垂直死白并造成视觉虚胖；改为紧凑自适应高度 `min-height: 136px; height: 100%;`。
  - 新期望证据：该用例更新为断言 `.omx-skill-card` 紧凑高度声明（`min-height:136px; height:100%`），并在真实 Chromium 中校验 `火柴人视频导演` 简介无截断。
