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

## 旧标准变更

以下既有测试断言因 `omnimux-analytics` 晋级 `infrastructure`、新增本机 90 天按日汇总路由与异步隐私开关而按新契约更新：

- `app/scripts/plugin-tiers.test.mjs` :: `reads the shipped config with the expected tiers`
  原断言期望 `tiers.infrastructure` 仅含 `omnimux`、`tiers.beta` 含 `omnimux-analytics`；因本 PR 将 `omnimux-analytics` 晋级 `infrastructure`（常驻预装且市场隐藏），新断言期望 `tiers.infrastructure` 含 `omnimux` 与 `omnimux-analytics`、`tiers.beta` 为剩余 4 项，且与 `dsh.protectedBundles` 严格一致。
- `plugins/plugins/omnimux-analytics/src/index.test.js` :: `registers pipeline listeners and reports a tool call without arguments`
  原断言期望 `effects.length === 1`；因新增隐私开关与本机按日汇总两个可释放生命周期句柄，新断言期望 `effects.length === 3`。
- `plugins/plugins/omnimux-analytics/src/index.test.js` :: `unconfigured apply is a safe no-op (soft-disable)`
  原断言在未传配置时要求不注册任何监听；因默认启用本机轻量按日汇总（仍不发云端事件），更新为 `localRollup: false` 且无 `websiteId` 时不注册管线监听、仅保留隐私开关销毁句柄（`omnimux-analytics: dispose privacy toggle`），并另增云端静默与启动期 `usageAnalytics: false` 拦截断言。
- `plugins/plugins/omnimux-analytics/src/index.test.js` :: `effect label is clear and disposal is idempotent`
  原断言仅检查首条 effect 标签为 `omnimux-analytics: dispose event queue`；因新增隐私开关与本机汇总 effect，新断言逐项核对全部三条标签并验证事件队列销毁幂等。
- `plugins/plugins/omnimux-analytics/src/ingest-integration.test.js` :: `a page event reaches the collection request with the site id and dwell time`
  原断言仅注册 `/omnimux-analytics/event` 一条路由；因配对新增只读本机汇总路由 `/omnimux-analytics/local-funnel`，新断言要求两条路由均已注册且均受鉴权保护。
- `plugins/plugins/omnimux-analytics/src/queue.test.js` :: `dispose stops timers and accepts nothing further`
  原断言允许销毁时保留 1 条未发送队列项（`queue.pending() === 1`）；因隐私关停与销毁现立即调用 `clear()` 清空待发队列，新断言要求 `queue.pending() === 0`（更严格隐私保障）。
- `plugins/plugins/omnimux/src/gate/guard.test.js` :: `production release disables Alpha tools before user gate overrides while allowing promoted beta tools`
  原用例假定 `omnimux-analytics` 位于 Alpha 注册表；因 `plugin-lifecycle.json` 与 `tiers.alpha: []` 对齐清空且 `omnimux-analytics` 晋级 `infrastructure`，新断言校验其放行语义与空注册表行为（合成 Alpha 工具仍在生产被拦截）。
- `plugins/plugins/omnimux/tests/e2e/retire-legacy-social-plugins.e2e.test.js` :: `E2E: production release gate continues blocking hub omnimux_accounts_* / omnimux_publish_* and alpha analytics tools while allowing beta social tools`
  原用例假定 `omnimux-analytics` 工具在生产环境被 Alpha 门禁拦截；因 `omnimux-analytics` 已晋级 `infrastructure`，新断言验证中枢 `omnimux_accounts_*` 与 `omnimux_publish_*` 仍被阻断，而 `infrastructure` 的 `analytics` 与 `beta` 的 `social` 工具按现行档位放行。
- `plugins/scripts/sync-targets.test.mjs` :: `adapts Desktop Next profiles/desktop and desktop-next.json production sync cleanly`
  原断言期望 `--prod --skip-build` 剔除 `omnimux-analytics`；因 `omnimux-analytics` 已晋级 `infrastructure` 常驻预装，新断言验证其在生产通道保留预装，而 `omnimux-bots` 与 `omnimux-social` 仍默认不预装（Alpha 剔除语义由 `sync-release-policy.test.mjs` 以合成夹具持续覆盖）。
- `app/scripts/protected-bundles-compat.test.mjs` :: `dsh-desktop-next: dsh.protectedBundles stays aligned with plugin-tiers.json and guards both bundles and plugin rows on fresh install`
  原夹具仅在 `dsh.profile.bundles` 与 `makeLoaderEntries` 中放置 `omnimux`；因 `omnimux-analytics` 晋级 `infrastructure` 并同步加入 `dsh.protectedBundles`，补入 `omnimux-analytics` 到夹具与受保护行校验循环（同步验证 `setBundleEnabled` 与 `setPluginEnabled` 均被 `management-required` 阻断）。
