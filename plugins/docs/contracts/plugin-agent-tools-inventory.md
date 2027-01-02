---
title: "OmniMux 全量插件 Agent 工具与双面交付清单契约"
id: "contract-plugin-agent-tools-inventory"
type: "contract"
status: "living"
authority: "L1"
date: "2026-08-30"
updated: "2026-12-24"
authors: ["qi-huolin", "xu-qingchu", "gao-jianyuan", "lin-shen", "yan-guoguan"]
subsystem: "global"
tags: ["agent-tools", "dual-surface", "inventory", "verification", "governance"]
supersedes: []
superseded_by: null
---

# OmniMux 全量插件 Agent 工具与双面交付清单契约

本页数字、`Implemented` 与“双面就绪”是既有源码注册记录，不是当前上线或真实业务可用证明，不作为正式版宣传数量。发布阶段读[生命周期清单](../../plugins/omnimux/src/plugin-lifecycle.json)，运行可用性需当前版本证据；现行产品范围见[产品说明](../../README.md#工程结构与能力状态)。

> **版本**：v1.0.0 | **权威级别**：L1（工程契约）  
> **适用范围**：`plugins/` 下插件的 UI 交互与 Agent Tool 注册规范。
> **持续治理**：由 `scripts/verify-plugin-agent-tools.mjs`（`pnpm verify:tools`）执行静态扫描与双向零漂移校验，源码注册、清单条目与 `dsh.manifest.json` 须保持完全一致。

---

## 1. 治理原则与双面交付铁律

1. **双面交付铁律 (Dual-Delivery Invariant)**：
   在 OmniMux 插件生态中，任何业务功能必须同时具备：
   - **人类交互面 (UI Surface)**：Web Client UI (Stage / Overlay / Tab / Modal / Card)；
   - **智能体契约面 (Agent Tool Surface)**：Host 通过 `ctx.tools` 注册工具，声明 JSON Schema 参数与结果契约。
   两者共享领域模型与服务层。Clip 工具的业务失败抛 `ClipDomainError`。保存、实时命令和导出回执见[剪辑工具契约](clip-live-control.md#工具入参与编辑行为)。
2. **单一事实来源 (Single Source of Truth)**：
   HTTP 路由处理函数与 `ctx.tools.register` 的 `execute` 函数必须作为对等薄适配器，直接调用底层同一个 `Dispatcher` / `Store` 方法。
3. **破坏性操作二次确认守卫 (Destructive Action Guard)**：
   涉及物理删除、级联清理、覆盖破坏的工具必须声明必填 `confirm` 布尔参数。未传 `confirm: true` 时拒绝执行，结果为 `{ ok: false, error: 'confirmation-required', message: '...' }`。Clip 的批量编辑按实际操作校验，删除非空轨或清空已有时间轴须提供 `confirmDestructive: true`。Clip 导出要求 `confirm: true`。Clip 的确认拒绝抛出结构化领域错误。
4. **工具分级标准 (L1 / L2 / L3 / UI-Only)**：
   - **L1 (Mandatory Tool)**：核心业务数据流与 CRUD（创建、删除、修改、发布、执行）。必须 100% 暴露 Tool。
   - **L2 (Standard Tool)**：辅助查询、多维搜索、状态拉取、统计聚合、配置探查。必须暴露 Tool。
   - **L3 (Diagnostic Tool)**：高级探针、流媒体元数据查询、内部运行诊断。按需暴露 Tool。
   - **UI-Only (Exempted)**：纯前端视口平移缩放、弹窗开闭、光标聚焦、本地高亮。**严禁暴露 Tool**，防止上下文膨胀。
5. **HTTP 业务写路由与工具对齐台账 (`plugin-route-tool-parity.json`)**：
   [路由与工具对齐台账](plugin-route-tool-parity.json)由 `scripts/verify-plugin-agent-tools.mjs`（`pnpm verify:tools` Dimension B）静态核验：所有插件业务写/动作 HTTP 路由必须映射到已注册 `Implemented` 工具，或显式登记为 `ui-only`（附 ≥10 字符豁免理由）。存量未审计路由暂列 `legacy-ratchet` 逐步清零，差异模式（`--base`/`--head`）严禁新增任何 `legacy-ratchet` 或未映射路由。
6. **按需领域加载与防工具膨胀铁律**：
   基于 DSH 原生 `agent.ctx.tools.restrict({ deny })` 与中枢 15 个惰性垂直域（`omnimux_activate_tools`），所有垂直插件工具必须同时遵守：
   - **强制入惰性域**：同步登记进 `plugins/omnimux/src/tools/domains.js` 与 `plugins/omnimux-market/src/expert-tool-domains.ts`，禁止漏配退化为首轮常驻工具（由 `verify:tools` 强制校验）。
   - **动作聚合**：同类操作按参数模式收口进同一工具，严禁「一按钮一工具」；单工具定义序列化上限 `2000` 字符（由 `pnpm test:agent-tools -- --budget` 守护）。
   - **渐进式披露**：列表/搜索工具仅返回紧凑摘要（禁止每行倾倒嵌套大对象或完整图库），完整结构由 `*_get` 返回。
   - **结构化自愈报错**：复杂嵌套字段在描述中只给精炼合法键名骨架，遇到未知键或越界参数抛出可读错误并提示合法范围，严禁静默丢弃字段。

---

## 2. 活跃插件概览统计

| 统计指标 | 数值 | 说明 |
|---|---|---|
| **活跃插件总数** | 15 个 | 当前工作区包含 `ctx.tools` 工具注册的活跃产品插件与中枢 |
| **已注册 Agent 工具总数** | 251 个 | 源码静态扫描真源计数（详见 `pnpm verify:tools`） |
| **中枢与核心域插件** | 5 个 | `omnimux` (59 tools), `omnimux-bots` (33 tools), `omnimux-browser` (27 tools), `omnimux-workflow` (16 tools), `omnimux-clip` (18 tools) |
| **垂直应用与平台插件** | 10 个 | `omnimux-tiktok-selection` (18), `omnimux-market` (15), `omnimux-social` (15), `omnimux-inspiration` (12), `omnimux-influencer` (10), `omnimux-assets` (10), `omnimux-products` (9), `omnimux-video` (5), `omnimux-analytics` (3), `omnimux-viewer` (1) |

---

## 3. 全量插件功能与 Agent 工具全景矩阵

### 3.1 `omnimux`（执行中枢 Hub）
- **功能域**：中枢官方服务、品牌/设置、社媒路由、模型调用、官方 Seams。
- 已注册官方工具和工作台工具。中枢通过同一事件 WebSocket 识别已认证窗口。对话首轮采用新鲜且唯一的剪辑视口摘要。剪辑实时指令按窗口定向，`clip_*` 不走工作面自动切换。[实时控制契约](clip-live-control.md#可见入口编辑权和对话上下文)
- **线路目录**：中枢按网关目录向画布提供官方线路顺序及默认标记。图片、视频和音频工具提交新任务时使用指定线路或目录默认。目录已发布 `default_group` 或 `group_order` 但没有可用默认时，提交方须用 `group` 或单项 `allowed_groups` 选定一条线路。未选线返回 `unknown-group`。[目录和协议](canvas-generation.md#目录和协议)
- 设置页的本机文字选择读取 CLI 模型，主对话框读取宿主会话模型目录。`omnimux_text_complete` 显式使用本机文字线路时按已保存的 CLI 执行，订阅线路读取宿主目录。Qwen Code、Cursor Agent、Antigravity CLI 和 Grok Build 通过 ACP 选定并核对指定模型。[接入与验证](../../../specs/cli-model-catalog.spec.md)
- 安装探测、登录和本机文字执行共用 CLI 启动配置。主聊天连接通过会话模型目录确认目标渠道可用，本机文字线路使用 CLI 自身的登录状态。[本机 CLI 接入](local-agent-connection.md)

| 业务功能描述 | 对应 UI 交互 / HTTP 路由 | Agent 工具名称 (`Tool Name`) | 分级 | 状态 | 破坏性 confirm |
|---|---|---|---|---|---|
| 查询社媒平台与平台对数据 | 中枢内部 API | `omnimux_social_data` | L1 | `Implemented` | 否 |
| 按视频链接或作品 ID 获取 TikTok 视频元数据与直链 | 社媒平台读取 / `omnimuxSocial` Seam | `omnimux_tiktok_video` | L2 | `Implemented` | 否 |
| 按用户名或 secUid 获取 TikTok 创作者公开主页信息 | 社媒平台读取 / `omnimuxSocial` Seam | `omnimux_tiktok_user` | L2 | `Implemented` | 否 |
| 获取 TikTok 创作者近期视频列表与分页游标 | 社媒平台读取 / `omnimuxSocial` Seam | `omnimux_tiktok_posts` | L2 | `Implemented` | 否 |
| 按关键词检索 TikTok 公开视频 | 社媒平台读取 / `omnimuxSocial` Seam | `omnimux_tiktok_search` | L2 | `Implemented` | 否 |
| 按关键词与国家站点检索 TikTok Shop 商品 | 选品发现 / `omnimuxSocial` Seam | `omnimux_tiktok_shop_search` | L2 | `Implemented` | 否 |
| 按商品 ID 或链接获取 TikTok Shop 商品详情与价格 | 选品详情 / `omnimuxSocial` Seam | `omnimux_tiktok_shop_product` | L2 | `Implemented` | 否 |
| 按帖子链接或媒体 ID 获取 Instagram 作品或 Reel 详情 | 社媒平台读取 / `omnimuxSocial` Seam | `omnimux_instagram_post` | L2 | `Implemented` | 否 |
| 按用户名或主页链接获取 Instagram 用户公开主页信息 | 社媒平台读取 / `omnimuxSocial` Seam | `omnimux_instagram_user` | L2 | `Implemented` | 否 |
| 获取 Instagram 用户近期发布作品列表 | 社媒平台读取 / `omnimuxSocial` Seam | `omnimux_instagram_posts` | L2 | `Implemented` | 否 |
| 按关键词检索 Instagram 公开账号、标签与地点 | 社媒平台读取 / `omnimuxSocial` Seam | `omnimux_instagram_search` | L2 | `Implemented` | 否 |
| 按推文链接或数字 ID 获取 X (Twitter) 帖文详情与媒体附件 | 社媒平台读取 / `omnimuxSocial` Seam | `omnimux_x_tweet` | L2 | `Implemented` | 否 |
| 按用户名或主页链接获取 X (Twitter) 用户资料与粉丝统计 | 社媒平台读取 / `omnimuxSocial` Seam | `omnimux_x_user` | L2 | `Implemented` | 否 |
| 获取 X (Twitter) 用户近期推文时间线 | 社媒平台读取 / `omnimuxSocial` Seam | `omnimux_x_posts` | L2 | `Implemented` | 否 |
| 按关键词检索 X (Twitter) 公开时间线帖文 | 社媒平台读取 / `omnimuxSocial` Seam | `omnimux_x_search` | L2 | `Implemented` | 否 |
| 按链接或视频 ID 获取 YouTube 视频详情与媒体流信息 | 社媒平台读取 / `omnimuxSocial` Seam | `omnimux_youtube_video` | L2 | `Implemented` | 否 |
| 按频道 ID、自定义链接或 Handle 获取 YouTube 频道资料 | 社媒平台读取 / `omnimuxSocial` Seam | `omnimux_youtube_channel` | L2 | `Implemented` | 否 |
| 获取 YouTube 频道近期公开视频列表 | 社媒平台读取 / `omnimuxSocial` Seam | `omnimux_youtube_posts` | L2 | `Implemented` | 否 |
| 按关键词检索 YouTube 公开视频 | 社媒平台读取 / `omnimuxSocial` Seam | `omnimux_youtube_search` | L2 | `Implemented` | 否 |
| 获取已授权账号列表（透传 `capabilities: { upload_draft, publish_direct }` 与可选 `seat` 席位状态） | 账号管理 / 中枢设置 | `omnimux_accounts_list` | L1 | `Implemented` | 否 |
| 获取账号授权连接 URL（透传 `SOCIAL_SEAT_QUOTA` / `SOCIAL_SEAT_CAP` / `SOCIAL_SEAT_SWAP_LIMIT` 错误码） | 连接弹窗 | `omnimux_accounts_connect` | L2 | `Implemented` | 否 |
| 读取 TikTok 账号发布权限与隐私/互动禁用能力选项 | 发布中心隐私检查 | `omnimux_accounts_creator_info` | L2 | `Implemented` | 否 |
| 解除账号授权关联 | 解绑按钮 | `omnimux_accounts_disconnect` | L1 | `Implemented` | 是 (`confirm: true`) |
| 查询社媒账号席位汇总与空席状态 | 发布中心账号侧栏 / `GET /omnimux/accounts/seats` | — | UI-Only | `UI-Only` | 豁免（UI 计费状态展示；Agent 经 `omnimux_accounts_list` 读单账号 `seat` 状态） |
| 手动续费/激活账号席位（+30 天，20 积分） | 发布中心账号侧栏续费确认弹窗 / `POST /omnimux/accounts/:id/renew` | — | UI-Only | `UI-Only` | 豁免（显式人工计费确认，严禁暴露 Agent 自动扣费工具） |
| 社媒发布媒体文件预签名 | 发布中心上传 | `omnimux_publish_presign` | L2 | `Implemented` | 否 |
| 向指定社媒平台创建发布任务（支持 TikTok 草稿上传与直发；透传 `tiktok_options`、`title`、`description`、`photo_cover_index`、`is_aigc`；支持 `dry_run: true` 确定性预检） | 发布中心一键发布 / 上传到草稿箱 | `omnimux_publish_create` | L1 | `Implemented` | 否 |
| 查询社媒发布任务状态与流水（兼容 `sent_to_inbox` / `SEND_TO_USER_INBOX` 草稿送达态） | 发布中心状态卡片 / 手动同步 | `omnimux_publish_get` | L1 | `Implemented` | 否 |
| 灵感社区列表多维查询（透传 17 个筛选键与 `sort: views`） | 灵感社区一级页瀑布流 | `omnimux_inspiration_list` | L1 | `Implemented` | 否 |
| 获取单条灵感详情与 5D 拆解 | 灵感详情弹窗 | `omnimux_inspiration_get` | L1 | `Implemented` | 否 |
| 采集/新建灵感记录 | URL 抓取导入弹窗 | `omnimux_inspiration_create` | L1 | `Implemented` | 否 |
| 更新灵感元数据与标签 | 灵感详情编辑 | `omnimux_inspiration_update` | L1 | `Implemented` | 否 |
| 删除指定灵感记录 | 灵感卡片删除按钮 | `omnimux_inspiration_delete` | L1 | `Implemented` | 是 (`confirm: true`) |
| 上传灵感封面/媒体素材 | 灵感上传组件 | `omnimux_inspiration_upload_media` | L2 | `Implemented` | 否 |
| 查询灵感全量标签分类 | 灵感筛选栏 | `omnimux_inspiration_tags` | L2 | `Implemented` | 否 |
| 查询灵感社区服务与抓取状态 | 灵感社区状态指示 | `omnimux_inspiration_status` | L2 | `Implemented` | 否 |
| 查询当前实时目录中的可用模型、默认项（含多模态分析默认项与已配置的 `toolModel`）与渠道组 | 模型目录 / `GET /omnimux/model-catalog` | `omnimux_models_list` | L2 | `Implemented` | 否 |
| 提交视频生成任务（可选 `dry_run`、`max_points`、`allow_unknown_cost`、`request_key` 做生前报价估算与幂等防重）。参考视频生成传 `operation: "video_multi_ref"` 与 `references: [{ type: "video", role: "reference", pathOrUrl }]`（本地文件先核对模型 `totalMaxDurationSec` 并在超限时用 `video_process` 的 `video_trim` 裁切），官方 H3 对口型接收一张图片和一段驱动音频 | 工作流视频生成节点 | `omnimux_video_submit` | L1 | `Implemented` | 否 |
| 提交图片生成任务（透传契约声明的 `size`、`quality`、`n`、`version`、`complexity`、`background`、`outputFormat`、`seed` 等参数，支持 `dry_run`、`max_points`、`allow_unknown_cost`、`request_key`） | 工作流生图节点 | `omnimux_image_submit` | L1 | `Implemented` | 否 |
| 提交音频生成任务，向执行中枢传递 `style` 与 `instrumental`（含显式 `false`），支持 `dry_run`、`max_points`、`allow_unknown_cost`、`request_key`。Suno 灵感模式接收主提示词和纯音乐开关，音频时长由模型决定 | 工作流生音频节点 | `omnimux_audio_submit` | L1 | `Implemented` | 否 |
| 将音频文件转录为文本与时间戳字幕（JSON/Text/SRT/VTT；支持绝对路径、URL、`data:audio`、受管虚拟引用及查看器/本地代理地址） | 中枢语音识别 `speechToText` Seam | `omnimux_speech_to_text` | L1 | `Implemented` | 否 |
| 查询音频模型可用音色库 | 属性面板音色选择器 | `omnimux_audio_voices` | L1 | `Implemented` | 否 |
| 查询社媒多维日频核心指标 | `GET /omnimux/analytics/daily-metrics` | `omnimux_analytics_daily_metrics` | L2 | `Implemented` | 否 |
| 分析账号最佳发帖时间热力图 | `GET /omnimux/analytics/best-time-to-post` | `omnimux_analytics_best_time` | L2 | `Implemented` | 否 |
| 分析发帖频次与效果关系 | `GET /omnimux/analytics/posting-frequency` | `omnimux_analytics_frequency` | L2 | `Implemented` | 否 |
| 分析内容生命周期与互动衰减 | `GET /omnimux/analytics/content-decay` | `omnimux_analytics_content_decay` | L2 | `Implemented` | 否 |
| 统计粉丝画像与增长漏斗 | `GET /omnimux/analytics/follower-stats` | `omnimux_analytics_follower_stats` | L2 | `Implemented` | 否 |
| 查询历史帖子表现明细表 | `GET /omnimux/analytics/posts` | `omnimux_analytics_posts` | L2 | `Implemented` | 否 |
| 手动触发外部平台数据同步 | `POST /omnimux/analytics/sync-external-posts` | `omnimux_analytics_sync_external` | L2 | `Implemented` | 否 |
| 查询收件箱消息量、响应时间、热力图和来源分布 | `GET /omnimux/analytics/inbox/:capability` | `omnimux_analytics_inbox` | L2 | `Implemented` | 否 |
| 检索官方营销广告格式、黄金前3秒钩子与视觉风格预设 | 营销预设目录查询 | `omnimux_marketing_presets_search` | L2 | `Implemented` | 否 |
| 检索全量短视频创意灵感模板（分类、平台与关键词过滤） | 创意模板目录搜索 | `omnimux_creative_templates_search` | L2 | `Implemented` | 否 |
| 获取指定短视频创意模板的完整提示词、分镜结构与工作流 | 创意模板详情查看 | `omnimux_creative_template_get` | L2 | `Implemented` | 否 |
| 跨创意模板、营销预设、本地与公共资产及灵感库的统一双语只读检索与模板/预设详情直读 | 首轮常驻统一素材发现入口 | `omnimux_catalog_search` | L1 | `Implemented` | 否 |
| 抓取网页并解析 Markdown | 灵感/知识库采集 | `omnimux_page_fetch` | L2 | `Implemented` | 否 |
| 统一多模型文本与结构化生成 | 文本节点与大模型中继 | `omnimux_text_complete` | L2 | `Implemented` | 否 |
| TypeSafe Jev 结构化决策与量化评估 | 智能体决策路由器与评估门禁 | `omnimux_jev_decision` | L2 | `Implemented` | 否 |
| 读取当前会话对应的右侧工作台 Tab、视图和选中项 | 右侧工作台视口（按会话隔离） | `workbench_get_active_view` | L2 | `Implemented` | 否 |
| 打开或切换当前会话右侧工作台 Tab（支持 `expandIfCollapsed` 在用户明确要求打开且右侧栏收起时自动展开，默认 `false`）。增长复盘入口为 `tabId: omnimux-social:workbench`，`view.pageId: analytics`。前台回执确认对应会话实际显示该子页，可见窗口中的其他会话仅排队，隐藏窗口不切页并报告未应用。多窗口有前台确认时立即返回，在请求期限内未确认则优先报告前台失败，其次才是后台回执。 | 左栏 / Tab 条 / 对话内「打开」 | `workbench_open_tab` | L1 | `Implemented` | 否（受工作台设置、配额及撤销约束） |
| 发起带视觉参考预览与商品/资产/本地素材挂载的创作提问确认卡 | 对话底部提问确认卡 / `POST /omnimux/creative-briefs/:id/resolve` | `omnimux_ask_creative_brief` | L1 | `Implemented` | 否 |
| 按需激活指定 OmniMux 领域工具组，保持基础对话精简 | 中枢 `omni-agent` 动态域协调器 | `omnimux_activate_tools` | L1 | `Implemented` | 否 |

---

### 3.2 `omnimux-assets`（创作资产库）
- **功能域**：与云端目录动态对齐的 12 类内置分类（角色、场景、道具、特效素材、风格、声音、服饰、姿势、配饰、家具、动物、灯光）、提示词（内部 ID `knowledge`）及用户自定义分类（`cat_*`）与产物管理；`assetLibrary` Seam 向产品库等只读消费方提供 `listCategories` / `listCustomCategories` / `listFileEntries` / `resolveEntryPath` / `resolvePreview` 查询接口。
- **存储**：`$DSH_HOME/omnimux/assets/data/files/<id>/`。
- **状态**：已实装 10 个工具（查询、检索、云端导入、上传、增改删、分类管理与常用提示词齐备）。
- **公共素材同源**：Host HTTP、`assets_search`、`assets_cloud_save` 与社媒使用的 `assetLibrary.resolveCloudMedia` 读取同一 Gateway 快照。托管素材的保存或分享由网关校验固定修订和变体。画布新增风格前按目录详情核验当前修订和用途。离线目录读取最近成功缓存，本地副本沿用本地资产库。

| 业务功能描述 | 对应 UI 交互 / HTTP 路由 | Agent 工具名称 (`Tool Name`) | 分级 | 状态 | 破坏性 confirm |
|---|---|---|---|---|---|
| 列出全部或按类目过滤资产 | 一级 Stage 资产网格 | `assets_list` | L1 | `Implemented` | 否 |
| 跨类目检索本地与云端资产（支持空词浏览、`sub_category`、`media_type`、`limit`、`offset` 与 `include_facets`） | 顶部搜索栏 / 公共资产库 | `assets_search` | L1 | `Implemented` | 否 |
| 按公共素材 ID、可选修订和变体查询用途权限并导入本地库 | 公共资产库「加入本地资产」 / `POST /omnimux/assets/cloud/save` | `assets_cloud_save` | L1 | `Implemented` | 否 |
| 获取单个资产详情与本地物理文件 | 资产详情抽屉 | `assets_get` | L1 | `Implemented` | 否 |
| 上传/导入物理文件到资产库 | 资产导入弹窗 | `assets_upload` | L2 | `Implemented` | 否 |
| 结构化创建新资产实体（含按 `artifact_id` 幂等设资产与冲突后缀） | 新增资产模态框 / 生成物「设为资产」 | `assets_create` | L1 | `Implemented` | 否 |
| 更新资产元数据、标签与描述 | 资产编辑模态框 | `assets_update` | L1 | `Implemented` | 否 |
| 删除指定资产及其关联物料 | 资产卡片删除确认弹窗 | `assets_delete` | L1 | `Implemented` | 是 (`confirm: true`) |
| 列出本地全部分类或增删改用户自定义分类（删除仅重归未分类） | 本地分类栏「+ 自定义」 / `GET/POST /omnimux/assets/categories` | `assets_manage_categories` | L1 | `Implemented` | 是 (`delete` 时 `confirm: true`) |
| 常用提示词增删改、置顶、排序、悬浮开关与 JSON 导入导出（按分类存为本地「提示词」独立 `.md` 文件） | 对话输入框置顶条与 `Alt+P` 命令浮层 / `GET/POST /omnimux/assets/quick-prompts` | `assets_quick_prompts` | L1 | `Implemented` | 是 (`delete` 与 `replace` 导入时 `confirm: true`) |
| 受管文本文档在线编辑与历史版本快照 | 文本编辑器大弹窗（`/library/text*`） | — | UI-Only | `UI-Only` | 豁免 (受管副本交互编辑；Agent 经 `assets_get` 获取受管路径读写) |
| 资产网格视图切换 (Grid/List) | 顶部视图切换按钮 | — | UI-Only | `UI-Only` | 豁免 (前端纯排版状态) |

---

### 3.3 `omnimux-products`（产品库）
- **功能域**：要卖的货（商品名称、卖点、目标受众、品牌策略、主图引用、多格式素材与链接自动解析）。`media[]` 支持受管本地文件/文件夹（文本、图片、视频、音频与文档）及资产库关联索引（`source: "asset-ref"`，`asset_ref: { asset_id, file_id?, sub_path? }`，零复制，读取时实时追踪源资产状态；源资产被移除或服务不可用时显式标注 `missing` / `unavailable` 并写入脱敏 `missing_media` 诊断）。
- **存储**：`$DSH_HOME/omnimux/products/library.json` 保存产品档案，同目录的 `topics/<product-id>.json` 保存各产品的关键词、选题历史与采纳记录。
- **状态**：已实装 9 个工具，覆盖档案列表、搜索、详情、媒体、链接导入、增改删，以及按产品管理关键词、选题历史和采纳。

| 业务功能描述 | 对应 UI 交互 / HTTP 路由 | Agent 工具名称 (`Tool Name`) | 分级 | 状态 | 破坏性 confirm |
|---|---|---|---|---|---|
| 列表查询产品（可选 `query`/`kind`/`status`，返回紧凑战略摘要） | 一级 Stage 商品列表 / `GET /omnimux/products/state` | `products_list` | L1 | `Implemented` | 否 |
| 条件搜索商品（可选 `kind`/`status`，返回紧凑战略摘要） | 顶部搜索过滤栏 | `products_search` | L1 | `Implemented` | 否 |
| 获取单项商品详情、完整品牌战略与脱敏断链媒体诊断（支持 `@产品/{name}`） | 商品详情面板 | `products_get` | L1 | `Implemented` | 否 |
| 读取商品绑定的主图/媒体流（支持 `@产品/{name}`） | 媒体预览抽屉 | `products_read_media` | L2 | `Implemented` | 否 |
| 解析落地页链接提取卖点、品牌战略与双端首屏/商品图（默认 `draft`，支持 `create`/`update` 与 `id` 重试失败导入） | 表单「自动填充」 / `POST /omnimux/products/import-from-link` / `POST /omnimux/products/import-jobs` / `POST /omnimux/products/:id/retry-import` | `products_import_from_link` | L1 | `Implemented` | 否 |
| 创建新商品与带货策略（拒绝未知 `brand_strategy` 模块键） | 新增商品表单 / `POST /omnimux/products` | `products_create` | L1 | `Implemented` | 否 |
| 更新商品信息、局部合并品牌战略、增量增删素材与独立换封面（支持 `@产品/{name}`） | 编辑商品表单 / `PUT /omnimux/products/:id` | `products_update` | L1 | `Implemented` | 否 |
| 删除指定商品条目（移入回收站并清理托管副本，不删外部原文件） | 商品卡片删除按钮 / `DELETE /omnimux/products/:id` | `products_delete` | L1 | `Implemented` | 是 (`confirm: true`) |
| 按产品读取选题摘要与详情、管理关键词、生成选题、按需研究、确认或撤销采纳（`action` 为 `list`、`get`、`keyword`、`generate`、`research`、`adopt`） | 产品卡片「关键词与选题」 / `GET/POST /omnimux/products/:id/topics` | `products_topics` | L1 | `Implemented` | 采纳或撤销均须有明确的用户决定 |
| 原生系统文件/文件夹选择弹窗 | 选择文件按钮 / `POST /omnimux/products/pick` | — | UI-Only | `UI-Only` | 豁免 (原生桌面选择器交互) |
| 拖拽/选择本地文件后的草稿暂存与预览流 | 表单素材暂存 / `POST /omnimux/products/media/stage` / `GET /omnimux/products/draft-media/:id` | — | UI-Only | `UI-Only` | 豁免 (保存前浏览器预览暂存) |
| 商品多选状态维护 | 表格 Checkbox | — | UI-Only | `UI-Only` | 豁免 (前端纯交互状态) |

产品界面与工具共用关键词和选题服务。生成选题提交后，只保存实际关联到选题的词。选题详情的 `sources` 按关键词标识保留当次使用的资料链接，独立于词条初始来源。仅查资料、试写文案与生成候选均不记为采纳。归档关键词时保留既有选题关联。

---

### 3.4 `omnimux-inspiration`（灵感社区）
- **功能域**：爆款短视频/图文采集、5D 结构化拆解、复刻至工作流。
- **存储**：`$DSH_HOME/omnimux/inspiration/local/`。
- **状态**：已实装 12 个工具（搜索、详情、增改删、收藏与对标账号工作台齐备）。

| 业务功能描述 | 对应 UI 交互 / HTTP 路由 | Agent 工具名称 (`Tool Name`) | 分级 | 状态 | 破坏性 confirm |
|---|---|---|---|---|---|
| 检索本地与云端灵感（支持 `include_cloud`、`category`、`country`、`sort`、`traffic_type`、`views_min`、`duration_max` 与本地关联 `local_id`） | 灵感社区一级页瀑布流 | `inspiration_search` | L1 | `Implemented` | 否 |
| 获取指定灵感 5D 结构化拆解详情 | 灵感详情模态框 | `inspiration_get` | L1 | `Implemented` | 否 |
| 从社媒链接或分享文案抓取，或按 `cloud_id` 本地化云端 R2 灵感并入库 | 采集导入弹窗 | `inspiration_create` | L1 | `Implemented` | 否 |
| 更新灵感笔记、标签与结构化字段 | 灵感编辑面板 | `inspiration_update` | L1 | `Implemented` | 否 |
| 删除指定灵感条目及其本地缓存 | 灵感卡片删除操作 | `inspiration_delete` | L1 | `Implemented` | 是 (`confirm: true`) |
| 收藏/取消收藏灵感条目 | 卡片爱心图标点赞 | `inspiration_favorite` | L2 | `Implemented` | 否 |
| 查询对标账号列表 | 对标账号工作台左栏 | `inspiration_rival_accounts` | L1 | `Implemented` | 否 |
| 查询对标账号帖子（可按潜力筛选） | 对标账号工作台右栏 | `inspiration_rival_posts` | L1 | `Implemented` | 否 |
| 获取单条对标帖子与所属账号 | 帖子卡片详情 | `inspiration_rival_post` | L1 | `Implemented` | 否 |
| 组装帖子到当前会话的附件载荷 | 帖子卡片「添加到会话」 | `inspiration_rival_posts_add_to_session` | L2 | `Implemented` | 否 |
| 将对标帖子转入灵感库 | 帖子卡片「转成灵感」 | `inspiration_rival_to_inspiration` | L2 | `Implemented` | 否 |
| 触发对标账号刷新（受云端配额约束） | 工作台「刷新 / 全部刷新」 | `inspiration_rival_refresh` | L2 | `Implemented` | 否 |
| 瀑布流列宽与滚动锚定 | 界面自适应容器 | — | UI-Only | `UI-Only` | 豁免 (前端排版状态) |

---

### 3.5 `omnimux-publish`（已退役，并入 `omnimux-social`）
> 已在 Stage 3 (`#566`) 正式退役；矩阵发布编排、SHA-256 媒体暂存与安全状态机已由 `omnimux-social`（见 `3.20`）承接。

---

### 3.6 `omnimux-workflow`（工作流无限画布）
- **功能域**：React Flow DAG 画布编排、物料节点 CRUD、连线规则校验、异步执行与 TableNode 数据表。
- **存储**：`$DSH_HOME/omnimux/workflow/` 保存未绑定画布、执行记录和全局状态。绑定画布的权威快照位于默认项目库或已登记的外部项目目录。项目内的分镜表可以引用 Host 全局媒体目录中的抽帧图片。
- **工具注册**：Host 注册 16 个工具，参数与行为以[注册源码](../../plugins/omnimux-workflow/src/workflow/agent/agentTools.ts)为准。
- **并发与增量同步**：画布支持多 Agent 与打开的界面并发编辑；HTTP 层提供 `PATCH /omnimux-workflow/api/workspaces/:id`（实体级增量三路合并与合并前历史快照）、`GET /omnimux-workflow/api/workspaces/:id/events`（实时 SSE 更新流）、`GET /omnimux-workflow/api/workspaces/:id/history` 与 `POST /omnimux-workflow/api/workspaces/:id/history/:snapshotId/restore`（历史快照列表与一键恢复）。
- **视频模式**：画布与 Agent 共用[画布生成契约](canvas-generation.md)。界面按目录中的 `modeKind` 显示名称，`workflow_run` 和节点参数使用原 operation ID。已接入分组能力的节点按有效组合查组、方式、参数和槽位。生产范围以实际验收为准。
- **生成输入**：节点提交与 `workflow_run` 共用[当前方式和线路的素材分配](canvas-generation.md#选择和素材)，按当次分配的素材、角色和顺序执行。Agent 通过 `workflow_node_update` 修改提示词，通过 `workflow_connect` 和 `workflow_disconnect` 调整供给边。
- 画布剪辑使用下节的 `clip_*` 工具。Workflow 的 Host 服务按工作区、节点和工程核对绑定，用同一画布版本提交草稿指针、成片引用或下游节点和连线。[画布剪辑契约](clip-live-control.md#mp4-与画布提交)

| 业务功能描述 | 对应 UI 交互 / HTTP 路由 | Agent 工具名称 (`Tool Name`) | 分级 | 状态 | 破坏性 confirm |
|---|---|---|---|---|---|
| 项目会话列出当前项目的创作页画布并标注当前会话绑定与其他会话软占用（`otherSessionIds` / `otherSessionCount`），有项目库和工作目录但未匹配项目时按会话查找，否则列出全部工作区。工具可用 `include_executions` 附带 Host 全局最近 5 条执行概览，不按当前项目过滤 | `GET /omnimux-workflow/api/workspaces` 列出全部工作区，不含执行记录 | `workflow_list` | L1 | `Implemented` | 否 |
| 按会话独立管理项目创作页（`list` / `current` / `switch` / `create` / `rename` / `delete`），暴露软占用信息（`otherSessionIds` / `otherSessionCount`），仅写入宿主会话绑定并在后台静默排队开画布，不覆写项目共享默认页；`delete` 需 `confirm=true`、移入统一垃圾箱并禁止删除最后一页 | `GET/PUT /omnimux-workflow/api/sessions/:sessionId/canvas-page`、`GET/POST /omnimux-workflow/api/workspaces/:id/project-pages`、`PATCH/DELETE /omnimux-workflow/api/workspaces/:id/project-pages/:pageId` | `workflow_page` | L1 | `Implemented` | 否 |
| 执行工作区或指定节点，使用与界面相同的[线路检查](canvas-generation.md#执行和恢复)。已受理任务按原标识恢复。用 `execution_id` 查询或等待已有执行；支持传入 `max_parallel`（1 到 16 整数，默认随工作区默认 4）覆盖单次运行并行度，以及 `dry_run`、`max_points`、`allow_unknown_cost` 做生前子图预算估算与拦截；就绪拒绝、终态失败与 `nodes[]` 摘要携带可选结构化 `errorDetail`（含 `model`/`group`/`operation`/`supportedOperations`/`suggestedGroups`/`pricing`） | 顶部「运行」及节点生成按钮 / `POST /workspaces/:id/executions` | `workflow_run` | L1 | `Implemented` | 否 |
| 获取画布快照。用 `node_id` 查询指定节点及其分组生成选项；用 `include_diagnostics: true` 执行零 LLM 确定性图诊断 | 画布加载与节点配置 | `workflow_snapshot` | L1 | `Implemented` | 否 |
| 创建新工作区与画布；支持可选 `max_parallel`（1 到 16 整数，默认 4）、`bind`（默认仅绑定当前会话）与 `open_canvas` | 新建工作区按钮 | `workflow_create` | L1 | `Implemented` | 否 |
| 向画布添加物料/AI生成节点（支持通过 `source` 导入本地路径/URL/`assetId`/`fileId` 媒体、通过受控 `origin` 标注已启用的视频衍生 `import` 血缘来源并校验非文本 `content`） | 左侧物料库拖拽入画布 | `workflow_node_add` | L1 | `Implemented` | 否 |
| 更新指定节点的参数与配置。线路分组的选择、默认值及参数校验遵循[画布生成契约](canvas-generation.md#选择和素材)。图片节点的生成方式由参考图绑定派生，不在 patch 中单独选择。支持 `patch.set_media`（将空/生成/导入媒体节点原地导入或替换为本地路径/URL/`assetId`/`fileId`）、`patch.relink`（恢复断链或重链既有媒体节点）与受控 `patch.origin`（仅限匹配的 `import` 节点，不可与 `set_media`/`relink` 混用），同时拒绝非文本节点误传 `patch.content`；可用 `patch.swap_reference_images` 交换有序参考图卡槽的起始图 | 节点右侧属性面板、导入/替换/重新链接与参考图卡槽的起始图设置 | `workflow_node_update` | L1 | `Implemented` | 否 |
| 移除画布上的指定节点及其相连边 | 节点选中按 Delete 键 | `workflow_node_remove` | L1 | `Implemented` | 否（可撤销画布编辑） |
| 单次原子批量增改删节点与连线（支持 `ref_id` 同批连线、`origin` 受控视频衍生血缘标注、`operation_id` 幂等、`expected_node_hashes` 实体指纹校验与事务内避障排布） | `PATCH /omnimux-workflow/api/workspaces/:id` | `workflow_graph_mutate` | L2 | `Implemented` | 否（可撤销与历史快照恢复） |
| 通过自连、重复边、节点存在、环及固定端口校验（含 `video -> image` 仅放行 `video_frame_capture` / `video_creative_intro_frame` 导入节点）后保存供给边并重算当前槽位；`type_contract` 拒绝时返回含源/目标类型、`nodeKind`、`origin`、允许类型与修复指引的可自愈明细 | 鼠标拖拽连线 | `workflow_connect` | L1 | `Implemented` | 否 |
| 按当前具名槽筛选并绑定已有素材或桌面本地文件，添加和替换各写入一次 | 具名卡槽「添加」、预览「替换」、系统文件选择或拖入 | — | UI-Only | `UI-Only` | 豁免（桌面文件选择与画布撤销） |
| 将系统本地文件直接拖放到无限画布空白处自动创建对应节点（`#1153`） | 画布外部文件拖放（`useCanvasFileDrop.ts` / `canvasDropPolicy.ts` / `tableFileParser.ts`） | — | UI-Only | `UI-Only` | 豁免（交互导入入口，Agent 创建节点走 `workflow_node_add`） |
| 引用本次分配的提示词素材。已绑定上游文本以卡片展示 | 提示词 `@` 菜单和预览卡片 | — | UI-Only | `UI-Only` | 豁免（界面交互。连线操作见 `workflow_connect` 和 `workflow_disconnect`） |
| 断开指定两节点之间的供给边，按稳定顺序补自动卡槽并保留其余具名绑定 | 边右键删除 | `workflow_disconnect` | L1 | `Implemented` | 否（可撤销画布编辑） |
| 暂停、恢复或取消正在运行的流程 | 控制台暂停/中止按钮 | `workflow_execution_control` | L2 | `Implemented` | 否 |
| 创建表格节点或全量覆写已有表格 | 表格节点全屏编辑器 | `canvas_write_table_node` | L2 | `Implemented` | 否 |
| 读取 TableNode 数据表格内容 | 表格节点渲染面板 | `canvas_get_table_node` | L2 | `Implemented` | 否 |
| 创建、读取、保存导演场景，打开导演台或显式导出构图图和白膜视频。用状态查询读取浏览器执行回执 | 画布导演节点与 3D 导演台 | `workflow_director` | L2 | `Implemented` | 否 |
| 检索、读取、实例化、保存或删除 10 套内置画布 DAG 预设与用户保存模板（`list` / `get` / `instantiate` / `save` / `delete`）；删除用户模板需 `confirm=true`，禁止删除内置预设 | 模板库面板与 `/omnimux-workflow/api/templates*` | `workflow_templates` | L1 | `Implemented` | 是（仅 `delete`） |
| 画布鼠标平移 (Pan) 与缩放 (Zoom) | 视口控制器 | — | UI-Only | `UI-Only` | 豁免 (前端物理坐标) |
| 多选节点框选框 (Selection Box) | 鼠标拉框选择 | — | UI-Only | `UI-Only` | 豁免 (瞬态交互) |

---

### 3.7 `omnimux-clip`（OpenReel 视频剪辑）

- OpenReel v1 的多轨剪辑、播放与 WebCodecs 导出共用原生编辑器。入口为画布节点 Portal 和独立「视频剪辑」Tab。Host 在 `$DSH_HOME/omnimux/clip/projects/` 保存原生工程，兼容识别旧 `TimelineSchema` 与原生 UUID 工程。[阶段 2 实现](clip-live-control.md#阶段-2-实现) · [上游引入契约](openreel-vendor-contract.md)
- 已注册 18 个工具。实时工具针对本会话的可见租约，查询可读取保存版本、素材网格或视觉笔记与模板目录。工具时间用秒。完整参数以[实际注册](../../plugins/omnimux-clip/src/tools.js)为准。

| 当前 Agent 行为 | 对应 UI 交互 / HTTP 路由 | Agent 工具名称 (`Tool Name`) | 分级 | 状态 | 破坏性 confirm |
|---|---|---|---|---|---|
| 列出保存工程与无法读取的条目（工具默认 `scope: "session"` 按当前会话过滤，传 `scope: "all"` 查全部及历史无归属工程；HTTP 接口缺省 `scope: "all"` 兼容既有调用方） | `GET /omnimux-clip/api/projects` | `clip_list` | L1 | `Implemented` | 否 |
| 查询内置与资产库可用图形模板、包装模板、文字动效预设与内置调色风格（`kind: "look"`） | `GET /omnimux-clip/api/templates` | `clip_templates` | L2 | `Implemented` | 否 |
| 列出、读取或校验资产库中的复刻配方 | `GET /omnimux-clip/api/recipes` / `GET /omnimux-clip/api/recipes/:assetId` / `POST /omnimux-clip/api/recipes/validate` | `clip_recipes` | L2 | `Implemented` | 否 |
| 新建复刻配方，或凭 etag 更新已有配方 | `POST /omnimux-clip/api/recipes` / `PUT /omnimux-clip/api/recipes/:assetId` | `clip_recipe_save` | L1 | `Implemented` | 否（乐观锁 etag，不覆盖冲突） |
| 从剪辑工程时间轴反向抽取并保存复刻配方 | 顶栏「存为配方」 / `POST /omnimux-clip/api/projects/:id/export-recipe` | `clip_recipe_export` | L1 | `Implemented` | 否（乐观锁 etag，支持 `dryRun` 预览） |
| 按同一复刻配方与多个商品顺序创建并管理批量套拍队列 | 资产库「批量套拍」 / `/omnimux-clip/api/recipe-batches*` | `clip_recipe_batch` | L1 | `Implemented` | 否（最多 20 个商品，支持取消与重试） |
| 为未上轨或工程素材生成带时间戳的 JPEG 网格拼图（支持精确 `times[]` 1–12 秒或 `fromSec`/`toSec` 区间，与 `count` 互斥）并回显 `visualNote.shots` 与已缓存 `mediaIndex` 摘要（支持 `inspirationId`、`productId`、`@inspiration/<id>`、`@asset/<id>`、`@product/<id>` 等受管引用） | `POST /omnimux-clip/api/media/contact-sheet` | `clip_look_media` | L2 | `Implemented` | 否（经 Host 媒体鉴权边界读取并输出 JPEG 拼图） |
| 按 SHA-256 内容摘要持久化保存、读取、检索或删除素材视觉笔记 | `/omnimux-clip/api/media/notes*` | `clip_note_media` | L1 | `Implemented` | 否（严格按内容摘要隔离，文件改写自动失效） |
| 在断网无头沙箱渲染 L2 代码动效镜头并管理热替换版本（`assets[]` 支持 `libraryAssetId`、`projectAssetId`、`productId`、`inspirationId`、`canvasNodeId`、`ref` 句柄或虚拟引用） | `/omnimux-clip/api/motion-clips*` | `clip_motion_clip` | L1 | `Implemented` | 否（`expectedVersion` 乐观锁防覆盖；沙箱断网与配额受控） |
| 分析工程台本（分句/停顿/口癖/关键词）、实时音频节拍与高光、SHA-256 单素材及整项目索引（`media_index`）、中英同义词跨模态检索（`search`）、确定性粗剪规划（`plan`）与时间轴自检优化方案（`improve`） | `GET /omnimux-clip/api/projects/:id/transcript` / `POST /omnimux-clip/api/media/index` / `POST /omnimux-clip/api/projects/:id/media/index-all` / `GET /omnimux-clip/api/projects/:id/search` / `POST /omnimux-clip/api/projects/:id/plan` / `POST /omnimux-clip/api/projects/:id/improve` / 编辑器本地分析 | `clip_analyze` | L2 | `Implemented` | 否 |
| 创建保存的独立原生空工程并绑定当前会话 `ownerSessionId` | 新建工程 / Host 工程 Store | `clip_create` | L1 | `Implemented` | 否 |
| 优先读可见原生投影（含 `trackOrder: "index-0-top"`、非音频轨 `zIndex` 与片段 `coordinateSpace`），亦可按工程 ID 查档、传 `atSec` / `view: "layers"` 按前到后顺序查活跃图层，或传 `draftId` 预览开放中影子草稿（Host 无头草稿跨重启保 24h，实时内存草稿保 2h，可选透出 `expiresAt`） | 编辑器原生快照 / `GET /omnimux-clip/api/projects/:id` | `clip_get` | L1 | `Implemented` | 否 |
| 诊断保存版本的黑场、重叠、素材缺失（含 Host 恢复归因、`mediaName`/`affectedClipIds`、可执行 `relinkGuidance`、顶层 `relinkSummary` 与 `unimportedUpstreams`）和越界 | Host 工程 Store / `POST /omnimux-clip/api/projects/:id/media/reconcile` | `clip_diagnostics` | L2 | `Implemented` | 否 |
| 原子执行一批原生剪辑或通过 `draft`（`stage`/`inspect`/`commit`/`discard`）在影子草稿多轮暂存（Host 无头草稿异步原子落盘 `0o600` 跨重启保 24h、单工程上限 8 份，实时内存草稿保 2h，摘要透出可选 `expiresAt`）并在 `commit` 时按净差分压缩为单步撤销或自动跳过无变更写入（`add_track` 回传 `index`/`zIndex`；放置/移动/裁切/文字/纯色层默认防重叠报错并列出冲突片段，显式传 `overwrite: true` 时受控覆写并返回 `overwritten` 回执；`set_transform`/`add_text`/`add_solid` 回传 `coordinateSpace`；含 `import_media` / `relink_media`、调色与风格 `set_grade`、定格 `freeze_frame`、倒放 `reverse_clip`、音画分离 `detach_audio`、复制 `duplicate_clip`、纯色图层 `add_solid`、序列规格/出入点 `set_sequence` / `set_in_out`、轨道独奏与电平推子 `set_track_state`、淡入淡出与语音增强 `set_volume`、变速曲线 `set_speed_ramp`、裁剪构图与推镜变换 `set_transform`、图形与包装模板、关键帧/文字动画、词级动态字幕、台本气口裁切、标记点、音频闪避与节拍卡点），无活跃租约且已存盘时支持经 OpenReel 核心 `ActionExecutor` 无头直装 | OpenReel 原生时间轴 / 实时命令 / 无头 `projectStore` / `GET /omnimux-clip/api/media-transfer/:token` | `clip_edit` | L1 | `Implemented` | 删除非空轨或清空时间轴需 `confirmDestructive: true`；版本漂移重连需 `allowVersionUpdate: true` |
| 打开明确指定的工程；前台命中则等待可见租约并返回 `status: "opened"`，目标会话在后台或传 `presentation: "background"` 时静默排队并返回 `status: "queued"` | 画布 Portal 或独立 Tab / `POST /omnimux-clip/api/live/consume-pending-opens` | `clip_open` | L1 | `Implemented` | 用户要求打开时调用 |
| 控制播放头、播放和选段 | 编辑器播放控制 / 实时命令 | `clip_view` | L1 | `Implemented` | 否 |
| 从预览读取并保存最多六帧真实合成 PNG（可见编辑器优先；无可见窗口时支持经隔离无头 Chromium + OpenReel `VideoEngine` 渲染已保存 `projectId` 与影子草稿 `draftId`；可选 `autoOpen: true` 自动打开未开启工程，默认 `false`） | 编辑器预览 / 无头 Chromium `VideoEngine` / 实时命令 | `clip_snapshot` | L2 | `Implemented` | 否 |
| 导出版本化 MP4（可选 `autoOpen: true` 自动打开未开启工程，默认 `false`；可选无损多画幅智能裁切 `aspectShape` + `reframe`、`rangeOnly` / `fromSec` / `toSec` 区间导出，以及 `loudnessTargetLufs` / `truePeakLimitDbtp` 做 Host 两遍 FFmpeg 响度标准化；落盘前自动执行 Host 异步无头技术解码核验，于 `output.verification` 区分技术结果与人工 `remainingChecks`，坏片以 `export-verification-failed` 阻断，FFmpeg 缺失标为 `blocked`），分别回报成片落盘与画布提交 | WebCodecs / Host 流式上传 / Host FFmpeg 裁切、两遍 `loudnorm` 与解码核验 / Workflow 版本提交 | `clip_export` | L1 | `Implemented` | 用户明确要求导出并传 `confirm: true` |
| 播放指针拖拽 (Scrubbing) | 播放控制器 | — | UI-Only | `UI-Only` | 豁免（手工拖动） |

只读剪辑查询与画布绑定合成节点保持当前画布工作面；独立工程无头 `clip_edit` 实际落盘后按受控自动跟随切至 `omnimux-clip:studio`（携带 `mode: "standalone"`，画布绑定返回 `mode: "canvas"`），显式导航用 `clip_open`。未物化节点报告 `project-not-materialized`。按 `AMBIGUOUS_TARGET` 的候选定位，可用 `windowInstanceId` 消歧。同窗保活画布的候选标记 `visible: false`。无认证窗口报告 `EDITOR_OFFLINE`，入口不可见或预览尚未就绪按实际状态返回 `EDITOR_NOT_VISIBLE` 或 `PREVIEW_NOT_READY`。当其他会话的前台窗口持有目标工程的活租约时，无头 `clip_edit` 拒绝写盘并返回 `EDITOR_LEASE_ACTIVE`。`clip_open` 命中非当前活跃会话或传 `presentation: "background"` 时不抢焦点，返回 `{ status: "queued", visible: false }` 并由客户端在切入目标会话时恢复。实时 `clip_get` 提供 `revision` 和 `revisionEpoch`，供同目标的 `clip_edit` 或指定版本的 `clip_export` 作为 `baseRevision` 和 `baseRevisionEpoch`。世代变更后，旧规划返回 `REVISION_CONFLICT`，可用原 `requestId` 查已执行请求。`autoOpen` 进入目标工程时，客户端会等待进行中的租约登记，复核目标后才领取命令。画布手工导出和 `clip_export` 共用 Host 的导出世代和任务号，文件落盘与画布回写各有独立状态。[错误与工具参数](clip-live-control.md#租约命令与失败)

十八个工具的 schema 使用 DSH Host 支持的子集。`clip_get` 的 `revision` 和 `revisionEpoch` 是必填整数，实时读取另返回可选字符串 `windowInstanceId`。实时工具在执行时校验领域范围和窗口身份。[工具入参与编辑行为](clip-live-control.md#工具入参与编辑行为)

---

### 3.8 `omnimux-market`（插件·技能·专家·连接器广场）
- **功能域**：技能市场、DSH 插件库、Plaza 专家召唤、MCP 连接器管理。
- **状态**：双面就绪 (已实装 15 个多域工具；专家仅按用户显式请求或自行选择触发，不主动引导选择角色)。

| 业务功能描述 | 对应 UI 交互 / HTTP 路由 | Agent 工具名称 (`Tool Name`) | 分级 | 状态 | 破坏性 confirm |
|---|---|---|---|---|---|
| 搜索 SkillHub 技能库 | 市场一级页技能 Tab | `skillhub_search` | L1 | `Implemented` | 否 |
| 安装指定 Skill 到本地环境 | 卡片一键安装按钮 | `skillhub_install` | L1 | `Implemented` | 否 |
| 列出已安装在本地的技能清单 | 已安装 Tab | `skillhub_list` | L1 | `Implemented` | 否 |
| 卸载已安装的本地技能 | 技能卡片卸载按钮 | `skillhub_uninstall` | L1 | `Implemented` | 否（可重装；受保护技能拒绝，卸载后需重启生效） |
| 搜索 Plaza 本地专家与专家团队 | 专家馆搜索栏 | `plaza_search` | L1 | `Implemented` | 否 |
| 召唤并持久化专家到当前会话 | 专家卡片召唤按钮 | `plaza_summon` | L1 | `Implemented` | 否 |
| 静默安装 Plaza 专家/技能包 | 市场内部安装 | `plaza_install` | L2 | `Implemented` | 否 |
| 搜索 DSH 插件市场 | 插件市场 Tab | `plugin_search` | L1 | `Implemented` | 否 |
| 安装指定 DSH 官方/社区插件 | 插件卡片安装按钮 | `plugin_install` | L1 | `Implemented` | 否 |
| 卸载已安装的 DSH 插件 | 插件卡片卸载按钮 | `plugin_uninstall` | L1 | `Implemented` | 否（可重装；核心内置包受保护拒绝，卸载后需重启生效） |
| 列出当前 Profile 已装插件列表 | 插件管理面板 | `plugin_list` | L1 | `Implemented` | 否 |
| 搜索 MCP 连接器市场 | 连接器 Tab | `connector_search` | L1 | `Implemented` | 否 |
| 安装已打包 MCP 连接器 | 连接器卡片安装按钮 | `connector_install` | L1 | `Implemented` | 否 |
| 卸载已安装的 MCP 连接器 | 连接器卡片卸载按钮 | `connector_uninstall` | L1 | `Implemented` | 否（可重装；内置受保护连接器拒绝，卸载后需重启生效） |
| 列出当前已配置的 MCP 连接器 | 连接器管理面板 | `connector_list` | L1 | `Implemented` | 否 |
| 市场分类 Tab 切换 | 顶部 Tablist | — | UI-Only | `UI-Only` | 豁免 (前端导航状态) |

---

### 3.9 `omnimux-accounts`（已退役，并入 `omnimux-social`）
> 已在 Stage 3 (`#566`) 正式退役；社媒账号矩阵管理已由 `omnimux-social`（见 `3.20`）承接，`omnimux` Core Hub 保留 `/omnimux/accounts*` 与 `omnimuxAccounts`，供原有账号接口的调用方使用。

---

### 3.10 `omnimux-analytics`（遥测与上游分析）

客户端注册历史舞台与工作台页签追踪器。Host 通过 `POST /omnimux-analytics/event` 接收页面与页签事件，通过 `GET /omnimux-analytics/local-funnel` 返回本机去标识化按日漏斗汇总；前两个工具通过中枢 `omnimuxAnalytics` 服务读取上游数据，第三个工具读取本机汇总。社媒运营的本地看板与 `social_analytics` 使用社媒服务，见 3.20 节。

| 业务功能描述 | 对应 UI 交互 / HTTP 路由 | Agent 工具名称 (`Tool Name`) | 分级 | 状态 | 破坏性 confirm |
|---|---|---|---|---|---|
| 读取日指标与帖子。帖子按平台分页，时间窗和账号仅用于日指标 | 中枢服务 `dailyMetrics` 和 `posts` | `analytics_query_metrics` | L2 | `Implemented` | 否 |
| 返回数据源可用性和上游载荷。传入 `includeTopPosts: false` 时只查日指标 | 同上，可省略 `posts` | `analytics_get_summary` | L2 | `Implemented` | 否 |
| 读取本机最近 7、14 或 30 天的去标识化按日自动化漏斗整型计数汇总，默认 7 天（G5 北极星指标） | `GET /omnimux-analytics/local-funnel` | `analytics_get_local_funnel` | L1 | `Implemented` | 否 |

中枢服务缺失时返回 `needs-hub`（503）。部分来源出错时保留成功数据和 `errors`，并设置 `partial: true`。请求的来源全部失败时抛出 502 错误。

---

### 3.11 `omnimux-video`（视频计算引擎）
- **功能域**：Headless 纯后端视频解析、深度图预估、本地智能抠像、AI 逆向提示词拆解。
- **状态**：双面就绪 (已实装 5 个计算工具)。

| 业务功能描述 | 对应 UI 交互 / HTTP 路由 | Agent 工具名称 (`Tool Name`) | 分级 | 状态 | 破坏性 confirm |
|---|---|---|---|---|---|
| 执行 FFmpeg 基础转码、切片、画面裁切、多镜像素切分、重定时（含本地静图推拉与运动曲线 DTW）、并排对比/像素差评分/慢放揭秘、自适应切点与 11 类转场检测（`extractFrames: false` 且未开启 `extractShotFrames` 时可省略 `dest`）、确定性画面取证、分层 `VIDEO.md` 视觉调研、叠加层清除、动作驱动分段/严格拼接、纯 JS 音频取证与 `mp3`/`m4a`/`wav` 提取重编码、可选 ONNX 音轨分离及本地人像/绿幕抠像（共 24 项子能力；只读子能力可省略 `dest`） | 内部处理引擎 | `video_process` | L1 | `Implemented` | 否 |
| 提取视频关键帧并生成深度图序列 | 深度预估管线 | `video_depth` | L2 | `Implemented` | 否 |
| 本地人像（MODNet ONNX）与绿幕色度（FFmpeg）智能抠像，支持透明/绿幕/纯色/虚化/遮罩输出 | 视频节点「智能抠像」 / `/api/workspaces/:id/video-matting` | `video_matting` | L2 | `Implemented` | 否 |
| 分析视频场景、镜头运镜与色彩，支持可选融合 `video_forensics` 与 `audio_analyze` 确定性取证及反幻觉封顶；透传 `sessionId` 供中枢按优先级解析模型 | AI 视频分析服务 | `video_analyze` | L2 | `Implemented` | 否 |
| 逆向拆解视频生成结构化提示词；透传 `sessionId` 供中枢按优先级解析模型 | 提示词工程管线 | `video_reverse_prompt` | L2 | `Implemented` | 否 |

---

### 3.12 `omnimux-video-preview`（已退役，并入 `omnimux-viewer`）
> 已在视图插件合并后退役；媒体内联播放与文件预览能力由 `omnimux-viewer`（见 `3.14`）的 `display_file` 承接。

---

### 3.13 `omnimux-avatar`（已退役，演进为 `omnimux-influencer`）
> 原基础数字人插件已退役并移除；完整角色设计、多视图派生与动作视频能力由 `omnimux-influencer`（见 `3.19`）承接。

---

### 3.14 `omnimux-viewer`（全能媒体渲染与文件预览）

- **功能域**：在对话流与「图像生成」Tab 内联渲染图片、视频、音频、PDF、Office 与 HTML 文件（上游 Crosery/dsh-viewer 的 OmniMux fork，见该插件 `VENDOR.md`）。
- **双面交付**：UI 面为工作台 `omnimux:media-viewer` Tab 与 `display_file` 工具卡片；Agent 面为 Host `ctx.tools.register('display_file')`。

| 业务功能描述 | 对应 UI 交互 / HTTP 路由 | Agent 工具名称 (`Tool Name`) | 分级 | 状态 | 破坏性 confirm |
|---|---|---|---|---|---|
| 在 Web 界面就地渲染一个文件（图片/视频/音频/PDF/Office/HTML） | 图像生成 Tab / `display_file` 工具卡片 / `/omnimux-viewer/asset` | `display_file` | L2 | `Implemented` | 否 |
| 全屏顶层图片预览、标注与就地编辑闭环（`#1133`） | `FullscreenImagePreview.jsx` / `annotation-canvas.js` / `direct-submit.js` | — | UI-Only | `UI-Only` | 豁免（顶层覆盖层交互） |

---

### 3.15 `omnimux-tiktok-selection`（TikTok 跟爆选品工作台）

- **功能域**：多源选品发现（热销榜 / 关键词检索 / 外部 CSV·JSON 快照导入）、商品详情与 Top-10 带货参考视频、三闸批量选品漏斗（G1 量化增速初筛 → G2 商品卡占比核验 → G3 本地风险词 + 排除品类 + Hub `headlessSkill` 合规审计）、选品库沉淀与状态流转、爆款脚本/3:4 图片/9:16 视频素材生成与一键同步至 `omnimux-products`、定时自动选品与执行审计、品牌词/敏感词治理及运行配置。
- **存储**：`$DSH_HOME/omnimux/tiktok-selection/`。
- **状态**：已实装 18 个工具（双面齐备，与 `/omnimux/tiktok-selection/*` HTTP 路由共享同一 `Dispatcher` 与 `Store`）。

| 业务功能描述 | 对应 UI 交互 / HTTP 路由 | Agent 工具名称 (`Tool Name`) | 分级 | 状态 | 破坏性 confirm |
|---|---|---|---|---|---|
| 按站点、类目与本地排序查询热销榜候选商品（支持会话缓存与强制刷新） | 选品发现热销榜 / `POST /omnimux/tiktok-selection/discovery/rank` | `tiktok_selection_query_rank` | L2 | `Implemented` | 否 |
| 按关键词、销量、佣金率与达人数检索商品（支持会话缓存与强制刷新） | 选品发现关键词 / `POST /omnimux/tiktok-selection/discovery/search` | `tiktok_selection_search_products` | L2 | `Implemented` | 否 |
| 导入外部 CSV 或 JSON 选品快照 | 导入快照弹窗 / `POST /omnimux/tiktok-selection/discovery/import` | `tiktok_selection_import_snapshot` | L1 | `Implemented` | 否 |
| 按独立作用域查询商品详情、Top-10 带货视频或商品评价（带会话缓存） | 商品详情抽屉分页签 / `POST /omnimux/tiktok-selection/discovery/detail` | `tiktok_selection_get_product_detail` | L2 | `Implemented` | 否 |
| 执行三闸 1 页试拉与成本/截断预估 | 三闸试拉弹窗 / `POST /omnimux/tiktok-selection/gate/dry-run` | `tiktok_selection_gate_dry_run` | L2 | `Implemented` | 否 |
| 创建并执行三闸批量选品任务（G1→G2→G3） | 新建三闸任务 / `POST /omnimux/tiktok-selection/tasks` | `tiktok_selection_create_task` | L1 | `Implemented` | 否 |
| 查询三闸选品任务列表与漏斗统计 | 三闸任务列表 / `GET /omnimux/tiktok-selection/tasks` | `tiktok_selection_list_tasks` | L2 | `Implemented` | 否 |
| 查询单个三闸任务详情、日志与逐条判定证据 | 任务详情与证据抽屉 / `GET /omnimux/tiktok-selection/tasks/:id` | `tiktok_selection_get_task` | L2 | `Implemented` | 否 |
| 控制三闸任务（停止、重试未完成、复制再跑、单行改判或删除行） | 任务操作栏与行菜单 / `POST /omnimux/tiktok-selection/tasks/:id/control` | `tiktok_selection_control_task` | L1 | `Implemented` | 条件 (`rowAction=delete` 需 `confirm: true`) |
| 多维条件查询选品库与素材中心列表 | 选品库 / 素材中心 / `GET /omnimux/tiktok-selection/library` | `tiktok_selection_list_library` | L2 | `Implemented` | 否 |
| 经风险词过滤与去重后批量写入选品库 | 加入选品库按钮 / `POST /omnimux/tiktok-selection/library/ingest` | `tiktok_selection_ingest_products` | L1 | `Implemented` | 否 |
| 批量更新评估状态/备注或补齐 30 天渠道占比 | 批量改状态/补渠道 / `POST /omnimux/tiktok-selection/library/status` | `tiktok_selection_update_status` | L1 | `Implemented` | 否 |
| 批量移除选品库中的商品记录 | 批量移除确认框 / `POST /omnimux/tiktok-selection/library/remove` | `tiktok_selection_remove_products` | L1 | `Implemented` | 是 (`confirm: true`) |
| 生成视频脚本、3:4 带货图、9:16 短视频或同步商品库 | 素材工坊 / `POST /omnimux/tiktok-selection/assets/generate` | `tiktok_selection_generate_assets` | L1 | `Implemented` | 否 |
| 创建、更新、启停、立即执行或删除定时自动选品任务 | 自动选品定时任务 / `POST /omnimux/tiktok-selection/schedules` | `tiktok_selection_manage_schedule` | L1 | `Implemented` | 条件 (`action=delete` 需 `confirm: true`) |
| 查询自动选品执行审计记录 | 自动选品执行记录 / `GET /omnimux/tiktok-selection/runs` | `tiktok_selection_list_runs` | L2 | `Implemented` | 否 |
| 查询、新增、更新、启停或删除品牌词与敏感词 | 风控词表 / `POST /omnimux/tiktok-selection/risk-words` | `tiktok_selection_manage_risk_words` | L1 | `Implemented` | 条件 (`action=delete` 需 `confirm: true`) |
| 读取、更新或重置并发数、素材上限、排除品类与默认策略 | 系统配置面板 / `POST /omnimux/tiktok-selection/settings` | `tiktok_selection_manage_settings` | L1 | `Implemented` | 否 |
| 列设置显隐弹出层、抽屉开关与复选框勾选状态 | 表格列设置与勾选栏 | — | UI-Only | `UI-Only` | 豁免 (前端局部交互状态) |

---

### 3.16 `omnimux-pibrowse`（已退役，并入 `omnimux-social`）
> 已在 Stage 3 (`#566`) 正式退役；隔离指纹浏览器运行态、代理、规则与扩展协同能力已并入 `omnimux-social`（见 `3.20`）。

---

### 3.17 `omnimux-bots`（Bot 会话与任务）

创建 Bot 时，桌面与工具入口都按工作区编号查找默认环境的主目录。提交 Bot 绑定前会复核主目录。发现变化时拒绝创建，只尝试取消和归档本次新建、仍未被接管的空会话。Bot 会话使用该目录，独立于项目的会话列表。指定额外目录仍需原有审批。

评估是否压缩历史时，跨供应商使用辅助模型须同时核对会话归属和本次读取的委派记录。私密委派或无法核实的委派保留在当前会话模型，包括只记录收件任务的便签和追问答复，以及无法逐条核实的群聊转发和批量转发。完成委派或重启不会解除此限制。原委派审批仅适用于原投递。

项目更换目录后，已有 Bot 会话保留原目录。新建普通会话时，按最终使用的目录检查私密 Bot 和私密归档，包含默认任务、续部与新建后台任务会话。新设或变更私密目录时，同样核对仍在使用的普通会话目录。会话未加载时按编号查询已保存的会话头。目录冲突或无法核实时拒绝新绑定，不移动文件，不修改已有会话。后台任务和移到后台后接替前台的会话都在登记前再次核对实际目录。群聊成员和转发会话先准备并核对目录，再登记或轮换。拒绝时保留原会话和可写目录，不将未建成的会话登记为当前会话。只清理本次新建、仍为空且未被接管的候选会话。重启后未完成绑定的委派发生冲突时保持待核查。创建请求预留期间项目换目录，须重选并发起新请求。重启后仍校验原目录。旧请求缺少目录摘要时，只有原生会话头能核实目录才可继续。

| 业务功能描述 | 对应 UI 交互 / HTTP 路由 | Agent 工具名称 (`Tool Name`) | 分级 | 状态 | 破坏性 confirm |
|---|---|---|---|---|---|
| 主对话或群成员会话可发起或分叉当前 Bot 的后台任务（≤60% 上下文且同目录自动分叉，支持额外 `workdir` 审批），完成后向核验过的目标回报。群成员退出或原目标失效时保留任务结果，不改投私聊 | Bots → 新建后台任务 / `POST /omnimux/bots` (`createTask`) | `omnimux_bot_start_task` | L1 | `Implemented` | 否 (外部目录走审批) |
| 主对话或群成员会话向本 Bot 在当前对话中的后台任务继续投递（支持 `mode`：`queue` 排队 / `steer` 插话 / `interrupt` 仅打断当前回合再转向并保留运行中作业与收件箱），保留活跃子进程。普通委派先保存修订，调度器在原轮结束且允许继续时投递。相同请求重试核对原修订，其他后台任务核对原生会话回执 | 后台任务面板 → 继续发送 / `POST /omnimux/bots/tasks/:taskId/send`（可选 `requestId`、`mode`） | `omnimux_bot_task_send` | L1 | `Implemented` | 否 |
| 主对话或群成员会话可停止本 Bot 在当前对话中的后台任务，清理待决审批与子进程并唤醒等待父任务 | 后台任务面板 → 停止任务 / `POST /omnimux/bots/tasks/:taskId/stop` | `omnimux_bot_task_stop` | L1 | `Implemented` | 否 |
| 主对话或群成员会话可列出本 Bot 在当前对话中的任务 ID、标题、状态、开始时间，以及协调库中的活跃委派阶段、阻塞原因与超时等待告警（无委派时保持原输出，按会话与隐私作用域过滤） | 后台任务列表 / `GET /omnimux/bots/tasks` | `omnimux_bot_task_list` | L2 | `Implemented` | 否 |
| 主对话或群成员会话可分页读取本 Bot 在当前对话中的后台任务最新回复或持久化报告 | 后台任务详情 → 读取报告 / `GET /omnimux/bots/tasks/:taskId/report` | `omnimux_bot_task_read` | L2 | `Implemented` | 否 |
| 向非隐私 Bot 委派任务并拒绝环路。Bot 私聊与后台任务调用须显式传入 `deliver_to`（`me` 或 `user`），群聊省略该参数并固定按群内返回处理。返回调用方时登记等待，忙时独立后台会话绑定完成再投递。普通委派区分排队、已接收、持久化未确认、待核验和终态，同一 `request_id` 重试返回原回执。空闲时按原投递补记漏收的终态和嵌套报告。工具效果不明时保留待核验及新修订，向普通调用方发送去重提醒。群内委派的 15 秒等待上限包含成员排队时间，超时返回 `working` | 调度视图 → 1v1 委派 / `coordination.sqlite` | `omnimux_bot_delegate` | L1 | `Implemented` | 否 |
| 受托方向发起方反问时先登记等待，保留原投递直至回合结束。工具结果不明时即使已有答复也要先核验。独立后台委派只允许绑定后的任务会话反问 | 调度视图 → 等待追问 / `coordination.sqlite` | `omnimux_bot_ask_back` | L1 | `Implemented` | 否 |
| 保存协作任务的反问答复，按目标工单实际状态返回执行中、排队、待核验、失败或仍在等待等反馈 | 调度视图 → 回复追问 / `coordination.sqlite` | `omnimux_bot_answer_work` | L1 | `Implemented` | 否 |
| 取消正在执行或等待中的协作委派链并在必要时通知等待方 | 调度视图 → 取消协作 / `POST /omnimux/bots/works/:workId/cancel` | `omnimux_bot_cancel_work` | L1 | `Implemented` | 否 |
| 向团队成员投递零唤醒静默便签（仅在目标下次真实唤醒首步附带） | 调度视图 → 静默便签 / `coordination.sqlite` | `omnimux_bot_note` | L1 | `Implemented` | 否 |
| 列出团队全部 Bot（隐私 Bot 对他人脱敏占位）、实时状态、分组、可见群聊与活跃委派摘要；指定 `bot` 时返回完整配置、所属群聊与未截断岗位指令；指定 `work` 时按编号或单号查询委派阶段与排队阻塞（对隐私或不存在工单统一拒绝） | Bots 列表 / `GET /omnimux/bots/state`、`GET /omnimux/bots/bots/:id` | `omnimux_bot_list` | L2 | `Implemented` | 否 |
| 仅主 Bot 可用：创建新 Bot（名称、角色、指令、可选模型/思考强度、剪影头像编码、目录、技能目录与开场简报；省略头像时自动生成）并返回已生效配置摘要 | 新建 Bot / `POST /omnimux/bots/bots` | `omnimux_bot_create` | L1 | `Implemented` | 否 (外部目录走审批) |
| 修改自身或（主 Bot）非隐私 Bot 的名称、角色、颜色、剪影头像、指令、模型、思考强度、目录与技能来源目录并返回已生效配置摘要 | Bot 设置与编辑 / `PATCH /omnimux/bots/bots/:id` | `omnimux_bot_update` | L1 | `Implemented` | 否 (外部目录走审批) |
| 仅主 Bot 可用：立即中止目标非隐私 Bot 的运行回合或后台任务并静默记录原因 | 停止 Bot / `POST /omnimux/bots/bots/:id/stop` | `omnimux_bot_stop` | L1 | `Implemented` | 否 |
| 查询可用于 Bot 的模型清单（含本地 CLI 引擎与思考强度档位） | 模型选择器 / `GET /omnimux/bots/models` | `omnimux_bot_list_models` | L2 | `Implemented` | 否 |
| 仅主 Bot 可用：按精确 ID 删除一个空白侧栏分组（不移动或删除条目） | 侧栏分组清理 | `omnimux_bot_delete_section` | L1 | `Implemented` | 否 (仅删除空分组，不移动或删除条目) |
| 枚举指定工作区或查看 Bot 已绑定生效技能及断链、循环符号链接、无效元数据告警（工具侧附带声明式能力预检 `requires_tools`/`requires_models`/`requires_env_profile` 与需审批/付费提示的候选替代；隐私 Bot 对他人拦截） | 检查器技能来源 / `GET /omnimux/bots/skills`、`POST /omnimux/bots/skills/scan`（HTTP 仅扫描诊断） | `omnimux_bot_workspace_skills` | L2 | `Implemented` | 否 |
| 列出、查看、校验或（仅主 Bot）保存与删除共享非敏感运行环境配置和声明式探针（删除需二次确认并清理 Bot/群绑定） | 团队设置「运行环境」 / `GET/POST /omnimux/bots/env-profiles`、`DELETE /omnimux/bots/env-profiles/:id`、`POST /omnimux/bots/env-profiles/:id/check` | `omnimux_bot_env` | L1 | `Implemented` | 条件 (`action=delete` 需 `confirm: true`) |
| 原子创建完整 Bot 团队（主 Bot，预检与前置目录审批、失败仅回滚新建实体），查看三态就绪度（含技能声明式能力预检与 `pendingUserConfirmation`）或记录业务验证证据 | 群聊抽屉「团队就绪状态」 / `POST /omnimux/bots/teams`、`GET /omnimux/bots/teams/:id/readiness`、`POST /omnimux/bots/teams/:id/readiness/check`、`POST /omnimux/bots/teams/:id/readiness/verify` | `omnimux_bot_team` | L1 | `Implemented` | 否 |
| 在受控工作区内异步检索文件路径或正文（覆盖 `.agents`/`.venv`/`.dsh` 等非噪声隐藏目录与有效符号链接，带环检测与逐项隐私拦截） | `POST /omnimux/bots/workspace/search` | `omnimux_bot_workspace_search` | L2 | `Implemented` | 否 |
| 仅主 Bot 可用：新建 2 至 12 名非隐私成员群聊，配置管理员、回复模式、公告、工作目录与共享技能目录并返回完整成员名映射与配置回执 | 新建群聊 / `POST /omnimux/bots/groups` | `omnimux_bot_group_create` | L1 | `Implemented` | 否 (外部目录走审批) |
| 主 Bot 或群管理员可用：修改群聊名称、成员、管理员、回复策略与公告（目录、技能目录与分组仅主 Bot 可改）并返回完整成员名映射与配置回执 | 群聊设置 / `PATCH /omnimux/bots/groups/:id` | `omnimux_bot_group_update` | L1 | `Implemented` | 否 (外部目录走审批) |
| 仅主 Bot 可用：永久删除群聊并清理账本记录与进行中的成员回合 | 删除群聊确认框 / `DELETE /omnimux/bots/groups/:id` | `omnimux_bot_group_delete` | L1 | `Implemented` | 是 (`confirm: true`) |
| 向群聊投递请求、邀请或只读通知，可传 `request_id` 复查同一次发送。请求模式可附 `report_back` 取得群结算回执 | 群聊输入框 / `POST /omnimux/bots/groups/:id/post`（可选 `requestId`） | `omnimux_bot_group_post` | L1 | `Implemented` | 否 |
| 按消息序号、向上翻页游标或关键词查询群聊账本历史消息 | 群聊记录与检索 / `GET /omnimux/bots/groups/:id/rows` | `omnimux_bot_group_read` | L2 | `Implemented` | 否 |
| 跨回合分页或按关键词检索当前 Bot 私有 1v1 对话或可见群聊历史 | Bot 历史检索 | `omnimux_bot_read_own_chat` | L2 | `Implemented` | 否 |
| 仅群成员会话内可用：维护群聊任务看板（`open`、`update`、`complete`、`cancel`、`show`） | 群任务看板 / `POST /omnimux/bots/groups/:id/tasks` | `omnimux_bot_group_task` | L1 | `Implemented` | 否 |
| 查看或维护群聊共享待办清单（`list`、`add`、`check`、`remove`、`clear`，上限 100 项） | 群待办清单 / `POST /omnimux/bots/groups/:id/todos` | `omnimux_bot_group_todo` | L1 | `Implemented` | 否 |
| 查看（含归属、交付物、阻塞项、`assigned_to_me`，完成或全阶段通过时附带 `pendingUserConfirmation` 与交接引导）、成员自报本人任务（`report`）或推进（主 Bot 与群管理员）群聊分阶段目标生命周期（12 个动作，区分 `session-scope-mismatch` / `forbidden` / `not-found`） | 群目标面板 / `POST /omnimux/bots/groups/:id/goal` | `omnimux_bot_group_goal` | L1 | `Implemented` | 否 |
| 在自有、群聊或团队长期记忆中新增或替换一条事实（支持主题、`until` 与置顶） | 记忆面板 / `POST /omnimux/bots/memory/add`、`POST /omnimux/bots/memory/edit` | `omnimux_bot_remember` | L1 | `Implemented` | 否 |
| 从自有、群聊或团队长期记忆移除一条错误或过期条目并记录变更日志 | 记忆面板 / `POST /omnimux/bots/memory/forget` | `omnimux_bot_forget` | L1 | `Implemented` | 否 |
| 检索自有、群聊与团队长期记忆或读取指定主题与索引 | 记忆面板 / `GET /omnimux/bots/memory` | `omnimux_bot_recall` | L2 | `Implemented` | 否 |
| 将本地 CLI 智能体的待审批操作桥接至用户审批弹窗并回传允许或拒绝决议 | 审批卡片 / 本地 CLI MCP 审批桥 | `omnimux_bot_approve_cli_action` | L1 | `Implemented` | 是 (按动作一次性审批) |

工具入参除 `omnimux_bot_start_task`（`title`、`brief`）外，涵盖 M1 团队配置、M3 多 Bot 群聊、M4 长期记忆、M6 本地 CLI 审批桥、跨工作区技能发现、共享运行环境配置、声明式团队蓝图与三态就绪检测以及受控工作区文件与内容检索全量工具（共 33 项，均声明 `output: { schema, render }`）。DSH 0.4.0-rc.1 通过 `ctx.tools.include` 提供按会话动态筛选的工具源，`get` 与 `getAll` 按当前角色和会话范围判断主对话、群聊与本地 CLI 工具的可见性。缺少作用域时不提供 Bot 工具，执行时再次校验权限，成员隐私开关与引擎切换仅允许用户经 HTTP 修改，群聊删除必须提供 `confirm: true`。[Bot 插件说明](../../plugins/omnimux-bots/README.md)

- 群聊发送的工具、HTTP 与原生入口共用持久化和成员投递服务。HTTP 发送与工具使用各自的请求标识，同一调用方在同一群内用同一标识重复提交一致的内容时查回原序号。原生入口按群、原会话和消息标识逐条核对拆批投递，已入账的用户消息只补缺失回显。未确认的原批次保留待核验。新标识的引用即使同文也单独核对，已舍弃的引用标识不用于恢复内容。原生失败恢复使用 `POST /omnimux/bots/groups/:id/relay-retry` 和原生发送记录的 `id`。该路由仅恢复当前群内的原始发送或补回显，不能替其他来源创建新消息。
- `omnimux_bot_group_post` 和 HTTP 新投递遇到正在停止的收件人时返回冲突，不消耗新请求标识。停止完成后可重试。单成员停止保留其他成员的正常投递。停止前发起的旧核验不能重新唤醒该成员。有序群帖停止时解除对旧会话读取、挂载和图片能力查询的等待。若宿主仍在挂载某位已停止成员的会话，新帖中该成员的邀请保留为待核验，其他成员可继续回复。挂载完成后可单独继续该邀请。若挂载由权限设置等其他入口发起，停止后再次准备成员会话时，对冷读取和挂载的等待受群回复宽限期限制，默认 15 秒。
- `omnimux_bot_group_goal` 的停止操作与群停止入口会继续清理未挂载成员的工单。真实取消失败时会向调用方报告 `unavailable`，已写入的目标终态保留。需单独回报主 Bot 时，既有通知会标明成员取消未确认。`omnimux_bot_task_stop` 和对应 HTTP 停止操作同样区分未挂载和取消未确认。单任务原生取消失败后，在当前宿主内通过任务停止工具或 HTTP 重试仅重新取消原任务会话，不重复结算。
- 普通委派恢复在唤醒原消息前持久登记投递标识。登记失败时不唤醒，能写入暂停状态时转为待核验并继续恢复其他会话。可恢复的首次挂载错误最多复查一次，仅在原消息匹配且可以安全执行时唤醒。唤醒后持久化未确认时保留待核验和新修订，后续重启不凭旧排队记录再次自动执行。原生领取后尚未消费就中断时，恢复和追加回复均保持原投递待核验。单项继续仍需原队列核对。
- Hub 挂入 Bot 服务时，先注册 HTTP 路由和变更订阅，再用现有 `omnimux:bots-changed` 通知已连接的客户端重读快照。
- 群账本启动校对首次遇到 `EIO` 时，先检查其余群，再为本轮出错的群共用一次 50 毫秒等待，逐群复查一次。修复进行中或写入结果不明时，读取群历史不截断账本。回滚失败时保留已缓存的确认记录。账本冲突、写入结果不明（含账本尾部截断或同步失败）和群状态保存失败不自动重试。仅按原帖和成员工单恢复投递，未成帖的原生输入仍按原批次核验。
- 首次打开账本修复不完整的尾行时，截断后需同步到磁盘。截断或同步失败后，历史仍可显示完整记录，本次运行中原帖及原生消息回执均按 `unknown-delivery` 处理，不再自动校对该账本。
- 重启时最多同时等待三个群的工单核验，已恢复回合触发的复查和唤醒共用该队列，同一群按原帖顺序处理。启动核对共用 9 秒，单次原生读取或唤醒确认限 3 秒，仅超时读取可再试一次。超时保留原投递键，晚到的结果不能补写或唤醒。已登记唤醒的同一条原生输入不重复执行唤醒。唤醒确认未完成时，原生内存中的结果不能直接写入群账本。
- HTTP 主对话和指定任务的显式发送、创建任务的开场说明、任务面板直接追发在原生准入、观察和写盘确认之间共用 15 秒。超时返回 `unknown-delivery`，同一请求仅在原会话取证。超时后不再准入旧请求的新输入，已入队消息保持原状。开场说明超时不撤销已建任务，同请求核对不重复创建任务。创建 Bot 的可选欢迎说明仍沿用原生等待，不套用上述时限。普通委派的追问仍以修订保存为回执。
- `omnimux_bot_group_post` 的 `report_back` 在补登记和结算时都按原 Bot、父工单及任务或群回合校验。已指定工单不替换，移交任务可沿用原工单。群来源还需与账本原帖的父工单一致。主对话发起的请求仍回到原主对话。
- 补登记或结算缺少调用记录的旧回报时，来源已结束或无法确认则回报工单标记 `stopped`，成员邀请独立处理。已有调用错绑时关闭等待，保留已读停止记录，不投递正文。正确绑定后父工单才结束时，结果仍可归档（`archived`），不产生未读消息。保存长回报前检查来源，异步保存返回后再核对。
- 已经等待错绑回报的工单解除该等待时，保留其他必要等待。阻塞解除后，已有的合法未读结果按原队列调度。若没有其他结果或必要等待，主对话回到空闲，无法确认完成的群回合转为待核验，不再阻塞群工作。
- `omnimux_bot_group_post` 启用 `report_back` 时，按原帖、受邀成员会话、工具调用及作业标识跟踪跨回合的原生后台作业。首轮结束后等待最多 10 分钟，已知作业全部结束后等待匹配通知最多 15 秒。跟进回合完成前不以进度结案。重叠邀请的定向回复分别归入原回报，独立结算。按原生事件时间核算热重载后的剩余时限。超时或中断时不重新执行作业，重启仅按原会话记录核实终稿。
- `omnimux_bot_delegate` 在群内重试时先按当前规则查找回执。若编号冲突，仅用原调用助手、原群、原编号和旧版规范化参数核对已送达的旧记录。接收人、任务正文、原执行时机和追问引用必须一致。只返回现存回执，不补发或改写记录。新请求和私聊的判定不变。
- `omnimux_bot_delegate` 的嵌套汇总优先使用子工单的受管结果文件。文件不可用时，核对同一父子工单、调用、版本、结算时间、结果类型、摘要和长度后，可从父工单已有回执恢复全文。若无法核实则保留摘要和截断提示。工具输入与返回字段保持不变。
- 群聊投递待核验（`room_delivery_unknown`）使用 `POST /omnimux/bots/works/:workId/resume` 的单项核验路径。Host 只从原 Session 核对已尝试的投递，未证实的投递保持待核验。自动补发限于新格式中可确认尚未尝试的群投递意图。空闲原生会话有多条待处理输入时保留原队列。单项核验可以继续尚未发出的结果汇总。

---

### 3.18 `omnimux-browser`（浏览器协作扩展与桥接服务）

- **功能域**：为桌面端 Agent 与 Chrome/Firefox 扩展提供本地 WebSocket 桥接、页面结构化快照/定位与受控交互（点击、输入、按键、滚动、导航、标签页、剪贴板、文件上传、视口截图）以及侧边栏与悬浮工作台对话协作能力。
- **存储**：`$DSH_HOME/ext-bridge-token` 与会话状态（`$DSH_HOME/browser-sessions/`）。
- **动态注册规则（Issue #240 / PR #149）**：全部 `browser_*` 工具仅在扩展连接就绪后通过 `createBrowserToolRegistrar` 注册；`browser_screenshot` 仅当 `caps.screenshot === true` 时注册；9 项 `browser_devtools_*` / `browser_console_*` 高权限调试工具默认关闭（`devtoolsEnabled: false`），仅当扩展设置开启并经 `hello` / `caps.update` 宣告 `caps.devTools === true` 时动态注册，关闭开关或连接断开时通过 `onCapsChange(undefined)` / `caps.update` 立即注销并分离调试器；`browser_upload` 与 DevTools 工具均不受「完全控制浏览器」及永久白名单域名豁免。

| 业务功能描述 | 对应 UI 交互 / HTTP 路由 | Agent 工具名称 (`Tool Name`) | 分级 | 状态 | 破坏性 confirm |
|---|---|---|---|---|---|
| 读取受控页面及可访问 iframe 结构化文本，支持 `query` 定位与 `delta` 增量快照 | 扩展桥接动作 `browser_snapshot` | `browser_snapshot` | L2 | `Implemented` | 否 |
| 提取受控页面或指定 CSS 选择器的纯文本内容 | 扩展桥接动作 `browser_get_text` | `browser_get_text` | L2 | `Implemented` | 否 |
| 列出所有打开标签页的稳定标识、标题、URL 与受控状态 | 扩展桥接动作 `browser_list_tabs` | `browser_list_tabs` | L2 | `Implemented` | 否 |
| 等待页面加载与 DOM 变化稳定 | 扩展桥接动作 `browser_wait` | `browser_wait` | L2 | `Implemented` | 否 |
| 按编号或选择器点击/双击页面元素，支持右键、中键与修饰键及 CDP 真实输入 | 扩展桥接动作 `browser_click`（含侧栏审批） | `browser_click` | L1 | `Implemented` | 否（扩展侧栏审批） |
| 向输入域、富文本或当前焦点元素输入文本，支持替换、插入与逐键模式 | 扩展桥接动作 `browser_type`（含侧栏审批） | `browser_type` | L1 | `Implemented` | 否（扩展侧栏审批） |
| 向当前焦点或指定元素发送按键或组合键（含持续按压 `down`/`up` 与连击） | 扩展桥接动作 `browser_press`（含侧栏审批） | `browser_press` | L1 | `Implemented` | 否（扩展侧栏审批） |
| 滚动页面或 iframe（上下、置顶、置底） | 扩展桥接动作 `browser_scroll` | `browser_scroll` | L1 | `Implemented` | 否 |
| 在当前受控标签页导航至 HTTP(S) 页面 | 扩展桥接动作 `browser_navigate`（含侧栏审批） | `browser_navigate` | L1 | `Implemented` | 否（扩展侧栏审批） |
| 在新标签页打开 HTTP(S) 页面并接管为受控目标 | 扩展桥接动作 `browser_open_tab`（含侧栏审批） | `browser_open_tab` | L1 | `Implemented` | 否（扩展侧栏审批） |
| 接管已有标签页为受控目标（可选切换前台激活） | 扩展桥接动作 `browser_follow_tab`（含侧栏审批） | `browser_follow_tab` | L1 | `Implemented` | 否（扩展侧栏审批） |
| 关闭指定 `tabId` 的标签页 | 扩展桥接动作 `browser_close_tab`（含侧栏审批） | `browser_close_tab` | L1 | `Implemented` | 否（扩展侧栏审批） |
| 控制当前受控标签页后退一页 | 扩展桥接动作 `browser_back` | `browser_back` | L1 | `Implemented` | 否 |
| 控制当前受控标签页前进一页 | 扩展桥接动作 `browser_forward` | `browser_forward` | L1 | `Implemented` | 否 |
| 重新加载当前受控标签页 | 扩展桥接动作 `browser_reload` | `browser_reload` | L1 | `Implemented` | 否 |
| 截取受控可见标签页视口图像并以附件引用返回（PNG 超限时自动回退 JPEG） | 扩展桥接动作 `browser_screenshot`（需 `caps.screenshot`） | `browser_screenshot` | L2 | `Implemented` | 否 |
| 写入系统剪贴板或向页面投递带 HTML 净化的剪贴板粘贴 | 扩展桥接动作 `browser_clipboard`（含侧栏审批） | `browser_clipboard` | L1 | `Implemented` | 否（扩展侧栏审批） |
| 经宿主 `realpath` 与受管媒体白名单安全校验后通过 CDP 向 `input[type=file]` 附加本地文件或已解析虚拟媒体引用（仅限 Chrome） | 扩展桥接动作 `browser_upload`（强制侧栏逐次审批） | `browser_upload` | L1 | `Implemented` | 否（宿主路径校验 + 扩展强制审批） |
| 通过 Chrome DevTools 检查页面元素 DOM 路径、盒模型、计算样式、样式规则与属性 | 设置启用「开发者工具」并经侧栏逐次或会话确认 `browser_devtools_elements` | `browser_devtools_elements` | L2 | `Implemented` | 否（默认关闭，扩展侧栏审批） |
| 通过 Chrome DevTools 实时编辑页面元素行内样式或首条匹配样式规则 | 设置启用「开发者工具」并经侧栏逐次或会话确认 `browser_devtools_set_element_style` | `browser_devtools_set_element_style` | L1 | `Implemented` | 否（默认关闭，扩展侧栏审批） |
| 通过 Chrome DevTools 读取、设置或删除元素属性（拦截 `srcdoc`/`on*`/`src`/`href`） | 设置启用「开发者工具」并经侧栏逐次或会话确认 `browser_devtools_set_element_attribute` | `browser_devtools_set_element_attribute` | L1 | `Implemented` | 否（默认关闭，扩展侧栏审批） |
| 通过 Chrome DevTools 在页面上下文执行 JS 表达式并受信用边界隔离输出 | 设置启用「开发者工具」并经侧栏逐次或会话确认 `browser_console_eval` | `browser_console_eval` | L1 | `Implemented` | 否（默认关闭，扩展侧栏审批） |
| 读取调试器附着期间采集的控制台日志与未捕获异常 | 设置启用「开发者工具」并经侧栏逐次或会话确认 `browser_console_logs` | `browser_console_logs` | L2 | `Implemented` | 否（默认关闭，扩展侧栏审批） |
| 开启、停止或查看受控标签页的网络抓包会话状态（共享调试租约） | 设置启用「开发者工具」并经侧栏逐次或会话确认 `browser_devtools_network` | `browser_devtools_network` | L1 | `Implemented` | 否（默认关闭，扩展侧栏审批） |
| 按 URL 正则、资源类型、HTTP 方法或状态码筛选已捕获请求列表 | 设置启用「开发者工具」并经侧栏逐次或会话确认 `browser_devtools_list_requests` | `browser_devtools_list_requests` | L2 | `Implemented` | 否（默认关闭，扩展侧栏审批） |
| 查看单条网络请求头、耗时与正文，默认对 `Authorization`/`Cookie` 及鉴权正文脱敏 | 设置启用「开发者工具」并经侧栏逐次或会话确认 `browser_devtools_get_request` | `browser_devtools_get_request` | L2 | `Implemented` | 否（默认关闭，扩展侧栏审批） |
| 读取单条网络请求的请求体或响应体并格式化 JSON，鉴权正文默认脱敏 | 设置启用「开发者工具」并经侧栏逐次或会话确认 `browser_devtools_request_body` | `browser_devtools_request_body` | L2 | `Implemented` | 否（默认关闭，扩展侧栏审批） |

---

### 3.19 `omnimux-influencer`（角色工作台）

- **功能域**：云端统一角色工作台（Electron 桌面端内嵌 `omnimux.ai/influencer?embed=desktop` WebContentsView 并通过 SSO 票据免密登录），并提供 10 个云端驱动的 Agent 工具覆盖角色定妆、16:9 多视图、换装造型、同款复刻分析、视频预检、动作视频、图片/视频超分、任务查询及本地资产库双向同步（经 Hub `omnimuxInfluencer` seam 直连 `/api/influencer/*` 与 `/api/influencer/v1/*`）。
- **存储**：`$DSH_HOME/omnimux/influencer/cache/`（仅缓存同步入库与「加入对话」交付时的云端媒体文件；本地历史任务、预设与 5 槽模型配置已全面下线并迁移至云端）。

| 业务功能描述 | 对应 UI 交互 / HTTP 路由 | Agent 工具名称 (`Tool Name`) | 分级 | 状态 | 破坏性 confirm |
|---|---|---|---|---|---|
| 读取云端角色工作台模型选项、特征词表、造型模板分类与近期任务概览 | 云端工作台初始化 / `GET /omnimux/influencer/overview` | `influencer_get_overview` | L1 | `Implemented` | 否 |
| 调用 `/api/influencer/v1/characters` 创建角色定妆照/设定图任务（自动上传本地路径或 `asset:<id>`；`wait=true` 完成后自动同步至本地资产库） | 云端工作台角色生成（SSO 嵌入视图） | `influencer_generate_character` | L2 | `Implemented` | 否 |
| 为已完成的角色任务在云端生成 16:9 多视图设定图并自动追加至对应角色资产 | 云端工作台历史预览 → 多视图 | `influencer_generate_multiview` | L2 | `Implemented` | 否 |
| 为 1 至 3 张主体图片提交云端换装造型任务（`wait=true` 完成后自动同步至本地资产库） | 云端工作台换装造型 | `influencer_generate_styling` | L2 | `Implemented` | 否 |
| 分析参考视频与主体图片并在云端编译爆款同款复刻提示词 | 云端工作台复刻分析 | `influencer_plan_recreate` | L2 | `Implemented` | 否 |
| 按动作迁移、物品替换或复刻模式预检参考视频与云端视频任务 | 云端工作台视频上传前校验 | `influencer_inspect_video` | L1 | `Implemented` | 否 |
| 提交云端动作迁移、物品替换或同款复刻动态视频任务 | 云端工作台动态视频生成 | `influencer_generate_motion` | L2 | `Implemented` | 否 |
| 在云端对角色工作台图片或视频执行高清放大/画质增强 | 云端工作台超分增强 | `influencer_upscale` | L2 | `Implemented` | 否 |
| 查询云端角色工作台任务列表、单任务详情与产物 URL | `GET /omnimux/influencer/tasks` / `GET .../tasks/:taskId` | `influencer_list_tasks` | L1 | `Implemented` | 否 |
| 显式下载云端产物并幂等保存至本地桌面 `assetLibrary`（含预览「保存到桌面资产」） | 历史预览 → 保存到桌面资产 / `POST /omnimux/influencer/assets/sync-cloud` | `influencer_save_asset` | L1 | `Implemented` | 否 |

---

### 3.20 `omnimux-social`（社媒运营工作台）

- **功能域**：10 平台社媒账号矩阵（TikTok / X / YouTube / Instagram / Facebook / 抖音 / 小红书 / 快手 / 微信视频号 / B 站，支持 `browser` 指纹浏览器与 `device` 本地 iOS USB/Wi-Fi 真机双通道；云端设备池预留禁用占位）、交互式登录导入与手机端授权确认、静态防关联一致性预检（`ConsistencyGuard`）、动态跨号风控与出口 IP 熔断（`RiskController`）、内容寻址暂存与四阶段/后台一键 CDP 及手机真机辅助发布（`PublishOrchestrator`）、10 平台浏览器账号内无外部 API 本地数据采集与趋势分析（`AnalyticsService`）、去壳 Sidecar 与 stdio MCP 隔离指纹浏览器运行态、代理/规则/扩展与 Team Server E2EE 协同。
- **存储**：`$DSH_HOME/omnimux/social/`（Stage 1/2 独立隔离于 legacy 插件存储）。
- **状态**：已实装 15 个受控运营工具（与 `/omnimux/social/*` 共享 `SocialDispatcher`）+ `omnimuxSocial` Cordis Seam + 动态托管 19 个 `mcp__omnimux-social-browser__fury_*` MCP 工具。
- **挂载计数**：运行环境通过 DSH 的 `ctx.tools.getAll()` 读取当前工具，仅统计 `mcp__omnimux-social-browser__` 命名空间。预期数量与实时数量分开。注册表缺失或暂不可读时桥接返回 `unavailable`，下次查询重新读取。服务运行中，摘要和详情在此状态显示“运行异常”。只有读到真实空列表才显示零挂载，服务未启动时保留停用提示。

| 业务功能描述 | 对应 UI 交互 / HTTP 路由 | Agent 工具名称 (`Tool Name`) | 分级 | 状态 | 破坏性 confirm |
|---|---|---|---|---|---|
| 查询 10 平台社媒账号实体、绑定浏览器环境或手机设备、代理出口与一致性评级 | 账号环境列表 / `GET /omnimux/social/accounts` | `social_accounts_list` | L2 | `Implemented` | 否 |
| 新建（浏览器环境 1:1 分配或绑定本地 iOS 设备）/更新（同步代理或切换绑定设备）10 平台账号、初始化环境、浏览器自动导入与手机真机辅助登录（`start_login`/`login_status`/`confirm_device_login`/`cancel_login`）、启停浏览窗或打开手机投屏（`launch_browser` 支持 `forceSwitch` 抢占设备租约）、单/批量代理测活（`check_network`）及多账号批量操作（`batch`）或归档删除（同步永久清理未被他号共享的专属浏览器环境） | 账号弹窗、手机投屏弹窗、详情抽屉、多选悬浮批量栏 / `{GET,POST,PATCH,DELETE} /omnimux/social/accounts*`、`POST /omnimux/social/accounts/batch` | `social_accounts_manage` | L1 | `Implemented` | 条件 (`action=delete` 或 `batchAction=delete` 需 `confirm: true`) |
| 发现本机已信任 USB/Wi-Fi iOS 设备、登记/分组与更新本地手机（支持可选 `driverBackend`: `auto`/`iphone_control`/`wda_direct`，外部 `iphone-control` 仅走本地只读多实例 Unix Socket IPC 接入）、Wi-Fi 预检（`probe`）、5 步链路自检与脱敏事件流（`diagnose`/`events`）、维护隔离模式（`set_maintenance`）、受限有界批量运维（`batch`/`batch_health`，支持 `async` 进度）、建立 WDA/MJPEG 连通与释放独占租约、WDA 会话低延迟 settings 调优、复合 `observe`（1x JPEG 压缩截图与编号可见元素树）、受 `ScreenTrust` 状态机约束的 `batch_actions`（W3C 单次多点合批与点击元素索引解析）、向真机发送点击/滑动/键入/回车/剪贴板/唤醒/回主屏指令、打开目标平台 App 及推入暂存媒体到手机相册（不支持或未开放 `cloud` 云设备且拦截非私网 SSRF IP；iOS 27+ 原生模式对不支持的自动导相册与 MJPEG 流返回明确降级错误） | 「手机设备」工作台、添加设备向导、单机运维抽屉（`概览控制`/`账号风控`/`配置网络`/`诊断日志`）、手机投屏弹窗 / `{GET,POST,PATCH,DELETE} /omnimux/social/devices*`、`POST /omnimux/social/devices/{probe,batch}`、`GET /omnimux/social/devices/:id/{diagnose,events}`、`POST /omnimux/social/devices/:id/{maintenance,observe,batch-actions}` | `social_devices_manage` | L1 | `Implemented` | 条件 (`action=remove`/`delete` 或批量移除需 `confirm: true`) |
| 静态校验账号与代理出口的时区、语言一致性和同平台共享出口密度 | 矩阵预检与详情抽屉 / `POST /omnimux/social/accounts/consistency` | `social_consistency_check` | L2 | `Implemented` | 否 |
| 查询浏览器驱动兼容态、Sidecar、Chromium Core、Widevine、MCP 与账号/团队总览 | 运行环境总览 / `GET /omnimux/social/overview` | `social_runtime_status` | L2 | `Implemented` | 否 |
| 启停/自动就绪（`ensure_ready`）Sidecar、生成脱敏运行诊断（`diagnostics`）、按需安装组件、管理指纹容器、画像推荐与干跑预览（`list_personas`/`suggest_persona`/`preview_profile`，白名单 `overrides` 与陷阱告警）、多格式代理智能解析查重（`parse_proxies`，密码脱敏）、去重批量导入（`import_proxies`）、代理测活/错协议建议/SSRF 预检协议嗅探（`sniff_proxy`，本机回环仅限 UI 显式勾选）/换 IP、手动释放常驻后台会话（`release_sessions`）、规则与扩展镜像、以及受 SSRF/并发/防关联约束的浏览器快速养号与多日排程（`warm_*`/`farm_*`，其中暂停/删除排程仅限 UI） | 运行环境管理卡片、环境配置预览弹窗、代理协议识别、风控页养号排程卡片 / `POST /omnimux/social/{runtime,profiles,profiles/preview,proxies,proxies/parse,proxies/sniff,blocklists,extensions,warmup/*,farms}`、`GET /profiles/suggest-persona`、`GET /warmup/*`、`GET /farms`、`DELETE /farms/:id` | `social_runtime_manage` | L1 | `Implemented` | 条件 (`clear_cache`/`purge`/`delete_proxy`/`delete_blocklist`/`remove_extension`/`warm_start`/`farm_create` 需 `confirm: true`；本机回环嗅探与 `farm_pause`/`farm_delete` 仅限 UI) |
| 查询 Team Server 项目成员与审计日志、分布式锁启停、本地上传与断开 | 团队同步面板 / `POST /omnimux/social/team/sync` | `social_team_sync` | L1 | `Implemented` | 条件 (`action=disconnect` 需 `confirm: true`) |
| 创建 10 平台发布草稿（含 `publishAction` 直接发布/6 平台存草稿箱、`visibility` / `headless` / `autoClose` / `coverMode` / `coverHash` / `coverPath` / 可选 `async` 后台队列）、按本地路径（`sourcePath`）或云端资产目录标识（`cloudAssetId`，直落发布暂存区不写本地资产库）按 SHA-256 暂存媒体与视频封面、执行浏览器四阶段/后台一键 `publish_now` 或定时错峰调度（`schedule_publish` 正向确定性抖动与宽限期防雪崩）、任务改期（`reschedule`，仅限 `scheduled`/`paused_schedule` 且禁改至过去时间）、紧急暂停/恢复定时队列（`emergency_pause`/`resume_paused`）、一键打开创作者管理页（`open_post_manager`）、手机设备端推图写剪贴板后进入 `awaiting_confirm` 人工确认发布、取消运行/排队任务（`cancel_task`）、终态留证截图预览（`GET /publish/evidence/:id`）、桌面与 SSRF/DNS 钉扎 Webhook 告警通知、历史分域统计与安全清理（`clear_stats`/`clear_records` 保留进行中、定时待发与存疑态）、重试与存疑态人工核验 | 内容排期工作区（内容日历/撰写发布/发布记录）、通知设置弹窗、详情抽屉留证与手机投屏发布确认条 / `{GET,POST,DELETE} /omnimux/social/publish/*`（含 `schedule`、`records/:id/reschedule`、`emergency-pause`、`resume-paused`、`evidence/:id`、`:id/open-manager`、`clear-stats`、`clear`、`:id/cancel`）、`{GET,POST} /omnimux/social/notifications/{config,test}` | `social_publish_manage` | L1 | `Implemented` | 条件 (`confirm_publish`/`publish_now`/`schedule_publish`/`reschedule`/`emergency_pause`/`resolve_uncertain`/`clear_records`/`delete` 需 `confirm: true`) |
| 查询跨号风控配额、出口纯净度、撞出口集群与 900s 出口熔断器、切换三档风控预设（`apply_preset`: `conservative`/`balanced`/`high_volume`）、设置非受限非冷却阶段、触发 0/3→3/3 只读恢复探针、释放写锁、开启出口 IP 漂移锁或对齐代理时区语言（解锁或改绑已锁出口 IP 及 `manualOverride` 仅限 UI） | 风控守卫工作区 / `GET /omnimux/social/risk/overview`、`POST /omnimux/social/risk/{preset,stage,probe,clear-lock,exit-ip-lock,align-locale}` | `social_risk_manage` | L1 | `Implemented` | 条件 (`action=clear_lock` 需 `confirm: true`；解锁/改绑出口锁与 `manualOverride` 仅限 UI) |
| 查询 10 平台本地采集分析看板（含交集粉丝净增与健康诊断）/作品明细/单作增长轨迹（`work_history`）/2–5 作对比（`compare_works`）/日快照，或触发无头隔离浏览器账号内采集同步（无外部 API，遵循熔断器） | 数据分析工作区 / `{GET,POST} /omnimux/social/analytics/*`（含 `/works/:id/history`、`/compare`） | `social_analytics` | L1 | `Implemented` | 否 |
| 探查目标采集支持平台、传输能力矩阵与脱敏隔离概况（`transport_matrix`），或零浏览器直连（YouTube）/30 分钟常驻池浏览器只读采集外部博主主页与单帖详情 | 跨插件 `omnimuxSocial` Seam / `{GET,POST} /omnimux/social/data/*` | `social_data_collect` | L1 | `Implemented` | 否 |
| 查询本地自动化脚本注册表（含 `tiktok.warmup` 参数 Schema）与自建 `PlanScheduler` 运行状态遥测（零 LLM 定时唤醒） | 自动运营「脚本库」 / `GET /omnimux/social/automation/scripts*` | `social_auto_scripts` | L2 | `Implemented` | 否 |
| 管理自建本地定时自动化计划（增删改查、启停、`run_now` 立即触发与时间窗口冲突检测；Agent 路径全量校验账号与设备级 `agent_usable=true`） | 自动运营「定时计划」、养号配置抽屉 / `{GET,POST,PATCH,DELETE} /omnimux/social/automation/plans*` | `social_auto_plans` | L1 | `Implemented` | 条件 (`action=delete` 与 `action=run_now` 非 `dry_run` 需 `confirm: true`) |
| 触发立即/错峰自动化运行（`dry_run: true` 无副作用预检）、查询执行记录与日志、取消活动运行、人工重跑（上限 5 次，超限返回 `48000`）与 `needs_human_auth` 验证后恢复 | 自动运营「执行记录」、诊断抽屉 / `{GET,POST} /omnimux/social/automation/runs*` | `social_auto_runs` | L1 | `Implemented` | 条件 (`action=run` 非 `dry_run`、`action=cancel`、`action=retry`、`action=resume_human_auth` 需 `confirm: true`) |
| 管理自动化脚本复用的关键词与话术词库（名称唯一、去重上限 500 条、阻止删除被计划引用的词库） | 自动运营「词库」弹窗 / `{GET,POST,PATCH,DELETE} /omnimux/social/automation/dicts*` | `social_auto_dicts` | L1 | `Implemented` | 条件 (`action=delete` 需 `confirm: true`) |
| 切换账号 `agent_usable` Owner 授权开关、自定义二进制路径与审计级风控强制覆盖 `manualOverride`（新建账号默认开启 `agent_usable: true`，开关调整永久仅限 UI，关闭后拦截所有 `social_*` 与 `mcp__omnimux-social-browser__fury_*` Agent 调用） | 界面 `agent_usable` 开关 / `POST /omnimux/social/runtime/paths` / `POST /omnimux/social/risk/override` | — | UI-Only | `UI-Only` | 强制 (`manualOverride` 需 Owner UI + `confirm: true` + 审计原因) |

## 4. 长效治理 SOP：新功能注册与全链路开发规范

当开发团队需要为任何插件开发新功能时，必须遵循以下 **SOP 5 步闭环**，实现「方案自制定、代码双面写、工具自动查」：

```text
┌─────────────────┐     ┌──────────────────┐     ┌──────────────────┐     ┌──────────────────┐     ┌─────────────────┐
│ 1. 需求与契约   │ ──> │ 2. 领域服务层实现 │ ──> │ 3. 双面接口挂载   │ ──> │ 4. 清单文件登记   │ ──> │ 5. CI 门禁验证   │
│ PRD 填双面契约  │     │ Domain Dispatcher│     │ UI HTTP + Tool   │     │ inventory.md 注册│     │ pnpm verify:tools│
└─────────────────┘     └──────────────────┘     └──────────────────┘     └──────────────────┘     └─────────────────┘
```

1. **Step 1：PRD 阶段必须定义 Tool 契约**：
   在需求评审阶段，开发者必须在 PRD 中明确该功能的 Tool 命名、参数 Schema、返回值及错误枚举。
2. **Step 2：优先实现纯粹的领域服务层 (Domain Service)**：
   在 `src/` 中创建或扩展单例 Store / Dispatcher，将业务规则、状态流转、数据落盘完全封装，不依赖 Web 框架。
3. **Step 3：双面接口同时挂载**：
   - HTTP 侧：在 `http-routes.js` 中添加路由，调用 Domain Service；
   - Tool 侧：在 `tools.js` 或 `index.js` 中使用 `ctx.tools.register` 挂载工具，直接调用同一 Domain Service 方法。
4. **Step 4：在契约清单中登记 (inventory.md)**：
   在本文档中录入新工具条目，标记为 `Implemented`。
5. **Step 5：运行自动化门禁测试**：
   本地运行 `pnpm verify:tools`，确保 4 维检查全部通过（0 错误 0 告警）方可提交 PR。

---
*本文档为 OmniMux 插件双面交付权威契约（L1），由 CI 门禁脚本持续强制校验。*
