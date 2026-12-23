# 内置技能 app-social-video（App 社媒短视频创作）规格说明

- 关联 Issue：`#1122`
- 目标目录：`plugins/plugins/omnimux-market/catalog/skills/app-social-video/`
- 货架 ID：`sk-omx-app-social-video`（场景：`scene-video`，来源：`first-party`，许可：`MIT`）

## 假设

1. 现有官方货架 39 款技能主要覆盖实物电商带货、爆款视频复刻与多角色短剧带货，缺少专门针对移动 App 与 SaaS 产品的社媒短视频和启动图文轮播创作技能；新增一方内置技能 `app-social-video` 可补齐这一垂直场景，并直接复用 OmniMux 已注册的 `products_*`、`assets_*`、`inspiration_*`、`omnimux_{tiktok,instagram,youtube,x}_*`、`workflow_*`、`clip_*`（含 `clip_motion_clip`）与 `analytics` 工具面。
2. 仅蒸馏 `komako-workshop/stringers` 公开仓库中的方法论与工程约束（不搬运其网站文章、拆解文本或数据集，不耦合外部 API 与密钥），即可在不违反 OmniMux 产品基线与许可边界的前提下，沉淀出包含 2 秒视觉爽点、投流陷阱审计、1 核多钩矩阵、付费墙承诺对齐与真实 UI 像素保真的可执行工作流。
3. 在 `plugins/plugins/omnimux/src/tools/domains.js` 中为 `app-social-video` 配置精确的按需激活工具域映射，可在会话触发技能时自动挂载核心只读与制作工具，而将 `influencer`、`social_ops`、`publish_accounts` 保持为按需调用以控制基础工具预算。
4. 扩展 `plugins/scripts/verify-skill-hygiene.mjs` 的 `collectRegisteredRuntimeTools` 静态识别范围，补齐已注册的 Hub 工具常量 `ACTIVATE_TOOLS_NAME`（`omnimux_activate_tools`）与 `const toolName = 'omnimux_page_fetch'`，避免真实工具在 Q4 门禁中被误报而引入不必要的豁免项。

## 证伪方式

1. 若 `corepack pnpm --dir plugins run verify:skills` 任一检查失败（YAML frontmatter、体积预算、相对链接、未注册工具引用、外部运行态泄露或双语 `40/40` 缺失），或新增技能产生 `middle-dot-in-skill-prose` 告警，则技能包不达标，必须定点修正至全绿。
2. 若 `plugins/plugins/omnimux-market/tests/e2e/app-social-video-skill.spec.js` 中任意一类正向场景（`social-video`、`evergreen-paid`、`launch-carousel` 与合法否定语境）被误拦截，或任意一类故障注入（缺参、占位符、竞品样本不足/疑似投流未预警、付费墙承诺错配、未核验证据/虚构评分/禁用词、宣传册式慢热钩子、1 核多钩越界、AI 幻觉生成密集 UI/烧录字幕、轮播首屏过早曝光/缺保存触发、语速超时/路径与外部泄露）未被拦截或返回非 `0` / 错误码不匹配，则校验脚本判定无效。
3. 若 `plugins/plugins/omnimux/src/tools/activation.test.js`、`plugins/scripts/verify-skill-hygiene.test.mjs`、`generate-featured-skills.mjs --check`、`verify-market-catalog.mjs`、`workspace-check.mjs --check`、受影响插件测试集、`test:gates` 或 `verify-test-standard-declarations.mjs` 任一失败，则集成、扫描器识别或货架守恒存在漂移，须修复后再推进合并。

## 开源对标与方案决策

- 决策级别：L2-Light
- 决策类型：workflow
- 决策边界：为移动 App / SaaS 社媒短视频与启动轮播新增一方原创内置技能，严格复用现有 OmniMux 工具面、质量闭环与货架体系；不引入第三方依赖、不搬运非 MIT 网站内容或数据集、不改动现有 UI 视觉组件与公共 RPC 契约。

### 对标 1：komako-workshop/stringers

