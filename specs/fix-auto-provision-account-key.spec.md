# 修复 0 密钥新账号登录后未自动创建默认网关密钥与 Hub 官方 `sk-` 链路断链

关联工单：#1095

## 背景与根因

新注册的 OmniMux 账号（0 把既有网关 API 密钥）通过设备码登录桌面端后，使用选品发现等依赖官方 `sk-` 网关密钥的能力时直接提示 `set OMNIMUX_API_KEY or OMNIMUX_TOKEN`。排查确认存在四处叠加问题：

1. **客户端 Hub `sk-` 消费链路分裂**：`officialClient`（覆盖 `socialData`、社媒抓取、灵感分享）、`mountReader`、`mountDecisions` 及媒体生成（`media/route.js`、`stt`、`collect`）只读显式 `OMNIMUX_API_KEY` / `OMNIMUX_TOKEN`，未回退使用已登录账号的托管 `sk-` 密钥。
2. **0 密钥新账号未自动补建默认密钥**：设备码签发的 PAT 已携带 `api_key:read`、`api_key:reveal`、`api_key:write` 权限，但 `resolveChatKey()` 原先对 `rawRows.length === 0` 与「已有密钥但全部停用/过期/耗尽」不作区分，一律返回 `no-usable-key`。
3. **`credentials` 延迟注入竞态**：`omnimux` 的根 `inject` 未包含 `credentials`，`model-sync-coordinator.js` 未等待 `credentials` 就绪即触发 `runCloudChatSync`，导致冷启动阶段反复打印 `resolveChatKey stored key read failed: official-credential-unavailable`。
4. **选品榜单未把缺密钥作为终态错误**：`omnimux-tiktok-selection` 的 `TERMINAL_SOCIAL_ERROR_CODES` 未包含 `omnimux-unconfigured` / `official-credential-required`，导致单次缺密钥连续发起 3 次失败请求并透传英文 `set OMNIMUX_API_KEY or OMNIMUX_TOKEN`。

## 调研与决策依据

- **网关契约核实**：`omnimux-gateway` 的 `POST /api/user/device/token` 签发的设备码 PAT 已包含 `api_key:read`、`api_key:reveal`、`api_key:write`；`POST /api/token/` 接受 `{ name, expired_time, remain_quota, unlimited_quota, model_limits_enabled, model_limits, group }` 并返回 `{ success: true, message: "" }`（不含新建 ID 或密钥），因此客户端创建后必须重查 `GET /api/token/?p=1&page_size=100` 再通过 `POST /api/token/:id/key` 揭示并绑定。
- **跨仓配合**：`omnimux-gateway` 同步实施服务端事务化默认密钥创建（设备码登录及密码/OAuth/微信注册统一复用 `EnsureDefaultGatewayToken*`，`GENERATE_DEFAULT_TOKEN` 默认 `true`），两端严格遵守同一不变量——**仅当账号当前密钥数为 0 时自动创建；已有任何停用/过期/耗尽密钥时绝不重建**。
- **替代与修订关系**：本 spec 细化并替代 `specs/fix-omnimux-cloud-chat-models.spec.md` 中 `AC-6` 对「0 密钥新账号」子场景的不创建约束；对已有密钥但全部停用/过期/耗尽的账号仍维持 `AC-6` 的不自动重建语义。

## 方案与安全边界

1. **显式凭据最高优先级**：环境变量或本地凭据中的显式 `OMNIMUX_API_KEY` / `OMNIMUX_TOKEN` 始终优先，不触发 `/api/token/` 请求，登录/登出不覆盖不删除。
2. **严格 0 密钥自动补建边界**：
   - `official/client.js` 的 `withPatRaw` 补齐可选 JSON `body` 支持（自动附带 `content-type: application/json`）。
   - `auth/model-key.js` 在 `resolveChatKey()` 中仅当 `rawRows.length === 0 && options.autoCreate !== false` 时，通过 `exclusive(...)` 串行锁重检账号与最新列表后调用一次 `POST /api/token/`（名称 `OmniMux Desktop`、`expired_time: -1`、`unlimited_quota: true`），随后退出 `exclusive`（避免与 `selectWithKey` 非重入锁死锁）再揭示并绑定。
   - HTTP `400` / `403` / `409`（非账号变更，如旧 PAT 缺 `api_key:write` 或 `MaxUserTokens = 0`）优雅降级为 `no-usable-key` 并抑制重复扫描；不会把 `403` 误判为已登出。
   - 只要 `rawRows.length > 0`（即使全部停用、过期或额度耗尽），绝不调用 `POST /api/token/`。
