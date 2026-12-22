# 修复 DSH 0.3.0-alpha.1 本机 CLI 主聊天目录与 volatile 配置热更新

## 背景

在 DSH `0.3.0-alpha.1` 上执行首次引导并连接本机 CLI 订阅（如 Codex CLI）时，出现两类叠加回归与一类并发竞态：

1. **主聊天目录读取失效（`503 composer-models-unavailable`）**：DSH 将 `sessionController.modelCatalog()`（RPC `session/modelCatalog`）迁移为 `modelController.catalog()`（`@deepseek-ai/dsh-api-settings-controller`，RPC `models/catalog`）。`omnimux` Host 路由与 `omnimux-browser` RPC 适配器仍调用旧入口，导致 `getComposerLlm()` 恒返回 `undefined`、主聊天连接与扩展模型目录不可用。
2. **volatile 配置更新触发整插件重启与 HMR 嵌套事务**：`cordis-plugin-loader` 的 `equalExceptVolatile()` 要求 `Config['~standard'].vendor === 'schemastery'` 才能走就地 `_commitVolatile()`。`omnimux/src/config.js` 覆盖 `Config['~standard']` 时将 `vendor` 写成 `'omnimux'`，导致每次写入 `omnimux` 设置都在 `hmr.runExclusive()` 内重启插件，叠加启动期的 3 次 `runSubscriptionReconcile()` 继承 `AsyncLocalStorage` 事务上下文，在凭据未提交前试图删除 `providers.<id>` 并触发 `HMR transactions cannot be nested`。

## 修复范围

- `plugins/plugins/omnimux/src/host/http.js`：优先解析 `modelController.catalog()`，保留旧宿主 `sessionController.modelCatalog()` 回退。
- `plugins/plugins/omnimux-browser/src/remote-host-api.ts`：保留扩展侧协议名 `session.modelCatalog`，优先调用 Host `{ namespace: 'models', method: 'catalog', args: {} }`，仅在旧宿主缺少该端点（`gateway/invocation-unavailable` 且 `no active Remote method exports this endpoint`）时回退 `{ namespace: 'session', method: 'modelCatalog', args: {} }`。
- `plugins/plugins/omnimux/src/config.js`：展开 `formSchema['~standard']`，保留 `vendor: 'schemastery'` 与 `version: 1`。
- `plugins/plugins/omnimux/src/agents/llm-route-sync.js`：使用进程内引用计数追踪激活中的 `activateSubscriptionRoute()`，`reconcileSubscriptionRoutes()` 在读取凭据前后双重检查并跳过尚未完成 `credentials.modifyRecord` 提交的 provider。
- `plugins/plugins/omnimux/src/host/model-sync-coordinator.js`：显式调用 `ctx.get?.('hmr')?.executing?.exit(fn)` 脱离活跃 HMR 事务上下文调度后台同步（避免模块在事务内加载时被快照捕获），并合并重叠的 `runSubscriptionReconcile()` 触发。
- `plugins/docs/contracts/local-agent-connection.md`：同步契约说明。

## 回归验证

### DSH 0.3.0-alpha.1 本机 CLI 主聊天目录解析

- 输入范围：`httpCtx` 分别提供 `modelController.catalog()`（配空 `sessionController: {}`）、仅旧 `sessionController.modelCatalog()`、以及两者均缺失，覆盖 `openai-codex` 已授权与 `gpt-6.3-astra` 默认模型。
- 性质：优先调用绑定 `this` 的 `modelController.catalog()`；缺失时回退 `sessionController.modelCatalog()`；两者均缺失时 fail-closed 返回 `connected: false` 与空 `liveModels`。
- 属性用例：`plugins/plugins/omnimux/src/host/http-composer-catalog.test.js`
- 撤回后失败：仅撤回 `plugins/plugins/omnimux/src/host/http.js` 运行 `node --test plugins/plugins/omnimux/src/host/http-composer-catalog.test.js`，退出码 `1`（2 pass / 1 fail），用例 `prefers modelController.catalog() when sessionController lacks modelCatalog()` 报 `AssertionError [ERR_ASSERTION]: Expected values to be strictly equal: actual: false, expected: true`。
- 恢复后通过：同一命令及 `app/scripts/omnimux-volatile-and-catalog-compat.test.mjs` 对接真实 `@deepseek-ai/dsh-api-settings-controller` `ModelController` 全部通过（退出码 `0`）。

### omnimux-browser 扩展模型目录 RPC 映射

