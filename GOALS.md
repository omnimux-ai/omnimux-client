# Project Goals

本项目聚焦**社交营销内容自动化**（TikTok 带货为其中一个垂直业务板块）；国内外统一支持全部社媒平台并随稳定持续扩展，国内仅差异在加速镜像节点与前端合规化匿名模型别称展示。以下目标按优先级从高到低排列（`G5 > G1 > G2 > G3 > G4`）。每个目标均包含指标、实测基线、目标、护栏与可复现测量命令；项目级目标修改须经人工批准。

## Project goals

### G5 — 社交营销内容自动化周有效触达（唯一北极星核心指标）

- **Metric:** 周自动化触达内容数（经工作流画布、批量套拍配方、多 Bot 协同或垂类业务流水线产出，无需人工救火送达目标社媒平台 `published` 或 `saved_to_platform_draft` 且带终态回执与留证的独立营销内容条数，覆盖短视频、图文与动态；国内外统一支持当前 10 大平台并随稳定持续扩展），配套衡量免救火一次送达率与 7 日自动化复跑率
- **Baseline:** 脱敏漏斗采集、本机 90 天按日整数汇总与桌面一键关闭开关已在本分支实装落地（`omnimux-analytics` 晋级 `infrastructure` 常驻预装并补齐 `tab-open`/`tab-close` 与四大终态 `omnimux:funnel` 监听，`GET /omnimux-analytics/local-funnel` 与 `analytics_get_local_funnel` 配对就绪），但**线上连续 14 天真实基线当前仍无法测量**（须待发版并注入收集端站点编号后采集）；本地代理基线为 `omnimux-social` 10 平台发布适配器（1 个内置自动养号脚本 `tiktok-warmup.js`，53 条存量未审计写路由，单测 460/460 通过）与 `omnimux-bots`（94 个测试文件，含 `src/vendor/` 5 个，33/33 个工具已纳入 Layer 5 预算，单测 1056/1056 通过），两者在 [plugin-tiers.json](app/config/plugin-tiers.json) 中仍处于默认关闭的 `beta` 档（注：460/460 与 1056/1056 单测系 2026-12-31 于同日 `ca6406c6a` 实测）
- **Target:** 阶段一（2027-01-31 前）在 [PRIVACY.md](PRIVACY.md) 边界内上线支持一键关闭或显式同意的脱敏漏斗计数并产出首份连续 14 天真实基线，同时补齐门槛推进 `omnimux-social` 与 `omnimux-bots` 晋级 `preview`；阶段二（2027-03-31 前，待首份真实基线校准后锁定）实现活跃自动化工作台周均有效触达内容不少于 5 条、免救火一次送达率不低于 90%、7 日复跑率不低于 35%
- **Guardrail:** 因工具侧失误（撞出口、指纹或时区漂移、冷启动锁误放行）导致的账号风控熔断始终为 0；发布落入 `uncertain` 存疑态比例低于 2%；脱敏计数严禁采集正文、媒体、账号名、提示词与本地路径
- **Method:** 线上脱敏漏斗统计（待 2027-01-31 前在 `omnimux-analytics` 与发布终态补齐）；本地就绪度代理校验 `node app/scripts/plugin-tiers.mjs --check && corepack pnpm --dir plugins run verify:tools && corepack pnpm --filter omnimux-social test && corepack pnpm --filter omnimux-bots test`

### G1 — Agent 工具契约严密、路由可靠且冷启动上下文克制

