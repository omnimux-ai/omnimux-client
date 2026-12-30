# Spec: Canvas-Anchored Inline Config Cards for Frame Breakdown & Element Replace (Phase 3B)

- **Risk Level**: L2-Light
- **Change Type**: feature
- **Issue**: #1472
- **Scope**: `plugins/plugins/omnimux-workflow/` only (zero edits to `omnimux-video`, `omnimux`, or backend routes/schemas/payloads)
- **Interactive Demo**: Approved standalone HTML demo scene `04-inline-config-card-dark.png` prior to implementation.

## Objective

Complete Phase 3 of the video tools UI aesthetic upgrade by transforming `VideoBreakdownModal` and `VideoElementReplaceModal` from full-screen dimmed backdrop modals into **canvas-anchored floating L2 config cards** positioned directly beside the source video node:

1. **Pure anchoring geometry & lifecycle hook (`videoAnchorCardPosition.ts`)**:
   - Prefer right side of the source video node (`anchorRect.right + 16px`).
   - Auto-flip to the left side (`anchorRect.left - cardWidth - 16px`) when near the right viewport edge.
   - Fall back gracefully to centered mode when `anchorRef` is omitted, viewport width `<= 640px`, or neither side fits cleanly without heavily overlapping the source node.
   - Synchronously compute initial placement via `useLayoutEffect` (SSR fallback `useEffect`) and keep anchored on `resize`, capturing `scroll`, and `ResizeObserver` (guarded for non-browser/JSDOM environments).
2. **Canvas-native cards with zero full-screen dark veil on desktop**:
   - `mode === 'anchored'` renders the opaque L2 card directly in a `document.body` portal (`aria-modal="false"`) with a subtle horizontal edge connector stem pointing toward the source video node, leaving the canvas and source video fully bright and visible.
   - Outside pointer click and Escape dismiss cleanly via `useCanvasDismissLayer` (`dismissOnOutsidePointerDown: true`, `dismissOnEscape: true`).
   - `mode === 'centered'` wraps in `.wf-video-anchor-backdrop` (`aria-modal="true"`) with drag-out safe click dismissal for narrow viewports or isolated callers without `anchorRef`.
3. **Embedded `16:9` darkroom source preview & borderless tonal controls**:
   - Both cards display an embedded `16:9` darkroom tray containing the live source `<video>` preview (or subtle icon fallback when `videoUrl` is absent).
   - `VideoBreakdownModal`: compact header with right-aligned `tabular-nums` metadata, borderless tonal dimension pills preserving `data-breakdown-dim` and `aria-pressed`, and full-width primary confirm CTA.
   - `VideoElementReplaceModal`: compact header with noisy decorative model badge pill removed (keeping honest `[data-elrep-unavailable]` notice when no model is available), borderless tonal pill mode tabs, borderless 3-column reference image grid preserving `maxRefs` cap across mode switches, borderless quick templates, clean textarea, and full-width primary CTA.
4. **Optional wiring in `MaterialNode/index.tsx`**:
   - Attach `nodeCardRef` to `.wf-material-node__card` and pass optional `anchorRef` and `videoUrl` props to both components. All existing callers omitting those props continue working seamlessly via centered fallback.

## Acceptance Criteria

- **AC-1 (Positioning Math)**:
  - Right-side placement, left-side auto-flip, viewport vertical clamping, connector clamping, and narrow/missing/cramped centered fallback are covered by deterministic pure unit tests.
- **AC-2 (Anchored Interaction & Payload Fidelity)**:
  - Both cards render with `data-anchor-mode="anchored"`, zero `.wf-video-anchor-backdrop` veil when space permits, dismiss on outside pointer down and Escape, and fall back to `data-anchor-mode="centered"` when `anchorRef` is omitted.
  - Existing callbacks and payload shapes (`dimensions[]`, `{ mode, selectedImageIds, description }`) remain unchanged.
  - `VideoElementReplaceModal` removes the noisy header model badge pill while keeping honest `[data-elrep-unavailable]` status when `models[mode]` is null.
- **AC-3 (DESIGN.md v3.0 & Gate Invariants)**:
  - Zero bare hex, `rgb()`, `rgba()`, `backdrop-filter`, or `transition: all` in `videoTools.css`.
  - `.wf-video-reshoot-bar__model`, `.wf-video-reshoot-bar__prompt`, `.wf-video-reshoot-bar__notice`, and `.wf-video-intro-checkbox` remain intact.
  - `prefers-reduced-motion: reduce` disables transitions on new interactive chip/card controls.
  - Zero middot separators in UI/spec strings.

## Non-Goals

- Changing planner logic, downstream node creation, backend schemas, or other video tool modals.

## Assumptions & Falsification

- **A1**: Attaching `anchorRef` to `.wf-material-node__card` gives accurate screen coordinates even under ReactFlow zoom/pan, and capturing `scroll` + `resize` updates placement smoothly.
  - *Falsified if*: Live browser QA shows misaligned connector offset or clipping at right/bottom viewport edges.
- **A2**: Removing the decorative header model pill in `VideoElementReplaceModal` does not break any existing automated test.
  - *Falsified if*: `prepush:check` or existing workflow tests assert `[data-elrep-model]` or `.wf-video-reshoot-bar__model` inside `VideoElementReplaceModal`.

## 回归验证

### 原位配置卡连接线 1px 外延偏移

- 输入范围：右侧锚定 `.wf-video-anchor-card__connector--right` 与左侧锚定 `.wf-video-anchor-card__connector--left` 样式规则，卡片与源节点间距为 `16px`。
- 性质：连接线水平偏移量严格等于 `-16px`，不出现 `-17px` 的 1px 外延溢出。
- 属性用例：`plugins/plugins/omnimux-workflow/tests/VideoInlineConfigCardsPolish.test.mjs`
- 撤回后失败：在修复前运行 `node --test plugins/plugins/omnimux-workflow/tests/VideoInlineConfigCardsPolish.test.mjs`，右侧连接线规则实际为 `left: -17px;`，断言预期匹配 `left: -16px;` 失败。
- 恢复后通过：将左右连接线偏移校准为 `-16px` 后重跑同一命令，该用例退出码为 0 并全部通过。

### 视口跨越 640px 断点切换布局时丢失焦点

- 输入范围：`VideoBreakdownModal` 与 `VideoElementReplaceModal` 在桌面端 `1280x800` 锚定打开并将焦点置于卡片内控件（维度按钮与描述输入框），随后视口缩放至 `500x800` 并恢复至 `1280x800`。
- 性质：在 `anchored` 与 `centered` 之间双向切换时，外层 portal 根容器保持稳定槽位，卡片 DOM 节点不被卸载重建，当前键盘焦点始终停留在原交互控件上。
- 属性用例：`plugins/plugins/omnimux-workflow/tests/VideoInlineConfigCardsPolish.test.mjs`
- 撤回后失败：在修复前运行 `node --test plugins/plugins/omnimux-workflow/tests/VideoInlineConfigCardsPolish.test.mjs`，两个弹窗在 `anchored -> centered` 切换时均触发 `AssertionError: card DOM node must not remount when flipping anchored -> centered`。
- 恢复后通过：统一两个弹窗的 `createPortal` 外层根容器后重跑同一命令，全部 3 项用例退出码为 0 并通过。
