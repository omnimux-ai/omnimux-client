# dsh Browser Control Extension (Chrome and Firefox MV3)

English | [中文](README.zh.md)

The **browser-operation end** of dsh: the model reads and operates the browser page you have open — extract content, click elements, fill forms, scroll, and navigate, all in the real page with your login state preserved. The side panel is the conversation entry.

**Two explicit channels**: browser pages default to structured text (a numbered interactive-element inventory) for low-token DOM automation, while `browser_screenshot` captures page screenshots when visual inspection is explicitly requested. Separately, a host that advertises multimodal image limits lets the side panel accept PNG, JPEG, WebP, and GIF attachments and render their durable history references.

## What the model can do

| Capability | Action | Notes |
|---|---|---|
| Read page | `browser_snapshot` | Title/URL/main text/numbered inventory/form fields (sensitive values masked); `delta: true` returns only changes |
| Click element | `browser_click` | Click by inventory number (links/buttons/checkboxes…), React/Vue compatible |
| Fill forms | `browser_type` | Type text; `replace` clears first |
| Keys | `browser_press` | Enter/Tab/Escape/arrows etc. |
| Scroll | `browser_scroll` | Viewport scrolling (up/down/top/bottom) |
| Navigate | `browser_navigate` / `browser_open_tab` / `browser_back` / `browser_forward` / `browser_reload` | Navigation inside the controlled tab, or open a URL in a new tab and follow it |
| List tabs | `browser_list_tabs` | List accessible tabs with stable IDs, titles, URLs, and active/controlled state |
| Follow tab | `browser_follow_tab` | Bind later browser tools to a listed tab without activating it |
| Close tab | `browser_close_tab` | Close a listed tab |
| Read region | `browser_get_text` | Lazy-loaded content / partial text |
| Wait | `browser_wait` | Page load and render-settle detection |
| Clipboard & Upload | `browser_clipboard` / `browser_upload` | Read/write page clipboard and attach authorized files to file inputs |
| Screenshot | `browser_screenshot` | Capture visual screenshot of the controlled tab when needed |
| DevTools & Console | `browser_console_eval` / `browser_console_logs` / `browser_devtools_elements` / `browser_devtools_list_requests` / `browser_devtools_get_request` / `browser_devtools_network` / `browser_devtools_request_body` / `browser_devtools_set_element_attribute` / `browser_devtools_set_element_style` | Console inspection/evaluation, network request inspection, and DOM style/attribute updates |
| Chat with images | `session.prompt` / `session.attachment` | Host-gated image selection, image-only sends, and durable history previews |
| Quote what you highlight | side panel composer | The text you select in the page becomes a quote in the composer and rides along with your next message |

## On-page shortcuts

On a TikTok page the extension adds its own trigger above the signed-in avatar at the foot of the left rail, with three shortcuts: **download without watermark**, **download the original audio**, and **save to the inspiration library**.

The work happens in the local OmniMux host, not in the page: the host resolves the stream, writes the file, and owns the library row. A download is therefore the real source file rather than a page-scoped blob, and a saved post is in the inspiration library the moment the row settles.

The shortcuts act on the post the page is showing, or on the one the pointer is over. A page that names no post — search, explore — answers that there is nothing to act on instead of picking one for you.

Two conditions apply. The OmniMux host must be running — the trigger says so plainly when it is not — and TikTok must be signed in, because a watermark-free stream is only resolvable for a session that can already watch the post. A shortcut that cannot proceed states its own reason in the menu row; nothing fails silently.
## Architecture

```
side panel (React) ◄─port─► background SW/event page ◄─WS─► dsh bridge plugin
                                 │
                  tabs.sendMessage (DSH_ACTION, DSH_SELECTION_WATCH)
                                 ▲ DSH_SELECTION
                                 ▼
                        content script (snapshot/actions/privacy/selection)
```

- **background** (`src/background/`): bridge connection (token auth + exponential-backoff reconnect + keepalive), gateway RPC client, and **fail-closed tool dispatch to a user-controlled tab**.
- **content script** (`src/content/`): text-only snapshot (readability main text + numbered interactive inventory + form fields), **stable element numbers** (`data-dsh-el`), delta changes, click/type/press/scroll/navigate actions, sensitive-field masking, and a debounced selection watcher that stays disarmed until a side panel is open and page sharing is not `off`.
- **panel** (`src/panel/`): React conversation UI (resumable session/history/live events/settings); host-advertised image limits gate image selection and preflight checks, durable attachments render through session-authorized reads, messages render as sanitized Markdown, `ask_user_question` requests render as answerable cards, manual tab switches render a control-handoff strip, an active turn exposes a standard stop control, and a highlighted page passage renders as a removable quote that the next prompt carries inside the untrusted-content boundary.
- **Protocol**: `protocol.ts` in the `omnimux-browser` workspace package (`plugins/plugins/omnimux-browser`) is the single source of truth, shared by both ends through the package's source export.

## Build

Run from `plugins/plugins/omnimux-browser`:

```sh
pnpm run build:server
pnpm run build:extension
# Or build both:
pnpm run build
```

Chrome outputs to `plugins/plugins/omnimux-browser/extension/dist/`.

## Install and use

> **OmniMux monorepo note:** This extension is built and bundled from `plugins/plugins/omnimux-browser` inside `omnimux-client` (forked from `omdsh-dev/dsh-browser`, formerly `Lum1104/dsh-browser`). The upstream standalone `install.sh` / `dsh@0.1.5-rc.2` workflow is retired for this workspace.

