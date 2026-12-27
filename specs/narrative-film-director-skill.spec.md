# 内置技能 narrative-film-director（剧情影视导演）规格说明

- 关联 Issue：`#1295`
- 目标目录：`plugins/plugins/omnimux-market/catalog/skills/narrative-film-director/`
- 货架 ID：`sk-omx-narrative-film-director`（场景：`scene-video`，来源：`first-party`，许可：`MIT`）
- 预设货架：`plugins/presets/omni-agent/preset-shelf.json`（分类：`创作视频`）
- 治理归属：`desktop-only`（强依赖桌面无限画布、3D 导演台 `workflow_director` 与 `omnimux-clip` 原生编辑器）

## 假设

1. 当前官方货架 45 款与默认预设 38 款视频创作技能主要面向电商带货、App 推广、爆款复刻与前期静态设定，缺少一个面向纯原创剧情影视（剧情短片、剧集与漫剧单集、纯动画与混合媒介、观察式纪录片）的一站式总控导演技能。新增一方内置技能 `narrative-film-director` 可补齐这一空白，并原生复用 OmniMux 已注册的 `assets_*`、`workflow_*`、`workflow_director`、`canvas_*_table_node`、`omnimux_*`、`video_process`、`clip_*` 与 `display_file` 工具面。
2. 以 100% 原创中文重写方式蒸馏影视全流程制片方法论（不搬运第三方文本、图片或 TSX 代码，不引入外部平台依赖与硬编码模型 ID），配合渐进式披露 6 份参考文档、Draft 2020-12 JSON Schema 与零依赖十项确定性生前预检脚本，可在满足入口体积预算（`<= 140` 行 / `<= 11,000` 字节）的前提下实现可核验、可单镜重跑的制片闭环。
3. 在 `plugins/plugins/omnimux/src/tools/domains.js` 中将 `narrative-film-director` 映射至 `['assets', 'workflow', 'clip', 'media_gen']` 四个工具域，可在触发时精准加载核心制片工具，避免无关电商、社媒或发布工具挤占上下文预算。
4. 将简短标题「剧情影视导演」与精简描述「原创剧情影视，联动画布剪辑成片」写入 `preset-shelf.json`，可同时上架官方市场与对话默认快捷菜单，且在 `360px/380px` 窄屏真实浏览器中维持零溢出、零省略截断。

## 证伪方式

1. 若 `corepack pnpm --dir plugins run verify:skills` 任一检查失败（YAML frontmatter、体积预算、相对链接可达性、工具真源 Q4、外部运行态残词或中点告警、双语 `46/46` 缺失），则技能包不达标，必须定点修正至全绿。
2. 若 `plugins/plugins/omnimux-market/tests/e2e/narrative-film-director-skill.spec.js` 中任一合法形态用例（`narrative-short`、`series-episode`、`animation-hybrid`、`documentary-observational` 及合法否定子句防误报用例）被误拦截，或 10 类故障注入用例中任一违规未被捕获或退出码/错误码不匹配，则预检脚本判定无效。
3. 若 `skill-picker-compact-taxonomy.e2e.spec.js` 在真实 Chromium `360px/380px` 下出现标题或描述截断，或 `generate-featured-skills.mjs --check`、`verify:preset-skills`、`verify:skill-kernel`、`activation.test.js`、`@omnimux/market` 测试集、`test:gates`、`verify:decision-research`、`verify-test-standard-declarations.mjs`、`workspace-check.mjs --check` 任一失败，则集成或货架守恒存在漂移，须修复后才可推进合并。

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：workflow
- 决策边界：为纯原创剧情影视创作新增一方内置桌面总控导演技能，并同步更新 `cross-repo-skill-governance.{json,md}` 登记为 `desktop-only`；严格复用现有 OmniMux 资产库、3D 导演台、无限画布与 Clip 剪辑工坊工具面，不新增第三方 npm 依赖、不改动公共 IPC/RPC 协议或既有 UI 组件、不同步外部网关 CLI。

### 对标 1：tomatoparkdao/omniailab-ai-director

