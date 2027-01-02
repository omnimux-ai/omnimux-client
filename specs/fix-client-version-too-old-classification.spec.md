# fix(omnimux): 统一媒体与官方 HTTP 客户端对 `client-version-too-old` 的分类处理

## 假设

1. PR #1832 独立评审指出存量缺口：`plugins/plugins/omnimux/src/media/job.js` 的 `getJson` 未处理 `classifyQuotaFailure` 返回的 `client-version-too-old`（HTTP `426` 或携带 `CLIENT_VERSION_TOO_OLD` 错误码的响应）。全仓排查所有生产 `classifyQuotaFailure` 调用点后，确认共有 9 处同源缺口：
   - `plugins/plugins/omnimux/src/media/job.js`：`getJson` 与 `downloadMediaFile`（后者还需在 `catch` 透传列表保留 `client-version-too-old`，避免把 HTTP `410/404` 携带的 `CLIENT_VERSION_TOO_OLD` 误判为 `omnimux-artifact-unavailable` 或重试下载）；
   - `plugins/plugins/omnimux/src/media/task-deadline.js`：`isRetryablePollError` 未将 `client-version-too-old` 标为不可重试（否则带 `503` 状态码的旧版本错误会被继续轮询）；
   - `plugins/plugins/omnimux/src/media/task-store.js`：`canRecoverMediaTask` 恢复白名单缺少 `'client-version-too-old'`；
   - `plugins/plugins/omnimux/src/media/protocols/openai-media.js`：`pollOpenAiMediaTask` 终态失败分支未识别 `client-version-too-old`（会误报 `omnimux-failed`），AutoDL `/artifacts` 的 `catch` 吞掉了 `client-version-too-old`（会退化为 `omnimux-invalid-response`），提交分支可复用同一构造器；
   - `plugins/plugins/omnimux/src/media/stt.js`：`transcribeSpeechToTextRequest` 未处理 `client-version-too-old`；
   - `plugins/plugins/omnimux/src/reader/client.js`：`postReader` 未处理 `client-version-too-old`；
   - `plugins/plugins/omnimux/src/media/generation-error-detail.js`：`PRESERVED_ADMISSION_DETAIL_KEYS` 未包含 `'minVersion'`，导致 `collectMediaTask` 与 `candidate-dispatch.js` 经 `enrichFailure` 附加目录元数据后丢失 `details.minVersion`；
   - `plugins/plugins/omnimux/src/decisions/client.js`：仅在响应体为 JSON 时调用 `classifyQuotaFailure` 且未处理 `client-version-too-old`（裸 HTTP `426` 纯文本响应会退化为 `omnimux-upstream-error`）；
   - `plugins/plugins/omnimux/src/session/failure-context.js`：`normalizeFailureCode` 未将 `client-version-too-old` 规范化为 `'client-version-too-old'`。
2. 在 `plugins/plugins/omnimux/src/errors/omnimux-error.js` 新增共享辅助函数 `clientVersionTooOldError`（并经 `media/errors.js` 重导出；不让 `quota-classifier.js` 反向导入以保持无环与浏览器洁净），统一上述分支，即可在不改动出站请求头的前提下一致抛出 `OmnimuxError('client-version-too-old')`（`retryable: false`、透传 `status` 与 `details.minVersion`），并确保 `isUnknownTaskError`、`isRetryablePollError`、`canRecoverMediaTask` 与会话失败码规范化语义一致。

## 证伪方式

1. 若撤回 `omnimux-error.js`、`media/errors.js`、`job.js`、`task-deadline.js`、`task-store.js`、`generation-error-detail.js`、`protocols/openai-media.js`、`stt.js`、`reader/client.js`、`decisions/client.js` 与 `session/failure-context.js` 的改动，运行 `node --import ./plugins/plugins/omnimux/scripts/test-network-guard.mjs --test plugins/plugins/omnimux/src/media/client-version-too-old-contract.test.mjs`，全部新增契约测试失败。
2. 若在 `downloadMediaFile` 或 `pollOpenAiMediaTask` 中发生误重试、误落盘或将 `404/410` 携带的 `CLIENT_VERSION_TOO_OLD` 误判为未知任务/产物失效，对应断言（请求次数为 `1`、`sleep` 未调用、`dest` 不存在、错误码与 `canRecoverMediaTask`）必败。

## 免调研声明

本次改动复用仓库既有 `classifyQuotaFailure` 与 `CLIENT_VERSION_TOO_OLD_CODE` 契约（已在 `official/client.js`、`protocols/openai-media.js` 提交分支及 `candidate-dispatch.js` 落地），不新增工具 Schema、公共协议或第三方依赖，无需开展外部开源对标。

## 回归验证

