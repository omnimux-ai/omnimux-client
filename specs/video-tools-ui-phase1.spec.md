# Spec: Video Tools UI Polish Phase 1

- **Risk Level**: L2-Light
- **Change Type**: feature
- **Issue**: #1462
- **Scope**: `plugins/plugins/omnimux-workflow/` only (zero edits to `omnimux-video`, `omnimux`, or backend routes/schemas)
- **Interactive Demo**: Approved standalone HTML demo covering all Phase 1 scenes in Light/Dark/390px prior to implementation.

## Objective

Implement Phase 1 of the video tools UI polish aligned with `DESIGN.md` v3.0:

1. **Video Toolbar Customizer (`VideoToolbarCustomizeModal`)**: replace the 5-row vertical slot list with a horizontal 5-slot capsule preview stage inside a neutral darkroom backdrop, paired with borderless tonal candidate chips and a live `N / 5` counter.
2. **Multilingual Video Dubbing Modal (`VideoDubbingModal`)**: remove the bordered 18-cell language grid in favor of borderless tonal language pills, refine the voice mode switcher into a rounded pill segmented track, replace native `<select>` controls with canvas `CustomSelect`, and replace the native checkbox with an accessible `role="switch"` pill switch while preserving the BGM volume slider and Step 2 script editor.
3. **Floating Pill Optical Micro-Polish (`components.css`)**: add `@media (prefers-reduced-transparency: reduce)` solid opaque fallbacks for L1 frosted floating bars, optical icon-side `-2px` padding balance for icon+label buttons, and Layer 1 `90ms ease-out scale(0.96)` press feedback respecting `prefers-reduced-motion: reduce`.

## Acceptance Criteria

- **AC-1 (Toolbar Customizer WYSIWYG Preview Stage)**:
  - Horizontal 5-slot capsule rail renders pinned slots (`data-pinned-slot-id`) with drag-and-drop reorder, accessible left/right move buttons, remove button, empty slot placeholders, and a trailing visual-only `More` preview pill.
  - Header and candidate section display live `N / 5` count in `tabular-nums`.
  - Candidate chips use borderless tonal fills, disable at 5/5, and preserve `data-candidate-tool-id`.
  - Dragging from inside the dialog and releasing on the backdrop does not close the modal; direct backdrop click, close button, Cancel, and Escape close it cleanly with focus restoration.
- **AC-2 (Dubbing Modal De-Bordered Controls)**:
  - All 18 language buttons render without hard borders; active pills use `--omnimux-accent-container` and `--omnimux-accent-on-container`; max selection remains 8.
  - Voice mode tabs use a rounded pill segmented track preserving `role="tablist"`, `role="tab"`, and `aria-selected`.
  - Model and speaker voice selectors render via `CustomSelect` (no native `<select>` elements), with portal listbox layered cleanly above the modal backdrop and guarded against accidental modal dismissal when closing the dropdown.
  - BGM toggle uses `button[role="switch"][aria-checked]` inside a borderless tonal card; toggling controls the BGM volume slider visibility.
  - Step 1 to Step 2 preparation and render payload contracts remain unchanged.
- **AC-3 (Floating Bar Optical Polish & Reduced-Transparency Fallback)**:
  - L1 frosted `.wf-floating-top-pill__group`, `.wf-floating-top-pill__single`, and `.wf-floating-selection-bar` fall back to solid opaque surfaces with `backdrop-filter: none` under `prefers-reduced-transparency: reduce`.
  - Icon+label buttons apply `padding: 4px 10px 4px 8px` and Layer 1 press scale `scale(var(--omnimux-motion-press-scale, 0.96))`, collapsed under `prefers-reduced-motion: reduce`.
- **AC-4 (DESIGN.md v3.0 & Gate Invariants)**:
  - Zero bare hex, `rgb()`, `rgba()`, `backdrop-filter`, or `transition: all` in `videoTools.css`.
  - Existing CSS gate slices in `components.css` remain clean.
  - Zero middots in added zh/en copy.
  - Light, dark, and `390px` narrow viewports render with zero horizontal overflow and legible contrast.

## Non-Goals

- Filmstrip frame extraction scrubber, crop/subtitle single-row darkroom bars (Phase 2).
- Creative intro dual-column studio and canvas-anchored config cards (Phase 3).
- Any backend, planner, routing, or model catalog changes.

## Assumptions & Falsification

- **A1**: `CustomSelect` portal (`z-index: 9999`) stacks above `.wf-video-dub-backdrop` (`z-index: 1200`) and closes cleanly via `useCanvasDismissLayer` LIFO Escape without dismissing the modal underneath.
  - *Falsified if*: Escape or outside-click on an open `CustomSelect` inside `VideoDubbingModal` closes the modal instead of only the dropdown, or renders beneath the modal backdrop in browser QA.
- **A2**: Reusing existing `lucide-react` icon names (`ChevronLeft` rotated 180deg for right move) preserves all existing E2E icon stub compatibility without touching unrelated test files.
  - *Falsified if*: `group-operation-compat.e2e.test.mjs` or build fails on missing icon exports.
- **A3**: Adding optical padding and press transform strictly outside `floatCss` and `alignedCssTail` in `components.css` keeps `canvas-ui-craft-alignment.test.mjs` and `pill-overflow.e2e.test.mjs` green.
  - *Falsified if*: any CSS slice assertion or pill overflow check fails.
