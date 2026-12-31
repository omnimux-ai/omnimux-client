# image-slideshow-node-panel

将多选工具「多图合视频」（`image-slideshow`）从旧居中弹窗 `ImageSlideshowModal` 迁移到范式 A 多源下游 `image_slideshow` 草稿节点 + 底部配置面板 `ImageSlideshowConfigPanel`，并统一使用直引 `CustomSelect` 选择背景音乐。

## 目标与范围

1. 多选悬浮栏点击「多图合视频」后创建 `nodeKind: 'import'`、`status: 'empty'`、`executionStatus: 'idle'`、`origin: 'image_slideshow'` 的草稿视频节点并连入源图片与预选背景音乐边（含 `__workspaceId`、`{ undoStep: true }`）。
2. `ImageSlideshowConfigPanel` 支持图片排序、移除（最少保留 2 张并同步移除对应入边）、每图停留时长预设与 `DurationControl`、转场/画幅/清晰度选择、直引 `CustomSelect` 背景音乐选择器（切换时仅同步音频入边，绝不触碰图片入边）、条件音量滑块与预计总时长校验。
3. 零新增原生 `<select>`，`CustomSelect` 触发器与 L2 浮层遵循 UI01 语义令牌规范。

## 旧标准变更

- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/VideoTools/ImageSlideshowModal.test.mjs` :: `ImageSlideshowModal`
  旧弹窗已按范式 A 迁移退役，套件替换为 `ImageSlideshowConfigPanel.test.mjs` 与 `planImageSlideshowDownstream.test.mjs`。
- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/VideoTools/ImageSlideshowModal.test.mjs` :: `reorders images, enforces min-2 removal, switches options & BGM volume, guards drag-out, restores focus, and submits`
  原遮罩拖拽与焦点恢复仅适用于模态弹窗；排序、移除同步断边、参数切换、`CustomSelect` 音频切换及音量控制已迁移至 `ImageSlideshowConfigPanel.test.mjs`。
- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/VideoTools/ImageSlideshowModal.test.mjs` :: `shows localized English alert when total duration exceeds 600s and hides volume when no BGM selected`
  超 600s 本地化英文报错与无配乐隐藏音量行已迁移至 `ImageSlideshowConfigPanel.test.mjs`。
- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/VideoTools/ImageSlideshowModal.test.mjs` :: `CSS uses semantic tokens only and zh/en i18n keys match without middot`
  原断言匹配弹窗 CSS 分节；现迁移至 `ImageSlideshowConfigPanel.test.mjs` 校验底栏面板 CSS（含 `CustomSelect` 触发器）与中英文对称文案。
- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/VideoTools/VideoCompareConfigPanel.test.mjs` :: `retires VideoCompareModal, keeps CSS tokens semantic without bare hex/rgba/middots/select, and maintains i18n parity`
  仅将紧邻的双视频对比 CSS 分节结束锚点随旧弹窗退役更新为 `/* ==================== 多图合视频配置面板`，其余断言原样保留。

## 验收口径

- `ImageSlideshowConfigPanel.test.mjs`、`planImageSlideshowDownstream.test.mjs`、`verify-canvas-no-native-select.mjs` 及画布回归套件全绿，`prepush:check` 通过。
- 暗色收起态、暗色展开下拉态、亮色展开下拉态、390px 窄屏展开下拉态四态真实浏览器截图目检通过。
