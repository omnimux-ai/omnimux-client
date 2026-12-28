# Upstream Sync Decision Log

This log records upstream synchronization decisions between OmniMux (`app/`) and upstream `deepseek-ai/deepseek-harness` / `anywhere-labs/deepseek-harness-desktop`, following the four-tier merge decision ladder (`auto-merge` / `template-resolve` / `user-confirm` / `reject`) declared in [app/AGENTS.md](../../AGENTS.md).

---

## DSH 0.4.0-rc.1 integration

- **Auto-merge**. Pin [DSH RC.1](https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.4.0-rc.1) at `a27af8b2726eccfcbdbffc1c79b5100248bb81bc`. Sync the official runtime and its dependency versions. The Alpha.2 to RC.1 delta reduces layout work in long conversations. Compaction reuses the previous supported reasoning effort when the summary uses the same model and provider. See the [upstream comparison](https://github.com/deepseek-ai/deepseek-harness/compare/dsh-v0.4.0-alpha.2...dsh-v0.4.0-rc.1).
- **Template-resolve**. Align the hub, browser, and viewer message source declarations with the [LLM type entry](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.4.0-rc.1/docs/upgrade-guide/v0.4.0-alpha.3/llm-type-map-declarations/guide.md) and replay the desktop patches. Verify chat width and scroll behavior against the [upstream transcript layout contract](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.4.0-rc.1/docs/upgrade-guide/v0.4.0-alpha.2/transcript-width-variables/guide.md).
- **User-confirm**. Move the three scan records to the RC.1 patch names, with the existing fingerprint and exact predicates. The model settings exception still requires the patch path and an exact full match. This integration targets Dev. Back up the app and data before upgrading it.
- **Retained behavior**. Computer Use and system input remain opt-in. Keep per-tool approval inside programs, verified local file drag, private workspace boundaries and private conversation filtering in project search. See the [acceptance criteria](../../../specs/dsh-040-rc1.spec.md).

## DSH 0.4.0-alpha.2 integration

- **Auto-merge**. Pin [DSH Alpha.2](https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.4.0-alpha.2) at `22f5e5ba5fe4990824a6d5101e75d752763d9ac0`. Rebuild the 449 official runtime archives for Desktop Next. The product channel name stays unchanged.
- **Template-resolve**. Update the plugin manager for the two-pane layout and adapt the session search, environment selection and completion events to the pinned Host. Keep shutdown acknowledgement and proxy behaviour. Drop the retired Ralph bundle patch. Rebuild the Agents Anywhere bridge from its pinned source.
- **User-confirm**. Accept the workspace, schedule and session format transition after a complete recovery archive. Reverting requires the earlier application and data together. Records added after the upgrade may be lost. Keep Computer Use and requests for system input opt-in, keep approvals for individual tools inside programs and allow local drag only with a verified local source. Move the three existing scan records to the matching patch names. The model check still requires both the path and the full identifier.
- **Reject**. Do not infer workspace membership from a shared directory, expose private Bot sessions in project search, or change the release channel for existing installations. See the [acceptance criteria](../../../specs/dsh-040-alpha2.spec.md).

## DSH 0.3.0-rc.5 integration

- **Auto-merge**. Track [DSH RC.5](https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.3.0-rc.5) at `42235f1263a2e7bd2e07617d27f498dcbb77a261`. This updates PowerShell execution when a description is absent and avoids inferring an exit status for commands moved to the background.
- **Template-resolve**. Rebuild the official runtime and replay the desktop patches. Retain the RC.4 Computer Use opt-in, approval checks, HTTP shutdown handling, and the existing proxy timeouts. Rebuild Better Sidebar and the Agents Anywhere bridge from their pinned source commits and align the two Bot release checks.
- **User-confirm**. Bind the three existing scan exceptions to the RC.5 patch names. Remove the RC.4 paths and keep the plugin manager fingerprint and conversation predicate. Require both the models patch path and an exact match of the compiled CSS or React identifier.
- **Reject**. Leave the 0.4 Alpha workspace storage transition and changed tool set out of this update. See the [acceptance criteria](../../../specs/dsh-030-rc5.spec.md).

## DSH 0.3.0-rc.4 integration — [#1000](https://github.com/omnimux-ai/omnimux-client/issues/1000)

- Pin the [official RC.4 release](https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.3.0-rc.4) at `22a53e17f6b4c38096bfa655da76c46f2f9887b3`. Rebuild all 444 archives with the official build profile and replay the desktop compatibility patches. Update both dependency locks, the bundled plugin fingerprints, and the Bots runtime checks.
- Use the desktop baseline at `43040b098`. Keep the localized command controls, the single Web entry for Computer Use, and the installed-package detail lookup for hidden core bundles. Preserve the shipped Bot registration and cleanup checks. Exercise the Web bundle contract against the active desktop shell after removal of the legacy shell tests and fs-ext support.
- Keep Computer Use off by default with [DP-011](../../../docs/desktop-patches.md). Preserve explicit choices, the upstream first-use prompt, and the approval flow. The Loader evaluates and validates legacy preview and system-input expressions. A dynamic value may fail validation after the selection has migrated.
- Store a manual Computer Use switch change with the Profile's own preferences. Removing a shared preview setting reveals the previous local value or its absence.
- Rebuild Better Sidebar 0.34.0-alpha.4 from `168ac3443194e1e65f6e84fa17e489455cdd1b95` and the Agents Anywhere bridge from `c331148fa022776c21f89ee3368240889a2a8d87` against RC.4.
- Update three existing scanner records to the exact RC.4 patch names for the plugin manager, conversation, and model settings. Retain their fingerprint and content predicates. See the [upgrade checks](../../../specs/dsh-030-rc4.spec.md).

## 2026-12-23 — Post-RC.4 local runtime patches (DP-012 / DP-013)

- **#1115 (`DP-012`)**: Extended `app/patches/dsh@0.3.0-rc.4.patch` to pass `options.cancelPendingHttpOnShutdown` into `disposeProxy()` after Host plugin teardown so dangling HTTP requests do not stall desktop shutdown or update handoff. Verified with `cd app && corepack yarn workspace dsh-desktop-next vitest run tests/shared/system-proxy-egress.spec.ts tests/shared/packaged-windows-exit.spec.ts`.
- **#1115 / #1121 (`DP-013`)**: Extended `app/patches/dsh-http-proxy@0.3.0-rc.4.patch` to install the bundled `undici` 8 dispatcher on both proxied and direct policies, raise default `connectTimeout` and `keepAliveTimeout` to `30_000` ms (overridable via `DispatcherOptions`), preserve per-dispatch `allowH2: false`, and call `direct.destroy()` / `agent.destroy()` when `cancelPending === true`. Registered in [desktop-patches.md](../../../docs/desktop-patches.md). Verified with `cd app && corepack yarn workspace dsh-desktop-next vitest run tests/shared/system-proxy-egress.spec.ts`.

## 2026-12-15 — DSH 0.3.0-rc.2 integration baseline

- Pin the [official release](https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.3.0-rc.2) at `3c8592f5417a5cb74e52832ac656260f3a3b58ee`. Rebuild the runtime from this tag (444 archives, down from 446). The standalone CUA bundle and client rewind package are retired. Update both workspaces, the patch set and the Bots release checks together.
- Preserve legacy YAML aliases and null defaults in the app-boot patch. For profiles which selected the retired package, persist the enabled option and mark the migrated row. Higher layers that set only preview options inherit that choice. Explicit settings still take precedence. Reject invalid literal boolean preferences before consuming the old selection. Both migration and manual switch edits leave home and launch files untouched. For profiles without a previous selection, only a manual toggle records the new preference. A shared preview-only setting preserves each profile’s choice. When the edited row defines a YAML anchor, the editor appends a separate override so existing references keep their original values. The configuration editor validates the new value against all layers. Reject symbolic links before replacing individual profile files. Apply the desktop App Cast restriction after all layers.
- After restart, the Bots roster may arrive before the Host session list. A missing session triggers a shared catalog refresh. The Workspace patch lets the explicit choice settle before restoring a default session. A subsequent navigation cancels the pending selection. If the requested Bot is unavailable during startup, reuse the session already prepared for automatic restoration.
- Use the built-in Computer Use setting. Preserve the previous opt-in through the first Host migration and keep App Cast disabled. The desktop command and permission controls remain separate from the upstream switch.
- Rebuild Better Sidebar from `168ac3443194e1e65f6e84fa17e489455cdd1b95` and the AA bridge from `c331148fa022776c21f89ee3368240889a2a8d87` against RC.2. Keep dshmarket 1.88.0 and the current release tiers. Move the approved plugin manager example-path record to the renamed patch with its existing fingerprint. Move both vendored scan records to the matching RC.2 filenames and update the exact generated CSS class identifier.

## 2026-12-12 — [#845](https://github.com/omnimux-ai/omnimux-client/issues/845) DSH 0.3.0-alpha.1

- Pin the official tag at `741a7ae1a55f760398cf93ae3fd9dbd97cb07e90` and use all 446 artifacts from its official DSH build. Before packing, normalize the Inspector’s generated CSS region comments to upstream-relative module names, leaving executable code unchanged. Preserve per-file historical references for Desktop sources that differ from the new checkout.
- Adapt the existing shell to React 19.3.1, SessionData, SessionStore and the native tool registry. Keep the OmniMux release tiers, identity and updater. Review local deltas against the packed bytes, including skill discovery and layout.
- For the native More and account menus, return keyboard focus to the active OmniMux rail trigger. This keeps portaled menus attached when the original DSH sidebar is an inert drawer. Read the product login state from the verified response body. Test both drawer states and the transition from a wide editor to a narrow window.
- Build Better Sidebar 0.34.0-alpha.4 with the local patch, pin dshmarket 1.88.0 and stage the AA bridge from `c331148fa022776c21f89ee3368240889a2a8d87`. Preserve local channel policy and profile recovery. See the [acceptance matrix](../../../specs/dsh-030-alpha1.spec.md).

## 2026-11-29 — Issue #478 Kernel Upgrade to DSH 0.2.3-alpha.2 + dsh-desktop master (52519017a0)

- **Decision (`auto-merge` / `template-resolve` / `user-confirm`)**: Adopted Route A — pinned `app/deepseek-harness` submodule to `dsh-v0.2.3-alpha.2` (`4b399c39a6d1479cd84ca591b4d7c88e24d38a96`) and merged upstream `anywhere-labs/dsh-desktop` `master` (`52519017a0a202aa16c9f618d8d6839b3c2c5653`), upgrading Electron to `44.11.5`, Node engine to `^24.22.3` (`24.22.3` in workflows), `dshmarket` to `1.80.0` (with upstream patch), and `@agents-anywhere/dsh-bridge-next` to `2.2.0-desktop.c3c9f17b0bdd4.r1dfd55f5`.
- **Vendor runtime & unified dependencies**: Synced and verified 398 vendored tarballs under `app/vendor/dsh-runtime/0.2.3-alpha.2/`. Unified Cordis/Schemastery prerelease resolution via both `app/package.json#resolutions` and `pnpm-workspace.yaml#overrides` (`@deepseek-ai/cordis@4.2.0-alpha.1`, `@deepseek-ai/cosmokit@1.10.0-alpha.1`, `@deepseek-ai/schemastery@3.20.0-alpha.1`, `@deepseek-ai/cordis-plugin-{group,include,loader}@1.2.0-alpha.1`, `@deepseek-ai/cordis-plugin-timer@1.3.0-alpha.1`) to avoid duplicate runtime instances against newer `*.alpha.2` registry resolutions.
- **WebServer `authPolicy` & `PeerScope` audit**: `dsh-host-webserver@0.2.3-alpha.2` defaults unannotated routes to `auth: 'required'`. Confirmed `omnimux-browser` already annotates public/pairing endpoints (`auth: 'anonymous'` vs `'required'`), and kept all same-origin OmniMux plugin routes (`omnimux-viewer`, `omnimux-assets`, `omnimux-clip`, `omnimux-publish`, etc.) fail-closed without loosening any route to `'anonymous'`.
- **`dsh-better-sidebar` `v0.34.0-alpha.1` rebase (`96d6ef4442a68e5f7ee75d95f24999c03a7597af`)**: Rebased `omnimux.patch` onto `v0.34.0-alpha.1`; kept `ensureWorkspacePath` self-contained inside `html-preview-resource.ts` (`resolveTarget` + `realpath` + `O_NOFOLLOW` containment checks) rather than editing `path-security.ts`, and aligned `market-manifest.spec.ts` allowlist to `['acorn', 'css-tree', 'es-module-lexer', 'parse5', 'saxes', 'ws', 'yaml']` (user-confirmed).
- **Desktop patches & test harnesses**: Re-verified all 32 patches (`DP-005` `dsh-skill-filesystem@0.2.3-alpha.2.patch` restored permission error guards across both `readSkillText` and `readSkillTextFromFileSystem`, plus deduplicated `fs.stat`; `DP-007` and `protectedBundles` verified by bidirectional falsification; `dsh-client-ui-settings-account@0.2.3-alpha.2.patch` guarded `AccountMenu`'s `showLogin(false)` effect on `beginOmnimuxSignIn()` returning `true` so official `SignInDialog` stays open when OmniMux auth is absent). Updated `SystemPrompt` test harness in `omnimux-market/src/tests/expert-tool-scope.test.ts` to mount `SessionProjectionRegistry` required by `0.2.3-alpha.2`, and updated `omnimux-market/src/host.ts` to read `Symbol.for('cordis.root')` (`Context.root` in Cordis `4.2.0-alpha.1`) instead of `rawCtx.root`.

## 2026-11-23 · Issue #184 Stage 1 — Kernel Upgrade to `DSH 0.2.2-rc.5` + `dsh-desktop v2.0.24-next`

### 1. Version & Dependency Anchor

| Component | Previous Baseline | Target Anchor | Decision Tier |
| --- | --- | --- | --- |
| `app/deepseek-harness` submodule | `0.2.1-rc.3` (`1f81c047fc48fa190a683e469daa699857e9afe8`) | **`0.2.2-rc.5`** (`9c2670d3bce5275e0d1610272958121af87787bb`, tag `dsh-v0.2.2-rc.5`) | `user-confirm` (approved; `0.2.3-alpha.2` deferred) |
| Upstream `dsh-desktop` reference | Forked near `3c5db655ba98327f16c19bda43e46379a811f33c` (`v2.0.20-next`) | **`v2.0.24-next`** (`1224167a8b480cbdd143197051a60bcb9039d7d8`) | `user-confirm` (approved) |
| `@deepseek-ai/cordis` / `schemastery` | `4.0.5` / `^3.18.5` | **`4.1.0`** / **`^3.19.0`** | `auto-merge` |
| `@earendil-works/pi-ai` | `^1.1.0` (`pi-ai@1.1.0.patch`) | **`1.3.0`** (`pi-ai@1.3.0.patch`) | `auto-merge` |
| `@agents-anywhere/dsh-bridge-next` | `2.1.0-desktop.c46f5479651eb.r7504932a` | **`2.2.0-desktop.cb364f42d2f3f.r2afb7d8b`** (commit `b364f42d2f3fa19797f633ea05d3d43b2d6f6e4a`) | `auto-merge` |
| `dshmarket` | `1.73.8` | **`1.73.21`** | `auto-merge` |
| `dsh-better-sidebar` | `0.28.1` (`59131330bb837cf48dc4117b17c091998b595df0`) | **`0.32.1`** (`06d21351a50b60063010c178590fc24ecd76fb74`) | `user-confirm` (rebased `omnimux.patch`) |
| `engines.node` / `electron` | `^22.19.0 \|\| >=24.0.0` / `44.7.0` | **`>=24.9.0`** / **`44.7.0`** (unchanged) | `auto-merge` |
| Pin files | `dsh-version.json`, `app/upstream.json`, `PROVENANCE.json` | Updated active channel to `next` (`0.2.2-rc.5`); kept `stable` (`0.2.1-rc.3`) frozen | `template-resolve` |

### 2. Shell Topology & Legacy Decoupling

- **`app/dsh-desktop-next` (active shell)**: 3-way merged from `3c5db655ba98` → `v2.0.24-next`. Preserved all OmniMux brand identity (`src/product-identity.ts`, `OmniMux` / `ai.omnimux.desktop` / `.omnimux`, icons, wordmark), R2/CDN update & macOS signing pipeline (`scripts/mac-signature-cache.ts`, `scripts/release-mac-all.ts`, `scripts/sign-packaged.ts`, `scripts/summarize-packaging.ts`), `DesktopLaunchAnalytics`, `NativeFilePicker`, `workspace-dependencies` (Office skills excluded; updated `cordis.patch.yml` and `runtime-file-policy.ts` from `office-to-pdf` → `office-kit` + `tool-office`), and `onboarding.desktop.runtime` child slot (moved into `dsh-desktop-next/src/client/onboarding.tsx` with upstream `OnboardingStyleScope`).
- **`app/dsh-plugin-desktop` (legacy shell)**: Frozen at `0.2.1-rc.3` following upstream `v2.0.24-next`. Directory retained; only 6 pure-upstream shared helper modules imported by `dsh-desktop-next` (`src/recovery-copy.ts`, `src/native-ui/recovery/App.tsx`, `src/native-ui/components/ui/scroll-area.tsx`, `scripts/package-linux.ts`, `scripts/package-mac.ts`, `build/installer.nsh`, `build/installer-directories.nsh`) were aligned with `v2.0.24-next`.
- **Shared scaffolding decoupled**: Migrated canonical `build-patched-sidebar` from `app/dsh-plugin-desktop/scripts/better-sidebar/` to `app/scripts/better-sidebar/build-patched-sidebar.mts` (updated to `0.32.1`), leaving a thin re-export wrapper in the frozen legacy path.
- **Rejected upstream additions**: `dsh-plugin-desktop-beta` workspace, `dsh-tokens-anywhere` workspace, `scripts/test-beta-variant.*`, `scripts/verify-desktop-variants.mjs`, and `dsh-desktop-next/src/host/office.ts` (`reject` per OmniMux product scope).

### 3. Desktop UI Patches (`docs/desktop-patches.md`, DP-001 ~ DP-004)

| ID | Decision | Summary |
| --- | --- | --- |
| **DP-001** | Keep & refactor fullscreen (`user-confirm`) | Preserved macOS expanded sidebar brand lift in `app/dsh-desktop-next/src/client/styles.ts`. Refactored `[data-fullscreen]` rule from `padding-left: 4px; margin-right: 44px` to `padding-left: 44px; margin-right: 0` to clear `0.2.2-rc.5`'s left-aligned fullscreen toggle (`justify-content: flex-start` in `SidebarRoot.module.css`). |
| **DP-002** | Keep + adopt upstream drag fix (`auto-merge`) | Preserved Settings nav `40x164` scroll geometry and merged upstream `v2.0.24-next`'s `html[data-platform='darwin'] [data-plugin-bar][data-natural] [data-window-drag]::after` drag correction. |
| **DP-003** | Retired (`UPSTREAM_FIXED` → deleted) | Removed from `plugins/plugins/omnimux/src/client/conversation-box.js` and `docs/desktop-patches.md`. `DSH 0.2.2-rc.5` `AppFrame` + `ConversationRoot` natively publish and consume `--dsh-frame-leading-clearance` (`160px` macOS windowed / `84px` fullscreen). |
| **DP-004** | Keep — Route B (`user-confirm`) | Retained in `plugins/plugins/omnimux/src/client/sidebar-toggle-topbar.js` under Route B: hides `[data-shell-leading]` while `html[data-omnimux-sidebar-toggle-topbar]` is active and drops macOS traffic-light left offset in `html[data-fullscreen]` so the collapsed two-button cluster right edge stays within official clearances (`156px <= 160px` windowed, `80px <= 84px` fullscreen). Required because `dsh-better-sidebar@0.32.1` workbench body-portal (`z-index: 40`) and fullscreen right panel (`z-index: 30`) sit above `.leadingSeat` (`z-index: 15`), and `sidebar-toggle-topbar.js` owns the OmniMux collapsed multi-entry new-session menu (`openCollapsedNewMenuAt`) and split-ratio coordination. |

### 4. Complete Patch Governance (38 Local Patches + 16 Upstream New Patches)

#### 4.1 Class A — Deleted / Retired for `0.2.2-rc.5`

| Patch File | Disposition | Rationale |
| --- | --- | --- |
| `app/patches/dsh-better-sidebar/0.14.0/omnimux.patch` | **Deleted** | Obsolete unreferenced version. |
| `app/patches/dsh-better-sidebar/0.18.0/omnimux.patch` | **Deleted** | Obsolete unreferenced version. |
| `app/patches/dsh-better-sidebar/0.19.1/omnimux.patch` | **Deleted** | Obsolete unreferenced version. |
| `app/.yarn/patches/dshmarket-npm-1.38.1-775916754e.patch` | **Deleted** | Dead unreferenced patch. |
| `app/patches/open@11.0.1.patch` | **Deleted** | Upstream converged on `open@11.0.4.patch` (`#1672`). |
| `dsh-client-modules@0.2.1-rc.3.patch` | **Not carried to `0.2.2-rc.5`** (frozen legacy only) | Upstream dropped in `#1672`. |
| `dsh-client-ui-directory-picker-browse@0.2.1-rc.3.patch` | **Not carried to `0.2.2-rc.5`** (frozen legacy only) | Replaced by shell slot `dsh-desktop-next/src/client/directory-picker.ts`. |
| `dsh-client-ui-primitives@0.2.1-rc.3.patch` | **Not carried to `0.2.2-rc.5`** (frozen legacy only) | Fixed natively in `0.2.2-rc.5` `MarkdownText.module.css`. |
| `dsh-client-ui-settings-general@0.2.1-rc.3.patch` | **Not carried to `0.2.2-rc.5`** (frozen legacy only) | Replaced by native `settings.section.icon` slot. |
| `dsh-client-ui-settings-shell@0.2.1-rc.5` (`@0.2.1-rc.3.patch`) | **Not carried to `0.2.2-rc.5`** (frozen legacy only) | Superseded by `dsh-pwsh-local@0.2.2-rc.5.patch` + `dsh-sandbox-local@0.2.2-rc.5.patch`. |
| `dsh-client-ui-sidebar@0.2.1-rc.3.patch` | **Not carried to `0.2.2-rc.5`** (frozen legacy only) | Superseded by `0.2.2-rc.5` `shell.leading` refactor. |
| `dsh-hmr@0.2.1-rc.3.patch` | **Not carried to `0.2.2-rc.5`** (frozen legacy only) | Fixed natively in `0.2.2-rc.5` `package-manifest.ts`. |
| `dsh-plugin-package-inventory-deepseek@0.2.1-rc.3.patch` | **Not carried to `0.2.2-rc.5`** (frozen legacy only) | Fixed natively in `0.2.2-rc.5`. |
| `dsh-ptc-runtime-node@0.2.1-rc.3.patch` | **Not carried to `0.2.2-rc.5`** (frozen legacy only) | `dsh-desktop-next` runs Host on standalone Node; retained in `0.2.1-rc.3` resolutions solely while `dsh-plugin-desktop` remains frozen. |
| `dsh-subprocess-local@0.2.1-rc.3.patch` | **Not carried to `0.2.2-rc.5`** (frozen legacy only) | Same as `dsh-ptc-runtime-node`. |

#### 4.2 Class B — Upgraded / Retained Upstream Patches (20)

- **12 DSH runtime patches upgraded to `@0.2.2-rc.5.patch`** (matching upstream `v2.0.24-next` verbatim):
  `dsh@0.2.2-rc.5.patch`, `dsh-app-boot@0.2.2-rc.5.patch`, `dsh-client-ui-conversation@0.2.2-rc.5.patch`, `dsh-client-ui-plugin-manager@0.2.2-rc.5.patch`, `dsh-experimental-computer-use-cua-driver-native@0.2.2-rc.5.patch`, `dsh-experimental-inspector@0.2.2-rc.5.patch`, `dsh-fs-local@0.2.2-rc.5.patch`, `dsh-host-directory-picker-browse@0.2.2-rc.5.patch`, `dsh-host-open-in-app@0.2.2-rc.5.patch`, `dsh-plugin-manager@0.2.2-rc.5.patch`, `dsh-sandbox-windows-acl@0.2.2-rc.5.patch`, `dsh-web-app@0.2.2-rc.5.patch`.
- **1 third-party patch upgraded**: `pi-ai@1.3.0.patch` (replaces `pi-ai@1.1.0.patch` for `0.2.2-rc.5`; `pi-ai@1.1.0.patch` kept only for frozen `0.2.1-rc.3` resolutions).
- **7 third-party patches retained verbatim (at DSH 0.2 sync time)**: `@electron__osx-sign@1.3.3.patch`, `app-builder-lib@26.15.7.patch`, `fs-ext@2.1.1.patch` *(historical DSH 0.2 record — retired after DSH 0.3.0 replaced `fs-ext` with `@deepseek-ai/node-addon-system`, see #974)*, `node-pty@1.2.0-beta.15.patch`, `open@11.0.4.patch`, `pnpm@11.28.5.patch`, `vscode-ripgrep@1.18.0.patch`.

#### 4.3 Upstream `v2.0.24-next` New Patches Adopted (16 + 1 Frozen Legacy Sync)

- **16 new `0.2.2-rc.5` / third-party patches verified and adopted**:
  1. `dsh-api-session-controller@0.2.2-rc.5.patch`
  2. `dsh-client-ui-open-in-app@0.2.2-rc.5.patch`
  3. `dsh-client-ui-plugin-recommendations@0.2.2-rc.5.patch`
  4. `dsh-client-ui-schedule@0.2.2-rc.5.patch`
  5. `dsh-experimental-client-ui-cot-translation@0.2.2-rc.5.patch`
  6. `dsh-experimental-liveshare@0.2.2-rc.5.patch`
  7. `dsh-experimental-ralph-bundle@0.2.2-rc.5.patch`
  8. `dsh-experimental-session-search@0.2.2-rc.5.patch`
  9. `dsh-experimental-subagent-oar@0.2.2-rc.5.patch`
  10. `dsh-http-proxy@0.2.2-rc.5.patch`
  11. `dsh-plugin-detail@0.2.2-rc.5.patch`
  12. `dsh-pwsh-local@0.2.2-rc.5.patch`
  13. `dsh-sandbox-local@0.2.2-rc.5.patch`
  14. `dsh-session-reference@0.2.2-rc.5.patch`
  15. `dsh-storage-json@0.2.2-rc.5.patch`
  16. `meshcall@0.3.0.patch`
- **1 frozen legacy resolution patch synced**: `dsh-storage-json@0.2.1-rc.3.patch` (UTF-8 BOM tolerance referenced by upstream `0.2.1-rc.3` resolutions).

#### 4.4 Class C — High-Risk Custom Patches (3)

1. **`app/patches/dsh-better-sidebar/0.32.1/omnimux.patch`** (replaced `0.28.1/omnimux.patch`):
   - Rebased from `0.28.1` (`59131330`) onto `0.32.1` (`06d21351`, lockfile SHA-256 `c9373112...`).
   - Preserved 100% of OmniMux strict sandboxed `<HtmlPreview>` (zero sandbox escape hatch; `src/html-preview-*.ts`, `src/client/HtmlPreview.tsx`, `html.preview` RPC) and relative workspace link interception (`src/client/candidate-paths.ts`, `src/client/link-intercept.ts`, `openFileInSidebar`).
   - Dropped redundant OmniMux `audio`/`video` viewers and custom `parseByteRange` hunks because `dsh-better-sidebar@0.32.1` now natively ships the `media` viewer (`MediaPreview`) and RFC 7233 `byteRangeOf` (`206`/`416`) streaming.
   - Reduced patch surface from 41 files (99 KB) to 18 files (74 KB); verified clean apply, `pnpm run build`, and 97/97 targeted vitest tests.
2. **`app/.yarn/patches/dshmarket-desktop.patch`**:
   - Verified zero OmniMux-private diffs; adopted upstream `v2.0.24-next` patch for `dshmarket@1.73.21`.
3. **`app/patches/dsh-client-ui-settings-account@0.2.2-rc.5.patch`**:
   - Built cleanly on top of upstream `v2.0.24-next`'s `dsh-client-ui-settings-account@0.2.2-rc.5.patch` with minimal surgical replay of 3 OmniMux runtime customizations:
     - `AccountOnboarding` (`settings.models.sign-in`) delegation to `window.__omnimuxAuth.ensureLogin`;
     - `AccountMenu` (`settings.launcher`) OmniMux identity/avatar/sign-out bridge (`OMNIMUX_AUTH_GLOBAL` / `/omnimux/auth/status` / `/omnimux/avatar` / `/omnimux/auth/logout`);
     - `DesktopOnboardingEntry` (`fallback: globalThis.dshDesktopSetup ? null : renderNext()`), `DesktopOnboardingController` skip when `globalThis.dshDesktopSetup` is present, and `'onboarding.desktop.runtime'` slot typing in `lib/types/client/index.d.ts`.
   - **Zero-patch `contactFormUrl` configuration**: Removed both `contactFormUrl` URL hunks (`lib/index.js` and `lib/client.js`) from the patch and moved OmniMux's public feedback questionnaire URL to `app/dsh-desktop-next/cordis.patch.yml` (`id: ui-settings-account` → `config.contactFormUrl`), paired with a `webserver/index-inject` fallback guard in `app/dsh-desktop-next/src/extensions.ts` (rewriting only the untouched upstream default URL so user profile patches writing onboarding `step`/`completion` onto `ui-settings-account` — which perform whole-object `config` replacement in `cordis-plugin-include` — cannot revert `globalThis.__DSH_CONTACT_CONFIG__.contactFormUrl`).
   - Verified syntax with `node --check` and clean `git apply --check` on the pristine `0.2.2-rc.5` tarball.

### 5. Source-Level Boundary Clarifications (`DSH 0.2.2-rc.5` vs `0.2.3-alpha.1+`)

Auditing the pinned `0.2.2-rc.5` submodule (`9c2670d3bce5275e0d1610272958121af87787bb`) against `0.2.3-alpha.1+` upgrade notes confirmed the following exact boundaries:

| Surface | Actual `0.2.2-rc.5` Source State | `0.2.3-alpha.1+` Shift | OmniMux Dual-State Handling |
| --- | --- | --- | --- |
| `connection.requestRejection` & WebServer route `auth` | `ctx.connection.requestRejection(req)` is still live (`packages/client/connection/src/rpc-host.ts`); `webServer.register` does not yet enforce `auth` or pass an admitted `peer` argument. | Route-level `auth: 'required' \| 'anonymous'` passes admitted `peer` to handlers and deprecates/removes manual `requestRejection`. | Non-workflow plugins declare explicit `auth: 'required' \| 'anonymous'` on all routes and use a dual-admission guard: accept admitted `peer` when present (`0.2.3+`), otherwise fall back to `ctx.connection.requestRejection(req)` (`0.2.1-rc.3` / `0.2.2-rc.5`), preventing `503` false positives while enforcing full auth on `0.2.2-rc.5`. |
| `settings.plugins.tab` vs `plugins.detail.section` | Both `settings.plugins.tab` (`packages/client/ui-settings/src/client/contract/slots.ts`) and `plugins.detail.section` (`packages/client/ui-plugin-manager/src/client/slot-contract.ts`) exist and are active in `0.2.2-rc.5`. | `settings.plugins.tab` is retired in `0.2.3+`. | `omnimux` retains its `settings.plugins.tab` contribution and also registers `DshPluginsSection` on `plugins.detail.section` so the read-only inventory remains reachable across both versions. |
| `client-hmr` (`@deepseek-ai/dsh-client-hmr`) | `@deepseek-ai/dsh-web-app` still mounts the official SSE `client-hmr` row (`/plugins/events`). | Moves plugin rebuild streaming to `pluginEvents/follow` and retires `/plugins/events` SSE. | `app/dsh-desktop-next/cordis.patch.yml` keeps `id: client-hmr` with `disabled: true` (last-patch override) so OmniMux's WebSocket HMR mounts cleanly without conflict; `omnimux`'s `/plugins/events` intercept remains active on `0.2.2-rc.5` and degrades to a no-op on `0.2.3+`. |

### 6. Post-Sync Branding & Single-Brand App Icon Decision (`2026-11-25`)

| Upstream Feature / Surface | Decision | Rationale & Guardrail |
| --- | --- | --- |
| `dsh-desktop` `v2.0.24-next` App Icon Switcher (`default` whale tail vs `classic` DeepSeek whale, `NextAppIconSetting`, onboarding page 0 icon radio group, `build/classic/`, `assets/classic/`, `build/app-icon-dark.*`, `build/app-icon-preview*.png`) | **`reject` (single-brand OmniMux lock)** | OmniMux ships its own violet ghost brand identity and must not expose upstream DeepSeek whale-tail / classic whale artwork in UI, dark-theme window frames, Linux hicolor icons, or packaged payloads. Settings and Onboarding icon selectors are removed; `app-icon.ts` / `desktop-preferences.ts` normalize retired `'classic'` preferences silently to `'default'` on read so existing preference files never open recovery; `native-desktop.ts` and `main.ts` lock runtime icons to OmniMux defaults and restore any legacy Windows shortcuts / Linux desktop entries; `build/icons/*.png` are regenerated from OmniMux `build/app-icon.png`. |
| `dsh-desktop-next/src/client/settings.tsx` page title (`DSH NEXT 设置` / `DSH NEXT settings`) | **`user-confirm` → OmniMux override** | Updated to `OmniMux 设置` / `OmniMux settings` to match the shipped product shell identity. |

---

## 2026-11-25 — Plugin Manager Tier Visibility & Core Base Protection

| Surface / Patch | Decision | Rationale & Guardrail |
| --- | --- | --- |
| `app/dsh-desktop-next/package.json#dsh.protectedBundles` + `app/patches/dsh-plugin-manager@0.2.2-rc.5.patch` | **`user-confirm` → OmniMux extension** | Protects shipped core base bundles (`omnimux`, `dsh-better-sidebar`) at both the Host bundle seam (`protectsManager()`) and plugin-row seam (`listPlugins()` / `setPluginEnabled()`) so they report `readOnlyReason: 'management-required'` and refuse bundle or row disable/remove (including via Agent `plugin_manager` tool) across fresh installs and Dev syncs. |
| `app/dsh-desktop-next/scripts/upstream-family/client-seams.mjs` → `app/patches/dsh-client-ui-plugin-manager@0.2.2-rc.5.patch` | **`user-confirm` → OmniMux extension** | Adds symmetric `plugins.bundle.listed` keyed slot beside `plugins.bundle.hidden` so shipped OmniMux business bundles (`availability === 'installation'`) render in the sidebar "Installed plugins" list for enable/disable and detail navigation on fresh installs without exposing an Uninstall button (even when Dev `omnimux:sync` overrides them). Adds `--only <pkg>` to `client-seams.mjs` so regenerating `dsh-client-ui-plugin-manager` never overwrites custom `dsh-client-ui-settings-account` hunks. |
| `plugins/plugins/omnimux-{accounts,analytics,publish,video}/package.json#dsh.bundle.listedByDefault` | **`auto-merge` (native DSH contract)** | Sets `listedByDefault: false` on withheld `beta` tier bundles so fresh production installs never surface unreleased beta plugins while Dev environments with beta enabled/synced still manage them cleanly. |

---

## 2026-12-20 — Hidden Installation Bundles Detail Navigation

| Surface / Patch | Decision | Rationale & Guardrail |
| --- | --- | --- |
| `app/dsh-desktop-next/scripts/upstream-family/client-seams.mjs` → `app/patches/dsh-client-ui-plugin-manager@0.3.0-alpha.1.patch` | **`user-confirm` → OmniMux extension** | Extends `available` to include `ledger.hiddenBundles` for `availability === 'installation'` bundles (all `plugins.bundle.hidden` keys that ship with the installation, such as `omnimux`) so `pluginNavigation.openBundle` can open their read-only `PackageDetail` view on fresh installs while `listed` keeps them hidden from the main Plugins list. |
