# Spec: 社媒运营多路数据采集与 30 分钟常驻会话池

## 1. 背景与目标

`omnimux-social` 同时承担「社媒运营 → 数据分析（`立即采集`）」与跨插件 `omnimuxSocial` 接口向「灵感社区（`账号监控` / `单帖导入`）」供数职责。原有实现存在两项明显体验与架构短板：

1. 所有平台请求均强制走完整冷启动指纹浏览器流程（`autoClose: true`），即便是公开可直连抓取的 YouTube 页面也会先拉起浏览器；
2. 每次采集完成后立刻销毁隔离浏览器容器，导致高频连续操作（连续点击「立即采集」或依次采集多条账号/帖文）每次都承受冷启动延迟与反复弹窗风险。

本规格定义 OmniMux 纯原创 Node.js + loopback 隔离世界 CDP 分层采集架构，不引入第三方逆向签名逻辑或外部 Python 运行时依赖，同时覆盖 `omnimux-social` 与 `omnimux-inspiration` 全链路。

## 2. 架构设计

### 2.1 Transport Capability Matrix & Direct HTTP 层 (`transport-matrix.js`, `direct-http.js`)

- 以 `TRANSPORT_SPECS` 为唯一能力真源，按 `(platform, operation)` 定义 `api` / `hybrid` / `browser` / `unavailable` 有效模式：
  - **YouTube (`target_profile` / `target_post`)**：内置 `hybrid` 模式，优先执行纯 Node HTTPS `direct_http` 适配器，基于严格主机白名单（`youtube.com` / `youtu.be`）、Redirect 目标域名校验（识别 `accounts.google.com` / `consent.google.com` / `/signin` 跳转返回 `needs_human_auth`）、6 MiB 流式响应上限与平衡括号 JSON 提取器直接解析 `ytInitialData` / `ytInitialPlayerResponse`（含现代 `pageHeaderRenderer` 与 `lockupViewModel` 结构）。
  - **严格失败分流 (`shouldFallbackToBrowser`)**：仅在兼容层解析失败（网络超时、结构改版）且配置为 `hybrid` 时降级到浏览器；遇到 `needs_human_auth`、`skipped_risk`、`risk-blocked`、`circuit-open`、`invalid-input`、`insecure-endpoint` 时立即阻断返回，禁止以弹窗回退覆盖鉴权或风控状态。
  - **扩展接入缝（`register(platform, adapter)`）**：支持未来挂载合规官方/外部直连适配器而无需更改调度器。

### 2.2 30 分钟后台常驻会话池 (`resident-session-pool.js`, `cdp-session.js`)

- **背景窗口静默策略实证锁定**：在 macOS PiBrowse 实测验证 `Browser.setWindowBounds({ windowState: 'minimized' })` 后 `document.visibilityState` 仍保持 `'visible'` 且 X / YouTube 完整渲染，不触发后台节流；默认 `auto` 策略锁定为 `'minimized'`，并在任务执行期启用短期巡检守卫（`startBackgroundWindowGuard`），防止页面脚本或窗口状态变化将后台窗口拉回前台。
- **跨管线统一串行锁与任务标签页隔离**：按 `profileId` 提供单一 FIFO 锁；命中池内暖会话时优先复用既有 `about:blank` 任务标签页（标记 `window.name = 'omx-social-task:<profileId>'`），采集结束后将任务标签页导航回 `about:blank` 释放 DOM/视频内存并维持窗口最小化。
- **用户前景窗口零干扰与交互接管**：若发现环境在进池前已由用户手动开启，标记为非池持有（`ownedByPool: false`），绝不最小化、不改名现有用户标签页、退出时不停止该环境；当用户在采集期间通过 UI 手动启动同一环境（`launchInteractiveWindow`），立即调用 `detachUserInteractive(profileId)` 停止守卫、释放池持有权并前置窗口（`bringToFront` / `focusProfile`）。
- **生命周期治理**：
  - 默认 `residentSessions: true`、`sessionIdleSeconds: 1800`（支持 `5/15/30/60 分钟` 配置及显式 `autoClose: true` 跳过常驻）、`maxLiveProfiles: 4`（按最近使用时间 LRU 淘汰）；
  - 绑定代理出口签名（`computeProxySignature`，脱敏无凭据）变化时先停旧实例再重启；
  - Sidecar 停止/重启、账号删环境及插件卸载（`ctx.effect`）严格在 `driver.dispose()` 之前清池停进程；
  - 在「社媒运营 → 运行环境」提供「会话常驻」开关、「保活时长」下拉框、`常驻 X / 4` 计数徽标及「释放会话」按钮，并开放 `/runtime/sessions`、`/runtime/sessions/release` 与 `/data/transport-matrix` 接口及 `social_runtime_manage(release_sessions)`、`social_data_collect(transport_matrix)` Agent 工具。

