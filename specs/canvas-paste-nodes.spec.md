# Canvas Direct Paste for Video, Audio, Image, and Text Nodes

Related Issue: `#702`

## 1. Benchmark & Scope

Users working on the `omnimux-workflow` canvas frequently bring external assets from Finder/Explorer, screenshots, copied web media, or text snippets onto the canvas. Previously, `useKeyboardShortcuts` intercepted `Cmd/Ctrl+V` with `preventDefault()` and only pasted from an in-island node memory ref, while external media files, clipboard screenshots, and text snippets were ignored on the canvas.

### Target User Journeys
1. **Local file paste (video / audio / image)**: Copying a media file in Finder/Explorer (or any file exposing a native path via `__DSH_HOST_PATHS__.pathFor`) and pasting onto the canvas creates an import material node of matching modality (`video` / `audio` / `image`) using `LocalFileDraft`, with `status: 'ready'` and preview ready.
2. **In-memory media / screenshot paste**: Copying a screenshot or media bytes without a local disk path uploads the bounded bytes to `POST /omnimux-workflow/api/workspaces/:id/assets/media-bytes`, validates magic bytes server-side, writes to `<ProjectRoot>/assets/imported/`, registers in `assets.json`, and spawns an import material node referencing `/omnimux-workflow/api/workspaces/:id/file?rel=...&rev=sha256:...` (never persisting `blob:` URLs).
3. **Text & text-file paste**: Pasting plain text or `.txt` / `.md` files spawns a `text` material node with `nodeKind: 'import'`, `selectedTool: 'text-editor'`, `status: 'ready'`, and `content` populated (with `prompt: undefined`), ready for downstream text/image/video/audio consumption.
4. **Mixed batch & spatial placement**: Pasting multiple supported files in one clipboard payload spawns nodes stacked cleanly via `planViewportSpawnPosition` (or anchored at the right-click position when invoked from ContextMenu) without overlapping existing nodes or groups, and commits atomically in a single `Cmd/Ctrl+Z` undo step.
5. **Clipboard priority**: Copying nodes inside the canvas stamps an `application/x-omnimux-canvas` token onto the system clipboard. Pasting prioritizes in-canvas nodes ONLY when that token matches the current copy session; any newer external file/screenshot/text copy takes precedence over stale in-canvas clipboard state.
6. **Focus, modal & split-screen isolation**: Pasting inside `<input>`, `<textarea>`, `<select>`, `contentEditable`, CodeMirror (`.cm-editor`), modals/overlays (`.wf-modal-overlay`, `[aria-modal="true"]`, `.wf-stage-overlay[data-visible="true"]`, `.wf-text-stage-overlay[data-visible="true"]`, `.wf-shortcuts-overlay`, `.wf-director-panel`), or outside `.wf-canvas-root`/`.wf-canvas-editor` (such as split-screen Chat) never triggers canvas node creation.
7. **ContextMenu paste**: Right-click `Paste` remains enabled on canvas pane/node/selection menus and pastes system clipboard media/text or in-canvas nodes at the menu flow coordinates, with clear localized fallback guidance when asynchronous clipboard permissions are unavailable.

## 2. Security & Architectural Invariants

Aligned with `plugins/docs/contracts/plugin-security-boundaries.md` and `plugins/AGENTS.md`:
- **Dual route auth**: `mediaBytesRoutes` enforces route-level `peer` or `connection.requestRejection` (fail-closed `503` when `connection` seat is unavailable), plus `assertAudioRequestOrigin` (`403 not-local` on cross-origin / `same-site` / missing origin / userinfo).
- **Magic-byte sniffing (415 fail-closed)**: Server sniffs raw file headers (`identifyPastedMedia`) for safe raster images (`png`, `jpg`, `gif`, `webp`, `bmp`, `tiff`, `avif`, `heic`), videos (`mp4`, `mov`, `webm`, `mkv`, `avi`), and audios (`wav`, `flac`, `mp3`, `aac`, `m4a`, `ogg`), explicitly rejecting `image/svg+xml`, HTML, XML, JSON, scripts, and empty payloads with `415 unsupported-media`.
- **Symlink-safe async ingest**: `ingestMediaBytes` uses `node:fs/promises` (`lstat`, `open` with `O_CREAT | O_EXCL | O_NOFOLLOW`, `link`, `unlink`) + `assertProjectWriteSafe` + `assertDiskSpace`, enforces `100 MiB` media cap (`413 media-save-budget`) and bounded concurrency (`4`), verifies `(dev, ino)` before exclusive `link()`, and cleans only its own unregistered temp/dest inode on failure or abort.
- **No `blob:` persistence & Show, Don't Tell**: Zero `blob:` URLs enter node snapshots; successful paste renders nodes visibly without emitting redundant `toast.success` banners. Warnings/errors surface only on blocked/unsupported/oversized/failed actions.

