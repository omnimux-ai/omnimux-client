# 扩图、多角度、打光与情绪调节迁入原节点内联宿主

## 假设

`OutpaintOverlay`、`MultiAnglePanel`、`RelightPanel` 与 `EmotionAdjustOverlay` 仍经 `ImageToolsOverlayHost` 挂载至 `document.body` 全屏模态遮罩弹窗，阻塞用户观察原画布与其他连线。本 PR 按 #1602 第 5 步完成全部 B 类创意工具向 `ImageNodeInlineToolHost` 的迁移：`OutpaintOverlay` 在原卡面外围展开 8 向虚线外扩框并仅在 `outpaint` 激活期间为节点卡开启 `wf-material-node--inline-overflow`；`MultiAnglePanel`（`480px`）与 `RelightPanel`（`460px`）仅挂载 `bottom-panel` 3D 球体面板并保留 `corner-shape: round`；`EmotionAdjustOverlay`（`528px`）采用两段式内联流转，第 1 步在原卡面无重复图片地框选人脸，第 2 步在下方展开 5×5 情绪矩阵与头像裁切预览。

## 证伪方式

1. `inlineCarrier.test.mjs` 验证 `INLINE_MIGRATED_IMAGE_TOOL_MODES` 已包含全部 11 个 B 类工具，`outpaint` / `multi_angle` 底部面板宽度为 `480`，`relight` 为 `460`，`emotion` 为 `528`，`hd_upscale` / `remove_background` / `lip_sync` 仍未迁入。
2. `MaskAndInputOverlays.test.mjs` 验证 `OutpaintOverlay` 挂载于节点插槽、无 `.wf-imgtool-backdrop` 与重复 `<img>`、渲染顶部比例条、8 个外扩手柄以及双行底部卡片与可见提交按钮文案。
3. `ImageControlPanels.test.mjs` 验证 `MultiAnglePanel`、`RelightPanel`、`EmotionAdjustOverlay` 均无 `.wf-imgtool-backdrop`，`EmotionAdjustOverlay` 第 1 步卡面覆层零 `<img>`，保留 3D 线框、光锥、中性白光色盘、药丸开关与肖像裁切断言。
4. `imageToolbarFoundation.test.mjs` 验证门户清单收缩为剩余 4 个文件；`typecheck`、`omnimux-workflow` build、`group-operation-compat.e2e.test.mjs`、`verify:dsw-tokens`、`guard:popover`、`verify-anti-slop.test.mjs` 与 `prepush:check` 全绿。

## 免调研声明

本 PR 为 #1602 八步拆分规划中的第 5 步，沿用已合入的 PR #1611、PR #1643、PR #1664、PR #1679 内联宿主架构及既定交互参考，不新增外部依赖，不改变后端或网关协议。

## 旧标准变更

- `plugins/plugins/omnimux-workflow/src/shared/imageTools/inlineCarrier.test.mjs` :: `isMigratedInlineImageToolMode activates crop, annotate, grid_split, element_edit, erase, inpaint, and remove_watermark in PR 4`
  - 原断言：校验 `INLINE_MIGRATED_IMAGE_TOOL_MODES` 仅含前 7 个模式且 `multi_angle` / `outpaint` 未迁出。
  - 变更理由：本 PR 将剩余 4 个 B 类工具迁入 `INLINE_MIGRATED_IMAGE_TOOL_MODES` 并登记对应底部面板宽度。
  - 新期望证据：重命名为 `isMigratedInlineImageToolMode activates all 11 B-class inline tools by PR 5`，断言全部 11 个模式已迁出、`hd_upscale`/`remove_background`/`lip_sync` 未迁出及对应宽度配置。
- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/ImageTools/imageToolbarFoundation.test.mjs` :: `remaining unmigrated image-tool modal overlays portal to document.body with wf-canvas-root token scope`
  - 原断言：校验清单含 `MultiAnglePanel.tsx`、`RelightPanel.tsx`、`EmotionAdjustOverlay.tsx`、`OutpaintOverlay.tsx` 等 8 个文件。
  - 变更理由：上述 4 个组件已迁入 `<ImageInlineSlot>` 并移除 `getImageToolOverlayPortalRoot()` 与 `.wf-imgtool-backdrop`。
  - 新期望证据：清单收缩为 `CustomizeToolbarModal.tsx`、`ImageLightboxModal.tsx`、`ImageUpscaleModal.tsx`、`ImageCutoutModal.tsx`。
- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/ImageTools/MaskAndInputOverlays.test.mjs` :: `OutpaintOverlay renders top ratio bar and 2-row bottom action card with labeled CTA`
  - 原断言：从 `document.body.querySelector('.wf-imgtool-backdrop')` 查询组件结构。
  - 变更理由：组件迁入节点内联插槽后不再存在全屏遮罩与重复 `<img>`。
  - 新期望证据：包裹 `<ImageInlineSlotsProvider>` 与 `<ImageNodeInlineToolHost>`，断言无遮罩与零 `<img>`、渲染 8 个外扩手柄、保留顶部比例条与带文案的双行操作卡。
- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/ImageTools/ImageControlPanels.test.mjs` :: `MultiAnglePanel renders 3D wireframe paths, unified 3-stop scale slider, and pill switch without subtitle`
  - 原断言：从 `document.body.querySelector('.wf-imgtool-backdrop')` 查询 `MultiAnglePanel`。
  - 变更理由：面板已迁入 `bottom-panel` 节点内联插槽。
  - 新期望证据：断言无 `.wf-imgtool-backdrop` 并从 `[data-image-inline-bottom-panel="multi_angle"]` 验证原有 3D 线框、缩放与提交行为。
- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/ImageTools/ImageControlPanels.test.mjs` :: `RelightPanel renders volumetric cone, segmented view switch, neutral swatch, pill switches, and 3x2 direction cards`
  - 原断言：从 `document.body.querySelector('.wf-imgtool-backdrop')` 查询 `RelightPanel`。
  - 变更理由：面板已迁入 `bottom-panel` 节点内联插槽。
  - 新期望证据：断言无 `.wf-imgtool-backdrop` 并从 `[data-image-inline-bottom-panel="relight"]` 验证原有光锥、开关、方向卡与提交行为。
- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/ImageTools/ImageControlPanels.test.mjs` :: `EmotionAdjustOverlay and EmotionFacePreview render real cropped portrait without stick-figure SVG`
  - 原断言：从 `document.body.querySelector('.wf-imgtool-backdrop')` 驱动两步情绪面板。
  - 变更理由：情绪调节已改为两段式原节点内联流程，第 1 步在卡面直接框选人脸，第 2 步在下方展开矩阵面板。
  - 新期望证据：断言无 `.wf-imgtool-backdrop`、第 1 步卡面覆层零 `<img>`、跳过框选后第 2 步面板内保留真实肖像裁切与无中点坐标显示。

## 回归验证

### 情绪调节内联面板宽度与双栏盒模型

- 输入范围：桌面视口（`> 540px`）下的中英文双语 `EmotionAdjustOverlay` 第 2 步面板，`inlineCarrier.ts` 的 `INLINE_BOTTOM_PANEL_WIDTHS.emotion` 宽度配置。
- 性质：面板宽度为 `528px`（内宽 `494px`），左栏 `164px` 容纳 `border-box` 的 `156px` 预览卡，右栏 `314px` 容纳 `border-box` 的 `204px` 5×5 矩阵、双侧 `10px` 间距与中英文轴标签，在 `<= 540px` 下堆叠为单列。
- 属性用例：`plugins/plugins/omnimux-workflow/src/shared/imageTools/inlineCarrier.test.mjs`
- 撤回后失败：内存中临时将 `inlineCarrier.ts` 的 `emotion: 528` 退回 `emotion: 480` 后运行 `node --test plugins/plugins/omnimux-workflow/src/shared/imageTools/inlineCarrier.test.mjs`，退出码为 1，`AssertionError` 报告 `480 !== 528`。
- 恢复后通过：恢复源码后运行同一测试命令，退出码为 0，全部用例通过。
