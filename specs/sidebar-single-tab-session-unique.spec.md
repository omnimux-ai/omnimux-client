# 全会话单页工作台标签唯一化与跨分栏浮窗复用（Issue #1575）

## 背景与目标

DSH 原生 `ui-sidebar-right` 对按 `kind` 打开的页面默认执行**窗格内去重**（`findPaneContentTab`），因此在右侧栏分栏或浮窗场景下，同一会话内再次从入口打开单页工作台插件（`multiple !== true`）时仍会创建第二个重复标签。后台排队恢复（`flushPendingNativeOpens`）与工作流画布直开路径（`activateProjectCanvas` / `clipMediaReturn`）同样缺少整会话复用检查。

本规格定义 P0 阶段 1/4 的最小收敛范围：在**不修改**只读上游子模块 `app/deepseek-harness/` 的前提下，完全通过插件层 `omnimux` 与 `omnimux-workflow` 实现单页工作台标签的全会话唯一复用与异常多副本自动收口。

## 范围与边界

- **纳入范围**：
  - `plugins/plugins/omnimux/src/client/workbench/sidebar-controller.js`：`findExistingNativeTabForDedupe` 支持对 `multiple !== true` 的单页工作台标签执行整会话查重，命中后调用 `sidebarRight.focus(matchedTabId, { reveal })` 并继续执行既有 `updateTab` 更新标题与元数据。
  - `plugins/plugins/omnimux/src/client/workbench/session-singleton.js`（新增）：提供 `isSessionSingletonKind` 与 `reconcileSessionSingletonTabs`，在检测到同一会话存在同 `kind` 单页副本数 ≥ 2 时保留当前激活项（或首个），关闭其余重复项；带防重入守卫与安全异常日志。
  - `plugins/plugins/omnimux/src/client/chrome.js`：在 `sidebarRight` 的 `mounted` 与 `openTabs` 订阅回调中触发 `reconcileSessionSingletonTabs`。
  - `plugins/plugins/omnimux/src/client/workbench/host-adapter.js`：`flushPendingNativeOpens` 打开单页标签前先查整会话是否已存在同 `kind` 标签，若存在改为聚焦与更新 overlay。
  - `plugins/plugins/omnimux-workflow/src/client/projects/projectCanvas.js` 与 `clipMediaReturn.js`：打开画布前检查整会话是否已有 `CANVAS_TAB_ID`，存在且支持 `focus` 时直接聚焦并更新元数据。
- **不在范围内**：
  - 不修改 `app/deepseek-harness/`。
  - 不改变 `multiple: true` 标签（例如 PR 2 改造前的剪辑页与 AI 应用页，以及任何第三方多开标签）的多开行为。
  - 不触碰 DSH 内置 `guide`、`text`、`files`、`browser`、`terminal`、`plan`、`subagentchat` 等类型。
  - 不涉及 `keepMounted` 默认值变更（由 Issue #1577 处理）或文件预览单槽策略（由 Issue #1578 处理）。

## 假设

如果对所有 `multiple !== true` 的 OmniMux 工作台标签在打开前、后台队列恢复时及画布直开时均改为整会话查重并聚焦复用，同时在 `openTabs` 变化后由带防重入守卫的收口器关闭异常多副本（严格排除 DSH 内置类型与 `multiple: true` 类型），那么在同一会话的分栏与浮窗操作下，任一单页工作台插件始终至多保持 1 个标签且不会误关内置标签或引发递归关闭循环。

## 证伪方式

在单元测试与浏览器端真实渲染验证中构造以下场景，任意一项失败即推翻本假设：
1. 分栏或浮窗中已存在 `omnimux-assets:library` 或 `omnimux-workflow:canvas` 时再次打开同一插件，若产生第 2 个标签、未聚焦既有标签或未更新标题/元数据，即判定失败。
2. `flushPendingNativeOpens` 恢复队列时目标会话已存在同 `kind` 单页标签，若仍调用 `sidebarRight.openTab` 新建副本，即判定失败。
3. 同一会话人为存在 2 个 `omnimux-assets:library` 且同时存在 2 个 `text`、2 个 `browser`、2 个 `omnimux-clip:studio`（`multiple: true`）时执行收口，若未保留激活项或误关任意 `text`/`browser`/`multiple: true` 标签，或触发递归关闭，即判定失败。
4. 通过 `activateProjectCanvas` 或 `clipMediaReturn` 在另一窗格已有画布时再次触发，若仍新建第 2 个画布标签，即判定失败。

