# Retire `dsh-better-sidebar` and Migrate Directly to Native `ui-sidebar-right`

Tracking Issue: [#1199](https://github.com/omnimux-ai/omnimux-client/issues/1199)

## Status

Phase 1 (PR #1201), Step 0a (PR #1203), Step 0b (PR #1205), Phase 2A (PR #1207), Phase 2B (PR #1210), Phase 3-0 (PR #1211), and Phase 3 (PR #1221) merged. Phase 4 in progress (retiring `dsh-better-sidebar`, vendored tarball, patch, support identity, and preinstalled/desktop-managed references).

## Problem & Decision Summary

OmniMux (`app/dsh-desktop-next`, DSH `0.3.0-rc.5`) already runs on DSH's native `@deepseek-ai/dsh-client-ui-sidebar-right` container, yet still preinstalls and protects `dsh-better-sidebar@0.34.0-alpha.4` (a ~7 MB vendored tarball with a 3,800+ line `omnimux.patch`) mainly as a registration bridge for 9 OmniMux plugins and `__omnimuxWorkbench`.

### Confirmed Decisions

1. **Direct native registration**: All 9 consumer plugins register directly into `ctx.sidebarRightTabs` and `sidebar.right.pane.tab` / `sidebar.right.pane.tab.title` via `@omnimux/client-shared/native-workbench-tab`.
2. **Relative workspace link interception (Option A)**: Migrate lightweight candidate-path resolution and click interception into `plugins/plugins/omnimux/src/client/workspace-link-intercept.js` (Phase 3), routing resolved workspace-contained files to native `ctx.sidebarRight.openResource('dsh-resource://file/...')`.
3. **Profile retirement policy (Option A)**: Move `dsh-better-sidebar` from `tiers.infrastructure` to `tiers.retired` (Phase 4). `retireUpstreamBundles` prunes preinstalled `'dsh-better-sidebar'` from `manifest.dsh.profile.bundles` and desktop-managed dependency specs (`.materialize-snapshots/`, `file:./node_modules/dsh-better-sidebar`, `file:../vendor/better-sidebar/...`), while preserving any user-installed npm registry dependency in `profile/package.json#dependencies`.
4. **Accepted feature tradeoffs**:
   - Text/code previews fall back to native read-only `ui-sidebar-documentpreview` (no CodeMirror write-back, Git tree coloring, or archive download).
   - Standalone bottom workbench panel is removed (terminal remains in native right sidebar via `ui-sidebar-terminal`).
   - Third-party Git/Commit Graph panel, subagent topology dual-view, sidechat fork enhancements, GitHub/Feishu Clues, and generic `sidebar_open` tool are retired (`workbench_open_tab` / `workbench_get_active_view` remain on native `sidebarRight`).

## Runtime Invariants

1. **Persisted tab kind continuity**: Every migrated plugin registers `kind === descriptor.id` (matching what `dsh-better-sidebar` previously registered), using implementation id `omnimux-tab:${descriptor.id}` and `priority: 'extension'`. Existing persisted session layouts continue rendering without migration.
2. **Zero-collision coexistence during Phase 2**: Each plugin switches to `registerNativeWorkbenchTab` and removes `betterSidebar.registerTab` / `ctx.inject(['betterSidebar'])` in the same PR so no two `'extension'` implementations claim the same `kind`.
3. **Lazy service injection**: Plugins continue using `ctx.inject(['sidebarRightTabs', 'slots'], ...)` rather than top-level `inject` so restricted hosts do not stall boot.
4. **Session & overlay isolation**: Dynamic tab titles/meta live in `NativeTabOverlayStore` keyed by native `tab.id`, cleared on `tab.signal` abort. Background opens for non-mounted sessions queue per `sessionId` and replay only when that session mounts, never hijacking the active session.

## Phased Breakdown

- **Phase 1 (PR #1)**: `specs/retire-better-sidebar.spec.md`, `@omnimux/client-shared/native-workbench-tab`, dual-stack native-first `__omnimuxWorkbench`, dual-mode `verify-sidebar-title-i18n.mjs`.
- **Phase 2A (PR #2A)**: Migrate `omnimux-workflow`, `omnimux-clip`, `omnimux-assets`, `omnimux-viewer`.
- **Phase 2B (PR #2B)**: Migrate `omnimux-market`, `omnimux-inspiration`, `omnimux-influencer`, `omnimux-social`, `omnimux-tiktok-selection` and sync `plugins/plugins.registry.json`.
- **Phase 3 (PR #3)**: Remove all remaining `betterSidebar` / `data-dsh-better-sidebar` coupling in `omnimux` and QA scripts; add `workspace-link-intercept.js`.
- **Phase 4 (PR #4)**: Retire `dsh-better-sidebar` from `app/config/plugin-tiers.json`, `app/dsh-desktop-next/package.json`, `app/vendor/`, `app/patches/`, build scripts, CI gates, and docs; verify release preflight and isolated Desktop Dev acceptance.

## Acceptance Criteria (Verified Across Phases 1–4; Desktop AC Required in Phase 4)

- **AC-1**: All left-rail entries open native `ui-sidebar-right` tabs with single active rail highlight, split/fullscreen toggles, and DP-004 topbar button clearance.
- **AC-2**: Opening 2 distinct AI Apps from Projects creates independent native tabs with live app titles; re-clicking focuses the existing tab; deleting closes the corresponding native tab.
- **AC-3**: Canvas <-> Clip handoff and Media Return work; non-active session Clip background opens do not hijack the active session and replay on session switch.
- **AC-4**: Native Files, Markdown, Code, HTML sandbox preview, PDF/Image preview, Terminal, and migrated relative workspace link click work without errors.
- **AC-5**: Copied legacy profile containing `dsh-better-sidebar` and persisted open OmniMux tabs upgrades cleanly (auto-backed-up, `dsh-better-sidebar` pruned for preinstalled/desktop-managed specs, user-installed npm specs preserved, existing OmniMux tabs render).
- **AC-6**: Agent tools `workbench_get_active_view` and `workbench_open_tab` operate against real native `ui-sidebar-right`.

## 回归验证

### 原生全屏与阶段清理守卫、双栈异步注册竞态及重导航覆盖保护

- 输入范围：Phase 1 双栈工作台启动与切换时序（`dataset.dshProductStage` 已置位打开 `gui` 模式原生页签、`betterSidebar` 在场时原生 `sidebarRightTabs` 延迟 60ms 注册、`mounted.subscribe` 先于 React 挂载会话 seat 抛出 `no session surface is mounted`、多实例 `openTabs` 切换、以及 `updateTab` 与 `syncFromNavigation` 跨修订执行顺序）。
- 性质：阶段清理后仍可进入原生全屏且不抛 `querySelectorAll` 类型错误；双栈异步注册优先走原生后端；`flushPendingNativeOpens` 遇未挂载瞬态错误自动做有限退避重试；多实例 `activeDesc` 优先按 `tab.id` 匹配；`updateTab` 忽略空白标题并拒绝已 `abort` 页签的回写；新导航修订先于子组件 effect 同步。
- 原回归：`plugins/plugins/omnimux/src/client/workbench.test.js`
- 覆盖边界：已有 `workbench.test.js` 覆盖旧 `betterSidebar` 路径标题兜底与焦点/分栏回归（本次同步新增 `plugins/plugins/omnimux/src/client/workbench/native-dual-stack.test.js` 与 `plugins/packages/client-shared/test/native-tab-registry.test.mjs` 覆盖上述原生路径离线契约）；真实 DSH 宿主 React seat 挂载时机与 `useLayoutEffect` 兄弟节点顺序需在 Phase 2A–4 的隔离桌面 Dev 实测中复核。

### 原生 seat 挂载瞬态竞态退避重试（Phase 2A 评审修复）

- 输入范围：`activateProjectCanvas` 在 `sidebarRight.mounted.getSnapshot()` 已等于目标 `sessionId` 但 `sidebarRight.openTab` 仍抛出 `/no session surface is mounted/i` 的瞬态窗口，以及主会话从 `sess-current` 切向 `sess-project` 的对齐时序。
- 性质：主会话切换必须先于原生 `openTab`；`mounted === sessionId` 遇 seat 未挂载错误时必须异步退避（`min(50ms, seatTimeoutMs)`）后再重试一次，避免同 tick 空转且在二次失败后尽快显式返回 `false` 供页面展示错误横幅。
- 原回归：`plugins/plugins/omnimux-workflow/src/client/projects/projectCanvas.test.mjs`
- 覆盖边界：`projectCanvas.test.mjs` 与 `projectLibraryPage.apps.test.mjs` 共同覆盖会话切换顺序（`openSession:sess-project` 先于 `openTab`）、30ms 异步挂载对齐后重试 1 次成功、二次失败快速返回 `false` 与错误横幅展示（78/78 通过）；真实 Electron React seat 挂载耗时需在 Phase 4 隔离桌面 Dev 实测复核。

### 相对工作区链接百分号解码与评审缺陷修复（Phase 3 评审修复）

- 输入范围：含百分号编码的工作区相对路径（`%2e%2e/outside.txt`、`docs/%2e%2e/%2e%2e/etc/passwd`、`%2e%2e%2fsecret.md`、`..%5coutside.txt`、`%2fetc/passwd`、`C%3a/Windows/win.ini`、`file%3A///etc/passwd`、`docs/a%00b.md`、非法编码 `docs/%E0%A4%A.md`、合法单次编码 `docs/my%20file.md` 与 `docs/%E6%8A%A5%E5%91%8A.md`）、嵌套 URL 下的无扩展名链接（`settings` -> `/sessions/abc/settings`）、以及原生 `sweepRetiredWorkbenchTabs()` 无参调用。
- 性质：`normalizeWorkspaceRelativePath` 必须在安全校验之前执行一次 `decodeURIComponent`（非法编码 fail-closed 返回 `null`），并保持与 DSH 0.3.0-rc.5 `parseFileAddress` 一致的单次编码；`anchorHref` 回退仅命中显式文件特征（已知文件名或扩展名）；`sweepRetiredWorkbenchTabs()` 仅操作已绑定原生 `sidebarRight.openTabs` 中已退役的 tab kind；`isAssetHubActive(null)` 显式返回 `false`；`openWorkbench` 允许冷启动 `initialSidebarRight === null` 在等待期内完成异步绑定。
- 撤回/恢复实跑结果：将 `decoded = decodeURIComponent(stripped)` 临时撤回为 `decoded = stripped` 后运行 `plugins/plugins/omnimux/src/client/workspace-link-intercept.test.js`，`rejects traversal...` 与 `filters candidate file paths...` 2 项业务断言失败（`expected reject: "%2e%2e/outside.txt"`、`actual: 'docs/my%20file.md' !== 'docs/my file.md'`）；恢复修复后全部通过。
- 原回归：`plugins/plugins/omnimux/src/client/retire-omnimux-device.e2e.test.js`
- 覆盖边界：新增回归 `plugins/plugins/omnimux/src/client/workspace-link-intercept.test.js` 覆盖百分号解码/穿越拦截与嵌套 URL 误劫持保护，原回归 `retire-omnimux-device.e2e.test.js` 与 `plugins/plugins/omnimux-assets/src/asset-hub/asset-hub.test.js` 覆盖无参 `sweepRetiredWorkbenchTabs()` 与 `isAssetHubActive(null)`；真实 Electron 宿主 `openResource` 预览与异步 `sidebarRight` 冷启动时机将在 Phase 4 隔离桌面 Dev 验收中复核。

### 原生 `sidebarRight.active` 与 `openTabs.getSnapshot` 方法接收者绑定（Phase 4 Golden E2E 发现）

- 输入范围：DSH `0.3.0-rc.5` 原生 `sidebarRight` 对象上的原型/实例方法 `active()`（内部读取 `this.mountedSurface`）与 `openTabs.getSnapshot()`（内部读取 `this._rows` 或实例状态）。
- 性质：`projectCanvas.js` 经由 `safeProp` 读取方法后必须以原对象作为 `this` 调用（`safeCall(target, name, ...args)`），确保 `activateProjectCanvas` 与 `openAppTab` 在真实 Electron 宿主下不抛出 `TypeError: Cannot read properties of undefined (reading 'mountedSurface')`。
- 原回归：`plugins/plugins/omnimux-workflow/src/client/projects/projectCanvas.test.mjs`
- 覆盖边界：`projectCanvas.test.mjs` 新增回归用例 `activateProjectCanvas and openAppTab preserve this when calling sidebarRight.active and sidebarRight.openTabs.getSnapshot` 覆盖 `active()` 与 `openTabs.getSnapshot()` 两种接收者绑定；真实 Electron 宿主行为由 `core-preview-stages.spec.ts` 端到端验证。

## 旧标准变更

Phase 2A 将 `omnimux-assets`、`omnimux-clip`、`omnimux-viewer`、`omnimux-workflow` 迁移至原生 `ui-sidebar-right`（`ctx.sidebarRight` / `ctx.sidebarRightTabs` + `registerNativeWorkbenchTab`），下列既有用例因目标契约从旧 `betterSidebar` 切至原生服务而改名或更新 mock/断言：

- `plugins/plugins/omnimux-assets/src/client/workbench-seat.test.js` :: `client apply mounts the sidebar with a null product stage and registers tab`
  - 原断言：校验 `apply(ctx)` 通过 `betterSidebar.registerTab` 注册素材工作台页签。
  - 变更理由：Phase 2A 改为 `ctx.inject(['sidebarRight', 'sidebarRightTabs', 'slots'])` + `registerNativeWorkbenchTab`。
  - 新期望证据：静态源码契约校验 `index.js` 包含 `mountSidebarEntry(null, t, ctx.locale)`、`id: ASSETS_TAB_ID`、`registerAssetsTab`、`registerNativeWorkbenchTab`，且不含 `betterSidebar` 与 `slots.inject('shell.overlay'`；实际原生 slot 注册与卸载由 `client-shared/test/native-tab-registry.test.mjs` 与 `verify-sidebar-title-i18n.mjs` 覆盖。
- `plugins/plugins/omnimux-clip/src/client/session-isolation.test.js` :: `Studio registration & OpenReel App source contracts enforce multi-tab isolation and cut global autosave`
  - 原断言：源码契约匹配旧 `betterSidebar` 的 `createTab:`/`nextTabId`。
  - 变更理由：Phase 2A 移除旧 `createTab`/`nextTabId`，统一走 `registerNativeWorkbenchTab` 与 `dedupeKey`。
  - 新期望证据：更新源码断言匹配 `registerNativeWorkbenchTab` 与多实例会话隔离不变量。
- `plugins/plugins/omnimux-clip/src/client/session-isolation.test.js` :: `live-channel + editor-session: background open-queued never calls wb.open and queues tab cleanly`
  - 原断言：后台非当前会话打开调用旧 `sidebar.openTab`。
  - 变更理由：改为调用 `window.__omnimuxWorkbench?.queueBackgroundOpen`，仅在目标会话挂载后回放。
  - 新期望证据：断言非激活会话绝不抢占当前会话，且通过 `queueBackgroundOpen` 入队。
- `plugins/plugins/omnimux-viewer/src/media-viewer/media-viewer-registration.test.js` :: `registers image tab without file capability and fails file reads explicitly`
  - 原断言：通过 `new Function` 执行 `mount.js` 中的 `ctx.inject(['betterSidebar', ...])` 回调并断言 `tab.component`。
  - 变更理由：Phase 2A 拆出无 JSX 的 `mount-registration.js` 并改为静态导入测试原生 `sidebarRightTabs` + `slots` 注册。
  - 新期望证据：断言原生 `definition.kind/id`、`bodySlot/titleSlot` 注册、无文件能力时 `readFile` 显式抛错及销毁清理。
- `plugins/plugins/omnimux-viewer/src/media-viewer/media-viewer-registration.test.js` :: `forwards session, path, signal and RpcResult only through declared child scope`
  - 原断言：基于 `new Function` 抽取的旧 `betterSidebar` 回调测试子作用域 `remote.workspaceFiles.readAll`。
  - 变更理由：同上，切换为静态导入 `mountMediaViewerTabWith` 与原生 `sidebarRightTabs` 注册契约。
  - 新期望证据：断言 `readFile` 经由子作用域转发 `sessionId/path/signal` 与 `RpcResult`，释放后显式拒绝。
- `plugins/plugins/omnimux-viewer/src/media-viewer/media-viewer-registration.test.js` :: `old scope cleanup cannot clear a replacement reader; outer disposal clears registration`
  - 原断言：基于旧 `betterSidebar` mock 验证子作用域替换与外层卸载。
  - 变更理由：同上，切换为静态导入 `mountMediaViewerTabWith` 与原生 `sidebarRightTabs` / `slots` 清理。
  - 新期望证据：断言旧作用域清理不清除新 reader，外层卸载后原生注册表与 slot 全部清除。
- `plugins/plugins/omnimux-workflow/src/client/better-sidebar-inject.test.mjs` :: `omnimux-workflow betterSidebar inject`
  - 原断言：测试套件针对 `betterSidebar` 懒注入契约。
  - 变更理由：Phase 2A 移除 `ctx.inject(['betterSidebar'])`，改为 `ctx.inject(['sidebarRight', 'sidebarRightTabs', 'slots'])`。
  - 新期望证据：套件改为校验原生 `sidebarRight` / `sidebarRightTabs` / `slots` 懒注入与释放生命周期。
- `plugins/plugins/omnimux-workflow/src/client/better-sidebar-inject.test.mjs` :: `apply(ctx) 未 inject betterSidebar`
  - 原断言：描述块校验 `apply(ctx)` 未顶层注入 `betterSidebar`。
  - 变更理由：服务名切至原生 `sidebarRight` / `sidebarRightTabs` / `slots`。
  - 新期望证据：校验顶层 `inject` 与运行时读取遵循原生懒注入边界。
- `plugins/plugins/omnimux-workflow/src/client/better-sidebar-inject.test.mjs` :: `getBetterSidebar：未 inject 的 Proxy 不抛，回落到 bind`
  - 原断言：调用已移除的 `getBetterSidebar`。
  - 变更理由：Phase 2A 替换为 `getNativeSidebarRight` 与 `bindNativeSidebar`。
  - 新期望证据：断言未 `inject` 的 strict `Proxy` 不抛错并回落到 `bindNativeSidebar` 绑定的原生实例。
- `plugins/plugins/omnimux-workflow/src/client/better-sidebar-inject.test.mjs` :: `inject 回调注册的标签与全局绑定随注入生命周期释放，而不是等根插件卸载`
  - 原断言：断言旧 `betterSidebar` 标签与 `__omnimuxBetterSidebar` 全局绑定随 `inject` 释放。
  - 变更理由：切换为原生 `sidebarRightTabs` 注册与 `bindNativeSidebar` 绑定。
  - 新期望证据：断言原生标签注册、slot 与绑定随 `inner.effect` 清理释放。
- `plugins/plugins/omnimux-workflow/src/client/better-sidebar-inject.test.mjs` :: `未就绪时 apply 不抛，也不读 betterSidebar`
  - 原断言：断言未就绪时不读 `ctx.betterSidebar`。
  - 变更理由：改为验证未就绪时不抛错且不直接读取 `ctx.sidebarRight` / `ctx.sidebarRightTabs`。
  - 新期望证据：未就绪场景下 `apply(ctx)` 正常返回且无未声明服务访问。
- `plugins/plugins/omnimux-workflow/src/client/better-sidebar-inject.test.mjs` :: `源码：apply 不得读 ctx.betterSidebar，只能 ctx.inject`
  - 原断言：源码正则检查 `ctx.betterSidebar`。
  - 变更理由：迁移至原生 `ctx.inject(['sidebarRight', 'sidebarRightTabs', 'slots'])`。
  - 新期望证据：源码断言无 `ctx.betterSidebar` / `ctx.sidebarRight` 顶层直读。
- `plugins/plugins/omnimux-workflow/src/client/better-sidebar-inject.test.mjs` :: `源码：顶层 inject 列表不含 betterSidebar`
  - 原断言：断言顶层 `inject` 数组不含 `betterSidebar`。
  - 变更理由：迁移后同时确认不含 `betterSidebar`、`sidebarRight` 与 `sidebarRightTabs`。
  - 新期望证据：源码断言顶层 `inject` 数组保持最小集合。
- `plugins/plugins/omnimux-workflow/src/client/projects/appTab.test.mjs` :: `index.js: 源码契约向 betterSidebar 注册 APP_TAB_ID`
  - 原断言：源码断言 `betterSidebar.registerTab` 注册 `APP_TAB_ID`。
  - 变更理由：改为 `registerNativeWorkbenchTab` 并附 `dedupeKey`。
  - 新期望证据：源码断言 `registerNativeWorkbenchTab` 注册 `APP_TAB_ID` 且配置 `dedupeKey`。
- `plugins/plugins/omnimux-workflow/src/client/projects/appTab.test.mjs` :: `openAppTab coordinates with betterSidebar to open APP_TAB_ID`
  - 原断言：断言 `openAppTab` 调用旧 `betterSidebar.openTab`。
  - 变更理由：改为调用原生 `sidebarRight.openTab` 与 `__omnimuxWorkbench` overlay/focus。
  - 新期望证据：断言原生 `openTab` 参数、`dedupeKey` 聚焦与标题更新。
- `plugins/plugins/omnimux-workflow/src/client/projects/canvasClipNavigation.test.mjs` :: `stale session, invalid scope and mismatched request cannot claim the active canvas`
  - 原断言：`claimCanvasClipNavigation` 接收旧 `{ sidebar, ... }` 对象。
  - 变更理由：Phase 2A 改为 `{ currentMeta, sidebarRight, workbench, ... }` 原生 overlay 接口。
  - 新期望证据：断言陈旧会话、非法 scope 与不匹配请求均无法认领，且 `sidebar.tab.meta` 原样保留 `binding`。
- `plugins/plugins/omnimux-workflow/src/client/projects/canvasTabRouting.test.mjs` :: `AC-03: activateProjectCanvas 穿透单例更新 meta`
  - 原断言：断言旧 `betterSidebar.updateTab` 更新画布 meta。
  - 变更理由：原生 `ui-sidebar-right` 动态 meta 改走 `window.__omnimuxWorkbench.updateTab` overlay。
  - 新期望证据：断言 `activateProjectCanvas` 通过原生 `sidebarRight.openTab` 与 overlay 穿透更新 meta。
- `plugins/plugins/omnimux-workflow/src/client/projects/projectCanvas.test.mjs` :: `activateProjectCanvas closes official details, drops seed Files, opens canvas`
  - 原断言：基于旧 `betterSidebar` mock 验证关 details、清 seed Files 与打开画布。
  - 变更理由：切换为原生 `sidebarRight` / `openTabs` mock；原生 `ui-sidebar-right` 不再在 `activateProjectCanvas` 内手动删除 seed Files。
  - 新期望证据：更名为 `activateProjectCanvas closes official details and opens native canvas`，断言 `layout.closeDetails()` 与原生 `openTab`（含 `CANVAS_SENTINEL_PATH` 与 `scope.sessionId`）。
- `plugins/plugins/omnimux-workflow/src/client/projects/projectCanvas.test.mjs` :: `activateProjectCanvas switches the main session before opening the canvas tab`
  - 原断言：基于旧 `betterSidebar` mock 验证切会话顺序。
  - 变更理由：切换为原生 `sidebarRight` mock。
  - 新期望证据：断言先切主会话再执行原生 `openTab`。
- `plugins/plugins/omnimux-workflow/src/client/projects/projectCanvas.test.mjs` :: `activateProjectCanvas 传递 canvasWorkspaceId 到 scope、meta、updateTab`
  - 原断言：校验旧 `betterSidebar.updateTab` 接收 `canvasWorkspaceId`。
  - 变更理由：原生接口通过 `openTab` `params.meta` 与 overlay 传递 `canvasWorkspaceId`。
  - 新期望证据：断言 `canvasWorkspaceId` 完整透传至原生 `openTab` / overlay。
- `plugins/plugins/omnimux-workflow/src/client/projects/projectCanvas.test.mjs` :: `activateProjectCanvas 先 openTab，会话未对齐时不阻塞且不把 meta 写到当前会话`
  - 原断言：基于旧 `betterSidebar` 快照验证异步对齐守卫。
  - 变更理由：切换为原生 `sidebarRight.mounted` 与 overlay mock。
  - 新期望证据：断言未对齐时不阻塞且不误写当前会话 meta。
- `plugins/plugins/omnimux-workflow/src/client/projects/projectCanvas.test.mjs` :: `activateProjectCanvas 在 openTab 之后异步对齐会话，对齐成功才补 meta`
  - 原断言：基于旧 `betterSidebar` mock 验证对齐后补写 meta。
  - 变更理由：切换为原生 `sidebarRight` mock。
  - 新期望证据：断言目标会话挂载后才通过原生 overlay 补写 meta。
- `plugins/plugins/omnimux-workflow/src/client/projects/projectCanvas.test.mjs` :: `bindBetterSidebar cleans normalized null on its original window only`
  - 原断言：测试已移除的 `bindBetterSidebar(null)` 与 `__omnimuxBetterSidebar`。
  - 变更理由：替换为 `bindNativeSidebar(null)`，不再写入 `__omnimuxBetterSidebar`。
  - 新期望证据：断言仅清理原 window 上的 `__omnimuxOpenAppTab`，且无 `__omnimuxBetterSidebar` 属性。
- `plugins/plugins/omnimux-workflow/src/client/projects/projectCanvas.test.mjs` :: `bindBetterSidebar cleans normalized undefined on its original window only`
  - 原断言：测试已移除的 `bindBetterSidebar(undefined)` 与 `__omnimuxBetterSidebar`。
  - 变更理由：替换为 `bindNativeSidebar(undefined)`，不再写入 `__omnimuxBetterSidebar`。
  - 新期望证据：断言仅清理原 window 上的 `__omnimuxOpenAppTab`，且无 `__omnimuxBetterSidebar` 属性。
- `plugins/plugins/omnimux-workflow/src/client/projects/projectCanvas.test.mjs` :: `bindBetterSidebar mounts boundService and openAppTab onto globalThis.window`
  - 原断言：断言写入 `__omnimuxBetterSidebar` 与 `__omnimuxOpenAppTab`。
  - 变更理由：替换为 `bindNativeSidebar({ sidebarRight })`，不再挂载 `__omnimuxBetterSidebar`。
  - 新期望证据：断言无 `__omnimuxBetterSidebar` 且 `__omnimuxOpenAppTab` 正常挂载。
- `plugins/plugins/omnimux-workflow/src/client/projects/projectCanvas.test.mjs` :: `binding disposer does not remove globals replaced by another publisher`
  - 原断言：基于 `bindBetterSidebar` 验证外部替换保护。
  - 变更理由：替换为 `bindNativeSidebar`。
  - 新期望证据：断言释放函数不删除其他发布者替换后的全局入口。
- `plugins/plugins/omnimux-workflow/src/client/projects/projectCanvas.test.mjs` :: `binding disposer preserves a newer different-service owner`
  - 原断言：基于 `bindBetterSidebar` / `getBetterSidebar` 验证不同实例所有权保护。
  - 变更理由：替换为 `bindNativeSidebar` / `getNativeSidebarRight`。
  - 新期望证据：断言旧释放函数不影响新原生 `sidebarRight` 实例，重复释放幂等。
- `plugins/plugins/omnimux-workflow/src/client/projects/projectCanvas.test.mjs` :: `binding disposer preserves a newer same-service owner`
  - 原断言：基于 `bindBetterSidebar` / `getBetterSidebar` 验证同实例重绑所有权保护。
  - 变更理由：替换为 `bindNativeSidebar` / `getNativeSidebarRight`。
  - 新期望证据：断言旧释放函数不影响同实例新绑定，重复释放幂等。
- `plugins/plugins/omnimux-workflow/src/client/projects/projectCanvas.test.mjs` :: `focusSessionForCanvas falls back to legacy sessions.open, and fails loudly without any seam`
  - 原断言：断言依赖旧 `betterSidebar` 绑定形态。
  - 变更理由：对齐原生 `sidebarRight` 签名更新 mock。
  - 新期望证据：断言无 `uiWorkspace` 时回退 `sessions.open`，全部缺失时显式报错。
- `plugins/plugins/omnimux-workflow/src/client/projects/projectCanvas.test.mjs` :: `getBetterSidebar: Proxy 未 inject 不炸，回落到 bind`
  - 原断言：测试已移除的 `getBetterSidebar`。
  - 变更理由：替换为 `getNativeSidebarRight` 与 `bindNativeSidebar`。
  - 新期望证据：断言未 `inject` 的 strict `Proxy` 不抛错并回落到 `bindNativeSidebar`。
- `plugins/plugins/omnimux-workflow/src/client/projects/projectCanvas.test.mjs` :: `normalized empty binding preserves an external replacement`
  - 原断言：基于 `bindBetterSidebar(undefined)`。
  - 变更理由：替换为 `bindNativeSidebar(undefined)`。
  - 新期望证据：断言空绑定释放不覆盖外部替换的 `__omnimuxOpenAppTab`。
- `plugins/plugins/omnimux-workflow/src/client/projects/projectCanvas.test.mjs` :: `openAppTab opens app tab with APP_TAB_ID and manifest details`
  - 原断言：基于旧 `betterSidebar.openTab` 验证参数。
  - 变更理由：替换为原生 `sidebarRight.openTab` 与 `params.meta`。
  - 新期望证据：断言原生 `openTab` 打开 `APP_TAB_ID` 并携带 manifest/appId/title。
- `plugins/plugins/omnimux-workflow/src/client/projects/projectCanvas.test.mjs` :: `openAppTab supports fallback and opts parameters when manifest fields are missing`
  - 原断言：基于旧 `betterSidebar.openTab` 验证兜底参数。
  - 变更理由：替换为原生 `sidebarRight.openTab`。
  - 新期望证据：断言缺失 manifest 字段时原生 `openTab` 正确回退到兜底与 opts。
- `plugins/plugins/omnimux-workflow/src/client/projects/projectCanvas.test.mjs` :: `window.__omnimuxOpenAppTab delegates to openAppTab`
  - 原断言：基于 `bindBetterSidebar` 挂载全局入口。
  - 变更理由：替换为 `bindNativeSidebar`。
  - 新期望证据：断言 `window.__omnimuxOpenAppTab` 委托至原生 `openAppTab`。
- `plugins/plugins/omnimux-workflow/src/client/projects/projectCanvas.test.mjs` :: `没有 sidebarRight 服务时保持原有同步 openTab 行为`
  - 原断言：在无 `sidebarRight` 时回落调用旧 `betterSidebar.openTab`。
  - 变更理由：Phase 2A 移除旧 `betterSidebar` 回退；本用例验证的是原生 `sidebarRight` 缺少 `mounted` 读面时的同步调用路径。
  - 新期望证据：更名为 `没有 mounted 读面时保持原有同步 openTab 行为`，断言缺 `mounted` 时直接同步调用 `sidebarRight.openTab` 并返回 `true`。
- `plugins/plugins/omnimux-workflow/src/client/projects/projectCanvas.test.mjs` :: `首次 openTab 被「右栏没有挂载会话」拒绝时，等 seat 挂载后重试并成功`
  - 原断言：基于旧 `betterSidebar` 配合 `sidebarRight.mounted` 验证重试。
  - 变更理由：直接针对原生 `sidebarRight.openTab` 与 `mounted` 验证重试，并在 `mounted === sessionId` 仍遇 `no session surface is mounted` 时加入退避等待。
  - 新期望证据：mock 初始为 `sess-other` 并在 30ms 后切至 `sess-target`；断言异步等待对齐与退避后恰好重试 1 次（总尝试 2 次）且耗时 >= 30ms。
- `plugins/plugins/omnimux-workflow/src/client/projects/projectCanvasAlignment.test.mjs` :: `侧栏服务换绑/卸载时解绑补位监听，之后不再写 meta`
  - 原断言：基于旧 `betterSidebar` 绑定/卸载语义。
  - 变更理由：切换为原生 `bindNativeSidebar` 换绑与卸载语义。
  - 新期望证据：断言换绑/卸载后补位监听已解除且不再写入 meta。
- `plugins/plugins/omnimux-workflow/src/client/projects/projectCanvasAlignment.test.mjs` :: `超时窗口内零写入，目标会话成为前台后才补 openTab + meta，随即解绑`
  - 原断言：基于旧 `betterSidebar` 补位逻辑。
  - 变更理由：切换为原生 `sidebarRight.mounted` / `openTab` 与 overlay。
  - 新期望证据：断言超时窗口内零写入，目标会话挂载后补开原生页签并写入 meta 随即解绑。
- `plugins/plugins/omnimux-workflow/src/client/projects/projectLibraryPage.apps.test.mjs` :: `点创作页卡片：画布被宿主拒绝时页面给出可见错误（Issue #3928）`
  - 原断言：点击卡片后仅等待 `setTimeout(resolve, 0)` 即断言错误横幅出现（依赖旧逻辑同 tick 重试）。
  - 变更理由：Phase 2A 在 `mounted === sessionId` 仍遇 `no session surface is mounted` 时加入 50ms 退避后再重试一次，避免与 React seat 挂载时序竞态。
  - 新期望证据：点击卡片后等待 100ms，断言错误横幅出现且包含「无法打开创作画布」。
- `plugins/plugins/omnimux-workflow/src/client/projects/projectLibraryPage.apps.test.mjs` :: `旧记录没有 projectId 时按 workspaceId 反查所属项目并落到同一个会话`
  - 原断言：mock 旧 `betterSidebar` 并通过 `sidebar.getSnapshot` 读取会话。
  - 变更理由：切换为原生 `sidebarRight` mock（含 `mounted`/`openTabs`）。
  - 新期望证据：断言按 `workspaceId` 反查项目并落入同一会话打开原生页签。
- `plugins/plugins/omnimux-workflow/src/client/projects/projectLibraryPage.apps.test.mjs` :: `点创作页卡片：打开期间显示「打开中」并忽略重复点击，结束后复位可再次打开`
  - 原断言：mock 旧 `betterSidebar`。
  - 变更理由：切换为原生 `sidebarRight` mock。
  - 新期望证据：断言防重入与「打开中」态正常切换并在完成后复位。
- `plugins/plugins/omnimux-workflow/src/client/projects/projectLibraryPage.apps.test.mjs` :: `点卡片打开应用标签页，tab.id 走 app_<appId> 约定`
  - 原断言：断言旧 `betterSidebar` `tab.id = app_<appId>`。
  - 变更理由：原生 `ui-sidebar-right` 由宿主分配 `tab.id`，改为 `dedupeKey: app:<appId>` 去重。
  - 新期望证据：断言原生 `openTab` 打开 `APP_TAB_ID` 且按 `appId` 命中去重键。
- `plugins/plugins/omnimux-workflow/src/client/projects/projectLibraryPage.apps.test.mjs` :: `确认删除：移除记录、关掉对应应用标签页、列表刷新`
  - 原断言：基于旧 `betterSidebar.closeTab` 关闭应用页签。
  - 变更理由：切换为原生 `sidebarRight.close` 与 overlay `appId` 匹配。
  - 新期望证据：断言删除记录后关闭对应原生应用页签并刷新列表。
- `plugins/plugins/omnimux-workflow/tests/ai-app-library.e2e.test.mjs` :: `旅程 1→7：一次会话走完分类切换、空态、网格、过滤、开标签页、菜单、删除与编辑`
  - 原断言：页面桩注入 `__omnimuxBetterSidebar`。
  - 变更理由：Phase 2A 移除 `__omnimuxBetterSidebar`，改注原生 `sidebarRight` / `sidebarRightTabs` 与 `__omnimuxWorkbench`。
  - 新期望证据：全部 7 段端到端旅程在原生 stub 下完整通过。
- `plugins/plugins/omnimux-workflow/tests/ai-app-library.e2e.test.mjs` :: `旅程 3b：原生 surface 下标签页按 tab.meta 认领应用，chip 自改名，删除后按宿主 id 关闭`
  - 原断言：页面桩注入旧 `__omnimuxBetterSidebar`。
  - 变更理由：切换为原生 `sidebarRight` / `sidebarRightTabs` 与 `__omnimuxWorkbench` overlay。
  - 新期望证据：断言按 `tab.meta` 认领应用、overlay 自改名及按宿主 `tabId` 关闭。
- `plugins/plugins/omnimux-workflow/tests/ai-app-library.e2e.test.mjs` :: `旅程 8：零死接口请求、showcase 封面端到端渲染与 AppTab 缓存缺失同步回退空态（Issue #801）`
  - 原断言：页面桩注入旧 `__omnimuxBetterSidebar`。
  - 变更理由：切换为原生 `sidebarRight` / `sidebarRightTabs`。
  - 新期望证据：断言零死接口、封面渲染与缺失缓存同步回退空态全部通过。
- `plugins/plugins/omnimux-workflow/tests/app-open-fullscreen.e2e.test.mjs` :: `空会话打开应用：官方全屏按钮在程序化保护内被点击一次，应用照常打开`
  - 原断言：页面桩注入旧 `__omnimuxBetterSidebar` 与旧 `openAppTab` 绑定。
  - 变更理由：切换为原生 `sidebarRight` / `sidebarRightTabs` 与 `bindNativeSidebar`。
  - 新期望证据：断言空会话打开应用时官方全屏按钮在程序化保护内点击一次且应用正常打开。

### Phase 3（移除 Hub `betterSidebar` / `[data-dsh-better-sidebar]` / 旧 store 耦合）

Phase 3 将 `omnimux` Hub 工作台、侧栏 CSS 选择器、QA 脚本与相关测试完全切换至 DSH 原生 `ui-sidebar-right`（`ctx.sidebarRight` / `ctx.sidebarRightTabs`、`[data-sidebar-right-panel]` / `[data-sidebar-right-session]`），并移除 `attachStore`、`detachStore`、`wrapStoreReduce`、`clampStoreOnPointerUp`、`clearInitialFilesSeed`、`applyDefaultWidth` 及旧 `betterSidebar` 分支。下列具名用例因目标契约迁移或旧私有函数退役而更新/移除：

- `plugins/plugins/omnimux/src/client/apps-stage-box.test.js` :: `hides the session header and selected-row highlight while a product stage is active`
  - 变更理由：产品舞台隐藏规则从 `[data-dsh-better-sidebar]` / `[data-dsh-panel-host]` 切换为原生 `[data-sidebar-right-panel]` / `[data-sidebar-right-session]`，并移除旧 `--dsh-sidebar-width/height` 声明。
  - 新期望证据：断言包含 `[data-sidebar-right-panel]` 与 `[data-sidebar-right-session]` 且不含 `[data-dsh-better-sidebar]`。
- `plugins/plugins/omnimux/src/client/apps-stage-box.test.js` :: `rewrites injected chrome that has window-drag but not scoped better-sidebar panel rule`
  - 变更理由：同上，验证重注入规则改用原生 `[data-sidebar-right-panel]` / `[data-sidebar-right-session]`。
  - 新期望证据：断言重写后样式包含原生选择器且不含 `[data-dsh-better-sidebar]`。
- `plugins/plugins/omnimux/src/client/chrome-inject.test.js` :: `binds workbench services through ctx.inject, never ctx.layout at apply time`
  - 变更理由：`chrome.js` 移除 `ctx.inject(['betterSidebar'])`，改为懒注入 `sidebarRight` / `sidebarRightTabs`。
  - 新期望证据：断言 `ctx.inject(['sidebarRight']` 与 `ctx.inject(['sidebarRightTabs']` 存在且无 `ctx.inject(['betterSidebar']` 或顶层直读。
- `plugins/plugins/omnimux/src/client/rightbar-splitter-drag.test.js` :: `keeps native Next split drag, reconcile, and settle active even when attached store/betterSidebar reports closed or bottom gui state`
  - 变更理由：移除 `setAttachedStore` 后，更名为原生无 store 拖拽/协调/结算用例。
  - 新期望证据：断言原生 `push` 模式下 `reconcileRightbarFromRatio`、拖拽与 `settleConversationRatioAfterDrag` 全部正常生效。
- `plugins/plugins/omnimux/src/client/stage-mutual-exclusion.test.js` :: `never hides better-sidebar or panel-host when omnimux-apps or omnimux-vids stage is active`
  - 变更理由：规则从 `[data-dsh-better-sidebar]` / `[data-dsh-panel-host]` 切换为原生 `[data-sidebar-right-panel]` / `[data-sidebar-right-session]`。
  - 新期望证据：断言 `omnimux-apps` / `omnimux-vids` 舞台下不隐藏原生右栏面板与会话节点。
- `plugins/plugins/omnimux/src/client/workbench-context.test.js` :: `correctly reads state from snap.state when panel is open`
  - 变更理由：移除旧 `betterSidebar.getSnapshot().state` 读取，改为纯原生 `sidebarRight`。
  - 新期望证据：更名为 `correctly reads native sidebarRight state when panel is open`，断言原生 `active`/`isExpanded`/`openTabs` 投影正确。
- `plugins/plugins/omnimux/src/client/workbench-context.test.js` :: `restores the pure legacy read only when optional native API is removed`
  - 变更理由：移除旧 `betterSidebar` 回退后，原生 `sidebarRight` 缺席时返回关闭态空上下文。
  - 新期望证据：更名为 `reports closed context when optional native sidebarRight is removed`，断言 `panelOpen: false`、`tabId: null`、`instanceId: null`。
- `plugins/plugins/omnimux/src/client/workbench/ensure-conversation-visible.test.js` :: `DSH 原生收起与顺序不变量：forceCloseRightSidebar、newSession 与 setFocus(chat)/closePanel 均先退全屏再调 toggleExpanded`
  - 变更理由：移除 `setAttachedStore` 旧 store 状态分支，保留原生顺序与幂等属性测试。
  - 新期望证据：断言所有变体均严格遵循 `mode:push` 先于 `expanded:false`。
- `plugins/plugins/omnimux/src/client/workbench/native-dual-stack.test.js` :: `falls back to betterSidebar when tab kind is not registered natively yet`
  - 变更理由：Phase 3 移除旧 `betterSidebar` 回退路径。
  - 新期望证据：更名为 `returns false when tab kind is not registered natively`，断言未注册页签返回 `false` 且不调用 `openTab`。
- `plugins/plugins/omnimux/src/client/workbench/native-dual-stack.test.js` :: `does not mark legacy betterSidebar swept when only native retired tabs closed`
  - 变更理由：Phase 3 移除旧 `betterSidebar` `__omnimuxRetiredTabsSweptSessions` 标记逻辑。
  - 新期望证据：更名为 `sweeps retired native tabs without mutating unrelated objects`，断言只关闭原生退役页签且不污染传入对象。
- `plugins/plugins/omnimux/src/client/workbench/split-layout-modules.test.js` :: `preserves 1:1 export parity and re-export identity across split modules`
  - 变更理由：移除已退役导出 `applyDefaultWidth`、`clampStoreOnPointerUp`、`persistClampedSplitWidth`、`wrapStoreReduce`。
  - 新期望证据：断言精简后的 14 项原生导出 1:1 对齐。
- `plugins/plugins/omnimux/src/client/workbench/split-layout-modules.test.js` :: `split-focus-width manages focus modes, split width persistence, and session default width application`
  - 变更理由：移除旧 `store.reduce` 与 `applyDefaultWidth`，改为测试原生 `sidebarRight` 模式切换与意图持久化。
  - 新期望证据：更名为 `split-focus-width switches native sidebarRight focus modes and persists user intent`。
- `plugins/plugins/omnimux/src/client/workbench/split-layout-modules.test.js` :: `split-min-chrome injects styles idempotently, tags panel cleanly, and clamps store + DOM widths`
  - 变更理由：移除 `wrapStoreReduce` / `clampStoreOnPointerUp` / `--dsh-sidebar-width` 夹紧，保留 DOM 与 `--omnimux-split-max` 夹紧验证。
  - 新期望证据：更名为 `split-min-chrome injects styles idempotently, tags native panel cleanly, and clamps DOM widths`。
- `plugins/plugins/omnimux/src/client/workbench.test.js` :: `#505 regression: mid-drag samples do not fight inline drag writes, release clamps`
  - 变更理由：依赖旧 `[class*="panelResize"]` / `--dsh-sidebar-width` / `betterSidebar` store 拖拽逻辑，已由原生 `rightbar-splitter-drag.test.js` 覆盖。
- `plugins/plugins/omnimux/src/client/workbench.test.js` :: `#505 regression: panel resolution never mistakes an AppFrame [data-dragging] node`
  - 变更理由：精简为直接断言无 `[data-sidebar-right-panel]` 时不误选 decoy `[data-dragging]` 节点。
- `plugins/plugins/omnimux/src/client/workbench.test.js` :: `#505 regression: post-release oversized Files panel is clamped on the real panel node`
  - 变更理由：依赖旧 `panelResize` / `--dsh-sidebar-width` / `betterSidebar` 服务，已由原生 `rightbar-splitter-drag.test.js` 覆盖。
- `plugins/plugins/omnimux/src/client/workbench.test.js` :: `#610 regression: a panel inside the viewport host receives the split marker`
  - 变更理由：更新夹具 DOM 从 `[data-dsh-panel-host]`/`_panelResize` 切换至原生 `[data-sidebar-right-session]`/`[data-sidebar-right-panel]`。
- `plugins/plugins/omnimux/src/client/workbench.test.js` :: `#610 viewport resize updates split limits and preserves focus and drag intent`
  - 变更理由：依赖旧 `api.attachStore` 与 `store.reduce`，已由原生 `ratio-reconcile.test.js` 与 `rightbar-splitter-drag.test.js` 覆盖。
- `plugins/plugins/omnimux/src/client/workbench.test.js` :: `applyDefaultWidth skips while focus is gui`
  - 变更理由：`applyDefaultWidth` 已随旧 `betterSidebar` store 机制退役。
- `plugins/plugins/omnimux/src/client/workbench.test.js` :: `applyDefaultWidth writes via store.reduce and skips a second write`
  - 变更理由：`applyDefaultWidth` 已随旧 `betterSidebar` store 机制退役。
- `plugins/plugins/omnimux/src/client/workbench.test.js` :: `async open does not commit old navigation after provider changes`
  - 变更理由：旧 `betterSidebar` 异步 `openTab` 返回 Promise；原生 `openTab` 为同步 void 调用，并发切换由 `non-session-open.test.js` 与下方 `registration readiness` 用例覆盖。
- `plugins/plugins/omnimux/src/client/workbench.test.js` :: `async open does not commit old navigation after session changes`
  - 变更理由：同上。
- `plugins/plugins/omnimux/src/client/workbench.test.js` :: `async open does not commit old navigation after snapshot changes`
  - 变更理由：同上。
- `plugins/plugins/omnimux/src/client/workbench.test.js` :: `async open does not commit old navigation after stage changes`
  - 变更理由：同上。
- `plugins/plugins/omnimux/src/client/workbench.test.js` :: `attachStore reapplies gui focus so default width cannot stomp it`
  - 变更理由：`attachStore` 已随旧 `betterSidebar` store 机制退役。
- `plugins/plugins/omnimux/src/client/workbench.test.js` :: `bind is idempotent and subscribes to one better-sidebar service only once`
  - 变更理由：`subscribeState` 旧服务监听已随 `betterSidebar` 退役。
- `plugins/plugins/omnimux/src/client/workbench.test.js` :: `bind preserves an existing persisted layout even when it contains only Files`
  - 变更理由：`clearInitialFilesSeed` 工厂空 Files 种子清理已随 `betterSidebar` 退役。
- `plugins/plugins/omnimux/src/client/workbench.test.js` :: `bind removes the default Files seed from an already materialized new-session snapshot`
  - 变更理由：同上。
- `plugins/plugins/omnimux/src/client/workbench.test.js` :: `bind removes the default Files seed when a new session snapshot materializes`
  - 变更理由：同上。
- `plugins/plugins/omnimux/src/client/workbench.test.js` :: `collectTabs / isSeedFilesTab / tabIsOpen walk split trees`
  - 变更理由：`collectTabs` / `isSeedFilesTab` / `tabIsOpen` 已随旧分屏树快照结构退役。
- `plugins/plugins/omnimux/src/client/workbench.test.js` :: `default seed cleanup is a safe no-op when storage or service capabilities are unavailable`
  - 变更理由：`clearInitialFilesSeed` 已随 `betterSidebar` 退役。
- `plugins/plugins/omnimux/src/client/workbench.test.js` :: `default seed cleanup is once per session so a user-opened Files tab stays open`
  - 变更理由：同上。
- `plugins/plugins/omnimux/src/client/workbench.test.js` :: `default seed cleanup safely ignores no-session and non-seed snapshots`
  - 变更理由：同上。
- `plugins/plugins/omnimux/src/client/workbench.test.js` :: `getFocus keeps gui intent when stale collapsed-rail width looks like split (#356)`
  - 变更理由：依赖旧 `attachStore`/`store.width` 几何推测；原生 `getWorkbenchFocus` 直接读 `isFullscreen()` 与意图记录。
- `plugins/plugins/omnimux/src/client/workbench.test.js` :: `gui + left collapse → width = viewport − collapsedRail`
  - 变更理由：依赖已退役的 `syncWorkbenchGuiWidth(store)` 与 `store.reduce`。
- `plugins/plugins/omnimux/src/client/workbench.test.js` :: `gui collapse settle never leaves 16px gutter (panel = viewport − 56)`
  - 变更理由：依赖已退役的 `store.reduce` 与旧 `betterSidebar` 宽写入。
- `plugins/plugins/omnimux/src/client/workbench.test.js` :: `illegal split widths are not persisted`
  - 变更理由：依赖旧 `betterSidebar.subscribeState` 宽持久化机制，已随 `betterSidebar` 退役。
- `plugins/plugins/omnimux/src/client/workbench.test.js` :: `left-rail collapse sync does not call setConversationCollapsed (#372 gate)`
  - 变更理由：迁移至原生 `api.syncGuiWidth` 与 `sidebarRight` 桩，保留不调用 `setConversationCollapsed` 的核心断言。
- `plugins/plugins/omnimux/src/client/workbench.test.js` :: `missing session leaves the old stage and details intact while showing a cue`
  - 变更理由：夹具从旧 `betterSidebar` 迁移为原生 `sidebarRight` / `sidebarRightTabs`，保留提示与阶段保护断言。
- `plugins/plugins/omnimux/src/client/workbench.test.js` :: `open failure async-false preserves existing stage, details and seed`
  - 变更理由：原生 `sidebarRight.openTab` 为同步 void 调用，不再返回 async false。
- `plugins/plugins/omnimux/src/client/workbench.test.js` :: `open failure false preserves existing stage, details and seed`
  - 变更理由：同上。
- `plugins/plugins/omnimux/src/client/workbench.test.js` :: `open failure no-provider preserves existing stage, details and seed`
  - 变更理由：夹具改为 `bindWorkbenchDeps({ sidebarRight: null })`，保留阶段与 details 保护断言。
- `plugins/plugins/omnimux/src/client/workbench.test.js` :: `open failure not-ready preserves existing stage, details and seed`
  - 变更理由：原生 `sidebarRight` 无旧 `snapshot.sessionId` 就绪检查。
- `plugins/plugins/omnimux/src/client/workbench.test.js` :: `open failure rejection preserves existing stage, details and seed`
  - 变更理由：原生 `sidebarRight.openTab` 为同步 void 调用，同步 throw 路径已保留。
- `plugins/plugins/omnimux/src/client/workbench.test.js` :: `open failure throw preserves existing stage, details and seed`
  - 变更理由：夹具改为原生 `sidebarRight.openTab` 抛错并返回 `false`（符合原生错误边界）。
- `plugins/plugins/omnimux/src/client/workbench.test.js` :: `open failure unregistered preserves existing stage, details and seed`
  - 变更理由：夹具改为清空原生 `sidebarRightTabs` 注册表，保留阶段与 details 保护断言。
- `plugins/plugins/omnimux/src/client/workbench.test.js` :: `openWorkbench expands collapsed sidebarRight on preserveLayout reopen unless reveal is false (#1137)`
  - 变更理由：夹具从旧 `betterSidebar` 迁移为纯原生 `sidebarRight` / `sidebarRightTabs`，保留全部 4 组展开与 `reveal: false` 断言。
- `plugins/plugins/omnimux/src/client/workbench.test.js` :: `openWorkbench exposes provider async false without changing focus`
  - 变更理由：原生 `sidebarRight.openTab` 为同步 void 调用。
- `plugins/plugins/omnimux/src/client/workbench.test.js` :: `openWorkbench exposes provider false without changing focus`
  - 变更理由：同上。
- `plugins/plugins/omnimux/src/client/workbench.test.js` :: `openWorkbench exposes provider rejection without changing focus`
  - 变更理由：同上。
- `plugins/plugins/omnimux/src/client/workbench.test.js` :: `openWorkbench exposes provider throw without changing focus`
  - 变更理由：同上（同步 throw 行为由 `open failure throw` 与 `native-dual-stack.test.js` 覆盖）。
- `plugins/plugins/omnimux/src/client/workbench.test.js` :: `openWorkbench forwards app instance identity without replacing its registered type`
  - 变更理由：夹具改为原生 `sidebarRight.openTab(kind, { params })`，断言参数完整透传。
- `plugins/plugins/omnimux/src/client/workbench.test.js` :: `openWorkbench preserveLayout does not change focus (Issue #2516)`
  - 变更理由：夹具改为原生 `sidebarRight`，断言 `preserveLayout: true` 不修改 `isFullscreen()` / `isExpanded()`。
- `plugins/plugins/omnimux/src/client/workbench.test.js` :: `openWorkbench refuses an unregistered app without opening or closing seed tabs`
  - 变更理由：夹具改为原生 `sidebarRightTabs` 未注册断言，确保不调用 `open`/`close`。
- `plugins/plugins/omnimux/src/client/workbench.test.js` :: `openWorkbench returns false without better-sidebar and does not throw`
  - 变更理由：更名为 `openWorkbench returns false without native sidebarRight and does not throw`。
- `plugins/plugins/omnimux/src/client/workbench.test.js` :: `openWorkbench switches focus mode to default per tab without cross-tab leakage`
  - 变更理由：夹具改为原生 `sidebarRight` / `sidebarRightTabs`，保留默认 `gui` 焦点断言。
- `plugins/plugins/omnimux/src/client/workbench.test.js` :: `openWorkbench uses human title fallback when getTab has no title (#345)`
  - 变更理由：原生标题解析归属 `@omnimux/client-shared/native-workbench-tab`，纯标题回退逻辑仍由 `resolveWorkbenchTabTitle prefers opts, then getTab, then human fallback (#345)` 保留。
- `plugins/plugins/omnimux/src/client/workbench.test.js` :: `openWorkbench waits for provider completion before reporting success`
  - 变更理由：旧 `betterSidebar` 异步 `openTab` 已退役。
- `plugins/plugins/omnimux/src/client/workbench.test.js` :: `openWorkbench without current session does not create a session or claim overlay`
  - 变更理由：夹具改为原生 `sidebarRight` / `sidebarRightTabs`，保留不自动建会话/不 claim overlay 断言。
- `plugins/plugins/omnimux/src/client/workbench.test.js` :: `registration readiness does not redirect after provider changes`
  - 变更理由：夹具改为原生 `sidebarRight` 换绑，保留重定向中止断言。
- `plugins/plugins/omnimux/src/client/workbench.test.js` :: `registration readiness does not redirect after session changes`
  - 变更理由：夹具改为原生 `mounted` 切换，保留重定向中止断言。
- `plugins/plugins/omnimux/src/client/workbench.test.js` :: `setWorkbenchFocus chat forces middle conversation open (right-closed session view)`
  - 变更理由：夹具改为原生 `sidebarRight`，保留收起右栏强制展开会话栏断言。
- `plugins/plugins/omnimux/src/client/workbench.test.js` :: `setWorkbenchFocus chat/gui/split writes panel geometry and restores split width`
  - 变更理由：夹具改为原生 `sidebarRight`，断言 `gui`/`split`/`chat` 正确驱动 `isFullscreen()` / `isExpanded()` 与 `getConversationCollapsed()`。
- `plugins/plugins/omnimux/src/client/workbench.test.js` :: `sidebar session may catch up before navigation commits`
  - 变更理由：依赖旧 `waitForSidebarSession`；原生等待由 `non-session-open.test.js` 覆盖。
- `plugins/plugins/omnimux/src/client/workbench.test.js` :: `sidebar session timeout preserves navigation safety and cannot open late`
  - 变更理由：同上。
- `plugins/plugins/omnimux/src/client/workbench.test.js` :: `split + left collapse only clamps; mode stays split; convCollapsed stays false`
  - 变更理由：依赖已退役的 `syncWorkbenchGuiWidth(store)` 与 `store.reduce`。
- `plugins/plugins/omnimux/src/client/workbench.test.js` :: `successful open commits old seed cleanup only after confirmation`
  - 变更理由：旧 Files 种子清理已随 `betterSidebar` 退役。
- `plugins/plugins/omnimux/src/client/workbench.test.js` :: `sweepRetiredWorkbenchTabs: 同一会话晚到的旧 Tab 仍会被补扫`
  - 变更理由：原生 `sweepRetiredWorkbenchTabs` 无服务级幂等封盘集合，每次调用均扫描当前会话 `openTabs`（已在 `native-dual-stack.test.js` 覆盖）。
- `plugins/plugins/omnimux/src/client/workbench.test.js` :: `sweepRetiredWorkbenchTabs: 幂等按会话记，切到仍带旧 Tab 的会话不漏扫`
  - 变更理由：同上。
- `plugins/plugins/omnimux/src/client/workbench.test.js` :: `sweepRetiredWorkbenchTabs: 快照未物化时不做任何关闭，也不打标记`
  - 变更理由：同上。
- `plugins/plugins/omnimux/src/client/workbench.test.js` :: `sweepRetiredWorkbenchTabs: 自动关闭已下线的任务表单与社交采收残留 Tab`
  - 变更理由：夹具迁移至原生 `openTabs`，保留精确关闭断言。
- `plugins/plugins/omnimux/src/client/workbench.test.js` :: `sweepRetiredWorkbenchTabs: 自动关闭已归档的 omnimux-device 残留 Tab，不误伤 omnimux-social 与活跃 Tab`
  - 变更理由：夹具迁移至原生 `openTabs`，保留精确关闭断言。
- `plugins/plugins/omnimux/src/client/workbench.test.js` :: `sweepRetiredWorkbenchTabs: 自动关闭已退役的 accounts/publish/pibrowse 残留 Tab，不误伤活跃 Tab`
  - 变更理由：夹具迁移至原生 `openTabs`，保留精确关闭断言。
- `plugins/plugins/omnimux/src/client/workbench.test.js` :: `sweepRetiredWorkbenchTabs: 返回关闭数、幂等、不误伤其它 type、失败不冒泡`
  - 变更理由：夹具迁移至原生 `openTabs`，保留返回关闭数与幂等断言。
- `plugins/plugins/omnimux/src/client/workbench.test.js` :: `syncWorkbenchGuiWidth clamps oversized width even after mode was clobbered to split`
  - 变更理由：依赖已退役的 `store.reduce` 宽度夹紧。
- `plugins/plugins/omnimux/src/client/workbench.test.js` :: `syncWorkbenchGuiWidth clamps split width so the conversation column keeps its min (360px)`
  - 变更理由：同上。
- `plugins/plugins/omnimux/src/client/workbench.test.js` :: `syncWorkbenchGuiWidth expands gui when left rail collapses`
  - 变更理由：同上。
- `plugins/plugins/omnimux/src/client/workbench.test.js` :: `syncWorkbenchGuiWidth never clamps gui / collapsed middle column`
  - 变更理由：同上。
- `plugins/plugins/omnimux/src/client/workbench.test.js` :: `syncWorkbenchGuiWidth resizes gui panel after left rail width changes`
  - 变更理由：同上。
- `plugins/plugins/omnimux/src/client/workbench.test.js` :: `syncWorkbenchGuiWidth suspends clamping while user is actively dragging`
  - 变更理由：同上。
- `plugins/plugins/omnimux/src/client/workbench.test.js` :: `workbench module reload refreshes binding closures without replacing the global API`
  - 变更理由：夹具迁移至原生 `sidebarRight` / `sidebarRightTabs`，保留 HMR 闭包刷新断言。
- `plugins/packages/client-shared/test/native-tab-registry.test.mjs` :: `registerNativeWorkbenchTab registers and disposes dedupeKey on __omnimuxWorkbench`
  - 原断言：校验 `registerNativeWorkbenchTab` 经由 `window.__omnimuxWorkbench.registerTabDedupeKey` 注册/注销 `dedupeKey`。
  - 变更理由：Phase 3 将跨包 `dedupeKey` 注册表收口到 `globalThis[Symbol.for('omnimux.nativeTabDedupeKeys')]`（通过 `registerNativeTabDedupeKey` / `getNativeTabDedupeKey` 读写），避免消费插件早于 Hub 加载时丢失自定义去重键。
  - 新期望证据：分别在无 Hub 全局与有 Hub 全局两种加载顺序下断言 `getNativeTabDedupeKey('omnimux-clip:studio') === dedupeKey`，并在幂等 `dispose()` 后返回 `undefined`。
- `plugins/plugins/omnimux/src/client/retire-omnimux-device.e2e.test.js` :: `E2E: sweepRetiredWorkbenchTabs closes stale omnimux-device tabs without closing omnimux-social and resolves pinned rail without legacy device`
  - 原断言：向 `sweepRetiredWorkbenchTabs(service)` 传入旧 `betterSidebar` 形状的 `{ getSnapshot, closeTab }` 参数并断言返回 2。
  - 变更理由：Phase 3 移除 `sweepRetiredWorkbenchTabs` 的旧 `service` 参数，改为直接读取已绑定的原生 `sidebarRight`（`mounted` / `openTabs` / `close`）。
  - 新期望证据：通过 `bindWorkbenchDeps({ sidebarRight })` 绑定原生桩，无参调用 `sweepRetiredWorkbenchTabs()`，断言返回 2 且仅关闭 `['tab:dev-lib', 'tab:dev-wb']`。

### Phase 4（彻底退役 `dsh-better-sidebar` 与 `sidebar-support-identity.json`）

Phase 4 将 `dsh-better-sidebar` 从 `app/config/plugin-tiers.json#tiers.infrastructure` 迁入 `tiers.retired`，从 `app/dsh-desktop-next/package.json` 的 `dependencies` 与 `dsh.protectedBundles` 中移除，删除 vendored tarball、patch、补丁构建脚本与 `plugins/scripts/sidebar-support-identity.json`，并移除各脚本与测试对已退役支持包的强依赖。下列既有用例因目标契约变化而改名、更新断言或随退役机制删除：

- `app/scripts/plugin-tiers.test.mjs` :: `keeps the sidebar as infrastructure rather than a marketable product plugin`
  - 变更理由：`dsh-better-sidebar` 已迁入 `tiers.retired`，不再属于 `infrastructure` 或 `preinstalledPlugins()`。
  - 新期望证据：更名为 `keeps dsh-better-sidebar retired rather than preinstalled or marketable`，断言不在 `infrastructure`/`preview`/`marketablePlugins()`/`preinstalledPlugins()` 中，且位于 `tiers.retired`。
- `app/scripts/plugin-tiers.test.mjs` :: `reads the shipped config with the expected tiers`
  - 变更理由：补齐 `tiers.retired.includes('dsh-better-sidebar')` 断言。
  - 新期望证据：保留全部既有档位断言并验证 `dsh-better-sidebar` 位于 `tiers.retired`。
- `app/scripts/build-plugin-provenance.test.mjs` :: `keeps only the plugins a release ships`
  - 变更理由：`dsh-better-sidebar` 不再随桌面包发布。
  - 新期望证据：改用 `dsh-community-market` 验证 `dsh-` 前缀受管匹配逻辑。
- `app/scripts/protected-bundles-compat.test.mjs` :: `dsh-desktop-next: dsh.protectedBundles stays aligned with plugin-tiers.json and guards both bundles and plugin rows on fresh install`
  - 变更理由：`dsh.protectedBundles` 现仅包含 `["omnimux"]`。
  - 新期望证据：移除 `dsh-better-sidebar` / `include:better-sidebar` 夹具，继续校验 `include:omnimux` 的受保护只读行为。
- `app/scripts/protected-bundles-compat.test.mjs` :: `dsh-desktop-next: Dev omnimux:sync profile dependencies keep core bundles protected and shipped business bundles non-removable`
  - 变更理由：同上，Dev sync 夹具不再包含 `dsh-better-sidebar`。
  - 新期望证据：保留 `omnimux` 受保护与 `omnimux-workflow` 不可移除断言。
- `app/dsh-desktop-next/tests/plugin-detail-navigation.spec.ts` :: `hides core OmniMux base bundles, lists shipped business bundles without uninstall, and gates beta bundles by listedByDefault`
  - 变更理由：`dsh-better-sidebar` 已退出内置基础设施隐藏集合。
  - 新期望证据：移除 `dsh-better-sidebar` 断言与夹具行并同步更新后续下标，保留 `omnimux` 隐藏与业务插件启停/详情验证。
- `app/dsh-desktop-next/tests/shared/next-profile-upgrade.spec.ts` :: `keeps core and bundled defaults in order, carries over available beta opt-ins, and drops retired and alpha bundles`
  - 变更理由：`computeNextProfileBundles` 输出不再包含 `dsh-better-sidebar`。
  - 新期望证据：从预期数组移除 `'dsh-better-sidebar'`，保留其余有序核心/默认/beta 保留与退役剔除断言。
- `plugins/scripts/dev-upgrade-lock.test.mjs` :: `sync-to-app.sh and sync-stable.sh abort before build or mutation when Dev upgrade lock is active`
  - 变更理由：`plugins/scripts/sidebar-support-identity.json` 已删除。
  - 新期望证据：移除夹具中对该文件的拷贝，锁互斥中止断言保持不变。
- `plugins/scripts/sync-targets.test.mjs` :: `rejects an unowned node_modules self-reference before it can be moved to .ignored`
  - 变更理由：`plugins/scripts/sidebar-support-identity.json` 已删除。
  - 新期望证据：移除夹具拷贝并用字面量 `{ name: 'dsh-better-sidebar', version: '0.34.0-alpha.4', main: 'index.js' }` 保留非产品自引用拒绝回归。
- `plugins/plugins/omnimux/tests/e2e/comment-native.e2e.test.js` :: `1756 official native comment ready, full-text pre-step expansion, and removal`
  - 变更理由：`omnimux-viewer` 已直接注册至原生 `ui-sidebar-right`，不再安装 `dsh-better-sidebar` 桥接包。
  - 新期望证据：移除 `resolveSidebarBridge` 与 `sidebar.dir` 安装步骤，仅安装 `[staged.hub, staged.viewer, seed]`。
- `plugins/scripts/verify-profile-dependency-snapshots.test.mjs` :: `Desktop Next 应用通过 app.asar 提供内置 bundle，Profile 外部覆盖单插件时不产生假警告`
  - 变更理由：`inspectProfile` 已移除 `supportIdentity` 支持包漂移选项。
  - 新期望证据：去掉 `supportIdentity: SUPPORT_IDENTITY` 传入，保留 `app.asar` 内置 bundle 与零假警告断言。
- `plugins/scripts/verify-profile-dependency-snapshots.test.mjs` :: `受管快照被打回旧版本时硬失败，并指名包名、期望版本、实际版本与路径（#3835 真机缺陷）`
  - 变更理由：`dsh-better-sidebar` 与 `sidebar-support-identity.json` 已退役，支持包版本漂移校验不再适用（`--support-only` 保留兼容退出码 0 空操作）。
- `plugins/scripts/verify-profile-dependency-snapshots.test.mjs` :: `node_modules 已被旧版本覆盖时同样硬失败`
  - 变更理由：同上，随 `sidebar-support-identity.json` 退役移除。
- `plugins/scripts/verify-profile-dependency-snapshots.test.mjs` :: `快照与 node_modules 都与身份声明一致时通过`
  - 变更理由：同上，随 `sidebar-support-identity.json` 退役移除。
- `plugins/scripts/verify-profile-dependency-snapshots.test.mjs` :: `没有安装支持包的 profile 不因身份文件而失败`
  - 变更理由：同上，随 `sidebar-support-identity.json` 退役移除。
- `plugins/scripts/verify-profile-dependency-snapshots.test.mjs` :: `身份声明不可读时指名失败，不静默放行`
  - 变更理由：同上，随 `sidebar-support-identity.json` 退役移除。
- `plugins/scripts/verify-profile-dependency-snapshots.test.mjs` :: `真身份文件可读，且版本是精确 semver（单一真源不得缺声明）`
  - 变更理由：同上，随 `sidebar-support-identity.json` 退役移除。
- `plugins/scripts/task-runtime-install.test.mjs` :: `the desktop uses the exact vendored sidebar from the support identity`
  - 变更理由：`app/dsh-desktop-next/package.json` 不再依赖 vendored `dsh-better-sidebar`，`sidebar-support-identity.json` 已删除。
- `plugins/scripts/task-runtime-install.test.mjs` :: `a same-version upstream sidebar is refused when the candidate lacks the patched build`
  - 变更理由：`resolveTaskSidebarPackage` 仅用于已退役的 vendored `dsh-better-sidebar` 补丁包解析，已移除。
- `plugins/scripts/task-runtime-install.test.mjs` :: `sidebar support gate reads the identity file when no identity argument is given`
  - 变更理由：`readSidebarSupportIdentity` 默认读取已删除的 `sidebar-support-identity.json`；现要求调用方显式传入 `identity`（缺失抛 `TEST_ENV_INSTALL_SUPPORT_IDENTITY_REQUIRED`）。
- `plugins/scripts/task-runtime-install.test.mjs` :: `the shipped support package needs no peer exemption on the running host`
  - 变更理由：随仓库不再随包分发 vendored `dsh-better-sidebar`，移除该实包豁免断言；其余 13 项通用 `compatibility.json` 豁免与 `readHostRuntimeVersion` 测试通过 `supportFixture(t)` 全部保留并通过。
- `plugins/scripts/task-runtime-install.test.mjs` :: `a declaration for another host generation or an expired review refuses instead of granting`
  - 变更理由：夹具从读取已删除的 `sidebar-support-identity.json` 切换为 `supportFixture(t)` 并显式传入 `identity`。
  - 新期望证据：保留跨世代 `stale` 与超期拒绝断言，以及不产生半有效 `compatibility.json` 与 `isReviewFresh` 边界检查。
- `plugins/scripts/task-runtime-install.test.mjs` :: `a declared exemption is written exactly as the host reads it, keyed by package and host`
  - 变更理由：同上，切换为 `supportFixture(t)` 物理临时 manifest 并显式传入 `identity`。
  - 新期望证据：保留 `compatibility.json` 内容、`0o600` 权限、SHA-256 与精确 `package@version` 格式断言。
- `plugins/scripts/task-runtime-install.test.mjs` :: `a peer exemption never touches the admitted package payload or archive checks`
  - 变更理由：同上，切换为 `supportFixture(t)` 并在 `assertSidebarSupportIdentity` 调用中显式传入 `identity`。
  - 新期望证据：保留支持包字节哈希不变与版本漂移拒绝断言。
- `plugins/scripts/task-runtime-install.test.mjs` :: `an existing compatibility file is never overwritten by the installer`
  - 变更理由：同上，切换为 `supportFixture(t)` 并显式传入 `identity`。
  - 新期望证据：保留 `TEST_ENV_INSTALL_SUPPORT_EXEMPTION_CONFLICT` 与现有文件内容不变断言。
- `plugins/scripts/task-runtime-install.test.mjs` :: `an undeclared support package is reported loudly and gets no exemption file`
  - 变更理由：同上，切换为 `supportFixture(t)` 并显式传入 `identity`。
  - 新期望证据：保留 `support_exemption_undeclared` 警告与不写入 `compatibility.json` 断言。
- `plugins/scripts/task-runtime-install.test.mjs` :: `peer exemptions never relax the support identity, and cannot be minted for another package`
  - 变更理由：同上，切换为 `supportFixture(t)` 并显式传入 `identity`。
  - 新期望证据：保留版本/包名不符拒绝与异包豁免不生效断言。
