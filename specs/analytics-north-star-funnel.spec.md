# 北极星核心指标脱敏漏斗统计、本机按日汇总与桌面隐私开关（#1762）

- **关联工单**：#1762
- **服务目标**：G5（社交营销内容自动化周有效触达）

## 假设

1. 在 `omnimux-analytics` 中补齐工作台页签曝光与停留追踪（`tab-open` / `tab-close`，保留历史 `stage-open` / `stage-close`），并通过中枢 `hubEvents`（`omnimux:funnel`）被动订阅社媒发布/存草稿、剪辑单条导出与批量套拍、工作流运行、多 Bot 委派结算四类终态，可以在不修改主业务语义且不采集任何提示词、正文、媒体、账号标识或本地路径的前提下，完整覆盖 G5 北极星指标（周自动化触达内容数、一次送达率与存疑态占比）。
2. 将 `usageAnalytics`（默认 `true`）写入桌面端 `desktop-preferences-extra.json`（保障旧版本降级启动不触发恢复模式），并在「设置 → 通用 → 隐私与统计」提供即时生效的一键关闭开关、同时尊重 `OMNIMUX_ANALYTICS_DISABLED=1|true` 作为全局硬关；将 `omnimux-analytics` 移至 `infrastructure` 预装且在插件中心隐藏，配合本机异步持久化 90 天按日整型汇总（`daily-funnel-rollup.json`），即可同时满足用户透明可控、离线本机自查与发布后采集首份连续 14 天真实基线的要求。

## 证伪方式

1. **对抗性隐私拦截证伪**：向 `parseStageEvent`、`parseFunnelEvent`、`POST /omnimux-analytics/event` 与 `hubEvents`（`omnimux:funnel`）注入含 `prompt`、`message`、`title`、`handle`、`accountId`、`videoPath`、`publishedUrl`、`workspaceId`、`arguments` 的载荷，若任一非白名单字段进入云端上报请求体、本机按日汇总文件或返回响应，或非法事件被接受，则证伪。
2. **开关优先级与即时止发证伪**：分别设置 `OMNIMUX_ANALYTICS_DISABLED=1|true` 以及在运行态将 `desktop-preferences-extra.json` 的 `usageAnalytics` 改写为 `false`；若 `DesktopLaunchAnalytics` 或 `omnimux-analytics` 仍发出任何云端网络请求或未清空待发云端队列，则证伪。
3. **本机汇总与异步约束证伪**：向 `local-rollup.js` 连续写入跨日与超 90 天数据后校验 `summarize` 计算（`automatedDeliveries`、`firstPassDeliveryRate`、`uncertainRate` 及零样本返回 `null`）和过期裁剪；若 Host 主线程出现同步文件 I/O、主业务在 `hubEvents` 缺失或抛错时受影响，或线上 `contract-probe.mjs` 报告契约漂移，则证伪。
4. **桌面 UI 与降级兼容证伪**：在真实浏览器核验桌面设置隐私开关暗色 `1280x800`、亮色 `1280x800` 与窄屏 `390x844` 渲染与切换交互，并在 `DesktopPreferenceStore` 单测验证 `usageAnalytics` 仅落盘 `desktop-preferences-extra.json` 而不污染 `desktop-preferences.json`。

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：architecture、contract、security
- 决策边界：在不破坏本地优先隐私承诺、不改变既有主业务语义、不增加新重型运行时依赖、不修改只读底座 `app/deepseek-harness/` 的前提下，为 G5 北极星闭环补齐封闭白名单漏斗事件、本机 90 天按日数字汇总、桌面设置页一键关闭开关与 `infrastructure` 隐身预装档位。

### 对标 1：umami-software/umami

- 来源：umami-software/umami
- 固定版本：71b7be542490e6b7b342e4cf6873af592fbc1833
- 证据引用：https://github.com/umami-software/umami/blob/71b7be542490e6b7b342e4cf6873af592fbc1833/src/app/api/send/route.ts 与 https://github.com/umami-software/umami/issues/3337
- 证据等级：source-read
- 许可证核验：MIT（仅复用公开无 Cookie 上报协议契约，不复制服务端代码）
- 借鉴点：严格使用 `payload.website` 判别字段与标准浏览器 `User-Agent` 上报无 Cookie 事件，并通过独立契约探针脚本核验线上字段结构。
- 不采用及原因：不自建采集服务端，也不允许渲染层直连 Umami；统一经 Host 队列收敛站点编号、隐私开关与超时丢弃逻辑。
- 反面样本或已知限制：`umami-software/umami#3337`（issue-postmortem）记录了缺少 `User-Agent` 时服务端会静默丢弃事件；历史字段名混淆也会触发 400 静默丢弃，因此保留并实跑 `scripts/contract-probe.mjs`。