- **Metric:** 插件工具静态与隔离校验通过率、离线确定性路由回放通过率、敏感变更确认守卫覆盖率、真实模型多轮轨迹一次通过率，以及工具定义与提示词字符预算
- **Baseline:** 248/248 工具通过静态与隔离校验（15/15 插件全量动态装载，0 静态存根，0 未纳入告警），53/53 离线确定性路由回放通过，28/28 敏感变更工具通过确认守卫，源码与契约已登记 248/248 个工具（`legacy-ratchet` 写路由 68 条）；工具定义 221777 字符，提示词段 40610 字符（27 段，`omni-agent` 冷启动 11327 字符），全局自触发技能 4/4、按需零常驻技能 30 个；66 个 Skill 校验 0 错误、3 条中点风格提醒（measured 2026-12-31, base `6c789c4f3`）；真实大模型多轮路由准确率当前无法测量（离线 53/53 非实网模型评测，尚未定期执行 `eval:agent-tools:live`）
- **Target:** 契约、离线回放与确认守卫持续维持 100%，15/15 插件全量动态纳入 Layer 5 度量；在 2027-02-28 前清零 3 条 Skill 中点提醒并跑通首次周度实网 `eval:agent-tools:live` 基线（目标多轮一次通过率不低于 90%）；在 2027-03-31 前相对 `budget-baseline.json` 保持零净超标
- **Guardrail:** `omni-agent` 冷启动提示词不超过 12000 字符，且 `verify-global-skills` 全局自触发技能始终不超过 4 个
- **Method:** `corepack pnpm --dir plugins run test:agent-tools -- --all --budget && corepack pnpm --dir plugins run verify:global-skills && corepack pnpm --dir plugins run verify:skill-quality && corepack pnpm --dir plugins run verify:tools`（实网模型评测按授权执行 `corepack pnpm --dir plugins run eval:agent-tools:live`）

### G2 — 跨插件安全边界默认拒止、底座零改动且错误不静默吞没

- **Metric:** 跨插件边界违规数、插件加载通过率、核心门禁变异击杀率，以及增量与存量确证静默吞错（SC1+SC2）数量
- **Baseline:** 6965/6965 插件源文件 0 跨插件违规（历史直引 0/0），15/15 插件加载通过，12/12 桌面补丁审计通过且 `app/deepseek-harness/` 零改动；增量静默吞错 0 处，扫描 2574 个文件命中存量 2154 处（确证 SC1+SC2 519 处：SC1 191 处、SC2 328 处；疑似 SC3 1635 处）；核心门禁变异 5/5 击杀、0 存活、0 报错（measured 2026-12-31, commit `20b995d86`）
- **Target:** 跨插件违规与增量静默吞错持续维持 0、插件加载持续 15/15、核心门禁变异维持 5/5 击杀（0 报错）；在 2027-03-31 前将存量确证 SC1+SC2 静默吞错压降至不超过 350 处
- **Guardrail:** `verify-public-boundaries` 与 `verify-plugin-boundaries` 始终维持 0 违规，且 `app/deepseek-harness/` 始终保持只读零改动
- **Method:** `corepack pnpm --dir plugins run check:boundaries && corepack pnpm --dir plugins run verify:plugin-load && corepack pnpm --dir plugins run verify:silent-catch && corepack pnpm --dir plugins run test:gate-mutations && node scripts/verify-public-boundaries.mjs`

### G3 — 跨插件桌面界面设计系统统一、浮层不透底且双语文案无缺陷

- **Metric:** 未定义宿主 Token 引用数、浮层防透底阻断数、UI01 至 UI12 规范阻断与存量告警数、双语词典与零中点校验通过率
- **Baseline:** `verify-dsw-tokens` 扫描 19 个插件与共享包（453 个上游 Token）未定义引用 0；`guard-no-transparent-popover` 扫描 2714 个源文件检出 0 处阻断违规（原 `20b995d86` 记录的 2 处回退已清零：`plugins/plugins/omnimux-viewer/src/media-viewer/styles.js:1332` 由 #1730 修复，`plugins/plugins/omnimux-viewer/src/media-viewer/prompt-library-styles.js:367` 由 #1738 清零），`test:popover` 33/33 通过；`scan-ui-gates` 扫描 749 个视图源文件 0 阻断、0 告警（#1736 清理 `omnimux-influencer` 2 处 UI08 空占位页头样式）；`i18n-lint` 扫描 59 份词典、15 份清单、28 组中英对 100% 通过（measured 2026-12-31, base `e30d6d0df` 基础上修复 `#1736`）
- **Target:** 长期标准（Standard）：阻断违规与 `scan-ui-gates` 存量告警持续维持 0，双语校验持续维持 100%
- **Guardrail:** `verify-dsw-tokens` 未定义引用始终为 0，`guard-no-transparent-popover` 始终维持 0 阻断，`i18n-lint` 始终 100% 通过且零中点字符
- **Method:** `corepack pnpm --dir plugins run verify:dsw-tokens && corepack pnpm --dir plugins run guard:popover && corepack pnpm --dir plugins run test:ui && corepack pnpm --dir plugins run lint:i18n`

