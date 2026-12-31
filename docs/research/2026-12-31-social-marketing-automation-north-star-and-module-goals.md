# Research: 定位调整为社交营销内容自动化后的北极星核心指标与模块子目标重构

- **Date:** 2026-12-31
- **Verdict:** adapt
- **Ask from:** 项目负责人（定位调整为社交营销内容自动化，TikTok 带货为其中一个垂直业务板块；国内外统一支持全部社媒平台并随稳定持续扩展，国内仅差异在加速镜像节点与前端合规化匿名模型别称展示）

## Claim

将项目唯一北极星核心指标锁定为**周自动化触达内容数**（`G5`），把既有工程门禁 `G1` 至 `G4` 保留为防退化基础并按 `G5 > G1 > G2 > G3 > G4` 排序，同时补齐 15 条服务于 `G5` 与 `G1` 至 `G4` 的子系统目标与如实标注的「当前无法测量」清单，能在不突破本地优先隐私承诺（P1）且不引入额外外部重依赖（P5）的前提下消除「只看工程门禁、看不见业务交付」的目标盲区。

## Principles check

- 涉及 P1（安全边界默认拒止、状态与失败永远诚实）：所有基线按实跑结果与实际提交记录，无法获取的线上数据显式标注「无法测量」并说明原因，不编造线上转化数字，不隐瞒 `omnimux-viewer` 浮层透底回退与 `legacy-ratchet` 欠账。
- 涉及 P2（首屏做减法、克制精简）：项目级核心指标收敛为唯一北极星 `G5`（其余 `G1` 至 `G4` 承接安全、契约、设计与发布基线），不堆砌虚荣指标（下载量、Star 数、原始工具调用数）。
- 涉及 P3（高风险前置结构化把关、失败与试错原位可逆）：北极星口径只计入合规受控的 `published` 或 `saved_to_platform_draft` 终态，保留 `confirm: true` 与 `uncertain` 护栏，严禁为冲高触达量放松发布确认与防风控熔断。
- 涉及 P4（严守宿主视觉体系与真实能力边界）：明确 `omnimux-social` 已具备国内外 10 平台统一适配器但自动运营脚本仍仅 1 个，对外口径须在后续独立 PR 与真实能力对齐。
- 涉及 P5（零改只读底座、零新增重型运行时依赖）：全部基线复用仓库既有校验脚本与 `elemental.py` 完成，不修改 `app/deepseek-harness/`，不引入新依赖。
- 未发现原则冲突。

## Goals check

- 既有目标 `G1`、`G2`、`G3`、`G4` 全部保留原 ID 且刷新至提交 `20b995d86`（2026-12-31，桌面 `v2.0.45`，DSH `0.4.0-rc.1`）实测基线。
- 新增最高优先级项目目标 `G5`（周自动化触达内容数），建立「核心业务交付（`G5`）> 工具契约（`G1`）> 安全与错误暴露（`G2`）> 设计系统（`G3`）> 发布控制面（`G4`）」的排序。
- 风险护栏：若仅以本地导出视频数作为北极星，会把产品窄化为单机剪辑工具而忽略多平台分发、定时排期与多 Bot 编排；若不补齐脱敏计数而虚构线上目标基线，则会制造虚假进度。

## Cheapest falsifying check

在提交 `20b995d86`（2026-12-31，以及同日 `ca6406c6a` 补充的单插件测试读数）上只读核对全部现有脚本、目录清单与隐私策略，检验三项前提：① 现有 `GOALS.md` 是否已包含业务交付指标；② 当前代码与 `PRIVACY.md` 是否支持直接测量全量真实用户周触达内容数；③ 支撑「社交营销内容自动化」的核心模块是否已处于默认可用且无重大门禁欠账状态。

预置判据：若已有完备业务北极星且全量线上可测则维持现状（reject）；若核心方向成立但存在核心指标缺失、数据断层与模块错配则重构目标体系与补齐测量链路（adapt）；若核心能力完全不存在则退回立项调研（ask）。

## Evidence

### 1. 观测事实（2026-12-31，提交 `20b995d86`，桌面 `v2.0.45`，DSH `0.4.0-rc.1`）

