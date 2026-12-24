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

## Bidirectional Regression Evidence

Automated regression suite: `plugins/plugins/omnimux-clip/src/client/fullscreen-visibility.test.js`.

- Before fix (with `readSite()` preservation reverted): 8 failed / 7 passed (`standalone` and `canvas` for both `hidden-before-fullscreenchange` and `hidden-after-fullscreenchange`, native `Escape` exit, button exit, and exit grace expiry all failed because the owner froze, called `native.suspend()`, and dropped `phase` to `'hidden'`).
- After fix (with `readSite()` preservation restored): 15 passed / 0 failed, including matrix checks, native `Escape` exit, button exit, grace expiry, rejected `requestFullscreen()`, unrelated fullscreen, tab/session/panel handoffs, and source wiring checks.

## Coverage Boundary

- Unit and contract tests simulate `document.visibilityState`, `document.fullscreenElement`, and transition timing deterministically in Node without launching an OS fullscreen Space.
- Real macOS WindowServer Space animation timing requires interactive verification in OmniMux Dev.