### G4 — 桌面发布与更新链路零特权可演练、防篡改且元数据一致

- **Metric:** 零特权回环更新演练场景通过数、插件分层对齐状态、工作区元数据一致性、国内外分发能力一致性，以及线上升级触达率与崩溃率
- **Baseline:** `release-loopback-drill` 7/7 场景全通（95ms，覆盖篡改签名拒止、篡改安装包校验拒止、强制升级下限、紧急止血不降级与前向修复）；`plugin-tiers` 校验通过（10 preview、5 beta、0 alpha、8 retired）；`workspace-check` 与 `desktop-patch-audit` 12/12 全部通过；桌面版本 `v2.0.45`，DSH 运行时 `0.4.0-rc.1`（measured 2026-12-31, commit `20b995d86`）；国内外能力统一（仅差异在加速镜像节点与前端合规化匿名模型别称展示）；线上真实活跃安装数、升级触达率与崩溃率当前无法测量（分发端日志不在本仓访问范围，崩溃转储仅留本机）
- **Target:** 长期标准（Standard）：每次发布候选维持 `release-loopback-drill` 7/7 全通、`plugin-tiers` 与 `workspace-check` 零漂移，并经 `release:ctl` 账本与单调放量守卫验证；接入脱敏版本聚合报表后，稳定版 7 天升级触达率不低于 70%
- **Guardrail:** `release-loopback-drill` 任意安全场景不得降级或跳过，锁文件仅允许官方 npm registry 且 `desktop-patch-audit` 维持 0 missing / 0 orphan
- **Method:** `corepack pnpm release:drill --json && node app/scripts/plugin-tiers.mjs --check && node scripts/workspace-check.mjs --check`

## Subsystem goals

### 社媒运营矩阵与本地自动运营（omnimux-social） → serves G5

- **Metric:** 国内外统一平台发布适配器覆盖数、内置自动运营脚本平台覆盖数、HTTP 写路由双面 `legacy-ratchet` 清零数、确证静默吞错数，以及真实发布一次送达率与存疑态占比
- **Baseline:** 单测 460/460 通过（103 个测试文件，于 2026-12-31 `ca6406c6a` 实测）；已实装 10 大平台发布适配器（国内外统一支持并随稳定持续扩展），但本地自动运营引擎仅 1 个内置脚本（`tiktok-warmup.js`）；未审计 `legacy-ratchet` 写路由 53 条（占全仓 68 条的 77.9%）；确证 SC1+SC2 静默吞错 6 处、疑似 SC3 224 处；当前仍为默认关闭的 `beta` 档（measured 2026-12-31, commit `20b995d86`）；真实 10 平台发布成功率、风控拦截率与复盘采集成功率当前无法测量（缺线上脱敏终态事件）
- **Target:** 在 2027-02-28 前清零 53 条未审计写路由（收口工具或明确界面豁免），自动运营脚本扩展至至少 3 个主流平台（覆盖海外与中文社媒），满足晋级 `preview` 门槛；在 2027-03-31 前基于脱敏统计实现真实发布（含草稿箱）一次送达率不低于 92%、`uncertain` 存疑态低于 2%
- **Guardrail:** 严禁自动绕过 CAPTCHA/2FA，非 `dry_run` 发布强制校验 `confirm: true`，账号 `agent_usable=false` 硬拦截，且同出口撞车与时区漂移必须默认阻断
- **Method:** `corepack pnpm --filter omnimux-social test && corepack pnpm --dir plugins run verify:tools && corepack pnpm --dir plugins run verify:silent-catch`

### 多 Bot 团队协同与后台任务编排（omnimux-bots） → serves G5

