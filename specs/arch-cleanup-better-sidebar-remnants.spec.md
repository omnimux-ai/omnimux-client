# 清理已退役 `dsh-better-sidebar` 残留（Issue #1344）

## 背景
PR #1201 / #1207 / #1210 / #1221 / #1226 已退役 `dsh-better-sidebar` 并完成向原生 `ui-sidebar-right` 的迁移，但多处源码与文档仍残留空转宽度回路、旧 5 参调用垫片、空函数、`[data-dsh-panel-host]` 死选择器、未传入的 `stage`/`store` 属性及过期开发指南。

## 假设
- H1：`omnimux-workflow` 中 `CanvasTab` 不再收到 `store`，`applyProjectCanvasRatio` 回路与 `dsh-sidebar:v1` 宽度存储/计算辅助函数已无生产调用；保留 `CANVAS_SENTINEL_PATH` 与 `newProject.js` `dismissProductStage` 后，原生画布打开与去重行为不变。
- H2：`clampSplitPanelWidth` 与空函数 `resetWorkbenchWidthMemory` 零生产调用；`isAssetHubActive`、`firstStateTabId` 与 `splitConversationMinApplies` 仍被 `split-layout.js`、`split-min-chrome.js` 及 `omnimux-assets` 消费，本次保留不动。
- H3：`setWorkbenchFocus` 的全部 5 参调用迁为 4 参后，移除 `isLegacyFiveArg` 兼容分支不影响分栏/全屏/对话模式切换。
- H4：`[data-dsh-panel-host]` 在宿主与桌面壳已无发射源；删除对应 CSS 死规则与过时注释/测试标题，并更新中英文插件开发指南示例至 `registerNativeWorkbenchTab`，保留负向回归测试与退役校验守卫。

## 证伪方式
- 全仓 `rg` 复核已删符号无残留生产或测试引用。
- 运行 `omnimux`、`omnimux-workflow`、`@omnimux/client-shared`、`omnimux-assets`、`omnimux-inspiration`、`omnimux-tiktok-selection`、`omnimux-market` 单元测试全部通过。
- 运行 `corepack pnpm --dir plugins run build:all` 与 `corepack pnpm prepush:check` 退出码为 0。

## 免调研声明
L1 死代码清理与文档示例同步，目标与边界由 Issue #1344 及当前分支引用核查直接确定，不涉及新选型、架构变更或公共契约变更。

## 明确保留
- `CANVAS_SENTINEL_PATH`（`omnimux-workflow/src/client/projects/projectCanvas.js`）：原生 `sidebarRight.openTab` 仍用于画布 tab 去重与标识。
- `newProject.js` `dismissProductStage`：DOM 清理兜底逻辑。
- `isAssetHubActive`、`firstStateTabId`、`splitConversationMinApplies`（`omnimux/src/client/workbench/geometry.js`）：仍被 `split-layout.js`、`split-min-chrome.js` 与 `omnimux-assets` 消费。
- `workbench.test.js` 中的 `[data-dsh-panel-host]` 负向回归断言，以及桌面端退役守卫。

## 旧标准变更
- `plugins/plugins/omnimux-workflow/src/client/projects/projectCanvas.test.mjs` :: `collectTabs walks split trees`
  - 原断言：校验旧 `dsh-better-sidebar` split 树遍历辅助函数 `collectTabs`。
  - 必须改的理由：生产已迁至原生 `ui-sidebar-right`，`collectTabs` 零生产调用并已删除。
  - 新期望证据：原生 `openTabs` 读面与其余 `projectCanvas.test.mjs` 用例通过。
- `plugins/plugins/omnimux-workflow/src/client/projects/projectCanvas.test.mjs` :: `isSeedFilesTab only matches path-less editor tabs`
  - 原断言：校验旧空 Files 种子判定函数 `isSeedFilesTab`。
  - 必须改的理由：`isSeedFilesTab` 零生产调用并已删除。
  - 新期望证据：`projectCanvas.test.mjs` 其余用例通过。
