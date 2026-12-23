# clip_open 会话交接与折叠重开修复

追踪 Issue：#1137

## 背景与根因

1. **右侧栏折叠且页签已存在时重开失败**
   `openWorkbench` 在 `preserveLayout: true` 分支提前返回，未展开处于折叠态的 `sidebarRight`。`dsh-better-sidebar` 按 `dedupeKey` 聚焦已有页签而不调用 `sidebarRight.openTab`，DSH 的 `planFocusTab` 不会展开折叠栏，导致 `clip_open` 等待租约超时。
2. **当前活动会话显式 `presentation: 'background'` 抢占焦点**
   `live-channel.js` 的 `openQueued` 在活动会话仍调用 `sidebar.openTab({ ..., reveal: false }, { sessionId })`，`dsh-better-sidebar` 对在屏会话新建页签会忽略 `reveal: false` 并立即展开聚焦。
3. **打开过程中切换会话导致 `EDITOR_NOT_VISIBLE`**
   - `chrome.js` 在 `sidebarRight.mounted` 变化时未立即调用 `window.__omnimuxHubEvents?.pushViewport?.()`，宿主在心跳间隔内仍持有旧会话视口。
   - `command-broker.js` 的 `refresh(record)` 在 `opening` 态检测到视口切换时直接以 `EDITOR_NOT_VISIBLE` 失败，未将未绑定 `windowInstanceId` 的请求降级为 `queuePendingOpen`。

## 修复范围

- `plugins/plugins/omnimux/src/client/workbench/sidebar-controller.js`：在 `openWorkbench` 打开页签成功后、`preserveLayout` 提前返回前，若 `opts.reveal !== false` 且 `sidebarRight.isExpanded() === false`，调用 `sidebarRight.toggleExpanded()` 展开右栏。
- `plugins/plugins/omnimux-clip/src/client/live/live-channel.js`：抽取有界（64）的 `rememberHandledQueuedOpen(requestId)`，仅在 `wb.open` 未返回 `false` 时记录；`openQueued` 在活动会话可见前台路径交由 `open()` 负责记录（避免失败后污染 `requestId`），在活动会话隐藏前台路径通过有界 `deferredVisibleOpens` 延后至恢复可见或切离会话时冲刷（不丢弃 `canvas` 或 `standalone`）；在后台或非活动会话路径持久化 `rememberStudioProject` / `rememberQueuedStudioProject` 并仅在 `!isActiveSession` 时调用 `sidebar.openTab` 和 `targetStage.openFromCanvas`。
- `plugins/plugins/omnimux/src/client/chrome.js`：在 `sidebarRight.mounted.subscribe` 回调中即时触发 `window.__omnimuxHubEvents?.pushViewport?.()`。
- `plugins/plugins/omnimux-clip/src/live/command-broker.js`：在 `open()` 中记录 `explicitWindow` 与 `openOptions`；`refresh()` 遇到 `opening` 态会话切换且非显式 `windowInstanceId` 时，调用 `queuePendingOpen` 降级为 `status: 'queued'`，显式绑定窗口仍保持 `EDITOR_NOT_VISIBLE`。

## 兄弟路径排查

- `preserveLayout: true` 调用方：除 `omnimux-clip` 的 `live-channel.js` 外，还有：
  - `plugins/plugins/omnimux/src/client/events-client.js:99`（RPC 打开路径，未传 `reveal`，可自动展开折叠右栏）；
  - `plugins/plugins/omnimux-clip/src/client/live/media-handoff.js:39`（`returnToStudio`，已受 `surface?.panelOpen` 守卫，仅在已展开态触发）；
  - `plugins/plugins/omnimux-assets/src/client/recipe-batch-helpers.js:216`（`openClipProjectInWorkbench`，打开 `omnimux-clip:studio` 时无 `isExpanded()` 守卫，修复后同样会在右栏折叠时自动展开）。
- `mounted.subscribe` 调用方：仅 `chrome.js` 与 `host-adapter.js` 的等待函数，只有 `chrome.js` 负责监听会话切换同步外部状态。
- `openQueued` 兄弟分支：`standalone` 与 `canvas` 两个分支均已收口为仅在 `!isActiveSession` 时调用 `sidebar.openTab` 与 `targetStage.openFromCanvas`。

## 回归验证

### 折叠右栏重开已有工作台页签

- 输入范围：`sidebarRight` 处于折叠态且快照中已存在 `omnimux-clip:studio` 或 `omnimux-workflow:canvas` 页签，以及已展开态和显式 `reveal: false` 边界。
- 性质：`openWorkbench` 在 `preserveLayout: true` 且 `reveal !== false` 时将折叠右栏展开一次；已展开或显式 `reveal: false` 时不调用 `toggleExpanded()`。
- 属性用例：`plugins/plugins/omnimux/src/client/workbench.test.js`
- 撤回后失败：撤回 `sidebar-controller.js` 后运行 `node --test --test-name-pattern=#1137 plugins/plugins/omnimux/src/client/workbench.test.js`，退出码 1，`AssertionError [ERR_ASSERTION]: Expected values to be strictly equal: actual: false, expected: true`。
- 恢复后通过：同一命令与输入退出码 0，1/1 通过。

