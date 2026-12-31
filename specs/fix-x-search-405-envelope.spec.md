# 修复 HTTP 405 路由方法不匹配时的错误契约与防绕行提示

## 范围

排查 `omnimux_x_search` 线上返回 `Error: Method Not Allowed` 后触发 Agent 连续改词重试并改用 shell/浏览器绕行的问题，覆盖官方客户端与社媒数据调用链（`plugins/plugins/omnimux/src/official/client.js` 与 `plugins/plugins/omnimux/src/official/social-data.js`）。

## 根因说明

- **客户端请求契约核验**：`omnimux_x_search` → `fetchSocialData` → `client.withSk('/v1/chat/completions', { method: 'POST', body: { model: 'x-search', messages: [...], keyword } })` 与其余 37 对社媒数据模型一致，不存在参数校验错误、窗口连接问题或静默吞错。`v2.0.45..v2.0.46` 之间未修改该调用链。
- **服务端 HTTP 405 根因**：公开网关仓 `omnimux-gateway` 的 `service/research/upstream.go` 对 `x-search` 使用 `GET` 调用上游，`relay/channel/advancedcustom/adaptor.go` 仅在路由显式配置 `upstream_method` 时改写 HTTP 方法，否则保留客户端 `POST`。因此线上 `x-search` 通道返回 HTTP 405 属于服务端路由方法配置不匹配，需在网关路由配置侧修正为 `GET`。
- **客户端可修缺陷**：`official/client.js` 未读取 JSON 错误体中的 `detail` 字段，且遇到 HTTP 405 时丢弃状态码、`retryable` 与 `remediation`，仅抛出裸 `Error: Method Not Allowed`；`official/social-data.js` 也未在消息正文附带不可重试与禁绕行提示，导致 Agent 误判为可重试查询错误并在步骤 21 后立即改词重试并绕行。
- **未采用静默回退**：未在无明确授权下将 `omnimux_x_search` 静默切换到 PAT 通道（`/api/research/v1/search`），避免改变鉴权计费通道、查询语义与掩盖服务端路由故障。

## 回归验证

### official client HTTP 405 错误体与 detail 提取

- 输入范围：HTTP 405 错误信封（`{ error: { message } }`、`{ message }`、`{ detail }`、`{ data: { detail } }`、空对象 `{}`）及 HTTP 422 嵌套 `{ detail: { message } }`。
- 性质：HTTP 405 恒抛 `OmnimuxError('omnimux-request-failed')`，包含 `status: 405`、`retryable: false`、消息含 `Method Not Allowed` 与 `HTTP 405`，并附带非空 `remediation` 提示禁止改参重试或改用 shell 绕行；`detail` 与 `data.detail` 均被正确提取且跳过空数组。
- 属性用例：`plugins/plugins/omnimux/src/official/client.test.js`
- 撤回后失败：运行 `node --test plugins/plugins/omnimux/src/official/client.test.js`，断言预期 `status: 405`、`retryable: false`、消息含 `HTTP 405` 与 `remediation`，实际抛出裸 `OmnimuxError: Method Not Allowed`（15 项中 1 项失败）。
- 恢复后通过：运行 `node --test plugins/plugins/omnimux/src/official/client.test.js`，15/15 全部通过，退出码为 0。

### 社媒搜索 HTTP 405 非重试与消息级提示

- 输入范围：`x/search`、`tiktok/search`、`instagram/search`、`youtube/search` 使用脱敏复杂查询语法触发 HTTP 405 `{ error: { message: 'Method Not Allowed' } }`，以及 stub 直接抛出无 `HTTP 405` 字样的 `OmnimuxError`（`status: 405`）。
- 性质：所有搜索能力维持 `POST /v1/chat/completions` 与既有 `model` / `messages` 契约，遇到 HTTP 405 时恒抛 `status: 405`、`retryable: false` 的 `OmnimuxError`，且 `message` 与 `remediation` 均包含 `HTTP 405`、对应模型名及禁止改词重试或 shell 绕行提示。
- 属性用例：`plugins/plugins/omnimux/src/official/social-data.test.js`
- 撤回后失败：运行 `node --test plugins/plugins/omnimux/src/official/social-data.test.js`，断言预期 `retryable: false`、`HTTP 405` 与 `x-search` 提示，实际抛出裸 `OmnimuxError: Method Not Allowed`（25 项中 1 项失败）。
- 恢复后通过：运行 `node --test plugins/plugins/omnimux/src/official/social-data.test.js`，25/25 全部通过，退出码为 0。
