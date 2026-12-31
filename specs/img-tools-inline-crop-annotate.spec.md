# 裁剪与标注原地内联改造

## 假设

PR #1611 已合入 `ImageNodeInlineToolHost` 三插槽宿主与载体分类表（`specs/img-tools-inline-carrier-foundation.spec.md`）。本 PR 引入节点内联槽位上下文（`ImageInlineSlotsContext`）与按需激活分发器（`ImageInlineToolSession`），将「裁剪」（`crop`）与「标注」（`annotate`）从全屏弹窗遮罩迁移至原节点卡片 `top-bar` 与 `overlay` 槽位，不重复渲染 `<img>`、不压暗全屏画布，且保持其余未迁出工具行为不变。

## 证伪方式

1. `ImageCropAnnotateInline.test.mjs` 在 JSDOM 验证 `ImageCropOverlay` 与 `ImageAnnotateOverlay` 挂载进节点局部 `top-bar` / `overlay` 槽位、无 `.wf-imgtool-backdrop`、无重复 `<img>`、裁剪确认回传正确归一化矩形、标注落笔后可启用保存并回传标注数组。
2. `inlineCarrier.test.mjs` 验证仅 `crop` 与 `annotate` 被标记为已迁出内联模式，避免提前劫持未迁出工具的 Escape 快捷键与工具栏。
3. 构建、类型检查、`group-operation-compat.e2e.test.mjs`、`verify:dsw-tokens`、`guard:popover`、`verify-anti-slop.test.mjs` 与 `prepush:check` 全绿。
4. 推翻条件：若内联裁剪/标注仍出现 `document.body` Portal 或全屏暗幕，或导致其他未迁出工具提前隐藏悬浮工具栏。

## 免调研声明

本 PR 为 #1602 八步拆分规划中的第 2 步，沿用已合入的 `specs/img-tools-inline-carrier-foundation.spec.md`（PR #1611）决策及 `https://www.libtv.com` 实机交互基准，不新增外部依赖、不改变公共网关协议。

## 旧标准变更

- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/ImageTools/imageToolbarFoundation.test.mjs` :: `all 13 image-tool modal overlays portal to document.body with wf-canvas-root token scope`
  - 原断言：校验包含 `ImageCropOverlay.tsx` 与 `ImageAnnotateOverlay.tsx` 在内的 13 个文件均调用 `getImageToolOverlayPortalRoot()` 并挂在 `document.body` 弹窗遮罩中。
  - 变更理由：本 PR 按 #1602 规划将 `ImageCropOverlay.tsx` 与 `ImageAnnotateOverlay.tsx` 迁移至原节点局部 `ImageNodeInlineToolHost` 槽位，不再允许使用 `document.body` 全屏弹窗 Portal。
  - 新期望证据：测试重命名为 `remaining unmigrated image-tool modal overlays portal to document.body with wf-canvas-root token scope`（保留其余 11 个未迁出文件的 Portal 守卫）；`ImageCropAnnotateInline.test.mjs` 验证 `ImageCropOverlay` 与 `ImageAnnotateOverlay` 零 `.wf-imgtool-backdrop`、零 `document.body` Portal 且正确挂载至节点局部槽位。
