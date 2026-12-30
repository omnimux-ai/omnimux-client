<div align="center">

<img src="assets/logo.png" alt="dsh-viewer" width="132">

# omnimux-viewer

**Everything renders.** One `display_file` tool that puts images, video, audio, PDF, Office documents and local web pages inline in the [DeepSeek Harness](https://github.com/deepseek-ai) web UI — with a real player, not a filename and a byte count.

[English](README.md) | [中文](README.zh.md) | MIT

</div>

---

## What it does

The harness ships `read_image`, whose job is to put a picture into **model context**. It refuses on a text-only route, it handles four raster formats, and the built-in web client draws no card for it — so the human in front of the screen sees one line of text.

This plugin inverts that. Its job is to put a file **on your screen**. A text-only model route is a normal outcome, not a refusal, and every medium a browser can play is in scope.

**36 file extensions across 6 render kinds:**

| Kind | Element | Extensions |
| --- | --- | --- |
| Image | `<img>` + click-to-zoom lightbox | `png` `jpg` `jpeg` `webp` `gif` `svg` `avif` `bmp` `ico` `apng` |
| Video | `<video controls>`, seekable | `mp4` `m4v` `webm` `ogv` `mov` |
| Audio | `<audio controls>` | `mp3` `m4a` `aac` `wav` `flac` `ogg` `oga` `opus` |
| PDF | embedded viewer | `pdf` |
| Document | converted to PDF, embedded | `docx` `doc` `rtf` `odt` `xlsx` `xls` `ods` `pptx` `ppt` `odp` |
| Web page | sandboxed `<iframe>` | `html` `htm` |

Anything else still gets a card with its type, size and an open link — there is no kind that renders nothing.

On a model route that accepts image input, a `png` / `jpg` / `jpeg` / `webp` / `gif` **also** enters the model's own context, so one call both shows you the file and lets the model see it. Everything else is shown to you only, and the card says so.

## Screenshots

Images, video and audio in one turn — real players, real scrub bars:

![Images, video and audio rendered inline](assets/screenshot-1-media.png)

Word, Excel and PowerPoint, converted on the host and embedded:

![Office documents rendered inline](assets/screenshot-2-office.png)

PDF and a local HTML page, live:

![PDF and HTML rendered inline](assets/screenshot-3-pdf-html.png)

## Install

```sh
dsh plugin --profile web add omnimux-viewer
```

Then add the package name to `dsh.profile.bundles` in your profile's `package.json` and **restart the profile** — bundle membership changes do not hot-reload.

Office rendering additionally needs LibreOffice on `PATH` (or the macOS app bundle):

```sh
brew install --cask libreoffice     # macOS
```

Without it, every other format still works and a document card says exactly what is missing.

## How the bytes reach the page

Two channels, in priority order.

**A signed HTTP route** (`/omnimux-viewer/asset`) streams from the host. It is the only channel that can carry video, audio, PDF or HTML, and the only one that supports range requests — which is what makes a `<video>` seekable at all.

**The durable attachment store** is the fallback. Images only, but it is irreplaceable in two cases: a filesystem backend that exposes no local path (a remote workspace), and rendering a shipped `read_image` result, which has an attachment and no URL.

They are not redundant: a raster on a vision route still goes through the attachment store, because that is the only way it also reaches the model.

## Security

The route **never accepts a path from the browser.** At tool time the host signs the resolved absolute path with a per-harness HMAC key; path and MAC travel together in the URL, and the route honours a path only after the MAC verifies.

- Key: 32 random bytes at `$DSH_HOME/.dsh-viewer-asset-key`, mode `0600`, generated on first use. A self-contained signature rather than an in-process token table, because cards must survive a restart — a card replayed from a months-old session log holds only the URL it was minted with.
- Tampering with the path, swapping keys, dropping the signature, or re-spelling the base64 with padding all return `404`. "Not signed by us" and "signed but the file is gone" return the *same* status, so a probe cannot learn whether a file exists.
- `text/html` and `image/svg+xml` ship with a `Content-Security-Policy` (`sandbox` and `default-src 'none'` respectively): navigating directly to such an asset would otherwise run its script on the app's origin. Everything carries `X-Content-Type-Options: nosniff`.
- Bytes stream with `createReadStream`, not `ctx.fs.readBytes` — the latter materializes the whole file in memory, and a two-hour video is precisely the case this plugin exists for.

## Configuration

Settings are this plugin's own `Config` (`ViewerSettingsSchema`), projected by the harness's settings service. On the 0.2.x generation the form is keyed by this plugin's profile entry id (`viewer`; `omnimux-viewer` is the package name) and written into the active profile patch; on the 0.1.x generation it was the `crosery-viewer` namespace inside `$DSH_HOME/settings.yaml`.

> **Upgrading from 0.1.x:** the harness renames `settings.yaml` to `settings.yaml.imported` and then writes each section into the profile; a section whose id matches no configurable entry is skipped with a `No configurable plugin entry "<id>"` warning. That is what happens to the old `crosery-viewer:` section, because this plugin's entry id is now `viewer`. The four flags therefore fall back to their defaults — set them once in the settings UI.

Every default is the behaviour the plugin exists to provide; each flag gives one piece back.

| Field | Default | Turning it off |
| --- | --- | --- |
| `tool` | `true` | `display_file` is not registered at all |
| `redirectRead` | `true` | `read` may decode a raster into replacement characters again |
| `feedModel` | `true` | images are shown only, never added to model context |
| `supersedeReadImage` | `true` | the shipped `read_image` becomes visible to the model again |

Edit the active profile configuration via the settings UI (or `cordis.patch.yml`); `$DSH_HOME/settings.yaml` only applied to the legacy 0.1.x generation.

## Design notes

**`read` on binary media is not an error.** The shipped filesystem provider samples the file head and throws `FS_NOT_TEXT` on a NUL byte, so `read` aimed at a PNG paints a red failure row with or without this plugin — for a file that exists and is one call away from being on screen. Neither obvious correction removes it: a `tools/pre-execute` denial materializes its own error, and a `tools/post-execute` decision cannot replace the value of a failed result. So the correction runs in the `tools/execute` around-dispatch waterfall and never calls `next()` — no filesystem I/O happens at all, and the authored success is re-projected through the owning tool's own `render` and `presentationMeta`, which replaces the persisted read metadata too. The result is an ordinary successful read whose one line points at `display_file`.

**One image entry point.** `read_image` and `display_file` overlap on exactly one thing — putting a raster into model context — and a model offered both uses both. Measured on a real 2.2 MB PNG: the same image entered context twice in one turn. `display_file` is a strict superset, so `read_image` is hidden per agent via `tools.restrict()` on `agent/created`, retried on `tools/change` because the shipped tool registers behind an async service injection.

**Nested `run_code` calls get no `presentationMeta`.** The registry projects it only for top-level calls, so a `display_file` invoked from inside `run_code` would render as a bare header. The model-facing envelope therefore carries `<media>`, `<bytes>` and `<asset>` elements, and the card rebuilds from its own envelope when metadata is absent — validated through the same narrowing the replay path uses.

**A PDF iframe must not be sandboxed.** `sandbox` without `allow-same-origin` gives an opaque origin, and Chrome's PDF viewer refuses to run there, showing "This page has been blocked by Chrome". Local HTML is the opposite case and keeps the sandbox.

## Development

```sh
npm install
npm run typecheck   # host and client are separate programs — see below
npm run build       # two .d.ts trees + two bundles
npm test            # host & client tests
```

Two tsconfigs are required, not fastidiousness: both halves augment the same `@deepseek-ai/cordis` `Context`, and `sessions` is `SessionStore` on the host but `ISessions` in the browser. One program seeing both augmentations silently resolves the wrong one, because `skipLibCheck` hides the conflict.

`tests/asset-route.test.ts` mounts the handler on a real `node:http` server and issues real requests — range correctness cannot be proven by unit-testing the parser. `tests/convert.test.ts` builds a DOCX with LibreOffice, converts it back, and asserts the artifact starts with `%PDF-`.

## Office conversion and installation details

Documents always convert to PDF using headless LibreOffice (`soffice` / `libreoffice` on PATH, or the macOS app). Each call uses a private `-env:UserInstallation=file://…` profile so an already running desktop LibreOffice does not consume the request without producing output. Conversion is serialized and cached; the key includes the LibreOffice version and source path/mtime/size. Artifacts are written to a temporary directory and renamed into `$DSH_HOME/.dsh-viewer-cache/` atomically. The original upstream verification measured a cold conversion at 2.6–3.6 seconds; this is historical evidence, not a performance guarantee for this checkout.

`tools.restrict()` runs on each agent context, not the global context. Unknown tools must not make `agent/created` throw. `tools/change` handles late asynchronous registration; retries are idempotent and waiting agents use weak references. Changing this host bundle requires a profile restart. A visible legacy `read_image` card is labelled separately from a display card.

HTML is deliberately not redirected by the media correction: reading its source is a valid text operation. Settings can also be pinned in `cordis.patch.yml`, but that patch replaces the entire `config` row, so every intended key must be repeated.

On the historical `dsh-client-modules@0.1.1-rc.2` loader, patch entries must use a resolvable package name rather than an absolute `lib/index.js` path: otherwise only the host half loads. The package must resolve through the profile's dependencies. Host routing uses nested `ctx.inject(['webServer'], …)` rather than a mandatory top-level injection, so headless compositions still register tools without minting HTTP asset URLs.

### Historical upstream acceptance coverage

The Chinese document records an upstream run on dsh `0.1.1-rc.2`, Node `26.7.0`, a `claude-sonnet-5` route and headless Chrome. It is not current OmniMux acceptance. That run covered all seven card variants (including generic files), image lightbox/Escape, playable and seekable video/audio, default-expanded cards, accurate model-context badges and replay after reload. DOCX/XLSX/PPTX iframe responses were PDF bytes with an embedded Chrome viewer. A hidden `read_image` avoided duplicate image context; one display call yielded one image block, and the model identified a visually labelled test image without filename hints.

The same record covers successful `read` redirection without an error row, nested `run_code` envelope recovery, sandboxed HTML, unsigned or tampered URLs returning 404, non-GET returning 405, and byte ranges returning exact 206 content or 416 for out-of-range requests. Conversion tests also verify cache reuse without rewriting output. Re-run the relevant tests and browser journey before relying on these observations for a new revision.

## Harness compatibility

This repository targets DSH `0.4.0-rc.1`. The [package manifest](package.json) declares the supported runtime peer versions. The sections below record the upstream `0.1.x` and `0.2.x` transitions.

Built and tested originally against `0.1.1-rc.2`, the peer ranges carry an explicit prerelease branch per generation because a single broad range silently excludes prereleases whose `major.minor.patch` tuple has no tagged comparator. The `0.2.x` branch reflects moving settings onto the plugin's own `Config` projected by the harness's settings service and durable reads onto the session-scoped service; the `0.3.x` branch extends support to the active repository baseline.

`0.1.2-alpha.2` is deliberately **not** claimed. That train is published incomplete (`@deepseek-ai/dsh-client-runtime` has no build on it, so it cannot install as a set) and it drops `installSettingsSection` and `settingsNamespace` from `@deepseek-ai/dsh-settings` without the replacement mechanism that `0.2.1-rc.3` later introduced. Claiming support would hand users an `ERESOLVE` or a runtime crash, so it stays outside the range. (Upstream's historical `.github/workflows/harness-compat.yml` workflow is not part of this monorepo; compatibility is gated by `omnimux-client` workspace checks.)

## Known limitations

- Local file paths only; URLs are not accepted.
- Video and audio duration/resolution are not in the card header — that needs `ffprobe`. The player shows them.
- Object URLs are revoked at page unload, bounding held blobs by the number of distinct attachments displayed in one page lifetime.
- On a remote workspace with no `processPath`, non-image media have no channel and the card says so.
- No transcoding: a codec the browser refuses (ProRes in a `.mov`) falls back to the `<video>` fallback text.

## Session Highlights Gallery, Lineage Drawer, View in Chat & Read-Only Share Export

The right-hand workbench (`MediaViewerTab`) supports switching between single-asset **Canvas** inspection and the session-wide **Highlights** grid without leaving the current conversation:

- **Highlights Gallery (`画廊`)**: Consolidates `All` (`全部`), `Images` (`图片`), and `Videos` (`视频`) filtering plus `Export share page` (`导出分享页`) into the single top toolbar, renders edge-to-edge `16:10` `object-fit: cover` tiles with video-only duration badges, hover/focus icon actions, and broken-preview placeholders.
- **Asset Detail Drawer (`素材详情`)**: Presents factual asset metadata (`Name`, `Source`, `Type`, measured `Dimensions`, `Turn`) alongside external open/download controls and real generation lineage (`Prompt`, `Parameters`, `Input References`) resolved from session `tool/call` / `tool/result` records, exposing `Reuse prompt` (`复用提示词`), inline `Copy prompt` (`复制提示词`), `View in chat` (`定位到对话`), and `Open in canvas` (`在画布查看`) while collapsing unrecorded generation metadata cleanly.
- **View in Chat (`定位到对话`)**: Restores visibility of the conversation pane via `__omnimuxWorkbench.ensureConversationVisible()`, scrolls the originating turn or media tail card into view, and applies a focus outline pulse.
- **Sanitized Read-Only Share Export (`导出分享页`)**: Redacts tokens and local OS paths, admits only non-private `https://` asset URLs, emits deduplicated Open Graph (`og:*` / `twitter:*`) metadata with a single canonical `og:image`, and downloads a CSP-hardened read-only HTML archive. Server-side hosted sharing (`omnimux-gateway`) is tracked as planned in [session-share-og-contract.md](../../docs/contracts/session-share-og-contract.md).

## Top-Level Fullscreen Image Preview & In-Place Editing

`src/media-viewer/FullscreenImagePreview.jsx` mounts a top-level preview host via `createPortal(..., document.body)` (`z-index: 2147482500`; non-image `AttachmentPreviewModal` is raised to `z-index: 2147482400`) so previews are never clipped by the conversation scroll container, left navigation rail, or right workbench:

- **Four unified entry points**: `ViewerCard` (`display_file` / `read_image`), pure-image chat attachments (`AttachmentTray`), `assistant-media-tail` generated image cards (keeping the hover **Canvas** button and video items on `focus: 'split'`), and the **Image Generation** tab toolbar (`MediaViewerTab`).
- **Below-image quick toolbar**: Provides **Annotate** (Canvas freehand brush and rectangle box, 3 colors, undo/clear, composited onto the reference image before submit; tainted cross-origin canvases degrade to the original image with normalized coordinate hints) and **Add comment** (pinned numbered comments synced into the prompt via `MediaViewerStore`).
- **In-place edit composer & version strip**: Reuses `MediaViewerComposer` (`variant="fullscreen-preview"`, hiding the left image/video mode rail) and shared `src/media-viewer/direct-submit.js` (materializing `blob:` preview URLs for editing submission). Generated results stay inside the fullscreen overlay with a left 1:1 version thumbnail strip and sync back into the session `mediaList` through the cross-package `Symbol.for('omnimux.mediaViewer.store')` store. Closed overlays render `null` with zero idle catalog requests.
- **Shared contract-driven parameters & live cost estimation**: Both the standalone Media Viewer composer and fullscreen preview consume `@omnimux/generation-capabilities` (`projectMediaParameterDomains` / `matchEffectiveVideoVariant`) and `@omnimux/client-shared/model-contracts` (curated core parameters, quality/background labels, dynamic aspect-ratio wireframe geometry, and structured `billing_quote` cost estimation). Image mode forwards `aspectRatio`, `resolution`, `quality`, `background`, and `outputFormat` (plus local batch 1/2/4); video mode consumes grouped `effectiveOperations`, renders single fixed tiers as read-only highlighted pills, displays the `sound` switch strictly when supported, and updates estimated credits live across image tiers, batch count, and video duration.

## License

MIT © Crosery