## 开源对标与方案决策

- 决策级别：L2-Light
- 决策类型：architecture
- 决策边界：在不修改 `app/deepseek-harness/` 的前提下，将 OmniMux 单页工作台标签从「窗格内唯一」升级为「会话内唯一」，验收标准为跨分栏、跨浮窗复用率为 100%（0 新增副本）且零误关内置与多开标签。

### 对标 1：DSH 上游 `ui-sidebar-right` 页面去重契约

- 来源：`app/deepseek-harness/packages/client/ui-sidebar-right/src/client/stores.ts` 与 `service.ts`
- 固定版本：基准提交 `17239b245`
- 证据引用：`stores.ts` 的 `openContent`（`page = contentId === pageAddress(kind)` 时仅调用 `panePage(state, replaced?.id ?? paneId ?? activeDockPaneId(state), kind)`）及 `service.ts` 的 `focus(tabId, { reveal })`
- 证据等级：source-read
- 借鉴点：直接复用官方 `ctx.sidebarRight.focus(tabId, { reveal: true })` 与 `openTabs` 订阅源，利用官方原语完成跨窗格/跨浮窗聚焦与展开。
- 不采用及原因：不修改 `app/deepseek-harness/` 内的 `stores.ts` 去重范围，因为该子模块为只读上游依赖，且 DSH 内置 `guide`、`files` 允许每个分栏各自持有一页。
- 反面样本或已知限制：仅靠客户端插件监听 `openTabs` 收口无法阻止底层 `openTab` 瞬间产生一帧重复记录，因此同时在所有 OmniMux 打开入口（`openWorkbench`、`flushPendingNativeOpens`、`activateProjectCanvas`、`clipMediaReturn`）做前置复用，将收口器作为并发/持久化恢复的兜底防线。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（基于现状最小改动：仅改 `openWorkbench` 前置查重） | 改动文件最少 | 绕过 `openWorkbench` 的后台恢复队列、画布直开以及持久化恢复的双副本仍会产生重复标签 | 用户通过拖拽复制/刷新恢复或画布直开路径进入时仍出现双份画布或双份资产库 | 放弃 |
| 方案 B（前置查重覆盖全部 OmniMux 入口 + 带防重入守卫与白名单边界的会话收口器） | 同时覆盖主动打开、后台恢复、画布直开及存量重复恢复；不修改只读上游子模块 | 需要额外维护 `session-singleton.js` 并严格限定白名单（仅限 OmniMux 单页工作台） | 若收口器判定谓词过宽会误关 `text`/`browser`/`guide`，故须同时要求 `def.multiple !== true` 且属于 OmniMux 工作台类型，并配备双向证伪测试 | 采用 |

### 证伪条件与最小验证

- 推翻条件：前置查重或收口器导致任意 DSH 内置标签（`guide`/`text`/`files`/`browser`/`terminal`）或 `multiple: true` 插件标签被误关，或触发 `openTabs.subscribe` 无限递归，或无法在跨分栏/浮窗场景下聚焦复用既有标签。
- 最小实验：先编写 `session-singleton.test.js`、`native-dedupe-and-focus.test.js` 与 `projectCanvas` 复用单测验证双向证伪条件，再完成真实浏览器/worktree 验收并写入结构化 QA 证据。
- 原创与许可证声明：原创实现，复用仓内既有 `@omnimux/client-shared` 与 `ui-sidebar-right` 公开接口，未复制第三方代码或视觉资产。

## 回归验证

### 持久化重复副本延迟收口与注册表后到补跑

