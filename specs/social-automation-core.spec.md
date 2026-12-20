# omnimux-social 本地自动化引擎与 TikTok 自动养号规范（Slice 1）

## 背景与目标

在 `omnimux-social` 插件内自建本地自动化脚本执行引擎与定时计划调度器，打通面向真机 iOS WDA（后续可扩展浏览器/多平台）的批处理自动化基座，并交付首个内置脚本 `tiktok.warmup`（TikTok 自动养号）。

本规范对应 Slice 1（核心引擎、调度器、`tiktok.warmup` 脚本与单测/集成测试），不涉及 HTTP 路由、`ctx.tools` 清单变更、React UI 页面及多平台扩展（留待 Slice 2）。

## 假设

1. 基于 `setTimeout` 分片唤醒（单次最长 1 小时 `.unref()`）与原子 JSON 状态持久化的自建 `PlanScheduler` 能在节点进程内按设备串行调度自动化计划，不依赖 DSH 内置 `ctx.schedule`，且每次唤醒与执行脚本过程不触发任何 LLM 调用。
2. `IosDeviceDriver` 新增 `purpose: 'automation'` / `caller: 'automation'` 租约隔离后，后台自动养号无法抢占用户打开屏幕弹窗（`ownerCaller === 'ui'`）或发布任务（`purpose === 'publish'`）的设备控制权，也不会因同账号同设备而相互踩踏。
3. 组合 `ios-observe-batch`（屏幕元素解析与上下文识别）与 `ios-wda-client` 坐标手势的 `tiktok.warmup` 状态机，可在纯模拟/真实 WDA 驱动契约下完成推荐页浏览、关键词视频检索、主页检索与概率互动（点赞/收藏/关注/评论区浏览），并在命中验证码/登录拦截时安全挂起（`needs_human_auth`），绝不绕过人机校验。

## 证伪方式

1. 定时器分片与防雪崩恢复验证：在单元测试中推进模拟时钟验证跨超过 `maxTimerSliceMs` 的远期计划正常触发、进程重启恢复时对过期 `nextRunAt` 仅快进到下一未来槽位而不补发积压批次、以及连续 3 次整批全败触发自动熔断暂停。
2. 真机租约互斥与串行队列验证：在集成测试中注入真实 `createIosDeviceDriver` 验证同一设备多计划触发自动排队串行执行、UI 打开屏幕租约期间触发养号立即返回 `device_busy` 并记录失败、取消中断信号可及时终止运行并释放租约。
3. `tiktok.warmup` 风控与行为门控验证：使用伪 WDA `deviceDriver` 覆盖 5 项前置检查、参数越界拒收、`browse_feed` / `search_video` / `search_profile` 三分支、`noKey`/`hasKey` 独立概率开关、非英文文本校验（`20008`）以及命中认证弹窗立即暂停（`needs_human_auth`）且不触发点击绕过动作。

## 架构设计边界

### 模块布局

- `plugins/plugins/omnimux-social/src/constants.js`：补充 `AUTOMATION_*` 状态枚举、错误码、默认配额限制与 `TIKTOK_WARMUP_ACTIONS`。
- `plugins/plugins/omnimux-social/src/paths.js`：补充 `automationDir`、`automationPlansFile`、`automationRunsFile`、`automationDictsFile`。
- `plugins/plugins/omnimux-social/src/devices/ios-driver.js`：扩展 `acquireLease` 与 `releaseLease`，支持 `purpose: 'automation'` / `caller: 'automation'` 并保持对 `ui`、`publish` 租约的同账号隔离保护。
- `plugins/plugins/omnimux-social/src/automation/dict-store.js`：词库管理存储（原子读写、名称去重、关键词清洗、引用计数校验）。
- `plugins/plugins/omnimux-social/src/automation/plan-store.js`：定时计划持久化与纯函数调度计算（`daily`、`weekly`、`once`、指定日期及 IANA 时区转换、错峰偏移约束）。
- `plugins/plugins/omnimux-social/src/automation/run-log-store.js`：运行记录与日志持久化（启动孤儿清理、有界裁剪与单次重试计数累加）。
- `plugins/plugins/omnimux-social/src/automation/script-registry.js`：本地内置脚本注册表（脚本元信息、JSON 参数约束、前置检查与执行入口）。
- `plugins/plugins/omnimux-social/src/automation/scripts/tiktok-warmup.js`：`tiktok.warmup`（TikTok 自动养号）完整实现，内置中文错峰与行为节奏控制，不调用外部 LLM。
- `plugins/plugins/omnimux-social/src/automation/run-executor.js`：按设备串行执行队列、幂等防重、错峰等待、自动重试（0 到 3 次）、人工重跑上限 5 次（48000）、取消中止与人机校验恢复标记。
- `plugins/plugins/omnimux-social/src/automation/plan-scheduler.js`：自建定时调度守护（分片唤醒定时器、启动对账防雪崩、触发前落盘推进防重复、3 次全败熔断暂停、时间窗口冲突检测）。
- `plugins/plugins/omnimux-social/src/automation/index.js` 与 `src/index.js`：在插件启动时初始化 `automation` 子系统并清理孤儿任务，在插件卸载时先停调度器与执行器再销毁 `deviceDriver`。

