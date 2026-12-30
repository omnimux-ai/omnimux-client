# 对齐 `conversation-inactive` 离线断言与无头 `clip_snapshot` 契约

## 假设

`89eb5842e`（#1580）合并后，带 `projectId` 且 `autoOpen !== true` 的 `clip_snapshot` 会按预期回退到无头 Chromium 渲染，不再抛出 `EDITOR_OFFLINE`。将 `src/session-isolation.test.js` 中验证 `EDITOR_OFFLINE`（`reason: 'conversation-inactive'`）的断言改由纯实时命令 `clip_export({ projectId, confirm: true })` 与无 `projectId` 的 `clip_snapshot({ times: [0] })` 承担，既能完整保留会话未激活错误语义覆盖，又能消除 `main` 基线上 #1574 与 #1580 并行合入导致的测试冲突。

## 证伪方式

- 若 `clip_export({ projectId, confirm: true })` 或无 `projectId` 的 `clip_snapshot({ times: [0] })` 在另一窗口活跃于 `sess-a` 时未抛出 `EDITOR_OFFLINE`（`reason: 'conversation-inactive'`）或提前增加了 `exportBegins`，假设证伪。
- 若 `corepack pnpm --dir plugins/plugins/omnimux-clip run test` 未全部通过（653/653），假设证伪。

## 免调研声明

本改动仅对齐两条已合入 `main` 的并行变更（#1574 与 #1580）之间的既有单元测试断言，不修改任何产品源码、公共契约、工具 Schema 或运行时依赖，直接沿用 #1580（`89eb5842e`）已在 `src/tools.test.js` 确立的无头截帧与实时离线边界。

## 旧标准变更

- `plugins/plugins/omnimux-clip/src/session-isolation.test.js` :: `tools & broker: background autoOpen fails fast on queued open and distinguishes conversation-inactive EDITOR_OFFLINE`
  - 原断言：`autoOpen=false` 时调用 `clip_snapshot({ projectId: createdB.projectId, times: [0] })` 期望抛出 `EDITOR_OFFLINE`（`reason: 'conversation-inactive'`）。
  - 变更理由：#1580（`89eb5842e`）已为指定 `projectId` 且 `autoOpen !== true` 的 `clip_snapshot` 增加无头渲染回退，原断言与 `main` 现行实现冲突，导致 `Plugin tests (rest)` 失败。
  - 新期望证据：改为对纯实时命令 `clip_export({ projectId: createdB.projectId, confirm: true })`（涵盖 `conversation-inactive`、`win-stale`、无视口活跃窗口、全部断连四种场景，并断言 `exportBegins === 0`）与无 `projectId` 的 `clip_snapshot({ times: [0] })` 验证 `EDITOR_OFFLINE` 与报错语义；与 `src/tools.test.js` 的无头/离线契约保持一致。
