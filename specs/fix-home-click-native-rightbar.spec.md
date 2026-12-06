# 修复右栏全屏插件页点击「首页」残留左侧空白区及状态失步（Issue #681）

## 1. 背景与现象

当用户在右侧边栏全屏插件页（如「技能/专家」「项目」「资产库」「灵感社区」或「更多」子页）打开的状态下点击最左侧 `52px` 固定导航轨「首页」图标时，次级会话栏会展开成约 `280px` 宽的空白毛玻璃空洞，而右侧全屏业务面板依然滞留在屏幕上无法关闭。

本次修复是渐进回归 DSH 原生三栏布局架构的第一阶段 P0 止血修复，全部基于宿主 DSH `0.2.3-alpha.2` `ctx.sidebarRight` 原生公开契约实现，不改动只读子模块 `app/deepseek-harness/`。

## 2. 根因分析

1. **DSH `SidebarRight` 全屏切换与面板收起语义分离且存在顺序约束**：
   - 宿主 `toggleFullscreen` 仅将 `mode` 从 `fullscreen` 切换为 `push`，绝不将 `expanded` 设为 `false`，且当 `isExpanded() === false` 时直接早退。
   - 宿主 `toggleExpanded` 仅翻转 `expanded`，不重置 `mode`。因此**必须先退出全屏（`mode: fullscreen → push`），再收起面板（`expanded: true → false`）**；若顺序颠倒，重开右栏时将残留 `fullscreen`。
2. **`commandTarget(document.activeElement)` 焦点陷落**：
   - 若点击模式切换按钮时焦点位于 `[data-sidebar-right-session]` 内但不在可见 docked `[data-dockkit-pane]` 中（如 `[data-dockkit-float]`、外层会话包装或隐藏 pane），DSH `commandTarget()` 会解析为 `'float'` 或 `undefined` 并放弃切换。将焦点先迁入 docked 模式切换按钮再点击即可稳定命中 `{ host: 'dock' }`。
3. **DSH Next 无 legacy store 时 `chat` 焦点切回未调用原生收起**：
   - `split-layout.js` `setWorkbenchFocus('chat')` 在 `attachedStore === null` 时只清插件折叠属性并返回 `false`，未调用 `ctx.sidebarRight.toggleExpanded()`。
   - `nav-rail.js` `activateHomeView()` 先于 `ensureConversationVisible()` 调了 `setWorkbenchFocus('chat')`（顺序反转），且 `ensureConversationVisible()` 对带有三栏记忆的会话跳过关闭右栏；兄弟路径 `tab-viewport-reconciler.js` 在跨会话切换至非三栏会话时也未先退出全屏再收起右栏。
4. **`homeExitTransitionUntil` 到期缺少自愈同步**：
   - 离开业务页时设置的 400ms 过渡抑制窗缺少到期定时器；若宿主侧退全屏与收起均未能提交，`400ms` 后没有再次触发 `syncAll()`，导致界面长期停留在 `view="business"` 与次级栏展开并存的空白空洞死锁。

## 3. 设计方案与兄弟路径排查

1. **`workbench/host-fullscreen.js`**：
   - 新增 `collapseHostRightSidebar(doc, deps)`：优先通过 `ctx.sidebarRight.isExpanded()` 与 `ctx.sidebarRight.toggleExpanded()` 幂等收起右栏（本已收起则返回 `false`，不误翻转）；在同帧微任务内防重入，避免 `true → false → true` 抵消；仅当原生接口缺失或异常时退回展开面板内的 `button[data-sidebar-right-toggle]`。
   - 新增 `ensureDockedModeButtonFocused(doc, button)`：在 `exitHostRightSidebarFullscreen` 与 `enterHostRightSidebarFullscreen` 点击前检查并纠正 `[data-sidebar-right-session]` 内的陷落焦点，规避 `commandTarget()` 返回 `'float'` 或 `undefined`。
   - `exitHostRightSidebarFullscreen` 支持 `deps.allowFallback` 开关，防止 `setWorkbenchFocus('chat')` 降级误调 `setFocus('split')`。
2. **`workbench/split-layout.js`**：
   - `setWorkbenchFocus('chat')` 在无 legacy store 时先检测并退出宿主全屏（`allowFallback: false`），再调用 `collapseHostRightSidebar(doc)` 真正收起原生右栏，一并覆盖 `closeWorkbenchPanel()` 与关闭最后一个页签的 `closeWorkbenchTab()`。
3. **`workbench/ensure-conversation-visible.js`**：
   - 保持先退出全屏再切回会话；新增 `forceCloseRightSidebar` 选项并补全通过原生 `collapseHostRightSidebar(doc)` 收起右栏的闭环；同时仅在显式 `forceCloseRightSidebar: true` 或退出全屏时传入 `collapseNativeRightbar: true` 收起原生右栏，避免 `conversation-box.js` 在捕获阶段切换会话或新建会话时误关原会话的原生 `push` 面板（如 `omnimux-bots:inspector`、`Files`）。