- 来源：komako-workshop/stringers
- 固定版本：b15986ec3b17fd6ddfb86b3cffe04e9b63d9439d
- 证据引用：https://github.com/komako-workshop/stringers/blob/b15986ec3b17fd6ddfb86b3cffe04e9b63d9439d/skills/stringers/SKILL.md ; https://github.com/komako-workshop/stringers/blob/b15986ec3b17fd6ddfb86b3cffe04e9b63d9439d/skills/stringers/references/ads.md ; https://github.com/komako-workshop/stringers/blob/b15986ec3b17fd6ddfb86b3cffe04e9b63d9439d/skills/stringers/references/flows.md ; https://github.com/komako-workshop/stringers/blob/b15986ec3b17fd6ddfb86b3cffe04e9b63d9439d/skills/stringers/references/motion.md ; https://github.com/komako-workshop/stringers/blob/b15986ec3b17fd6ddfb86b3cffe04e9b63d9439d/skills/stringers/references/craft-floor.md
- 证据等级：source-read
- 借鉴点：吸收五项可落地方法论：(1) 2 秒视觉爽点（concrete visual payoff）前置锁定与三档制作约束（`faceless` / `light-pov` / `talking`）；(2) 先拉取 2–4 条真实对标拆解再写脚本，并对疑似投流/低赞播比（`< 0.5%`）样本显式区隔「可借鉴骨架」与「虚高播放」；(3) 短视频采用 `1 Shared Core Demo (3–18s) × 3–5 Swappable 0–3s Hooks` 模块化结构，图文轮播将 App 首次露出后置到第 3–5 页并设计保存/转发触发；(4) 结合变现模式对齐宣称承诺与付费墙体验，杜绝「宣传免费但首屏硬墙」诱发差评反噬；(5) UI 画面与 60fps 动效遵守去 AI 味底线，用真实截图 + 参数化代码动效呈现而非 AI 瞎画密集文字。
- 不采用及原因：不接入外部 `stringers.io` HTTP/Trial 接口或 `STRINGERS_API_KEY`（避免引入外部服务强依赖与违反 OmniMux 开箱产品基线），不搬运其网站文章、逐帧拆解正文或数据库快照（该部分版权不属于仓库 MIT 许可范围），也不纳入 SwiftUI/Expo 业务代码编写与 App Store 提审扫描器（超出 OmniMux 社媒短视频创作范围）。
- 反面样本或已知限制：上游依赖外部商业数据库与 API 配额，且 `ads.md`、`flows.md` 偏向独立 iOS App 英文市场；若直接照搬会在无外网/无第三方 Key 环境中失效，且无法映射到 OmniMux 现有的画布 DAG、Clip 多轨编辑、社媒发布与分析工具。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（基于现状最小改动：仅在 `create-selling-video` 追加 App 提示段落） | 不新增目录和货架计数改动 | 实物电商单人带货与移动 App 的核心流程（真实 UI 像素保真、延迟露出轮播、付费墙承诺对齐、1 核多钩、`clip_motion_clip` 动效）差异大；继续塞入单个 `SKILL.md` 会突破 140 行 / 11 KB 入口预算且难以写确定性校验门禁 | 对 App 录屏 + 动效演示或 6 页启动轮播，仍会被误导走实物白底锚点与单一脚本流程，且无法阻断「硬付费墙宣传免费」或 AI 幻觉画界面文字 | 放弃 |
| 方案 B（推荐方案：新增一方内置技能 `app-social-video` + 5 份参考 + JSON Schema + 校验脚本 + `domains.js` 工具域自动激活） | 渐进式披露控制上下文体积；确定性脚本硬拦截 10 类常见翻车点；全原生映射 OmniMux 已注册工具并支持 `omni-agent` 自动挂载域 | 货架官方总数由 39 增至 40，需同步更新 11 个硬编码计数断言测试与精选快照，并遵守 `verify:skills` 全部静态门禁 | 若新增校验规则对合法否定语境误报，或忘记同步任意货架计数断言/快照，会导致测试失败；可通过双向证伪单测与门禁脚本提前拦截 | 采用 |

### 证伪条件与最小验证

- 推翻条件：若 `app-social-video` 引用的工具无法通过 `verify-skill-hygiene.mjs` 工具真源校验、入口文档超预算，或双向测试无法区分合规方案与 10 类违规计划，则须回到方案设计调整边界。
- 最小实验：先落盘 `SKILL.md`、5 份 `references/*.md`、Schema 与 `validate_app_social_plan.mjs`，实跑 `verify:skills` 及 `app-social-video-skill.spec.js` 全量双向证伪用例，再跑受影响插件单测与 `workspace-check.mjs --check`。
- 原创与许可证声明：本技能全部文字、文档结构、JSON Schema 与校验脚本均为 OmniMux 原创实现（`origin: first-party`，`license: MIT`），未复制 `komako-workshop/stringers` 仓库代码或 `stringers.io` 网站文章、拆解文本及数据集；仅吸收公开方法论并独立映射为 OmniMux 工具编排契约。

## 旧标准变更

因新增官方货架精品技能 `sk-omx-app-social-video`（`recommended: true`，`isHot: false`，`isNew: false`，`scenario: scene-video`），官方货架总数由 `39` 增至 `40`，探索更多由 `29` 增至 `30`，`scene-video` 官方数由 `6` 增至 `7`；热门精选 `5` 与新品上市 `5` 守恒不变。以下既有计数断言同步更新：

- `plugins/plugins/omnimux-market/src/client/skill-recommendations.test.js` :: `shipped configuration covers every recommended skill and validates clean`
  原断言：`config.featuredSkills.length === 39`。理由：新增 1 款官方精品技能 `sk-omx-app-social-video`。新期望：`config.featuredSkills.length === 40`。
- `plugins/plugins/omnimux-market/src/client/skill-recommendations.test.js` :: `real workshop renders shelf sections and every recommended skill on Featured`
  原注释计数为 `39`（`5 + 5 + 29`），断言本身动态比对 `catalog.items`；同步更新注释为 `40`（`5 + 5 + 30`）。
