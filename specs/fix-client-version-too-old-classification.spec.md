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

- 输入范围：脱敏隔离的 `DSH_HOME` 与注入式 `fetcher`（无网络、无本机绝对路径、无真实凭据），在 PR #1848 覆盖的 `getJson`、`downloadMediaFile`、`isRetryablePollError`、`pollOpenAiMediaTask`（含 AutoDL `/artifacts`）、`executeOmnimuxMedia`、`canRecoverMediaTask`、`transcribeSpeechToTextRequest`、`postReader`、`executeJevDecision` 与 `createSessionFailureTracker().recordRequestFailure` 基础上，新增覆盖：
  - `generateSpeech`（`426` / `CLIENT_VERSION_TOO_OLD`）；
  - `pickSocialPayload`（包络态及裸 `code`、`status`、`status_code` 字段，覆盖 `CLIENT_VERSION_TOO_OLD`、`cli_version_too_old`、`CLIENT-VERSION-TOO-OLD`）；
  - `fetchResearchVideo`（失败载荷含 `CLIENT_VERSION_TOO_OLD`）；
  - `createOfficialClient.withPatRaw`（出站携带 `officialClientHeaders()`，且 JSON 与纯文本 HTTP `426` 均抛出 `client-version-too-old`）；
  - `mapOfficialError`（透传 `status`、`code`、`retryable: false` 与 `details.minVersion`）；
  - `dispatchMediaCandidates`（透传 `details.reason` 并保留 `details.minVersion`）；
  - `registerDirectMediaRoutes`（HTTP 失败响应透传 `retryable: false` 与 `details.minVersion`）。
- 性质：所有受测路径均抛出 `OmnimuxError('client-version-too-old')`（或将失败码规范化为 `'client-version-too-old'`），携带 `retryable: false`、原始 HTTP 状态码及（响应提供时的）`details.minVersion`；`quota-classifier.js` 对 `code`、`status`、`status_code` 做大小写不敏感匹配；`dispatchMediaCandidates` 保留既有非冲突 `details` 字段；`withPatRaw` 与 `request()` 一致展开 `officialClientHeaders()`（仅同名小写键可被 `opts.headers` 覆盖），并在 HTTP `426` 响应体读取失败时记录 `console.debug` 后仍抛出 `client-version-too-old`；`mapOfficialError` 与 `registerDirectMediaRoutes` 将 `retryable: false` 与 `details.minVersion` 透传至响应体。
- 属性用例：`plugins/plugins/omnimux/src/media/client-version-too-old-contract.test.mjs`
- 撤回后失败：在隔离工作树中内存回退 `media/speech.js`、`official/social-data.js`、`official/research-video.js`、`official/client.js`、`official/http-routes.js`、`media/candidate-dispatch.js`、`media/direct-http.js` 与 `errors/quota-classifier.js` 至 `origin/main`（不触碰 Git 索引），运行 `node --import ./plugins/plugins/omnimux/scripts/test-network-guard.mjs --test plugins/plugins/omnimux/src/media/client-version-too-old-contract.test.mjs`，`REVERT_EXIT=1`（`tests 18 / pass 11 / fail 7`，仅新增 7 条失败）。
- 恢复后通过：写回修复并联跑 `client-version-too-old-contract`、`speech`、`candidate-dispatch`、`direct-http`、`official/client`、`official/social-data`、`official/research-video`、`official/influencer`、`official/inspiration`、`official/inspiration-http`、`official/http-routes`、`auth/model-key`、`errors/quota-classifier` 共 13 个测试文件，`RESTORE_EXIT=0`（`tests 239 / pass 239 / fail 0`）。
- 前序 PR #1848 基线证据：回退前 11 个修改文件时 `REVERT_EXIT=1`（`tests 11 / pass 0 / fail 11`），恢复并联跑 14 个相关测试文件 `RESTORE_EXIT=0`（`tests 168 / pass 168 / fail 0`）。

## 兄弟路径排查

- 已核查并对齐全仓所有生产代码 `classifyQuotaFailure` 调用点、错误码分类器及直接 HTTP 失败透传点：
  - `plugins/plugins/omnimux/src/errors/quota-classifier.js`：统一对 `code`、`status`、`status_code` 做小写规范化匹配（覆盖 `client-version-too-old`、`client_version_too_old`、`cli_version_too_old` 全大小写变体）。
  - `plugins/plugins/omnimux/src/media/speech.js`：复用 `clientVersionTooOldError`，在 `classified.kind === 'client-version-too-old'` 时显式设置 `retryable: false`、`status` 与 `details.minVersion`。
  - `plugins/plugins/omnimux/src/media/candidate-dispatch.js`：复用 `clientVersionTooOldError`，并合并 `unwrapped.details`（纯对象）与 `classified.minVersion` 后再经 `enrichFailure` 包装。
  - `plugins/plugins/omnimux/src/official/client.js`：`request()` 复用 `clientVersionTooOldError`；`withPatRaw()` 补齐 `officialClientHeaders()`（与 `request()` 同样按对象展开顺序合并，仅同名小写键覆盖），并在 HTTP `426` 时调用 `classifyQuotaFailure` + `clientVersionTooOldError`（响应体读取失败时记录 `console.debug`）。
  - `plugins/plugins/omnimux/src/official/http-routes.js`：`mapOfficialError` 显式处理 `client-version-too-old`，保留 `status`（默认 `426`）、`code`、`retryable: false` 与对象态 `details`（确保 `inspiration-http.js` 的 `streamMedia` 不丢失结构化字段）。
  - `plugins/plugins/omnimux/src/official/social-data.js`：`failedStatus` 正则补齐 `client[-_]version[-_]too[-_]old|cli_version_too_old`，并复用 `clientVersionTooOldError(failure, { status: failure.status || 426 })`。
  - `plugins/plugins/omnimux/src/official/research-video.js`：复用 `clientVersionTooOldError(failure)` 保留 `retryable: false` 与 `details.minVersion`。
  - `plugins/plugins/omnimux/src/media/direct-http.js`：`client-version-too-old` 错误响应同步透传 `details` 并显式设置 `failure.retryable = false`。
  - `plugins/plugins/omnimux/src/client/quota-gate.js` 与 `plugins/plugins/omnimux/src/client/quota-precheck.js`：仅用于前端额度/登录态拦截，不属于错误抛出处，保持未改动。
  - `plugins/plugins/omnimux/src/media/protocols/openai-media.js`：提交拦截分支复用 `clientVersionTooOldError`，已补齐 `pollOpenAiMediaTask` 终态失败分支与 AutoDL `/artifacts` 透传。
  - `plugins/plugins/omnimux/src/session/failure-context.js`：`normalizeFailureCode` 已补齐 `client-version-too-old`。
- 不改动工具 Schema 或前端 UI；`withPatRaw()` 新增出站版本头（仅复用既有 `officialClientHeaders()`）。