- **G1 维度**：`test:agent-tools -- --all --budget` 装配 219 个工具并全部通过静态与隔离校验，53/53 离线确定性路由回放通过，27/27 敏感变更工具通过确认守卫；工具定义 174746 字符，提示词段 30966 字符（`omni-agent` 冷启动 11327 字符）；`omnimux-bots`（32 个工具参数未计入）与 `omnimux-browser` 在 Layer 5 跳过未纳入度量；`verify:global-skills` 为 7 个插件 34 个随包技能（全局自触发 4/4、按需 30）；`verify:skill-quality` 检查 66 个 Skill 0 错误、3 条中点风格提醒；`verify:tools` 扫描 247/247 个已实装工具与契约一致，HTTP 写路由 109 条（`tool` 32、`ui-only` 9、`legacy-ratchet` 68：social 53、assets 9、omnimux 3、influencer 2、clip 1；products 8/8 与 tiktok-selection 13/13 已 100% 对齐）。
- **G2 维度**：`verify-plugin-boundaries` 扫描 6965 个插件源文件 0/0 违规；`verify-plugin-load` 15/15 通过；`verify-public-boundaries` 通过；`verify-gate-mutations` 5/5 击杀、0 存活、0 报错（#1691 已修复）；`verify-silent-catch` 扫描 2574 个文件命中存量 2154 处（确证 SC1+SC2 519 处：SC1 191 处、SC2 328 处；疑似 SC3 1635 处；diff 级新增 0）。按插件确证 SC1+SC2：`omnimux` 166、`omnimux-bots` 89、`omnimux-workflow` 79、`omnimux-market` 62、`omnimux-inspiration` 36、`omnimux-assets` 33、`omnimux-products` 23、`omnimux-viewer` 9、`omnimux-social` 6、`omnimux-clip` 6、`omnimux-browser` 5、`omnimux-video` 3、`omnimux-analytics` 2、`omnimux-influencer` 0、`omnimux-tiktok-selection` 0。
- **G3 维度**：`verify-dsw-tokens` 扫描 19 个包（453 个上游 Token）未定义引用 0；`guard-no-transparent-popover` 扫描 2701 个源文件检出 2 处阻断违规回退（`plugins/plugins/omnimux-viewer/src/media-viewer/prompt-library-styles.js:367` 与 `plugins/plugins/omnimux-viewer/src/media-viewer/styles.js:1332`）；`scan-ui-gates` 扫描 740 个视图源文件 0 阻断、2 处 UI08 存量告警（`plugins/plugins/omnimux-influencer/src/client/styles.js:38` 与 `:44`）；`i18n-lint` 59 份词典、15 份清单、28 组中英对 100% 通过。
- **G4 维度**：`release-loopback-drill` 7/7 场景全通（95ms）；`plugin-tiers` 校验通过（10 preview、5 beta、0 alpha、8 retired）；`workspace-check` 与 `desktop-patch-audit` 12/12 通过，`app/deepseek-harness/` 零改动。
- **新定位相关结构事实**：
  - `omnimux-social` 已实装 10 大平台发布适配器（bilibili、douyin、facebook、instagram、kuaishou、tiktok、wechat-channels、x、xhs、youtube），但 `src/automation/scripts/` 仅 1 个内置自动运营脚本（`tiktok-warmup.js`），且仍处于默认关闭的 `beta` 档并占全仓 77.9%（53/68）的 `legacy-ratchet` 写路由。
  - `omnimux-bots` 仍处于默认关闭的 `beta` 档，32 个工具未纳入 Layer 5 预算，确证静默吞错 89 处。
  - `omnimux-market` 目录共 498 条（技能 372、专家 88、团队 18、连接器 12、套件 8），其中 `other` 占 329 条（66.1%）。
  - `omnimux-assets` 云端公共目录共 6375 条（场景 3396、道具 940、素材钩子 848、音频 617、角色 423、风格 151）。
  - `omnimux-workflow` 200 节点 380 边零延迟基准：拓扑分层 1.30ms、纯引擎 103ms、原子保存 39.23ms、创建执行 1635ms、Host 全链路 11208ms（17.8 节点每秒；1002 事件，89 事件每秒）。
  - `omnimux-tiktok-selection` 13/13 写路由 0 遗留、0 确证静默吞错，适合作为垂类业务板块工程标杆。
  - `omnimux-influencer` 仅 4 个测试文件（全仓最薄），并占全仓仅剩的 2 处 UI08 存量告警。
  - 同日 `ca6406c6a` 补充单测实跑：`omnimux-social` 460/460、`omnimux-bots` 1056/1056、`omnimux-tiktok-selection` 85/85、`omnimux-analytics` 74/74、`omnimux-influencer` 10/10、`omnimux-products` 路由单测 58/58；桌面单测高并发下 2543/2558（3 失败、12 跳过、1 处 `file-drag` 时序错误）；15 项 Golden E2E 本次未实测。

