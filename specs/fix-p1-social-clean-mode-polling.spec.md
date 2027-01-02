# Fix P1 `omnimux-social` Clean Mode Analytics Label & Lazy Official Account Polling

- Issues: `omnimux-ai/omnimux-client#1879`, `omnimux-ai/omnimux-client#1880`
- Scope: `plugins/plugins/omnimux-social/`, `app/dsh-desktop-next/e2e/golden/workbench-active-paths.spec.ts`, `app/dsh-desktop-next/e2e/golden/internal-plugin-records.spec.ts`, `app/dsh-desktop-next/e2e/support/scripted-gateway.ts`

## 假设

1. 将简洁模式中文分析页签 `zh.ttTitleNavAnalytics` 从 `'数据分析'` 对齐为契约值 `'增长复盘'`（与 `zh.tabAnalytics`、`en.ttTitleNavAnalytics`、`en.tabAnalytics`、`README.md` 及 `social-stage.e2e.test.js` 保持一致），同时在显式配置超长假 `agentPath` 用于本地矩阵运行态诊断的 `workbench-active-paths.spec.ts` 中显式设置 `localMatrixEnabled: true`，可在不弱化任何断言的前提下恢复简洁模式文案一致性与 Golden 用例通过。
2. 将 `accountActions.listAccounts(filter)` 改为默认仅查本地账号（仅在 `includeOfficial` 为真或 `runtimeKind === 'official_api'` 时查询官方通道），在 `officialService.listAccounts()` 中加入平台/渠道短路过滤、并发 in-flight 去重、可选短 TTL 缓存（5 秒，仅用于展示读取，变更与权限校验路径强制绕过缓存），在 `dispatcher.getOverview()` 与 `useSocialData()` 中仅在 Clean Mode 或打开 `accounts` 页签时触发官方账号拉取，并在发布编排的 `loadRuntimeContext` / `loadCombinedAccounts` / `publishNow` / `runPreflight` / `injectDraft` 中跳过非 TikTok 或纯本地账号的官方账号查询，可将激活与重启阶段请求降至 0 次、无参数 `GET /omnimux/social/accounts` 降至 0 次、打开 Clean Mode 社媒页签及创建本地 `x` 草稿降至最多 1 次，同时保留网页端已绑定 TikTok 账号在打开 Clean Mode 工作台时可见的产品体验。
3. 在 `app/dsh-desktop-next/e2e/support/scripted-gateway.ts` 补齐需要 Bearer 鉴权的 `GET /api/social/v1/accounts` 空列表路由（与现有 `/api/inspiration/v1/inspirations` 语义一致），配合严格的请求计数断言（激活 0 次、Clean Mode 打开 `<= 1` 次、重启与无参数读取增量 0 次、Matrix Mode 直接打开分析页签 0 次），既不掩盖多余轮询也能真实覆盖 Clean Mode 官方账号发现契约。

## 证伪方式

1. 若简洁模式下中文页签仍渲染 `'数据分析'`，或 `ttTitleNavAnalytics` 与 `tabAnalytics` 双语键不一致或包含中点 `·`，则 F-06 假设被证伪。
2. 若默认 `listAccounts()`、`platform: 'x'` / `runtimeKind: 'browser'` / `runtimeKind: 'device'` 筛选、`localMatrixEnabled: true` 概览读取、非 TikTok 纯本地草稿创建或重启后无参数 `GET /omnimux/social/accounts` 触发了任何 `GET /api/social/v1/accounts` 请求，或 Clean Mode 打开社媒页签触发超过 1 次请求，或授权开关/断开授权未失效缓存，则 F-07 假设被证伪。
3. 可执行验证命令：
   - `node --test plugins/plugins/omnimux-social/src/client/official-tiktok-api.e2e.test.js`
   - `node --test plugins/plugins/omnimux-social/src/official/official-tiktok.test.js`
   - `corepack pnpm --dir plugins --filter omnimux-social test`
   - `OMNIMUX_E2E_BACKGROUND=hidden corepack yarn e2e:golden e2e/golden/workbench-active-paths.spec.ts`
   - `OMNIMUX_E2E_BACKGROUND=hidden corepack yarn e2e:golden e2e/golden/internal-plugin-records.spec.ts`

## 回归验证

### F-06 简洁模式分析页签标题一致性