- 来源：tomatoparkdao/omniailab-ai-director
- 固定版本：5b75e76a9cf5ddb450be41153b1ebb09d90108b0
- 证据引用：https://github.com/tomatoparkdao/omniailab-ai-director/blob/5b75e76a9cf5ddb450be41153b1ebb09d90108b0/SKILL.md ; https://github.com/tomatoparkdao/omniailab-ai-director/blob/5b75e76a9cf5ddb450be41153b1ebb09d90108b0/references/DIRECTOR-VISION%20SKILL.md ; https://github.com/tomatoparkdao/omniailab-ai-director/blob/5b75e76a9cf5ddb450be41153b1ebb09d90108b0/references/PROMPT-DOCTRINE%20SKILL.md ; https://github.com/tomatoparkdao/omniailab-ai-director/blob/5b75e76a9cf5ddb450be41153b1ebb09d90108b0/references/BLOCKING%20SKILL.md ; https://github.com/tomatoparkdao/omniailab-ai-director/blob/5b75e76a9cf5ddb450be41153b1ebb09d90108b0/references/ASSET-SYSTEM%20SKILL.md ; https://github.com/tomatoparkdao/omniailab-ai-director/blob/5b75e76a9cf5ddb450be41153b1ebb09d90108b0/references/SCENE-ENGINE%20SKILL.md
- 证据等级：source-read
- 许可证核验：MIT License（仅提炼公开方法论与制片流程，100% 中文原创重写，未复制任何仓库原文、配图、音效或 TSX 源码）。
- 借鉴点：吸收六项核心影视制片方法：(1) 形态与媒介前置分流及五要素戏剧引擎诊断（主干、支点、情绪波形）；(2) 导演机制声明与相邻反例冲突护栏（将主观形容词翻译为可观察光学、光比与构图参数）；(3) 成对资产与不可变状态版本原则（新状态新建资产、光学与暗曝光前置进静帧）；(4) 多人镜站位基线与轴线锁定（天然映射至 OmniMux 3D 导演台 `workflow_director`）；(5) 写视频词前强制经过表演行为与情绪节拍两层编译，以及打斗物理闭环与十条模型无关铁律；(6) 混合媒介质感分权与单一光线措辞、观察式纪录片自然光与空气感纪律。
- 不采用及原因：不引入该仓库超过 700 个文件的庞大上下文包（其中大量宣传片方向与代码动效模板与 OmniMux 既有 `app-social-video`、`clip-motion-code`、`create-selling-video` 等技能高度重合）；不绑定其自有平台操作指引、硬编码模型口径表、社区链接与 Remotion 渲染工程，全部改为映射 OmniMux 实时模型目录、无限画布 DAG 与 Clip 原生编辑器。
- 反面样本或已知限制：上游除代码动效模板外，其余影视主流程均为纯文档与手工平台操作指引，缺乏机器可读 Schema 与自动化生前预检脚本，难以在付费生片前拦截缺失站位基线、冲突导演机制、超速台词或误删剧情停顿等常见错误。

### 对标 2：eternityspring/shuohao-skills

- 来源：eternityspring/shuohao-skills
- 固定版本：3a95d5ff00425eb508e22a924105e132a2dbf74f
- 证据引用：https://github.com/eternityspring/shuohao-skills/blob/3a95d5ff00425eb508e22a924105e132a2dbf74f/skills/novel-storyboard/SKILL.md
- 证据等级：source-read
- 许可证核验：Apache-2.0（仅对照其阶段拆分与零依赖确定性校验思路，未复制任何代码、脚本或文案）。
- 借鉴点：吸收「零外部依赖 Node 脚本对分镜与台词容量做确定性前置校验」以及「镜头显式认领剧本节拍、台词秒数与镜长机械对账、同场同光归批」的工程化纪律，并将其内化为本技能 `validate_narrative_film_plan.mjs` 的 10 项生前门禁。
- 不采用及原因：不采用其「拆成 7 个彼此独立技能（`character-refs`/`novel-art`/`novel-characters`/`novel-outline`/`novel-script`/`novel-staging`/`novel-storyboard`）且明确不调用生图、生视频、口型或剪辑」的离线投产包路线；该模式会分散 OmniMux 技能货架入口且无法直接编排无限画布 DAG、3D 导演台和 Clip 原生时间轴，同时其内置的 MiniMax H3 / Seedance 专用提示词模板会违反 OmniMux 实时模型目录单一真源约束。
- 反面样本或已知限制：该仓库刻意不做视频生成、口型同步和后期剪辑合成，依赖用户在外部手动投产包与工具间流转；且硬编码特定视频厂商格式（如 H3 六段式 `<d>` 与 Seedance 语法），在多模型动态切换桌面工作台下维护成本高、易与上游契约漂移。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（基于现状最小改动：扩充 `short-drama-selling` 与 `character-scene-storyboard`） | 无需调整市场官方总数与预设货架计数 | 带货短剧强绑定商品真源、合规台账与真实商品叠层，静态设定板不含生片与剪辑；继续塞入四类原创剧情形态会突破 `140` 行 / `11 KB` 入口预算且污染电商带货契约 | 纯剧情短片、观察式纪录片或混合媒介动画会被错误要求提供商品卖点、价格规避词或商品叠层，校验逻辑互相冲突 | 放弃 |
| 方案 B（推荐方案：新增独立一方内置技能 `narrative-film-director` + 6 份参考 + JSON Schema + 十项预检脚本 + 工具域与双货架注册） | 与电商/复刻/动效技能职责正交；确定性脚本硬拦截十类典型翻车点；原生打通资产库、3D 导演台、画布与 Clip 四轨精剪 | 需同步更新官方货架（`45 -> 46`）、预设货架（`38 -> 39`）与跨仓治理计数（`78 -> 79`）及相关计数断言测试 | 若预设描述过长导致 360px 截断，或正则对合法否定语境误报，会导致门禁失败；可通过真实 Chromium 窄屏 E2E 与双向证伪测试提前阻断 | 采用 |

