# 修复本机 CLI 导入的 OAuth 订阅授权令牌轮换后触发 AUTH 错误

## 背景与根因

当订阅路线（`openai-codex`、`anthropic`、`kimi-coding`）通过本机 CLI 授权导入（`cliCatalogSources[agentId] === 'cli'`）接入后，OmniMux 会在 `ctx.credentials` 保存一份当时的 OAuth 凭据副本。OpenAI Codex 等服务使用一次性轮换的刷新令牌；本机 CLI 在导入后再次刷新令牌时，OmniMux 仍持有旧刷新令牌，触发 HTTP 401。`dsh-llm-pi-ai` 将其归类为 `AUTH`，聊天界面统一展示为固定鉴权失败文案且隐藏上游细节。

同时存在三处同源缺口：
1. `reconcileSubscriptionRoutes()` 仅清理缺失凭据的孤儿路由，不会同步本机 CLI 更新后的凭据。
2. `connection-service.js` 的扫描与重选路径在凭据记录已存在时不会刷新凭据；对于没有 `accountId` 的 Claude 与 Kimi，双令牌同时轮换会导致 `sameCliAccount()` 判定不匹配并停用已有 CLI 路由。
3. 长运行会话缺少请求前异步同步（`llm/stream`）与每步最多一次的 `AUTH` 响应后恢复（`agent/request-finish`）。

## 假设

对于仅由本机 CLI 授权导入接管且未声明 `apiKeyEnv` 的订阅路线（`cliCatalogSources[agentId] === 'cli'`），在启动或凭据调和、设置页扫描或重选、`llm/stream` 请求前以及 `agent/request-finish` 首次 `AUTH` 失败时，通过异步只读方式读取受根边界约束的本机 CLI 凭据文件，并在 `credentials.modifyRecord` 独占锁内按账号隔离与单调新鲜度规则原子更新存储记录，即可在不降级较新已存令牌、不跨账号覆盖、不干预 `oauth` 自有路线且不阻塞宿主主线程的前提下恢复令牌轮换后的鉴权。

## 证伪方式

1. 构造本机 CLI 较新、存储较旧的同账号凭据，在撤回核心修复时断言 `shouldAdoptLocalCliGrant`、调和同步、扫描重选与运行时恢复用例分别触发 `ERR_ASSERTION` 业务断言失败；恢复修复后全部通过。
2. 构造存储较新（模拟 `pi-ai` 刚完成并发刷新）、跨账号 `accountId`、`cliCatalogSources` 为 `oauth` 或缺省、显式 `apiKeyEnv`、符号链接逃逸、超 256 KiB 文件与损坏 JSON 输入，验证全部拒绝覆盖或拒绝读取。
3. 构造连续两次 `AUTH` 失败的同一步骤与本机 CLI 凭据未变化场景，验证 `agent/request-finish` 在同一 `(turn, step)` 仅允许一次恢复重试，无凭据变化时直接放行后续流程不陷入循环。

## 修复范围

- `plugins/plugins/omnimux/src/agents/cli-credential-import.js`：抽离共享目标路径与解析函数，新增基于 `fs.promises` 的 `readLocalCliOAuthGrantAsync`（打开时启用 `O_NOFOLLOW` 与有界读取，保持符号链接根边界、常规文件与 256 KiB 限制）与纯函数 `shouldAdoptLocalCliGrant`。
- `plugins/plugins/omnimux/src/agents/llm-route-sync.js`：新增 `isCliOwnedSubscriptionRoute`、`syncLocalCliGrant`（在 `credentials.modifyRecord` 锁内二次核验归属、激活状态、最新 CLI 凭据与新鲜度，区分 `stored-fresher` 避免误停用），并在 `reconcileSubscriptionRoutes` 中通过共享同步入口为 CLI 接管路由主动同步较新凭据。
- `plugins/plugins/omnimux/src/agents/connection-service.js`：在 `withAuthAndSubscription` 与 `selectAgent` 判定 `sameCliAccount` 之前以实时读取闭包同步较新本机 CLI 凭据；当无 `accountId` 的 Claude/Kimi 已存凭据较新或扫描期间发生轮换时保留路由不误停用。
- `plugins/plugins/omnimux/src/host/model-sync-coordinator.js`：接入按品牌单飞的 `runCliGrantSync`（与调和路径共用单飞），在 `llm/stream` 请求前异步预同步并记录会话派发修订号，在 `agent/request-finish` 对首次 `AUTH` 失败（含并发会话已推进凭据修订号的场景；作用域缺失 fail-closed，途中卸载则委托 `next()`）执行单次恢复重试。

## 回归验证

### shouldAdoptLocalCliGrant 单调新鲜度与账号隔离

