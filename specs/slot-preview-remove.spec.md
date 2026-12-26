# 规格：素材预览「停用」改为「移除」并取消上游连线

- 关联工单：#1228
- 适用范围：`plugins/plugins/omnimux-workflow`

## 背景与目标

当前在画布节点配置面板悬停素材缩略图弹出的预览操作栏中，右侧按钮为「停用」（EN: `Disable`）。点击后仅将该槽位绑定标记为 `inactive`，上游素材连线依然留在画布上，不符合用户移除不需要素材时的心智预期。

目标：将素材预览浮层（`SlotHoverPreview`）中的「停用」操作改为「移除」（EN: `Remove`）。点击「移除」后：

1. 原子取消对应的上游素材连线（`removeEdgeIds: [edgeId]`），保留上游素材节点本身；
2. 缩略图立即移除、预览浮层关闭、提示词 `@ref[...]` 序号与退化同步更新（尾删退化为 `@图片N`、前删清理孤儿并重排后续序号），图片节点移除最后一张参考图后回到 `text_to_image`；
3. 支持单步 `Cmd+Z` / `Ctrl+Z` 撤销恢复连线、卡槽与提示词引用，且遵循 Show, Don't Tell 原则（成功不弹冗余 Toast，仅失败时通过 `toast.error` 提示）；
4. 历史存档中已处于 `inactive` 的非视觉槽位仍显示「使用」以便恢复，同时提供「移除」断开连线；孤立失效的 `pinned` 绑定（边已不在 `store.edges`）点击「移除」时同步清理 `slotBindings`、`slotConflicts`、`slotStandbyEdgeIds`、`slotDisplayOrder` 与 `videoSlotDrafts`；未选线路或组不支持状态的节点断边时也同步清理对应槽位记录。

## 范围与契约

1. **双语文案与错误提示**（`dict.zh.ts`、`dict.en.ts`、`submitGuard.ts`、`materialSlotInputs.ts`）：
   - 新增 `'input.remove': '移除'` / `'input.remove': 'Remove'`（保留 `'input.disable'` 与 `'input.use'` 以兼容历史 `inactive` 恢复与独立旧调用方）。
   - 将 `input.reason.unavailable`、`input.reason.incompatible` 及两处宿主提交错误信息中的「替换或停用」统一改为「替换或移除」。
2. **悬浮预览组件与卡槽类型**（`SlotHoverPreview.tsx`、`SlotWells/types.ts`、`SlotWells.tsx`）：
   - `SlotHoverPreviewProps` 新增 `onRemove?: () => void`。传入 `onRemove` 时渲染「移除」（`aria-label={t('input.remove')}`），不再渲染「停用」；历史 `inactive` 槽位保留「使用」按钮；未传 `onRemove` 时兼容既有 `onSetUse` 调用方。
   - `SlotWellsProps` 新增 `onRemoveOccupant?: (slot: string, edgeId: string) => void`，透传给 `SlotHoverPreview` 并在存在 `onRemoveOccupant` 时抑制重复的 `onClear` 按钮。
3. **配置面板移除处理器与兄弟入口**（`ConfigPanel/index.tsx`）：
   - 新增 `handleRemoveOccupant(_slot, edgeId)`：若边存在于 `store.edges`，以 `{ undoStep: true }` 调用 `applyCanvasInputMutation({ removeEdgeIds: [edgeId] })`；若边已不存在（历史坏边/失效 `pinned` 占位），原子清理该 `edgeId` 在 `slotBindings`、`slotConflicts`、`slotStandbyEdgeIds`、`slotDisplayOrder` 与 `videoSlotDrafts` 中的引用并支持单步撤销。
   - 兄弟入口 `textPreview` 在上游含 `edgeId` 时同样传入 `onRemove`，保持所有素材预览入口行为一致。
4. **未选线路/不支持组早返回断边清理**（`canvasSlotRecompute.ts`）：
   - 在 `keepUnresolvedVisualDraft` 与 `groupCompat.unsupportedByGroup || (video && !video.variant)` 两条早返回分支中，当 `removed.size > 0` 时同步清理已断开 `edgeId` 的 `slotBindings`、`slotConflicts`、`slotStandbyEdgeIds`、`slotDisplayOrder` 与 `videoSlotDrafts`。

注：旧版归档 `#140`（`canvas-group-capabilities.e2e.test.mjs`）及 `#2848`（`unified-upstream-input-2848.browser.mjs`）脚本不在本任务修改范围内（不改动其无归属顶层断言）。

## 假设

假设将 `SlotHoverPreview` 的「停用」动作替换为调用既有 `applyCanvasInputMutation({ removeEdgeIds: [edgeId] }, { undoStep: true })`（对不存在的失效边做节点内引用清理），并在 `canvasSlotRecompute` 两条早返回分支补齐断边清理，即可在不改变连线拓扑契约、不新增依赖、不破坏历史 `inactive` 槽位恢复路径的前提下，让所有素材预览入口一键取消上游连线并自动同步缩略图、模式与提示词 `@ref` 引用，且全程支持单步撤销。

## 证伪方式

以下任一情形即证明上述假设不成立：

1. 在 `SlotHoverPreview` 中，传了 `onRemove` 后仍渲染「停用」或出现重复的移除按钮，或历史 `inactive` 槽位丢失「使用」恢复入口。
2. 点击「移除」后目标连线未从 `store.edges` 与 React Flow DOM 移除、上游节点被误删、未同步触发提示词 `@ref` 退化/重排、图片节点未回到 `text_to_image`，或单步撤销无法同时恢复连线与卡槽与提示词。
3. 边已不在 `store.edges` 的失效 `pinned` 占位，或处于未选线路/不支持组状态的节点，在移除/断边后仍残留对应槽位记录。
4. 关联单测、DOM 集成测试、真实浏览器 E2E 或 `prepush:check` 失败。

