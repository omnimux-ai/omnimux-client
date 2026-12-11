# Issue #838: `omnimux-social` 目标社媒数据采集接口与 `omnimux-inspiration` 接缝接入

- **Related Issue**: #838
- **Depends on**: #597 (`omnimux-social` 10 平台本地浏览器采集引擎)

## 1. 问题根因与设计取舍

## 假设

本方案假设 `omnimux-social` 基于隔离世界 loopback CDP 的 10 平台采集器可通过非破坏性只读模式复用受管或专用 `omnimux-data-collector` 浏览器环境，在不触发人机校验且不污染账号分析存储的前提下稳定解析外部主页资料与单帖结构化数据；同时 `omnimux-inspiration` 仅通过惰性解析 `ctx.get('omnimuxSocial')` 接入该能力，因此在 `production` 渠道停用 `omnimux-social` 或本地运行态未就绪时仍可保持平滑回退与零额度阻塞修复。

## 证伪方式

1. 若 `target-collector` 在并发采集或已有运行态浏览器上误触发 `stopProfile`、静默下载内核（`autoInstall: true`）、向 `analyticsStore` 写入外部竞品数据，或放行私网/跨平台 URL，则 `target-collector.test.js` 将直接失败。
2. 若 `omnimux-inspiration` 与真实 `omnimux-social` 以任意加载顺序注册后仍消耗云端 `socialData` 调用计数/日配额、阻塞抖音/小红书刷新，或在缺少 `omnimuxSocial` 时无法回退到 Hub/公开解析，则 `rival-social-ops.test.js` 与 `social-import.test.js` 将失败。
3. 若客户端在 `collection_source === 'omnimux-social'` 下仍展示 `left/total` 云端配额角标或将小红书锁死在「浏览器更新」，则 `rival-social-seam.e2e.test.js` 将直接证伪。

### 1.1 现状问题
1. `omnimux-inspiration`（灵感社区：账号监控与单帖导入）当前依赖执行中枢 `ctx.get('socialData')`（即云端 `omnimux_social_data`）。当云端渠道返回 `CHANNEL_UNAVAILABLE` 时，账号监控首采和刷新全部阻塞在「暂未采集成功 / 采集通道暂不可用」。
2. 云端目录仅覆盖 `tiktok`、`instagram`、`youtube`、`x`，导致 `douyin` 与 `xiaohongshu` 在账号监控中被硬阻塞为 `platform-unsupported`（仅保留手动浏览器插件更新）。
3. `omnimux-social` 已经内置基于隔离世界 loopback CDP（禁用 `Runtime.enable`）的 10 平台浏览器数据采集器（`analytics/collectors/*`），但仅对自有账号统计表服务，尚未向其他插件或 Agent 暴露面向任意外部博主主页或单帖 URL 的只读采集接口。

### 1.2 方案选型与边界
- **采纳方案**：在 `omnimux-social` 新增无状态目标采集服务 `createTargetDataCollector`，通过三面同源（`omnimuxSocial` Cordis Seam + `/omnimux/social/data/*` HTTP 路由 + `social_data_collect` Agent 工具）对外提供能力探查、外部主页采集与单帖采集；`omnimux-inspiration` 通过 `() => ctx.get?.('omnimuxSocial')` 懒解析优先走社媒运营接口，当 `omnimux-social` 未加载或处于正式发布渠道时平滑回退到 Hub `socialData` 与公开解析。
- **放弃方案 A（在 `omnimux-inspiration` 内自建 CDP/PiBrowse 调用）**：违反跨插件职责与 `verify-plugin-boundaries` 约束，且会重复维护浏览器容器、风控与平台解析代码。
- **放弃方案 B（将 `'omnimuxSocial'` 放入 `omnimux-inspiration` 的 `export const inject`）**：`omnimux-social` 在 `production` 渠道跳过注册，强依赖会导致 `omnimux-inspiration` 在正式发布版本中无法激活。

## 2. 接口契约

### 2.1 `omnimux-social` 对外接口（三面同源）
- **Cordis Seam (`ctx.get('omnimuxSocial')`)**：
  - `getDataCollectionCapabilities()`
  - `collectProfile({ platform, handle, externalId, profileUrl, accountId, limit, maxScrolls, headless, autoClose, allowAnonymousProfile })`
  - `collectPost({ platform, url, accountId, headless, autoClose, allowAnonymousProfile })`
- **HTTP 路由**：
  - `GET /omnimux/social/data/capabilities`
  - `POST /omnimux/social/data/collect-profile`
  - `POST /omnimux/social/data/collect-post`
- **Agent 工具 (`social_data_collect`)**：
  - `action`: `'capabilities' | 'collect_profile' | 'collect_post'`（只读操作，`additionalProperties: false`）。

