# 修复后台会话 `autoOpen` 排队漏判与网页抓取不可用提示

## 假设

1. 当用户在其他会话浏览时，后台会话调用 `clip_snapshot` 或 `clip_export` 并传入 `autoOpen: true`，`broker.open()` 会出于防抢焦点原则返回 `{ status: 'queued', visible: false }`。此前 `maybeAutoOpen()` 未拦截该状态，继续下发实时命令导致立即抛出笼统的 `EDITOR_OFFLINE`；在 `select()` 中区分「其他会话窗口在线」与「完全无认证窗口」并保留既有错误码，可以让调用方准确获知原因而不破坏线协议兼容性。
2. `omnimux_page_fetch` 使用锁定的 `jina-reader-v1` 与 `data-reader` 分组且不接受模型参数。上游返回 `channel-unavailable` 时若沿用面向对话模型的通用文案「该模型当前不可用，请换一个试试」，会误导调用方尝试换模型；保留 `CHANNEL_UNAVAILABLE` 错误码与 `retryable` 标志并改用抓取服务专用文案，可消除误导。

## 证伪方式

- 运行 `plugins/plugins/omnimux-clip/src/session-isolation.test.js`：验证后台会话 `clip_snapshot` 和 `clip_export` 传 `autoOpen: true` 时均快速抛 `EDITOR_NOT_VISIBLE`（`details.reason === 'open-queued'`）且不派发实时命令，非 `autoOpen` 在其他窗口在线时抛 `EDITOR_OFFLINE`（`details.reason === 'conversation-inactive'`），无在线窗口时仍保持纯 `EDITOR_OFFLINE`。
- 运行 `plugins/plugins/omnimux/src/reader/fetch.test.js` 与 `mount.test.js`：验证 `503` 无可用渠道返回 `CHANNEL_UNAVAILABLE`、`retryable: true` 且消息为 `READER_UNAVAILABLE_MESSAGE`，不含「模型」或「换一个」。
- 在主干基线上分别临时撤回 `plugins/plugins/omnimux-clip/src/tools.js` 与 `plugins/plugins/omnimux/src/reader/client.js`，确认对应新增回归用例真实失败，恢复后通过。

## 免调研声明

两处均为单插件内的 L1 定向缺陷修复，完全沿用仓库既有错误码契约（`EDITOR_NOT_VISIBLE`、`EDITOR_OFFLINE`、`CHANNEL_UNAVAILABLE`）及既有 `clip_open` 排队语义，不新增外部依赖、不改变公共工具入参 Schema、也不修改跨插件协议。

## 回归验证

### `maybeAutoOpen` 后台排队快速失败与会话非活跃区分

- 输入范围：后台会话在另一窗口活跃时调用 `clip_snapshot` / `clip_export`（`autoOpen: true`）、调用 `clip_snapshot`（`autoOpen: false`），以及全部窗口断开后调用 `clip_snapshot`。
- 性质：`autoOpen: true` 命中 `{ status: 'queued', visible: false }` 时立刻抛出 `EDITOR_NOT_VISIBLE`（`details.reason === 'open-queued'`），绝不派发实时命令；其他会话窗口在线时 `EDITOR_OFFLINE` 附带 `details.reason === 'conversation-inactive'`；无在线窗口时维持原无 `reason` 报错。
- 属性用例：plugins/plugins/omnimux-clip/src/session-isolation.test.js
- 撤回后失败：将 `plugins/plugins/omnimux-clip/src/tools.js` 临时切回基线 `f3ca77c38` 后运行 `session-isolation.test.js`，结果为 `CLIP_REVERT_EXIT=1`（4 通过 / 1 失败，实际抛出 `EDITOR_OFFLINE` 而非 `EDITOR_NOT_VISIBLE`）。
- 恢复后通过：恢复 `tools.js` 后重跑结果为 `CLIP_RESTORE_EXIT=0`（5 通过 / 0 失败）；关联测试 `headlessEdit.test.js`、`tools.test.js` 合计 66/66 通过。
- 兄弟路径排查：已核对 `clip_snapshot` 与 `clip_export` 共用 `maybeAutoOpen()`；`clip_open` 本身仍按原契约返回 `{ status: 'queued', visible: false }`，不破坏前台防抢焦点语义。

### `omnimux_page_fetch` 渠道不可用提示文案修正

- 输入范围：`POST /v1/reader` 返回 HTTP 503 且包含 `data-reader` / `jina-reader-v1` 无可用渠道证据。
- 性质：保留 `OmnimuxError` 错误码 `CHANNEL_UNAVAILABLE`、HTTP `503` 与 `retryable: true`，提示文案使用 `READER_UNAVAILABLE_MESSAGE`，不再出现「模型」或「换一个」误导措辞。
- 属性用例：plugins/plugins/omnimux/src/reader/fetch.test.js
- 撤回后失败：将 `plugins/plugins/omnimux/src/reader/client.js` 临时切回基线 `f3ca77c38` 后运行 `fetch.test.js`，结果为 `READER_REVERT_EXIT=1`（模块加载报错，缺少 `READER_UNAVAILABLE_MESSAGE` 导出）。
- 恢复后通过：恢复 `client.js` 后重跑结果为 `READER_RESTORE_EXIT=0`（17 通过 / 0 失败）；关联 `mount.test.js` 合计 25/25 通过。
- 兄弟路径排查：已同步检查 `plugins/plugins/omnimux/src/reader/mount.test.js`，确认工具注册面直接透传 `postReader()` 抛出的 `OmnimuxError`；`classifyQuotaFailure` 与其他支持选模型的对话工具保持通用文案不受影响。

## 旧标准变更

- `plugins/plugins/omnimux/src/reader/fetch.test.js` :: `maps 503 distributor no-channel evidence to retryable CHANNEL_UNAVAILABLE`
  - 原断言：仅校验 `OmnimuxError` 错误码为 `CHANNEL_UNAVAILABLE`、HTTP 状态码 `503` 与 `retryable: true`。
  - 变更理由：本次修复 `omnimux_page_fetch` 渠道不可用时的误导文案，在保留全部原断言的基础上追加文案严格校验（属于强化断言而非削弱）。
  - 新期望证据：新增 `error.message === READER_UNAVAILABLE_MESSAGE` 且不含「模型」或「换一个」；撤回 `client.js` 后 `READER_REVERT_EXIT=1`，恢复后 `READER_RESTORE_EXIT=0`（17/17 通过）。
