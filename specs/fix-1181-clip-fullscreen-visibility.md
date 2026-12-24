# Fix #1181: Preserve Active Clip Editor Across Fullscreen Visibility Transitions

## Root Cause

On macOS Desktop (Electron), calling `containerRef.current.requestFullscreen()` in the Clip editor preview moves the window into a native macOS Fullscreen Space. During the macOS Space enter and exit animations, Chromium temporarily sets `document.visibilityState` to `'hidden'` and dispatches `visibilitychange`.

Previously:
1. `plugins/plugins/omnimux-clip/src/client/live/runtime.js` called `session.reconcile()` on every `visibilitychange`.
2. `plugins/plugins/omnimux-clip/src/client/live/editor-session.js` returned `null` unconditionally from `readSite()` whenever `document?.visibilityState === 'hidden'`.
3. `reconcile()` froze the active editor owner, called `native.suspend()` (pausing playback), published `{ phase: 'hidden' }`, and queued release.
4. `OpenReelStudioTab.jsx` and `ClipStage.jsx` reacted by hiding `editorRootRef` with `display: none` and setting `active={false}` on `OpenReelApp`, unmounting `EditorWorkspace` and `Preview`.
5. Hiding or disconnecting `document.fullscreenElement` exits fullscreen immediately per the Fullscreen specification, causing the preview to flash fullscreen and collapse back.

## Fix Summary

- Added `plugins/plugins/omnimux-clip/src/client/live/fullscreen-guard.js`, a per-document (`WeakMap`) transition guard tracking pending enter/exit transitions, the owning Clip seat entry ID, and exit grace lifecycle.
- Updated `EditorSeat.jsx` so both standalone Studio and workflow Canvas seats report `containsNode(node)`.
- Updated `editor-session.js` so `readSite()` preserves a matched visible seat while `document.visibilityState === 'hidden'` only if `isClipEntryFullscreenPreserved(document, entry)` is true. Exposed `syncFullscreen()` and `isVisibilityPreserved()`.
- Updated `runtime.js` to listen for `fullscreenchange` and skip spurious `channel.changed({ immediate: true })` viewport heartbeats during preserved fullscreen visibility transitions.
- Updated `Preview.tsx` to wrap `requestFullscreen()` and `document.exitFullscreen()` with `beginClipFullscreenTransition(...)`, guard against re-entrant clicks via `fullscreenPendingRef`, and compare `document.fullscreenElement === containerRef.current`.
- Scoped fullscreen preview styling in `apple-hig.css` using semantic tokens (`var(--screen-bg, var(--stage-bg))`) with no bare hex values.

## Sibling Paths Checked

- Standalone Studio tab (`OpenReelStudioTab.jsx`) and workflow Canvas portal (`ClipStage.jsx`): both mount `useEditorSeat` and inherit `containsNode`.
- Preview transport fullscreen button (`data-preview-fullscreen`), preview options dropdown menu item (`Full Screen` / `Exit Full Screen`), and `MobilePreviewTransport` (`onFullscreen={handleFullscreen}`): all share `Preview.tsx` `handleFullscreen`.
- Native `Escape` / OS menu exit vs button exit: both are covered by `syncClipFullscreenState` detecting loss of `holdingEntryId` and opening exit grace.
- Non-fullscreen background hiding, tab switch, session switch, panel close, and unrelated element fullscreen: remain unaffected and continue to freeze/suspend/release immediately.

## Input Range and Invariants

- Input range: editor mode (`standalone`, `canvas`), transition ordering (`hidden-before-fullscreenchange`, `hidden-after-fullscreenchange`), exit triggers (button exit, native `Escape` exit, grace timeout expiry without hidden cycle), rejected `requestFullscreen()`, unrelated `fullscreenElement`, and concurrent tab/session/panel switches.
- Invariants:
  1. While a matched Clip seat holds fullscreen, has an in-flight enter request, or is inside its exit transition grace window, transient `visibilityState === 'hidden'` keeps `phase === 'editing'`, leaves `owner.token.signal.aborted === false`, and does not invoke `native.suspend()`.
  2. Tab switches, session switches, closed panels, unrelated fullscreen elements, rejected enter requests, and expired exit grace windows still freeze, suspend, and release ownership.
  3. All timers use `.unref?.()` and clear on completion, unsubscribe, or `dispose()`.

## 回归验证

### 剪辑器全屏进入、持有与退出过渡期间保持会话活跃

- 输入范围：编辑器模式 `standalone` 与 `canvas`；事件顺序 `hidden-before-fullscreenchange` 与 `hidden-after-fullscreenchange`；退出路径含工具栏退出按钮、原生 `Escape` 退出、宽限期超时、以及 `Escape` 与 pending `exitFullscreen()` reject 并发竞态；并发变更含 `requestFullscreen()` 拒绝、无关元素全屏、兄弟会话 `dispose()` 后调 `syncFullscreen()`、标签页切换、会话切换与侧栏关闭。
- 性质：当匹配的可见剪辑器座位持有 `document.fullscreenElement`、处于进入请求 pending 窗口、或处于退出过渡宽限期时，macOS Space 切换引起的短暂 `document.visibilityState === 'hidden'` 必须保持 `phase === 'editing'` 且不触发 `owner.token.signal.aborted` 或 `native.suspend()`；非全屏隐藏、无关元素全屏、进入请求失败、退出宽限期超时、标签切换、会话切换和面板关闭必须继续冻结并释放所有权；已 `dispose()` 的兄弟会话不得清除活跃会话的全屏持有状态。
- 属性用例：`plugins/plugins/omnimux-clip/src/client/fullscreen-visibility.test.js`
- 撤回后失败：撤回 `editor-session.js` 的 `readSite()` 全屏保护后，10 fail / 7 pass（exit 1，`standalone` 与 `canvas` 两种进入时序、`Escape` 退出、按钮退出、退出竞态、宽限期和兄弟会话保护用例均失败，`phase` 退回 `'hidden'`、`suspendCalls` 为 `1`）；撤回 `fullscreen-guard.js` 中 `exit` 分支的 `doc.fullscreenElement` 检查后，1 fail / 16 pass（exit 1，`rejected exitFullscreen racing with native Escape` 用例失败）。
- 恢复后通过：恢复修复并执行 `node --test plugins/plugins/omnimux-clip/src/client/fullscreen-visibility.test.js`，17/17 全部通过（exit 0）。

## 覆盖边界

- 单元与契约测试在 Node 环境确定性模拟 `document.visibilityState`、`document.fullscreenElement`、Promise 拒绝竞态和定时器宽限期，不启动真实 macOS Fullscreen Space。
- 真实 macOS WindowServer Space 动画时序仍需在 OmniMux Dev 桌面端交互核验。
