# OmniMux User Guide

## Installation and first launch

Download the macOS or Windows installer from the official CDN:

- Windows: [`https://dl.omnimux.ai/releases/latest/OmniMux-Setup.exe`](https://dl.omnimux.ai/releases/latest/OmniMux-Setup.exe)
- macOS (Apple Silicon): [`https://dl.omnimux.ai/releases/latest/OmniMux-arm64.dmg`](https://dl.omnimux.ai/releases/latest/OmniMux-arm64.dmg)
- macOS (Intel): [`https://dl.omnimux.ai/releases/latest/OmniMux-x64.dmg`](https://dl.omnimux.ai/releases/latest/OmniMux-x64.dmg)

If Windows SmartScreen / Unknown publisher appears, use **More info → Run anyway**. The app includes Electron, Node, and its pinned DSH dependencies, so normal users do not need to install Node.js or pnpm separately.

On first launch, the application prepares the default profile and starts the official DSH Web surface locally. Closing the window normally hides it; use **Quit** from the tray when you want to stop the application and Host process.

## Chat with a local CLI

In Settings, open **Local CLI** and choose a signed-in Codex, Claude Code, Kimi CLI, or Qwen Code installation. Settings and chat offer the same available models after connecting. If the models fail to load, check the CLI's sign-in and scan again.

For an existing connection, choose **Use local sign-in** to connect the CLI explicitly. Subsequent scans sync that CLI's models. In-app OAuth uses the catalog from its own connection.

Qwen Code runs text-only chat through the CLI with its current authentication.

## First product video in 3 minutes

Follow these four steps to go from a product landing page URL to a finished vertical MP4 inside OmniMux (if you need custom API endpoints first, check the [BYOK FAQ](faq.en.md)):

1. **Product Library (`omnimux-products`)**: Open **Assets -> Products**, paste your product landing page URL to create a product record, and review the extracted selling points, target audience, and product images before generating content.
2. **Asset Center (`omnimux-assets`)**: Open **Assets** to choose a built-in digital human, scene, or 3-second hook (or import your own local media). Reference items directly in chat via `@` mentions (conceptually `@Product` / `@Asset`, rendered with runtime handles such as `@产品/<name>` or `@角色/<name>`) so the Agent keeps product facts consistent across shots.
3. **Workflow Canvas (`omnimux-workflow`)**: Open **Projects** from the sidebar to enter **Creative Canvas**, run image and video generation nodes on the canvas (while Hub Agent chat turns invoke tools such as `omnimux_image_submit` / `omnimux_video_submit`), swap a reference frame when adjusting composition, and monitor live node progress until renders complete.

   ![OmniMux Workflow Canvas](../../docs/readme/ui/omnimux-workflow-canvas.jpg)

4. **Clip Studio (`omnimux-clip`)**: Open the generated `video_composition` node in Clip Studio, refine pacing, cuts, and subtitles via **AI Edit** or manual timeline dragging, and export the final vertical MP4 locally.

## Profiles

A profile is a composition of DSH bundles, dependencies, and patches. The tray **Profile** menu lists existing profiles plus **New Profile…** and **All Profiles…**. Fresh installations default to the `desktop` profile (with OmniMux product bundles); existing legacy `omnimux` profile directories are adopted automatically.

Selecting a profile performs an orderly restart. The new profile becomes the last-known-good choice only after the Host, window, and browser client all start successfully; a failed startup returns to the previous working choice. Official profiles normally share the same data home (`~/.omnimux`), so sessions, settings, and storage do not need to be migrated. A custom configuration (patch) can deliberately redirect a persistence root, in which case that profile's configuration wins.

Switching profiles does not silently copy plugins from the old profile into the new one. Use an explicit profile in the terminal when preparing another profile, or use the default commands after switching.

## Window and materials

`dsh-desktop-next` runs the unmodified upstream DSH Web interface inside native desktop chrome (the retired compatibility/extended/enhanced window-mode switcher is no longer exposed). On macOS, you can toggle window transparency under **Settings → Desktop settings → General** with immediate effect and no restart; Windows and Linux use opaque windows.

## Local Web port

OmniMux defaults to fixed port `44120` (`45120` for Dev builds) and falls back sequentially across up to 32 ports if occupied. Customize it under **Settings → Desktop settings → Web access** (integer `0`–`65535`, where `0` lets the OS pick a port); the preference is stored in `desktop-preferences.json`. The service binds only to `127.0.0.1` by default; enabling LAN access exposes a local HTTPS/WSS edge backed by an installation-generated CA (`omnimux-ca.crt`) and login links.

## Plugin management

Plugins are extensions that add capabilities to DSH, such as models, tools, interfaces, and workflows. OmniMux uses the same plugin system as official Harness, so official plugins install and work directly; multiple plugins follow the same conventions and can be installed and used together.

Ordinary DSH plugins use the upstream CLI semantics:

```sh
dsh plugin --profile desktop add <plugin>
dsh plugin --profile desktop remove <plugin>
dsh plugin --profile desktop update
```

In the terminal opened from the OmniMux tray, bare `dsh` and plugin commands without `--profile` default to the active profile:

```sh
dsh plugin add <plugin>
dsh plugin remove <plugin>
dsh plugin update
```

An explicit `--profile <name>` always wins. Restart OmniMux after plugin changes so the new bundle enters the Loader composition.

## Opening the terminal

Choose **Open DSH Terminal** from the tray, Desktop settings, or the top bar. The settings action has a restart menu beside it for an ordinary restart or **Restart in Recovery Mode**; both require confirmation. macOS opens Terminal; Windows prefers Windows Terminal and falls back to PowerShell or Command Prompt when it is unavailable.

The welcome text shows the application version, active profile, profile directory, and DSH home. Desktop creates private `dsh`, `pnpm`, and `node` shims in its user-data directory and prepends that directory only for the new terminal process. It does not modify the system PATH or the user's shell files.

## Updates

Packaged builds check the Ed25519-signed manifest at `https://dl.omnimux.ai/api/desktop/v2/<channel>.json` (and `.sig`) about 30 seconds after startup and about every 6 hours thereafter (±20% jitter). Background checks do not block startup; network errors, signature verification failures, and non-newer versions remain silent in the background. When an update is available, the tray and settings UI update and preflight checks active tasks and disk space before staging.

After confirmation, the app downloads the installer directly into a private staging directory (with Range chunks and mandatory SHA-256 verification) without opening a manual Save dialog. Clicking **Install and Restart** verifies signature and bundle identity and atomically replaces the macOS `.app` bundle before relaunching, or launches the Windows NSIS installer with visible progress (`--updated --force-run`), relaunches, and cleans up staged files. Packaged Linux builds notify only (no auto-install). Download or installer failures do not damage the current version, and the tray operation can be retried.

## Troubleshooting

Desktop confirmations and warnings use native OS dialogs. The Recovery Assistant opens in a separate window (via **Restart in Recovery Mode** or the `--next-recovery` launch flag), showing why it opened followed by six tabs: **Quick recovery**, **Plugins**, **Rollback**, **Profiles**, **Data directory**, and **Diagnostics**.

- **Exporting diagnostics**: right-click the tray icon and choose **Export Diagnostics…**, or export from the **Diagnostics** tab in the Recovery Assistant. OmniMux writes `omnimux-diagnostics-<timestamp>.json` locally (never uploaded automatically).
- **Diagnostic report contents**: sanitized app/runtime/renderer state, recent logs, pending operations, and a Crashpad minidump metadata inventory (without embedding raw `.dmp` files). Recognized credentials are masked, though local paths or workspace/session IDs may remain; review the report before sharing it publicly.
- **The window disappeared**: check the system tray; closing the window is not quitting.
- **A plugin is missing**: confirm the command targeted the intended profile and restart the application.
- **A terminal command is missing**: open a fresh Desktop terminal from the tray; Desktop does not modify the global PATH.
- **No update notification appeared**: background failures are silent; use the manual tray check to see the result.

The lower-level lifecycle, packaging, and platform limits belong to the developer documentation; see the [documentation index](README.en.md).