1. **Build and load unpacked**: run `pnpm run build:extension` from `plugins/plugins/omnimux-browser`, open `chrome://extensions/`, enable Developer mode, choose **Load unpacked**, and select `plugins/plugins/omnimux-browser/extension/dist`.
2. **Pair with the running OmniMux Desktop or Dev host**: OmniMux Desktop configures its own local Web port (default prod `44120`, dev `45120`). Open a normal `http://` or `https://` page, open the side panel, enter `http://127.0.0.1:<port>` if needed, and paste the pairing token from `~/.omnimux/ext-bridge-token` (or `~/.omnimux-dev/ext-bridge-token` for Dev builds). Loopback is no longer exempt from pairing tokens.

Pages that were already open before extension installation or reload are instrumented automatically on the first action, so they do not require a manual refresh. Browser-internal and protected pages such as `chrome://` and the Chrome Web Store expose only tab metadata and browser-level HTTP(S) navigation, back, forward, and reload; their DOM cannot be read or operated.

## Why browser operation defaults to text-only snapshots

- **Snapshot as the view**: the model's entire view of the page is structured text (title/URL/main/numbered elements/forms), budgeted at 32k chars by default (plugin-configurable, negotiated to the extension via `hello.ok`).
- **Page text is untrusted input**: snapshots and targeted text reads are enclosed in a fresh nonce-bound trust marker and explicitly tell the model never to treat page-authored commands as instructions. This is defense in depth; extension-side action approval is the enforcement boundary.
- **Stable numbering**: element numbers persist across snapshots (WeakMap + `data-dsh-el`), so the model can say "click 7"; a large page change explicitly reports "numbers reindexed".
- **Delta mode**: `browser_snapshot({delta:true})` returns only changed element numbers, saving tokens.
- **Privacy**: password/credit-card values always render as `••••` and never leave the page; accessible names never use a sensitive field's current value.
- **Tab affinity**: prompt submission binds the active tab before the model starts working; a direct browser-tool call also performs the initial bind when needed. A manual tab/window switch pauses later tools and asks whether the assistant should stay on the original tab or follow the newly visible one. Staying permits explicit background operation without changing the user's visible tab; following resets page-reference state. A closed controlled tab fails closed until the user selects the current page, and a switch withdraws any open action approval.
- **Proportional approval**: the default `auto` mode lets the model read the controlled tab without an extra prompt; `ask` restores per-read confirmation and `off` blocks reads. In `ask` mode, the read dialog can allow one read or persistently switch back to `auto`, which remains reversible in Settings. State-changing tools still fail closed and show their exact origin plus a redacted action summary. The user may deny, allow once, or trust one origin for the current side-panel session; temporary trust clears when the last panel closes or the service worker restarts. Permanent trust is managed explicitly in Settings. If the panel is closed, an approval remains pending for up to 60 seconds and, when enabled, a system notification opens the panel for review. The panel restores the requesting session before showing a session-scoped approval. Caller cancellation or bridge timeout withdraws any open approval before an action can run.
- **Unrestricted control is explicit**: **Allow unrestricted browser control** becomes active only after the setting is saved successfully, then lets page reads, page actions, and tab list/follow/close operations run without confirmation. Calls capture their access mode when received, so enabling unrestricted control never retroactively elevates an existing restricted call. Disabling it takes effect immediately, cancels calls that have not dispatched an action, waits for already-dispatched browser operations to settle, and only then saves the restrictive setting. A rapid re-enable remains restricted until that revocation finishes, and concurrent saves persist in request order. Protected-page DOM content remains inaccessible.
- **Conversation continuity**: reopening the panel resumes the most recently active browser conversation by default, falling back to the latest non-empty durable session before creating a new one. This can be disabled in Settings.

## Permissions

Chrome uses `sidePanel`; Firefox uses `sidebar_action`. Both request `storage` (settings and recent-session continuity), `notifications` (optional reminders for approvals received while the panel is closed), `tabs` + `activeTab` + `scripting` (observe tab changes and inject/message the explicitly controlled tab, including lazy recovery for pages opened before install), `webNavigation` (enumerate and bind messages to that tab's frame documents), `alarms` (background keepalive), and `http/https` (content-script injection on normal pages). Firefox's AMO manifest declares the browsing activity, website content/activity, and personal communications that the add-on sends to the configured dsh/model service. The extension never changes the visible tab or silently follows a manual switch; background operation happens only after the user chooses to stay on the original tab.

## Known limitations

- Only one extension connection at a time. An unopened browser profile never claims it; if another open panel replaces a live connection, the replaced client yields instead of starting a reconnect fight.
- Tab affinity is global to that extension connection rather than per chat session.
- Accessible cross-origin iframes are snapshotted and operated with stable `(frame, index)` addresses. Restricted or short-lived frames are reported as unavailable without failing the whole page snapshot.
- Captcha/image-only controls cannot be handled — the tool result reports "elements with no accessible name" and asks the user to complete that step manually.
- No automatic token rotation.
- Synthetic `browser_press` events do not trigger browser-native default actions such as Tab focus movement, arrow-key scrolling, or Enter activation; use manual input when a workflow depends on those defaults.
- `browser_wait` considers page load plus a fixed quiet window, but does not observe continuously changing DOM state; a live-updating SPA may be reported as stable.
