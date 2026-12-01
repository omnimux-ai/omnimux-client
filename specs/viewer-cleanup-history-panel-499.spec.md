# 清理 omnimux-viewer 废弃历史面板残骸（Issue #499）

## 背景与目标

PR #249（Issue #248）移除右侧历史栏并改为左侧缩略图轨道直读 `mediaList` 后，`HistoryPanel.jsx`、`generation-history.js`、`generation-history.test.js` 及 `test-support/media-viewer-flow-alignment/` 已完全脱离生产链路；仍被 `MediaViewerComposer.jsx` 与 `MediaViewerTab.jsx` 导入的 `flow-alignment-copy.js` 与 `flow-alignment-styles.js` 保持保留。

本次清理全部零生产引用历史面板残骸，并同步移除 `ux-overhaul-viewer.test.js` 中对 `HistoryPanel.jsx` 的残留静态读取断言。

## 验收与验证

- `corepack pnpm --dir plugins run build:all` 构建通过；
- `corepack pnpm --filter omnimux-viewer test` 全部通过；
- `node plugins/scripts/verify-test-standard-declarations.mjs . origin/main` 校验通过；
- `node scripts/workspace-check.mjs --check` 与 `git diff --check` 通过。

## 旧标准变更

- `plugins/plugins/omnimux-viewer/src/media-viewer/generation-history.test.js` :: `generation history projection`
  - 原断言：`describe('generation history projection')` 套件覆盖已退役模块 `generation-history.js` 的投影、状态与时间格式化全部子用例。
  - 变更理由：Issue #499 清理 PR #249 后零生产引用的历史面板投影模块 `generation-history.js` 及对应测试文件。
  - 新期望与证据：历史缩略图轨道改由左侧 `MediaViewerTab.jsx` 直接消费 `mediaList`，`omnimux-viewer` 现行单元测试与构建全部通过。
- `plugins/plugins/omnimux-viewer/src/media-viewer/generation-history.test.js` :: `groups batch results by groupId and keeps the submitted prompt snapshot`
  - 原断言：校验已退役模块 `generation-history.js` 按 `groupId` 分组聚合与提交态 prompt 快照保留。
  - 变更理由：Issue #499 清理 PR #249 后零生产引用的历史面板投影模块 `generation-history.js` 及对应测试文件。
  - 新期望与证据：历史缩略图轨道改由左侧 `MediaViewerTab.jsx` 直接消费 `mediaList`，`omnimux-viewer` 现行单元测试与构建全部通过。
- `plugins/plugins/omnimux-viewer/src/media-viewer/generation-history.test.js` :: `orders entries newest-first and falls back to the item prompt`
  - 原断言：校验 `buildHistoryEntries` 按时间倒序排列并回退条目 prompt。
  - 变更理由：同上，随废弃模块 `generation-history.js` 一并退役删除。
  - 新期望与证据：`omnimux-viewer` 全套单测通过。
- `plugins/plugins/omnimux-viewer/src/media-viewer/generation-history.test.js` :: `filters by session when one is provided`
  - 原断言：校验 `buildHistoryEntries` 按 `sessionId` 过滤历史记录。
  - 变更理由：同上，随废弃模块 `generation-history.js` 一并退役删除。
  - 新期望与证据：`omnimux-viewer` 全套单测通过。
- `plugins/plugins/omnimux-viewer/src/media-viewer/generation-history.test.js` :: `prefers a completed result when a batch mixes statuses`
  - 原断言：校验 `pickEntryPrimaryItem` 与 `entryStatus` 混合状态优先级。
  - 变更理由：同上，随废弃模块 `generation-history.js` 一并退役删除。
  - 新期望与证据：`omnimux-viewer` 全套单测通过。
- `plugins/plugins/omnimux-viewer/src/media-viewer/generation-history.test.js` :: `reports failed and completed aggregate statuses`
  - 原断言：校验 `entryStatus` 失败与完成聚合态返回值。
  - 变更理由：同上，随废弃模块 `generation-history.js` 一并退役删除。
  - 新期望与证据：`omnimux-viewer` 全套单测通过。
- `plugins/plugins/omnimux-viewer/src/media-viewer/generation-history.test.js` :: `does not invent a prompt snapshot`
  - 原断言：校验 `promptSnapshotOf` 空值与提交态快照边界。
  - 变更理由：同上，随废弃模块 `generation-history.js` 一并退役删除。
  - 新期望与证据：`omnimux-viewer` 全套单测通过。
- `plugins/plugins/omnimux-viewer/src/media-viewer/generation-history.test.js` :: `formats HH:MM and ignores invalid timestamps`
  - 原断言：校验 `formatHistoryTime` 时间格式化与非法时间戳兜底。
  - 变更理由：同上，随废弃模块 `generation-history.js` 一并退役删除。
  - 新期望与证据：`omnimux-viewer` 全套单测通过。
- `plugins/plugins/omnimux-viewer/src/media-viewer/generation-history.test.js` :: `trims whitespace-only fallback prompts and reports batch failure counts`
  - 原断言：校验空白 prompt 裁剪与批量成功/失败计数。
  - 变更理由：同上，随废弃模块 `generation-history.js` 一并退役删除。
  - 新期望与证据：`omnimux-viewer` 全套单测通过。
- `plugins/plugins/omnimux-viewer/src/media-viewer/generation-history.test.js` :: `ignores malformed input without throwing`
  - 原断言：校验 `buildHistoryEntries` 对空/畸形数组不抛异常。
  - 变更理由：同上，随废弃模块 `generation-history.js` 一并退役删除。
  - 新期望与证据：`omnimux-viewer` 全套单测通过。
- `plugins/plugins/omnimux-viewer/src/media-viewer/ux-overhaul-viewer.test.js` :: `MediaConfigControls & HistoryPanel & ViewerCard contain zero middle dots and project video parameters from contract`
  - 原断言：同时读取 `MediaConfigControls.jsx`、`HistoryPanel.jsx` 与 `ViewerCard.tsx` 并断言三者均不含中点分隔符 `·`，同时校验视频参数投影。
  - 变更理由：Issue #499 移除已退役且零生产引用的 `HistoryPanel.jsx`，需去除对该不存在文件的静态读取与断言。
  - 新期望与证据：保留同用例重命名后的 `MediaConfigControls & ViewerCard contain zero middle dots and project video parameters from contract`，继续对在用组件 `MediaConfigControls.jsx`、`ViewerCard.tsx` 与视频参数契约执行等价断言。
