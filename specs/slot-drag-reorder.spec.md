# 规格：画布所有素材卡槽拖拽交换顺序与 `@` 引用自动同步

- 关联工单：#1214
- 适用范围：`plugins/plugins/omnimux-workflow`

## 目标

1. 让画布节点配置面板中的所有素材卡槽支持点击拖动交换顺序，覆盖 `strip`（图片多图参考、视频多模态混合参考、音频/文本卡槽）、`pair`（首尾帧互换与移入空槽）和 `named`（具名兼容卡槽），同时提供 `Alt+ArrowLeft` / `Alt+ArrowRight` 键盘重排能力。
2. 拖动或通过交换按钮调整顺序后，自动同步更新输入框里的 `@` 引用：包括存储的 `@ref[nodeId:slotIndex:label]` 序号、编辑器原子胶囊序号与缩略图、`@Image1` / `@图片1` 等槽位引用实时匹配、`@` 联想菜单候选顺序、`compat.fingerprint` 以及执行快照和多模态编译顺序。
3. 所有交换、移动和引用同步都在单次可撤销（`Cmd+Z` / `Ctrl+Z`）图变更事务内完成，不改变现有图连线拓扑，也不破坏已有槽位视觉尺寸与门禁契约。

## 范围与契约

1. **显式显示顺序字段（`src/shared/graph/materialNode.ts`、`src/shared/graph/slotDisplayOrder.ts`）**：
   - 在 `MaterialNodeData` 新增可选 `slotDisplayOrder?: string[]`，仅记录 `strip` 预设下用户显式重排后的 `edgeId` 顺序（支持跨模态混排，如 `[视频 1, 图片 2, 音频 3]`）。
   - `orderMediaSlotItemsForDisplay` 与 `resolveVisibleMediaSlotOrdinals` 接受可选 `explicitEdgeOrder?: readonly string[]`，未提供时保持与现有排序行为完全一致。
   - 新增 `isStripReorderableSlot` 统一判定 `strip` 可重排槽位（参考媒体槽或组合文本/prompt 槽）。
2. **分配、执行与编译同源（`assignOperationSlots.ts`、`inputAssignment.ts`、`prepareExecutionSlotGraph.ts`、`materialGatewayExecutor.ts`）**：
   - `assignOperationSlots` 与 `InputAssignmentArgs` 支持 `slotDisplayOrder`；`strip` 预设存在显式顺序时按该顺序排列可重排记录并派生 `assigned` 与指纹。
   - `prepareExecutionSlotGraph` 与 `materialGatewayExecutor` 消费同一 `slotDisplayOrder`，保证 UI 角标、执行快照与提交顺序 1:1 一致。
3. **统一 `slotSwap` 图变更与 `@ref[...]` 自动同步（`canvasInputMutationGateway.ts`、`canvasSlotRecompute.ts`）**：
   - 新增 `CanvasSlotSwapMutation` 与 `mutation.slotSwap`，分别处理：同槽顺序互换、跨槽兼容互换或移入空槽（含 `pair` / `named` 与托管视频 `videoSlotDrafts`）、以及 `strip` 跨模态视觉重排。
   - 既有 `orderedSlotSwap` 同步维护 `slotDisplayOrder`；`recomputeCanvasSlots` 清理已断线的 `edgeId` 并在任何重算后调用 `syncPromptRefOrdinals` 刷新存活 `@ref[nodeId:slotIndex:label]` 序号与 `compat.fingerprint`。
4. **Pointer Events 拖拽交互与 `@` 候选同步（`SlotWells/`、`ConfigPanel/index.tsx`、`referenceCandidates.ts`、`components.css`）**：
   - 新增纯策略模块 `slotDragPolicy.ts`（`DRAG_THRESHOLD_PX = 5`、`canSwapWells`、`findDropTargetAtPoint`）。
   - `SlotWells.tsx` 实现 Pointer Events 拖拽状态机、`document.body` Portal 浮层幽灵卡片（不透明语义底色）、目标高亮框、`Escape` 取消、拖后抑制误点击、`draggable={false}` 禁原生图拖以及 `Alt+ArrowLeft/Right` 键盘重排；保留既有 `data-slot-state` 之前全部 DOM 属性顺序，且仅通过 `data-slot-draggable="true"` / `data-slot-dragging="true"` / `data-slot-drop-target="true"` 表达可拖与拖拽态（不改动既有 `className`，并在 `invalid`/`inactive`/不可拖槽位上省略）。
   - `referenceCandidates.ts` 在提供 `mediaSlotOrdinals` 时按 `slotIndex` 升序排列编号媒体候选，确保 `@` 联想菜单实时对齐卡槽顺序。
   - `ConfigPanel/index.tsx` 将 `handleSwapWell` 与 `pair` 对调按钮接入 `slotSwap`（`undoStep: true`），不弹多余成功 Toast。