### 2.2 载体选择、安全与非破坏性运行态约束
1. **SSRF 主机白名单**：`assertPlatformTargetUrl(platform, rawUrl)` 仅允许 `http:` / `https:`、禁止凭据与私网/环回地址，且主机名必须匹配目标平台白名单（含标准短链域名）。
2. **运行态预检不静默下载**：通过 `driver.getRuntimeStatus()` 检查，若 `sidecar.userStopped`、`!agent.installed` 或 `!core.installed`，直接返回 `{ ok: false, status: 'runtime_unavailable', reasonCode: 'social_runtime_unavailable' }`，严禁 `autoInstall: true`。仅在二进制与内核均已安装且 Sidecar 未手动停止时调用 `ensureReady({ autoInstall: false, requireCore: true })` 拉起。
3. **载体浏览器环境优先级**：显式 `accountId` → 同平台非归档且未受限/未熔断的已登录或待探测账号 → 仅创建并复用 1 个带 `'omnimux-data-collector'` 标签的专用只读采集环境（当 `allowAnonymousProfile !== false`）。同平台账号全数处于 `needs_login` / `expired` 且不可匿名采集时返回 `needs_human_auth`。
4. **单容器串行锁与非破坏性标签页**：同 `profileId` 并发请求严格串行。若容器已在运行，则通过临时 CDP 会话 `Target.createTarget` 打开独立临时标签页执行采集并在 `finally` 仅关闭该临时标签页，严禁 `stopProfile`；冷启动容器在采集完成后按 `autoClose` 关闭。
5. **只读零污染**：目标采集结果不写入 `analytics-works.json` 与 `analytics-snapshots.json`。
6. **严禁绕过人机校验**：命中登录墙、2FA 或 CAPTCHA 时诚实返回 `needs_human_auth`。

### 2.3 `omnimux-inspiration` 接入契约
- **对标账号采集 (`rival-remote.js` / `rival-accounts-service.js` / `rival-refresh.js`)**：
  - `omnimuxSocial` 就绪时，单周期仅触发 1 次 `collectProfile`（`fetchUser` 与 `fetchPosts` 共享同一次调用 Promise），`calls_used` 为 `0`，不消耗云端 50 次/日额度且跳过云端 `budget` 预留，同时保留手动刷新冷却期；自动解锁 `douyin` 与 `xiaohongshu` 标准队列刷新；`social-needs-auth` 标记为终端状态避免后台轮询撞墙。
  - 保留 `CLOUD_RIVAL_PLATFORMS = ['tiktok', 'instagram', 'youtube', 'x']` 常量契约不变。
- **单帖导入 (`index.js` `createSocialFetcher`)**：
  - 优先调用 `omnimuxSocial.collectPost`，成功且载荷有效时直接返回；失败或未就绪时依次回退 Hub `socialData`（仅受支持云端平台）与公开元数据备用解析。
- **前端最小适配**：
  - 当后端 `collection_source === 'omnimux-social'` 时，`poolQuota` 返回 `null` 隐藏云端 `left/total` 额度角标；`browserOnlyPlatform` / `browserRefreshAvailable` 读取 `configSummary.supported_platforms`；新增 `social-runtime-unavailable` / `social-needs-auth` / `social-risk-blocked` 错误映射与中英文案。

## 3. 可观察验收项
1. `omnimux-social` 已就绪且具备有效容器时，对标账号（含 TikTok、X、YouTube、Instagram、抖音、小红书）全部通过 `omnimuxSocial.collectProfile` 完成采集，云端 `socialData` 调用次数为 `0`，云端日额度不扣减。
2. 灵感单帖导入优先走 `omnimuxSocial.collectPost`；当 `omnimuxSocial` 未就绪或采集失败时平滑回退到 Hub `socialData` / 公开解析。
3. 运行态未启动、平台需登录验证、出口熔断受限三类异常均给出清晰可执行错误提示，不出现死循环重试或隐式 `CHANNEL_UNAVAILABLE` 误报。
4. 客户端在 `collection_source: 'omnimux-social'` 下不再展示云端配额角标，小红书/抖音支持正常刷新与重试。

## 旧标准变更
以下既有测试断言因本任务（Issue #838）在 `omnimux-social` 新增受控只读采集工具 `social_data_collect` 而同步更新：

- `plugins/plugins/omnimux-social/src/client/social-stage.e2e.test.js` :: `runs complete account lifecycle through HTTP routes backed by plugin apply dispatcher`
  原断言校验 `SOCIAL_TOOL_NAMES.length === 9`；因新增与 `/omnimux/social/data/*` 及 `omnimuxSocial` Seam 同源的只读采集工具 `social_data_collect`，更新为 `10` 并显式断言包含 `social_data_collect`、`omnimuxSocial` 的 3 个采集方法及 `/omnimux/social/data/*` HTTP 路由契约。

