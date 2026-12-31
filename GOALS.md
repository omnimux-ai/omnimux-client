# Project Goals

本项目衡量交付与治理是否达标的可量化目标，按优先级从高到低排列（`G1 > G2 > G3 > G4`）。每个目标均包含指标、实测基线、目标、护栏与可复现测量命令；项目级目标修改须经人工批准。

## Project goals

### G1 — Agent 工具契约严密、路由可靠且冷启动上下文克制

- **Metric:** 插件工具静态与隔离校验通过率、离线路由冒烟通过率、敏感变更确认守卫覆盖率，以及工具定义与提示词字符预算
- **Baseline:** 247/247 工具通过静态与隔离校验（15/15 插件全量动态装载，0 静态存根，0 未纳入告警），53/53 离线路由冒烟通过，28/28 敏感变更工具通过确认守卫；工具定义 220385 字符，提示词段 40610 字符（27 段，omni-agent 冷启动 11327 字符），全局自触发技能 4/4、按需技能 30 个（measured 2026-12-31, base `20b995d86`）
- **Target:** 契约、离线路由与确认守卫持续维持 100%，15/15 插件全量动态纳入 Layer 5 度量；在 2027-03-31 前相对 `budget-baseline.json` 保持零净超标
- **Guardrail:** `omni-agent` 冷启动提示词不超过 12000 字符，且 `verify-global-skills` 全局自触发技能始终不超过 4 个
- **Method:** `corepack pnpm --dir plugins run test:agent-tools -- --all --budget && corepack pnpm --dir plugins run verify:global-skills`

### G2 — 跨插件安全边界默认拒止、底座零改动且错误不静默吞没

- **Metric:** 跨插件边界违规数、插件加载通过率、核心门禁变异击杀率，以及增量与存量确证静默吞错（SC1+SC2）数量
- **Baseline:** 6880/6880 插件源文件 0 跨插件违规（历史直引 0/0），15/15 插件加载通过，12/12 桌面补丁审计通过且 `app/deepseek-harness/` 零改动；增量静默吞错 0 处，存量命中 2129 处（确证 SC1+SC2 520 处，疑似 SC3 1609 处）；核心门禁变异 5/5 击杀、0 存活、0 报错（measured 2026-12-31，非变异存量计数沿用 2026-12-30 `27144eafd` 基线）
- **Target:** 跨插件违规与增量静默吞错持续维持 0、插件加载持续 15/15、核心门禁变异维持 5/5 击杀（0 报错）；在 2027-03-31 前将存量确证 SC1+SC2 静默吞错压降至不超过 350 处
- **Guardrail:** `verify-public-boundaries` 与 `verify-plugin-boundaries` 始终维持 0 违规，且 `app/deepseek-harness/` 始终保持只读零改动
- **Method:** `corepack pnpm --dir plugins run check:boundaries && corepack pnpm --dir plugins run verify:plugin-load && corepack pnpm --dir plugins run verify:silent-catch && corepack pnpm --dir plugins run test:gate-mutations && node scripts/verify-public-boundaries.mjs`

### G3 — 跨插件桌面界面设计系统统一、浮层不透底且双语文案无缺陷

- **Metric:** 未定义宿主 Token 引用数、浮层防透底阻断数、UI01 至 UI12 规范阻断与存量告警数、双语词典与零中点校验通过率
- **Baseline:** `verify-dsw-tokens` 扫描 19 个插件与共享包（453 个上游 Token）未定义引用 0；`guard-no-transparent-popover` 扫描 2635 个源文件 0 阻断；`scan-ui-gates` 扫描 734 个视图源文件 0 阻断、2 处 UI08 存量告警（`omnimux-influencer/src/client/styles.js`）；`i18n-lint` 扫描 59 份词典、15 份清单、28 组中英对 100% 通过（measured 2026-12-30, commit `27144eafd`）
- **Target:** 阻断违规持续维持 0 且双语校验持续 100%；在 2027-02-28 前将 `scan-ui-gates` 存量告警从 2 处清零至 0 处
- **Guardrail:** `verify-dsw-tokens` 未定义引用始终为 0，`guard-no-transparent-popover` 始终为 0 阻断，`i18n-lint` 始终 100% 通过且零中点字符
- **Method:** `corepack pnpm --dir plugins run verify:dsw-tokens && corepack pnpm --dir plugins run guard:popover && corepack pnpm --dir plugins run test:ui && corepack pnpm --dir plugins run lint:i18n`

### G4 — 桌面发布与更新链路零特权可演练、防篡改且元数据一致