4. **`workbench/tab-viewport-reconciler.js`**：
   - 跨会话切入无三栏记忆的全屏会话时，先调用 `exitHostRightSidebarFullscreen(doc, { allowFallback: false })` 再执行 `closePanel()` / `setFocus('chat')`；在右侧栏关闭态早退时同步更新 `lastSessionId` 防止残留旧会话身份，且跨会话分支仅处理全屏串屏，不误关各会话独立保存的 `push` 原生面板（修复 `Desktop Golden E2E` 中 `04-bots-m1` / `07-bots-m4` 刚点开 `Bot 详情` 即被调和器关闭的问题）。
5. **`nav-rail.js`**：
   - `activateHomeView()` 移除前置 `setWorkbenchFocus('chat')`，统一经 `ensureConversationVisible(..., { sessionId, forceCloseRightSidebar: true })` 按序退全屏并收起原生右栏（保留 `HOME_SCOPED_MAIN_PANELS` 行为）。
   - 为 `markHomeExitTransition(doc)` 绑定 `HOME_EXIT_TRANSITION_MS + 20` 到期自愈定时器（并在 `clearHomeExitTransition` 及卸载清理时回收），超时仍停留 `business` 时自动重跑 `syncAll()` 恢复折叠态。

## 4. 假设与证伪方式

- 假设：严格保持「先 `exitHostRightSidebarFullscreen` 切为 `push`，再经 `ctx.sidebarRight.toggleExpanded()` 收起右栏」与「点击前确保焦点处于可见 docked pane」以及「`homeExitTransitionUntil` 到期自愈重算」后，可在 DSH `0.2.3-alpha.2` 原生 `SidebarRight` 与 `AppFrame` 契约下避免点首页导致的 280px 空白区与卡死面板。
- 证伪方式：在隔离工作树使用忠实建模 DSH `0.2.3-alpha.2` `SidebarRight` 状态机与 `commandTarget` 的 `fast-check` 属性用例，分别仅撤回各模块核心修复并执行同一测试命令，验证必定触发对应业务断言失败；恢复后重跑全量 `omnimux` 单测、真实 headless Chromium `nav-rail.e2e.test.js` 及静态门禁全绿。

## 5. 验收标准

- 点击「首页」时无论当前业务会话是否曾记录三栏记忆、或焦点是否陷落在浮动/包装/非 docked 元素中，均严格先退出全屏（`mode === 'push'`）再收起原生右栏（`isExpanded() === false`），同时展开次级会话栏且将左轨高亮与视图切换为 `home`。
- `setWorkbenchFocus('chat')`、`closeWorkbenchPanel()`、`ensureConversationVisible({ newSession: true })` 及 `tab-viewport-reconciler` 跨会话切回均遵循同样的先退全屏再收起不变量且幂等不反弹。
- 若宿主退全屏与右栏收起同时失败，`420ms` 后自动触发自愈同步收起次级栏，不滞留永久空白区，卸载清理无定时器泄漏。

## 回归验证

### 原生 `ctx.sidebarRight` 收起与焦点陷落规避

- 输入范围：`fast-check` 生成的焦点位置（`'float' | 'session-wrapper' | 'hidden-pane' | 'docked-pane' | 'nav-rail'`）与模式切换方向（`'exit' | 'enter'`），以及 `initialExpanded × repeatCount(1..4) × hasNativeToggle × hasDomToggle × panelOpen` 组合。
- 性质：点击模式按钮时焦点始终迁入可见 docked 控件使 `commandTarget` 解析为 `{ host: 'dock' }` 并完成模式切换；`collapseHostRightSidebar` 仅在已展开时幂等调用 1 次 `toggleExpanded`。
- 属性用例：`plugins/plugins/omnimux/src/client/workbench/host-fullscreen.test.js`
- 撤回后失败：撤回 `ensureDockedModeButtonFocused(doc, button)` 调用点后运行 `node --test plugins/plugins/omnimux/src/client/workbench/host-fullscreen.test.js`，seed `682` 反例 `["float","exit"]` 报错 `AssertionError: float 场景下 commandTarget 必须落到 docked pane`（actual `{ host: 'float' }`, expected `{ host: 'dock' }`）。
- 恢复后通过：同一命令与 seed 全部 24 项通过（pass 24, fail 0, exit 0）。

### 无 legacy store 场景 `ensureConversationVisible` 与 `setWorkbenchFocus('chat')` 先退全屏再收起右栏

