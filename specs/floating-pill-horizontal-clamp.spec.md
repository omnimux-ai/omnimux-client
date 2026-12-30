# FloatingTopPill Horizontal Canvas-Edge Clamping

## Goal

Prevent `FloatingTopPill` from overhanging outside `.react-flow` (`overflow: hidden`) when a selected node sits near the left or right canvas edge, and keep clamping accurate during canvas panning and node dragging without subscribing to full viewport transforms.

## Sibling Path Audit

- `MaterialNode`, `CanvasNodeShell` (`VideoCompositionNode` and `comfyPage.tsx`), and `TableNode` all reuse `FloatingTopPill`, so horizontal clamping protects every single-node floating toolbar automatically.
- `GroupTopBar` positions across the group header width and `FloatingSelectionToolbar` computes clamped screen overlay coordinates in `CanvasEditor.tsx`; neither uses centered node-local `FloatingTopPill` action bars.

## Design

- Add pure helper `computePillHorizontalClampShift` in `src/canvas/editor/utils/pillClamp.ts` (preserving `computePillClampShift`).
  - Uses `8px` horizontal safety margin against `.react-flow` left/right edges.
  - Converts screen overflow to React Flow local offset by dividing by `zoom` (falling back to `1` for invalid zoom).
  - Returns `0` when the parent node is completely off-screen left or right so no orphan toolbar stays pinned to an edge.
  - Aligns left edge to `boundaryLeft + margin` deterministically when the pill is wider than the available canvas width.
- Add `useOptionalCanvasStoreApi` in `src/canvas/editor/hooks/useCanvasZoom.ts` so `FloatingTopPill` can subscribe imperatively to `transform[0]`/`transform[1]` and owner node position changes, coalescing measurements with `requestAnimationFrame` and skipping unrelated store notifications.
- Sync `clampShiftRef` and `clampShiftXRef` in a commit-time `useLayoutEffect` so consecutive measurements subtract the actually committed DOM offset and never oscillate.
- Apply horizontal offset via `left: calc(50% + Xpx)` or `left: calc(50% - Xpx)` and expose `data-pill-clamp-shift-x` when clamped.

## 回归验证

### 悬浮胶囊在画布左右边缘被裁切且平移后不重算

- 输入范围：选中节点位于 `.react-flow` 左边缘或右边缘（含 `0.43` 与 `0.86` 缩放）、居中未越界、画布平移进出边界、无关 store 通知、极窄视口以及所属节点完全离屏场景。
- 性质：节点部分或全部在视口内时，胶囊渲染后的左沿不小于 `boundaryLeft + 8px`、右沿不大于 `boundaryRight - 8px`（极窄视口优先对齐左沿）；居中与完全离屏时无水平偏移；平移与节点位移后通过 RAF 合并重测，无关 store 更新不触发测量；基于未偏移坐标重算保持幂等。
- 属性用例：`plugins/plugins/omnimux-workflow/tests/FloatingTopPillHorizontalClamp.test.mjs`
- 撤回后失败：修复前运行 `node --test plugins/plugins/omnimux-workflow/tests/FloatingTopPillHorizontalClamp.test.mjs` 退出码为 1（5/5 失败）：4 项纯函数用例报 `AssertionError [ERR_ASSERTION]: computePillHorizontalClampShift must be exported`，挂载用例在 `0.86` 缩放左侧越界时触发 `AssertionError [ERR_ASSERTION]: expected positive left clamp shift at 0.86 zoom, got null`。
- 恢复后通过：实现水平边界夹取、commit 后 ref 同步及 store 命令式平移/位移订阅后重跑同一命令，5/5 全部通过且退出码为 0。
