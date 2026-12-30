# OmniMux Desktop Architecture

## Overview

OmniMux Desktop (`app/dsh-desktop-next`) is a thin Electron host. It launches the official DSH Host in an Electron Node-mode child process via `src/host-process.ts` (`DesktopHostProcess`), serving the Web interface and native shell pages over loopback HTTP/WebSocket plus the `dsh-app://app` and `dsh-app://shell` protocols. The Host listens on loopback by default and exposes a LAN HTTPS/WSS edge only after explicit user opt-in. Desktop does not create a second renderer IPC plugin system and does not expose raw Electron APIs to the page.

On ordinary quit, the shell reserves 4.5 seconds of its five-second limit for the Host. It allows 3.9 seconds for configuration reloads and plugin cleanup, then waits up to 300 milliseconds each after SIGTERM and SIGKILL if needed. Update handoff keeps a ten-second graceful cleanup window (22-second total shutdown budget) and requires both a cleanup acknowledgement and a successful exit.

Project drafts continue to be written per session to `localStorage` by DSH. The product preload coalesces trusted input notifications at most once every 1.5 seconds (no polling when idle). After checking the main window, top-level frame, and current document token, the main process asks Electron to flush pending storage for that session partition. Notifications carry no input content. Flushing is asynchronous, so force-quitting immediately after typing may still lose the latest edit.

```mermaid
flowchart LR
  User[User] --> Native[Electron main / tray / window]
  Native --> Launcher[Profile launcher]
  Launcher --> Host[Host Cordis generation]
  Host --> Carrier[HTTP + WebSocket Web carrier]
  Carrier --> Renderer[Sandboxed Web renderer]
  Host --> Upstream[Upstream DSH services]
  Host --> Desktop[Desktop-owned plugins]
  Host --> ThirdParty[Third-party plugins]
  Launcher --> Services[desktopProfiles + desktopPnpm]
  Services --> ThirdParty
```

## Startup order

1. Electron acquires the single-instance lock and reads Desktop-owned profile/mode state.
2. The launcher prepares the active profile without modifying profiles merely to list them.
3. The launcher provides the native runtime, the generation's `desktopProfiles` bootstrap, and the bundled pnpm environment.
4. The Host Cordis root mounts Loader entries. Desktop services are registered before third-party entries can consume them.
5. `dsh-base`, `dsh-web-app`, and the selected profile's third-party bundles compose the Web carrier.
6. The Host binds loopback by default or all network interfaces when the confirmed setting requests it; Electron creates the BrowserWindow and loads the same-origin page through the loopback address.
7. The tray is created only after the Web surface loads, and the profile is committed as last-known-good.

Every profile or mode switch disposes the current generation before starting the next one. Service references, window objects, and subprocess handles must not be cached across generations.

## Host, Client, and native runtime

- **Upstream Host** owns agent, model, tool, session, settings, webServer, and subprocess capabilities.
- **Desktop Host** owns the window, tray, profiles, terminal, updates, and the two public Desktop services.
- **Web Client** contains the official Web UI and third-party browser contributions. It works over the shared Web carrier and does not call Electron directly.
- **Native runtime** adapts Electron BrowserWindow, the tray, filesystem/network operations, and installers. `desktopRuntime` is for Desktop-owned rows only.

`dsh-desktop-next` composes the unmodified upstream `@deepseek-ai/dsh-web-frontend` Web interface inside native desktop chrome with capability-gated macOS transparency (the retired compatibility/extended/enhanced window-mode switcher from legacy `dsh-plugin-desktop` is removed, with `windowModes: false`).

Desktop-level confirmations, warnings, and errors use native OS dialogs (`src/main/dialogs.ts`). The Recovery Assistant runs in an independent `dsh-app://shell/index.html` window (`src/native-ui/recovery/App.tsx`), showing why it opened followed by six workflow tabs: **Quick recovery**, **Plugins**, **Rollback**, **Profiles**, **Data directory**, and **Diagnostics**.

### Runtime and main-process module boundaries

`NextDesktopRuntime` coordinates the Host child process, window lifecycle, tray, updates, and shutdown state. Main-process responsibilities are split across `src/main/{windows,dialogs,ipc-protocol,shutdown,commands,update-install}.ts`, while Host child-process messaging is centralized in `src/host-process.ts` and `src/desktop-contract.ts`. Platform differences live behind `src/native-desktop.ts` and capability checks rather than leaking Electron directly into product plugins.

