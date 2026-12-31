---
title: "跨仓 Skill 资产分层治理契约"
id: "contract-cross-repo-skill-governance"
type: "contract"
status: "living"
authority: "L1"
date: "2026-12-23"
updated: "2026-12-24"
---

# 跨仓 Skill 资产分层治理契约

本文档定义 `omnimux-client`（桌面工作台）与 `omnimux-gateway`（外部 Agent CLI / MCP）之间 Skill 资产的单一真源分层、隔离红线与收敛路线。机器可读登记表见 [cross-repo-skill-governance.json](cross-repo-skill-governance.json)。

## 1. 三层架构原则（禁止运行时拼装）

| 层级 | 内容 | 维护与消费方式 |
| --- | --- | --- |
| 共享知识内核层 | 领域方法论 `references/*.md`、输入输出 `schemas/*.schema.json`、零依赖校验脚本（`validate*.mjs`） | 按领域指定唯一真源主仓（`ssotRepo`），通过 `kernel-checksums.json` 记录 SHA-256；各仓 PR CI 运行离线自校验，跨仓双向 `--against` 对账由 `.github/workflows/skill-kernel-sync-audit.yml` 每日定时及手动触发巡检（维护唯一开放 `skill-kernel-drift` 告警 Issue 并在恢复后自动关闭，不阻塞双仓 PR 合并） |
| 端侧薄运行时外壳 | `SKILL.md` 与端侧工具绑定（桌面端为工作台工具映射 + `domains.js` 自动域激活；网关为 `OMNIMUX.md`） | 各自保持端内闭环与自洽确认门控，禁止在运行时把网关通用方法论与桌面工具手册强行交由模型拼接 |
| 宿主独占资产 | 桌面 Clip/工作台/元能力与 Headless JSON 抽取契约（24 项）；网关 CLI 中枢与托管接口入口（4 项） | 严禁跨仓混装 |

## 2. 强制边界

1. **插件内部 Headless 契约隔离**：登记表中 `headlessOnly: true` 的 12 个技能（`video-analyze`、`video-reverse-prompt`、`workflow-director-analyze`、`workflow-image-reverse-prompt`、`workflow-video-deconstruct`、`inspiration-deconstruct`、`inspiration-translate`、`products-brand-strategy`、`products-digital-basics`、`products-physical-import`、`tiktok-selection-risk-audit`、`tiktok-selection-video-script`）仅用于各插件后端 `headlessSkill` JSON 抽取，禁止进入 `catalog/index.json`、`presets/omni-agent/skills.json`、`catalog/preset-skills.json` 与 `omnimux-gateway`。
2. **网关目录治理红线**：`omnimux-gateway/cli/skill/<id>/` 下业务技能必须声明 `codeExecutionCore: false`，禁止包含 `scripts/` 目录；零依赖校验脚本放技能根目录（如 `validate-app-social-plan.mjs`）。
3. **客户端质量与预设单源红线**：
   - `presets/omni-agent/preset-shelf.json` 是 `omni-agent` 与 `tiktok-agent` 默认预设货架的唯一编辑入口；
   - `presets/omni-agent/skills.json` 与 `catalog/preset-skills.json` 的 `omni-agent` / `tiktok-agent` 段由 `plugins/scripts/generate-preset-skills.mjs` 确定性生成，禁止手工编辑或硬编码静态 `installed` 字段；
   - `SKILL.md` 入口保持 `<= 140` 行且 `<= 11,000` 字节，所有工具引用须通过 `verify-skill-quality.mjs` Q4 校验。

## 3. 分阶段状态（区分已实现与规划中）

| 阶段 | 状态 | 内容 |
| --- | --- | --- |
| **Phase 0** | 当前已实现 | 固化 77 项四象限登记表；落地 `preset-shelf.json` + `generate-preset-skills.mjs`（补齐 `app-social-video`、`ugc-ad-replicate`、`viral-slideshow-replicate`、`short-drama-selling`、`clip-craft` 共 38 项默认预设）；更新 `skill-finder/SKILL.md`；下线冗余 `ugc-unboxing-hook`；补齐 `domains.js` 工具域映射 |
| **Phase 1** | 当前已实现 | 落地跨仓 `kernel-checksums.json` + `verify-skill-kernel-sync.mjs`；完成样板 A（`app-social-video` 桌面真源 → 网关 CLI 薄壳）与样板 B（G1 `replicate-viral-video` ↔ `recreate-viral-video` 共享内核合并对齐） |
| **Phase 2** | 当前已实现 | Wave 2A 完成 G2–G9 剩余重叠项的共享方法论内核与 `canonicalId`/`replacedBy` 对齐、`verify-skill-kernel-sync.mjs` 的 `localRoot` 白名单与路径加固、以及 `omnimux-ecom-platform-rules` 与 1D 调研方法论反哺 `omnimux-research/references/`；Wave 2B 引入网关独占的 5 个通用视觉内核（`social-card` 纯文本内核、`multi-angle-product-image`、`a-plus-content`、`image-recreation`、`infographic`），双仓共 15 个共享内核（43 份文件）通过 SHA-256 双向对账 |

## 4. 四象限规模对账

- **象限一（`shared-kernel`）**：38 项（`omnimux-client` 主源 30 项 + `omnimux-gateway` 主源 8 项）
- **象限二（`desktop-only`）**：26 项（桌面工具、编排与元能力 12 项 + 会话引导 2 项 + Headless 抽取契约 12 项）
- **象限三（`gateway-only`）**：4 项（`omnimux`、`omnimux-research`、`omnimux-influencer`、`omnimux-social`）
- **象限四（`consolidate`）**：13 项（横跨 G1–G9 共 9 组重叠，去重后净收敛为 68 项正交资产）
