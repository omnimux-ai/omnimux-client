# 片段重拍改为新建待重拍视频节点与底部双层选段配置面板

## 变更目标

将视频节点「片段重拍」（`video_reshoot`）由源节点内联条（`VideoReshootBar`）迁移为 Paradigm A：点击工具栏按钮后创建下游待重拍视频草稿节点（`status: 'empty'`、`executionStatus: 'idle'`、`origin: 'video_reshoot'`，卡内直接展示可拖拽 seek 的静音源视频预览），并在该节点正下方 `ConfigPanelShell` 内渲染双层 `VideoReshootConfigPanel`（上层 `VideoRangeScrubber` 选段，下层模型标签、提示词与提交按钮）。

## 兼容与保留边界

- 从 `VideoNodeInlineToolHost` 移除 `'reshoot'`；退役 `VideoReshootBar.tsx`。
- 保留 `planVideoReshootNode`、`isFullRangeReshoot` 与既有 `runReshoot` 契约不变，将 `VideoReshootParams` 迁至 `planVideoReshootDownstream.ts` 统一导出。
- 保留 `.wf-video-reshoot-bar__model`、`.wf-video-reshoot-bar__prompt`、`.wf-video-reshoot-bar__notice` 共享样式规则不变。
- `runDraftReshoot` 支持整段直发与子区间先裁切后重连入边再触发 `onGenerate()`。

## 旧标准变更

- `plugins/plugins/omnimux-workflow/tests/VideoTrimBar.test.mjs` :: `VideoTrimBar renders single-row darkroom capsule, filmstrip or ticks fallback, exact inputs, and preserves VideoReshootBar`
  - 原断言：第 3 段回归验证 `VideoReshootBar` 保持非暗房 `VideoRangeScrubber` 与底部读数。
  - 必须改的理由：`VideoReshootBar.tsx` 已随 Paradigm A 迁移退役删除，双层选段面板迁至新建待重拍视频节点下方 `VideoReshootConfigPanel`。
  - 新期望证据：该用例更新为 `VideoTrimBar renders single-row darkroom capsule, filmstrip or ticks fallback, exact inputs, and preserves VideoReshootConfigPanel`，继续断言非暗房 `VideoRangeScrubber` 与底部读数；另新增 `VideoReshootConfigPanel.test.mjs` 覆盖选段写回、无模型阻断、忙碌禁用、`planVideoReshootDraft` 及旧条退役检查，并通过真浏览器双主题与 `390px` 窄屏验收。