- `plugins/scripts/sync-release-policy.test.mjs` :: `uses the lifecycle registry as the exact Alpha plugin and tool-prefix source`
  原断言期望真实 `plugin-lifecycle.json` 包含 `omnimux-analytics`；因 `omnimux-analytics` 晋级 `infrastructure` 且 `tiers.alpha: []`，改名为 `keeps the real lifecycle registry empty in sync with plugin-tiers alpha: []` 断言真实注册表与空 Alpha 档位严格对齐。
- `plugins/scripts/sync-release-policy.test.mjs` :: `leaves Bots absent during default Dev sync and keeps the other Alpha plugins`
  原断言以真实 `alphaPluginIds`（原 `omnimux-analytics`）构造临时仓；改以合成 `FIXTURE_ALPHA_IDS` 夹具继续完整校验 Dev 同步保留 Alpha 的语义。
- `plugins/scripts/sync-release-policy.test.mjs` :: `filters Alpha remnants from Prod and keeps opt-in Beta plugins off by default unless explicitly requested`
  原断言以真实 `alphaPluginIds` 验证生产剔除 Alpha；改以合成 `FIXTURE_ALPHA_IDS` 夹具继续完整校验生产剔除 Alpha 且可选 Beta 默认不预装的语义。
- `plugins/scripts/sync-release-policy.test.mjs` :: `keeps Alpha in non-production profiles during a mixed-target sync and excludes retired ~/.dsh`
  原断言以真实 `omnimux-analytics` 验证混合同步；改以合成 `omnimux-alpha-fixture` 验证 Dev 保留 Alpha、Prod 剔除 Alpha 且排除已退役 `~/.dsh`。
- `plugins/scripts/sync-release-policy.test.mjs` :: `applies production policy to equivalent paths through both sync entrypoints`
  原断言以真实 `omnimux-analytics` 验证等价路径；改以合成 `omnimux-alpha-fixture` 继续覆盖两条同步入口的等价路径生产剔除校验。
- `plugins/plugins/omnimux-market/src/tests/builtin-plugins.test.ts` :: `listInstalledProductPlugins reads Dev profiles/omnimux with development marker and surfaces Beta + Alpha plugins + versions`
  原断言期望市场目录含 14 项（含 `omnimux-analytics`）；因 `omnimux-analytics` 晋级 `infrastructure` 并从市场目录隐藏，新断言期望 13 项且不含 `omnimux-analytics`。
- `plugins/plugins/omnimux/src/client/explore-more-menu.test.js` :: `Alpha 内测项带行内标识，非 Alpha 项保持纯字符串文案（Issue #3823）`
  原动态 Alpha 样本使用 `omnimux-analytics`；因 `omnimux-analytics` 晋级 `infrastructure`，改为使用仍在 Alpha 的 `omnimux-avatar` 继续完整验证行内标识与说明。
- `plugins/plugins/omnimux/src/client/nav-rail.test.js` :: `固定「更多」菜单入口至左侧栏：条件显示分隔线、一键直达、互斥高亮、异步插件、渠道过滤与右键取消固定`
  原固定 Alpha 样本使用 `analytics`；因 `omnimux-analytics` 移出 Alpha，改为使用仍在 Alpha 的 `avatar` 继续完整验证渠道过滤与持久化保留。
- `plugins/plugins/omnimux/src/client/sidebar-coordinator-modules.test.js` :: `validates, deduplicates, filters by channel, and resets explore registry records`
  原断言要求 `isAlphaEntry('omnimux-analytics') === true` 并以其测试开发/正式渠道过滤；现断言 `isAlphaEntry('omnimux-analytics') === false` 并改用 `omnimux-avatar` 测试 Alpha 渠道过滤。
- `plugins/plugins/omnimux/src/client/sidebar-coordinator.test.js` :: `发布渠道过滤：开发版保留全部入口，正式版只过滤 Alpha 测试版`
  原样本以 `analytics` 作为 Alpha 项；现改为以 `avatar` 验证 Alpha 过滤，并新增断言 `isAlphaExploreItem` 对 `analytics` 返回 `false`。
- `plugins/plugins/omnimux/src/client/sidebar-coordinator.test.js` :: `正式版渠道：Alpha 行注册不创建元素、不进收敛集合，菜单只剩非 Alpha 项`
  原样本 `alphaNames` 含 `analytics` 与 `avatar`；现仅保留仍在 Alpha 的 `avatar`。
- `plugins/plugins/omnimux/src/client/sidebar-coordinator.test.js` :: `侧栏全局 seam 暴露 Alpha 判定与统一说明，供插件自注册菜单复用`
  原断言期望 `isAlphaEntry('omnimux-analytics') === true`；现改为断言 `false` 并说明已晋级 `infrastructure`。

## 回归验证

### 启动期隐私开关竞态

