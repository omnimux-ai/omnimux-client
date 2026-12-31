# 元素编辑、擦除、重绘与本地去水印迁入原节点内联宿主

## 假设

`ElementEditOverlay`、`ImageMaskEditorOverlay`（`erase` / `inpaint`）与 `ImageWatermarkRemoveOverlay` 仍经 `ImageToolsOverlayHost` 挂载至 `document.body` 全屏模态遮罩弹窗并重复渲染一份 `<img>`，与 LibTV 的原节点无遮罩原地编辑体验不一致。本 PR 按 #1602 第 4 步将这 4 个模式迁入 `ImageNodeInlineToolHost` 的节点局部 `top-bar` / `overlay` / `bottom-panel` 插槽：保留原图实时可见、移除全屏遮罩与重复图片节点、`erase` 底部收敛为带箭头提交按钮的单行紧凑胶囊、`inpaint` 与 `element_edit` 使用宽度 `480`（窄屏自动夹取）的底部编辑卡，并保持蒙版云端引导导出色 `MASK_GUIDE_COLOR = '#ff00b8'` 不变。

## 证伪方式

1. `inlineCarrier.test.mjs` 验证 `INLINE_MIGRATED_IMAGE_TOOL_MODES` 现包含 `annotate`、`crop`、`element_edit`、`erase`、`grid_split`、`inpaint`、`remove_watermark`，`element_edit` 与 `inpaint` 底部面板宽度为 `480`，其余为未定宽胶囊。
2. `MaskAndInputOverlays.test.mjs` 在 JSDOM 中挂载 `<ImageInlineSlotsProvider>` 与 `<ImageNodeInlineToolHost>`，验证零 `.wf-imgtool-backdrop` 与零重复 `<img>`、屏幕预览读取 CSS 强调令牌而 `MASK_GUIDE_COLOR` 仍为 `'#ff00b8'`、`erase` 使用单行紧凑胶囊且 `inpaint` 保留双行输入框、`element_edit` 空态隐藏标记列表并展示空态头以及移动目标态首次 `Escape` 优先退出选点而不关闭会话。
3. `ImageWatermarkRemoveOverlay.test.mjs` 在 JSDOM 验证零遮罩与零重复 `<img>`、框选/撤销/重做/清空/算法切换/提交/宿主 `Escape` 关闭与焦点恢复，以及内联 CSS 区块无裸色、`backdrop-filter` 与旧弹窗选择器残留。
4. `imageToolbarFoundation.test.mjs` 验证剩余 8 个未迁移工具仍保持原门户作用域；`typecheck`、`omnimux-workflow` build、`group-operation-compat.e2e.test.mjs`、`verify:dsw-tokens`、`guard:popover`、`verify-anti-slop.test.mjs` 与 `prepush:check` 全绿。

## 免调研声明

本 PR 为 #1602 八步拆分规划中的第 4 步，沿用已合入的 PR #1611、PR #1643、PR #1664 内联插槽架构及既定交互参考，不新增外部依赖，不改变后端或网关协议。

## 旧标准变更

- `plugins/plugins/omnimux-workflow/src/shared/imageTools/inlineCarrier.test.mjs` :: `isMigratedInlineImageToolMode activates crop, annotate, and grid_split in PR 3`
  - 原断言：校验 `INLINE_MIGRATED_IMAGE_TOOL_MODES` 仅包含 `['annotate', 'crop', 'grid_split']` 且 `erase` 为未迁出状态。
  - 变更理由：本 PR 将 `element_edit`、`erase`、`inpaint`、`remove_watermark` 迁入节点内联宿主，同步扩展已迁出集合与底部宽度期望。
  - 新期望证据：重命名为 `isMigratedInlineImageToolMode activates crop, annotate, grid_split, element_edit, erase, inpaint, and remove_watermark in PR 4`，并断言 `multi_angle` / `outpaint` 仍未迁出及 `element_edit` / `inpaint` 宽度为 `480`。
- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/ImageTools/imageToolbarFoundation.test.mjs` :: `remaining unmigrated image-tool modal overlays portal to document.body with wf-canvas-root token scope`
  - 原断言：检查清单包含 `ImageMaskEditorOverlay.tsx`、`ElementEditOverlay.tsx`、`ImageWatermarkRemoveOverlay.tsx` 等 11 个门户文件。
  - 变更理由：上述 3 个组件已迁入 `<ImageInlineSlot>` 并移除 `getImageToolOverlayPortalRoot()` 与 `.wf-imgtool-backdrop`。
  - 新期望证据：清单收缩为剩余 8 个未迁移组件，后续 PR 逐批清空直至仅余 `CustomizeToolbarModal.tsx` 与 `ImageLightboxModal.tsx`。
- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/ImageTools/MaskAndInputOverlays.test.mjs` :: `ImageMaskEditorOverlay uses CSS accent tint on preview canvas, preserves #ff00b8 cloud export, and uses unified action card`
  - 原断言：从 `document.body.querySelector('.wf-imgtool-backdrop')` 查询组件并向内部 `img.wf-imgtool-crop-img` 派发 `load` 事件。
  - 变更理由：组件迁入节点内联插槽后不再存在全屏遮罩与重复 `<img>`，改用 `initialSize` 注入与节点内插槽渲染。
  - 新期望证据：断言无 `.wf-imgtool-backdrop` 且 `img` 数量为 0，仍验证预览画布解析强调令牌且 `MASK_GUIDE_COLOR === '#ff00b8'`，同时验证 `erase` 单行紧凑卡与箭头提交按钮。
- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/ImageTools/MaskAndInputOverlays.test.mjs` :: `ElementEditOverlay omits empty list when zero marks and renders action card row`
  - 原断言：从 `document.body.querySelector('.wf-imgtool-backdrop')` 查询卡片且无空态头部。
  - 变更理由：组件迁入节点内联插槽后移除遮罩与重复 `<img>`，并按 PRD 03 补齐空态头、动作胶囊删除按钮和移动目标态 `Escape` 优先消费。
  - 新期望证据：断言无遮罩且 `img` 数量为 0、零标记时不渲染 `.wf-imgtool-el-list` 且展示 `.wf-imgtool-el-empty-head`、首次 `Escape` 仅退出移动目标选择且第二次才关闭会话。
- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/ImageTools/ImageWatermarkRemoveOverlay.test.mjs` :: `disables submit when empty, draws/undoes/redoes/clears box, switches method, and submits`
  - 原断言：独立挂载组件并依赖组件内部 `window` `Escape` 监听关闭。
  - 变更理由：组件迁入节点内联插槽后由 `ImageNodeInlineToolHost` 统一接管 `Escape` 关闭，且不再渲染遮罩弹窗或重复 `<img>`。
  - 新期望证据：包裹 `<ImageInlineSlotsProvider>` 与 `<ImageNodeInlineToolHost>`，断言零遮罩与零 `<img>`，其余框选/撤销/重做/清空/算法切换/提交/焦点恢复断言完整保留。
- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/ImageTools/ImageWatermarkRemoveOverlay.test.mjs` :: `image-tools.css watermark section uses opaque border-box styling and real accent tokens`
  - 原断言：校验旧弹窗区块 `/* ==================== 本地去水印弹窗 (ImageWatermarkRemoveOverlay) ==================== */` 与 `.wf-imgtool-watermark-dialog` 规则。
  - 变更理由：随弹窗结构删除无用 CSS，替换为内联覆盖层区块并移除死规则。
  - 新期望证据：断言内联区块存在且不含 `.wf-imgtool-watermark-dialog`，保留 `box-sizing: border-box`、`--omnimux-accent-container`、`--omnimux-accent-on-container`、`--dsw-alias-label-on-color` 及零裸色/无 `backdrop-filter`/无中点校验。

## 回归验证

### 元素编辑动作胶囊边界夹取与移动态退栈

- 输入范围：元素编辑原地覆层在卡面内创建标记点、切换移动目标态并依次派发输入法合成态（`isComposing`、`keyCode: 229`）、重复 `Escape` 及真实 `Escape`。
- 性质：动作胶囊水平定位使用 `clamp(min(104px, 50%), ...)` 防止窄卡或贴边标记裁切，合成态与重复 `Escape` 不退出移动态或关闭工具。
- 属性用例：`plugins/plugins/omnimux-workflow/src/canvas/editor/components/ImageTools/MaskAndInputOverlays.test.mjs`
- 撤回后失败：内存中临时将 `ElementEditOverlay.tsx` 定位退回 `clamp(84px, ..., calc(100% - 84px))` 后运行 `node --test plugins/plugins/omnimux-workflow/src/canvas/editor/components/ImageTools/MaskAndInputOverlays.test.mjs`，退出码为 1，`AssertionError` 报告 `left: clamp(84px, 30.00%, 100% - 84px)` 不匹配 `/min\(104px, 50%\)/`。
- 恢复后通过：恢复源码后运行同一测试命令，退出码为 0，全部用例通过。

### 去水印拖拽取消与卸载焦点恢复

- 输入范围：本地去水印内联覆层在绘制中途触发 `pointercancel` 或窗口 `blur`，以及在 `open` 为真时直接卸载组件。
- 性质：未完成拖拽不会提交选框，组件卸载后焦点回到触发按钮。
- 属性用例：`plugins/plugins/omnimux-workflow/src/canvas/editor/components/ImageTools/ImageWatermarkRemoveOverlay.test.mjs`
- 撤回后失败：已核对既有实现具备 `pointercancel`/`blur` 与卸载焦点恢复路径；本次补充该断言作为防御性回归保护，未在仓库外修改既有逻辑制造人工撤回。
- 恢复后通过：运行 `node --test plugins/plugins/omnimux-workflow/src/canvas/editor/components/ImageTools/ImageWatermarkRemoveOverlay.test.mjs`，退出码为 0，全部用例通过。