### 证伪条件与最小验证

- 推翻条件：若技能包引用了不存在的工具名、超出 `SKILL.md` 长度/字节预算、校验脚本无法精确区分 4 类合法形态与 10 类违规载荷，或在 360px 真实浏览器中发生标题/描述截断，则必须修订设计后重验。
- 最小实验：先落盘技能包、Schema 与校验脚本，跑通 `verify:skills` 与 `narrative-film-director-skill.spec.js` 全量双向用例，再验证 `skill-picker-compact-taxonomy.e2e.spec.js`、`generate-featured-skills.mjs --check`、`verify:preset-skills` 与 `test:gates`。
- 原创与许可证声明：本技能全部说明文档、参考材料、JSON Schema 与校验脚本均为 OmniMux 原创实现（`origin: first-party`，`license: MIT`），未复制第三方代码、文案、图片或音视频资产。

## 旧标准变更

因新增一方官方内置技能 `sk-omx-narrative-film-director`（`recommended: true`，`isHot: false`，`isNew: false`，`scenario: scene-video`）并同步加入默认预设货架（分类：`创作视频`）：
- 官方货架总数：`45 -> 46`（热门 `5`、新品 `5` 守恒不变，探索更多 `35 -> 36`，`scene-video` 官方数 `7 -> 8`）
- 默认预设货架总数：`38 -> 39`（`创作视频` `12 -> 13`，其余分类不变）

以下既有测试中的硬编码计数断言同步更新：

- `plugins/plugins/omnimux-market/src/client/skill-recommendations.test.js` :: `shipped configuration covers every recommended skill and validates clean`
  原断言：`config.featuredSkills.length === 45`。理由：新增 1 款官方精品技能 `sk-omx-narrative-film-director`。新期望：`config.featuredSkills.length === 46`。
- `plugins/plugins/omnimux-market/src/client/skill-recommendations.test.js` :: `real workshop renders shelf sections and every recommended skill on Featured`
  原注释计数 `45（5 + 5 + 35）`，同步更新注释为 `46（5 + 5 + 36）`。
- `plugins/plugins/omnimux-market/src/client/skill-scenario.test.js` :: `场景 taxonomy：6 个垂直场景，每个都有成员，36 个技能无未映射孤儿`
  原断言：`counts.total === 45`。理由：官方技能总数增至 46，零未映射孤儿约束不变。新期望：`counts.total === 46`。
- `plugins/plugins/omnimux-market/src/client/skill-scenario.test.js` :: `场景分类栏：全部 + 6 个垂直场景，数量为真实目录计数`
  原断言：`categories[0].count === 45`。理由：分类栏「全部」数量反映真实官方目录计数。新期望：`categories[0].count === 46`。
- `plugins/plugins/omnimux-market/src/client/skill-linkage.test.js` :: `filterPresetSkills 按恢复后的分类归档：创作视频 12 款、创作图片 7 款`
  原断言：`videoSkills.length === 12`。理由：预设货架 `创作视频` 新增 `narrative-film-director`。新期望：`videoSkills.length === 13`（测试标题同步更新）。
- `plugins/plugins/omnimux-market/src/client/skill-picker-logic.test.js` :: `tiktok-agent preset carries complete per-skill metadata across 4 categories (38 skills)`
  原断言：`binding.skills.length === 38`。理由：预设货架新增 `narrative-film-director`。新期望：`binding.skills.length === 39`，并断言包含标题 `剧情影视导演`。
- `plugins/plugins/omnimux-market/src/client/skill-picker-logic.test.js` :: `filterPresetSkills filters by category, search query, and legacy aliases`
  原断言：`counts` 为 `{ 创作视频: 12, 创作图片: 7, 分析洞察: 11, 文案运营: 8 }`。理由：预设货架 `创作视频` 新增 1 项。新期望：`{ 创作视频: 13, 创作图片: 7, 分析洞察: 11, 文案运营: 8 }`。
- `plugins/plugins/omnimux-market/tests/e2e/market-creatify-cards.spec.js` :: `buildWorkshopCategories() 返回 6 个垂直场景分类，默认全部`
  原断言：`cats[0].count === 45`。理由：工坊分类汇总包含新增官方技能。新期望：`cats[0].count === 46`。
