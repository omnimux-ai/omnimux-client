# 修复 HTTP 405 路由方法不匹配时的错误契约与防绕行提示

## 范围

排查 `omnimux_x_search` 线上返回 `Error: Method Not Allowed` 后触发 Agent 连续改词重试并改用 shell/浏览器绕行的问题，覆盖官方客户端与社媒数据调用链（`plugins/plugins/omnimux/src/official/client.js` 与 `plugins/plugins/omnimux/src/official/social-data.js`）。

## 根因说明

- **客户端请求契约核验**：`omnimux_x_search` → `fetchSocialData` → `client.withSk('/v1/chat/completions', { method: 'POST', body: { model: 'x-search', messages: [...], keyword } })` 与其余 37 对社媒数据模型一致，不存在参数校验错误、窗口连接问题或静默吞错。`v2.0.45..v2.0.46` 之间未修改该调用链。
- **服务端 HTTP 405 根因**：公开网关仓 `omnimux-gateway` 的 `service/research/upstream.go` 对 `x-search` 使用 `GET` 调用上游，`relay/channel/advancedcustom/adaptor.go` 仅在路由显式配置 `upstream_method` 时改写 HTTP 方法，否则保留客户端 `POST`。因此线上 `x-search` 通道返回 HTTP 405 属于服务端路由方法配置不匹配，需在网关路由配置侧修正为 `GET`。
- **客户端可修缺陷**：基线 `official/client.js` 已设置 `error.status = response.status`，但未读取 JSON 错误体中的 `detail` 字段；在 `pickErrorMessage` 返回非空文本时，错误消息省略 `HTTP 405` 且缺少 `retryable: false` 与 `remediation`；`official/social-data.js` 在 HTTP 405 时未拦截 `withPat` 兜底回退、在 HTTP 200 信封 `{ code: 405 }` 时仍返回“请稍后重试”，且未在消息正文附带不可重试与禁绕行提示，导致 Agent 误判为可重试查询错误并立即改词重试或改用 shell 绕行。
- **未采用静默回退**：未在无明确授权下将 `omnimux_x_search` 静默切换到 PAT 通道（`/api/research/v1/search`），避免改变鉴权计费通道、查询语义及掩盖服务端路由配置故障。

## 回归验证

### official client HTTP 405 错误体与 detail 提取

- 输入范围：HTTP 405 错误信封（`{ error: { message } }`、`{ message }`、`{ detail }`、`{ data: { detail } }`、空对象 `{}`）、消息含数字子串 `14059` 的 HTTP 405 响应、HTTP 422 嵌套 `{ detail: { message } }`，以及 `pickErrorMessage` 边界（空白 `message`、对象型 `message`、非空/空数组 `detail`、不含 `message`/`code`/`type` 的非空对象）。
- 性质：HTTP 405 恒抛 `OmnimuxError('omnimux-request-failed')`，包含 `status: 405`、`retryable: false`、消息含 `Method Not Allowed` 与 `HTTP 405`（用 `/\bHTTP\s+405\b/i` 判定避免误伤 `14059` 等数字子串），并附带非空 `remediation` 提示禁止改参重试或改用 shell 绕行；`detail` 与 `data.detail` 可被提取，跳过数组避免泄露冗余校验细节，非空普通对象保留 `JSON.stringify` 回退。
- 属性用例：`plugins/plugins/omnimux/src/official/client.test.js`
- 撤回后失败：运行 `node --test plugins/plugins/omnimux/src/official/client.test.js`，首轮基线抛出裸 `OmnimuxError: Method Not Allowed`（缺 `HTTP 405`、`retryable: false` 与 `remediation`）；复审补强数字子串断言后，使用 `.includes('405')` 的旧代码对 `request id 14059 Method Not Allowed` 省略 `(HTTP 405)`，断言失败（15 项中 1 项失败）。
- 恢复后通过：运行 `node --test plugins/plugins/omnimux/src/official/client.test.js`，15/15 全部通过，退出码为 0。

### 社媒搜索与兄弟能力 HTTP 405 非重试与防静默回退

- 输入范围：`x/search`、`tiktok/search`、`instagram/search`、`youtube/search` 使用脱敏复杂查询语法触发 HTTP 405 `{ error: { message: 'Method Not Allowed' } }`，stub 抛出无 `HTTP 405` 或含数字子串 `14059` 的 `OmnimuxError`（`status: 405`），兄弟能力 `tiktok/video`、`instagram/post`、`x/tweet` 触发 HTTP 405 且存在 `withPat`，以及 HTTP 200 信封 `{ code: 405, error: { message: 'Method Not Allowed' } }`。
- 性质：搜索能力维持 `POST /v1/chat/completions` 契约，遇到 HTTP 405（含 HTTP 200 `{ code: 405 }` 信封）时恒抛 `status: 405`、`retryable: false` 的 `OmnimuxError`，消息与 `remediation` 均含 `HTTP 405`、对应模型名及禁改词重试或 shell 绕行提示且不含“请稍后重试”；`canFallbackToResearch` 拦截 `retryable === false`，兄弟能力 `video`/`post`/`tweet` 在 HTTP 405 时不调用 `withPat`。
- 属性用例：`plugins/plugins/omnimux/src/official/social-data.test.js`
- 撤回后失败：运行 `node --test plugins/plugins/omnimux/src/official/social-data.test.js`，首轮基线抛出裸 `OmnimuxError: Method Not Allowed`（缺 `retryable: false`、`HTTP 405` 与 `x-search` 提示）；复审补强兄弟回退断言后，未校验 `retryable !== false` 的旧代码在 `tiktok/video` HTTP 405 时触发 `withPat`（`true !== false`，25 项中 1 项失败）。
- 恢复后通过：运行 `node --test plugins/plugins/omnimux/src/official/social-data.test.js`，26/26 全部通过，退出码为 0。
