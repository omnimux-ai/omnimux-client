# 跨仓 Skill 共享知识内核 Phase 2 Wave 2B 规格说明

- 目标：将 `omnimux-gateway` 独占的 5 个通用视觉方法论内核（`social-card` 纯文本内核、`multi-angle-product-image`、`a-plus-content`、`image-recreation`、`infographic`）以「共享内核 SHA-256 锁定 + 桌面薄运行时外壳」方式接入 `omnimux-client` 市场目录，零新增二进制 `.webp` 媒体文件，并将双仓共享内核扩展至 15 个（43 份文件），完成 Phase 2 全量收敛。
- 关联文档：`plugins/docs/contracts/cross-repo-skill-governance.md`、`plugins/docs/contracts/cross-repo-skill-governance.json`

## 假设

1. 对 `social-card` 仅同步纯文本自洽内核（7 份无外部/贴图断链的参考文档、2 套 HTML 种子模板、1 份 WebGL 辅助脚本与校验脚本：网关 `validate-social-deck.mjs` 映射客户端 `scripts/validate_social_deck.mjs`），桌面背景改用 CSS 令牌、`assets/magazine-bg-webgl.js`、资产库或经授权生图，既保留完整设计系统与校验脚本又严格满足零新增二进制媒体红线。
2. 对 `multi-angle-product-image`、`a-plus-content` 与 `image-recreation` 各自蒸馏宿主无关的 `references/kernel-methodology.md` 并同步核心 `schemas/`，避免把大量仅适合 CLI 离线文档浏览的样例目录搬入桌面包。
3. 新引入的 5 个视觉技能按治理表登记为市场可选技能（`presetCategory: null`，预设货架维持 38 项不变），市场官方精选目录从 40 项增至 45 项并复用现有封面图 `skill-card-{2..6}.webp`。

## 证伪方式

1. 若双向 `verify-skill-kernel-sync.mjs --against <peer-repo>` 未报 `OK (15 shared kernel(s) aligned)`，则跨仓同步未达成。
2. 若 `verify-tracked-media.mjs --diff --base origin/main --head HEAD` 检出任意新增二进制/媒体文件，则违反客户端媒体零新增红线。
3. 若 `verify-skill-hygiene.mjs`、`verify-skill-quality.mjs`、`verify-skill-bilingual.mjs`（45/45）、`generate-featured-skills.mjs --check`（45）、`generate-preset-skills.mjs --check`（38）或受影响单测任一失败，则目录、双语或技能质量门禁不达标。

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：contract
- 决策边界：更新公共治理契约 `plugins/docs/contracts/cross-repo-skill-governance.{md,json}` 与 `kernel-checksums.json`（10 -> 15 个共享内核、17 -> 43 份文件），新增 5 个桌面技能目录、`catalog/index.json`（40 -> 45 官方精选）、`skill-recommendations.json`、`featured-skills.json` 与 `domains.js` 工具域映射；不修改预设货架（保持 38 项），不新增任何 `.webp` 或第三方依赖。

### 对标 1：本仓 Wave 2A 跨仓共享内核契约（omnimux-ai/omnimux-client）

- 来源：omnimux-ai/omnimux-client
- 固定版本：42ba9edd23f8196855a8cffb77cd2a379cf360fa
- 证据引用：https://github.com/omnimux-ai/omnimux-client/blob/42ba9edd23f8196855a8cffb77cd2a379cf360fa/plugins/docs/contracts/cross-repo-skill-governance.md ; https://github.com/omnimux-ai/omnimux-client/blob/42ba9edd23f8196855a8cffb77cd2a379cf360fa/plugins/scripts/verify-skill-kernel-sync.mjs
- 证据等级：source-read
- 许可证核验：AGPL-3.0（公开主仓 LICENSE 已核对，本仓内原位扩展零外部复制）
- 借鉴点：沿用 Wave 2A 双向 SHA-256 校验、`verify-tracked-media.mjs` 媒体零新增门禁以及 `titleEn` 正则与双语齐备门禁。
- 不采用及原因：不把这 5 个视觉技能塞进默认预设货架 `preset-shelf.json`，遵守治理表 `presetCategory: null` 规划，控制新会话默认上下文税。
- 反面样本或已知限制：`social-card` 的 `content-planning.md` 与 `screenshot-treatment.md` 引用了 `.webp` 贴图目录及外部检索工具名，因此排除在纯文本内核之外。

### 对标 2：omnimux-ai/omnimux-gateway（5 个视觉技能 SSOT 真源）