- **Metric:** 单元测试通过率、Layer 5 工具预算纳入覆盖率、确证 SC1+SC2 静默吞错数，以及真实多 Bot 委派与群聊任务一次完成率
- **Baseline:** 单测 1056/1056 通过（94 个测试文件，含 `src/vendor/` 5 个，于 2026-12-31 `ca6406c6a` 实测）；33/33 个工具与 6 段提示词已 100% 纳入 Layer 5 预算自动度量（工具定义 26031 字符、提示词段 7092 字符，`omni-agent` 冷启动增量 0）；确证 SC1+SC2 静默吞错 89 处（SC1 68 处、SC2 21 处，全仓第二高）、疑似 SC3 170 处；当前仍为默认关闭的 `beta` 档（measured 2026-12-31, base `20b995d86`）；真实用户多 Bot 协作完成率与沉默超时占比当前无法测量（缺线上脱敏终态事件）
- **Target:** 在 2027-02-28 前维持 33/33 工具 Layer 5 预算 100% 覆盖，确证 SC1+SC2 静默吞错压降不少于 50%（89 处降至不超过 44 处），达到 `preview` 准入标准；待脱敏统计上线后实现真实委派一次完成率不低于 90%
- **Guardrail:** 重启核对严守只读查证不重发副作用，结单守卫与私密目录隔离零破坏，未确认停止不得误释放写锁
- **Method:** `corepack pnpm --filter omnimux-bots test && corepack pnpm --dir plugins run test:agent-tools -- --all --budget && corepack pnpm --dir plugins run verify:silent-catch`

### 无限工作流画布（omnimux-workflow） → serves G5

- **Metric:** 200 节点 Host 全链路调度耗时、150 节点真实浏览器交互帧率与掉帧率、确证 SC1+SC2 静默吞错数，以及真实多模态节点执行成功率
- **Baseline:** 200 节点 380 边零延迟基准实测：拓扑分层 1.30ms、纯引擎 103ms、原子保存 39.23ms、创建执行 1635ms、Host 全链路（创建至完成事件）11208ms（17.8 节点每秒，事件持久化与回放日志为主瓶颈）；720 个测试文件；确证 SC1+SC2 静默吞错 79 处、疑似 SC3 270 处（measured 2026-12-31, commit `20b995d86`）；已有真 Chrome 156 节点压测终态记录（`docs/evidence/canvas-pan-perf/perf-summary.json` `phases.t3`, 2026-12-13）为 59.7 至 60.0 FPS、掉帧不超过 0.6%；真实多模态模型节点执行成功率与画布转发布转化率当前无法测量（缺线上脱敏终态事件）
- **Target:** 在 2027-03-31 前将 200 节点 Host 全链路调度耗时压降至 3 秒以内，150 节点压测维持掉帧率低于 1%，确证 SC1+SC2 静默吞错降至不超过 40 处
- **Guardrail:** 会话画布保持单页隔离与软占用，后台离屏排队不得抢占用户前台焦点，模型参数校验与实时网关快照保持零漂移
- **Method:** `node plugins/plugins/omnimux-workflow/scripts/perf-baseline.mjs && corepack pnpm --dir plugins run verify:model-contracts && corepack pnpm --dir plugins run verify:silent-catch`（浏览器渲染压测：`node plugins/plugins/omnimux-workflow/scripts/canvas-perf-bench.mjs`）

### 多轨视频剪辑、批量套拍与本地视频处理（omnimux-clip 与 omnimux-video） → serves G5

- **Metric:** 写路由双面 `legacy-ratchet` 清零数、无头与草稿态剪辑读取可靠性、确证 SC1+SC2 静默吞错数，以及配方批量套拍（最多 20 项）一次完成率与 MP4 导出成功率
- **Baseline:** `omnimux-clip` 111 个测试文件、`legacy-ratchet` 写路由 1 条、确证 SC1+SC2 静默吞错 6 处；`omnimux-video` 35 个测试文件、确证 SC1+SC2 静默吞错 3 处（measured 2026-12-31, commit `20b995d86`）；真实用户批量套拍完成率与本地 MP4 导出成功率当前无法测量（缺线上导出与配方批跑脱敏事件）
- **Target:** 在 2027-02-15 前清零 `omnimux-clip` 剩余 1 条未审计写路由，收敛无头与草稿读取链路保障编辑器未在前台打开时仍可可靠读取与诊断；在 2027-03-31 前基于脱敏统计实现真实 MP4 导出成功率不低于 95%、配方批量套拍单批完成率不低于 90%
- **Guardrail:** 导出与清空轨道保持显式确认守卫，多轨解码超限须提供中文说明与本地代理转码而非静默卡死
- **Method:** `corepack pnpm --filter omnimux-clip test && corepack pnpm --filter omnimux-video test && corepack pnpm --dir plugins run verify:tools`