### Native file selection for plugins

Product pages in Next use `dshDesktop.filePicker.open` to choose files or a directory. A user action from the trusted top-level page reaches the main process through the preload, and the operating system dialog is attached to that product window. Each window accepts one pending plugin selection at a time. Existing plugin import flows consume the paths, cancellation returns an empty list, and failures return an error code. Requests also support `kind: 'file-or-directory'`: on macOS the main window opens a single dialog that accepts both files and folders and returns classified `entries` (`file` or `directory`); on non-macOS platforms (Windows / Linux) it explicitly returns `picker-unsupported` so the client splits into separate `file` and `directory` choices instead of degrading to a directory-only dialog.

Desktop sends picker results and trusted file drops to the current Host over internal IPC. Only requests from the desktop renderer can consume these selections for asset import. The importer verifies file identity before copying. The Host retains at most 256 selected paths for 15 minutes, with one use per selection. Web selections are scoped separately to the connection and session. Workflow checks project and asset records for managed canvas media.

Dragging a session file out of Desktop requires a verified local session scope. Both the address and its resolved path must be absolute local paths. Remote hosts and direct network share addresses are rejected. As in upstream, a volume mounted by the operating system can use a local path if the session is authorized to read it. A change in file version or size during the read stops that drag. The Host checks the actual read and file identity. For an image name containing unsupported characters, Desktop stages a copy with a sanitized name and the original extension only after checking the version, size and digest. If it refuses the file, the desktop client cannot retry that resource as a byte copy. Desktop cannot turn a URL without a session file address into a downloadable file drag. The main window also cancels the default image drag when it would carry a file. Ordinary links and internal drags without files are unchanged. Independently rendered Blobs can still use the desktop transfer service.

Browser sessions use the existing Host path; the legacy `dsh-plugin-desktop` shell has been retired and removed. Verify matching shell and plugin builds together, as an older shell without the bridge presents an update message for the affected path selectors.

## Profile and service boundaries

The profile name and absolute directory come from `desktopProfiles.current`; they must not be inferred from argv, settings, or a URL. Multi-profile management and switching are coordinated by Next's native profile manager across the process restart boundary.

`desktopPnpm.run()` runs bundled pnpm directly. `runPlugin()` uses packaged DSH CLI semantics so profile initialization, relative sources, and bundle reconciliation remain authoritative. Both operations belong to the current generation and use the subprocess service for complete process-tree ownership.

The launcher-private `desktopRuntime`, `desktopActions`, Electron executable, Node helpers, and ABI environment are not third-party APIs. The active shell `dsh-desktop-next` exposes three public plugin service contracts: `desktopProfiles`, `desktopPnpm`, and `desktopPermissions` (`dsh-desktop-next/permissions`).

### Workspace and scheduled task upgrade

DSH 0.4.0-alpha.2 moved workspace and schedule storage to version 3. Existing workspace IDs and session membership survive the move to a default environment. A legacy scheduled task gains workspace membership only when its directory identifies one workspace. The sidebar uses the new default full-text search service. When Bots manages the project list, search matches current user and assistant messages and excludes replaced messages and private Bot conversations. Before ranking, search excludes Bots, subagents, side conversations and their identifiable descendants. An ordinary fork may omit its source. When verifying matches, search excludes the copied prefix of such a fork while retaining its own messages and verifiable project rewinds. Search checks ownership again before returning excerpts. Even if the Bot list is empty, loading or unavailable, only the Host can return verified excerpts. Page references expire after 15 minutes of inactivity or earlier if evicted. If a reference expires or ownership changes, the user must run the search again.

Before first launch, close the application and preserve the complete previous state. Downgrading requires restoring the previous application and its data, which loses later changes. Restoring only the two storage files leaves newer session logs with environment events that the old version cannot open. See the [upstream migration guide](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.4.0-alpha.2/docs/upgrade-guide/v0.4.0-alpha.1/workspace-environment/guide.md).

## Packaging and runtime closure