- **Metric:** 零特权回环更新演练场景通过数、插件分层对齐状态与工作区元数据一致性
- **Baseline:** `release-loopback-drill` 7/7 场景全通（覆盖篡改签名拒止、篡改安装包校验拒止、强制升级下限、紧急止血不降级与前向修复）；`plugin-tiers` 校验通过（10 preview、5 beta、0 alpha、8 retired）；`workspace-check` 与 `desktop-patch-audit` 12/12 全部通过（measured 2026-12-30, commit `27144eafd`）
- **Target:** 长期标准（Standard）：每次发布候选维持 `release-loopback-drill` 7/7 全通、`plugin-tiers` 与 `workspace-check` 零漂移，并经 `release:ctl` 账本与单调放量守卫验证
- **Guardrail:** `release-loopback-drill` 任意安全场景不得降级或跳过，锁文件仅允许官方 npm registry 且 `desktop-patch-audit` 维持 0 missing / 0 orphan
- **Method:** `corepack pnpm release:drill --json && node app/scripts/plugin-tiers.mjs --check && node scripts/workspace-check.mjs --check`

## Subsystem goals

### Agent 工具与技能激活（omnimux Hub 与全插件） → serves G1

- **Metric:** 全局模型可自触发技能数与 `omni-agent` 冷启动提示词字符数
- **Baseline:** 全局自触发技能 4/4（`clip-craft`、`clip-motion-code`、`clip-recreate`、`omnimux-social-data`），按需零常驻技能 30 个；`omni-agent` 冷启动提示词 11327 字符（measured 2026-12-31, base `20b995d86`）
- **Target:** 长期标准（Standard）：全局自触发技能维持不超过 4 个，新增垂直能力默认走按需域激活
- **Guardrail:** Layer 3 离线路由冒烟维持 53/53 通过，且动态上下文不得写入静态 `systemPrompt.section`
- **Method:** `corepack pnpm --dir plugins run verify:global-skills && corepack pnpm --dir plugins run test:agent-tools -- --all --budget`

### 安全门禁自检与错误暴露（安全与质量基础层） → serves G2

- **Metric:** 核心门禁变异探针击杀数与 diff 级新增静默吞错数
- **Baseline:** 门禁变异 5/5 击杀、0 存活、0 报错；diff 级新增静默吞错 0 处（measured 2026-12-31）
- **Target:** 长期标准（Standard）：核心门禁变异维持 5/5 击杀且 0 报错，并在 2027-03-31 前配合 G2 将存量确证 SC1+SC2 静默吞错压降至不超过 350 处
- **Guardrail:** 任意核心门禁变异不得出现 `survived > 0`，且 `prepush:check` 中的 `silent-catch-diff` 始终阻断新增空 catch
- **Method:** `corepack pnpm --dir plugins run test:gate-mutations && corepack pnpm --dir plugins run verify:silent-catch:diff`

### 设计系统与组件收敛（dsh-ui-kit 与插件客户端） → serves G3

- **Metric:** `scan-ui-gates` 存量告警数与未定义宿主 Token 引用数
- **Baseline:** 存量告警 2 处（`omnimux-influencer/src/client/styles.js` 的 UI08 页头样式类），阻断违规 0 处，未定义 Token 0 处（measured 2026-12-30, commit `27144eafd`）
- **Target:** 在 2027-02-28 前迁移上述 2 处为 `dsh-ui-kit` 的 `PageHeader`，使存量告警清零至 0
- **Guardrail:** `verify-dsw-tokens` 与 `guard-no-transparent-popover` 维持 0 违规且不引入裸色或半透明浮层
- **Method:** `corepack pnpm --dir plugins run test:ui && corepack pnpm --dir plugins run verify:dsw-tokens && corepack pnpm --dir plugins run guard:popover`

### 桌面壳与更新控制面（app/dsh-desktop-next 与 release-ctl） → serves G4

- **Metric:** 回环更新演练通过率与上游补丁审计通过数
- **Baseline:** `release-loopback-drill` 7/7 通过，`desktop-patch-audit` 12/12 通过（measured 2026-12-30, commit `27144eafd`）
- **Target:** 长期标准（Standard）：演练维持 7/7 全通，且发版流程全量经 `release:ctl` 账本与审批哈希校验
- **Guardrail:** 禁止无审批哈希执行远端发布或止血回切，禁止灰度比例倒退
- **Method:** `corepack pnpm release:drill --json && node scripts/desktop-patch-audit.mjs`

## Met goals

- 2026-12-30 — 跨插件历史直接源码导入清零达标：0/0（覆盖 6880 个插件源文件，目标为 0）。
- 2026-12-31 — 核心门禁变异探针路径解析修复达标：5/5 击杀、0 存活、0 报错（目标为 5/5 击杀且 0 报错，原基线 4/5 击杀、1 报错）。
- 2026-12-31 — G1 插件工具 Layer 5 自动化度量全覆盖达标：15/15 插件动态纳入度量（补齐 `omnimux-bots` 33 项与 `omnimux-browser` 27 项工具及 7 个提示词段，0 静态存根、0 未纳入告警，`omni-agent` 冷启动维持不超过 12000 字符）。