### 虚拟角色与品牌 IP 工坊（omnimux-influencer） → serves G5

- **Metric:** 测试文件覆盖数、写路由双面 `legacy-ratchet` 清零数、UI08 存量告警数，以及云端角色任务成功率
- **Baseline:** 单测 10/10 通过但全模块仅 4 个测试文件（全仓最薄，于 2026-12-31 `ca6406c6a` 实测）；未审计 `legacy-ratchet` 写路由 2 条；UI08 页头告警已清零（0 处，#1736 移除空占位私有页头类，measured 2026-12-31, base `e30d6d0df` 基础上修复 `#1736`）；确证 SC1+SC2 静默吞错 0 处（measured 2026-12-31, commit `20b995d86`）；真实云端角色生成与动作迁移成功率当前无法测量（缺线上脱敏任务统计）
- **Target:** 维持 UI08 告警 0 处；在 2027-02-28 前清零剩余 2 条未审计写路由，并将核心 10 工具与安全边界测试文件补齐至不少于 15 个；待脱敏统计接入后实现云端生成成功率不低于 90%
- **Guardrail:** 动作迁移视频不得自动写入角色核心资产库，上传路径严格校验魔数与非软链边界
- **Method:** `corepack pnpm --filter omnimux-influencer test && corepack pnpm --dir plugins run test:ui && corepack pnpm --dir plugins run verify:tools`

### 灵感监测与浏览器伴侣（omnimux-inspiration 与 omnimux-browser） → serves G5

- **Metric:** Layer 5 工具预算覆盖率、6 平台只读采集离线夹具与真浏览器配对 E2E 通过率、确证 SC1+SC2 静默吞错数，以及真实跨平台采集与扩展配对成功率
- **Baseline:** `omnimux-inspiration` 209 个测试文件、确证 SC1+SC2 静默吞错 36 处；`omnimux-browser` 244 个测试文件、确证 SC1+SC2 静默吞错 5 处，且 27/27 个工具与 1 段提示词已 100% 纳入 Layer 5 预算自动度量（工具定义 19608 字符、提示词段 2552 字符，`omni-agent` 冷启动增量 0）（measured 2026-12-31, base `20b995d86`）；真实 6 平台外部采集成功率与 Chrome 扩展首次配对成功率当前无法测量（缺线上脱敏统计）
- **Target:** 维持 `omnimux-browser` Layer 5 自动预算度量 100% 覆盖，6 平台只读采集夹具与真浏览器配对回归持续保持 100% 通过，`omnimux-inspiration` 确证 SC1+SC2 静默吞错压降至不超过 20 处
- **Guardrail:** 跨站鉴权与未登录外部浏览器阻断不得放宽，超时取消禁止泄漏孤儿标签页
- **Method:** `corepack pnpm --filter omnimux-inspiration test && corepack pnpm --filter omnimux-browser test && corepack pnpm --dir plugins run test:agent-tools -- --all --budget`

### 品牌与商品知识库（omnimux-products） → serves G5

