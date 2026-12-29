# Spec: Single-Row Darkroom Crop & Subtitle Remove Bars (Phase 2B)

- **Risk Level**: L2-Light
- **Change Type**: feature
- **Issue**: #1468
- **Scope**: `plugins/plugins/omnimux-workflow/` only (zero edits to `omnimux-video`, `omnimux`, or backend routes/schemas)
- **Interactive Demo**: Approved standalone HTML demo scene `03-darkroom-crop-light.png` prior to implementation.

## Objective

Complete Phase 2 by migrating `VideoCropBar`/`VideoCropOverlay` and `VideoSubtitleRemoveBar`/`VideoSubtitleRemoveOverlay` onto the shared single-row darkroom capsule primitives introduced in #1467, and close minor follow-ups from #1467:

1. **Single-row darkroom crop bar & refined overlay (`VideoCropBar.tsx`, `videoTools.css`)**: collapse the 2-row bordered crop box into one borderless darkroom capsule (`Cancel`, live `W x H` readout, tonal ratio presets, `Keep/Mute Audio`, high-contrast darkroom-ink confirm button), refine crop stroke, rule-of-thirds hairlines, white circular handles (`10px` visual with `26px` hit area), and borderless darkroom dimension badge.
2. **Single-row darkroom subtitle remove bar & refined overlay (`VideoSubtitleRemoveBar.tsx`, `videoTools.css`)**: upgrade both `auto` and `box` modes to the shared single-row darkroom capsule, refine dashed region strokes and darkroom circular remove button, and tone down the box count pill.
3. **Follow-ups from #1467**: keep `null` slots intact on partial filmstrip decodes (preventing horizontal frame shift), stop `.wf-video-trim-bar__confirm` from overriding darkroom-ink padding, remove duplicated darkroom declarations on `.wf-video-trim-bar--darkroom`, and add a real LRU hit-promotion test in `VideoCropAndSubtitleBar.test.mjs` (leaving existing `VideoTrimBar.test.mjs` assertions untouched).

## Acceptance Criteria

- **AC-1 (Crop Bar & Overlay)**:
  - Single-row `.wf-video-crop-bar.wf-video-darkroom-bar` with zero nested borders or `border-top` divider, wrapping gracefully on narrow viewports with zero horizontal overflow.
  - Ratio presets render as borderless tonal darkroom pills preserving `aria-pressed` and `data-crop-preset`.
  - Preserves live `W x H` readout, audio toggle, Escape dismissal, and confirm callback.
- **AC-2 (Subtitle Remove Bar & Overlay)**:
  - Both `auto` and `box` modes render `.wf-video-sub-bar.wf-video-darkroom-bar` with `.wf-video-darkroom-icon-btn` controls and `.wf-video-tools-btn--darkroom-ink` confirm button.
  - Confirm stays disabled at 0 boxes in `box` mode and enables once `boxCount > 0`.
  - Preserves undo/redo/clear/audio/confirm/Escape contracts and overlay remove button.
- **AC-3 (PR 2A Cleanups)**:
  - `extractVideoFilmstripFrames` preserves `null` slot alignment when only a subset of frames decode (still caching only full strips).
  - `.wf-video-tools-btn--darkroom-ink` keeps its optical `padding: 0 14px 0 11px` across trim, crop, and subtitle-remove bars while `VideoReshootBar` and `VideoSmartExtendBar` remain unchanged.
- **AC-4 (DESIGN.md v3.0 & Gate Invariants)**:
  - Zero bare hex, `rgb()`, `rgba()`, `backdrop-filter`, or `transition: all` in `videoTools.css`.
  - Reduced-motion coverage includes `.wf-video-crop-bar__preset` and `.wf-video-sub-overlay__remove`.

## Non-Goals

- Creative intro dual-column studio and canvas-anchored config cards (Phase 3).
- Any backend, planner, or schema changes.

## Assumptions & Falsification

- **A1**: Reusing `.wf-video-darkroom-bar`, `.wf-video-darkroom-icon-btn`, and `.wf-video-tools-btn--darkroom-ink` keeps Light and Dark themes consistently darkroom-neutral with AA+ contrast.
  - *Falsified if*: Light/Dark browser QA reveals low contrast on presets, readouts, or overlay badges.
- **A2**: Removing `padding: 0 10px` from darkroom confirm buttons does not regress `VideoReshootBar` / `VideoSmartExtendBar`.
  - *Falsified if*: `VideoTrimBar.test.mjs` or `VideoCropAndSubtitleBar.test.mjs` fails or non-darkroom bars shift geometry.
