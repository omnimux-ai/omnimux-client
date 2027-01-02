# omnimux

当前产品方向见[OmniMux 插件简介](../../README.md#简介)。本页保留该组件的技术职责与既有实现记录，不证明全部功能当前可用，也不扩展默认产品范围；模型/渠道信息属于内部执行，普通用户的简化入口仍需对应实现证据。


Execution hub for landing OmniMux on official dsh. Not a gateway: OmniMux cloud owns HTTP; this package exposes seams and tools. Product chrome, identity, model routes, and media seams live here. Verticals send requests in and take results out. Do not split chrome or identity into a sibling plugin. Third-party compatible media endpoints are configured here. Official-only tools stay here because only OmniMux cloud implements them.

I/O and the seam list: see [omnimux/AGENTS.md](AGENTS.md) and the contract index under `plugins/docs/contracts/` (legacy `docs/contracts/hub.md` was retired).

For music generation, `omnimux_audio_submit` passes `style` and `instrumental` to the same executor as `audioGenerate`. Use the selected operation’s supported parameters. The bundled Suno operation accepts `instrumental` (true for instrumental music, false to allow vocals) and uses the main prompt for style instructions. Adapters that support a separate `style` field receive the supplied genre or description.

For a new official media task, pass `group` from the model catalog when the catalog publishes default or order fields but has no usable default line. The same selection rule applies to the image, video, and audio seams and tools. An unselected request in this case returns `unknown-group` before any media HTTP request.

`ctx.provide('videoGenerate' | 'imageGenerate' | 'audioGenerate')` then `api.execute({ prompt, dest, … })`. Default waits until the file is on disk (`mode: "live"`). `wait: false` returns `{ mode: "submitted", taskId }`. `{ dest, taskId }` skips submit and only polls then downloads. Tools: `omnimux_video_submit`, `omnimux_image_submit`, `omnimux_audio_submit`. Default image, video, and audio models resolve dynamically from the live gateway snapshot and `Config.media` (provider → protocol → vendor fields), with optional `OMNIMUX_IMAGE_MODEL` / `OMNIMUX_VIDEO_MODEL` / `OMNIMUX_AUDIO_MODEL` overrides rather than a hardcoded static model ID. For official H3 lip sync, select the digital_human operation and supply one portrait and one driving audio track. The hub omits any draft prompt from this operation and retains the selected route group for task collection.

Polling is bounded (Issue #1382): one media task polls for **20 minutes** — `{ taskId, submittedAt }` anchors that window at the original submit time, so finishing a task from a previous process does not restart the clock; passing a `submittedAt` already past the window fails immediately with `omnimux-task-timeout` and issues no request. Speech keeps its historical 10 minutes. One poll GET has a 10-second timeout that really reaches `fetch`, transient failures (connection jitter, a request timeout, 429/408/409, retryable 5xx) are retried with backoff inside a 7-second budget, and a task the upstream does not know fails as `omnimux-invalid-request` — the answer a caller reads as "nothing to reconcile, submit again". Quota, authentication, an unavailable channel, upstream terminal failures and caller cancellation are never retried. A synchronous call (`metadata.wait`, i.e. no `wait: false`) is bounded by a 21-minute outer budget — strictly above the poll window, so the task-level `omnimux-task-timeout` is the error a caller sees for **that one call** (one task) rather than an opaque provider-runtime abort. Both comparisons in this paragraph are per-task, not per-run: nothing here bounds a whole workflow execution. Override per request with `deadlineMs` / `pollIntervalMs` / `requestTimeoutMs`; there is no environment variable. The single source is `src/media/task-deadline.js`.

For an accepted H3 video task, a successful provider status and an empty artifact listing after the bounded retrieval attempts return `omnimux-artifact-pending`. A workflow retry collects the original task ID within its existing time window.

The task window and the workflow's 30-minute whole-run timeout (Issue #1386) are budgets at **different granularities** — one task versus one execution — and the comparison between them is weaker than it looks. `DEFAULT_TASK_DEADLINE_MS < 30min` guarantees the task-level `omnimux-task-timeout` surfaces first only for a **single-node** run. On a multi-node graph the 30 minutes are shared, so they can elapse while an individual task is still inside its own 20-minute window: the run then ends first, the task-level code never appears, upstream work may keep running and billing, and its artifact is discarded rather than collected. Nothing in the constants prevents that; the workflow's run budget is shared by design.

`ctx.provide('textComplete')` then `api.execute({ prompt, model?, image?, … })` runs one `ctx.llm.stream` call through the resolved chat/text route. Tool: `omnimux_text_complete`. Not a second chat: no parent messages, no tools, image stays on that request. Callers may pass `model`, set `OMNIMUX_TEXT_DEFAULT_MODEL`, or rely on dynamic session/default model projection from the active provider catalog (`headlessSkill` forwards `sessionId` and `toolModel` through this same seam).

Official-only page fetch: `omnimux_page_fetch({ url })` POSTs `/v1/reader` with locked model `web-reader-v1` (legacy alias `jina-reader-v1` remains supported server-side) and header `X-Omnimux-Group: data-reader` (`OMNIMUX_API_KEY`). Success is `text/plain` markdown parsed to `{ mode, model, url, title, pageContent }`; upstream errors classify via `classifyQuotaFailure` / `classifyChannelFailure` (`401` or non-quota `403` → `needs-omnimux`, `402` or quota-evidence errors → `quota-exceeded`, channel-unavailable evidence such as distributor `503` → retryable `CHANNEL_UNAVAILABLE`, remaining failures → `omnimux-invalid-request` / `omnimux-request-failed`). Do not reuse the JSON `withSk` client. Verticals must not open this HTTP themselves.

Official-only social data (`omnimux_social_data`, platform tools, and the `socialData` seam): cloud requests POST `/v1/chat/completions` via `withSk` using default/auto gateway routing without sending a hardcoded `X-Omnimux-Group` header (an optional explicit `options.group` is scoped per request without mutating shared client defaults; only `x/tweet` tries public embed first unless `allowPublicTweet: false`).

## Identity (settings)

The Web client registers **个人资料** as a Settings page (`settings.section`) and **DSH 插件** (`DshPluginsSection`) both on the legacy `settings.plugins.tab` slot and on `plugins.detail.section` (`omnimux-dsh-plugins-detail`) for DSH 0.2.3+ compatibility. **应用** sits in the left sidebar. **DSH 插件** is mounted only when the OmniMux desktop injects `OMNIMUX_DSH_CLI`; it installs npm packages into the `omnimux` profile through packaged `dsh plugin`. Clicking Apps fills the conversation column (`shell.overlay` over `[data-slot="conversation"]`); it is not a sidebar menu. The button is injected under 新会话 (same DOM seat as 任务看板), immediately above that family block. Host talks to OmniMux device-login HTTP itself (`POST /api/user/device/code` and `/token` on the site origin). The OmniMux CLI is not required. See `src/client/index.js` for the active UI slot registrations (legacy `docs/contracts/settings-ui.md` was retired).

The agent's `web_search` (official `web-search-deepseek` provider) needs a DeepSeek API key under the `DEEPSEEK_API_KEY` credential reference. The canonical configuration surface is the official **Settings → 插件 → Web Search** card (`settings.plugin.item`; DSH 0.2.x lists official plugin pages under `plugins.item`), which writes the key through the credentials domain — the same store this plugin's login token uses. No product settings page is registered for it.

Host plugins read `ctx.get('identity')`: `status({ verify })` returns the public profile; `require()` throws `needs-omnimux` when unsigned. The browser still only calls `/omnimux/auth/*`.

The signed-in **个人资料** page shows a deterministic [blobatar](https://github.com/Alain00/blobatar) from the username. Hover the face and click **编辑** for the avatar dialog: **换一个** re-rolls, the colour row pins a hue, **上传图片** accepts a PNG/JPEG/WebP/GIF under 200KB, and **恢复默认** clears everything. Host `GET`/`PATCH /omnimux/avatar` reads and writes per-profile overrides (`$DSH_HOME/omnimux/avatar.json`). A first login with no stored row is the default; any change persists a snapshot URI so a later library upgrade never moves a customized face.

Two keys, two URLs:

| Key / URL | Purpose |
|---|---|
| `OMNIMUX_ACCESS_TOKEN` in `$DSH_HOME/.credentials.yaml` (or `$DSH_HOME/omnimux/access-token`) | Who you are. Issued by device login. Never sent to the browser. |
| `OMNIMUX_API_KEY` / `OMNIMUX_TOKEN` | Metered video/API calls. Unchanged. |
| `DEEPSEEK_API_KEY` in `$DSH_HOME/.credentials.yaml` | Agent `web_search` (official `web-search-deepseek` provider). Configured from the official **Settings → 插件 → Web Search** card; never sent to the browser. |
| `OMNIMUX_SITE_URL` or config `siteBaseUrl` (default `https://omnimux.ai`) | Login and `/api/user/self` |
| `OMNIMUX_BASE_URL` (default `https://api.omnimux.ai/v1`) | Video API |

Startup only describes the stored access token. Settings **个人资料** can start device login (`client_name: omnimux`). **应用** lists official catalog rows from `GET /omnimux/apps` without a login gate.

Official Apps rows come from `apps/catalog.json` (floor, empty after retiring legacy `omnimux-accounts`) plus an optional Host GET of `{siteBaseUrl}/apps/catalog.json` when `Config.apps.remote` is true. The cache is `$DSH_HOME/omnimux/apps/`. The browser never fetches the site file. Install uses the catalog's pinned `install_spec` through `/omnimux/plugins`. Connected accounts are listed on Host `GET /omnimux/accounts` (legacy `docs/contracts/apps-catalog.md` was retired).

## Workbench and Clip

The Hub registers the authenticated HMR revision snapshot and rebuild listener before loading the official watcher. A window connecting during that import can read the current module graph immediately. If the Hub is disposed during the import, the late result cannot start another watcher. [Host implementation](src/hmr/host.js) and [connection tests](src/host/hmr-registration.test.js).

The existing Hub WebSocket associates each authenticated window with its current conversation and viewport. At the first step of a turn, the Hub requests fresh authenticated viewports, including when the conversation is still registering its first viewport. The refresh has a 600 ms deadline. A single valid Clip editor for the conversation adds a compact project, revision, playhead and selection summary to `<ui_context>`. In canvas mode the summary also includes the workspace and node IDs. [Clip context contract](../../docs/contracts/clip-live-control.md#可见入口编辑权和对话上下文)

Clip sends live commands through the target window and confirms them through its Host routes. Automatic surface following leaves Clip tools on the current workbench. `clip_open` handles explicit project navigation to the canvas Portal or standalone editor. [Clip command contract](../../docs/contracts/clip-live-control.md#租约命令与失败)

## Project session search

The managed Bots sidebar uses the pinned DSH stream format to show Project search results. The existing owner-only route filters the Host's session list for Bot ownership and archive selection before it asks the default DSH full-text index to rank user prompts and assistant responses. The route verifies that each excerpt comes from a current message and checks ownership again before returning it. Short-lived page references let large result lists continue without sending every earlier session ID again. References are scoped to the signed-in browser, query, and archive selection. Without a managed Bot tree, the sidebar uses the native DSH search.

## Product chrome

The host half embeds overlay config in the Web index (`window.__OMNIMUX_BRAND__`). The browser half covers official whale / wordmark / tab title / favicon without detaching React nodes. Empty-session hero mark prefers the official `conversation.hero.brand.mark` slot (`priority: -10`); `coverHeroFish` remains the DOM fallback. Config fields (all optional): `productName`, `logoSvg`, `wordmarkText`, `replaceHeroMark`, `hidePreviewBadge`, `rewriteWelcome`, `heroHeadline`, `heroHeadlineFit`, `heroHeadlineMaxPx`, `heroHeadlineMinPx`. Brand defaults are existing configuration, not the current public positioning; read the Config source rather than restoring an old social-team tagline from this document.

### Composer session permission icon button

`src/client/composer-compact.js` and `src/client/composer-density-layout.js` reuse the upstream `conversation.input.permission` slot (`PermissionSelect`) and present it as a compact `28x28` icon button immediately to the right of the Skills button (default `workspace-write`, matching `@deepseek-ai/dsh-base` and the one-time desktop migration in `app/dsh-desktop-next/src/profile-permission.ts`). When the button lacks a native `title`, `syncPermissionTriggerChrome` mirrors `aria-label` to `title` without overwriting upstream `auto` descriptions. The high-risk `danger-full-access` state applies semantic danger styling (`--dsw-alias-state-error-primary` / `--dsw-alias-interactive-bg-hover-danger`) and continues to reuse the upstream `RiskConfirmation` dialog, while keeping `PlanChip` isolated.

### Adaptive composer model text button

`src/client/composer-model-button.js` (`#1158`) displays an icon plus a static localized label (`模型` / `Model`, etc.) on the official `conversation.input.model` trigger when space permits, and collapses to a `28x28` icon-only button when the card width is under `460px`, the inline density marker is `icon`, or true unclipped row free space falls below `24px`. Expanding back requires at least `48px` of free space (hysteresis against scrollbar toggles and sub-pixel rounding).

## Tool-error rolling log

The Hub records failed tool calls across all sessions (both thrown errors and structured non-throwing failure envelopes) into `$DSH_HOME/omnimux/tool-error-logs/tool-errors-YYYY-MM-DD.ndjson`. Credential fragments, base64 data URIs, and sensitive argument keys are redacted before write; files rotate daily or at 5 MiB (retaining up to 14 files, `0o700` dir, `0o600` files opened with `O_NOFOLLOW`). Successful calls perform zero disk I/O.

Summarize recent failures across sessions with:

```sh
corepack pnpm tool:errors --hours 24
corepack pnpm tool:errors --all --plugin clip --json
```

Pass `--home <path>` to inspect an alternate `$DSH_HOME` profile or `--dir <path>` to point directly at a log directory.

Do not export a `sk-` as `OMNIMUX_ACCESS_TOKEN`. Do not split chrome into a sibling plugin.