- **Metric:** 写路由双面齐备率、跨行业落地页（电商、SaaS 与品牌官网）首屏渐进填充耗时 P95 与完整入库成功率，以及确证 SC1+SC2 静默吞错数
- **Baseline:** 8/8 HTTP 写路由已 100% 完成工具映射或显式 `ui-only` 豁免（`legacy-ratchet` 0 条，于 #1681 清零）；51 个测试文件（路由单测 58/58 于 2026-12-31 `ca6406c6a` 复验通过）；确证 SC1+SC2 静默吞错 23 处（measured 2026-12-31, commit `20b995d86`）；已有单站点本地优先启发式填充 397ms 证据（`docs/evidence/product-link-import-perf-qa.json`, 2026-12-31）；多行业 20 站点真实链接加真实大模型提取完整率当前无法测量（缺固定多行业样本集与线上埋点）
- **Target:** 维持 8/8 写路由 0 遗留；在 2027-02-28 前建立 20 站点跨行业落地页回归集，实现首屏渐进填充 P95 不超过 2 秒、完整入库率不低于 85%
- **Guardrail:** 本地原始素材路径零挪动、零物理删除，资产关联引用缺失必须显式标注而非静默隐藏
- **Method:** `corepack pnpm --filter omnimux-products test && corepack pnpm --dir plugins run verify:tools`

### 创作资产库（omnimux-assets） → serves G5

- **Metric:** 云端公共目录规模与下载探针成功率、写路由双面 `legacy-ratchet` 清零数，以及确证 SC1+SC2 静默吞错数
- **Baseline:** 内置云端公共目录 6375 条（场景 3396、道具 940、素材钩子 848、音频 617、角色 423、风格 151）；103 个测试文件；未审计 `legacy-ratchet` 写路由 9 条；确证 SC1+SC2 静默吞错 33 处（measured 2026-12-31, commit `20b995d86`）；真实用户云端保存成功率与素材入工作流转化率当前无法测量（缺线上脱敏统计）
- **Target:** 在 2027-03-31 前清零 9 条未审计写路由，云端资产下载探针成功率不低于 99%，确证 SC1+SC2 静默吞错压降至不超过 15 处
- **Guardrail:** 所有跨插件读取一律经中枢 `mediaResolver` 与魔数校验，严禁透传裸路径
- **Method:** `corepack pnpm --filter omnimux-assets test && corepack pnpm --dir plugins run verify:tools && corepack pnpm --dir plugins run check:boundaries`

### 营销技能、专家与团队市场（omnimux-market） → serves G5

- **Metric:** 目录未分类（`other`）占比、Skill 质量错误与中点警告数、确证 SC1+SC2 静默吞错数，以及安装后 7 日调用率
- **Baseline:** 市场目录共 498 条（技能 372、专家 88、团队 18、连接器 12、套件 8），其中 329 条（66.1%）落入 `other` 分类；66 个 Skill 校验 0 错误、3 条中点风格提醒；134 个测试文件；确证 SC1+SC2 静默吞错 62 处（measured 2026-12-31, commit `20b995d86`）；真实用户安装转化率与 7 日调用率当前无法测量（缺线上脱敏统计）
- **Target:** 在 2027-02-28 前清零 3 条 Skill 中点提醒，重构社媒营销场景分类将 `other` 占比从 66.1% 压降至低于 20%，确证 SC1+SC2 静默吞错压降至不超过 30 处；待脱敏统计上线后追踪并推动安装后 7 日调用率不低于 40%
- **Guardrail:** 全局模型可自触发技能始终不超过 4 个（`G1` 护栏），新增垂类能力一律按需加载
- **Method:** `corepack pnpm --dir plugins run verify:skills && corepack pnpm --filter omnimux-market test && corepack pnpm --dir plugins run verify:silent-catch`

### 垂直业务板块：TikTok 跟爆选品（omnimux-tiktok-selection） → serves G5

- **Metric:** 单元测试通过率、写路由双面对齐率、确证 SC1+SC2 静默吞错数，以及三闸筛选到商品库与自动化发布流转的转化率
- **Baseline:** 单测 85/85 通过（13 个测试文件，于 2026-12-31 `ca6406c6a` 实测）；13/13 HTTP 写路由 100% 完成工具映射或显式豁免（`legacy-ratchet` 0 条）；确证 SC1+SC2 静默吞错 0 处（measured 2026-12-31, commit `20b995d86`）；真实选品命中率、合规误拦率与同步出片转化率当前无法测量（缺线上脱敏统计）
- **Target:** 长期作为平台首个垂直业务包工程标杆维持 0 写路由欠账与 0 确证静默吞错；在 2027-03-31 前补齐三闸筛选到商品库与自动化发布的脱敏转化漏斗基线
- **Guardrail:** 数据源缺失渠道拆分指标时显式按策略处理绝不伪造，合规审查解析失败一律阻断不放行
- **Method:** `corepack pnpm --filter omnimux-tiktok-selection test && corepack pnpm --dir plugins run verify:tools`