## 3. 已验证结果

- `cdp-session.test.js`、`resident-session-pool.test.js`、`transport-matrix.test.js` 覆盖窗口守卫、交互接管防误杀、冷启 CDP 失败防泄漏、LRU 淘汰、代理变更重建、30 分钟空闲淘汰与 YouTube `direct_http` 现代节点解析。
- `collectors.test.js`、`analytics-store-aggregator.test.js`、`target-collector.test.js` 与 `dispatcher.test.js` 覆盖导航就绪防过早完成、`autoClose: 'pool'` 透传、`direct_http` 零浏览器命中、`hybrid` 降级与 `/runtime/sessions*` / `/data/transport-matrix` HTTP/Tool 契约。
- `runtime-bootstrap.e2e.test.js`、`ui-audit-p0.test.js`、`ui-simplify.test.js` 与 `post-788-p0.test.js` 验证运行环境新控件在深浅双主题与窄屏下零排版缺陷且交互链路完整。

## 回归验证

### 直连 HTTP 手动跳转与 DNS/IP 固定防 SSRF

- 输入范围：合法 `https://` 公开 YouTube URL、携带非 `443` 端口 URL、返回 `302` 跳转到 `169.254.169.254` 元数据地址的响应、DNS 解析为环回地址 `127.0.0.1` 的解析结果及公网固定 IPv4 响应流。
- 性质：`fetchPublicHtml` 对每一跳强制 `redirect: 'manual'` 并在建立 socket 前完成端口 `443` 白名单、非私有地址及 DNS IP 固定校验；任何非法跳转或私网解析均在出站前中止并返回结构化 `invalid-input` 错误。
- 属性用例：`plugins/plugins/omnimux-social/src/analytics/transport-matrix.test.js`
- 撤回后失败：撤回 `direct-http.js` 手动跳转与 DNS IP 固定防护（使用修复前版本 `119b8f19`）运行 `node --test plugins/plugins/omnimux-social/src/analytics/transport-matrix.test.js`，用例 `enforces manual redirect validation per hop, rejects non-443 ports, pins DNS IPs, and blocks private DNS answers` 在第 317 行断言失败（`reasonCode` 返回 `'direct_http_network_error'` 而非 `'invalid-input'`）。
- 恢复后通过：恢复完整修复并保持相同测试与输入，运行 `node --test plugins/plugins/omnimux-social/src/analytics/transport-matrix.test.js` 全部 8 项通过（exit 0）。

### 常驻会话池并发淘汰竞态与可见窗口所有权保护