### 活动会话后台打开抢占焦点与去重

- 输入范围：活动会话 `sess-a` 收到 `presentation: 'background'` 的 `standalone` 与 `canvas` `open-queued` 事件；前台 `open()` 与 `open-queued` 分别在 `wb.open` 返回 `false` 与 `true` 后重放同 `requestId`；活动会话隐藏态（`visibilityState === 'hidden'`）收到前台 `canvas` `open-queued` 后恢复可见并执行 `renew()`。
- 性质：活动会话后台打开持久化 queued 工程但不调用 `wb.open`、`sidebar.openTab` 或 `stage.openFromCanvas`；仅在前台 `wb.open` 未返回 `false` 时抑制后续同 `requestId` 的 `open-queued`；隐藏态活动窗口的前台打开延后至可见后冲刷，不丢弃也不污染 `requestId`。
- 属性用例：`plugins/plugins/omnimux-clip/src/client/session-isolation.test.js`
- 撤回后失败：撤回 `live-channel.js` 后运行 `node --test plugins/plugins/omnimux-clip/src/client/session-isolation.test.js`，退出码 1，`AssertionError [ERR_ASSERTION]: explicit background open-queued on active session must NOT call sidebar.openTab (actual: 3, expected: 2)`。
- 恢复后通过：同一命令与输入退出码 0，5/5 通过。

### 会话挂载切换即时推送视口

- 输入范围：`installHubChrome` 订阅的 `sidebarRight.mounted` 从 `s-initial` 切换为 `s-second` 再切换为 `undefined`。
- 性质：每次 `mounted` 变更均立即调用一次 `window.__omnimuxHubEvents.pushViewport()`。
- 属性用例：`plugins/plugins/omnimux/src/client/workbench/non-session-open.test.js`
- 撤回后失败：撤回 `chrome.js` 后运行 `node --test --test-name-pattern=installHubChrome plugins/plugins/omnimux/src/client/workbench/non-session-open.test.js`，退出码 1，`AssertionError [ERR_ASSERTION]: Expected values to be strictly equal: actual: 0, expected: 1`。
- 恢复后通过：同一命令与输入退出码 0，1/1 通过。

### 未绑定窗口的打开竞态降级排队

- 输入范围：`clip_open` 在 `sess-a` 进入 `opening` 态后窗口视口切换到 `sess-b`，覆盖未指定 `windowInstanceId`、显式指定 `windowInstanceId` 以及窗口全部断开（`allWindows` 为空）三种情况。
- 性质：未绑定窗口的请求降级为 `{ status: 'queued', visible: false }`、发出 `omnimux:clip:open-queued` 并可在返回 `sess-a` 后被 `consumePendingOpens` 消费一次（二次消费为空）；显式绑定 `windowInstanceId` 仍以 `EDITOR_NOT_VISIBLE` 失败；无存活窗口时以 `EDITOR_OFFLINE` 失败。
- 属性用例：`plugins/plugins/omnimux-clip/src/session-isolation.test.js`
- 撤回后失败：撤回 `command-broker.js` 后运行 `node --test --test-name-pattern=#1137 plugins/plugins/omnimux-clip/src/session-isolation.test.js`，退出码 1，`Error [ClipDomainError]: The Clip window switched to another conversation. (code: 'EDITOR_NOT_VISIBLE', requestId: 'req-switch-unpinned')`。
- 恢复后通过：同一命令与输入退出码 0，1/1 通过。

## 旧标准变更

- `plugins/plugins/omnimux-clip/src/client/session-isolation.test.js` :: `live-channel + editor-session: background open-queued never calls wb.open and queues tab cleanly`
  - 原断言：活动会话 `sess-a` 收到 `presentation: 'background'` 的 `open-queued` 时，断言 `openedTabs.some(item => item.seed.meta?.clip?.projectId === 'proj-a-bg' && item.seed.reveal === false)` 为 `true`。
  - 理由：`dsh-better-sidebar` 对当前在屏会话新建页签会忽略 `reveal: false` 并立即展开聚焦，原断言固化了触发抢焦缺陷的调用路径。
  - 新期望证据：活动会话 `sess-a` 收到 `presentation: 'background'` 的 `standalone` 或 `canvas` `open-queued` 时仍持久化 `rememberQueuedStudioProject('sess-a')` 为 `'proj-a-bg'`，但不调用 `wb.open`、`sidebar.openTab` 或 `stage.openFromCanvas`（`openedTabs.length` 与 `stage.getSnapshot('sess-a')` 保持不变）；非活动会话 `sess-b` 仍调用 `sidebar.openTab({ reveal: false }, { sessionId: 'sess-b' })`。
