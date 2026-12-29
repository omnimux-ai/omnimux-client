# omnimux-social

OmniMux 统一社媒运营插件（[Beta 内测档位](../../../app/config/plugin-tiers.json)），覆盖 10 大主流平台（TikTok、X、YouTube、Instagram、Facebook、抖音、小红书、快手、微信视频号、哔哩哔哩），将社媒账号矩阵管理、浏览器交互登录自动导入与自动关窗、以及基于本地 loopback 隔离世界 CDP 的后台发布工作流收敛到同一工作区中。

## 核心设计原则

- **账号为一等实体、1:1 浏览器环境与登录自动导入**：新建与登录导入采用 1:1 隐式专属浏览器环境（支持运行态就绪时自动创建与代理变更同步），完成登录授权后自动采集平台标识并入库、支持 `forceReauth` 清 Cookie 重登与 `finally` 优雅关窗（`profile.stop`），取消或失败的新号登录自动清理孤立环境，删除账号（单删与批量）同步停用、移入回收站并永久清理未共享的专属浏览器环境；新建账号默认开启 `agent_usable: true`，修改 `agent_usable` 与 `manualOverride` 永久仅限 UI，关闭 `agent_usable` 后拦截所有 Agent 工具与 `mcp__omnimux-social-browser__fury_*` 浏览器调用。
- **10 平台干净隔离 CDP 发布与行为拟人交互**：内置零 `Runtime.enable` 的本地 loopback CDP 会话层，支持 `background: true` 后台焦点模拟静默发布、目标框内二维高斯偏移采样与费茨定律/贝塞尔弧线轨迹点击、惯性滚屏与文本分段输入、非公开可见性发布前强校验、单次提交守卫与 `uncertain` 锁。
- **智能代理识别、协议嗅探与去重批量导入**：运行环境页支持单条粘贴（`curl` 命令、标准/扩展 URI、紧凑格式、IPv6）自动填充，以及多行批量解析脱敏预览与批内/存量重复拦截（`POST /omnimux/social/proxies/parse` 与 `parse_proxies` / `import_proxies`）；新增 SSRF/DNS 预检的无凭据协议嗅探（`POST /proxies/sniff`，仅 UI 显式勾选允许探测 `>= 1024` 本机回环端口）并在测活失败时透出 `suggestedKind` 错协议建议；代理 `rotate_url` 与带协议 `checker_url` 在保存及调用前实施 SSRF 语法与 DNS 公网解析预检（禁 `|` 拼接，注：进程外 Sidecar 对 `rotate_url`/`checker_url`/`proxies.sniff`/`warm.*`/`farm.*` 均自行发起拨号与重定向，尚无客户端固定 IP 通道），代理测活内联展示纯本地 ASN/ISP 纯净度分级与同出口复用预警。
- **画像多样性推荐、原生干跑预览与安全参数覆盖**：新增同系统优先、最少复用层级加硬件组合二次打散的画像推荐（`GET /profiles/suggest-persona`）与矩阵集中度预警；环境配置支持 9 字段受控 `overrides` 白名单校验、防检测陷阱提示（跨系统画像、Windows `> 8GB` 内存、伪造桌面屏幕与 Canvas 加噪提示）及无启动干跑预览（`POST /profiles/preview`）。
- **浏览器快速养号、多日排程与冷启动发帖锁**：接入 PiBrowse 原生 `warm.*` 与 `farm.*` 进程外能力（`/warmup/*`、`/farms*`），调用前及 MCP 前置均强制校验公网 HTTP(S) URL 与 DNS，限制单次并发最多 6、校验防关联/熔断/受限状态并按代理/环境 IANA 时区自动填入目标时区；活跃排程期间发布预检与注入阶段默认拦截为 `cold_start_farm_lock`（读取排程失败亦按 fail-closed 拦截，暂停/删除排程与覆盖冷启动锁均仅限 UI 人工操作）；注：`warm.status` 任务位于外部 Sidecar 内存中，`farm.*` 状态持久化于磁盘。
- **防关联铁闸与出口 IP 漂移锁**：覆盖 50+ 国家/地区时区与语言数组（`profile.languages`）对齐检查及本地 `.mmdb` 裸路径解析，支持将固化时区语言重置为跟随代理出口；同平台共享出口在浏览器启动与发布预检阶段默认阻断；支持按账号可选开启「出口 IP 漂移锁」（解锁或改绑仅限 UI 并需 `confirm: true`），防风控总览页集中展示 KPI 摘要、撞出口集群、纯净度风险与审计记录。
- **原始浏览器工具与 CDP 隐匿加固**：封禁 `Runtime.enable`、`Debugger.enable` 与 `Console.enable`，升级拟人输入（美式标点键码、字素簇安全分片、富文本物理回车）与滚屏；原始 MCP `fury_open_url` 拦截危险协议与本机/内网地址，`fury_click`/`fury_type` 拦截未确认的发布/删除/支付语义操作（放行草稿/预览）。
- **定时错峰发布、终态留证与告警通知**：支持 `scheduled` / `paused_schedule` / `missed` 三态调度（确定性正向抖动、离线超宽限期防雪崩、同账号鉴权熔断与紧急暂停/恢复）、终态发布前受控 JPEG/PNG 留证截图（LRU 200 张 / 100 MiB，安全响应头 `GET /omnimux/social/publish/evidence/:id`）、一键打开创作者后台管理页（`open_post_manager`），以及 macOS 桌面弹窗与 SSRF/DNS 钉扎 HTTPS Webhook 通知（飞书/钉钉 HMAC、企微、Slack、Discord、通用 JSON，密钥与令牌脱敏回显、50 条脱敏回执 `0o600` 持久化存储与 15 分钟同账号风控告警去重）。
- **风控早停、省流采集、发布防错与持久化探活退避**：被动 `Network` 响应拦截平台 HTTP 461/471/429/401 及已知风控码并在滚动前早停（绝不启用 `Runtime.enable`），区分读路径冷却（`readCooldownUntil`）与同出口熔断并在批量采集中跳过同出口其余账号；按平台域名白名单校验并持久化 HTTPS `verificationUrl` 供风控页「去验证」及 `launch_browser` 直达；只读采集按需通过 `Network.setBlockedURLs` 屏蔽音视频与字体资源并在 `finally` 复位；登录探活失败退避跨重启持久化至 `0o600` 文件（换出口/重登自动清零）、按重型平台与代理自适应超时并区分明确地区受限与登录失效；发布适配器补齐字素安全 UTF-16 截断、`elementFromPoint` 遮挡检测与引导关闭、话题联想 `Escape` 收起与回读重试、小红书暂存草稿二次弹窗安全过滤、以及抖音精确文案绑定与上传稳态复核。
- **浏览器账号内本地数据采集与分析（`数据分析` 工作区）**：无需外部云端 API，在隔离浏览器已登录会话内通过 `Network` 响应截获、SSR 解析与 DOM 兜底采集 10 平台已发布作品及粉丝快照（支持繁体数字与早停抖动滚动），按日落盘并提供受控 60 点单作 `history[]`、增长增量与作品健康诊断（`zero_views`/`stalled`/`surging`）、交集粉丝净增、2–5 作品横向对比、单作趋势抽屉及通用分页控件（支持筛选、KPI、图表、对比/单作历史 CSV 导出及发布后自动补采）。
- **跨平台驱动抽象（2A）**：通过 `src/engine/driver.js` 隔离平台差异，P0 接入基于 [aronhy/pibrowse](https://github.com/aronhy/pibrowse) `v0.5.5` 的 `PiBrowseDriver`，支持四级只读二进制自动发现（用户显式配置 -> 受管安装目录 -> `$DSH_HOME/omnimux/pibrowse` 历史二进制 -> 本机 PiBrowse/Fury 应用包）、打开工作台自动拉起 Sidecar 与单飞 `ensure_ready` 一键/按需安装。
- **本地 iOS 真机双通道协同（USB / Wi-Fi）**：账号为一等实体支持 `runtimeKind: 'browser' | 'device'`，本地 iOS 通过 macOS CoreDevice（`xcrun devicectl`）+ `libimobiledevice`（`iproxy`）+ WDA REST/MJPEG 提供设备发现、独占租约（支持一机多号分时复用与冲突确认切换）、MJPEG/截图投屏远控、手机端登录绑定确认与相册推图辅助发布；云设备保留禁用占位且后端拒绝，禁止虚假 Socks5 注入并按 `networkNote` / `exitTag` 隔离风控口径；新增工具 `social_devices_manage` 与 `/omnimux/social/devices*` 路由。
- **AGPL-3.0-or-later 进程外隔离**：本插件全部 Node / React 代码为 OmniMux 原创实现，与外部 `fury-agent` 及 Chromium 157 内核仅通过本地 IPC / CDP / MCP 交互。
- **安全与合规边界**：严禁打包或再分发 Google Widevine CDM（仅只读探测本机 Chrome CDM）；严禁自动绕过 CAPTCHA / 2FA；所有出口响应与日志经过 `redact.js` 脱敏，破坏性操作与发布提交强制 `confirm: true`。

## 发布记录与后台异步队列

默认入口 `内容排期` 工作区采用三子页结构（`内容日历` 默认、`撰写发布`、`发布记录`）：

- **内容排期日历与拖拽改期**：周/月视图与窄屏日程列表呈现定时及已发布任务，支持按平台筛选、空白时段点击一键带入建议时间撰写，以及对 `scheduled` / `paused_schedule` 任务的拖拽或弹窗改期（`POST /omnimux/social/publish/records/:id/reschedule`，工具面 `social_publish_manage` 新增 `reschedule` 动作，强制 `confirm: true` 与未过期时间校验）。最佳发布时段热力层复用真实分析数据，缺样本时诚实回退为参考时段并标注来源。
- **三栏撰写与 6 平台手机安全区预览**：支持账号分组快捷勾选，单账号场景自动隐藏左侧选号栏与错峰项；右侧提供 TikTok、小红书、YouTube、Instagram、抖音、X 六平台实时手机预览及可开关安全区遮挡参考带。
- **10 平台校验与媒体预览**：按 10 平台适配器真源约束作品类型、可见范围与标题字数，支持浏览器拖拽或桌面原生文件选择器上传（`POST /omnimux/social/publish/media/upload`）与只读 Byte-Range 媒体预览（`GET /omnimux/social/publish/media/:sha256`）。发布中心和 Agent 通过同一发布记录服务创建草稿；单 Host 进程内，发往同一记录文件的创建、更新和删除按顺序提交，每次提交读取最新记录并原子替换文件。

- **非阻塞后台队列与 202 Accepted**：UI 发起 `POST /omnimux/social/publish/now`、`POST /publish/records/:id/publish-now` 与 `POST /publish/records/:id/confirm`（默认 `async !== false`）立即持久化 `queued` 状态并返回 `202 Accepted`；发布调度器按 `accountId` 串行消费后台任务（`queued -> preflight -> inject -> submitting -> published|saved_to_platform_draft|needs_human_auth|failed|uncertain`），支持运行/排队中通过 `POST /publish/records/:id/cancel` 取消（`AbortSignal`）、进程重启孤儿任务恢复（`reconcileOrphanedTasks`）、分域清理统计（`GET /publish/records/clear-stats` / `POST /publish/records/clear`，Fail-Closed 保留进行中与存疑态记录）及 6 平台创作者草稿箱保存（`publishAction: 'platform_draft'`），前端立即关闭确认弹窗并通过统一任务进度总线（`GET /progress/stream` SSE + `GET /progress/tasks` 降级轮询与工作台右上角 `活动中心` 浮层）实时追踪发布及数据分析采集进度，活动态任务禁止删除；Agent 工具调用保持默认同步返回（可显式传 `async: true`）。
- **静默后台窗口与异常自动前置**：默认 `headless: true`（对应 PiBrowse `background: true` 焦点模拟窗口而非泄漏指纹的 `--headless=new`）；遇到 `needs_human_auth`（如 Captcha / 二次验证）时自动调用 `bringToFront` / `focusProfile` 将对应浏览器窗口前置并保留开启状态。
- **TikTok Studio 弹窗与防文件名覆盖校验**：针对 `Turn on automatic content checks?`、`New editing features added` 等弹窗按弹窗容器语义安全关闭，在注入后与点击 `Post` 前二次校验并修复被平台自动填入的 SHA-256 散列文件名，校验失败阻断提交并报错 `caption_fill_failed`。

## 跨插件只读目标数据采集与常驻会话池（`omnimuxSocial` / `/data/*` / `social_data_collect`）

面向 6 大公开目标平台（TikTok、X、YouTube、Instagram、抖音、小红书）的外部博主主页与单帖 URL 提供零云端配额消耗的只读采集引擎（绝不写入受管账号 `analytics-works.json` / `analytics-snapshots.json`）：

- **双层路由与能力矩阵（`transport-matrix.js` + `direct-http.js`）**：按平台与操作分流。YouTube 目标主页/单帖采用 `hybrid` 模式，优先走零浏览器纯 Node `direct_http` 直连（HTTPS 白名单、6 MiB 上限与登录/WAF 识别），遇兼容性解析失败才优雅降级到浏览器，认证或风控熔断直接中止；其余浏览器依赖平台走后台静默常驻浏览器。
- **30 分钟后台常驻会话池（`resident-session-pool.js`）**：共享给「社媒运营 → 数据分析（`立即采集`）」与「灵感社区 → 账号监控 / 单帖导入」，默认 `sessionIdleSeconds: 1800`、`maxLiveProfiles: 4`，按 `profileId` 串行加锁、使用独立 `about:blank` 任务标签页（用完清空 DOM 并保持窗口最小化不抢焦点），自动感知用户交互开窗并移交控制权、支持代理签名变更自动重建与运行环境一键释放（`GET /omnimux/social/runtime/sessions`、`POST /omnimux/social/runtime/sessions/release`）。
- **Cordis Seam (`ctx.get('omnimuxSocial')`)**：`getDataCollectionCapabilities()`、`collectProfile({ platform, handle, externalId, profileUrl, accountId, limit, maxScrolls, headless, autoClose, allowAnonymousProfile })`、`collectPost({ platform, url, accountId, headless, autoClose, allowAnonymousProfile })`
- **HTTP 路由**：`GET /omnimux/social/data/capabilities`、`GET /omnimux/social/data/transport-matrix`、`POST /omnimux/social/data/collect-profile`、`POST /omnimux/social/data/collect-post`、`GET /omnimux/social/runtime/sessions`、`POST /omnimux/social/runtime/sessions/release`、`GET /omnimux/social/runtime/diagnostics`、`GET /omnimux/social/progress/stream`、`GET /omnimux/social/progress/tasks`、`POST /omnimux/social/progress/clear`、`POST /omnimux/social/risk/preset`
- **Agent 工具**：`social_data_collect`（`action: 'capabilities' | 'collect_profile' | 'collect_post' | 'transport_matrix'`）、`social_runtime_manage`（含 `release_sessions`、`diagnostics`）、`social_risk_manage`（含 `apply_preset`）

## 本地自动化引擎与自动运营工作台（`AutoOps`）

`src/automation/` 在本地进程内实现零 LLM 消耗的脚本调度与执行内核，并与 `SocialDispatcher` 的 `createAutomationActions` 同源挂载到 HTTP 路由、Agent 工具与 `omnimuxSocial` Cordis Seam：

- **调度与执行内核**：自建分片定时器 `PlanScheduler`（支持 `daily`、`weekly`、`once`、指定日期与 IANA 时区转换；启动对账清理孤儿任务且不补跑历史积压；连续 3 次整批全败自动熔断暂停）与按设备串行队列 `RunExecutor`（自动重试 0 到 3 次，单次运行人工重跑上限 5 次，超限报 `48000`）。首个内置脚本 `tiktok.warmup`（TikTok 自动养号）覆盖推荐流浏览、关键词视频检索、主页检索与概率互动。
- **租约隔离与合规边界**：`IosDeviceDriver` 新增 `purpose: 'automation'` 租约，禁止抢占 `ui` 投屏与 `publish` 任务，且持有期间拒绝 Agent 批量操作与切入维护模式。命中验证码或登录拦截（错误码 `20115` / `20133`）立即挂起为 `needs_human_auth` 等待人工接管（绝不绕过验证码）；非英文关键词或评论文本报 `20008`。
- **四大工作区与环境设置抽屉**：工作台顶栏收敛为 4 个核心空间：`内容排期`（默认，含 `内容日历` / `撰写发布` / `发布记录`）、`增长复盘`（数据分析与作品趋势）、`账号矩阵`（下设 `全部账号` / `手机真机` / `风控详情`）、`自动养号`（下设 `脚本库` / `定时计划` / `执行记录` / `浏览器养号`），右上角提供 `环境设置` 滑出抽屉承载运行环境与代理配置；当今日排期、待关注账号、风控提醒或爆发作品任一计数大于 0 时，页签下方呈现紧凑 `今日关注` 跳转条。新增 `/omnimux/social/automation/*` REST 路由与 4 个 Agent 工具（`social_auto_scripts`、`social_auto_plans`、`social_auto_runs`、`social_auto_dicts`，插件总工具数 15），强制执行设备与账号级 `agent_usable=false` 拦截以及非 `dry_run` 操作的 `confirm: true` 守卫。

## 本地开发与验证

```bash
corepack pnpm --dir plugins --filter omnimux-social build
corepack pnpm --dir plugins --filter omnimux-social test
```