- `plugins/plugins/omnimux-workflow/src/client/projects/projectCanvas.test.mjs` :: `projectCanvasWidthPx uses conversation+sidebar, not the full window`
  - 原断言：校验 `PROJECT_CANVAS_RATIO`、`projectCanvasWidthPx` 与 `legacyProjectCanvasWidthPx`。
  - 必须改的理由：旧 `dsh-better-sidebar` 画布比例计算链路已无生产消费并已删除。
  - 新期望证据：分栏几何由 `omnimux/src/client/workbench/split-layout.js` 单测覆盖。
- `plugins/plugins/omnimux-workflow/src/client/projects/projectCanvas.test.mjs` :: `projectCanvasWidthPx leftover overlay is not the usable width`
  - 原断言：校验 `officialSessionSidebarWidth` 与 `projectCanvasWidthPx`。
  - 必须改的理由：已删除 `projectCanvas.js` 内旧画布宽度计算函数。
  - 新期望证据：`omnimux` 侧 `officialSessionSidebarWidth` 仍由 `workbench.test.js` 与 `rightbar-splitter-drag.test.js` 覆盖。
- `plugins/plugins/omnimux-workflow/src/client/projects/projectCanvas.test.mjs` :: `factorySidebarWidthPx matches better-sidebar 35% default`
  - 原断言：校验 `factorySidebarWidthPx` 默认 35% 宽度。
  - 必须改的理由：旧 `dsh-better-sidebar` 工厂宽度常量与函数已删除。
  - 新期望证据：`omnimux-workflow` 全量测试通过。
- `plugins/plugins/omnimux-workflow/src/client/projects/projectCanvas.test.mjs` :: `shouldApplyProjectCanvasRatio writes factory 35% but skips a dragged width`
  - 原断言：校验 `shouldApplyProjectCanvasRatio` 匹配旧 35%/70% 磁铁宽。
  - 必须改的理由：旧宽度写入回路已删除。
  - 新期望证据：`omnimux-workflow` 全量测试通过。
- `plugins/plugins/omnimux-workflow/src/client/projects/projectCanvas.test.mjs` :: `shouldApplyProjectCanvasRatio writes leftover 70% sessions (not a user drag)`
  - 原断言：校验 `shouldApplyProjectCanvasRatio` 处理旧 70% 会话宽度。
  - 必须改的理由：旧宽度写入回路已删除。
  - 新期望证据：`omnimux-workflow` 全量测试通过。
- `plugins/plugins/omnimux-workflow/src/client/projects/projectCanvas.test.mjs` :: `shouldApplyProjectCanvasRatio writes leftover crush, still skips a real drag`
  - 原断言：校验 `shouldApplyProjectCanvasRatio` 处理旧挤压宽度。
  - 必须改的理由：旧宽度写入回路已删除。
  - 新期望证据：`omnimux-workflow` 全量测试通过。
- `plugins/plugins/omnimux-workflow/src/client/projects/projectCanvas.test.mjs` :: `shouldApplyProjectCanvasRatio writes leftover ~50% 1:1, still skips a real drag`
  - 原断言：校验 `leftoverHalfSidebarWidthPx` 与 `shouldApplyProjectCanvasRatio`。
  - 必须改的理由：旧宽度写入回路已删除。
  - 新期望证据：`omnimux-workflow` 全量测试通过。
- `plugins/plugins/omnimux-workflow/src/client/projects/projectCanvas.test.mjs` :: `applyProjectCanvasRatio reduces live store width for the current session`
  - 原断言：校验 `applyProjectCanvasRatio` 调用 `store.reduce`。
  - 必须改的理由：`CanvasTab` 不再收到 `store`，该函数已删除。
  - 新期望证据：`omnimux-workflow` 全量测试通过。
- `plugins/plugins/omnimux-workflow/src/client/projects/projectCanvas.test.mjs` :: `applyProjectCanvasRatio writes 580 over leftover crush 811`
  - 原断言：校验 `applyProjectCanvasRatio` 覆盖旧 811px 宽度。
  - 必须改的理由：旧宽度写入回路已删除。
  - 新期望证据：`omnimux-workflow` 全量测试通过。
