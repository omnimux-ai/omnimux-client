# omnimux-analytics

OmniMux 产品插件用量与北极星漏斗埋点（[基础设施档位 `infrastructure`](../../../app/config/plugin-tiers.json)，默认常驻预装且不出现在插件市场）。**一个 host 端 hook 插件**，观察 DSH 全局工具执行管线、工作台标签页变化与四大自动化业务终态，将脱敏计数写入本机 90 天按日整数汇总，并在配置了站点编号且用户未关闭统计开关时上报到 **OmniMux 同款 Umami 实例**（`analytics.omnimux.ai`）。

无需改动任何被统计插件：新插件上线后自动被覆盖（按工具名前缀归属，未匹配的落 `other` 不丢数据）。

## 工作原理

- `tools/execute` — 记录每次派发的开始时间（管线全局，所有插件可见）；
- `tools/result` — 观察不可变最终结果（只读观察点，失败被管线隔离），上报：
  `plugin` / `tool` / `isError` / `durationMs` / `agent` / `errorName` / `errorCode`；
- `agent/session-start` — 上报会话启动：`agent` / `source`；
- 插件加载时上报一次 `plugin-load`（含插件版本）；
- `POST /omnimux-analytics/event` — 渲染层上报**首层页面与工作台标签页使用**：渲染半边同时订阅 `window.__omnimuxStage`（`stage-open` / `stage-close`）与 `window.__omnimuxWorkbench`（`tab-open` / `tab-close`），上报页面或标签页标识与停留时长 `dwellMs`。队列由宿主持有，渲染层不接触站点编号；
- `hubEvents`（`omnimux:funnel`）— 被动监听四大自动化业务终态（`funnel-social-publish`、`funnel-clip-export`、`funnel-workflow-run`、`funnel-bot-task`）以及存疑态人工核验结果（`funnel-social-resolution`，单独计数且不混入自动化一次送达率），经封闭白名单清洗后仅保留枚举、有限整数与机器错误码；
- 本机 90 天轻量按日整数汇总 — 异步原子写入 `${DSH_HOME}/omnimux-analytics/daily-funnel-rollup.json`（只保存整数计数与日期桶，不含任何内容或隐私字段），通过配对的 `GET /omnimux-analytics/local-funnel?days=7|14|30` 与 Agent 工具 `analytics_get_local_funnel` 读取；
- 隐私开关同步 — 通过环境变量 `OMNIMUX_ANALYTICS_PREF_FILE` 异步监听桌面偏好文件（`desktop-preferences-extra.json` 中的 `usageAnalytics`，默认开启），在 **设置 → 通用 → 隐私与统计** 关闭后会立即停止云端发送并清空待发队列；`OMNIMUX_ANALYTICS_DISABLED=1`（或 `true`）作为硬开关强制禁用云端发送。

页面事件由本插件的 `/omnimux-analytics/event` 接收。枢纽的 `/omnimux/analytics/*` 用于上游分析，社媒运营通过 `/omnimux/social/analytics/dashboard` 读取本地看板。

**隐私红线**：只发工具名、结果、耗时、错误名/错误码，以及经白名单校验的页面/标签页标识、停留时长与自动化终态枚举/整数；**永不发送 arguments、提示词、标题、文案、媒体、账号名、工作区标识、本地路径或错误 message**（错误 message 可能回显调用输入）。渲染层上报走**封闭白名单**：仅接受 `stage-open` / `stage-close`（`stage` / `dwellMs`）与 `tab-open` / `tab-close`（`tabId` / `dwellMs`），其余一律 400 拒收。

## 数据分析入口

社媒数据看板已迁至 [社媒运营](../omnimux-social/README.md)。其中的「数据分析」和 `social_analytics` 读取本地作品及每日快照。

本插件的客户端仅上报页面与标签页事件（不再注册已退役看板的语言包），保留历史工作台标识 `omnimux-analytics:library`。Host 工具 `analytics_query_metrics` 和 `analytics_get_summary` 通过枢纽的 `omnimuxAnalytics` 服务查询上游数据，`analytics_get_local_funnel` 读取本机 90 天北极星漏斗日汇总。

## 配置

插件入口在 `cordis.patch.yml` 的 `omnimux-analytics` 行。启用：在 **profile 层**（user cordis.patch.yml）给该行加 `config`（不要改 bundle 层）：

```yaml
- insert:
    - id: omnimux-analytics
      name: omnimux-analytics
      config:
        enabled: true
        websiteId: 00000000-0000-0000-0000-000000000000   # ← 必填
        umamiUrl: https://analytics.omnimux.ai             # 可选，默认为此值
```

| 字段 | 默认 | 说明 |
|---|---|---|
| `enabled` | 见下 | 显式 `true` 且缺 `websiteId` → 加载失败（fail loud）；完全不配 → soft-disable 仅告警，不崩 profile |
| `websiteId` | `''` | Umami 后台（`analytics.omnimux.ai` → Settings → Websites → Add website）新建站点后取得；与 OmniMux 主站互不干扰 |
| `umamiUrl` | `https://analytics.omnimux.ai` | 自托管 Umami 基址（同一个实例 = 同一个后台） |
| `hostname` | `omnimux-plugins` | 上报事件的 hostname 维度 |
| `sampleRate` | `1` | 采样率 [0,1] |
| `flushIntervalMs` | `5000` | 批量刷新窗口；`0` = 立即发送 |
| `maxQueue` | `500` | 队列上限，溢出丢最旧 |
| `trackSessions` | `true` | 是否上报会话启动 |
| `trackSubCalls` | `false` | 是否上报 Code Mode 子派发（默认跳过，避免噪声） |
| `toolEventName` / `sessionEventName` / `loadEventName` | `tool-call` / `session-start` / `plugin-load` | 事件名 |
| `pluginMap` | 见 `src/config.js` | 工具名前缀 → 插件 id（最长前缀优先；`null` 删除某前缀）。默认 20 个前缀，覆盖 15 个活跃插件 |