### 对标 2：zed-industries/zed

- 来源：zed-industries/zed
- 固定版本：a83ce67129ca2ba66addf5f5707cd2aa775f9f5b
- 证据引用：https://github.com/zed-industries/zed/blob/a83ce67129ca2ba66addf5f5707cd2aa775f9f5b/crates/telemetry/src/telemetry.rs 、 https://github.com/zed-industries/zed/blob/a83ce67129ca2ba66addf5f5707cd2aa775f9f5b/crates/client/src/telemetry.rs 与 https://github.com/zed-industries/zed/issues/61630
- 证据等级：source-read
- 许可证核验：GPL-3.0/Apache-2.0（仅借鉴解耦非阻塞队列与设置实时监听架构，零代码复制）
- 借鉴点：采用全局非阻塞事件队列加设置变更实时监听机制，开关关闭时即时止发，遥测异常绝不回流主业务管线。
- 不采用及原因：不采用 Zed 的 `FlexibleEvent` 自由键值对宏，避免业务侧无意塞入自由文本、提示词或本机路径；本仓强制使用封闭白名单解析器。
- 反面样本或已知限制：`zed-industries/zed#61630`（issue-postmortem）显示匿名遥测说明不清容易引起用户信任顾虑，因此本 PR 同步更新设置页说明与中英文四份隐私政策，列出允许字段与明确禁止清单。

### 对标 3：microsoft/vscode

- 来源：microsoft/vscode
- 固定版本：2b340e82846db589c2575b1aee8aa9edb49c1479
- 证据引用：https://github.com/microsoft/vscode/blob/2b340e82846db589c2575b1aee8aa9edb49c1479/src/vs/platform/telemetry/common/telemetryUtils.ts 与 https://github.com/microsoft/vscode/issues/47284
- 证据等级：source-read
- 许可证核验：MIT（仅借鉴三层控制优先级与本地脱敏验证思路，零代码复制）
- 借鉴点：环境变量硬关高于用户设置开关高于站点端点配置的三层优先级，以及缺少云端站点配置时仍可在本地验证脱敏事件。
- 不采用及原因：不采用 `validateTelemetryData` 放行最长 8191 字符任意字符串再事后脱敏的做法，直接通过封闭枚举、安全整数与机器错误码白名单在入口处截断非白名单字段。
- 反面样本或已知限制：`microsoft/vscode#47284`（issue-postmortem）反映默认开启若缺乏显眼的一键关闭开关与透明文档会引发社区抵触，因此将一键关闭开关置于「设置 → 通用 → 隐私与统计」主界面且即时生效。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（基于现状最小改动：仅加漏斗事件不改预装档位、不加桌面开关与本机汇总） | 改动面最小 | 无桌面开关不透明，且 `omnimux-analytics` 停留在默认关闭 `beta` 档导致线上无数据 | 无法达成 2027-01-31 前产出首份连续 14 天真实基线，也无法在离线/关云端时本机核对 | 放弃 |
| 方案 B（推荐：封闭白名单漏斗 + 本机 90 天按日整型汇总 + 桌面设置一键关闭 + `infrastructure` 隐身预装） | 兼顾 G5 可观测闭环、零内容泄露、即时可控与降级兼容 | 跨桌面壳、`omnimux-analytics` 与 4 个业务插件协同改动，需同步更新隐私政策与档位测试 | 若正式包发布环境未注入采集站点编号，云端仍无上报（但本机按日汇总仍可用） | 采用 |
| 方案 C（严格 Opt-in 默认关闭） | 隐私口径最保守 | 主动开启率通常极低，样本量不足以校准活跃工作台北极星基线 | 无法支撑 2027-01-31 首份真实基线决策 | 放弃 |

### 证伪条件与最小验证

- 推翻条件：若出现任何非白名单字段泄漏进上报报文或本机汇总、关闭开关后仍发起网络请求、旧版降级读偏好异常触发恢复模式，或 `omnimux-analytics` 移入 `infrastructure` 破坏打包/升级/发布策略测试，即推翻当前实现并回退调整。
- 最小实验：先通过可交互 HTML 演示完成桌面设置隐私开关的暗色、亮色与 390px 窄屏视觉核验；再以对抗性 PII 载荷单测、开关热切换单测、本地按日汇总与 90 天裁剪单测、业务终态发射单测以及 `contract-probe.mjs` 线上结构探针完成闭环验证。
- 原创与许可证声明：本方案全部实现均为本仓原创代码，未复制 Umami、Zed 或 VS Code 的源码、文案或视觉资产。