- `plugins/plugins/omnimux-workflow/src/client/projects/projectCanvas.test.mjs` :: `applyProjectCanvasRatio waits when the conversation column is not measured yet`
  - 原断言：校验 `applyProjectCanvasRatio` 在对话列未测量时返回 `undefined`。
  - 必须改的理由：旧宽度写入回路已删除。
  - 新期望证据：`omnimux-workflow` 全量测试通过。
- `plugins/plugins/omnimux-workflow/src/client/projects/projectCanvas.test.mjs` :: `applyProjectCanvasRatio waits when the open panel has not squeezed conversation yet`
  - 原断言：校验 `applyProjectCanvasRatio` 在面板未挤压时等待。
  - 必须改的理由：旧宽度写入回路已删除。
  - 新期望证据：`omnimux-workflow` 全量测试通过。
- `plugins/plugins/omnimux-workflow/src/client/projects/projectCanvas.test.mjs` :: `applyProjectCanvasRatio waits until live store.reduce is available`
  - 原断言：校验 `applyProjectCanvasRatio` 等待 `store.reduce`。
  - 必须改的理由：旧宽度写入回路已删除。
  - 新期望证据：`omnimux-workflow` 全量测试通过。
- `plugins/plugins/omnimux-workflow/src/client/projects/projectCanvas.test.mjs` :: `applyProjectCanvasRatio waits when live is already legacy 70% but store.reduce is missing`
  - 原断言：校验 `applyProjectCanvasRatio` 在缺失 `store.reduce` 时返回 `undefined`。
  - 必须改的理由：旧宽度写入回路已删除。
  - 新期望证据：`omnimux-workflow` 全量测试通过。
- `plugins/plugins/omnimux-workflow/src/client/projects/projectCanvas.test.mjs` :: `applyProjectCanvasRatio writes adaptive canvas width when official rail is collapsed leftover 1:1`
  - 原断言：校验 `applyProjectCanvasRatio` 在折叠态写入宽度。
  - 必须改的理由：旧宽度写入回路已删除。
  - 新期望证据：`omnimux-workflow` 全量测试通过。
- `plugins/plugins/omnimux-workflow/src/client/projects/projectCanvas.test.mjs` :: `applyProjectCanvasRatio still skips a real user drag`
  - 原断言：校验 `applyProjectCanvasRatio` 跳过用户手动拖拽宽度。
  - 必须改的理由：旧宽度写入回路已删除。
  - 新期望证据：`omnimux-workflow` 全量测试通过。
- `plugins/plugins/omnimux-workflow/src/client/projects/projectCanvas.test.mjs` :: `applyProjectCanvasRatio skips while workbench focus is gui or chat`
  - 原断言：校验 `applyProjectCanvasRatio` 在 `gui`/`chat` 模式下跳过。
  - 必须改的理由：旧宽度写入回路已删除。
  - 新期望证据：`omnimux-workflow` 全量测试通过。
- `plugins/plugins/omnimux/src/client/workbench.test.js` :: `clampSplitPanelWidth keeps a visible conversation at 360px including Files`
  - 原断言：直接调用零生产引用的 `clampSplitPanelWidth` 校验 560px/920px。
  - 必须改的理由：`clampSplitPanelWidth` 已删除。
  - 新期望证据：同用例位置改为直接断言 `splitConversationMinApplies`（`true`/`false`）与 `workbenchSplitMaxPanelPx`（`560`）。
- `plugins/plugins/omnimux/src/client/workbench/split-layout-modules.test.js` :: `preserves 1:1 export parity and re-export identity across split modules`
  - 原断言：导出列表含空函数 `resetWorkbenchWidthMemory` 并校验 re-export 恒等。
  - 必须改的理由：`resetWorkbenchWidthMemory` 为空函数且已移除。
  - 新期望证据：导出列表移除该项后，其余全部导出恒等断言继续通过。
