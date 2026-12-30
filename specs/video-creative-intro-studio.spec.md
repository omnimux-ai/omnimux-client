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

## 回归验证

### 文字动效页签快速定格按钮被宿主三栏网格规则压扁叠压

- 输入范围：`VideoCreativeIntroModal` 在 `文字动效` 页签渲染的三枚快速定格按钮（`首帧`、`25%`、`中段`）及其父容器，在桌面壳全屏画布（`data-omnimux-conversation-collapsed` + `data-omnimux-left-collapsed` + `data-omnimux-sidebar-toggle-topbar` + `data-omnimux-rightbar-open="true"`）与分屏画布（`data-omnimux-rightbar-open="true"` + `data-omnimux-sidebar-toggle-topbar`）两种 `<html>` 状态下与 `plugins/plugins/omnimux/src/client/conversation-box.js` 导出的 `PRODUCT_STAGE_CHROME` 全部 `grid-template-columns` 选择器进行真实跨样式表匹配。兄弟路径排查：`videoTools.css`、`components.css` 与 `image-tools.css` 中其余类名含 `frame` 的规则均未使用 `display: grid`；`comfyPage.css` 的 `.wf-comfy-page-panel__frame-paused` 使用 `display: grid` 且类名含 `frame`，不在本次修复范围内，单列后续跟进。
- 性质：快速定格容器不匹配任何宿主 `PRODUCT_STAGE_CHROME` 网格选择器，类名为 `.wf-video-intro-quick-stops` 且保持 `display: grid; grid-template-columns: repeat(3, minmax(0, 1fr));`，点击 `25%` 后时间读数更新为 `00:07.0` 且 `aria-pressed="true"`；`videoTools.css` 中不存在选择器含 `frame` 的 `display: grid` 规则。
- 属性用例：`plugins/plugins/omnimux-workflow/tests/VideoCreativeIntroQuickStops.test.mjs`
- 撤回后失败：修复前运行 `node --test plugins/plugins/omnimux-workflow/tests/VideoCreativeIntroQuickStops.test.mjs` 退出码为 1（2/2 失败），分别报 `in state fullscreen-canvas, host shell rule "html[data-omnimux-sidebar-toggle-topbar][data-omnimux-left-collapsed] [class*="frame"]" must not match quick-stop container ".wf-video-intro-quick-frames"` 与 `grid selector ".wf-video-intro-quick-frames" must avoid substring "frame"`。
- 恢复后通过：将容器类名从 `wf-video-intro-quick-frames` 改为 `wf-video-intro-quick-stops` 后重跑同一命令，2/2 全部通过且退出码为 0。