- 输入范围：当前挂载会话已从持久化存储恢复出 2 个同类型单页工作台标签（`omnimux-assets:library`），且 `sidebarRightTabs` 在视图 `adopt()` 之前或之后完成注册，`sidebarRight.close` 首次抛出 `no session surface is mounted`。
- 性质：视图尚未完成 `adopt()` 时不丢弃收口意图，待有界重试期间视图就绪后应关闭重复副本并保留当前激活项。
- 属性用例：`plugins/plugins/omnimux/src/client/workbench/session-singleton.test.js`
- 撤回后失败：在内存暂存并关闭 `retryForSeat` 有界重试分支后运行 `node --test plugins/plugins/omnimux/src/client/workbench/session-singleton.test.js`，断言退出码为 1，`retries persisted duplicate reconciliation after SEAT_UNMOUNTED resolves and respects late registry getter` 报 `AssertionError [ERR_ASSERTION]`（`deepStrictEqual` 失败，重复副本未被关闭）。
- 恢复后通过：恢复源码后同一命令全部通过，退出码为 0。

### 浮窗单页复用保持停靠栏收起与挂载重试

- 输入范围：真实 DSH 嵌套浮窗 DOM（`div[data-sidebar-right-session]` 下 `div[data-dockkit-host="float"] > section[data-dockkit-float][data-dockkit-content]` 与 `FloatLayer` 的 `[data-dockkit-float] [data-sidebar-right-tab]`），含跨会话同名 `tabId` 负对照；停靠栏处于收起态（`isExpanded() === false`），首次 `sidebarRight.focus()` 抛出 `no session surface is mounted` 且目标浮窗在重试时才挂载。
- 性质：`isTabInFloat` 在 `focus()` 重试成功后执行并按会话隔离，同会话浮窗复用不调用 `toggleExpanded()`，跨会话同名浮窗不得阻断当前会话停靠标签展开，且不劫持 DSH 内置 `guide`/`files`。
- 属性用例：`plugins/plugins/omnimux/src/client/workbench/native-dedupe-and-focus.test.js`
- 撤回后失败：在内存暂存并把 `FLOAT_TAB_SELECTOR` 撤回为旧复合选择器 `[data-dockkit-host="float"][data-dockkit-content]` 后运行 `node --test plugins/plugins/omnimux/src/client/workbench/native-dedupe-and-focus.test.js`，退出码为 1（真实嵌套 DOM 下未识别浮窗并误触发 `toggleExpanded()`）。
- 恢复后通过：恢复源码后同一命令全部通过，退出码为 0。

### 画布回流复用同步陈旧会话标识

- 输入范围：当前会话已挂载并激活目标画布标签（存在 `canvas.adapter`、`pageId` 与 `canvasWorkspaceId` 相同但 `canvasSessionId` 为旧会话标识），且画布位于浮窗。
- 性质：复用已有画布时不重复 `openTab`、浮窗态不强制展开停靠栏，且仍通过 `updateTab` 将 `canvasSessionId` 同步为当前会话。
- 属性用例：`plugins/plugins/omnimux-workflow/src/client/projects/clipMediaReturn.test.mjs`
- 撤回后失败：在内存暂存并移除 `current.tab?.meta?.canvasSessionId !== transfer.sessionId` 判定后运行 `node --import ./plugins/plugins/omnimux-workflow/test-setup.mjs --test plugins/plugins/omnimux-workflow/src/client/projects/clipMediaReturn.test.mjs`，断言退出码为 1，`clipMediaReturn refreshes stale canvasSessionId and leaves collapsed dock closed for floating canvas` 报 `AssertionError [ERR_ASSERTION]`（`strictEqual` 失败）。
- 恢复后通过：恢复源码后同一命令全部通过，退出码为 0。

### 画布持续拒绝挂载时快速失败提示

- 输入范围：当前已挂载会话（`mountedSessionOf === sessionId`）下点击创作页卡片，宿主 `openTab` / `focus` 连续抛出 `no session surface is mounted`。
- 性质：仅在单次 `Math.min(50, seatTimeoutMs)` 重试后快速返回失败，确保项目库页在 100ms 内展示可见错误横幅，避免长轮询拖慢失败反馈。
- 原回归：`plugins/plugins/omnimux-workflow/src/client/projects/projectLibraryPage.apps.test.mjs`
- 覆盖边界：原用例覆盖持续拒绝时错误横幅出现；本次已实跑确认恢复单次重试后 74/74 通过。