可执行验证命令：

- `node --import plugins/plugins/omnimux-workflow/test-setup.mjs --test plugins/plugins/omnimux-workflow/src/canvas/editor/components/MaterialNode/ConfigPanel/SlotWells/slotPreviewRemove.dom.test.mjs plugins/plugins/omnimux-workflow/src/canvas/editor/components/MaterialNode/ConfigPanel/slotInteractionRefinement.test.mjs plugins/plugins/omnimux-workflow/src/canvas/editor/components/MaterialNode/ConfigPanel/unifiedTextAudioSlotWells.test.mjs plugins/plugins/omnimux-workflow/src/canvas/editor/components/MaterialNode/configPanelExpand.test.mjs plugins/plugins/omnimux-workflow/src/canvas/editor/components/PromptTokenEditor/referenceBoundaries.dom.test.mjs plugins/plugins/omnimux-workflow/src/shared/graph/promptRefSync.test.mjs plugins/plugins/omnimux-workflow/src/shared/graph/slotUnavailableRecovery.e2e.test.mjs`
- `node --test plugins/plugins/omnimux-workflow/tests/e2e/slot-hover-preview-layout.e2e.test.mjs`

## 免调研声明

本次改动为 `omnimux-workflow` 单插件内部的交互收敛（L1/既有模式复用）：沿用仓内兄弟组件 `StyleSlotHoverPreview` 的 `onRemove` 约定以及既有图变更网关 `applyCanvasInputMutation({ removeEdgeIds }, { undoStep: true })` 与 `readVideoSlotDrafts`，不新增运行时依赖，不修改公共契约文档 `plugins/docs/contracts/*` 或安全/发版边界，故跳过外部开源对标调研。

## 旧标准变更

- `plugins/plugins/omnimux-workflow/tests/e2e/slot-hover-preview-layout.e2e.test.mjs` :: `素材卡槽悬浮预览：卡片随素材比例，操作按钮在卡片外侧下方`
  - 原断言：`A5` 断言 `square.labels` 严格等于 `['替换', '停用']`。
  - 必须改的理由：需求明确将素材预览浮层中的「停用」改为「移除」，点击后取消上游素材连线，旧文案断言已与新产品契约冲突。
  - 新期望证据：`A5` 断言 `square.labels` 严格等于 `['替换', '移除']`；新增 `A11` 验证点击「移除」后预览关闭、缩略图 2 消失、缩略图 1 保留、对应上游连线从 `store.edges` 与 React Flow DOM 移除、上游节点仍保留，以及单步 `window.__canvasStore.getState().undo()` 后连线与缩略图 2 恢复。
- `plugins/plugins/omnimux-workflow/tests/e2e/unified-text-audio-slot-wells.e2e.test.mjs` :: `Issue #339: unified text and audio slot wells render in top material bar across presets and themes`
  - 原断言：断言 `textPreview.actions` 标签为 `['替换', '停用']`，点击 `button:has-text("停用")` 仅隐藏卡槽而保留连线。
  - 必须改的理由：顶部文本/音频卡槽同样复用 `SlotHoverPreview`，需求要求其「停用」按钮统一改为「移除」并取消上游连线。
  - 新期望证据：断言 `textPreview.actions` 标签为 `['替换', '移除']`，点击 `button:has-text("移除")` 后断言卡槽消失且对应上游连线（非空 `removedTextEdgeId`）从 React Flow DOM 断开。

## 回归验证

### 早返回断边清理不残留 `slotDisplayOrder` 自有键

- 输入范围：处于 `keepUnresolvedVisualDraft`（已下线线路）与 `groupCompat.unsupportedByGroup`（线路不支持当前操作）两条早返回分支、且包含 `slotBindings`、`slotConflicts`、`slotStandbyEdgeIds`、`slotDisplayOrder: ['e-gone']`、`videoSlotDrafts` 的生成节点，在断开 `e-gone` 后触发 `recomputeCanvasSlots`。
- 性质：两条早返回分支清理完 `e-gone` 后，`slotBindings.reference_images`、`slotConflicts`、`videoSlotDrafts.image_to_image.reference_images` 均为空，`slotStandbyEdgeIds` 仅保留未断开的 `e-keep`，且 `Object.hasOwn(result.data, 'slotDisplayOrder')` 为 `false`（不留下 `undefined` 自有属性）。
- 属性用例：`plugins/plugins/omnimux-workflow/src/canvas/editor/components/MaterialNode/ConfigPanel/SlotWells/slotPreviewRemove.dom.test.mjs`
- 撤回后失败：将 `canvasSlotRecompute.ts` 的 `delete next.slotDisplayOrder` 临时改回 `next.slotDisplayOrder = undefined` 后运行 `node --import ./plugins/plugins/omnimux-workflow/test-setup.mjs --test plugins/plugins/omnimux-workflow/src/canvas/editor/components/MaterialNode/ConfigPanel/SlotWells/slotPreviewRemove.dom.test.mjs`，结果为 `6 pass / 2 fail / 0 skipped`，两条早返回用例均在 `assert.equal(Object.hasOwn(result.data, 'slotDisplayOrder'), false)` 处失败（`true !== false`）。
- 恢复后通过：恢复 `delete next.slotDisplayOrder` 后复跑同一命令，结果为 `8 pass / 0 fail / 0 skipped`，退出码 0。