3. **官方源校验与统一 `sk-` 接线**：
   - `host/model-sync-coordinator.js` 新增 `ctx.inject(['credentials'], ...)` 延迟绑定并对外暴露 `getCredentials`，在 `credentials` 就绪前跳过启动与事件驱动的 `runCloudChatSync`。
   - `host/apply.js` 升级 `resolveOfficialApiKey(options)`：先查显式密钥；对目标地址（优先 `options.baseUrl`，缺省回退 `env.OMNIMUX_BASE_URL`）校验其 `origin` 必须属于当前 `siteBaseUrl` 或官方默认网关 `origin`（否则返回 `undefined`，防止账号托管密钥发往自定义非官方地址）；随后探测本地 `modelKeys.resolveChatKey({ autoSelect: false })`，未绑定则触发串行 `runCloudChatSync({ mode: 'pending' })` 并重探（即使对话 `route-absent` 也能取回已保存的账号密钥）；`no-usable-key` 抛出 `OmnimuxError('official-credential-required', ..., { status: 409 })`。移除会绕过 origin 校验与掩盖 `unavailable` 状态的 `modelKeys.resolve` 回退包装。
   - `official/client.js`（`withSk` / `withSkSite`）、`official/inspiration-share.js`（`siteBaseUrl`）、`reader/client.js`、`decisions/client.js` 与 `tweet-writer/client.js` 均向 `resolveApiKey` 显式传入目标 `baseUrl`；`media/route.js`（传入 `{ env, baseUrl: route.baseUrl }` 且仍严格校验 `isUsableKey` 拒绝 PAT）、`media/mount.js`、`media/stt-mount.js`、`media/collect.js`、`media/stt.js`、`host/http-wiring.js` 与 `textComplete` / `tweetWriter` 全部复用同一解析链路。未传入 `resolveOfficialApiKey` 时保持 `resolveMediaAuth` 既有双轨契约不变。
4. **选品发现终态错误收敛**：`omnimux-tiktok-selection/src/product-query-cache.js` 与 `datasource.js` 将 `omnimux-unconfigured` 与 `official-credential-required` 纳入 `TERMINAL_SOCIAL_ERROR_CODES` 并映射为 `SelectionError('needs-omnimux', ...)`，输出可读中文提示，首次失败即止损。

## 验收标准

- **AC-1 0 密钥新账号自动创建与并发幂等**：0 密钥已登录账号触发 `resolveChatKey()` 或 `socialData` / `media` 调用时，仅发起 1 次 `POST /api/token/`（`OmniMux Desktop`、`unlimited_quota: true`、`expired_time: -1`），随后重查列表、揭示并绑定账号级密钥。
- **AC-2 旧密钥禁用/过期/耗尽绝不重建**：账号存在任意不可用密钥（`status !== 1`、过期或耗尽）时，发起 0 次 `POST /api/token/`，抛出/返回 `official-credential-required` / `no-usable-key`。
- **AC-3 显式密钥优先与非官方源隔离**：显式 `OMNIMUX_API_KEY` / `OMNIMUX_TOKEN` 覆盖账号托管密钥；非官方 `baseUrl` 绝不收到账号托管密钥。
- **AC-4 延迟 `credentials` 注入无竞态**：`credentials` 在 `apply()` 之后挂载时，不产生启动期 `official-credential-unavailable` 警告，挂载后自动触发同步。
- **AC-5 选品发现终态错误止损**：`omnimux-unconfigured` 与 `official-credential-required` 在榜单查询中仅调用 1 次 `socialData.fetch` 并返回中文可执行提示，不透传 `set OMNIMUX_API_KEY or OMNIMUX_TOKEN`。

## 兄弟路径排查与覆盖边界