## 回归验证

### 主页采集跨代理或慢加载页面导航后未等待文档就绪

- 输入范围：经 `Page.navigate` 访问外部目标主页（`createTikTokCollector().collect`）时，初始轮询处于 `about:blank` 或 `document.readyState === 'loading'`、经 1 至多次轮询才进入 `complete` 或 `interactive`+`hasBody` 的页面生命周期，同时保持无 `readyState` 的离线夹具快速放行。
- 性质：对未出现反爬闸口的常规目标主页，采集器必须等待文档完成加载并在有界结算后读取 SSR/DOM 与网络捕获，不能在 `about:blank` 或空壳阶段提前返回 `no_analytics_payload`。
- 属性用例：`plugins/plugins/omnimux-social/src/analytics/collectors/collectors.test.js`
- 撤回后失败：运行 `node --test --test-name-pattern="(waits for|halts immediately on WAF)" plugins/plugins/omnimux-social/src/analytics/collectors/collectors.test.js`，断言 `delayedRes.ok` 为 `true` 时实际返回 `false !== true`（退出码为 1）。
- 恢复后通过：同一命令与 `node --test plugins/plugins/omnimux-social/src/analytics/collectors/collectors.test.js` 全部通过（退出码为 0）。

### 主页采集命中反爬 / WAF 挑战页未立即停机与归类

- 输入范围：主页 DOM 出现 `._wafchallengeid`、`.waforiginalreid`、`#challenge-form`、`#cf-challenge-running`、`.cf-turnstile` 等显式反爬标记或包含 `Please wait...` / `_wafchallengeid` / `SlardarWAF` / Cloudflare 验证文本的场景。
- 性质：命中人机验证或 WAF 挑战标记时必须零额外等待、零滚动并立即停机，诚实返回 `status: 'needs_human_auth'` 与 `reasonCode: 'needs_human_auth'`，绝不尝试等待绕过或误报为普通空内容失败。
- 属性用例：`plugins/plugins/omnimux-social/src/analytics/collectors/collectors.test.js`
- 撤回后失败：撤回 WAF 检测修复后执行 `node --test --test-name-pattern="halts immediately on WAF" plugins/plugins/omnimux-social/src/analytics/collectors/collectors.test.js`，`wafRes.status` 断言返回 `'failed' !== 'needs_human_auth'`（退出码为 1）。
- 恢复后通过：恢复修复后同命令与全量采集器单测全部通过（退出码为 0）。

### 单帖采集文档就绪等待与 WAF 立即停机

- 输入范围：通过 `target-collector.js` 的 `collectPost` 采集存在初始加载延迟（`about:blank` / `loading` → `complete`）的公开 YouTube 视频，以及命中 TikTok `._wafchallengeid` / `Please wait...` 反爬挑战的单帖页面。
- 性质：单帖采集兄弟路径与主页采集共享 `waitForPageNavigationReady` 与反爬检测逻辑：正常延迟页面等待加载后提取真实标题与媒体，命中 WAF/反爬标记立即返回 `needs_human_auth`。
- 属性用例：`plugins/plugins/omnimux-social/src/analytics/target-collector.test.js`
- 撤回后失败：运行 `node --test --test-name-pattern="(waits for|halts immediately on WAF)" plugins/plugins/omnimux-social/src/analytics/target-collector.test.js`，延迟就绪断言返回 `false !== true`，WAF 断言返回 `'failed' !== 'needs_human_auth'`（退出码为 1）。
- 恢复后通过：恢复修复后同命令与 `target-collector.test.js` 全部通过（退出码为 0）。

### 后台轮询结束后「已提交 N 个账号的采集」提示条残留

- 输入范围：用户触发单个或批量监控账号手动刷新并显示 `rivalAccounts.refresh.queued` 后，后台轮询（`polled: true`）从活跃采集态（`running`/`queued`）转入无活跃任务的 `idle` 或终端 `error` 状态。
- 性质：仅在 `polled === true` 且受监控范围无活跃采集任务时自动清除残留的 `rivalAccounts.refresh.queued` 提示条，同时保留点击当刻（`polled === false`）的入队反馈可见。
- 属性用例：`plugins/plugins/omnimux-inspiration/src/client/use-rival-feed-poll.test.js`
- 撤回后失败：在 `plugins/plugins/omnimux-inspiration` 下执行 `node --max-old-space-size=1024 --test-timeout=120000 --import ./scripts/deny-network.mjs --test src/client/use-rival-feed-poll.test.js`，断言 `queued banner must clear after polling ends in idle` 失败（实际仍保留 `rivalAccounts.refresh.queued` 对象）。
- 恢复后通过：恢复修复后同一命令 16/16 全部通过（`DENY-NETWORK RECEIPT: 0 outbound attempts`，退出码为 0）。