- 输入范围：`omnimux-social` 简洁模式与矩阵模式中英文一级导航文案（`ttTitleNavPublish`、`ttTitleNavAccounts`、`ttTitleNavAnalytics`、`tabPublish`、`tabAccounts`、`tabAnalytics`）及全新安装 Clean Mode 渲染的 `SocialStage`。
- 性质：`zh.ttTitleNavAnalytics` 恒等于 `zh.tabAnalytics`（`'增长复盘'`），`en.ttTitleNavAnalytics` 恒等于 `en.tabAnalytics`（`'Analytics'`），所有导航标签不含中点 `·`，且中文 Clean Mode 渲染出 `['内容发布', '账号管理', '增长复盘']` 页签，挂载期间官方账号请求至多 1 次。
- 属性用例：`plugins/plugins/omnimux-social/src/client/official-tiktok-api.e2e.test.js`
- 撤回后失败：内存暂存撤回 `plugins/plugins/omnimux-social/src/client/locales.js` 的 `ttTitleNavAnalytics: '增长复盘'` 为 `'数据分析'` 后运行 `node --test plugins/plugins/omnimux-social/src/client/official-tiktok-api.e2e.test.js`，断言失败（`AssertionError [ERR_ASSERTION]: '数据分析' !== '增长复盘'`），退出码为 1。
- 恢复后通过：恢复修复后同一命令 3/3 全部通过，退出码为 0。

### F-07 官方账号按需懒加载、短路过滤与并发去重

- 输入范围：`createOfficialSocialService`（`platform: 'x'`、`runtimeKind: 'browser'|'device'` 排除过滤、并发 `listAccounts`、TTL 缓存 hit、`forceRefresh: true`、`setAgentUsable`/`disconnectAccount` 缓存失效、瞬时错误不缓存）、`createSocialDispatcher`（无参数 `listAccounts()`、`includeOfficial: true`、`runtimeKind: 'official_api'`、`localMatrixEnabled: false|true` 的 `getOverview()`、`refreshOfficialAccounts()`）及 `createPublishOrchestrator`（`platform: 'x'` 纯本地草稿 `createDraft` 与 `deleteRecord`）。
- 性质：默认 `listAccounts()`、排除过滤、Matrix Mode `getOverview()` 及非 TikTok 纯本地发布草稿/删除均触发 0 次官方 `seam.listAccounts` 调用；Clean Mode `getOverview()` 与随后 `listAccounts({ includeOfficial: true })` 共享同 1 次官方请求；并发读取合并为 1 次 in-flight 请求；变更操作立即失效缓存；瞬时错误不被缓存。
- 属性用例：`plugins/plugins/omnimux-social/src/official/official-tiktok.test.js`
- 撤回后失败：内存暂存撤回 `plugins/plugins/omnimux-social/src/accounts/account-actions.js` 中的 `wantsOfficial &&` 门控后运行 `node --test plugins/plugins/omnimux-social/src/official/official-tiktok.test.js`，断言失败（`AssertionError [ERR_ASSERTION]: actual: 1, expected: 0`），退出码为 1。
- 恢复后通过：恢复修复后同一命令 6/6 全部通过，退出码为 0。

## 兄弟路径排查

- `plugins/plugins/omnimux-social/src/accounts/account-actions.js`：`listAccounts` 改为默认仅本地，仅 `includeOfficial` 或 `runtimeKind === 'official_api'` 且平台未排除 TikTok 时拉取官方账号；`getAccount` 与 `manageAccount` 的显式官方账号操作保持实时校验。
- `plugins/plugins/omnimux-social/src/publish/orchestrator-runtime.js`、`orchestrator.js`、`preflight-inject.js`、`submit-execution.js`：统一按目标平台与官方账号 ID 跳过非 TikTok 或纯本地账号的官方 `listAccounts` 查询；涉及官方任务时保持实时拉取与 Agent 权限 Fail-Closed。
- `plugins/plugins/omnimux-social/src/dispatcher.js`：`getOverview()` 先判定 `localMatrixEnabled`，仅 Clean Mode 拉取官方账号，Matrix Mode 仅读已缓存登录态不发网络请求；`refreshOfficialAccounts()` 显式传 `forceRefresh: true`。
- `plugins/plugins/omnimux-social/src/client/use-social.js` 与 `SocialStage.jsx`：先取 `overview` 再决定是否带 `includeOfficial: true` 拉取账号列表，Matrix Mode 切换至 `accounts` 页签时按需补拉官方账号。