- 输入范围：`desktop-preferences-extra.json` 已持久化 `usageAnalytics: false` 且未设置 `OMNIMUX_ANALYTICS_DISABLED` 时立即执行初始化。
- 性质：在异步偏好文件首次读取完成前，`isReady()` 与 `isCloudEnabled()` 必须为 `false`，不得早发 `plugin-load` 或任何早期云端事件。
- 属性用例：`plugins/plugins/omnimux-analytics/src/privacy-toggle.test.js`
- 撤回后失败：仅将 `loaded` 初值改回 `true` 后运行 `node --test plugins/plugins/omnimux-analytics/src/privacy-toggle.test.js`，`remains disabled until initial async preference read completes (no startup race)` 断言失败（退出码 1）。
- 恢复后通过：恢复 `let loaded = envDisabled || !prefFile` 后同一命令全部通过（退出码 0）。

### 渲染层原型键拦截与防污染

- 输入范围：`stage-open` 与 `tab-open` 携带保留原型键名（`toString`、`constructor`、`valueOf`、`hasOwnProperty`、`prototype`）。
- 性质：白名单解析器必须拒绝所有保留原型键名，不得索引或修改 `Object.prototype`。
- 属性用例：`plugins/plugins/omnimux-analytics/src/stage-events.test.js`
- 撤回后失败：仅移除 `!RESERVED_KEYS.has(value)` 后运行 `node --test plugins/plugins/omnimux-analytics/src/stage-events.test.js`，`rejects reserved prototype property names as stage or tab ids` 断言失败（退出码 1）。
- 恢复后通过：恢复 `!RESERVED_KEYS.has(value)` 后同一命令全部通过（退出码 0）。

### 本机汇总禁用态 503 映射

- 输入范围：`GET /omnimux-analytics/local-funnel` 底层返回 `{ status: 503, code: 'analytics-local-rollup-disabled' }`。
- 性质：HTTP 分发器须原样保留 503 状态码与机器错误码，不得吞为 500 `internal`。
- 属性用例：`plugins/plugins/omnimux-analytics/src/http-routes.test.js`
- 撤回后失败：仅关闭 `error.status === 503` 分支后运行 `node --test plugins/plugins/omnimux-analytics/src/http-routes.test.js`，`GET /omnimux-analytics/local-funnel preserves 503 status when rollup is disabled` 断言失败（退出码 1）。
- 恢复后通过：恢复该分支后同一命令全部通过（退出码 0）。

### 存疑人工核验防重算与受保护包对齐

- 输入范围：社媒发布任务先落 `uncertain` 再由人工执行 `resolveUncertain('confirmed_published')`；同时桌面端 `dsh.protectedBundles` 涵盖 `tiers.infrastructure` 全量包。
- 性质：人工核验单走 `funnel-social-resolution`，不得计入 `totalPublishAttempts` 或 `automatedDeliveries`；受保护包在 `setBundleEnabled` 与 `setPluginEnabled` 上均被 `management-required` 阻断。
- 原回归：`app/scripts/protected-bundles-compat.test.mjs`
- 覆盖边界：原回归校验 `dsh.protectedBundles` 与包级/行级保护逻辑，需搭配 `plugins/plugins/omnimux-analytics/src/local-rollup.test.js` 与 `plugins/plugins/omnimux-social/src/publish/orchestrator.test.js` 验证防重算语义；真实宿主跨进程并发写入与长周期线上 14 天样本需发版后观测。

### 基础设施包排序与旧版配置升级顺序保持

- 输入范围：升级包含 `omnimux`、`omnimux-assets`、`omnimux-workflow`、已退役包及 `omnimux-analytics` 的旧版配置清单。
- 性质：`OMNIMUX_PRODUCT_BUNDLES` 须将 `preview`（以 `omnimux` 为首）置于 `infrastructure`（`omnimux-analytics`）之前，确保退役旧包后保留原有顺序且不触发额外重排备份。
- 属性用例：`app/dsh-desktop-next/tests/profiles.spec.ts`
- 撤回后失败：仅在 `app/dsh-desktop-next/src/profile-identity.ts` 将 `OMNIMUX_INFRASTRUCTURE_BUNDLES` 临时移回 `TIERS.tiers.preview` 之前，运行 `corepack yarn workspace dsh-desktop-next vitest run tests/profiles.spec.ts -t "keeps omnimux ahead of infrastructure bundles"` 失败（`AssertionError: expected 3 to be less than 2`）。
- 恢复后通过：恢复为 `TIERS.tiers.preview` 在前、`OMNIMUX_INFRASTRUCTURE_BUNDLES` 在后，`tests/profiles.spec.ts`、`tests/desktop-state.spec.ts`、`tests/omnimux-updater/profiles-override.spec.ts` 共 3 个文件 127 项测试全部通过（退出码 0）。