- 来源：omnimux-ai/omnimux-gateway
- 固定版本：6faa7bf7290856143914894294f87b2a988d2b74
- 证据引用：https://github.com/omnimux-ai/omnimux-gateway/blob/6faa7bf7290856143914894294f87b2a988d2b74/cli/skill/social-card/SKILL.md ; https://github.com/omnimux-ai/omnimux-gateway/blob/6faa7bf7290856143914894294f87b2a988d2b74/cli/skill/multi-angle-product-image/SKILL.md ; https://github.com/omnimux-ai/omnimux-gateway/blob/6faa7bf7290856143914894294f87b2a988d2b74/cli/skill/a-plus-content/SKILL.md ; https://github.com/omnimux-ai/omnimux-gateway/blob/6faa7bf7290856143914894294f87b2a988d2b74/cli/skill/image-recreation/SKILL.md ; https://github.com/omnimux-ai/omnimux-gateway/blob/6faa7bf7290856143914894294f87b2a988d2b74/cli/skill/infographic/SKILL.md
- 证据等级：source-read
- 许可证核验：AGPL-3.0（公开网关仓 LICENSE 已核对，仅同步纯文本内核与蒸馏方法论，无二进制复制或非兼容引入）
- 借鉴点：以网关 5 个视觉技能为 `ssotRepo: "omnimux-gateway"` 唯一真源，同时清理 `social-card/references/background-systems.md` 的遗留第三方 seed 标记、`platform-specs.md` 的特定宿主文案，以及 `title-shortener.md` / `template-*.html` / `validate_social_deck.mjs` / `infographic/references/checklist.md` 中点字符。
- 不采用及原因：不搬运 `social-card/assets/screenshot-backgrounds/**/*.webp`（9 张贴图二进制）进客户端 Git。
- 反面样本或已知限制：桌面端 `social-card` 若需贴图背景，须经资产库或用户授权后生图补充。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 基于现状最小改动（5 个视觉技能仅留在网关，桌面端不可用） | 零客户端改动 | 桌面端用户无法发现和使用多角度图、A+ 模块、参考图改编、信息图与社交卡片排版 | 桌面市场缺失 5 个关键视觉场景，跨端技能资产无法完成收敛闭环 | 放弃 |
| 方案 B（推荐方案：纯文本共享内核 SHA-256 锁定 + 桌面薄外壳 + 复用现有封面图） | 零新增二进制媒体、双仓 15 个内核双向校验对齐、桌面端原生绑定工作台工具面且默认预设货架保持 38 项克制规模 | 需更新 7 处固定 `40` 计数的市场测试断言 | 若未清理旧引用或误拷 `.webp` 会立即被 Q3 与 `verify-tracked-media.mjs` 拦截 | 采用 |
| 方案 C（整目录全量复制含 9 张 `.webp` 背景图与全量 `examples/`） | 零筛选成本 | 违反客户端二进制零新增门禁并急剧膨胀市场插件包体积与提示词噪音 | CI `verify-tracked-media.mjs` 与 Q3/Q5 必然阻断 | 放弃 |

### 证伪条件与最小验证

- 推翻条件：若双向 `verify-skill-kernel-sync.mjs --against` 未报 15 个共享内核对齐、`verify-tracked-media.mjs` 命中任意二进制文件、`verify-skill-quality.mjs` 或 `verify-skill-hygiene.mjs` 报错、或任一双语/精选/场景测试失败，则停止合并并修复。
- 最小实验：客户端运行 `build:all`、`bundle-lock.mjs --check`、`workspace-check.mjs --check`、`verify-tracked-media.mjs --diff --base origin/main --head HEAD`、`verify-skill-hygiene.mjs`、`verify-skill-quality.mjs`、`verify-skill-bilingual.mjs`（45/45）、`generate-featured-skills.mjs --check`（45）、`generate-preset-skills.mjs --check`（38）、`verify-skill-kernel-sync.mjs`（43 文件与 `--against` 15 内核对齐）以及相关单测与 `validate_social_deck.mjs` 语法/CLI 校验；网关运行 `build-embedded-skills.mjs --check`、`verify-skill-kernel-sync.mjs`（43 文件与 `--against` 15 内核对齐）、`node --test` 全部 CLI 技能单测与隔离 CLI 冒烟。
- 原创与许可证声明：本波次新增桌面薄外壳、3 份蒸馏内核及测试更新均为本仓原创编写；同步文本内核来自同属 `AGPL-3.0` 的 `omnimux-ai/omnimux-gateway`，无第三方非兼容代码或受版权保护二进制复制。

## 旧标准变更

- `plugins/plugins/omnimux-market/src/client/skill-scenario.test.js` :: `场景 taxonomy：6 个垂直场景，每个都有成员，36 个技能无未映射孤儿`
  - 原断言：`counts.total === 40`。
  - 变更理由：Wave 2B 引入 5 个网关视觉内核（`social-card`、`multi-angle-product-image`、`a-plus-content`、`image-recreation`、`infographic`）上架官方市场 `scene-visual` 场景，官方精选技能总数由 40 增至 45。
  - 新期望证据：`counts.total === 45` 且与 `officialSkills.length` 一致。
- `plugins/plugins/omnimux-market/src/client/skill-scenario.test.js` :: `场景分类栏：全部 + 6 个垂直场景，数量为真实目录计数`
  - 原断言：`categories[0].count === 40`。
  - 变更理由：同上，官方市场新增 5 个视觉技能。
  - 新期望证据：`categories[0].count === 45` 且各场景计数之和等于 `officialSkills.length`。
