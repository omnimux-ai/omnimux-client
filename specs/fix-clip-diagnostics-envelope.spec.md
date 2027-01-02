# 避免将 clip_diagnostics 诊断报告的 ok:false 误判为 tool-failed

## 假设

`clip_diagnostics` 在成功完成检查并发现时间轴或素材问题时，按既有契约返回 `{ projectId, revision, ok: false, issueCount, issues: [...] }`，其中 `ok` 表示「时间轴零问题」，而非工具执行失败；真正失败时会抛出 `ClipDomainError`（由宿主置为 `isError: true`）。当前 Hub 的 `inspectToolResultFailure`（同时驱动 `omnimux:task-anchor` 与 `mountToolErrorLog`）和 `omnimux-analytics` 的 `detectEnvelopeErrorCode` 将所有 JSON `ok: false` 载荷一律判为工具失败，导致本地错误日志写入无 `errorCode` 的 `kind: "envelope", message: "tool-failed"` 误报，任务锚点注入误导性 `Recovery hint: tool-failed`，分析插件记录 `isError: true, errorCode: "tool-failed"`。

本修复在不改变 `clip_diagnostics` 对外契约（保留 `ok: issues.length === 0`）的前提下，仅在两处 envelope 判定中排除满足严格结构特征的健康诊断报告（`ok: false`、非空字符串 `projectId`、非负整数 `revision`、`issueCount === issues.length > 0`、`issues` 全为含非空字符串 `code` 的对象，且不含 `error`、`errors`、`code`、`reason`、`message`、`remediation`、`status`、`applied` 任一键），属于单点故障修复（`L1`），沿用既有模块内实现。

## 证伪方式

1. 对正常返回的基础及含 `relinkSummary` 的 `clip_diagnostics` 诊断报告，分别检查 `inspectToolResultFailure`、`mountTaskAnchor`、`mountToolErrorLog` 与 `omnimux-analytics` 事件上报。若仍返回 `isError: true`、写入错误日志或注入 `Recovery hint: tool-failed`，则修复不成立。
2. 对空/缺/不匹配 `issueCount`、非对象或无 `code` 的 `issues`、以及携带任意失败字段（`error`/`code`/`reason`/`message`/`remediation`/`errors`/`status`/`applied`）的 `ok: false` 载荷、多 content block 夹带二次错误、以及真正抛出的 `ClipDomainError`（`isError: true`），若任意一例漏报，则修复引入静默吞错。

## 回归验证

### task-anchor 将 clip_diagnostics 诊断报告误判为工具失败

- 输入范围：脱敏 `clip_diagnostics` 基础 `timeline_gap` 报告（含紧凑与缩进 JSON）、含 `relinkSummary` 与 `unimportedUpstreams` 的 `media_missing` 报告、合法报告后跟随 `secondary-failure` 的多块内容，以及 23 类携带失败字段（含 `errors: "boom"`、`errors: []`、`status: "ok"`、`applied: "partial"`）、缺 `projectId`/`revision` 或畸形 `issues`/`issueCount`（含 `1.5`、`'1'`、空白 `code`）的 `ok: false` 反例。
- 性质：合法诊断报告均判为 `isError: false` 且不写入 `lastErrorHint`；多块内容与 23 类畸形/失败载荷均继续判为 `isError: true`。
- 属性用例：`plugins/plugins/omnimux/src/session/task-anchor.test.js`
- 撤回后失败：在基线 `c16a48739` 上运行 `node --test plugins/plugins/omnimux/src/session/task-anchor.test.js`，用例 `inspectToolResultFailure ignores healthy diagnostic reports with ok:false while flagging real failure envelopes` 在 `basicFailure.isError` 断言失败（`true !== false`）。
- 恢复后通过：同一命令和输入全部 5 项通过，退出码为 0。

### tool-error-log 将 clip_diagnostics 诊断报告误写为 envelope 误报

- 输入范围：同会话脱敏 `clip_diagnostics` 基础报告与含 `relinkSummary` 的报告，以及带 `error: "bad-request"` 的 `ok: false` 载荷和 `isError: true` 的 `ClipDomainError`（`not-found`）。
- 性质：两条合法诊断报告产生零磁盘写入（`exists: false, total: 0`）；后续真实 envelope 失败与 thrown 失败仍完整落盘（`total: 2, thrownCount: 1, envelopeCount: 1`）。
- 属性用例：`plugins/plugins/omnimux/src/session/tool-error-log.test.js`
- 撤回后失败：在基线 `c16a48739` 上运行 `node --test plugins/plugins/omnimux/src/session/tool-error-log.test.js`，用例 `clip_diagnostics reports with ok:false write zero error-log entries while real failures still log` 在 `emptySummary.exists` 断言失败（`true !== false`）。
- 恢复后通过：同一命令和输入全部 5 项通过，退出码为 0。

### omnimux-analytics 将 clip_diagnostics 诊断报告误计为 tool-failed

- 输入范围：脱敏 `clip_diagnostics` 基础与 `relinkSummary` 报告，以及 10 类畸形/带失败字段/缺 `projectId`/多块夹带二次错误的 `ok: false` 载荷。
- 性质：合法诊断报告上报 `isError: false, errorCode: undefined`；畸形/失败载荷上报 `isError: true`，且事件均不包含 `message` 与 `arguments`。
- 属性用例：`plugins/plugins/omnimux-analytics/src/index.test.js`
- 撤回后失败：在基线 `c16a48739` 上运行 `node --test plugins/plugins/omnimux-analytics/src/index.test.js`，用例 `diagnostic reports with ok:false record isError:false in analytics while malformed envelopes stay errors` 在 `data.isError` 断言失败（`true !== false`）。
- 恢复后通过：同一命令和输入全部 13 项通过，退出码为 0。

## 兄弟路径排查

- 核对 `plugins/plugins/` 全量非 vendored 源码中的 `parsed.ok === false` 判定，仅命中 `plugins/plugins/omnimux/src/session/task-anchor.js`（由 `tool-error-log.js` 复用）与 `plugins/plugins/omnimux-analytics/src/index.js` 两处，均已在本次修复中对齐。
- 核对 `plugins/plugins/omnimux-clip/src/tools.js` 中 `clip_diagnostics` 调用链（`store.load` → `diagnoseNativeProject` → `reconcileProjectMedia` → `enrichDiagnosticsWithReconcile`），异常路径均抛出 `ClipDomainError`，未静默返回 `{ ok: false }`。
- `plugins/plugins/omnimux-clip/src/recipes/store.js` 的校验返回使用 `valid` 而非 `ok`，不受本次误判影响。
- 未改动 `plugins/packages/host-kit/`，避免无谓同步全部 vendored `lib/host-kit.js` 副本。