- `plugins/plugins/omnimux-market/tests/e2e/market-hot-picks-new-arrivals-5.spec.js` :: `E2E-3 新品上市专区严格限制为 5 个技能且不与热门精选重叠，总数严格守恒 36`
  原断言：`items.length === 45` 且探索更多剩余 `35`。理由：官方技能增至 46，热门 5 与新品 5 不变。新期望：`items.length === 46` 且探索更多剩余 `36`。
- `plugins/plugins/omnimux-market/tests/e2e/sealeap-external-skills.spec.js` :: `广场「全部」视图严格守恒 36 项，零外部技能泄露；单场景官方置顶在先`
  原断言：`totalInAll.size === 45`。理由：广场「全部」视图新增 `sk-omx-narrative-film-director`，零外部技能泄露约束不变。新期望：`totalInAll.size === 46`。
- `plugins/plugins/omnimux-market/tests/e2e/social-media-external-skills.spec.js` :: `全 6 场景二级筛选胶囊、官方置顶排序、真实许可徽章与外部环境前置提示正常渲染`
  原断言：`scene-video` 的 `officialCount === 7`。理由：新增官方 `scene-video` 技能 `sk-omx-narrative-film-director`。新期望：`officialCount === 8`。
- `plugins/plugins/omnimux-market/tests/e2e/skill-picker-compact-taxonomy.e2e.spec.js` :: `E2E 真实浏览器几何：360px/380px 技能面板 4 分类 Tab 零溢出且经真实 i18n 解析的 38 项技能零省略截断`
  原断言：`binding.skills.length === 38` 且 `metrics.rowCount === 38`。理由：预设货架新增 1 项并须在真实 Chromium `360px/380px` 维持零省略截断。新期望：`39`（标题同步更新）。
- `plugins/plugins/omnimux/tests/e2e/debrand-skills-library.e2e.test.mjs` :: `验证全量快照与目录中零品牌残留，author均为Official且tags无原厂词汇`
  原断言：`snapshot.skills.length === 40` 与 `activeSkills.length === 40`（Wave 2B 后陈旧计数）。理由：与当前真实目录和本次新增技能对齐。新期望：`46`，去品牌化与归属校验不变。
- `plugins/plugins/omnimux-inspiration/src/explore/skills/skills-tab.test.js` :: `featured-skills-data: 快照文件格式与约束`
  原断言：`snapshot.skills.length === 45`。理由：精选快照包含新增官方技能。新期望：`snapshot.skills.length === 46`。
- `plugins/plugins/omnimux-inspiration/tests/e2e/creatify-skills-library-refactor.e2e.test.mjs` :: `默认呈现全部技能，置顶热门精选(3)、新品上市(6)与探索更多(103)分区`
  原断言：`exploreCards.length === 30`（Wave 2B 后陈旧计数）。理由：热门 5 与新品 5 不变，探索更多随真实快照增至 36。新期望：`exploreCards.length === 36`。
- `plugins/scripts/generate-featured-skills.test.mjs` :: `GEN-04：真实目录生成的快照仍是 36 条精选 / 6 个场景分类，且与磁盘快照逐字节一致`
  原断言：`snapshot.skills.length === 45`。理由：重算后的精选快照增加 1 项。新期望：`snapshot.skills.length === 46`。
- `plugins/scripts/generate-preset-skills.test.mjs` :: `generate-preset-skills: repo outputs stay byte-exact with preset-shelf.json and expose 38 aligned skills`
  原断言：`omniDoc.skills.length === 38`。理由：预设货架新增 `narrative-film-director`。新期望：`omniDoc.skills.length === 39`（标题同步更新）。
- `plugins/scripts/verify-skill-bilingual.test.mjs` :: `GATE-01：市场目录 36/36 官方货架技能双语齐备（门禁验收证据）`
  原断言：`checked === 45`、`passed === 45`、`45/45`。理由：新增技能纳入双语门禁。新期望：`checked === 46`、`passed === 46`、`46/46`。
- `plugins/scripts/verify-skill-bilingual.test.mjs` :: `GATE-03（故障注入）：缺失字段被定位到 id 与字段名，且不通过`
  原断言：`report.checked === 45`。理由：真实目录总技能数增加 1 项。新期望：`report.checked === 46`。
- `plugins/scripts/verify-skill-bilingual.test.mjs` :: `GATE-06：CLI 端到端——正常目录 exit 0，故障目录 exit 1 且不空转`
  原断言：`45/45`、`report.checked === 45`、`report.passed === 45`。理由：CLI 扫描真实目录总技能数增加 1 项。新期望：`46/46`、`report.checked === 46`、`report.passed === 46`。