- `plugins/plugins/omnimux-market/src/client/skill-recommendations.test.js` :: `shipped configuration covers every recommended skill and validates clean`
  - 原断言：`config.featuredSkills.length === 40`。
  - 变更理由：同上，5 个新增官方视觉技能加入 `skill-recommendations.json` 精选列表。
  - 新期望证据：`config.featuredSkills.length === 45` 且与 `catalog/index.json` 推荐技能集合逐项相等。
- `plugins/plugins/omnimux-market/tests/e2e/sealeap-external-skills.spec.js` :: `广场「全部」视图严格守恒 36 项，零外部技能泄露；单场景官方置顶在先`
  - 原断言：`totalInAll.size === 40`。
  - 变更理由：同上，广场「全部」官方精选视图总数由 40 增至 45（仍零外部技能泄露）。
  - 新期望证据：`totalInAll.size === 45`。
- `plugins/plugins/omnimux-market/tests/e2e/market-creatify-cards.spec.js` :: `buildWorkshopCategories() 返回 6 个垂直场景分类，默认全部`
  - 原断言：`cats[0].count === 40`。
  - 变更理由：同上，默认「全部」分类计数随目录同步为 45。
  - 新期望证据：`cats[0].count === 45`。
- `plugins/plugins/omnimux-market/tests/e2e/market-hot-picks-new-arrivals-5.spec.js` :: `E2E-3 新品上市专区严格限制为 5 个技能且不与热门精选重叠，总数严格守恒 36`
  - 原断言：`items.length === 40` 且探索更多剩余 `30`。
  - 变更理由：同上，新增 5 个官方技能未标热门/新品，全部归入探索更多分区（5 热门 + 5 新品 + 35 探索更多 = 45）。
  - 新期望证据：`items.length === 45` 且 `items.length - hotItems.length - newItems.length === 35`。
- `plugins/scripts/verify-skill-bilingual.test.mjs` :: `GATE-01：市场目录 36/36 官方货架技能双语齐备（门禁验收证据）`
  - 原断言：`report.checked === 40`、`report.passed === 40` 及 `/40\/40/`。
  - 变更理由：同上，官方货架技能由 40 项增至 45 项且全部齐备双语字段。
  - 新期望证据：`report.checked === 45`、`report.passed === 45` 及 `/45\/45/`。
- `plugins/scripts/verify-skill-bilingual.test.mjs` :: `GATE-03（故障注入）：缺失字段被定位到 id 与字段名，且不通过`
  - 原断言：`report.checked === 40`。
  - 变更理由：同上。
  - 新期望证据：`report.checked === 45`。
- `plugins/scripts/verify-skill-bilingual.test.mjs` :: `GATE-06：CLI 端到端——正常目录 exit 0，故障目录 exit 1 且不空转`
  - 原断言：`/40\/40/`、`report.checked === 40`、`report.passed === 40`。
  - 变更理由：同上。
  - 新期望证据：`/45\/45/`、`report.checked === 45`、`report.passed === 45`。
- `plugins/scripts/generate-featured-skills.test.mjs` :: `GEN-04：真实目录生成的快照仍是 36 条精选 / 6 个场景分类，且与磁盘快照逐字节一致`
  - 原断言：`snapshot.skills.length === 40`。
  - 变更理由：同上，精选快照同步重生成至 45 条。
  - 新期望证据：`snapshot.skills.length === 45` 且与磁盘 `featured-skills.json` 逐字节一致。
- `plugins/scripts/verify-skill-kernel-sync.test.mjs` :: `verify-skill-kernel-sync: repository kernel-checksums.json passes offline verification`
  - 原断言：`res.checkedFiles >= 9`（Phase 1 基线）。
  - 变更理由：Wave 2A 与 Wave 2B 完成后仓库共享内核增至 15 个、43 份文件，收紧下界避免回归。
  - 新期望证据：`res.checkedFiles >= 43` 且 `res.ok === true`。
- `plugins/plugins/omnimux-market/tests/e2e/social-media-external-skills.spec.js` :: `全 6 场景二级筛选胶囊、官方置顶排序、真实许可徽章与外部环境前置提示正常渲染`
  - 原断言：`scene-visual` 的 `officialCount: 5`。
  - 变更理由：Wave 2B 将 5 个官方视觉内核技能（`social-card`、`multi-angle-product-image`、`a-plus-content`、`image-recreation`、`infographic`）纳入 `scene-visual`，官方置顶数由 5 增至 10。
  - 新期望证据：`scene-visual` 的 `firstExternal === 10`（全部 10 个官方技能置顶于外部技能之前）。
- `plugins/plugins/omnimux-inspiration/src/explore/skills/skills-tab.test.js` :: `featured-skills-data: 快照文件格式与约束`
  - 原断言：`snapshot.skills.length === 40`。
  - 变更理由：Wave 2B 新增 5 个官方视觉技能进入精选推荐快照，总数由 40 增至 45。
  - 新期望证据：`snapshot.skills.length === 45` 且与 `catalog/index.json` 生成结果逐项一致。