Release artifacts use Electron Builder and `app.asar`, while dependencies that must be physical (for example pnpm, node-pty, and Windows ACL/native files) live under `app.asar.unpacked`. The packaged-runtime gate checks both archive entries and physical runtime entries; profile fallback links must not target virtual ASAR paths that Node cannot resolve.

The pinned DSH source builds the Windows Computer Use helper with the .NET 10 SDK for the target CPU and restores the locked NuGet dependencies. The helper runs on Windows .NET Framework 4.8. Packaging puts the complete publish directory in `app.asar.unpacked`, checks the target CPU, startup assemblies and archive contents, and launches the helper on Windows to verify its argument validation.

From DSH 0.3.0-rc.2, the web app provides built-in Computer Use. On first launch, existing profiles migrate the previous bundle selection and retain any explicit opt-out. Upstream enables Computer Use by default starting in RC.3. OmniMux applies [DP-011](../../docs/desktop-patches.md) to keep it off for new profiles and follows the upstream first-use prompt and approval flow. The Loader evaluates and validates legacy preview and system-input preference expressions. Migration requires a literal boolean for the switch. Legacy profiles can use a mapping alias or a null default. When global settings only specify preview preferences, each profile can save its own selection. Migration and manual changes leave the global file untouched and respect explicit opt-outs. If a file to migrate is a symbolic link, the desktop stops migration and preserves the previous selection. The Computer Use detail page includes command and permission controls. The desktop lacks a GPU frame receiver, so the shell disables only App Cast in the built-in runtime group after combining all configuration layers.

System input requests stay blocked unless explicitly enabled. Approval to run a local program applies to that execution alone. Tools called by the program still need their own approvals under the session policy. A remote program cannot request a single elevation for all of its tools. See [DP-014](../../docs/desktop-patches.md).

The outer workspace uses Yarn. The pinned `deepseek-harness/` submodule keeps its own pnpm workspace. The active desktop shell `dsh-desktop-next` pins DSH `0.4.0-rc.1` (tracked in `dsh-version.json` and the `next` channel of `upstream.json`); the legacy `dsh-plugin-desktop` shell (previously frozen on DSH `0.2.1-rc.3` under `stable`) has been retired and physically removed.

The physical runtime includes `lib`, `node_modules`, package metadata, and the product preset. CLI and Worker processes use this same tree. Unsigned directory builds disable signing and publishing; final artifact checks verify Electron fuses and execute the packaged CLI and diagnostic Worker.

This desktop release excludes five optional DSH packages for remote Office previews, read-aloud, automatic session resume, connector settings, and execution host UI. Packaging removes them from the runtime closure and from the desktop and embedded CLI installation manifests so plugin settings only offer available packages. [Runtime file policy](../dsh-desktop-next/scripts/runtime-file-policy.ts)

Upstream recommendation cards can still install official connectors. If an installation failure points to the absent Connectors tab, retry from the card or open the connector under Plugins → Beta Plugins → More.

### Built-in Office skill boundary

The sole active desktop shell `dsh-desktop-next` excludes upstream Office skills and document preview native binaries (the frozen legacy `dsh-plugin-desktop` shell that retained `0.2.1-rc.3` defaults has been retired and removed):

| Desktop shell | Pinned DSH baseline | Upstream Office skills (`@deepseek-ai/dsh-skill-office`, 7 skills: `office`, `office-docx`, `office-pptx`, `office-xlsx`, `office-export-pdf`, `office-render`, `office-recalculate`) | Rationale & source of truth |
|---|---|---|---|
| `app/dsh-desktop-next` (sole active shell) | `0.4.0-rc.1` | **Not shipped** (disabled by default) | Installer size tradeoff: Office preview pulls `@deepseek-ai/libreoffice-kit-*` (~305 MB across dual CPU architectures). [`cordis.patch.yml`](../dsh-desktop-next/cordis.patch.yml) explicitly disables `office-kit` and `skill-office`, paired with [`runtime-file-policy.ts`](../dsh-desktop-next/scripts/runtime-file-policy.ts) excluding `@deepseek-ai/dsh-skill-office`, `@deepseek-ai/dsh-office-kit`, `@deepseek-ai/dsh-tool-office`, and `@deepseek-ai/libreoffice-kit-*` from the release payload (pinned by `dsh-desktop-next/tests/payload-exclusions.spec.ts`). |

