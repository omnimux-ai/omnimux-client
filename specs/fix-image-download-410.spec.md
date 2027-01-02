# fix(omnimux): 处理媒体产物下载 HTTP 410（已失效）的自愈回查与不可恢复报错契约

## 假设

1. 历史会话中调用 `omnimux_image_submit({ dest, task_id, wait: true })` 触发 `Error: download failed: 410 (Artifact content is no longer available)`，暴露出三项实现缺口：
   - `plugins/plugins/omnimux/src/media/job.js` 的 `downloadMediaFile` 将 HTTP `410` 统一抛出为无指引的 `omnimux-download-failed`（缺少 `retryable: false`、`remediation` 与 `nextAction`），调用方与 Agent 无法判断该产物已永久失效、重试原 `task_id` / `task_ref` 或用 shell 下载原地址均无效，只能盲目重试或转用其他工具；
   - `plugins/plugins/omnimux/src/media/task-store.js` 的 `isTerminalMediaFailure` 仅识别 `omnimux-failed`，且 `canRecoverMediaTask` 将 `omnimux-download-failed` 视作可恢复，导致已确认 HTTP `410` 失效的任务在账本中永久保持 `submitted` / `recoverable: true`；`plugins/plugins/omnimux/src/media/execute.js` 的 `persistSubmitFailure` 也硬编码了 `submitError.code !== 'omnimux-failed'`；
   - `plugins/plugins/omnimux/src/media/collect.js` 在本地账本 `artifact.sourceUrl` 返回 HTTP `410` 且存在 `upstreamTaskId` 时不会回查任务端点获取新地址；在官方 `image` 任务轮询返回 `/content` 且下载遇到 HTTP `410` 时，也未尝试只读回查既有 `GET /v1/tasks/:id` 获取上游直链（`data.data.result_data` 等）。
2. 将 HTTP `410` 收口为既有 `omnimux-artifact-unavailable` 错误码（保留 HTTP `410` 与上游失败原因、附带 `retryable: false`、`nextAction: 'resubmit_without_task_handle'` 与可操作修复指引），并在确认无可用替代地址后标记终态不可恢复、不自动重提生图（防止重复计费），可同时修复自愈回查、报错可行动性与账本终态一致性。

## 证伪方式

1. 若撤回 `job.js`、`task-store.js`、`collect.js` 与 `execute.js` 的改动，运行 `node --import ./plugins/plugins/omnimux/scripts/test-network-guard.mjs --test plugins/plugins/omnimux/src/media/download-410-contract.test.mjs`，其中 HTTP `410` 报错契约、官方图像 `/v1/tasks/:id` 只读回查恢复、过期 `sourceUrl` 重轮询与不重复下载死链、以及 `isTerminalMediaFailure` / `canRecoverMediaTask` / `persistSubmitFailure` 终态判定断言全部失败。
2. 若对 `410` 错误误加自动重试或自动 `POST` 重提，用例中的 `downloadAttempts === 1` 与 `postCount === 0/1` 断言必败。

## 免调研声明

本次改动复用仓库既有 `omnimux-artifact-unavailable` 错误码、`taskDetailUrl`（官方图像任务 `/v1/tasks/:id` 只读回查）、`pickMediaUrls` 与 `recordMediaCollectionFailure` 契约，不改变工具 Schema、不新增公共协议或第三方依赖、不修改安全边界，无需开展外部开源对标。

## 回归验证

### `omnimux_image_submit` 与 `downloadMediaFile` HTTP 410 失效产物契约

