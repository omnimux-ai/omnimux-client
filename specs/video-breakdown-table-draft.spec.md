# 逐帧拉片改为新建待拉片表格节点与卡内维度选择

## 变更目标

将视频节点「逐帧拉片」工具（`video_frame_breakdown`）由源节点锚定弹窗（`VideoBreakdownModal`）迁移为 Paradigm A：点击工具栏按钮后创建下游待拉片表格草稿节点（`status: 'empty'`、`executionStatus: 'idle'`、`origin: 'video_frame_breakdown'`），并在 `TableNode` 卡片内部直接渲染 `VideoBreakdownDraftCard` 完成 `shots` / `motion` / `music` 维度选择并触发运行。

## 兼容与保留边界

- 保留 `planVideoBreakdownProvisioning`、`planVideoBreakdownSettlement` 与既有 `retryVideoBreakdownTableNode`、失联自愈逻辑不变。
- 新增纯函数 `planVideoBreakdownDraft` 与 `spawnBreakdownDraft` 生成草稿表格节点；`TableNode` 在草稿态跳过 `tableDocumentCache.ensure` 预拉取。
- 保留 `VideoElementReplaceModal` 及共享 `.wf-video-anchor-*` 样式不变（待后续独立 PR 迁移）。

## 旧标准变更

- `plugins/plugins/omnimux-workflow/tests/VideoInlineConfigCards.test.mjs` :: `VideoBreakdownModal anchors beside source node with zero backdrop veil, toggles dims, and falls back centered without anchorRef`
  - 原断言：挂载 `VideoBreakdownModal` 弹窗并校验源节点侧边锚定、遮罩隐藏、维度切换与居中回退。
  - 必须改的理由：`VideoBreakdownModal.tsx` 已随 Paradigm A 迁移退役删除，维度选择入口迁入新建表格节点的 `VideoBreakdownDraftCard` 内联卡片。
  - 新期望证据：新增 `VideoBreakdownDraftCard.test.mjs` 完整覆盖三维度切换、空选禁用与提示文案、忙碌禁用、`planVideoBreakdownDraft` 草稿规划、`TableNode` 草稿跳过预拉取及旧弹窗退役检查，并通过真浏览器双主题与 `390px` 窄屏验收。
- `plugins/plugins/omnimux-workflow/tests/VideoInlineConfigCardsPolish.test.mjs` :: `VideoBreakdownModal preserves DOM node instance and active focus when crossing the 640px breakpoint`
  - 原断言：验证 `VideoBreakdownModal` 跨 640px 断点锚定与居中切换时不卸载 DOM 节点且保持焦点。
  - 必须改的理由：`VideoBreakdownModal.tsx` 已退役删除，不再存在跨断点锚定弹窗切换逻辑；同文件中的 `VideoElementReplaceModal` 断点和焦点断言保持不变。
  - 新期望证据：`VideoBreakdownDraftCard` 作为 `TableNode` 卡内固定视图直接渲染，无断点卸载问题，并已由 `VideoBreakdownDraftCard.test.mjs` 与 `ego-browser` 真浏览器验收验证。