- `plugins/plugins/omnimux/src/client/workbench/native-dual-stack.test.js` :: `opens natively registered tabs via sidebarRight without calling betterSidebar`
  - 原断言：向 `bind()` 传递已无接收方的 `betterSidebar` 假桩并断言 `legacyCalls === 0`。
  - 必须改的理由：`host-adapter.js` 与 `workbench.js` 已不接受 `betterSidebar` 依赖。
  - 新期望证据：重命名为 `opens natively registered tabs via sidebarRight` 并保留原生 `openTab`/打开/关闭断言。
- `plugins/plugins/omnimux/src/client/workbench/native-dual-stack.test.js` :: `prefers native tab when registered asynchronously even while betterSidebar is mounted`
  - 原断言：向 `bind()` 传递已无接收方的 `betterSidebar` 假桩并断言 `legacyCalls === 0`。
  - 必须改的理由：`host-adapter.js` 与 `workbench.js` 已不接受 `betterSidebar` 依赖。
  - 新期望证据：重命名为 `prefers native tab when registered asynchronously` 并保留异步注册后原生打开断言。
- `plugins/plugins/omnimux/src/client/workbench/native-dual-stack.test.js` :: `switches chat/gui/split focus natively without attached better-sidebar store or recursion`
  - 原断言：以遗留 `setWorkbenchFocus(mode, null)` 调用方式断言模式切换。
  - 必须改的理由：`setWorkbenchFocus` 已移除 5 参旧签名兼容分支。
  - 新期望证据：改为 `setWorkbenchFocus(mode)` 并保留全部模式切换断言。
- `plugins/plugins/omnimux/src/client/workbench/ensure-conversation-visible.test.js` :: `无 legacy store 时 setWorkbenchFocus(chat) 与 closeWorkbenchPanel 通过原生 ctx.sidebarRight 收起右侧栏`
  - 原断言：以遗留 `setWorkbenchFocus('chat', null, { doc })` 5 参占位调用。
  - 必须改的理由：`setWorkbenchFocus` 已移除 5 参旧签名兼容分支。
  - 新期望证据：改为 `setWorkbenchFocus('chat', { doc })` 并保留全部断言。
- `plugins/plugins/omnimux/src/client/workbench/tab-viewport-reconciler.test.js` :: `跨会话切到无三栏记忆会话：调和器先退出全屏再调用原生 toggleExpanded 收起右栏`
  - 原断言：以遗留 `setWorkbenchFocus(mode, null, { doc })` 5 参占位调用。
  - 必须改的理由：`setWorkbenchFocus` 已移除 5 参旧签名兼容分支。
  - 新期望证据：改为 `setWorkbenchFocus(mode, { doc })` 并保留全部断言。
- `plugins/plugins/omnimux/src/client/workbench/tab-viewport-reconciler.test.js` :: `E2E 回归（04-bots-m1 / 07-bots-m4）：经收起会话切到新会话后再点开 push 原生面板（如 Bot 详情）不得被旧会话身份误关`
  - 原断言：以遗留 `setWorkbenchFocus(mode, null, { doc })` 5 参占位调用。
  - 必须改的理由：`setWorkbenchFocus` 已移除 5 参旧签名兼容分支。
  - 新期望证据：改为 `setWorkbenchFocus(mode, { doc })` 并保留全部断言。
- `plugins/plugins/omnimux/src/client/workbench/native-dedupe-and-focus.test.js` :: `falls back to currentSessionId() when setWorkbenchFocus runs in native-only mode`
  - 原断言：以遗留 `setWorkbenchFocus('gui', null)` 占位调用。
  - 必须改的理由：`setWorkbenchFocus` 已移除 5 参旧签名兼容分支。
  - 新期望证据：改为 `setWorkbenchFocus('gui')` 并保留全部断言。
- `plugins/plugins/omnimux-market/src/client/workbench-seat.test.js` :: `client apply registers plaza tab on betterSidebar`
  - 原断言：用例标题仍写 `betterSidebar`。
  - 必须改的理由：`dsh-better-sidebar` 已退役，断言实际检查原生 tab 注册。
  - 新期望证据：重命名为 `client apply registers plaza tab on native sidebarRightTabs` 并保留全部断言。