## 3. Acceptance Criteria

- **AC-1**: Pasting local or in-memory video (`mp4`/`webm`/`mov`), audio (`wav`/`mp3`/`m4a`/`ogg`/`flac`), image (`png`/`jpg`/`webp`/`gif`), and text (plain text or `.txt`/`.md`) directly onto the canvas spawns ready material nodes for all 4 modalities with `readNodeInputSource(node).availability === 'ready'`.
- **AC-2**: In-memory image/video/audio paste persists via `/omnimux-workflow/api/workspaces/:id/assets/media-bytes` into `assets/imported/` and renders using project file URLs with `rev=sha256:...` and zero `blob:` URLs in state or `sanitizeNodes`.
- **AC-3**: `mediaBytesRoutes` rejects unauthenticated (`401`/`403`/`503`), cross-origin (`403`), oversized (`413`), and SVG/HTML/disguised (`415`) payloads before registering or corrupting workspace state, and preserves concurrent ledger updates.
- **AC-4**: When a Finder/Explorer file paste includes both `files` and filename text in `text/plain`, only the media node is created (no duplicate text node). Mixed batches skip unsupported items/directories with a localized warning while committing valid items in one atomic `undoStep: true` mutation (`Cmd/Ctrl+Z` removes the batch cleanly).
- **AC-5**: In-canvas `Cmd/Ctrl+C` + `Cmd/Ctrl+V` continues cloning selected nodes and internal edges; copying external content after an in-canvas copy pastes the external content instead of stale in-canvas nodes.
- **AC-6**: Text inputs, TextStage/CodeMirror, MaterialNode text card editing, modals, DirectorPanel, and outside-canvas areas (split-screen Chat) are never intercepted; consecutive viewport pastes never overlap existing nodes/groups.
- **AC-7**: ContextMenu `Paste` is actionable on canvas/node/selection menus and pastes at the right-click coordinates; Dark/Light themes and narrow viewports (`640x900`) remain clean with zero middot separators in UI copy.

## 假设

假设一：将 `useKeyboardShortcuts` 中的 `Cmd/Ctrl+C` 和 `Cmd/Ctrl+V` 在启用画布原生剪贴板委托时放行原生 `copy` 与 `paste` 事件，配合 `useCanvasPaste` 同步提取 `DataTransfer` 快照、`application/x-omnimux-canvas` 会话令牌与媒体魔数校验端点 `POST /omnimux-workflow/api/workspaces/:id/assets/media-bytes`，即可在桌面壳与浏览器中无损支持视频、音频、图片与文本四种素材的直接粘贴，同时避免拦截输入框、弹窗与分屏对话区域。

## 证伪方式

如果真实 Chromium 浏览器、JSDOM 或 Node 测试中出现以下任一结果，则上述假设不成立：
1. 在画布焦点下触发 `paste` 事件携带视频、音频、图片或文本负载时，未能创建对应 `status: 'ready'` 且 `readNodeInputSource` 就绪的节点，或 Finder 文件的 `text/plain` 文件名多出重复文本节点，或残留 `blob:` URL；
2. SVG/HTML 伪装文件、`> 100 MiB` 超限流、跨域或未鉴权请求未被 `mediaBytesRoutes` 拒绝，或并发上传导致 `assets.json` 丢记录；
3. 输入框、弹窗、TextStage 或分屏对话区粘贴被画布误拦截，或单步 `Cmd/Ctrl+Z` 无法撤销整批粘贴，或 `ShortcutsModal`/`ContextMenu`/`useKeyboardShortcuts`/`ux-overhaul-workflow` 等现有契约与 `pnpm --filter omnimux-workflow test` / `verify:stages` / `workspace-check` 失败。