5. **文档更新**：同步更新 `plugins/docs/contracts/canvas-generation.md` 的「选择和素材」条款。

## 假设

假设在画布工作流中引入可选 `slotDisplayOrder` 配合统一的 `slotSwap` 原子图变更与 Pointer Events Portal 拖拽层，能够以零新增运行时依赖的方式覆盖 `strip`、`pair`、`named` 全部卡槽排序及跨模态混排，同时在 `ConfigPanelShell` 的 CSS `scale(1/zoom)` 缩放、React Flow `nodrag` 和 `CanvasEditor` 文件拖放捕获下保持准确命中与单击无误触，并在单步撤销事务内使 UI 卡槽序号、提示词 `@` 引用（`@ref[...]` 与 `@Image1`/`@图片1`）、联想菜单候选与执行编译结果严格一致。

## 证伪方式

以下任一情形即证伪上述假设：
1. 任意预设（`strip` 同槽/跨模态、`pair` 已填互换/移入空槽、`named` 兼容互换）在真实浏览器拖动时出现坐标偏移、原生图片拖拽劫持、松手后误触发点击插入/悬浮预览，或 `< 5px` 点击被误判为拖拽。
2. 交换卡槽后，`@ref[...]` 的存储 `slotIndex` 或胶囊标签、`@Image1`/`@图片1` 缩略图、联想菜单顺序、`compat.fingerprint` 或 `compileMultimodalPrompt` 输出与界面左到右序号不一致，或 `Cmd+Z` 无法一步同时还原卡槽与提示词。
3. 不兼容跨类型互换（如 `digital_human` 角色图与驱动音频）未被拒绝，或托管视频 `videoSlotDrafts` 在 `pair` 移动/互换后丢失或重复占位。
4. 现有单测/DOM 测试、新增 E2E 测试、`verify:dsw-tokens`、`guard:popover`、`verify:stages` 或 `prepush:check` 失败。

## 开源对标与方案决策

- 决策级别：L2-Light
- 决策类型：ux-paradigm
- 决策边界：在 `plugins/plugins/omnimux-workflow` 内实现全部素材卡槽（`strip`/`pair`/`named`）拖拽换序及提示词 `@` 引用自动同步，不新增运行时依赖、不改变既有 47px 卡槽尺寸或连线拓扑契约。

### 对标 1：仓内既有 `SlotWells`、`canvasInputMutationGateway` 与 `PromptTokenEditor`

