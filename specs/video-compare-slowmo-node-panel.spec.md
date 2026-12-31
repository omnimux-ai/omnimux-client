# video-compare-slowmo-node-panel

将视频节点「单视频慢放对比」（`reveal_slowmo`）从旧居中弹窗 `VideoSlowmoCompareModal` 迁移到范式 A 下游 `video_compare` 草稿节点 + 底部配置面板 `VideoSlowmoCompareConfigPanel`（由 `VideoCompareOriginPanel` 按 `compareMode` 分发注册）。

## 目标与范围

1. 复用现有 `VIDEO_COMPARE_ORIGIN`（`compareMode: 'reveal_slowmo'`），点击视频工具栏入口后创建 `status: 'empty'`、`executionStatus: 'idle'`、`nodeKind: 'import'` 的草稿视频节点并自动连线选中（带 `__workspaceId`、`!sourceNode` 守卫与 `{ undoStep: true }`）。
2. `VideoSlowmoCompareConfigPanel` 直接读写 `compareDraft`，支持高光起止区间、单帧停留/峰值定格/局部放大预设、前后缓冲秒数、实时预计总时长与越界校验。
3. 保留 `.wf-vcompare-*` 旧弹窗样式与 `VideoCompareModal.test.mjs` 中的双视频分屏用例，待 PR 2-5 一并退役。

## 旧标准变更

- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/VideoTools/VideoCompareModal.test.mjs` :: `slow-mo modal validates interval bounds, updates presets, and submits draft`
  旧弹窗 `VideoSlowmoCompareModal.tsx` 已按范式 A 迁移退役，区间越界校验、预设切换与提交行为现已由 `VideoSlowmoCompareConfigPanel.test.mjs` 与 `planVideoCompareDownstream.test.mjs` 完整覆盖。

## 验收口径

- `VideoSlowmoCompareConfigPanel.test.mjs`、`planVideoCompareDownstream.test.mjs`、`VideoCompareModal.test.mjs` 及画布回归套件全绿，`prepush:check` 通过。
- 暗色默认、暗色越界报错、亮色默认、390px 窄屏四态真实浏览器截图目检通过。
