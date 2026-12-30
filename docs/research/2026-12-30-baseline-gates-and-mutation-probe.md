# Research: 建立 GOALS.md 实测基线并评估全量治理检查是否立即升级为阻塞门禁

- **Date:** 2026-12-30
- **Verdict:** adapt
- **Ask from:** 仓库负责人（在落盘 [PRINCIPLES.md](../../PRINCIPLES.md) 后建立 [GOALS.md](../../GOALS.md) 并清零结构校验告警）

## Claim

在仓库根目录建立 [GOALS.md](../../GOALS.md) 并启用结构校验，同时评估是否把现有全量工具预算、静默吞错存量与门禁变异检查一并升级为阻塞门禁，能在不增加无关维护成本与外部依赖（P5）的前提下提升安全与诚实状态保障（P1），服务 G1、G2、G3 与 G4。

## Principles check

- 涉及 P1（安全边界默认拒止、状态与失败永远诚实）：所有基线必须实跑采样，不得虚构目标或把已有探针报错伪装成通过。
- 涉及 P2（克制精简）：保持目标精炼为 4 条项目目标与 4 条子系统目标，不把过程清单塞进目标文档。
- 涉及 P5（零新增重依赖、复用既有基础设施）：全部度量直接复用本仓既有 Node 脚本与 `elemental.py`，零新增第三方包，零改动 `app/deepseek-harness/`。
- 未发现原则冲突。

## Goals check

- 目标与基线：覆盖 G1（工具契约 215/215、离线路由 53/53、冷启动提示词 11297 字符）、G2（跨插件边界 0 违规、插件加载 15/15、存量静默吞错 2129 处、门禁变异 4/5 击杀）、G3（Token 未定义 0、浮层阻断 0、UI 存量告警 2 处、双语 100%）、G4（回环更新演练 7/7、分层与工作区元数据全绿）。
- 风险护栏：若把尚未清零的存量静默吞错或含路径解析报错的门禁变异探针直接设为阻塞 CI，会误伤无关 PR 交付。

## Cheapest falsifying check

在主干提交 `27144eafd`（2026-12-30）上直接运行全部既有只读校验脚本，不改业务源码，实测各项基线与退出状态：
- `corepack pnpm --dir plugins run test:agent-tools -- --all --budget`
- `corepack pnpm --dir plugins run verify:global-skills`
- `corepack pnpm --dir plugins run verify:dsw-tokens && corepack pnpm --dir plugins run guard:popover && corepack pnpm --dir plugins run test:ui && corepack pnpm --dir plugins run lint:i18n`
- `corepack pnpm --dir plugins run check:boundaries && corepack pnpm --dir plugins run verify:plugin-load && corepack pnpm --dir plugins run verify:silent-catch && corepack pnpm --dir plugins run test:gate-mutations && node scripts/verify-public-boundaries.mjs`
- `corepack pnpm release:drill --json && node app/scripts/plugin-tiers.mjs --check && node scripts/workspace-check.mjs --check`

预置判据：若全部全量检查均 0 告警 0 报错则全量转阻塞（adopt）；若存在存量未清零项或探针缺陷导致误报则采用分级阻断与基线压降（adapt）；若核心门禁大量不可复现则放弃（reject）。

## Evidence

于 2026-12-30 在提交 `27144eafd` 实测结果（观测事实，未做外推）：
- G1 维度：`test-agent-tools` 215/215 静态与隔离校验通过，53/53 离线路由冒烟通过，27/27 敏感变更工具通过确认守卫；工具定义 172586 字符，提示词 30024 字符（`omni-agent` 冷启动 11297 字符）；`omnimux-bots` 与 `omnimux-browser` 当前在 Layer 5 跳过未计入；`verify-global-skills` 为 4/4 全局自触发、29 个按需技能。
- G2 维度：`verify-plugin-boundaries` 6880 个文件 0/0 违规；`verify-plugin-load` 15/15 通过；`verify-public-boundaries` 通过；`verify-silent-catch` 扫描 2535 个文件命中存量 2129 处（确证 SC1+SC2 520 处，疑似 SC3 1609 处），diff 级新增为 0；`verify-gate-mutations` 击杀 4/5、0 存活，但 `runtime-guard-ssh-unprotected` 因临时目录相对路径导入缺失模块报 1 处 error。
- G3 维度：`verify-dsw-tokens` 19 个包 0 未定义引用；`guard-no-transparent-popover` 2635 个文件 0 阻断；`scan-ui-gates` 734 个视图文件 0 阻断、2 处 UI08 存量告警（`omnimux-influencer/src/client/styles.js`）；`i18n-lint` 59 份词典、15 份清单、28 组中英对 100% 通过。
- G4 维度：`release-loopback-drill` 7/7 场景全通；`plugin-tiers` 通过（10 preview、5 beta、0 alpha、8 retired）；`workspace-check` 与 `desktop-patch-audit` 12/12 全部通过。

## Verdict and next step

结论为 **adapt**：
1. 立即落盘根目录 [GOALS.md](../../GOALS.md) 与本基线研究笔记，使 `elemental.py check --strict` 达到 0 错误、0 警告，作为后续方案评估与发版复盘的单一指标真源。
2. 维持现有增量阻断策略（如 `silent-catch-diff`、阻断级 UI 与安全门禁），暂不把存量 `verify-silent-catch` 全量计数或当前存在 1 处路径报错的 `verify-gate-mutations` 强行升级为阻断 CI。
3. 后续按独立任务跟进三项收敛：修复 `runtime-guard-ssh-unprotected` 变异探针路径解析（G2）、清理 `omnimux-influencer` 2 处 UI08 页头告警（G3）、以及在 Layer 5 预算中补齐 `omnimux-bots` 与 `omnimux-browser` 覆盖（G1）。
