# Multi-Select Output `+` Drag Batch-Connect, Blank-Drop Create Menu & Click Fix

Related Issue: `#687`

## 1. Benchmark & Root Cause Research

### LibTV Reference Canvas Observations (Live Browser Audit)
- Multi-selecting ≥2 nodes renders a selection frame with a circular `+` trigger on the right vertical midpoint.
- **Click `+`**: opens the downstream creation menu beside the handle (`引用选中的 N 个节点`), gating target types based on compatibility across all selected items.
- **Drag `+` across canvas**: the `+` badge follows the cursor while rendering N smooth converging cubic Bezier curves — one from every selected node's right output handle converging into the moving `+` endpoint.
- **Drop on existing node**: magnetically snaps while hovering a target node and batch-connects all compatible selected nodes to that node in one atomic undo step (`Cmd+Z` reverts all created edges together).
- **Drop on empty canvas**: freezes the converging Bezier curves + `+` badge at the drop coordinates and opens the downstream creation menu right beside the drop point; selecting an option creates the node anchored to the drop point and batch-wires all selected nodes in one atomic undo step.

### OmniMux Root Causes Diagnosed
1. **Clicking `+` fails with any pointer movement (`MultiSelectOutputHandle.tsx`)**: The existing button uses bare `onClick` with no drag-threshold disambiguation (`DRAG_INTENT_THRESHOLD = 4`). Moving the pointer by a few pixels during press cancels the native `click` event while providing no drag preview.
2. **Menu portal stacking order (`components.css`)**: `.wf-action-menu` portals to `document.body` with `z-index: 1000`, tied with `.wf-floating-selection-bar` (`1000`) and positioned below host overlays/modals (`1100–1250`) and other canvas portals (`9999+`). Raising `.wf-action-menu` to `z-index: 9999` prevents occlusion.
3. **Grouped node coordinate mismatch (`CanvasEditor.tsx`, `planMultiSelectActions.ts`)**: `multiSelectOverlayGeometry` and `defaultDownstreamPosition` compute bounds from raw `node.position` without summing ancestor `parentId` offsets, misplacing the `+` handle, floating bar, and handle anchors whenever selected nodes live inside a group.

## 2. Design & Alignment Decisions

1. **OmniMux Native Neutral UI First**: Preview Bezier paths, moving `+` endpoint badge, and target hover outlines strictly use `--dsw-alias-*` and `--wb-*` neutral surface/border/ring/error tokens (no brand-blue accent spam, no `backdrop-filter`, no bare hex/rgb/rgba literals, and no `·` separators).
2. **Reuse Existing Graph Gateways**: All edge creation and node spawning route through `validateConnectionDetailed`, `planMultiSelectFanInMutation`, and `applyCanvasInputMutation(..., { undoStep: true })` so cycle/duplicate/self-loop/type-contract validation and single-step undo stay unified.
3. **Show, Don't Tell**: Batch connecting onto an existing or newly spawned node provides immediate visual feedback via rendered edges; no redundant success toast is emitted. Rejection/warning notices fire only when a drop fails with zero valid connections or mutation rejection.
4. **High-Frequency Drag Isolation**: Continuous `pointermove` preview coordinates live inside `MultiSelectOutputHandle` state rather than pushing per-frame updates through `CanvasEditor` / `<ReactFlow>`; `CanvasEditor` is notified only when hovered target `{ nodeId, compatibility }` changes.

## 3. Acceptance Criteria

- **AC-1 (Reliable Click Menu)**: Clicking `+` (displacement `< 4px`) opens `CanvasNodeActionMenu` visibly (`z-index: 9999`) above overlays with count-aware title (`引用选中的 N 个节点` / `Reference N selected nodes`), compatible/incompatible option gating, and atomic creation + batch wiring; second click or `Escape` toggles/closes cleanly.
- **AC-2 (Converging Drag Preview)**: Dragging `+` (`>= 4px`) replaces the resting trigger with a moving `+` badge and renders smooth converging cubic Bezier curves (`Position.Right -> Position.Left`) from every selected regular node's right handle into the moving `+` badge.
- **AC-3 (Drop on Compatible / Partial Existing Node + Atomic Undo)**: Hovering a valid or partially compatible node snaps the endpoint to that node's left input handle and shows a neutral primary outline; releasing batch-connects all valid selected nodes in one atomic undo step (`Cmd+Z` reverts all created edges cleanly) with zero redundant success toast.
- **AC-4 (Drop on Incompatible Existing Node)**: Hovering a fully incompatible target (type mismatch, duplicate, or cycle) shows a dashed error outline without snapping; releasing rejects with the localized reason notice and adds zero edges.
- **AC-5 (Drop on Empty Canvas Creates & Connects)**: Releasing over blank canvas freezes the converging Bezier curves + `+` badge and opens `CanvasNodeActionMenu` beside the drop point; selecting an enabled type spawns the node vertically centered on the drop point, wires all selected nodes in one atomic undo step, and clears the frozen preview. `Escape` or outside click dismisses the menu and clears the frozen preview.
- **AC-6 (Grouped Nodes, Themes & Narrow Viewport)**: Group-nested multi-select selections compute accurate absolute coordinates for the `+` handle, floating bar, and converging curves; UI holds across dark (`1440×900`), light (`1440×900`), and narrow (`640×900`) viewports.