- `plugins/plugins/omnimux-market/src/client/skill-scenario.test.js` :: `场景 taxonomy：6 个垂直场景，每个都有成员，36 个技能无未映射孤儿`
  原断言：`counts.total === 39`。理由：官方技能总数增至 40，全部场景无未映射孤儿约束不变。新期望：`counts.total === 40`。
- `plugins/plugins/omnimux-market/src/client/skill-scenario.test.js` :: `场景分类栏：全部 + 6 个垂直场景，数量为真实目录计数`
  原断言：`categories[0].count === 39`。理由：分类栏「全部」数量反映真实官方目录计数。新期望：`categories[0].count === 40`。
- `plugins/plugins/omnimux-market/tests/e2e/market-creatify-cards.spec.js` :: `buildWorkshopCategories() 返回 6 个垂直场景分类，默认全部`
  原断言：`cats[0].count === 39`。理由：工坊分类汇总包含新增官方技能。新期望：`cats[0].count === 40`。
- `plugins/plugins/omnimux-market/tests/e2e/market-hot-picks-new-arrivals-5.spec.js` :: `E2E-3 新品上市专区严格限制为 5 个技能且不与热门精选重叠，总数严格守恒 36`
  原断言：`items.length === 39` 且探索更多剩余数 `29`。理由：官方技能总数增至 40，热门 5 与新品 5 不变。新期望：`items.length === 40` 且探索更多剩余数 `30`。
- `plugins/plugins/omnimux-market/tests/e2e/sealeap-external-skills.spec.js` :: `广场「全部」视图严格守恒 36 项，零外部技能泄露；单场景官方置顶在先`
  原断言：`totalInAll.size === 39`。理由：广场「全部」视图新增 `sk-omx-app-social-video`，零外部技能泄露约束不变。新期望：`totalInAll.size === 40`。
- `plugins/plugins/omnimux-market/tests/e2e/social-media-external-skills.spec.js` :: `全 6 场景二级筛选胶囊、官方置顶排序、真实许可徽章与外部环境前置提示正常渲染`
  原断言：`scene-video` 的 `officialCount === 6`。理由：新增官方 `scene-video` 技能 `sk-omx-app-social-video`。新期望：`officialCount === 7`。
- `plugins/plugins/omnimux/tests/e2e/debrand-skills-library.e2e.test.mjs` :: `验证全量快照与目录中零品牌残留，author均为Official且tags无原厂词汇`
  原断言：`snapshot.skills.length === 39` 与 `activeSkills.length === 39`。理由：新增一方原创 MIT 技能纳入快照与激活目录。新期望：`snapshot.skills.length === 40` 与 `activeSkills.length === 40`，去品牌化与归属校验不变。
- `plugins/plugins/omnimux-inspiration/tests/e2e/creatify-skills-library-refactor.e2e.test.mjs` :: `默认呈现全部技能，置顶热门精选(3)、新品上市(6)与探索更多(103)分区`
  原断言：`exploreCards.length === 29`。理由：热门 5 与新品 5 不变，探索更多增加 1 张。新期望：`exploreCards.length === 30`。
- `plugins/plugins/omnimux-inspiration/src/explore/skills/skills-tab.test.js` :: `featured-skills-data: 快照文件格式与约束`
  原断言：`snapshot.skills.length === 39`。理由：精选快照包含新增官方技能。新期望：`snapshot.skills.length === 40`。
- `plugins/scripts/generate-featured-skills.test.mjs` :: `GEN-04：真实目录生成的快照仍是 36 条精选 / 6 个场景分类，且与磁盘快照逐字节一致`
  原断言：`snapshot.skills.length === 39`。理由：从真实目录重算的精选快照增加 1 项。新期望：`snapshot.skills.length === 40`，与磁盘快照逐字节一致。
- `plugins/scripts/verify-skill-bilingual.test.mjs` :: `GATE-01：市场目录 36/36 官方货架技能双语齐备（门禁验收证据）`
  原断言：`checked === 39`、`passed === 39` 且格式输出匹配 `/39\/39/`。理由：新增技能双语字段齐全并纳入双语门禁。新期望：`checked === 40`、`passed === 40` 且输出匹配 `/40\/40/`。
- `plugins/scripts/verify-skill-bilingual.test.mjs` :: `GATE-03（故障注入）：缺失字段被定位到 id 与字段名，且不通过`
  原断言：`report.checked === 39`。理由：真实目录总技能数增加 1 项。新期望：`report.checked === 40`，故障注入定位行为不变。
- `plugins/scripts/verify-skill-bilingual.test.mjs` :: `GATE-06：CLI 端到端——正常目录 exit 0，故障目录 exit 1 且不空转`
  原断言：输出匹配 `/39\/39/`，`report.checked === 39`、`report.passed === 39`。理由：CLI 扫描真实目录总技能数增加 1 项。新期望：输出匹配 `/40\/40/`，`report.checked === 40`、`report.passed === 40`。
