# OmniMux Privacy Policy

[简体中文](docs/PRIVACY.zh-CN.md)

- **Version:** 2.1
- **Effective and last updated:** December 31, 2026

OmniMux is a local-first, open-source AI content commerce desktop workbench. This policy explains what information official OmniMux client distributions and official OmniMux services process, why they process it, who receives it, and what choices you have.

In this policy, "we" means the **OmniMux Project** maintaining and publishing official releases under the [`omnimux-ai`](https://github.com/omnimux-ai) GitHub organization and operating official services under `omnimux.ai` and `dl.omnimux.ai`. OmniMux is an independent open-source project and has no affiliation, partnership, authorization, or endorsement relationship with DeepSeek or Anywhere Labs.

For privacy questions, data inquiries, or rights requests, email [hello@omnimux.ai](mailto:hello@omnimux.ai). Do not post installation IDs, logs, API keys, credentials, or personal data in public GitHub issues.

---

## 1. Scope

This policy applies to:

- Official OmniMux desktop installers and client packages distributed through [`omnimux-ai/omnimux-client`](https://github.com/omnimux-ai/omnimux-client), `https://omnimux.ai`, and `https://dl.omnimux.ai`;
- Official OmniMux update-check, plugin-index, download, and signed-in official-route services operated under `omnimux.ai` and `dl.omnimux.ai`; and
- Privacy requests, support emails, or feedback you voluntarily send to `hello@omnimux.ai`.

This policy does not govern third-party forks, modified builds, third-party distributors, BYOK model providers, third-party plugins, external MCP servers, community market catalogs, or third-party social/e-commerce platforms you connect to. Those services process data under their own terms and privacy policies.

---

## 2. Summary

- **Local-first by default:** Your product library, local creative assets, inspiration collections, workflow canvases, clip timelines, profiles, settings, sessions, logs, and crash files stay on your device under `~/.omnimux` (and Electron user data under `~/.omnimux/electron-user-data`, with OS app-data holding only the data-directory pointer). OmniMux does not read or write your existing `~/.dsh` directory.
- **Version checks:** Packaged builds check the signed release manifest `https://dl.omnimux.ai/api/desktop/v2/<channel>.json` (and its Ed25519 signature `.sig`) for updates and send a locally generated, pseudonymous random installation UUID (`X-OmniMux-Installation-Id`), the installed version (`X-OmniMux-Version`), and the release channel (`X-OmniMux-Channel`). Packaged Linux builds run this check for notifications only (auto-install is macOS/Windows only). Version checks require no account and do not attach prompts, files, workspace paths, sessions, or API keys.
- **Downloads:** Installer downloads from `https://dl.omnimux.ai` or GitHub Releases do not include the desktop installation UUID, though standard network metadata (such as IP address and request timestamp) is received by hosting/CDN infrastructure.
- **Diagnostic exports:** Diagnostic JSON reports (`omnimux-diagnostics-*.json`) are generated locally only when you explicitly invoke **Export Diagnostics…** (or the Recovery Assistant) and are never uploaded automatically.
- **External AI & platform services:** Cloud model requests (Official Route or BYOK), built-in cloud asset fetches, browser companion capture, plugin installations, and international social publishing send data only to the services you sign in to, configure, or explicitly invoke.

---

## 3. Official Version Checks and Downloads

### 3.1 When version checks occur

Packaged builds (macOS, Windows, and Linux) request the Ed25519-signed release manifest about 30 seconds after startup and about every 6 hours thereafter (±20% jitter, with exponential backoff on failure starting at 10 minutes), or when you manually select **Check for Updates…**:

```text
GET https://dl.omnimux.ai/api/desktop/v2/<channel>.json
GET https://dl.omnimux.ai/api/desktop/v2/<channel>.json.sig
```

Development runs and unpackaged launches do not run this packaged automatic-update check. Packaged Linux builds notify when a newer version is available, while automatic download-and-install runs on macOS and Windows.

### 3.2 What the request contains

The client explicitly sets:

- `Accept: application/json`
- `X-OmniMux-Installation-Id: <random UUID v4>`
- `X-OmniMux-Version: <canonical installed version>`
- `X-OmniMux-Channel: <release channel, e.g. stable or beta>`

No query parameters or request body are added. As with any HTTPS request, the distribution CDN and network infrastructure also receive standard connection metadata (IP address, request time, TLS metadata, and standard request headers). The version checker does not intentionally send prompts, model responses, file contents, workspace paths, profile names, session history, credentials, MAC addresses, or hardware serial numbers.

### 3.3 Installation UUID lifecycle

The installation UUID:

- Is generated locally as a cryptographically random UUID v4 when no valid persistent value exists in Electron's user-data directory;
- Is stored in `identity/installation-id` under Electron's OmniMux user-data directory (`~/.omnimux/electron-user-data/identity/installation-id`, or `%USERPROFILE%\.omnimux\electron-user-data\identity\installation-id` on Windows);
- Does not encode a username, hostname, MAC address, disk serial number, or hardware identifier;
- Identifies one application user-data directory rather than a physical machine; and
- Persists until removed or corrupted. Deleting the file causes a fresh UUID to be generated on the next launch and does not disable future update checks.

Version-check data is used solely to serve update notices, produce deduplicated aggregate version/update reliability metrics, protect service availability, and comply with legal obligations. We do not sell this identifier or use it for cross-service advertising profiles.

### 3.4 Installer downloads and website visits

When you download installers from `https://dl.omnimux.ai` or visit `https://omnimux.ai`, hosting and CDN providers receive ordinary network metadata (IP address, request time, requested path, and standard browser/client headers) to deliver files, prevent abuse, and maintain reliability. Installer download requests do not attach `X-OmniMux-Installation-Id`.

---

## 4. Local Data, Logs, and Diagnostic Exports

- **Local workspace and state:** By default, OmniMux stores runtime profiles, credentials, sessions, products, assets, workflows, and clip projects locally under `~/.omnimux` and window/desktop state under the OS `OmniMux` user-data directory.
- **Logs and crash dumps:** Local application logs and Crashpad `.dmp` files remain on your machine and are not uploaded automatically.
- **Manual diagnostic export:** When you choose **Export Diagnostics…** (or export from the Recovery Assistant), OmniMux writes a local `omnimux-diagnostics-<timestamp>.json` report containing sanitized app/runtime/renderer state, recent logs, pending operations, and a Crashpad minidump metadata inventory (without embedding raw `.dmp` files). Recognized credentials are masked, but local paths or workspace/session IDs may still appear. Always review a report before sharing it publicly.

---

## 5. Online Services, AI Models, and Optional Features

### 5.1 OmniMux Official Route and built-in cloud assets

- **Official Route:** If you sign in to an OmniMux account and use the Official Route, the Execution Hub sends your account authentication token, selected model/channel parameters, and the prompts, media inputs, or tool payloads required for that generation request to the OmniMux gateway and upstream model providers fulfilling the request.
- **Built-in cloud assets:** Browsing, auditioning, or saving assets from the built-in cloud asset library sends catalog queries and media download requests to the configured cloud asset delivery endpoints. Downloaded assets are saved into your local workspace.

### 5.2 BYOK model endpoints and external providers

If you configure your own API keys or custom endpoints (BYOK), model credentials are stored locally and requests go directly to the endpoints you configure under those providers' own terms and privacy policies.

Upstream DeepSeek Harness also maintains a separate `.anonymous-user-id` in its data directory. When you invoke the upstream default DeepSeek adapter, it may send that identifier in the `x-deepseek-harness-user-id` header to your configured DeepSeek or compatible `baseURL`. It is separate from `X-OmniMux-Installation-Id`.

### 5.3 Browser companion, capture, MCP connectors, and social publishing

- **Browser companion & inspiration import:** Capturing product pages, reference posts, or media runs through your local host and Chrome extension only when you initiate a capture or import.
- **MCP connectors & international social publishing:** External MCP servers and international social platform integrations (such as TikTok, Instagram, Facebook, or YouTube) are contacted only when you explicitly authorize accounts or run actions targeting them, and are governed by those platforms' own policies.

### 5.4 Plugin market and package services

- Opening the plugin market or checking updates may fetch the official plugin catalog index (`https://dl.omnimux.ai/plugins/dsh-index.json`), the built-in community fallback index (`https://cdn.jsdelivr.net/gh/realguan/dsh-plugin-market@dist/dsh-index.json`), and any additional catalog sources you explicitly add or select.
- Previewing or installing plugins after your explicit confirmation may contact `registry.npmjs.org`, GitHub, or your configured package registry to retrieve package manifests and tarballs.
- Installed third-party plugins execute locally with your user permissions; catalog listing is not a privacy or security audit.

### 5.5 Optional desktop analytics and upstream telemetry

- **Optional OmniMux desktop analytics and de-identified funnel counters:** By default, OmniMux collects de-identified usage and automation funnel counters (workbench tab open/close dwell times, tool names/outcomes/durations/machine error codes, and terminal outcomes for social publishing/drafts, clip exports/recipe batches, workflow runs, and bot tasks) to measure product reliability. Cloud reporting sends events to the configured Umami collector only when a site ID is configured and the toggle is enabled. A lightweight local 90-day daily numeric summary stays on your device at `~/.omnimux/omnimux-analytics/daily-funnel-rollup.json` and never records prompts, outputs, messages, captions, media, titles, account handles, workspace IDs, or local paths. You can turn cloud usage analytics off with one click in **Settings → General → Privacy & analytics** (which immediately stops cloud sends and clears the pending queue), or force it off via `OMNIMUX_ANALYTICS_DISABLED=1` (or `true`).
- **Optional upstream DSH telemetry:** Upstream DeepSeek Harness session telemetry keeps its default `FEEDBACK_ONLY` mode — ordinary usage uploads no session content; a session log is sent to the configured upstream telemetry endpoint only if you explicitly submit session feedback. Set `DSH_TELEMETRY_DISABLED=1` to disable it completely. Upstream desktop product analytics (`product-analytics` and `desktop-product-telemetry`) are turned off at startup, and upstream DeepSeek API session-log upload (`session-log-deepseek` / `dsh_session_log`, controlled by **Settings → General → Upload Session Log when using the official model API**) defaults to off and is only uploaded if you explicitly enable it.

---

## 6. Browser and LAN Access

Opening OmniMux in a local browser accesses your local Host over `127.0.0.1` by default and does not upload session contents to OmniMux servers. If you explicitly enable LAN access, devices on your local network connect over a local HTTPS/WSS edge backed by an installation-generated local CA certificate (`omnimux-ca.crt`) and login-link session authentication (`dsh-auth-*` signed session cookies). Anyone holding a valid login link can access the local Host and execute tools with your local permissions; share login links only with trusted devices, enable LAN access only temporarily on a trusted network, and turn it off afterwards.

---

## 7. Sharing, Retention, Security, and Your Rights

- **No sale of personal data:** We do not sell personal data or provide installation identifiers to third parties for advertising profiles.
- **Service providers and cross-border routing:** Infrastructure, CDN, hosting, and model providers (such as Cloudflare, GitHub, npm, or third-party AI providers you choose) may process data in different jurisdictions according to routing and your configuration.
- **Retention:** Local files remain under your control on your device. Server-side request logs (including IP addresses and update-check metadata) are retained only for the shortest period reasonably necessary to deliver updates, protect service security, prevent abuse, and diagnose failures, after which they are deleted or irreversibly aggregated unless law requires otherwise.
- **Security:** Official endpoints use HTTPS, local installation-ID storage uses restricted file permissions (`0700`/`0600` on POSIX), and diagnostic exports require explicit confirmation. No security measure is absolute; third-party plugins, shared diagnostic reports, and shared LAN login links or LAN access on untrusted networks can cross local boundaries.
- **Your choices and rights:** Depending on applicable law, you may request access, correction, deletion, or restriction of personal data held by official OmniMux services by contacting [hello@omnimux.ai](mailto:hello@omnimux.ai). We cannot remotely delete files stored on your device; you may remove `~/.omnimux` or the OS `OmniMux` user-data directory locally while the application is closed.
- **Children:** OmniMux is designed for adult creators, commerce operators, and developers, and is not directed to children. Minors should use it only under a guardian's supervision.
- **Changes to this policy:** Material changes to data categories, purposes, official endpoints, or user choices will be published in this repository with an updated effective date.

Both the English and Simplified Chinese versions of this policy carry equal authority. If any discrepancy is found, please notify [hello@omnimux.ai](mailto:hello@omnimux.ai).
