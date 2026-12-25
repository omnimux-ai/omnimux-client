# Retire `dsh-better-sidebar` and Migrate Directly to Native `ui-sidebar-right`

Tracking Issue: [#1199](https://github.com/omnimux-ai/omnimux-client/issues/1199)

## Status

In progress (phased delivery: Phase 1 -> Phase 2A -> Phase 2B -> Phase 3 -> Phase 4).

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
