# Spec: Real Video Filmstrip & Single-Row Darkroom Trim Bar (Phase 2A)

- **Risk Level**: L2-Light
- **Change Type**: feature
- **Issue**: #1466
- **Scope**: `plugins/plugins/omnimux-workflow/` only (zero edits to `omnimux-video`, `omnimux`, or backend routes/schemas)
- **Interactive Demo**: Approved standalone HTML demo scene `02-darkroom-trim-dark.png` prior to implementation.

## Objective

Upgrade the inline clip trim bar (`VideoTrimBar`) and add reusable darkroom capsule primitives for Phase 2:

1. **Client-side filmstrip extractor (`videoFilmstripExtractor.ts`)**: extract evenly distributed video frame thumbnails from the source `<video>` via an offscreen `<video>` + `<canvas>`, with bounded LRU caching, progressive frame emission, `AbortController` cancellation, timeout guards, proper decoder cleanup, and silent non-throwing fallback to hairline darkroom ticks when decoding or canvas readback is unavailable (including CORS-tainted sources).
2. **Backwards-compatible darkroom scrubber (`VideoRangeScrubber.tsx`)**: add optional `frames`, `darkroom`, and `showInlineDurationPill` props so `VideoReshootBar` and `VideoSmartExtendBar` remain unchanged while darkroom mode displays a real filmstrip (or ticks fallback), left/right unselected dim overlays, crisp accent handles, and a centered inline `tabular-nums` duration pill without a second readout row.
3. **Single-row darkroom trim bar & shared primitives (`VideoTrimBar.tsx`, `videoTools.css`)**: introduce `.wf-video-darkroom-bar`, `.wf-video-darkroom-icon-btn`, and `.wf-video-tools-btn--darkroom-ink` using allowlisted static neutral tokens (`--dsw-static-neutral-850`, `--dsw-static-neutral-900`, `--dsw-static-neutral-00`, `--dsw-static-neutral-100`) so both Light and Dark themes preserve a consistent neutral darkroom surface.

## Acceptance Criteria

- **AC-1 (Filmstrip Extraction & Safety)**:
  - `computeFilmstripTimestamps` returns evenly distributed mid-bucket samples clamped within `[0, max(0, duration - 0.04)]`; invalid durations return `[]`.
  - LRU cache caps stored entries at `24` and promotes hits.
  - Offscreen `<video>` always removes listeners, pauses, clears `src`, and calls `load()` on finish or abort.
  - Canvas taint / SecurityError / decode failure returns `null` cleanly and renders the darkroom tick fallback without console errors or broken images.
- **AC-2 (Single-Row Darkroom Trim Bar)**:
  - Renders single-row `.wf-video-trim-bar.wf-video-darkroom-bar.wf-video-trim-bar--darkroom` with Cancel (`X`), darkroom filmstrip scrubber + inline `tabular-nums` duration pill, exact-seconds toggle (`Hash`), audio toggle (`Volume2`/`VolumeX`), and high-contrast `.wf-video-tools-btn--darkroom-ink` confirm button.
  - Exact-seconds sub-strip expands cleanly when toggled and preserves Enter/blur commit and clamping.
  - Keyboard scrubbing (`ArrowLeft`/`ArrowRight`/`Shift`/`Home`/`End`), Escape dismissal, and `onConfirm({ startSeconds, endSeconds, keepAudio })` remain intact.
- **AC-3 (Shared Scrubber Non-Regression)**:
  - `VideoReshootBar` and `VideoSmartExtendBar` omit the new optional props and continue rendering the existing non-darkroom scrubber and `.wf-video-scrubber__readout`.
- **AC-4 (DESIGN.md v3.0 & Gate Invariants)**:
  - Zero bare hex, `rgb()`, `rgba()`, `backdrop-filter`, or `transition: all` in `videoTools.css`.
  - Reduced-motion rules cover the new darkroom buttons.
  - Light, dark, and `390px` narrow viewports render legibly with zero horizontal overflow.

## Non-Goals

- Single-row darkroom crop and subtitle-remove bars (Phase 2B).
- Creative intro dual-column studio and canvas-anchored config cards (Phase 3).
- Backend frame extraction endpoints or changes to trim execution contracts.

## Assumptions & Falsification

- **A1**: Offscreen `<video>` can decode same-origin local/blob MP4 sources and emit JPEG data URLs without adding `crossOrigin="anonymous"`.
  - *Falsified if*: browser QA with a local MP4 fails to populate `<img>` thumbnails in the filmstrip.
- **A2**: `--dsw-static-neutral-850`, `--dsw-static-neutral-900`, `--dsw-static-neutral-800`, `--dsw-static-neutral-00`, and `--dsw-static-neutral-100` are all present in `dsw-token-allowlist.json` and pass `verify:dsw-tokens`.
  - *Falsified if*: `verify:dsw-tokens` flags any new token reference.
- **A3**: Keeping base `.wf-video-trim-bar` and `.wf-video-scrubber` untouched preserves `VideoReshootBar` and `VideoSmartExtendBar`.
  - *Falsified if*: `VideoTrimBar.test.mjs` non-darkroom regression test fails.
