# 文本与视频理解默认线路透传 X-Omnimux-Group

- 基准提交：`449df7fc48ae6a23e2b8634ac2774d7c7096b414`

## 背景与根因

1. 线上公开 `/api/pricing` 目录中，包括默认多模态文本模型 `gemini-4-hydrogen`（以及 `gemini-4-neon`、`gemini-4-carbon`、`gemini-4-argon`、`claude-*`、`gpt-6.*`、`kimi-k3.1-pro`、`minimax-m4`）在内的多个 LLM 仅在专属分组（例如 `gemini-4-multimodal`）上架，并通过 `enable_groups`、`group_order`、`default_group` 声明默认线路；自动签发的调用密钥 `group` 为空时，网关将其解析至 `default` 分组。
2. 网关路由中间件（`omnimux-gateway` `middleware/distributor.go`）优先读取 `X-Omnimux-Group` 请求头，其次读取 `model@group` 与请求体 `group`；未携带时落入令牌默认分组 `default`，从而返回「分组 default 下模型 gemini-4-hydrogen 无可用渠道（distributor）」。
3. 客户端媒体链路（`media/route.js` 与 `media/protocols/openai-media.js`）已统一消费网关快照 `defaultGroup` 并经 `X-Omnimux-Group` 透传；但文本与视频理解链路（`text/catalog.js`、`text/official-dispatch.js`、`text/pinned-lane.js`、`text/http.js`、`text/chat.js`）在调用方未显式传入 `group`/`allowedGroups`/`strategy` 时丢弃了快照 `defaultGroup`，导致 `video_analyze`（经 `headlessSkill` → `textComplete`）与 `omnimux_text_complete` 请求以裸模型名直达 `default` 分组而失败。

## 假设与方案

- 决策级别：L1（复用媒体链路已确立的网关 `defaultGroup` 与 `X-Omnimux-Group` 单一契约）
- 决策类型：bugfix
- 方案：
  1. 在 `plugins/plugins/omnimux/src/catalog/serving/channel-groups.js` 新增并导出 `resolveSnapshotDefaultGroup(modelId, snapshot)`，复用 `getModelChannelGroups(modelId, snapshot)` 解析 `default === true` 的 `wireGroup`，缺省、显式空串、下线分组或同时省略 `default_group` 与 `group_order` 的旧快照一律返回 `undefined`。
  2. `resolveTextRoute`（`text/catalog.js`）在顶部单次解析 `resolvedSnapshot`（仅在未显式传快照时读取一次全局解析器），并在无显式路由意图时填入 `group: defaultGroup`，保持 `routed: false` 与 `candidates: []`，不改变现有纯文本 `ctx.llm.stream` 与显式 `@group` 契约。
  3. `dispatchOfficialChat`（`text/official-dispatch.js`）在 `!route.routed && route.group` 时向 `completeTextViaChat` 透传 `group`；`executePinnedTextLane`（`text/pinned-lane.js`）的未列白名单官方分支在无内联 `@group` 时同样解析 `resolveSnapshotDefaultGroup`；`registerTextCompleteRoutes`（`text/http.js`）的直连回退分支单次读取快照并同步透传 `group`。
  4. `completeTextViaChat`（`text/chat.js`）无条件清除 `extraHeaders` 中大小写不敏感的旧 `x-omnimux-group` 头（保证 BYOK 绝不泄漏），仅在非 `byok` 范围下写入 `X-Omnimux-Group` 请求头并保持请求体 `model` 为裸模型名；在 `.trim()` 之前拦截含 CR/LF 及控制字符（`[\r\n\x00-\x1f\x7f]`）的非法值，且拒绝同时传入 `group` 与带 `@group` 的 `candidates`。

## 证伪方式

- 在隔离环境中只将 6 个产品源文件临时撤回至基准提交 `449df7fc48ae6a23e2b8634ac2774d7c7096b414`，重跑 `plugins/plugins/omnimux/src/text/default-group-routing.test.js`，确认 5 条业务断言全部失败；恢复后同一命令 5/5 通过。
- 使用隔离 `DSH_HOME` 运行全部文本、渠道分组、故障切换与 `omnimux-video` 理解层回归单测，以及 `verify:model-contracts`、`catalog:snapshot:check`、`verify:tools` 与 `prepush:check`。

## 回归验证

### 文本与视频理解官方默认分组透传

- 输入范围：含非 `default` 默认分组（如 `gemini-4-multimodal`、`gemini-4-pool`、`gemini-4-argon-multimodal`）的网关实时与变异快照；覆盖 `gemini-4-hydrogen` 显式传入、缺省跟随快照默认、`toolModel` 锁定、未列白名单官方锁定模型、`/omnimux/text/complete` 直连回退、无显式快照时单次读取解析器、`default_group` 非首位/缺失/空串/下线/旧快照五种状态、fetch 级无头验证、显式 `@group` 三路径覆盖、大小写冲突旧头覆盖、BYOK `extraHeaders` 隔离、首尾/内嵌控制字符注入与 `group`/`@group` 冲突。
- 性质：无显式路由意图且网关快照发布有效默认分组时，官方 `/v1/chat/completions` 请求必须保持裸 `body.model` 并携带 `X-Omnimux-Group: <defaultGroup>`（覆盖大小写冲突旧头）；默认分组缺失/空串/无效时不臆造分组且 fetch 不发该头；显式 `@group` 优先且不附带 `X-Omnimux-Group`；BYOK 请求永不携带 `X-Omnimux-Group`（含 `extraHeaders`）；控制字符与 `group`/`@group` 冲突显式报错且不发出请求；`resolveTextRoute` 缺省快照仅读取解析器一次。
- 属性用例：`plugins/plugins/omnimux/src/text/default-group-routing.test.js`
- 撤回后失败：在内存暂存并撤回 `channel-groups.js`、`text/catalog.js`、`text/official-dispatch.js`、`text/pinned-lane.js`、`text/http.js`、`text/chat.js` 至基准提交 `449df7fc48ae6a23e2b8634ac2774d7c7096b414` 后运行 `node --test plugins/plugins/omnimux/src/text/default-group-routing.test.js`，结果 `REVERT_RC=1`（0 通过 / 5 失败，5 条用例全部命中业务断言失败）。
- 恢复后通过：恢复上述 6 个源文件后重跑同一命令，结果 `RESTORE_RC=0`（5/5 通过，0 失败）；隔离 `DSH_HOME` 下文本、渠道与视频理解回归共 323/323 通过，0 失败、0 跳过。
- 兄弟路径排查：已检索全仓 `completeTextViaChat` 全部 5 处生产调用点（官方 3 处：`official-dispatch.js:199`、`pinned-lane.js:355`、`http.js:118`；BYOK/第三方 2 处：`execute.js:396`、`pinned-lane.js:461`）与 `resolveTextRoute` 全部 2 处生产调用点（`execute.js:344`、`pinned-lane.js:262`），确认官方路径均已覆盖且两条 BYOK 路径隔离不发 `X-Omnimux-Group`；`media/route.js` 与 `reader/client.js` 已原生发送 `X-Omnimux-Group`，`official/social-data.js` 按 `specs/fix-p0-request-formats.spec.md` 维持默认无头。
