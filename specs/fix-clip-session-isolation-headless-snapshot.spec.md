# 对齐 session-isolation 测试与无头 clip_snapshot 契约

## 假设

主干合并 `#1580`（`89eb5842e`）后，`clip_snapshot` 在传入 `projectId` 且 `autoOpen !== true` 时改走无头 Chromium 渲染路径，而 `#1574`（`ded8234b4`）在 `session-isolation.test.js` 新增的 3 处离线 `EDITOR_OFFLINE` 断言仍传入了 `projectId`，导致 `main` 分支 CI（`Plugin tests (rest)`）必现失败（`actual: 'snapshot-render-failed'`，期望 `'EDITOR_OFFLINE'`）。将该 3 处仅针对 live 路径的断言改为不传 `projectId`，并补充 `clip_export({ projectId, confirm: true })` 的 `conversation-inactive` 断言，可与 `#1580` 契约保持一致并保留全部离线错误语义校验。

## 证伪方式

1. 运行 `node --test plugins/plugins/omnimux-clip/src/session-isolation.test.js`，验证 5/5 通过。
2. 运行 `node plugins/scripts/verify-test-standard-declarations.mjs . origin/main`，验证旧标准变更声明合法通过。
3. 核对未修改任何产品运行时源码，全仓 `Plugin tests (rest)` 可恢复通过。

## 回归验证

- 输入范围：`clip_snapshot` 未传 `projectId` 的 live-only 离线场景（他会话窗口活跃、无视口窗口活跃、全部窗口断开）以及 `clip_export` 未传 `autoOpen` 的离线场景。
- 性质：他会话窗口活跃时仍须返回 `EDITOR_OFFLINE` 且 `details.reason === 'conversation-inactive'` 并提示重试且不启动导出；无视口或全部窗口断开时不得误标 `conversation-inactive`。
- 属性用例：`plugins/plugins/omnimux-clip/src/session-isolation.test.js`
- 撤回后失败：在 `origin/main`（`18b79d5bd`）原样运行 `node --test plugins/plugins/omnimux-clip/src/session-isolation.test.js`，退出码 `1`（`AssertionError`，第 506 行 `actual: 'snapshot-render-failed'`, `expected: 'EDITOR_OFFLINE'`）。
- 恢复后通过：构建 `omnimux-clip` 后运行同一测试退出码 `0`（5/5 通过，含新增 `clip_export` 离线 `conversation-inactive` 与 `exportBegins === 0` 断言）。

## 旧标准变更

- `plugins/plugins/omnimux-clip/src/session-isolation.test.js` :: `tools & broker: background autoOpen fails fast on queued open and distinguishes conversation-inactive EDITOR_OFFLINE`
  - 理由：`#1580`（`89eb5842e`）已将带 `projectId` 且 `autoOpen !== true` 的 `clip_snapshot` 改为无头渲染契约，与 `#1574`（`ded8234b4`）在 `session-isolation.test.js` 中对带 `projectId` 的 `clip_snapshot` 期望 `EDITOR_OFFLINE` 的 3 处旧断言冲突，造成 `main` 分支 CI 阻塞。
  - 新期望与证据：移除 3 处 live-only `clip_snapshot` 断言中的 `projectId`（匹配 `specs/feat-clip-headless-snapshot.spec.md`），并追加 `clip_export({ projectId, confirm: true })` 的 `EDITOR_OFFLINE` / `conversation-inactive` 与 `exportBegins === 0` 断言，实跑 `session-isolation.test.js` 通过。