### 2. 当前明确「无法测量」的数据（不编造）

- **业务结果类**：全量真实用户的周自动化触达内容数、10 平台发布一次送达率、`uncertain` 存疑态占比、风控拦截率、7 日复跑率、配方批量套拍完成率、选品到出片转化率（原因：本地优先无脱敏终态事件上报，`omnimux-social` 与 `omnimux-bots` 默认关闭，`omnimux-analytics` 默认隐藏且不覆盖工作台 Tab 与发布/导出终态）。
- **线上运行态与模型效果类**：活跃安装数、稳定版升级触达率、真实崩溃率、官方路由多模态生成成功率与延迟 P95、BYOK 调用成功率、真实大模型多轮工具路由准确率（离线 53/53 仅确定性回放）、全量提示词缓存命中率（原因：无分发端/网关生产日志访问权限，BYOK 直连不可见，未跑实网 `eval:agent-tools:live`）。
- **采集与市场漏斗类**：6 平台外部只读采集成功率、Chrome 扩展首次配对成功率、跨行业 20 站点落地页大模型提取完整率、市场技能与专家安装后 7 日调用率、全格式预览打开成功率（原因：缺工作台 Tab 与关键动作终态脱敏计数）。

## Verdict and next step

结论为 **adapt**：

1. 本 PR 正式更新根目录 [GOALS.md](../../GOALS.md)，新增最高优先级北极星目标 `G5`（周自动化触达内容数），刷新 `G1` 至 `G4` 至 `20b995d86` 实测基线，补齐 15 条子系统目标，并记录 `omnimux-products` 写路由清零达标（#1681）。
2. 明确国内外能力统一口径：国内与国外统一支持当前 10 大社媒平台并随稳定持续扩展，国内差异仅在加速镜像节点与前端合规化匿名模型别称展示。
3. 后续独立 PR 按优先级推进（不在本纯文档 PR 中混改源码或对外文档）：
   - **修复阻断回退（G3）**：清理 `omnimux-viewer` 提示词库弹窗与 `@` 浮层 2 处裸用半透明菜单 Token 违规，恢复 `guard-no-transparent-popover` 0 阻断。
   - **补齐可观测底座（G5）**：扩展 `omnimux-analytics` 支持工作台 Tab 曝光与无内容脱敏漏斗计数（提供明确授权或一键关闭开关），采集首份连续 14 天真实基线。
   - **对外定位对齐（文档）**：同步修订 `README.md` 与 `docs/README.zh-CN.md`，从「TikTok 带货短视频工作台」及旧国内限制表述对齐到「社交营销内容自动化」与国内外统一支持口径。
   - **推进核心引擎晋级（G5）**：清零 `omnimux-social` 53 条 `legacy-ratchet` 写路由并扩充多平台自动运营脚本，补齐 `omnimux-bots` 32 个工具预算度量并压降确证静默吞错，达标后经负责人批准由 `beta` 晋级 `preview`。
   - **分类与性能收敛（G5/G1/G4）**：重构 `omnimux-market` 分类将 `other` 占比压降至低于 20% 并清零 3 条 Skill 中点提醒；排查 `omnimux-workflow` 200 节点 Host 全链路 11.21s 落盘开销；修复桌面单测高并发时序失败并跑通 15 项 Golden E2E。
