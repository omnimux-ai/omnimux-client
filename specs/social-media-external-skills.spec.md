# 社媒创作、短剧、LinkedIn 与内容运营外部技能入库（130 项）

Tracking Issue: #684

## 背景与研究依据

1. 用户需求：将本地资产库中筛选出的高热且开源协议清晰（MIT / Apache-2.0）的社媒内容创作、去 AI 味、图文卡片、短剧生产、LinkedIn 个人品牌与跨平台增长运营类外部技能（共 22 个上游仓库、130 项精选子技能）入库至 `omnimux-market` 技能广场，作为按需稀疏安装的选装技能使用，遵循 SeaLeap（#418）架构规范。
2. 对标研究与仓内架构审计：
   - 22 个入选上游仓均经过 GitHub API 实时树与许可核验，排除非商用协议（CC BY-NC / 个人学习许可）、强传染协议（AGPL / GPL）、无 LICENSE 仓库以及子目录内含符号链接或跨目录 `../` 断链的条目。其中 `ZJU-REAL/Easel` 远端主分支路径已迁移至 `skills/builtin/*`，`alchaincyf/huashu-skills`、`alchaincyf/huashu-design` 与 `alchaincyf/x-mentor-skill` 默认分支为 `master`。
   - 8 个高星单技能仓库（如 `blader/humanizer`、`op7418/Humanizer-zh`、`alchaincyf/huashu-design`、`alchaincyf/huashu-art-motion`、`s1dashu/ip-as-logo-skill`、`alchaincyf/x-mentor-skill`、`op7418/Youtube-clipper-skill`、`JuneYaooo/self-media-compliance-review`）的 `SKILL.md` 位于仓库根目录（`.`）。现行 `install.js` 的 `fetchGitTree` / `fetchGitTreeAsync` 仅支持子目录 `sparse-checkout`，需扩展支持 `source.path === "."` 的浅克隆与安全过滤（跳过 `.git` 与 `.DS_Store`，仍递归拒绝符号链接）。
   - 现有 `omnimux-market` 广场的「全部」视图与首页 `featured-skills.json` 必须严格守恒为 37 个一方自研技能；所有 130 个新增外部技能统一标记 `recommended: false`、`origin: "third-party"`、`installType: "marketplace"`、`source.type: "git"`，仅在对应 6 大场景分类视图和搜索中展示，并按生态/平台/能力维度提供二级筛选胶囊。

## 假设

1. **根目录与子目录统一 Git 按需安装**：在 `src/expert/install.js` 为 `fetchGitTree` 与 `fetchGitTreeAsync` 增加 `isRootGitPath(sub)`（`.` / `./`）分支，使用 `--filter=blob:none --no-checkout` 浅克隆并在存在旧 `sparse-checkout` 配置时自动切换，同时在 `cpRecursive` / `cpRecursiveAsync` 过滤 `.git` 与 `.DS_Store` 并保持递归 `lstat` 符号链接拦截，可在零仓内代码拷贝前提下统一支撑根目录单技能仓与子目录多技能仓并发安全安装。
2. **多许可多来源诚实呈现与平台筛选扩展**：在 `skill-picker-logic.js` 与 `PlazaCardGrid.jsx` 扩展 `EXTERNAL_PLATFORM_ORDER`，覆盖社媒增长、社媒洞察、小红书、图文视觉、文案润色、短剧创作、视频动效、内容复用、合规排版、LinkedIn 与 X；在 `FeaturedCard.jsx` 优先展示真实 `item.license`（如 `MIT` / `Apache-2.0`）；在 `i18n.js` 将外部分组标题收敛为通用「外部开源技能 / External Open-Source Skills」，并在 `skills-ui.js` 为携带 `需环境配置` 标签的条目渲染诚实的运行环境提示。
3. **130 项双语目录完整入库与署名闭环**：在 `catalog/index.json` 新增 130 条 `sk-ext-*` 技能指针（覆盖 `scene-video` 24、`scene-replicate` 4、`scene-visual` 24、`scene-research` 15、`scene-growth` 59、`scene-tools` 4），保持「全部」视图严格 37 项一方技能、零 slug 冲突、纯正中英文四元字段（无中点分隔符），并在 `THIRD_PARTY_NOTICES.md` 登记全部 22 个上游仓库的精确条目数、固定 commit SHA 与开源许可。

## 证伪方式

- 在 `src/expert/install.test.js` 验证：`source.path === "."` 在同步与异步路径下均可完整安装根目录 `SKILL.md` 及 `references/` / `scripts/`，跳过 `.git` 与 `.DS_Store`，拒绝任意深度的符号链接，并兼容同一仓库缓存目录在根目录与子目录模式间切换。
- 在 `tests/e2e/social-media-external-skills.spec.js` 验证：130 个 `sk-ext-*` 条目全部具备完整元数据与远端合法路径、准确分布于 6 大场景、不泄露到「全部」与首页、`PlazaCardGrid` 在全部 6 个场景正确渲染二级筛选并保持官方置顶、`FeaturedCard` 诚实展示 `MIT` 与 `Apache-2.0` 徽章、根目录与子目录技能的本地 Git 安装/卸载及 `catalog-provider` `/` 候选联动闭环成立，以及 Chromium 实测窄/宽视口（780px / 1480px）下筛选栏与卡片零溢出、点击命中准确。
- 执行 `build:all`、`omnimux-market` 全量单测与类型检查、`verify:skill-bilingual`、`verify:skill-hygiene`、`verify:dsw-tokens`、`verify:licenses`、`verify:product-baseline`、`verify:silent-catch`、`check:boundaries`、`test:ui`、`test:gates`、`bundle-lock.mjs`、`workspace-check.mjs --check`，并在隔离 worktree 启动真实 Web 服务完成明暗双主题与宽窄视口浏览器验收及至少一次真实 Git 安装/卸载核验。

## 旧标准变更

- `plugins/plugins/omnimux-market/src/client/skill-scenario.test.js` :: `场景 taxonomy：6 个垂直场景，每个都有成员，36 个技能无未映射孤儿`
- `plugins/plugins/omnimux-market/tests/e2e/sealeap-external-skills.spec.js` :: `广场「全部」视图严格守恒 36 项，零外部技能泄露；单场景官方置顶在先`
- `plugins/plugins/omnimux-market/tests/e2e/market-all-skills-bilingual.spec.js` :: `E2E-1 字典完整度与质量门禁：全量技能在 catalog 中具备纯净中英文四元多语言字段且严禁机翻粘连英文`
- `plugins/plugins/omnimux-market/tests/e2e/aigc-category.spec.js` :: `E2E 安装源：场景技能全部为内置 bundled 或 plugin 源且物理目录存在`

## 验收标准

1. `catalog/index.json` 新增 130 个精选外部技能指针（总外部技能 325 项），`recommended: false`，6 个场景分布准确，广场「全部」与首页 `featured-skills.json` 仍严格保持 37 个一方技能。
2. `THIRD_PARTY_NOTICES.md` 完整记录 22 个上游仓库的仓库名、许可协议、条目数量与基线 commit SHA。
3. `install.js` 安全支持 `source.path === "."` 与子目录 `git` 安装；UI 支持全场景二级筛选胶囊、真实 `MIT` / `Apache-2.0` 徽章、通用外部标题及环境前置说明。
4. 全量门禁、单测/E2E、`bundle-lock`、worktree 浏览器实测与真仓安装闭环全部通过。
