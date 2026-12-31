# lip-sync-node-panel

将对口型入口（音频工具栏与多选「1图+1音」）从旧居中弹窗 `VideoLipSyncModal` 迁移到直接创建待配置 `video_lip_sync` 下游视频节点，并全面升级 `LipSyncConfigPanel`（直引 `CustomSelect`、对称人像图片选择器与上传触发器、`DurationControl`）。

## 目标与范围

1. 音频节点入口与多选（1图+1音）入口直接调用 `commitLipSyncNode` 创建 `status: 'empty'`、`executionStatus: 'idle'`、`origin: 'video_lip_sync'` 的待配置节点（不自动提交/不扣费，含 `__workspaceId` 与 `{ undoStep: true }`）。
2. `LipSyncConfigPanel` 的人像图片、驱动音频与模型选择器统一使用直引 `CustomSelect`（复用既有 `.wf-custom-select-trigger.wf-imgtool-special-select` UI01 样式），补齐对称 `handlePickImage` 与图片上传触发器，有限范围时长改用 `DurationControl`。
3. 保留 `commitLipSyncNode` 守卫单测于 `commitLipSyncNode.test.mjs`，零新增原生 `<select>`，保留 `.wf-imgtool-special-select` 基础样式供未迁移面板使用。

## 旧标准变更

- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/VideoTools/VideoLipSyncModal.test.mjs` :: `VideoLipSyncModal`
  旧弹窗已按范式 A 迁移退役，面板交互覆盖迁至 `specialPanels.test.mjs`，提交守卫迁至 `commitLipSyncNode.test.mjs`。
- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/VideoTools/VideoLipSyncModal.test.mjs` :: `picks canvas audio, auto-rounds duration, submits selected params, and guards backdrop drag-out`
  原遮罩拖拽守卫仅适用于模态弹窗；音频选择、自动取整时长与参数提交已由 `specialPanels.test.mjs` 覆盖。
- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/VideoTools/VideoLipSyncModal.test.mjs` :: `clamps duration on model switch, clears stale candidate IDs, latches null->ws_id, and restores focus on unmount`
  原弹窗焦点恢复与工作区锁定不再适用；模型切换由 `specialPanels.test.mjs` 覆盖，时长约束由 `lipSyncContract.test.mjs` 覆盖。
- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/VideoTools/VideoLipSyncModal.test.mjs` :: `shows localized English unavailable alert when no model supports digital_human`
  无可用模型告警已由 `specialPanels.test.mjs`（默认语言）覆盖，中英文文案键对称性由契约检查保持。
- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/VideoTools/VideoLipSyncModal.test.mjs` :: `uses real tokens without bare hex/rgba, explicit primary hover rule, and symmetrical zh/en i18n`
  旧弹窗 CSS 分节随 `VideoLipSyncModal` 一并删除，`LipSyncConfigPanel` 复用既有 UI01 令牌样式并由 `verify-canvas-no-native-select.mjs` 与 `verify-dsw-tokens.mjs` 守卫。
- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/VideoTools/VideoLipSyncModal.test.mjs` :: `commitLipSyncNode rejects missing, offline, generating, or failed selected nodes`
  已原样迁入 `plugins/plugins/omnimux-workflow/src/canvas/editor/utils/commitLipSyncNode.test.mjs` 并补充生成中/失败态与 `__workspaceId` 断言。
- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/VideoTools/VideoSceneSplitConfigPanel.test.mjs` :: `retires VideoSceneSplitModal, registers draft origin, and keeps CSS/i18n clean without middots or native select`
  仅将紧邻的拆段 CSS 分节结束锚点随旧弹窗 CSS 移除更新为 `.wf-atrans-card {`，其余断言原样保留。

## 验收口径

- `specialPanels.test.mjs`、`commitLipSyncNode.test.mjs`、`planLipSyncDownstream.test.mjs`、`lipSyncContract.test.mjs`、`VideoSceneSplitConfigPanel.test.mjs` 及 `tests/group-operation-compat.e2e.test.mjs` 全绿，`prepush:check` 通过。
- 暗色收起态、暗色展开下拉态、亮色展开下拉态、390px 窄屏展开下拉态四态真实浏览器截图目检通过。

## 回归验证

### 删除旧对口型样式块时误删 AudioTranslateModal 共享底栏按钮样式

- 输入范围：`videoTools.css` 中被 `AudioTranslateModal` 复用的 `.wf-vlipsync-footer`、`.wf-vlipsync-actions`、`.wf-vlipsync-btn` 与 `.wf-vlipsync-btn--primary` 规则，以及 `commitLipSyncNode` 的空工作区/非法图片节点守卫。
- 性质：退役 `VideoLipSyncModal` 弹窗专属样式时必须保留仍被 `AudioTranslateModal` 引用的底栏按钮规则；同时 `MaterialNode` 音频对口型入口在卸载后（`ref === null`）须拦截提交并复用 `toLipSyncCandidate` 兼容 `durationSeconds`。
- 属性用例：`plugins/plugins/omnimux-workflow/src/canvas/editor/utils/commitLipSyncNode.test.mjs`
- 撤回后失败：临时移除保留的共享底栏样式块后运行 `node --test plugins/plugins/omnimux-workflow/src/canvas/editor/utils/commitLipSyncNode.test.mjs`，断言 `missing shared selector .wf-vlipsync-footer` 失败（`actual: false, expected: true`）。
- 恢复后通过：同一命令和输入全部通过，退出码为 0（18/18 pass）。