单个上报队列最多有四个请求在途。发送未完成时，新事件留在有容量限制的等待区。立即模式会在有可用批次后继续发送，超过等待区容量时丢弃最旧的待发事件。

### 默认归属映射

以 `src/config.js` 的 `DEFAULT_PLUGIN_MAP` 为准（20 个前缀，15 个活跃插件）：

| 前缀 | 插件 |
|---|---|
| `analytics_` | omnimux-analytics |
| `assets_` | omnimux-assets |
| `browser_` | omnimux-browser |
| `canvas_` | omnimux-workflow |
| `clip_` | omnimux-clip |
| `connector_` | omnimux-market |
| `display_file` | omnimux-viewer |
| `influencer_` | omnimux-influencer |
| `inspiration_` | omnimux-inspiration |
| `omnimux_` | omnimux |
| `omnimux_bot_` | omnimux-bots |
| `plaza_` | omnimux-market |
| `plugin_` | omnimux-market |
| `products_` | omnimux-products |
| `skillhub`（含 `skillhub_*`） | omnimux-market |
| `social_` | omnimux-social |
| `tiktok_selection_` | omnimux-tiktok-selection |
| `video_` | omnimux-video |
| `workbench_` | omnimux |
| `workflow_` | omnimux-workflow |

## 上报协议

每个事件一条 `POST ${umamiUrl}/api/send`（Umami collection API）：

```json
{
  "type": "event",
  "payload": {
    "website": "...",
    "hostname": "omnimux-plugins",
    "url": "omnimux://plugins",
    "name": "tool-call",
    "data": { "plugin": "omnimux-workflow", "tool": "workflow_run", "isError": false, "durationMs": 1234, "agent": "alpha" }
  }
}
```

**线上契约以实例自己的 `/script.js` 为准**：`payload` 必须且只能提供 `website` / `link` / `pixel` 之一。
曾经的实现把后台属性名 `websiteId` 当成线上字段发送，结果是**每一条事件都被 `400 bad-request` 拒收**，而队列对非 2xx 静默丢弃 —— 采集静默死亡且无任何可见报错。任何凭据名与线上字段名的混淆都会重现这个故障，因此：

```sh
node scripts/contract-probe.mjs            # 手动执行，需联网；CI 不联网
```

探针用**不存在的站点编号**发送队列真实生成的报文：结构通过则实例回 `Website not found.`（`CONTRACT OK`），并附带一次反向校验确认旧字段仍被拒收。不会向任何真实站点写入数据。

并发上限 4、单请求 8s 超时、失败仅计入 `stats.failed`（默认日志级别不可见，异常不外抛）——**埋点永不影响工具管线**。

## 开发与发布

在隔离 worktree 执行相关测试与静态检查，并完成独立评审：

```sh
pnpm --filter omnimux-analytics test
node plugins/plugins/omnimux-analytics/scripts/contract-probe.mjs   # 手动，联网
```

合入 `main` 后按[本地开发与交付](../../README.md#本地开发与交付)在桌面工作区运行 `corepack yarn omnimux:sync omnimux-analytics`。核对 Dev 加载的插件版本后，验证页面事件和 Agent 工具。

需要采集时，在已授权 Dev profile 配置上文的 `config.websiteId`；站点创建与账号写入按现有授权边界执行。

## 看数据

Umami 后台（`https://analytics.omnimux.ai`）→ 选择为该插件建的 Site → **Events** 页：

- `tool-call`：各插件的工具调用量、失败率（`data.isError`）、耗时（`data.durationMs`）、agent 分布；
- `session-start`：会话启动量（哪些 agent 在用什么）；
- `plugin-load`：插件装载次数 / 版本分布（可发现旧版本仍在跑）；
- `stage-open` / `stage-close`：旧舞台型一级页面使用（`data.stage` 是页面标识，`stage-close` 另带 `data.dwellMs` 停留时长）；
- `tab-open` / `tab-close`：工作台标签页使用（`data.tabId` 是白名单标签页标识，`tab-close` 另带 `data.dwellMs` 停留时长）；
- `funnel-social-publish` / `funnel-clip-export` / `funnel-workflow-run` / `funnel-bot-task`：北极星（G5）四大自动化终态计数与错误码（`funnel-social-resolution` 单独记录存疑态人工核验结果，不计入自动化一次送达率）。

按 `data.plugin` 过滤即可对比各插件的使用情况；按 `data.stage` 或 `data.tabId` 过滤即可看各功能页面的打开次数与停留时长。

**数据口径（务必先读）**：`stage-open` / `stage-close` 覆盖 claim 产品舞台的「舞台型」一级页面；`tab-open` / `tab-close` 覆盖通过 `window.__omnimuxWorkbench` 打开的工作台标签页（资产、产品、灵感、分析等）。离开页面（关闭标签页 / 导航）时会补报最后一段停留时长；切到后台**不算**离开，时间仍计入同一次访问。本机 `daily-funnel-rollup.json` 只存储按日整数汇总（默认保留 90 天），当云端站点编号未配置或用户关闭统计开关时，本机汇总仍可为本地诊断工具 `analytics_get_local_funnel` 提供北极星指标口径（无数据分母时比率返回 `null`）。