- 输入范围：脱敏隔离的 `DSH_HOME` 与注入式 `fetcher`（无网络、无本机绝对路径、无真实凭据），覆盖 `isDownloadRetryable`、`downloadMediaFile` 返回 HTTP `410`（JSON `{ error: { message } }`）、`executeOmnimuxMedia('image', { taskId, dest, wait: true })` 无账本直连与带账本过期 `sourceUrl` 场景（含 `/v1/tasks/:id` 返回新直链恢复、`status: 'FAILURE'` 详情记录忽略脏 URL、多图层详情 `[死链, 第二层]` 不把第二层当首层下载、返回相同死链不重复下载、回查 `401` / `/v1/tasks/:id` 返回 `401`/`503` 保持可恢复态、`/v1/tasks/:id` 返回携带 `CHANNEL_UNAVAILABLE` 或额度不足的 `404` 时按对应业务错误保持可恢复态、`retrieve.source-url-expired` 与 `retrieve.detail-fallback-failed` 落盘日志、上游 `404` 终态收口），以及无 `task_id` 同步直出 `url` 返回 `410` 后的 `requestKey` 防重提冲突拦截与 `task-store.js` 终态/恢复判断。
- 性质：HTTP `410` 不重试、不落盘、不自动 `POST` 重提；若重轮询或官方图像 `GET /v1/tasks/:id`（且非 `failed/error/failure` 终态）提供不同于死链的有效首层 URL（且不向第三方 CDN 泄漏官方 `Authorization` 头），则下载落盘并标记 `ready`；若确认无替代地址（详情端点返回标准未知任务应答，即错误码 `omnimux-request-failed` 且状态 `404/410`），则抛出 `OmnimuxError('omnimux-artifact-unavailable')`，包含 `status: 410`、`retryable: false`、`nextAction: 'resubmit_without_task_handle'`、保留 `410` 与上游原文的可行动指引，并将账本记录收口为 `status: 'failed'`、`canRecoverMediaTask === false`；回查阶段遭遇非终态错误（如 `401 needs-omnimux` 或 `503`），则保留 `status: 'submitted'` 可恢复态并透传该错误；无 `task_id` 同步 `410` 后同 `requestKey` 重放报 `omnimux-task-conflict` 且不二次 `POST`；多图层场景下不将 `fallbackUrls[1]` 误作首层替代。
- 属性用例：`plugins/plugins/omnimux/src/media/download-410-contract.test.mjs`
- 撤回后失败：在隔离工作树中将 `collect.js` 内存回退至 `origin/main` 版本（不触碰 Git 索引）并运行 `node --import ./plugins/plugins/omnimux/scripts/test-network-guard.mjs --test plugins/plugins/omnimux/src/media/download-410-contract.test.mjs`，`REVERT_EXIT=1`（`tests 11 / pass 10 / fail 1`，失败项为详情回查 `404` 携带渠道不可用或额度不足错误的用例）。
- 恢复后通过：写回修复并联跑 `download-410-contract`、`download-retry`、`generation-recovery-3054`、`task-log`、`task-store`、`submit-safety`、`auth-generation-3054`、`image-task-detail-3076`、`poll-lifecycle`、`routing-boundary` 共 10 个测试文件，`RESTORE_EXIT=0`（`tests 89 / pass 89 / fail 0`）。

## 兄弟路径排查

- `plugins/plugins/omnimux/src/media/video.js` 与 `plugins/plugins/omnimux/src/media/audio.js` 均直接重导出 `job.js:downloadMediaFile`，自动继承 HTTP `410` 错误契约。
- `plugins/plugins/omnimux/src/media/execute.js` 同步直出 URL 下载、`collect.js` 的 `finishMediaTask` 与 `collectMediaTask` 均复用 `downloadMediaFile`；`persistSubmitFailure` 同步改为复用 `isTerminalMediaFailure(submitError)`，重放查重同步覆盖 `existingRecord.artifact?.sourceUrl`，与 `direct-http.js` 保持一致。
- `plugins/plugins/omnimux/src/media/task-log.js` 的 `MEDIA_LOG_EVENTS` 已登记 `retrieve.source-url-expired` 与 `retrieve.detail-fallback-failed`，避免新诊断事件被静默丢弃。
- `plugins/plugins/omnimux/src/media/task-deadline.js` 对轮询端点本身的 `404/410` 继续保持 `omnimux-invalid-request`（未知任务，供工作流 `upstreamReconcile` 判断），未改动。
- `plugins/plugins/omnimux/src/media/stt-audio.js` 使用 `fetchPublicRemoteMedia` 读取用户传入音频源地址（由 `omnimux-workflow` 映射 `502`），不属于生成产物下载路径，未改动。
- `plugins/plugins/omnimux/src/media/mount.js` 工具 Schema 未改动，不增加工具上下文预算。