- 输入范围：暖池条目在异步加载配置期间并发触发空闲清理 `collectIdleSessions`、暖池条目以 `headless: false` + `autoClose: false` 重新获取、以及 `headless: false` 命中 `needs_human_auth` 或正常完成 `ok` 状态。
- 性质：`withSession` 在获取 `withProfileLock` 后立即置位 `inUse = true`，且 `collectIdleSessions` / `evictLruIfNeeded` 在同锁内二次核验活跃状态，并发扫描不得误杀正在获取中的暖容器；`headless: false` 运行剥离后台池托管权并在 `needs_human_auth` 时保持可见窗口开启。
- 属性用例：`plugins/plugins/omnimux-social/src/engine/resident-session-pool.test.js`
- 撤回后失败：撤回 `resident-session-pool.js` 锁内状态置位与所有权防护（使用修复前版本 `119b8f19`）运行 `node --test plugins/plugins/omnimux-social/src/engine/resident-session-pool.test.js`，用例 `prevents idle/LRU eviction race during slow acquisition and handles headless=false + needs_human_auth ownership cleanly` 在第 323 行断言失败（`lease.reused` 返回 `false`，预期 `true`）。
- 恢复后通过：恢复完整修复并保持相同测试与输入，运行 `node --test plugins/plugins/omnimux-social/src/engine/resident-session-pool.test.js` 全部 6 项通过（exit 0）。

### YouTube `/watch?v=` 直采详情页抑制关联推荐覆盖原视频元数据

- 输入范围：包含 `ytInitialPlayerResponse.videoDetails`（主视频 `jNQXAC9IVRw`，标题 `Me at the zoo`、时长 `19s`、播放量 `350000000`）且同时携带 `ytInitialData` 侧边栏推荐 `lockupViewModel`（`contentId: 'unrelated999'`，标题 `15 Times Chat WARNED Streamers`、时长 `17:26`）的 YouTube `/watch?v=` 页面 HTML。
- 性质：当已知目标视频 `wantedId` 时，仅按 `itemId === wantedId` 匹配条目（禁止回退到 `(parsed.items || [])[0]`），且优先以精确匹配的 `player.videoDetails` 作为主视频标题、简介、封面、时长与播放量权威来源。
- 属性用例：`plugins/plugins/omnimux-social/src/analytics/transport-matrix.test.js`
- 撤回后失败：在合入修复前版本（`ac49bc9c`）上运行 `node --test plugins/plugins/omnimux-social/src/analytics/transport-matrix.test.js`，用例 `keeps authoritative player.videoDetails over unrelated sidebar recommendations on YouTube /watch pages` 在第 449 行断言失败，返回关联推荐标题 `'15 Times Chat WARNED Streamers'`（预期 `'Me at the zoo'`）。
- 恢复后通过：应用修复并保持完全相同的输入与测试运行上述命令，全部 9 项通过（exit 0）。

### YouTube `/watch?v=` CDP 兄弟路径抑制关联推荐覆盖原视频元数据

- 输入范围：包含 `dom.ytPlayer.videoDetails`（主视频 `jNQXAC9IVRw`，标题 `Me at the zoo`、时长 `19s`、播放量 `350000000`）与 `dom.ytData` 侧边栏推荐 `lockupViewModel`（`contentId: 'unrelated999'`，标题 `15 Times Chat WARNED Streamers`、时长 `17:26`）的 CDP 采集返回结果。
- 性质：CDP 兄弟路径 `executePostWithCdp` 在 YouTube 平台同样禁止在已知 `wantedId` 时回退到 `(parsed.items || [])[0]`，并优先采用精确匹配的 `ytPlayer.videoDetails` 作为标题、简介、封面、时长与播放量权威来源。
- 属性用例：`plugins/plugins/omnimux-social/src/analytics/target-collector.test.js`
- 撤回后失败：在合入修复前版本（`ac49bc9c`）上运行 `node --test plugins/plugins/omnimux-social/src/analytics/target-collector.test.js`，用例 `keeps YouTube player.videoDetails authoritative over unrelated sidebar recommendations in CDP fallback path` 在第 807 行断言失败，返回 `'15 Times Chat WARNED Streamers'`（预期 `'Me at the zoo'`）。
- 恢复后通过：应用修复并保持完全相同的输入与测试运行上述命令，全部 14 项通过（exit 0）。