## 4. Hypothesis & Falsification Criteria

- **Hypothesis**: Disambiguating `< 4px` clicks from `>= 4px` drags in `MultiSelectOutputHandle`, raising `.wf-action-menu` to `z-index: 9999`, projecting grouped node positions to absolute canvas coordinates, and routing batch target/blank drops through `validateConnectionDetailed` + `applyCanvasInputMutation` solves click unresponsiveness while enabling atomic LibTV-grade drag batch-connect within OmniMux's neutral UI system.
- **Falsification**: Reproducing `< 4px` jitter on `+` fails to open the menu, `.wf-action-menu` drops behind `z-index > 1000` overlays, grouped selection handle coordinates deviate by ancestor group offset, or batch target/blank drops create multiple undo steps or bypass validation contracts.

## 回归验证

### 多选 `+` 手柄点击微移响应与菜单防遮挡

- 输入范围：画布选中 ≥2 个非分组节点，`pointerdown` 后经历 `0px` 与 `< 4px` 微小位移释放（含 Chromium 把 `click` 派发给祖先 `.wf-canvas-editor` 的场景）、拖拽中按 `Escape` 后物理松手，以及 `.wf-action-menu` 传送至 `document.body` 的层级规则。
- 性质：点击（位移 `< 4px`）在旁侧打开 `[data-testid="canvas-node-action-menu"]` 并吞掉祖先背景误触发的 `click`、二次点击可靠收起、`.wf-action-menu` 具备 `z-index: 9999`、`.wf-canvas-editor` 裁剪溢出、`640px` 窄屏自动左翻不遮挡 `+` 徽章；拖拽 `>= 4px` 展示汇聚曲线，拖拽中 `Escape` 不清选。
- 属性用例：`plugins/plugins/omnimux-workflow/src/canvas/editor/components/MultiSelectOutputHandle.test.mjs`
- 撤回后失败：运行 `node --import plugins/plugins/omnimux-workflow/test-setup.mjs --test plugins/plugins/omnimux-workflow/src/canvas/editor/components/MultiSelectOutputHandle.test.mjs`，撤回 `handlePointerDown` 绑定及 `.wf-action-menu` 层级提升后，5 项用例全部失败（`trailing backdrop click must be swallowed` 实测 `true !== false`，`converging SVG preview should appear` 实测 `null`，`z-index: 9999` 实测匹配到 `z-index: 1000`）。
- 恢复后通过：同一命令与输入 5 项用例全部通过（exit 0）。

### 分组内多选子节点绝对坐标与汇聚锚点投影

- 输入范围：包含单层/嵌套 `parentId` 分组父链与循环 `parentId` 边界的多选节点集合、`comfy-page` 无端口节点过滤、同文件兄弟路径 `planQuickConnectEdges`（⌘L），以及 4 类素材（`text`/`image`/`video`/`audio`）两两组合对各类目标节点的顺序批量连线校验。
- 性质：分组子节点的包围盒、右侧句柄起点、左侧目标锚点与 ⌘L 连线顺序均精确累加祖先偏移且受环路保护，`comfy-page` 统一被排除于端口连接之外，批量连线产出边均严格满足 `validateConnectionDetailed`。
- 属性用例：`plugins/plugins/omnimux-workflow/src/canvas/editor/utils/planMultiSelectDragConnect.test.mjs`
- 撤回后失败：运行 `node --import plugins/plugins/omnimux-workflow/test-setup.mjs --test plugins/plugins/omnimux-workflow/src/canvas/editor/utils/planMultiSelectDragConnect.test.mjs`，撤回 `resolveAbsoluteNodePosition` 的 `parentId` 祖先偏移累加后，分组内节点投影实际返回 `{ x: 20, y: 30 }`（预期 `{ x: 560, y: 290 }`），右侧句柄实际返回 `[{ x: 370, y: 150 }, ...]`（预期 `[{ x: 770, y: 250 }, ...]`）触发断言失败。
- 恢复后通过：同一命令与输入 7 项用例全部通过（exit 0）。

## Counting scope

- Tracked under `plugins/plugins/omnimux-workflow/src/canvas/` and `specs/multiselect-drag-connect.spec.md`.