### 核心错误码映射（对应任务日志）

- `48000`：单次运行记录人工重跑次数达到上限（最大 5 次）或自动重试耗尽
- `20002`：运行被人工取消或系统关闭中止
- `20008`：包含非英文文本（关键词或评论文本仅支持英文 ASCII 可打印字符）
- `20115` / `20133`：平台安全验证或账号登录/风控限制拦截，挂起等待人工接管

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：architecture, workflow
- 决策边界：在 `omnimux-social` 内部构建无 LLM 参与的本地自动化调度与执行内核并落地 `tiktok.warmup`，要求严格遵守既有 `devices` 租约隔离与 JSON 原子持久化约定，单测和全量插件门禁必须零跳过通过。

### 对标 1：omnimux-social 现有发布编排与设备租约架构

- 来源：omnimux-client 仓内 `plugins/plugins/omnimux-social`（`src/devices/ios-driver.js` 与 `src/publish/orchestrator.js`）
- 固定版本：6cc6a826c
- 证据引用：plugins/plugins/omnimux-social/src/devices/ios-driver.js:63 与 plugins/plugins/omnimux-social/src/index.js:207
- 证据等级：source-read
- 许可证核验：本仓库自有源码（同仓复用，遵循项目根 LICENSE，无外部代码引入）
- 借鉴点：复用 `writeJsonFileAtomic` 单文件原子持久化、启动阶段 `reconcileOrphaned*` 孤儿对账恢复、以及 `ios-driver` 基于 `purpose` 与 `ownerCaller` 的互斥租约设计，使自动化任务天然兼容已有的投屏交互与发布优先级。
- 不采用及原因：发布编排围绕单条媒体物料注入与多平台表单草稿构造生命周期，且缺少固定频率日程推进与 3 次连续失败熔断机制，不直接将养号塞入发布状态机，而是抽象独立的 `PlanScheduler` + `RunExecutor`。
- 反面样本或已知限制：发布编排依赖单次媒体注入与提交结果不确定态（`uncertain`），若把无产物的持续浏览与周期调度混入其中，会混淆状态机边界并加重重试语义复杂度。

### 对标 2：GeeLark 桌面端自动化编排工作台（产品行为观测）

- 来源：https://www.geelark.com/ （GeeLark Desktop macOS 客户端公开自动化页面）
- 固定版本：v4.5.6
- 证据引用：https://www.geelark.com/ 与 GeeLark Desktop v4.5.6 自动化面板四标签页布局及 TikTok AI 养号模板表单
- 证据等级：local-run
- 许可证核验：闭源商业软件仅作公开交互流程观测，未复制任何代码、图标、样式或文案资产
- 借鉴点：采用「模板注册 + 词库资产 + 定时计划 + 运行日志（含重试上限与人机介入恢复）」四段式域模型；参考 `tiktok.warmup` 将有无关键词拆为独立开关、错峰间隔与浏览时长随机区间配置，避免机械固定周期。
- 不采用及原因：不采用云手机集群计费、中心化 RPA 远程下发及重型可视化节点连线引擎，因为 `omnimux-social` 定位是连接用户本地真机的单机客户端插件，本地 Node 分片定时器与声明式脚本注册表更轻量、可测试且无额外依赖开销。
- 反面样本或已知限制：云端集中调度依赖远端设备池与付费网络通道，脱离本机 USB/Wi-Fi WDA 直连场景时增加了运维复杂度与跨端调试成本，不适合本插件本地优先定位。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（基于现状最小改动：复用 DSH `ctx.schedule` + 发布队列） | 少写定时器模块 | 违反自建调度边界，且每次触发易耦合 Agent 会话激活逻辑；发布状态机混入无产物浏览任务会导致状态污染 | 需要设备级错峰串行、3 次熔断、人工挂起与 5 次重跑上限时逻辑碎片化 | 放弃 |
| 方案 B（推荐方案：`omnimux-social/src/automation/` 自建调度与执行内核） | 调度零 LLM 消耗、与 `ios-driver` 租约原生互斥、支持任意 `ScriptDefinition` 扩展及独立单测 | 需自行维护跨天时区计算与分片定时器防 `setTimeout` 溢出 | 进程长时间睡眠跨天时依赖重启对账补偿，因此必须配套实现启动对账不补跑历史积压 | 采用 |

### 证伪条件与最小验证

- 推翻条件：若自建分片定时器在 24.8 天以上延迟、进程重启或设备租约竞争下产生重复触发、漏释放设备租约或阻塞插件 `dispose()`，则须重设计调度内核。
- 最小实验：编写覆盖时区跨日计算、孤儿恢复、真实 `createIosDeviceDriver` 租约竞争、`tiktok.warmup` 全流程与插件生命周期 `apply`/`dispose` 的单元与集成测试，要求 `corepack pnpm --filter omnimux-social test` 全绿且 `verify:decision-research` / `verify:silent-catch:diff` / `verify:no-cycles` 通过。
- 原创与许可证声明：全部代码与规格均为本仓库原创实现，未复制任何第三方或闭源软件源码、图标及静态文案资产；产品业务模型仅参照公开界面工作流设计并以原创工程契约重构。