### `client-version-too-old` 跨媒体与官方 HTTP 客户端分类契约

- 输入范围：脱敏隔离的 `DSH_HOME` 与注入式 `fetcher`（无网络、无本机绝对路径、无真实凭据），覆盖 `getJson`（`426` 纯文本/JSON 及 `404/410` 携带 `CLIENT_VERSION_TOO_OLD`）、`downloadMediaFile`（`426`、`410/404/503` 携带 `CLIENT_VERSION_TOO_OLD`）、`isRetryablePollError`、`pollOpenAiMediaTask`（HTTP `426/404/410/503`、HTTP `200` 终态失败体与 AutoDL `/artifacts` 返回 `426` 携带 `CLIENT_VERSION_TOO_OLD`）、`executeOmnimuxMedia('image', { taskId, dest, wait: true })` 详情回查 `404/426` 携带 `CLIENT_VERSION_TOO_OLD`、`canRecoverMediaTask`、`transcribeSpeechToTextRequest`、`postReader`、`executeJevDecision`（JSON 与裸文本 `426`）与 `createSessionFailureTracker().recordRequestFailure`（裸 `426` 与带码 `404`）。
- 性质：所有受测路径均抛出 `OmnimuxError('client-version-too-old')`（或将失败码规范化为 `'client-version-too-old'`），携带 `retryable: false`、原始 HTTP 状态码及（响应提供时的）`details.minVersion`；`getJson` 抛错不被 `isUnknownTaskError` 判为任务缺失；`downloadMediaFile`、`pollOpenAiMediaTask`（含 AutoDL `/artifacts`）均单次失败不重试且不写入目标文件；详情回查遇该错误时账本保持 `status: 'submitted'`、`canRecoverMediaTask === true`，既有已标 `failed` 且 `errorCode: 'client-version-too-old'` 的任务同样满足 `canRecoverMediaTask === true`。
- 属性用例：`plugins/plugins/omnimux/src/media/client-version-too-old-contract.test.mjs`
- 撤回后失败：在隔离工作树中内存回退 `omnimux-error.js`、`media/errors.js`、`job.js`、`task-deadline.js`、`task-store.js`、`generation-error-detail.js`、`protocols/openai-media.js`、`stt.js`、`reader/client.js`、`decisions/client.js` 与 `session/failure-context.js` 至 `origin/main`（不触碰 Git 索引），运行 `node --import ./plugins/plugins/omnimux/scripts/test-network-guard.mjs --test plugins/plugins/omnimux/src/media/client-version-too-old-contract.test.mjs`，`REVERT_EXIT=1`（`tests 11 / pass 0 / fail 11`）。
- 恢复后通过：写回修复并联跑 `client-version-too-old-contract`、`download-410-contract`、`download-retry`、`poll-lifecycle`、`task-store`、`stt`、`generation-error-detail`、`reader/fetch`、`decisions/execute`、`official/client`、`quota-classifier`、`generation-recovery-3054`、`submit-safety`、`session/failure-context` 共 14 个测试文件，`RESTORE_EXIT=0`（`tests 168 / pass 168 / fail 0`）。

## 兄弟路径排查

- 已核查全仓所有生产代码 `classifyQuotaFailure` 调用点：
  - `plugins/plugins/omnimux/src/media/speech.js`：非 200 时透传 `classified.code` / `classified.message` / `details: classified`（含 `minVersion`），存量未设顶层 `retryable: false`（本次不扩范围）。
  - `plugins/plugins/omnimux/src/media/candidate-dispatch.js`：已显式处理 `client-version-too-old`（`retryable: false`、`details.minVersion`）。
  - `plugins/plugins/omnimux/src/official/client.js`：已显式处理 `client-version-too-old`。
  - `plugins/plugins/omnimux/src/official/social-data.js` 与 `plugins/plugins/omnimux/src/official/research-video.js`：失败分支均透传 `failure.code` / `failure.message`，已覆盖 `client-version-too-old`（存量未透传 `details.minVersion`）。
  - `plugins/plugins/omnimux/src/client/quota-gate.js` 与 `plugins/plugins/omnimux/src/client/quota-precheck.js`：仅用于前端额度/登录态拦截，不属于错误抛出处，未改动。
  - `plugins/plugins/omnimux/src/media/protocols/openai-media.js`：提交拦截分支复用 `clientVersionTooOldError`，已补齐 `pollOpenAiMediaTask` 终态失败分支与 AutoDL `/artifacts` 透传。
  - `plugins/plugins/omnimux/src/session/failure-context.js`：`normalizeFailureCode` 已补齐 `client-version-too-old`。
- 本次不修改出站请求头（`officialClientHeaders` 等），不改动工具 Schema 或前端 UI。