- 来源：`plugins/plugins/omnimux-workflow/src/canvas/editor/components/MaterialNode/ConfigPanel/SlotWells/SlotWells.tsx`、`plugins/plugins/omnimux-workflow/src/shared/graph/canvasInputMutationGateway.ts`、`plugins/plugins/omnimux-workflow/src/shared/graph/slotDisplayOrder.ts`
- 固定版本：`4289d3faa`
- 证据引用：`SlotWells.tsx`、`canvasInputMutationGateway.ts`、`slotDisplayOrder.ts`、`PromptTokenEditor.tsx`（提交 `4289d3faa`）
- 证据等级：source-read
- 借鉴点：沿用既有 `SlotSelection` / `orderedSlotSwap` / `resolveVisibleMediaSlotOrdinals` 与 `applyCanvasInputMutation(..., { undoStep: true })` 单事务状态流，以及 `PromptTokenEditor` 对 `currentReferences` 变化时的聚焦态光标保留与胶囊原地刷新机制。
- 不采用及原因：不采用 HTML5 原生 `draggable` 与 `dragover`/`drop`，因为配置面板位于 `ConfigPanelShell` 的 CSS `scale(1/zoom)` 反缩放容器与 React Flow `nodrag` 作用域内，且 `CanvasEditor` 已挂有 `onDragOverCapture` 文件拖放捕获；HTML5 拖拽难以精确控制 `5px` 点击/拖拽阈值、缩放幽灵图定位与 `Escape` 取消，也无法统一支持 `Alt+ArrowLeft/Right` 键盘重排。同时不引入第三方拖拽库（如 `dnd-kit`），避免扩大运行时依赖体积与锁文件变更。
- 反面样本或已知限制：HTML5 原生拖放在跨浏览器（尤其缩放容器与 Electron Webview）中的 `dragImage` 偏移和 `pointer-events` 穿透问题已有明显局限，且会在未达位移阈值时与卡槽点击插入 Token 行为冲突。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（基于现状最小改动：仅在同槽扩展交换按钮或使用 HTML5 `draggable`） | 变更面小，无需自定义指针状态机 | 跨模态 `strip` 与空槽移动无法覆盖；HTML5 拖拽与 `scale(1/zoom)`、`nodrag` 及画布文件拖放捕获冲突；按钮过多增加 47px 卡槽视觉噪声 | 混合 `[图片, 视频, 音频]` 无法拖换顺序，缩放画布下幽灵图偏移或误触发点击 | 放弃 |
| 方案 B（推荐方案：统一 `slotSwap` 网关变更 + `slotDisplayOrder` + Pointer Events Portal 拖拽 + 全链路 `@` 同步） | 一次覆盖 `strip`/`pair`/`named` 全预设与跨模态混排，零新增依赖，单步可撤销，UI 与编译顺序严格一致 | 需同步修改分配、重算、网关、编辑器候选排序与执行层并补全跨预设回归 | 需严格守住既有 DOM 属性顺序、`invalid`/`inactive` 禁拖及托管视频 `videoSlotDrafts` 兼容性 | 采用 |

### 证伪条件与最小验证

- 推翻条件：真实浏览器拖拽在缩放面板下出现幽灵图偏移或误触点击，或 `slotDisplayOrder` 与 `videoSlotDrafts` / `assignOperationSlots` 发生顺序漂移导致单测或 E2E 失败。
- 最小实验：先在仓外独立 HTML 演示页验证 Pointer Events + Portal 幽灵图 + 5px 阈值与 `@` 胶囊实时同步交互，再在工作树内编写单测、JSDOM 测试与真实浏览器 E2E 覆盖全预设。
- 原创与许可证声明：全部交互、纯策略与状态同步代码均为本仓原创实现，未复制第三方代码或视觉资产。

## 回归验证

### `strip` 跨模态连续交换保留 `prompt`/组合文本卡位置

- 输入范围：包含 `prompt` 组合文本上游（`e-txt`）、图片（`e-img`）与视频（`e-vid`）的 `video_multi_ref` `strip` 节点，以及同时包含 `-1`/`-2` 哨兵引用的提示词；依次执行 `e-txt`↔`e-img`、`e-vid`↔`e-img`、`e-txt`↔`e-img` 三次 `slotSwap`。
- 性质：`slotDisplayOrder` 在连续交换中保持已重排 `prompt`/组合文本卡的位置不被重置到末尾，同时保留 `@ref[...:-1:...]` 与 `@ref[...:-2:...]` 哨兵序号并同步更新 `compat.fingerprint`。
- 属性用例：`plugins/plugins/omnimux-workflow/src/shared/graph/slotSwapAndPromptSync.test.mjs`
- 撤回后失败：仅将 `swapInDisplayOrder` 临时撤回至调用 `orderMediaSlotItemsForDisplay` 的旧实现后，运行 `node --import ./plugins/plugins/omnimux-workflow/test-setup.mjs --test plugins/plugins/omnimux-workflow/src/shared/graph/slotSwapAndPromptSync.test.mjs`，第 2 次交换后 `slotDisplayOrder` 实际为 `['e-img', 'e-vid', 'e-txt']`，业务断言预期 `['e-txt', 'e-img', 'e-vid']` 失败（4/5 通过，1/5 失败）。
- 恢复后通过：恢复 `swapInDisplayOrder` 中与 `assignOperationSlots` 对齐的 `explicitRank` + `(slotRank, ordinal)` 比较器后，同一命令和输入 5/5 全部通过，退出码为 0。