### 无头遥测与可观测底座（omnimux-analytics） → serves G5

- **Metric:** 单元测试通过率，以及对工作台 Tab 曝光、内容生产终态与社媒发布终态的脱敏事件覆盖率
- **Baseline:** `omnimux-analytics` 已晋级 `infrastructure` 常驻预装（市场隐藏），新增桌面一键关闭开关（`desktop-preferences-extra.json` 的 `usageAnalytics`，默认开启）与 `OMNIMUX_ANALYTICS_DISABLED=1` 硬开关，已覆盖旧舞台页（`stage-open` / `stage-close`）、工作台标签页（`tab-open` / `tab-close`）与四大自动化终态（`funnel-social-publish`、`funnel-clip-export`、`funnel-workflow-run`、`funnel-bot-task`），并提供本机 90 天按日整数汇总与 `analytics_get_local_funnel` 工具，单测 89/89 通过（measured 2026-12-31, base `40c930992`）；线上连续 14 天真实基线须待发版并注入收集端站点编号后采集
- **Target:** 在 2027-01-31 前于 [PRIVACY.md](PRIVACY.md) 边界内扩展工作台 Tab 曝光与核心自动化漏斗（生产、导出、发布/存草稿终态错误码）脱敏计数，提供明确授权或一键关闭机制并产出首份连续 14 天真实基线
- **Guardrail:** 永不采集输入参数、提示词、错误原文、媒体内容、账号名与本地路径；遥测异常零影响工具执行与主业务管线
- **Method:** `corepack pnpm --filter omnimux-analytics test`

### Agent 工具与技能激活（omnimux Hub 与全插件） → serves G1

- **Metric:** 全局模型可自触发技能数、`omni-agent` 冷启动提示词字符数，以及实网模型多轮轨迹评测覆盖度
- **Baseline:** 全局自触发技能 4/4（`clip-craft`、`clip-motion-code`、`clip-recreate`、`omnimux-social-data`），按需零常驻技能 30 个；`omni-agent` 冷启动提示词 11327 字符；`omnimux` 确证 SC1+SC2 静默吞错 166 处（measured 2026-12-31, commit `20b995d86`）；实网多轮轨迹评测当前未定期执行
- **Target:** 长期标准（Standard）：全局自触发技能维持不超过 4 个，新增垂直能力默认走按需域激活；在 2027-03-31 前将 `omnimux` 确证 SC1+SC2 静默吞错压降至不超过 100 处
- **Guardrail:** Layer 3 离线路由回放维持 53/53 通过，且动态上下文不得写入静态 `systemPrompt.section`
- **Method:** `corepack pnpm --dir plugins run verify:global-skills && corepack pnpm --dir plugins run test:agent-tools -- --all --budget`

### 安全门禁自检与错误暴露（安全与质量基础层） → serves G2

- **Metric:** 核心门禁变异探针击杀数与 diff 级新增静默吞错数
- **Baseline:** 门禁变异 5/5 击杀、0 存活、0 报错；diff 级新增静默吞错 0 处（measured 2026-12-31, commit `20b995d86`）
- **Target:** 长期标准（Standard）：核心门禁变异维持 5/5 击杀且 0 报错，并在 2027-03-31 前配合 G2 将全仓存量确证 SC1+SC2 静默吞错压降至不超过 350 处
- **Guardrail:** 任意核心门禁变异不得出现 `survived > 0`，且 `prepush:check` 中的 `silent-catch-diff` 始终阻断新增空 catch
- **Method:** `corepack pnpm --dir plugins run test:gate-mutations && corepack pnpm --dir plugins run verify:silent-catch:diff`

### 设计系统、媒体查看器与组件收敛（omnimux-viewer 与 dsh-ui-kit） → serves G3

