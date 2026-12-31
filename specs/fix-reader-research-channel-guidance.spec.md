# 网页抓取 `web_fetch` 降级指引与社媒视频解析线路不可用提示修复

## 假设

1. `omnimux_page_fetch` 在上游返回 `CHANNEL_UNAVAILABLE` 时，虽已替换为专用文案，但此前仅泛指「改用其他网页读取方式」且未附带自愈字段 `remediation` 与 `nextAction`。由于宿主 `toolErrorResult()` 向模型回传抛错工具结果时仅展示 `Error: <message>`，将 `READER_UNAVAILABLE_MESSAGE` 改为明确指引内置 `web_fetch` 并避免 `bash` 或脚本绕行，同时补齐 `remediation` 与 `nextAction: 'web_fetch'`，可直接在报错面提供可执行的降级路径而不影响非线路不可用错误。
2. 兄弟入口 `fetchResearchVideo`（`POST /api/research/v1/video`）在 `withPat` 抛出 `CHANNEL_UNAVAILABLE`（非 2xx）与 HTTP 200 错误包络命中 `channel-unavailable` 时，仍直接透传面向对话或生成模型的通用文案「该模型当前不可用，请换一个试试」。统一改写为专用提示「社媒视频解析通道暂不可用，请稍后重试」，保留 `CHANNEL_UNAVAILABLE` 错误码、HTTP 状态与 `retryable: true`，可消除误导且不影响用户额度、鉴权、中止或一般错误语义。

## 证伪方式

- 运行 `plugins/plugins/omnimux/src/reader/fetch.test.js` 与 `mount.test.js`：验证 `503`、`402` 上游余额不足及纯文本分发器故障三类 `channel-unavailable` 均保留 `CHANNEL_UNAVAILABLE`、原 HTTP 状态与 `retryable: true`，且消息包含 `web_fetch`、不含「模型」或「换一个」，同时附带 `remediation` 与 `nextAction: 'web_fetch'`；非线路不可用错误（`401`、用户 `402`、普通 `503`）不得携带 `nextAction: 'web_fetch'`。
- 运行 `plugins/plugins/omnimux/src/official/research-video.test.js` 与 `social-data.test.js`：验证 `withPat` `503` / `502` 与 HTTP `200` 错误包络命中 `channel-unavailable` 均返回 `CHANNEL_UNAVAILABLE`、`retryable: true` 且消息为「社媒视频解析通道暂不可用，请稍后重试」；用户额度不足、普通业务失败与中止语义保持原样。
- 在修改产品源码前先行运行新增用例确认产生真实 `AssertionError` 失败，修复后再重跑确认全部通过。

## 免调研声明

两处均为单插件（`omnimux`）内的 L1 错误提示与自愈元数据对齐修复，完全复用仓库既有 `OmnimuxError` 与 `CHANNEL_UNAVAILABLE` 错误契约以及既有 `social-data.js` / `reader/client.js` 专用提示模式，不新增外部依赖、不改变公共工具入参 Schema、也不修改跨插件协议。

## 回归验证

### `omnimux_page_fetch` 渠道不可用提示明确引导内置 `web_fetch`

- 输入范围：`POST /v1/reader` 返回 HTTP `503` JSON 分发器无可用渠道、HTTP `402` 上游供应商余额不足 JSON、HTTP `503` 纯文本无可用渠道，以及对照组 HTTP `401`、用户 `402` 与普通 `503`。
- 性质：三类 `channel-unavailable` 响应均抛出 `OmnimuxError`（`code: 'CHANNEL_UNAVAILABLE'`、保留状态码、`retryable: true`），`message` 明确包含 `web_fetch` 且不含「模型」或「换一个」，并附带包含 `web_fetch` 的 `remediation` 与 `nextAction: 'web_fetch'`；对照组不附带 `nextAction: 'web_fetch'`。
- 属性用例：plugins/plugins/omnimux/src/reader/fetch.test.js
- 撤回后失败：在修复前的 `plugins/plugins/omnimux/src/reader/client.js` 上运行 `node --test plugins/plugins/omnimux/src/reader/fetch.test.js`，退出码 `1`（19 通过 / 1 失败），报 `AssertionError [ERR_ASSERTION]: 503 distributor JSON: message must guide callers to web_fetch`（`false !== true`）。
- 恢复后通过：应用 `client.js` 修复后重跑同一命令，退出码 `0`（20 通过 / 0 失败）。
- 兄弟路径排查：已同步新增 `plugins/plugins/omnimux/src/reader/mount.test.js` 用例验证 `omnimux_page_fetch` 工具面与 `pageFetch` 接缝原样透传 `web_fetch` 引导、`remediation` 与 `nextAction`（撤回前 9/10 退出码 `1`，修复后 10/10 退出码 `0`）；`parse.test.js` 3/3 通过；非线路不可用错误路径保持原样。

### `fetchResearchVideo` 渠道不可用改用社媒视频解析专用提示

- 输入范围：`POST /api/research/v1/video` 经 `withPat` 返回 HTTP `503` 无可用渠道与 HTTP `502` 上游余额不足，以及 HTTP `200` `{ success: false, error }` 包络命中分发器无可用渠道或上游余额不足；对照组为 HTTP `200` `insufficient_user_quota`、普通失败包络与 HTTP `402` 用户额度不足。
- 性质：所有 `channel-unavailable` 路径均返回 `OmnimuxError`（`code: 'CHANNEL_UNAVAILABLE'`、保留原状态码或包络默认 `503`、`retryable: true`），`message` 为「社媒视频解析通道暂不可用，请稍后重试」，不含「模型」或「换一个」；用户额度、普通失败与中止语义保持原样。
- 属性用例：plugins/plugins/omnimux/src/official/research-video.test.js
- 撤回后失败：在修复前的 `plugins/plugins/omnimux/src/official/research-video.js` 上运行 `node --test plugins/plugins/omnimux/src/official/research-video.test.js`，退出码 `1`（4 通过 / 1 失败），报 `AssertionError [ERR_ASSERTION]: withPat 503 distributor`（`actual: '该模型当前不可用，请换一个试试'`, `expected: '社媒视频解析通道暂不可用，请稍后重试'`）。
- 恢复后通过：应用 `research-video.js` 修复并对齐新增普通失败包络预期为既有 `请求失败。` 后重跑同一命令，退出码 `0`（5 通过 / 0 失败）。
- 兄弟路径排查：已同步新增 `plugins/plugins/omnimux/src/official/social-data.test.js` 用例验证 `fetchSocialData` 针对小红书等主走 `research-video` 的平台透传专用文案（撤回前 24/25 退出码 `1`，`actual: '该模型当前不可用，请换一个试试'`；修复后 25/25 退出码 `0`）；`social-data.js` 自身 `withSk` 与 `pickSocialPayload` 路径沿用 `SOCIAL_DATA_CHANNEL_UNAVAILABLE_MESSAGE`，`AbortError` / `ABORT_ERR` 透传不受影响。
