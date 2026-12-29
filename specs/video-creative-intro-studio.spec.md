# Spec: Creative Intro Split Studio & Visual Preset Gallery (Phase 3A)

- **Risk Level**: L2-Light
- **Change Type**: feature
- **Issue**: #1470
- **Scope**: `plugins/plugins/omnimux-workflow/` only (zero edits to `omnimux-video`, `omnimux`, or backend routes/schemas/payloads)
- **Interactive Demo**: Approved standalone HTML demo scene `05-creative-intro-studio-dark.png` prior to implementation.

## Objective

Upgrade `VideoCreativeIntroModal` from the legacy 2-step vertical text-wall wizard into a unified left-controls / right-darkroom-live-preview split studio:

1. **Unified split studio layout**:
   - Left sidebar (`332px` on desktop, opaque L2 surface): compact header with title and close button, borderless tonal pill segmented control (`片名设计` / `文字动效`), scrollable controls, and persistent footer containing honest model/error notices and the primary submit button.
   - Right darkroom preview stage: `16:9` real video frame stage (or tasteful darkroom fallback gradient when `videoUrl` is absent) with a live overlaid title reflecting the user's typed title, selected style preset typography, and selected preview motion (`渐显` / `轻抬` / `推进`), paired with a compact darkroom timestamp scrubber and motion replay pills directly underneath.
2. **Visual 2-column preset gallery**:
   - Present all 8 existing `CREATIVE_INTRO_PRESETS` as compact 2-column visual typography specimen cards rendered with pure CSS and allowlisted `--dsw-static-*` tokens (zero images, zero bare hex/rgba).
   - Keep `custom` style textarea disclosure directly under the gallery when selected.
3. **Accessible motion controls & quick frame jumps**:
   - Replace the legacy native checkbox inside the creative intro modal with an accessible `role="switch"` pill switch using canonical `dsh-ui-kit` switch tokens (keeping `.wf-video-intro-checkbox` intact in CSS for `VideoMattingModal`).
   - Add quick frame jump buttons (`首帧` / `25%` / `中段`) on the `文字动效` tab alongside the persistent timestamp scrubber.
4. **Zero contract drift**:
   - Preserve `VideoCreativeIntroPayload`, `VideoCreativeIntroModalProps`, model availability guards (`imageModel` / `videoModel`), IME-safe Escape handling, drag-out backdrop guard, and focus restoration unchanged.

## Acceptance Criteria

- **AC-1 (Split Studio & Live Preview)**:
  - All 8 preset specimen cards and the `16:9` live preview stage appear simultaneously without requiring a Step 1 -> Step 2 blocking wizard click.
  - Typing into `[data-intro-title-input]` updates `[data-intro-live-title]` immediately; switching presets updates `data-intro-preview-preset` and `aria-checked`; picking `custom` reveals `[data-intro-custom-style]`.
  - Clicking preview motion pills replays the title entrance animation and updates `data-intro-preview-motion`.
- **AC-2 (Motion Tab & Payload Fidelity)**:
  - Switching to `[data-intro-tab-btn="motion"]` displays the accessible `role="switch"` `[data-intro-motion-toggle]` and quick frame jump buttons.
  - Submitting invokes `onConfirm` with exact `{ timeSeconds, title, presetId, customStyle, includeMotionVideo }`.
  - Missing `imageModel` disables submit and shows `[data-intro-image-unavailable]`; missing `videoModel` disables the switch and forces `includeMotionVideo: false`.
- **AC-3 (Interaction Guards & Responsive Stacking)**:
  - Dragging mouse down inside the dialog and releasing on the backdrop does not close the modal; Escape dismisses when idle and is ignored while submitting.
  - At `<= 780px` (verified down to `390px`), the studio stacks cleanly with zero horizontal overflow (`scrollWidth <= clientWidth`).
- **AC-4 (DESIGN.md v3.0 & Gate Invariants)**:
  - Zero bare hex, `rgb()`, `rgba()`, `backdrop-filter`, or `transition: all` in `videoTools.css`.
  - `.wf-video-intro-checkbox` stays intact for `VideoMattingModal`.
  - Zero middot separators in `videoCreativeIntro.*` zh/en strings.
  - `prefers-reduced-motion: reduce` disables title entrance animations and switch transitions.

## Non-Goals

- Canvas-anchored config cards for `VideoBreakdownModal` and `VideoElementReplaceModal` (Phase 3B).
- Changing backend creative intro prompt builders, runner logic, or downstream node planning.

## Assumptions & Falsification

- **A1**: Allowlisted `--dsw-static-*` tokens plus `color-mix()` provide sufficient visual differentiation for all 8 preset specimen cards and Light/Dark contrast without introducing bare colors.
  - *Falsified if*: `verify-dsw-tokens` flags any token or Light/Dark browser QA shows illegible specimen or title contrast.
- **A2**: Removing the Step 1 -> Step 2 gate does not break any existing workflow test or caller contract.
  - *Falsified if*: `prepush:check`, `group-operation-compat.e2e.test.mjs`, or existing workflow tests reference removed step attributes.