- 已排查并统一接入：`officialClient`（`socialData` / `youtube` / `tiktok` / `instagram` / `x` / `inspirationShare`）、`mountReader`、`mountDecisions`、`mountMedia`（image/video/audio）、`mountSpeechToText`、`registerDirectMediaRoutes`、`media/collect.js`、`media/stt.js`、`textComplete`、`tweetWriter`。
- 保持不变：`resolveExplicitOfficialApiKey` 与不带 `resolveOfficialApiKey` 回调时的默认 `resolveMediaAuth` 行为（保障 `route.test.js`、`auth-generation-3054.test.js` 契约不漂移）。
- 覆盖边界：本仓验证使用隔离 `HOME`/`DSH_HOME` 与模拟网关 fetch；真实生产网关联动与正式版端到端运行需配合 `omnimux-gateway` 配套 PR 合入部署后实测。

## 回归验证

### 0 密钥自动创建、并发幂等与旧密钥不重建

- 输入范围：0 密钥账号（含并发调用与 `POST /api/token/` 返回 403）、全部禁用/过期/耗尽的既有密钥账号、显式 `OMNIMUX_API_KEY`。
- 性质：0 密钥账号并发同步仅发出 1 次 `POST /api/token/` 并绑定可用 `sk-` 密钥；存在任意不可用旧密钥时发出 0 次 `POST /api/token/`；403 降级为 `no-usable-key` 且不重复扫描。
- 属性用例：`plugins/plugins/omnimux/src/auth/cloud-chat-sync.test.js`
- 撤回后失败：通过 `git apply -R` 暂时撤回 `model-key.js`、`apply.js` 与 `product-query-cache.js` 核心改动后，在隔离 `HOME`/`DSH_HOME` 执行 `env -u OMNIMUX_API_KEY -u OMNIMUX_TOKEN node --test plugins/plugins/omnimux/src/auth/cloud-chat-sync.test.js plugins/plugins/omnimux/src/host/apply.test.js plugins/plugins/omnimux-tiktok-selection/src/store-and-datasource.test.js`，退出码 `1`（`38/41` 通过、`3` 失败）：`auto-provisions exactly one default key for 0-key accounts...` 断言 `createCalls` 为 `0 !== 1`。
- 恢复后通过：恢复补丁后执行同一隔离命令，退出码 `0`（`41/41` 全部通过）。

### 延迟 `credentials` 注入、Hub 官方链路接线与非官方源隔离

- 输入范围：`apply()` 时 `credentials` 为 `undefined` 随后通过 `ctx.inject(['credentials'], ...)` 挂载、0 密钥账号、`socialData` / `imageGenerate` / `speechToText` / `pageFetch` / `decisions` / `tweetWriter`、显式 `OMNIMUX_API_KEY` 覆盖、非官方 `media.providers.omnimux.baseUrl` 与 `OMNIMUX_BASE_URL`（`https://foreign.invalid/v1`）、全禁用密钥。
- 性质：挂载前无 `official-credential-unavailable` 警告且无提前建 key；挂载后自动建 key 并在官方 origin 发送 `Bearer sk-...`（绝不发送 PAT），非官方 origin（含 `OMNIMUX_BASE_URL`）拒绝且发出 0 次请求；显式密钥优先；全禁用密钥拒绝并抛出 `official-credential-required`（0 次建 key）。
- 属性用例：`plugins/plugins/omnimux/src/host/apply.test.js`
- 撤回后失败：同上 `git apply -R` 撤回后，`waits for delayed credentials injection and routes officialClient socialData/reader/decisions/media through auto-provisioned account key` 断言 `0 !== 1` 失败。
- 恢复后通过：恢复补丁后同一隔离命令退出码 `0`（`41/41` 通过）。

### 选品发现榜单终态错误止损与中文提示

- 输入范围：`socialData.fetch` 抛出 `omnimux-unconfigured`（原英文 `set OMNIMUX_API_KEY or OMNIMUX_TOKEN`）与 `official-credential-required`。
- 性质：`queryRank` 在第 1 次失败即抛 `SelectionError('needs-omnimux', ...)` 并返回中文可执行提示，不再继续重试其余默认类目词。
- 属性用例：`plugins/plugins/omnimux-tiktok-selection/src/store-and-datasource.test.js`
- 撤回后失败：同上 `git apply -R` 撤回后，`stops on first rank query for omnimux-unconfigured and official-credential-required with Chinese actionable messages` 捕获 `SelectionError: set OMNIMUX_API_KEY or OMNIMUX_TOKEN` 校验失败。
- 恢复后通过：恢复补丁后同一隔离命令退出码 `0`（`41/41` 通过）。