- 输入范围：覆盖过期旧令牌与较新令牌（含均已过期但 CLI 更晚刷新）、存储较新令牌、`forceOnAuthFailure` 开关、跨账号 `accountId`、同过期时间轮换、缺失过期时间、无 `accountId` 的 Claude/Kimi、不完整历史 mock 记录，以及固定种子 `20261228` 的 200 组确定性随机输入。
- 性质：仅对完整 OAuth 凭据在同账号且满足单调新鲜度规则时采纳较新 CLI 凭据，绝不降级较新已存凭据或跨账号覆盖。
- 属性用例：`plugins/plugins/omnimux/src/agents/cli-credential-import.test.js`
- 撤回后失败：仅撤回 `shouldAdoptLocalCliGrant` 核心逻辑使之恒返回 `false`，运行 `node --test plugins/plugins/omnimux/src/agents/cli-credential-import.test.js`，退出码 `1`（13 pass / 1 fail），用例 `enforces freshness, non-downgrade, account isolation, and complete oauth shape across deterministic cases` 触发 `AssertionError [ERR_ASSERTION]`。
- 恢复后通过：恢复修复后同一命令退出码 `0`（14 pass / 0 fail）。

### reconcileSubscriptionRoutes 与 syncLocalCliGrant 锁内防降级

- 输入范围：CLI 接管的 Codex、Claude、Kimi 过期凭据；对照 `oauth` 归属、未设置来源、显式 `apiKeyEnv`、跨账号、激活进行中以及等待 `credentials.modifyRecord` 锁期间存储凭据被 `pi-ai` 并发刷新的场景。
- 性质：调和期间自动同步三品牌较新 CLI 凭据；对非 CLI 归属、显式密钥、跨账号及激活中路线保持零写入；锁内复检保留 `pi-ai` 并发刷新出的较新凭据。
- 属性用例：`plugins/plugins/omnimux/src/agents/llm-route-sync.test.js`
- 撤回后失败：撤回 `reconcileSubscriptionRoutes` 中的 `syncLocalCliGrant` 调用及锁内采纳分支，运行 `node --test plugins/plugins/omnimux/src/agents/llm-route-sync.test.js`，退出码 `1`（12 pass / 1 fail），用例 `syncs fresher CLI grants for codex, claude, and kimi during reconcile while preserving non-CLI routes` 触发 `AssertionError [ERR_ASSERTION]`。
- 恢复后通过：恢复修复后同一命令退出码 `0`（13 pass / 0 fail）。

### 设置扫描与重选路径同步 Codex 与轮换后的 Claude/Kimi

- 输入范围：`GET /omnimux/agents`（默认及 `?refresh=1`）与 `POST /omnimux/agents/select`，涵盖 Codex 过期更新、Claude/Kimi 双令牌轮换、跨账号 CLI 凭据与 `oauth` 自有路由。
- 性质：扫描与重选前同步较新本机 CLI 凭据并保持 CLI 路由激活，忽略跨账号凭据且不改动 `oauth` 路由。
- 属性用例：`plugins/plugins/omnimux/src/agents/http.test.js`
- 撤回后失败：撤回 `connection-service.js` 中两处 `syncLocalCliGrant` 调用，运行 `node --test plugins/plugins/omnimux/src/agents/http.test.js`，退出码 `1`（69 pass / 1 fail），用例 `GET /omnimux/agents and POST /omnimux/agents/select sync stale Codex and rotated Claude/Kimi CLI grants without dropping CLI-owned routes` 触发 `AssertionError [ERR_ASSERTION]`。
- 恢复后通过：恢复修复后同一命令退出码 `0`（70 pass / 0 fail）。

### llm/stream 预同步与 agent/request-finish 单次 AUTH 恢复

- 输入范围：临时 `CODEX_HOME/auth.json` 与过期存储凭据、并发 `llm/stream` 请求、非 CLI 路由、`oauth` 路由、同一步骤连续两次 `AUTH` 失败与 CLI 凭据未变化的下一步骤。
- 性质：请求前通过单飞异步同步更新凭据避免触发过期刷新；`agent/request-finish` 对同一 `(turn, step)` 仅在凭据实际更新时返回 `{ kind: 'retry' }` 一次，重复失败或未更新时放行后续流程；作用域缺失时 fail-closed 不重试。
- 属性用例：`plugins/plugins/omnimux/src/host/model-sync-coordinator.test.js`
- 撤回后失败：绕过 `llm/stream` 预同步判断及 `agent/request-finish` 重试返回，运行 `node --test --test-name-pattern "recovers (once per|an expired stored Codex grant)" plugins/plugins/omnimux/src/host/model-sync-coordinator.test.js`，退出码 `1`（0 pass / 2 fail），两条用例均触发 `AssertionError [ERR_ASSERTION]`。
- 恢复后通过：恢复修复后运行 `node --test plugins/plugins/omnimux/src/host/model-sync-coordinator.test.js` 退出码 `0`（9 pass / 0 fail）。
