# OmniMux Desktop Privacy Policy

[中文](PRIVACY.zh.md)

- **Version:** 2.1
- **Effective and last updated:** December 31, 2026

> The canonical, full-repository privacy policy for OmniMux (covering the desktop shell, product plugins, built-in cloud assets, Official Route, and BYOK endpoints) lives in [`../PRIVACY.md`](../PRIVACY.md) ([简体中文](../docs/PRIVACY.zh-CN.md)).

This page summarizes the privacy boundaries specific to the `app/` desktop shell subtree maintained by the **OmniMux Project** (`https://omnimux.ai`, [`omnimux-ai/omnimux-client`](https://github.com/omnimux-ai/omnimux-client)). OmniMux is an independent open-source project and has no affiliation, partnership, authorization, or endorsement relationship with DeepSeek or Anywhere Labs.

For privacy questions or rights requests, email [hello@omnimux.ai](mailto:hello@omnimux.ai). Do not post installation IDs, logs, credentials, or personal data in public GitHub issues.

## Desktop Shell Data Boundaries

- **Local-first storage:** Profiles, settings, workspaces, sessions, logs, and crash dumps stay on your device by default under `~/.omnimux` (and Electron user data under `~/.omnimux/electron-user-data`, with OS app-data storing only the data-directory pointer), isolated from any existing `~/.dsh` directory.
- **Official version checks:** Packaged builds check `GET https://dl.omnimux.ai/api/desktop/v2/<channel>.json` and its Ed25519 signature `.sig` (~30 seconds after startup, every 6 hours thereafter with ±20% jitter, or via **Check for Updates…**). Requests explicitly attach `Accept: application/json`, `X-OmniMux-Installation-Id` (a locally generated random UUID v4 stored under `~/.omnimux/electron-user-data/identity/installation-id`), `X-OmniMux-Version`, and `X-OmniMux-Channel` (e.g., `stable` or `beta`). Packaged Linux builds notify only (auto-install is macOS/Windows only). Version checks require no login and never intentionally send prompts, files, workspace paths, sessions, or API keys.
- **Installer downloads:** Official installers from `https://dl.omnimux.ai` and GitHub Releases do not include `X-OmniMux-Installation-Id`, though hosting/CDN infrastructure receives standard network metadata (IP address, timestamp, requested path).
- **Diagnostic exports:** Diagnostic JSON reports (`omnimux-diagnostics-*.json`) are created locally only when you explicitly select **Export Diagnostics…** (or export from the Recovery Assistant) and are never uploaded automatically. They include sanitized state, logs, and a Crashpad minidump inventory without embedding raw `.dmp` files; review before sharing.
- **Desktop usage analytics and de-identified funnel counters:** Default on with one-click off in **Settings → General → Privacy & analytics** (immediately stops cloud sends and clears pending events), or force off via `OMNIMUX_ANALYTICS_DISABLED=1` (or `true`). Cloud reporting sends de-identified launch, workbench tab dwell, tool metadata, and automation terminal counts to Umami only when a site ID is configured and the toggle is enabled. A local 90-day daily numeric summary stays on disk at `~/.omnimux/omnimux-analytics/daily-funnel-rollup.json` with zero prompts, outputs, messages, media, handles, or paths.
- **Optional upstream DSH telemetry:** Upstream session telemetry keeps its default `FEEDBACK_ONLY` mode (nothing uploaded during ordinary use; disable fully with `DSH_TELEMETRY_DISABLED=1`). Upstream desktop product analytics (`product-analytics` and `desktop-product-telemetry`) are turned off at startup, and upstream DeepSeek API session-log upload (`session-log-deepseek` / `dsh_session_log`, controlled by **Settings → General → Upload Session Log when using the official model API**) defaults to off and is only uploaded if you explicitly enable it.
- **Third-party services & LAN access:** Model providers, plugin registries (`https://dl.omnimux.ai/plugins/dsh-index.json`, the built-in community fallback `https://cdn.jsdelivr.net/gh/realguan/dsh-plugin-market@dist/dsh-index.json`, npm, GitHub, or optional third-party catalogs), and external services process data under their own terms. Browser access is restricted to `127.0.0.1` by default; enable LAN access only temporarily on trusted networks.

For complete details on online services, retention, security, and your rights, see the canonical [OmniMux Privacy Policy](../PRIVACY.md).