- 输入范围：扩展发起 `session.modelCatalog` 调用，载荷为 `{}` 或 `undefined`；宿主覆盖 DSH `0.2.3-alpha.3+`（导出 `models/catalog`）、旧宿主（`models/catalog` 返回 `gateway/invocation-unavailable` / `no active Remote method exports this endpoint`，仅导出 `session/modelCatalog`），以及权限拒绝错误（`remote-access/denied`）。
- 性质：保持扩展侧方法名兼容，优先转发至 Host `{ namespace: 'models', method: 'catalog', args: {} }`；仅在旧宿主缺少 `models/catalog` 端点时回退 `session/modelCatalog`，权限或其他错误原样透传不回退。
- 属性用例：`plugins/plugins/omnimux-browser/tests/remote-host-api.spec.ts`
- 撤回后失败：仅撤回 `plugins/plugins/omnimux-browser/src/remote-host-api.ts` 运行 `corepack pnpm --filter omnimux-browser exec vitest run tests/remote-host-api.spec.ts`，退出码 `1`（18 passed / 2 failed），断言失败 `expected "vi.fn()" to be called once with arguments: [ { namespace: 'models', ... } ]` 与 `expected { ok: true, value: { accepted: true } } to deeply equal { ok: true, value: { ... } }`。
- 恢复后通过：同一命令 20/20 全部通过（退出码 `0`）。

### omnimux Config 保留 schemastery vendor 避免 volatile 更新重启插件

- 输入范围：`Config` 初始 `{ productName: 'OmniMux' }`，更新 `runtimeAgentId`、`runtimeAgentVerified`、`runtimeAgentUseCli`、`runtimeAgentSetupPending`、`runtimeAgentModel` 与 `cliCatalogSources` 等 volatile 字段。
- 性质：`Config['~standard'].vendor === 'schemastery'` 且 `version === 1`，真实 `cordis-plugin-loader` 的 `Entry.update()` 触发 `loader/volatile-update` 就地更新，`apply` 次数保持 `1`、`dispose` 次数保持 `0`。
- 属性用例：`plugins/plugins/omnimux/src/config.test.js`
- 撤回后失败：仅撤回 `plugins/plugins/omnimux/src/config.js` 运行 `node --test plugins/plugins/omnimux/src/config.test.js`，退出码 `1`（8 pass / 1 fail），报 `AssertionError [ERR_ASSERTION]: actual: 'omnimux', expected: 'schemastery'`；同时运行 `app/scripts/omnimux-volatile-and-catalog-compat.test.mjs`（真实 `cordis-plugin-loader`）退出码 `1`（1 pass / 1 fail），报 `AssertionError [ERR_ASSERTION]: volatile settings update must not re-apply omnimux (actual: 2, expected: 1)`。
- 恢复后通过：上述两项命令全部通过（`config.test.js` 9/9，`omnimux-volatile-and-catalog-compat.test.mjs` 2/2，退出码 `0`）。

### activateSubscriptionRoute 激活期间 reconcile 跳过未提交路由

- 输入范围：`providers.openai-codex` 已写入但 `credentials.modifyRecord` 尚未提交（含 `describeRecord` await 期间才开始激活的 TOCTOU 并发窗口），同时存在已失去凭据的孤儿路由 `kimi-coding`。
- 性质：激活期间及 `describeRecord` 返回后的复检阶段，`reconcileSubscriptionRoutes()` 均跳过激活中的 `openai-codex` 并仅移除孤儿 `kimi-coding`；激活结束后若凭据被外部删除，恢复清理。
- 属性用例：`plugins/plugins/omnimux/src/agents/llm-route-sync.test.js`
- 撤回后失败：仅撤回 `plugins/plugins/omnimux/src/agents/llm-route-sync.js` 运行 `node --test plugins/plugins/omnimux/src/agents/llm-route-sync.test.js`，退出码 `1`（8 pass / 2 fail），分别报 `actual: [ 'openai-codex', 'kimi-coding' ], expected: [ 'kimi-coding' ]` 与 `actual: [ 'openai-codex' ], expected: []`。
- 恢复后通过：同一命令 10/10 全部通过（退出码 `0`）。

### 后台同步显式退出 hmr.executing 并合并重叠 reconcile

- 输入范围：在 `hmr.executing.run(true, ...)` 内调用 `coordinator.start()`、触发 `llm/adapters-updated` 与 `settings/document-updated`；另以独立用例验证重叠的 `start()`、`credentials` inject 与 `configEditor` inject 触发。
- 性质：`composerSync.sync`、`cloudChatSync.syncIfPending` 与 `reconcileSubscriptions` 回调内读取到的 `hmr.executing.getStore()` 均为 `undefined`；重叠触发的 3 次 reconcile 合并为 1 次在途执行加 1 次尾随执行（总计 2 次）。
- 属性用例：`plugins/plugins/omnimux/src/host/model-sync-coordinator.test.js`
- 撤回后失败：仅撤回 `plugins/plugins/omnimux/src/host/model-sync-coordinator.js` 运行 `node --test plugins/plugins/omnimux/src/host/model-sync-coordinator.test.js`，退出码 `1`（3 pass / 2 fail），两个独立用例分别报 `composer saw store: true,true,true` 与 `overlapping triggers must coalesce behind the in-flight reconcile (actual: 3, expected: 1)`。
- 恢复后通过：同一命令 5/5 全部通过（退出码 `0`）。