- **Metric:** `guard-no-transparent-popover` 阻断违规数、`scan-ui-gates` 存量告警数、未定义宿主 Token 引用数，以及全格式预览打开成功率
- **Baseline:** `omnimux-viewer` 87 个测试文件、确证 SC1+SC2 静默吞错 9 处（measured 2026-12-31, commit `20b995d86`）；`guard-no-transparent-popover` 扫描 2714 个源文件检出 0 处阻断违规（原 `prompt-library-styles.js:367` 与 `styles.js:1332` 2 处回退已全部清零），`test:popover` 33/33 通过；`scan-ui-gates` 0 阻断、0 告警（#1736 已清理 `omnimux-influencer` 2 处 UI08 空占位页头样式），未定义 Token 0 处（measured 2026-12-31, base `e30d6d0df` 基础上修复 `#1736`）；真实用户跨格式预览成功率当前无法测量（缺线上脱敏统计）
- **Target:** 长期标准（Standard）：维持 `guard-no-transparent-popover` 与 `scan-ui-gates` 双双 0 阻断 0 告警，并补齐真实跨格式预览成功率脱敏统计
- **Guardrail:** `verify-dsw-tokens` 维持 0 未定义引用，浮层在亮暗主题下均保持不透明背景
- **Method:** `corepack pnpm --dir plugins run test:ui && corepack pnpm --dir plugins run verify:dsw-tokens && corepack pnpm --dir plugins run guard:popover`

### 桌面壳与更新控制面（app/dsh-desktop-next 与 release-ctl） → serves G4

- **Metric:** 回环更新演练通过率、上游补丁审计通过数、高并发桌面单测通过率与 Golden E2E 通过率
- **Baseline:** `release-loopback-drill` 7/7 通过，`desktop-patch-audit` 12/12 通过（measured 2026-12-31, commit `20b995d86`）；桌面单元测试 258 个测试文件，于同日 `ca6406c6a` 高并发下实测 2543/2558 通过（3 失败、12 跳过、1 处 `file-drag` 时序错误）；15 项 Golden E2E 本次未实测
- **Target:** 长期标准（Standard）：演练维持 7/7 全通，发版流程全量经 `release:ctl` 账本与审批哈希校验，且保持国内外统一能力与合规匿名模型别称一致性；在 2027-02-28 前消除桌面单测高并发失败并恢复 Golden E2E 15/15 全通
- **Guardrail:** 禁止无审批哈希执行远端发布或止血回切，禁止灰度比例倒退
- **Method:** `corepack pnpm release:drill --json && node scripts/desktop-patch-audit.mjs && cd app && corepack yarn workspace dsh-desktop-next test`

## Met goals

- 2026-12-30 — 跨插件历史直接源码导入清零达标：0/0（覆盖 6880 个插件源文件，目标为 0）。
- 2026-12-31 — 核心门禁变异探针路径解析修复达标：5/5 击杀、0 存活、0 报错（目标为 5/5 击杀且 0 报错，原基线 4/5 击杀、1 报错，#1691）。
- 2026-12-31 — `omnimux-products` HTTP 写路由双面对齐清零达标：8/8 完成工具映射或显式 `ui-only` 豁免（`legacy-ratchet` 0/0，#1681）。
- 2026-12-31 — G1 插件工具 Layer 5 自动化度量全覆盖达标：15/15 插件动态纳入度量（补齐 `omnimux-bots` 33 项与 `omnimux-browser` 27 项工具及 7 个提示词段，0 静态存根、0 未纳入告警，`omni-agent` 冷启动维持不超过 12000 字符，#1721）。
- 2026-12-31 — G3 浮层防透底阻断回退清零达标：`guard-no-transparent-popover` 0/2713 阻断违规、`test:popover` 33/33 通过（原基线 2 处回退中 `styles.js:1332` 已由 #1730 修复，`prompt-library-styles.js:367` 已替换为不透明 `var(--dsw-alias-bg-layer-2, var(--dsw-alias-bg-base))`）。
- 2026-12-31 — G3 `scan-ui-gates` UI08 存量告警清零达标：扫描 749 个客户端视图源文件 0 阻断、0 告警（#1736 移除 `omnimux-influencer` 空占位私有页头样式类，保持标准 `.omx-stage-sticky` 滚动契约与全高云端视图）。
