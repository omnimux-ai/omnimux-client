# Spec: Skill 套件治理与 `verify:skills` 统一门禁

## 1. 背景与目标

针对 OmniMux 客户端随包分发的全部产品 Skill 与市场目录 Skill（62+ 个），清理存量外部体系手册残留、单文件过长入口与失效资产链接，建立由统一入口 `verify:skills` 编排的纯 Node 零外部依赖静态质量门禁，并在重点生产 Skill 中落盘预检校验脚本。

## 2. 改动边界（分两期 PR 交付）

- **PR 1（`feat/skill-suite-cleanup`）**：
  - 原地重构 `plugins/plugins/omnimux-market/catalog/skills/replicate-viral-video/`：移除外部 Hypit 概念文档与 `agents/openai.yaml` 残留，保留原 `slug`、`catalog/index.json` 映射与对外测试契约；重写为 OmniMux 原生视频复刻顶层编排技能（`SKILL.md` + 4 份按需 `references/` + `schemas/video-replication-plan.schema.json` + `scripts/validate_video_replication_plan.mjs`）。
  - 无损拆分瘦身 `shoppable-carousel`（549 行拆至 <= 115 行主入口 + 3 份 `references/`）与 `replicate-carousel`（504 行拆至 <= 115 行主入口 + 2 份 `references/`），各补齐零依赖预检脚本 `scripts/validate_carousel_plan.mjs` 与 `scripts/validate_carousel_replication.mjs`。
  - 修复 `stickman-video-director/SKILL.md` 失效 `references/examples.md` 链接并补齐原创示例。
  - 为 3 个新增预检脚本补齐单测。
- **PR 2（`feat/verify-skills-gate`）**：
  - 新增零依赖 `plugins/scripts/verify-skill-quality.mjs`（Q1–Q6 六维静态检查）与 `plugins/scripts/verify-skill-quality.test.mjs`。
  - 在 `plugins/package.json` 暴露 `verify:skill-quality` 与 `verify:skills` 总入口，接入 `verify:gates`、`test:gates`、`governance-manifest.json` 与 `.github/workflows/quality-gate.yml`。

## 3. 核心不变量与门禁指标

1. 全量随产品分发 `SKILL.md`（`plugins/*/skills/*`、`omnimux-market/catalog/skills/*`、`omnimux-market/catalog/experts/*/skills/*`）保持 `name === 目录 slug`、合法 YAML frontmatter，且正文 `<= 140` 行、`<= 11,000` 字节。
2. `SKILL.md` 与 `references/**/*.md` 的相对路径、Markdown `#anchor`（按 GitHub heading slug）与随附资源路径 100% 可达（剥离围栏代码块及通配占位符），`.mjs/.js` 脚本通过 `node --check`。
3. 全部 Skill 与 `references/**/*.md` 所引用的具体 OmniMux 工具名 100% 属于工作区实际注册运行时工具集合（复用 `verify-skill-hygiene.mjs` 工具扫描真源）。
4. 全部自研（`first-party`）Skill（显式安装向导 `hypit-setup` 除外）不得残留外部未集成运行时契约或私有宿主硬编码路径（禁止语境除外）。
5. `DEFAULT_MARKET_EXPERTS` 每位专家声明的 `toolDomains` 完整覆盖其挂载 `skills[]` 所引用的受管工具。
6. 门禁脚本零外部 npm 依赖，满足 CI 免 `pnpm install` 步骤运行要求。

## 4. 验收命令

```bash
corepack pnpm --dir plugins run verify:skills
node --test plugins/scripts/verify-skill-quality.test.mjs plugins/scripts/verify-skill-hygiene.test.mjs plugins/scripts/verify-skill-bilingual.test.mjs plugins/scripts/verify-global-skills.test.mjs plugins/scripts/verify-governance-registry.test.mjs plugins/scripts/verify-preset-skills-materialization.test.mjs plugins/scripts/verify-agents-md.test.mjs
corepack pnpm --filter omnimux-market test
corepack pnpm --filter omnimux-inspiration test
node scripts/workspace-check.mjs --check
git diff --check
```