Product plugins must never duplicate those 7 upstream Office skill slugs (enforced by `plugins/scripts/verify-skill-hygiene.mjs`). On `dsh-desktop-next`, users who need `.docx` / `.xlsx` / `.pptx` processing can rely on local scripts/tools or install community/personal skills on demand via DSH Terminal.

## Stable updates and isolated recovery

OmniMux uses `ai.omnimux.desktop` and runs its standalone updater engine under `app/dsh-desktop-next/src/omnimux-updater/` against `https://dl.omnimux.ai/api/desktop/v2/<channel>.json` paired with its sibling `.sig` raw-byte Ed25519 signature envelope. The production verification key (`k1`) is embedded in `product-identity.ts`, so builds strictly enforce Ed25519 signatures by default and disable unsigned HTTP 404 downgrade fallback to legacy `api/desktop/version-<channel>.json`. Production builds default to the `stable` channel, and `updateChannel` is stored in `desktop-preferences-extra.json` so downgrades to older releases remain safe.

Release notes open only on the official OmniMux repository’s HTTPS releases pages. If a signed manifest contains an unusable optional notes link, the updater continues checking and uses the official page for that version.

Update checks enforce `minSupportedVersion`, deterministic rollout bucketing (hashed from installation UUID), and OS minimums, then download immutable versioned installers under `releases/v<ver>/...` with parallel Range chunks, idle-timeout retries, and mandatory SHA-256 verification. Before handoff, preflight checks macOS App Translocation, install-directory writability, free disk space, and active Host tasks (`host/update-tasks.ts` locks admission and tears down the Host gracefully). In packaged production installs, bundled OmniMux product plugins are never shadowed by an equal-or-older Profile-local copy, while Dev builds, source runs, and `OMNIMUX_ALLOW_LOCAL_PLUGIN_OVERRIDE=1` preserve local development overrides.

Transient transport errors during the first read of a Range-enabled download also use chunk retries. Update confirmation checks armed schedules across the Host and checks active work again after staging. The app prompts before proceeding if it finds a kind of work the user has yet to acknowledge. Installing an update and quitting normally each require their own decision. The HTTP admission lock drains accepted requests. Host timers can still run, and the confirmation explains the risk of interrupting their work.

When the desktop requests shutdown, the Host queues DSH disposal behind pending configuration reloads and runs it inside the same exclusive transaction. If the parent disconnects while waiting, bounded disposal starts immediately. Updates still require both a clean exit and an explicit shutdown acknowledgement.

Fresh installations seed the `desktop` Profile (including bundled OmniMux product bundles). If a legacy `<home>/profiles/omnimux/package.json` directory is present, it is adopted automatically and persisted as the active Profile. Dev uses `~/.omnimux-dev` and port `45120`; production uses `~/.omnimux` and port `44120`. Safe Mode selects disposable home and desktop-state directories and skips product seeding. Leaving Safe Mode restores normal Profile selection; the next normal launch removes the temporary environment.

New profiles inherit the default session permission `workspace-write` from bundled `@deepseek-ai/dsh-base`. [`profiles.ts`](../dsh-desktop-next/src/profiles.ts) runs two separate one-time migrations through [`profile-permission.ts`](../dsh-desktop-next/src/profile-permission.ts): `NextProfiles.ensure()` invokes `migrateHomePermissionDefault()` (tracked by `permissionDefault: 1` in `desktop-next-migrations.json`, backed up via `NextRecovery.backupHomeFiles()`) to rewrite legacy `danger-full-access` in top-level non-`insert` entries of `home/cordis.patch.yml` and unimported `settings.yaml` back to `workspace-write`; both `NextProfiles.ensure()` and `create()` invoke `migratePermissionDefault(name)` (tracked by `desktopNextPermissionDefault: 1` in profile `package.json`, backed up via `NextRecovery.backup()`) to migrate only that profile's `cordis.patch.yml`. Custom `presets` tables omitting `workspace-write` are skipped, and explicit user selections of `danger-full-access` after each flag is stamped are preserved.

## Maintainer reading

- [Desktop service contract](../dsh-desktop-next/docs/plugin-services.md)
- [Package README](../dsh-desktop-next/README.md)
