# video-compare-node-panel

将多选工具「双视频分屏对比」（`video-compare`）从旧居中弹窗 `VideoCompareModal` 迁移到范式 A 多源下游 `video_compare` 草稿节点 + 底部配置面板 `VideoCompareConfigPanel`（由 `VideoCompareOriginPanel` 统一分发）。

## 目标与范围

1. 多选悬浮栏点击「分屏对比」后创建 `nodeKind: 'import'`、`status: 'empty'`、`executionStatus: 'idle'`、`origin: 'video_compare'`、`compareMode: 'compare'` 的草稿视频节点并连入两条源视频边（含 `__workspaceId` 与 `{ undoStep: true }`）。
2. `VideoCompareConfigPanel` 支持 A/B 片段卡片原子交换（同步交换节点 ID、路径与角标文字）、左右/上下分屏示意框、时长对齐、音轨来源、角标开关与自定义文字、越界报错及提交执行。
3. `retryCompareVideo` 双视频分支改为读取 live store，拒绝未就绪/无本地路径的实时源节点，校验时长上限并检查 `applied.status === 'allowed'`；同步简化 `MaterialNode` 中 `isDepthConfigNode` 为 `nodeData.origin === VIDEO_COMPARE_ORIGIN`。

## 旧标准变更

- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/VideoTools/VideoCompareModal.test.mjs` :: `VideoCompareModal & VideoSlowmoCompareModal`
  旧弹窗已按范式 A 迁移退役，套件替换为 `VideoCompareConfigPanel.test.mjs` 与 `planVideoCompareDownstream.test.mjs`。
- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/VideoTools/VideoCompareModal.test.mjs` :: `dual compare swaps A/B cleanly, toggles options, guards drag-out close, restores focus, and submits`
  原遮罩拖拽与焦点恢复仅适用于模态弹窗；A/B 原子交换、布局/对齐/音轨切换与提交已迁移至 `VideoCompareConfigPanel.test.mjs`。
- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/VideoTools/VideoCompareModal.test.mjs` :: `videoCompare CSS uses semantic tokens only and zh/en keys have parity without middot`
  原断言匹配旧弹窗 CSS 分节；现迁移至 `VideoCompareConfigPanel.test.mjs` 校验底栏面板 CSS 与中英文对称文案。
- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/VideoTools/VideoSlowmoCompareConfigPanel.test.mjs` :: `retires VideoSlowmoCompareModal, registers VideoCompareOriginPanel, and keeps CSS clean without raw colors/middots/select`
  原临时断言 `.wf-vcompare-dialog` 仅用于在 PR 2-5 前保护双视频旧弹窗样式，现弹窗已退役；同步将 CSS 分节结束锚点更新为 `/* 双视频分屏对比底部配置面板`。

## 验收口径

- `VideoCompareConfigPanel.test.mjs`、`VideoSlowmoCompareConfigPanel.test.mjs`、`planVideoCompareDownstream.test.mjs`、`useVideoCompareAction.test.mjs`、`tests/group-operation-compat.e2e.test.mjs` 全绿，`prepush:check` 通过。
- 暗色默认左右分屏、暗色上下分屏、亮色默认、390px 窄屏四态真实浏览器截图目检通过。

## 回归验证

### 角标文字编辑时被即时裁剪与兜底回填

- 输入范围：双视频分屏对比配置面板的 `A 角标文字` 输入框，依次输入空字符串 `''`、含尾空格字符串 `'Take '` 与多词标签 `'Take 1'`。
- 性质：编辑态应原样保留空值与尾空格，仅在提交校验阶段归一化与兜底；同时覆盖 `busy` 禁用态与缺片段告警态，以及 `useVideoCompareAction` 双视频重试在实时源节点异常时拒绝回退旧路径。
- 属性用例：`plugins/plugins/omnimux-workflow/src/canvas/editor/components/VideoTools/VideoCompareConfigPanel.test.mjs`
- 撤回后失败：临时撤回 `readDualDraft` 的原始角标保留逻辑后运行 `node --test plugins/plugins/omnimux-workflow/src/canvas/editor/components/VideoTools/VideoCompareConfigPanel.test.mjs`，断言 `clearing label must not snap back to fallback A` 失败（actual `'A'`, expected `''`）。
- 恢复后通过：同一命令和输入全部通过，退出码为 0（14/14 pass）。