- 输入范围：真实 DSH `SidebarRight` 状态机下，`apiVariant`（`'real-workbench' | 'minimal-api' | 'undefined-api'`）、`hadThreeColumn`（`boolean`）与 `triggerKind`（`'force-home' | 'new-session'`）的组合，含无 legacy store 直接调用 `setWorkbenchFocus('chat')` 与 `closeWorkbenchPanel()`。
- 性质：始终严格按 `['mode:push', 'expanded:false']` 顺序完成退全屏与原生收起，终态为 `{ expanded: false, mode: 'push' }`，同帧重入幂等不翻转。
- 属性用例：`plugins/plugins/omnimux/src/client/workbench/ensure-conversation-visible.test.js`
- 撤回后失败：撤回 `split-layout.js` 与 `ensure-conversation-visible.js` 核心修复后运行 `node --test plugins/plugins/omnimux/src/client/workbench/ensure-conversation-visible.test.js`，seed `683` 反例 `["real-workbench",false,"force-home"]` 报错 `AssertionError: 必须通过原生 API 收起右栏`（actual `undefined`, expected `true`），且 `setWorkbenchFocus(chat)` 用例报错 `false !== true`。
- 恢复后通过：同一命令与 seed 全部 12 项通过（pass 12, fail 0, exit 0）。

### 跨会话切入无三栏记忆会话的顺序不变量（兄弟路径）

- 输入范围：会话 A 处于 `fullscreen` 且 `expanded: true` 时切换至无三栏记忆的会话 B，`closePanel` / `setFocus('chat')` 经 `setWorkbenchFocus('chat', null, { doc })` 驱动真实 DSH `SidebarRight`。
- 性质：跨会话清理右栏必须先触发 `'exit-fullscreen'` 使 `mode === 'push'`，再触发 `'toggle-expanded:false'`，绝不在收起后再尝试退出全屏。
- 属性用例：`plugins/plugins/omnimux/src/client/workbench/tab-viewport-reconciler.test.js`
- 撤回后失败：撤回 `tab-viewport-reconciler.js` 与 `split-layout.js` 修复后运行 `node --test plugins/plugins/omnimux/src/client/workbench/tab-viewport-reconciler.test.js`，报错 `AssertionError: Expected values to be strictly equal: + 'fullscreen' - 'push'`。
- 恢复后通过：同一命令全部 14 项通过（pass 14, fail 0, exit 0）。

### 跨会话与捕获阶段点击不误关原生 `push` 分栏面板（`Bot 详情` / `Files`）

- 输入范围：会话 A 打开 `omnimux-bots:inspector`（`mode: 'push'`, `expanded: true`）→ 切至面板关闭的会话 B → 手动点开会话 B 的 `Bot 详情`，以及直接跨会话 `push` 切换和 `conversation-box` 捕获阶段触发 `{ newSession: true }` / `{ sessionId: 'other-sess', newSession: false }`。
- 性质：非全屏 `push` 面板不得因未刷新的 `lastSessionId` 或捕获阶段切会话被调 `toggleExpanded()` 误关，仅从首页传入 `forceCloseRightSidebar: true` 时显式收起。
- 属性用例：`plugins/plugins/omnimux/src/client/workbench/tab-viewport-reconciler.test.js`
- 撤回后失败：回退 `tab-viewport-reconciler.js`、`split-layout.js` 与 `ensure-conversation-visible.js` 的 `push` 保护修复后运行 `node --test plugins/plugins/omnimux/src/client/workbench/tab-viewport-reconciler.test.js plugins/plugins/omnimux/src/client/workbench/ensure-conversation-visible.test.js`，`tab-viewport-reconciler.test.js` 报错 `AssertionError: 收起态已更新 lastSessionId，打开 push 面板后不得调用 toggleExpanded 误关`（`1 !== 0`），`ensure-conversation-visible.test.js` 报错 `AssertionError: Expected values to be strictly equal: true !== false`。
- 恢复后通过：两文件分别以 `pass 14, fail 0` 与 `pass 12, fail 0` 全部通过（exit 0）。

### 固定轨点击「首页」完整状态收敛与 400ms 过渡到期自愈

- 输入范围：`fast-check` 生成的 4 类业务页签、是否记录三栏记忆、`focusLocation`（`'float' | 'session-wrapper' | 'docked-pane' | 'nav-rail'`）、连点次数 `1..3` 与 `railDelay`（`0 | 8ms`），以及宿主拒绝关闭右栏的失败场景。
- 性质：点「首页」严格按 `['mode:push', 'expanded:false']` 收敛至 `view='home'` 且次级会话栏展开幂等；若宿主拒绝关闭导致仍停留 `business`，400ms 过渡到期自动自愈重折次级栏。
- 属性用例：`plugins/plugins/omnimux/src/client/nav-rail.test.js`
- 撤回后失败：撤回 `nav-rail.js`、`split-layout.js` 与 `ensure-conversation-visible.js` 修复后运行 `node --test plugins/plugins/omnimux/src/client/nav-rail.test.js`，seed `681` 反例 `["omnimux-market:plaza",false,"float",1,0]` 报错 `AssertionError: 必须先退出全屏再收起右栏，且多次点首页保持幂等`（actual `['mode:push']`, expected `['mode:push', 'expanded:false']`），且到期自愈用例报错 `400ms 到期后必须自愈折叠，绝不永久滞留 280px 空洞`（`false !== true`）。
- 恢复后通过：同一命令与 seed 全部 28 项通过（pass 28, fail 0, exit 0）。
