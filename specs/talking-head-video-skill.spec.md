# 内置技能 talking-head-video（AI 口播短视频）与 Clip 技能升级规格说明

- 关联 Issue：`#1649`
- 新增技能目录：`plugins/plugins/omnimux-market/catalog/skills/talking-head-video/`
- 货架 ID：`sk-omx-talking-head-video`（场景：`scene-video`，来源：`first-party`，许可：`MIT`）
- 预设货架：`plugins/presets/omni-agent/preset-shelf.json`（分类：`创作视频`）
- 治理归属：`desktop-only`（串联资产库、无限画布、视频处理与 `omnimux-clip` 原生编辑器；`desktopOnly: 24 -> 25`，`convergedTarget: 66 -> 67`）
- 升级剪辑底座：`plugins/plugins/omnimux-clip/skills/clip-craft/SKILL.md`、`plugins/plugins/omnimux-clip/skills/clip-motion-code/SKILL.md`

## 假设

1. 当前官方货架 46 款与默认预设 39 款技能已覆盖带货短视频、App 社媒推广、反转短剧、爆款逐镜复刻与原创剧情影视，但缺少面向**AI 口播知识科普、软件教程、实拍 Vlog 与混合媒介创意口播**的全流程编排技能；同时 `clip-craft` 与 `clip-motion-code` 在口播粗剪留白与反向剪辑、无序实拍建库检索、跨光调色匹配、跨环境修音边界、代码动效分段反模板审美、1:1 界面演示与时间戳审片台批量改稿上仍有明显方法论缺口。
2. 以 OmniMux 原创中文重写方式蒸馏公开 AI 短视频工作流与代码动效工程方法（不搬运原文、图片、视频或外部工具依赖，不硬编码第三方模型名或本机路径），配合 `clip-craft` / `clip-motion-code` 判断层升级与 `talking-head-video` 渐进式披露技能包（5 份参考文档、Draft 2020-12 Schema 与零依赖 10 项生前预检脚本），可在满足入口预算（`<= 140` 行 / `<= 11,000` 字节）的前提下完整适配 OmniMux 真实工具面。
3. 将 `talking-head-video` 在 `plugins/plugins/omnimux/src/tools/domains.js` 映射至 `['assets', 'workflow', 'clip', 'media_gen']` 四个懒加载工具域，并在 `clip-craft` 内严守 `clip`/`media_gen`/`viewer` 域、在 `clip-motion-code` 内严守 `clip_*` 域，可避免专家工具域缺口与跨城域污染。
4. 将短标题「AI 口播短视频」与精简描述「口播四类画面分流、代码动效与审片成片」写入 `preset-shelf.json`，可同时上架官方市场与对话快捷菜单，并在 `360px/380px` 窄屏真实浏览器中保持零溢出与零省略截断。

## 证伪方式

1. 若 `corepack pnpm --dir plugins run verify:skills` 任一检查失败（YAML frontmatter、体积预算、相对链接可达性、工具真源 Q4、专家工具域 Q6、外部运行态残词、中点字符或双语 `47/47` 缺失），则技能包不达标，必须定点修复至全绿。
2. 若 `plugins/plugins/omnimux-market/tests/e2e/talking-head-video-skill.spec.js` 中 4 类合法场景用例（`tech-explainer`、`product-tutorial`、`creator-vlog`、`hybrid-creative`）任一被误拦截，或 10 类故障注入用例任一未被捕获、退出码或错误码不匹配，则预检脚本判定无效。
3. 若 `promo-dual-channel-gate.spec.js`、`narrative-film-director-skill.spec.js`、`skill-picker-compact-taxonomy.e2e.spec.js`（真实 Chromium `360px/380px` 零截断）、`generate-featured-skills.mjs --check`、`verify:preset-skills`、`verify:skill-kernel`、`activation.test.js`、`omnimux-market`/`omnimux-clip`/`omnimux-inspiration`/`omnimux` 测试、`test:gates`、`verify:decision-research`、`verify-test-standard-declarations.mjs` 或 `workspace-check.mjs --check` 任一失败，则存在契约或货架计数漂移，须修正后才可合入。

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：workflow
- 决策边界：升级剪辑判断底座 `clip-craft` 与代码动效规范 `clip-motion-code`，新增一方内置桌面技能 `talking-head-video` 并登记为 `desktop-only`；严格复用 OmniMux 现有 `assets_*`、`workflow_*`、`omnimux_*`、`video_*`、`clip_*` 与 `display_file` 工具面，不新增第三方 npm 依赖、不改动公共 IPC/RPC 协议或既有 UI 组件、不同步外部网关 CLI。

### 对标 1：Vincentwei1021/mg-styles-15

- 来源：Vincentwei1021/mg-styles-15
- 固定版本：e57d80ae94a0d0e3ab426d8393bb08c66e6d33d6
- 证据引用：https://github.com/Vincentwei1021/mg-styles-15/blob/e57d80ae94a0d0e3ab426d8393bb08c66e6d33d6/README.zh-CN.md ; https://github.com/Vincentwei1021/mg-styles-15/blob/e57d80ae94a0d0e3ab426d8393bb08c66e6d33d6/rubric.md
- 证据等级：source-read
- 许可证核验：MIT License（仅借鉴代码动效风格分类、确定性帧步进渲染与独立评审修改循环的方法论，全部文档与提示词结构均为 OmniMux 原创中文重写，未复制任何源码、提示词原文或媒体素材）。
- 借鉴点：吸收三项核心工程原则：(1) 将单段代码动效收敛为短时长模块化分镜（适配 OmniMux `clip_motion_clip` 的 `0.5` 至 `15` 秒、`<= 600` 帧预算）；(2) 提供清晰可复用的视觉风格原型库思路，避免每次从零猜测画面语言；(3) 建立「首轮产出 -> 独立按维度打分列时间戳修复清单 -> 整批修改复验」的多轮评审闭环。
- 不采用及原因：不引入该仓库的 Python `audio.py` 采样合成栈、Blender 外部渲染流水线及 15 套全量源码资产；OmniMux 已有断网 Chromium 沙箱 `clip_motion_clip`、受管媒体解析与在线音频工具面，直接嵌入外部脚本栈会增加无头运行成本与依赖膨胀。
- 反面样本或已知限制：上游演示聚焦无口播的独立 10 秒短片，未覆盖真人口播粗剪节奏锁定、实拍事实佐证边界、无序实拍建库检索、跨光调色与跨环境修音等真实创作者工作流。

### 对标 2：Khazix0918 公开 AI 短视频工作流文章

- 来源：https://x.com/Khazix0918/status/2137783884465201645
- 固定版本：article-2137760546988654592 (2026-12-29T05:32:50Z)
- 证据引用：https://x.com/Khazix0918/status/2137783884465201645
- 证据等级：official-doc
- 许可证核验：公开技术分享文章，仅作创作者工作流阶段拆解与用户场景抽象，未搬运文章原文、图片、视频片段或第三方工具绑定；新增文档、Schema 与校验脚本均为 OmniMux 原创 MIT 实现。
- 借鉴点：吸收七类一线口播实战经验并映射至 OmniMux 真实工具：(1) 四类画面分流（真人口播、实拍佐证、AI 空镜与概念小故事、代码动效）；(2) 粗剪保留情绪留白与「先动效后切回真人」的反向剪辑思路；(3) 相机随机文件名实拍目录的语义索引与自然语言检索；(4) 跨光照色温参考匹配与跨录音环境人声修复；(5) 分段代码动效与反 PPT / 反大字报 / 反裸贴截图的审美约束；(6) 参考截图 1:1 代码重建丝滑 UI 操作演示及组件复用，以及 AI 素材与代码精准轨迹的混合编排；(7) 带时间戳与画面区域批注的审片台汇总改稿，以及按情绪起伏生成纯音乐并人工裁段铺轨。
- 不采用及原因：不硬编码文章提及的闭源模型名称或外部 SaaS/CLI 工具，不虚假承诺 OmniMux 尚未提供的 `.cube` LUT 文件导入或重度房间去混响参数均衡器；所有模型选型改为实时查询 `omnimux_models_list`，缺失的原生能力诚实标出边界并给出可行替代路径。
- 反面样本或已知限制：文章工作流偏人工串行多工具衔接（手动搓审片台、跨平台切换模型与剪辑软件），缺少机器可读分镜计划 Schema 与确定性生前门禁，容易在长视频制作时出现事实镜头误用 AI 生成、单片代码动效过长失控、缺少静音闭口约束或无限轮返工等问题。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（基于现状最小改动：仅扩充 `clip-craft`、`clip-motion-code` 与 `create-selling-video`） | 无需改动市场官方总数、预设货架计数或跨仓治理表 | 入口预算上限为 `140` 行 / `11 KB`，无法装下口播四类分流、实拍佐证、无序素材建库、UI 重建、混合编排与情绪配乐的完整方法论；硬塞入 `create-selling-video` 会污染跨境电商带货语义 | 知识科普口播、软件实操教程或个人 Vlog 用户会被误导走商品卖点取证与带货分镜流程，且缺少独立生前校验脚本拦截违规 | 放弃 |
| 方案 B（推荐方案：迭代 `clip-craft` 与 `clip-motion-code` 判断底座，并新增一方内置技能 `talking-head-video` 及 5 份参考、Schema、10 项校验脚本与双货架注册） | 底座判断力增强且不破坏现有工具域隔离；口播端到端创作有专属正交入口与确定性 10 门禁预检 | 需同步更新官方货架（`46 -> 47`）、预设货架（`39 -> 40`）、治理登记表（`79 -> 80`）及既有硬编码计数测试 | 若短标题或描述在 `360px` 窄屏出现截断，或正则在故障注入测试中误报/漏报，门禁会阻断合入 | 采用 |

### 证伪条件与最小验证

- 推翻条件：若技能包引用未注册工具、突破 `SKILL.md` 行数或字节预算、违反 `clip-motion-code` 纯 `clip_*` 或 `skill-finder` 纯 `skillhub_*` 工具域边界、校验脚本在 4 类合法场景或 10 类故障注入上判定失准，或在真实 Chromium `360px/380px` 中发生标题/描述省略截断，则必须修正方案后重验。
- 最小实验：先落盘 `clip-craft`、`clip-motion-code` 升级与 `talking-head-video` 完整包及双向测试，依次跑通 `verify:skills`、`talking-head-video-skill.spec.js`、`promo-dual-channel-gate.spec.js`、`skill-picker-compact-taxonomy.e2e.spec.js`、`generate-featured-skills.mjs --check`、`verify:preset-skills` 与 `test:gates`。
- 原创与许可证声明：本任务新增与改写的全部文档、参考材料、JSON Schema 与校验脚本均为 OmniMux 原创实现（`origin: first-party`，`license: MIT`），未复制第三方源码、文案、图片或音视频资产。

## 旧标准变更

因新增一方官方内置技能 `sk-omx-talking-head-video`（`recommended: true`，`isHot: false`，`isNew: false`，`scenario: scene-video`）并同步加入默认预设货架（分类：`创作视频`）：
- 官方货架总数：`46 -> 47`（热门 `5`、新品 `5` 守恒不变，探索更多 `36 -> 37`，`scene-video` 官方数 `8 -> 9`）
- 默认预设货架总数：`39 -> 40`（`创作视频` `13 -> 14`，其余分类不变）

以下既有测试中的硬编码计数断言同步更新：

- `plugins/plugins/omnimux-market/src/client/skill-recommendations.test.js` :: `shipped configuration covers every recommended skill and validates clean`
  原断言：`config.featuredSkills.length === 46`。理由：新增 1 款官方精品技能 `sk-omx-talking-head-video`。新期望：`config.featuredSkills.length === 47`。
- `plugins/plugins/omnimux-market/src/client/skill-recommendations.test.js` :: `real workshop renders shelf sections and every recommended skill on Featured`
  原注释计数 `46（5 热门 + 5 新品 + 36 探索更多）`，同步更新为 `47（5 热门 + 5 新品 + 37 探索更多）`。
- `plugins/plugins/omnimux-market/src/client/skill-scenario.test.js` :: `场景 taxonomy：6 个垂直场景，每个都有成员，36 个技能无未映射孤儿`
  原断言：`counts.total === 46`。理由：官方技能总数增至 47，零未映射孤儿约束不变。新期望：`counts.total === 47`。
- `plugins/plugins/omnimux-market/src/client/skill-scenario.test.js` :: `场景分类栏：全部 + 6 个垂直场景，数量为真实目录计数`
  原断言：`categories[0].count === 46`。理由：分类栏「全部」数量反映真实官方目录计数。新期望：`categories[0].count === 47`。
- `plugins/plugins/omnimux-market/src/client/skill-linkage.test.js` :: `filterPresetSkills 按恢复后的分类归档：创作视频 13 款、创作图片 7 款`
  原断言：`videoSkills.length === 13`。理由：预设货架 `创作视频` 新增 `talking-head-video`。新期望：`videoSkills.length === 14`（标题同步更新）。
- `plugins/plugins/omnimux-market/src/client/skill-picker-logic.test.js` :: `tiktok-agent preset carries complete per-skill metadata across 4 categories (39 skills)`
  原断言：`binding.skills.length === 39`。理由：预设货架新增 `talking-head-video`。新期望：`binding.skills.length === 40`，并断言包含标题 `AI 口播短视频`。
- `plugins/plugins/omnimux-market/src/client/skill-picker-logic.test.js` :: `filterPresetSkills filters by category, search query, and legacy aliases`
  原断言：`counts` 为 `{ 创作视频: 13, 创作图片: 7, 分析洞察: 11, 文案运营: 8 }`。理由：预设货架 `创作视频` 新增 1 项。新期望：`{ 创作视频: 14, 创作图片: 7, 分析洞察: 11, 文案运营: 8 }`。
- `plugins/plugins/omnimux-market/tests/e2e/market-creatify-cards.spec.js` :: `buildWorkshopCategories() 返回 6 个垂直场景分类，默认全部`
  原断言：`cats[0].count === 46`。理由：工坊分类汇总包含新增官方技能。新期望：`cats[0].count === 47`。
- `plugins/plugins/omnimux-market/tests/e2e/market-hot-picks-new-arrivals-5.spec.js` :: `E2E-3 新品上市专区严格限制为 5 个技能且不与热门精选重叠，总数严格守恒 36`
  原断言：`items.length === 46` 且探索更多剩余 `36`。理由：官方技能增至 47，热门 5 与新品 5 不变。新期望：`items.length === 47` 且探索更多剩余 `37`。
- `plugins/plugins/omnimux-market/tests/e2e/sealeap-external-skills.spec.js` :: `广场「全部」视图严格守恒 36 项，零外部技能泄露；单场景官方置顶在先`
  原断言：`totalInAll.size === 46`。理由：广场「全部」视图新增 `sk-omx-talking-head-video`，零外部技能泄露约束不变。新期望：`totalInAll.size === 47`。
- `plugins/plugins/omnimux-market/tests/e2e/social-media-external-skills.spec.js` :: `全 6 场景二级筛选胶囊、官方置顶排序、真实许可徽章与外部环境前置提示正常渲染`
  原断言：`scene-video` 的 `officialCount === 8`。理由：新增官方 `scene-video` 技能 `sk-omx-talking-head-video`。新期望：`officialCount === 9`。
- `plugins/plugins/omnimux-market/tests/e2e/skill-picker-compact-taxonomy.e2e.spec.js` :: `E2E 真实浏览器几何：360px/380px 技能面板 4 分类 Tab 零溢出且经真实 i18n 解析的 39 项技能零省略截断`
  原断言：`binding.skills.length === 39` 且 `metrics.rowCount === 39`。理由：预设货架新增 1 项并须在真实 Chromium `360px/380px` 维持零省略截断。新期望：`40`（标题同步更新）。
- `plugins/plugins/omnimux/tests/e2e/debrand-skills-library.e2e.test.mjs` :: `验证全量快照与目录中零品牌残留，author均为Official且tags无原厂词汇`
  原断言：`snapshot.skills.length === 46` 与 `activeSkills.length === 46`。理由：新增 1 款官方自研技能 `sk-omx-talking-head-video`。新期望：`47`。
- `plugins/plugins/omnimux-inspiration/src/explore/skills/skills-tab.test.js` :: `featured-skills-data: 快照文件格式与约束`
  原断言：`snapshot.skills.length === 46`。理由：精选快照包含新增官方技能。新期望：`snapshot.skills.length === 47`。
- `plugins/plugins/omnimux-inspiration/tests/e2e/creatify-skills-library-refactor.e2e.test.mjs` :: `默认呈现全部技能，置顶热门精选(3)、新品上市(6)与探索更多(103)分区`
  原断言：`exploreCards.length === 36`。理由：热门 5 与新品 5 不变，探索更多随真实快照增至 37。新期望：`exploreCards.length === 37`。
- `plugins/scripts/generate-featured-skills.test.mjs` :: `GEN-04：真实目录生成的快照仍是 36 条精选 / 6 个场景分类，且与磁盘快照逐字节一致`
  原断言：`snapshot.skills.length === 46`。理由：重算后的精选快照增加 1 项。新期望：`snapshot.skills.length === 47`。
- `plugins/scripts/generate-preset-skills.test.mjs` :: `generate-preset-skills: repo outputs stay byte-exact with preset-shelf.json and expose 39 aligned skills`
  原断言：`omniDoc.skills.length === 39`。理由：预设货架新增 `talking-head-video`。新期望：`omniDoc.skills.length === 40`（标题同步更新）。
- `plugins/scripts/verify-skill-bilingual.test.mjs` :: `GATE-01：市场目录 36/36 官方货架技能双语齐备（门禁验收证据）`
  原断言：`checked === 46`、`passed === 46`、`46/46`。理由：新增技能纳入双语门禁。新期望：`checked === 47`、`passed === 47`、`47/47`。
- `plugins/scripts/verify-skill-bilingual.test.mjs` :: `GATE-03（故障注入）：缺失字段被定位到 id 与字段名，且不通过`
  原断言：`report.checked === 46`。理由：真实目录总技能数增加 1 项。新期望：`report.checked === 47`。
- `plugins/scripts/verify-skill-bilingual.test.mjs` :: `GATE-06：CLI 端到端——正常目录 exit 0，故障目录 exit 1 且不空转`
  原断言：`46/46`、`report.checked === 46`、`report.passed === 46`。理由：CLI 扫描真实目录总技能数增加 1 项。新期望：`47/47`、`report.checked === 47`、`report.passed === 47`。

## 回归验证

### talking-head-video 预检脚本十门禁收紧与边界漏洞修复

- 输入范围：含合法 4 场景及 22 类故障注入载荷的 `talking-head-video` 计划 JSON（涵盖缺失 `footageHandling` 与必填布尔字段、数组混入空串或数字、`referenceAssets` 超过 8 项与空白字符串、`non-silent` 与 `不要静音` 绕过、`WorkBuddy` 厂商词、`snapshotCheckpointsCount: 999` 与越界 `truePeakLimitDbtp: 5`）。
- 性质：合法计划返回 `ok: true` 且退出码 0；上述任一非法输入必须返回 `ok: false`、退出码 1 并命中精确门禁错误码。
- 属性用例：`plugins/plugins/omnimux-market/tests/e2e/talking-head-video-skill.spec.js`
- 撤回后失败：在内存将 `validate_talking_head_plan.mjs` 暂回退至 `cf7a05758` 后运行 `node --test plugins/plugins/omnimux-market/tests/e2e/talking-head-video-skill.spec.js`，退出码为 1，`AssertionError [ERR_ASSERTION]: Gate 1 (review): missing footageHandling should fail validation`（`fail 1`）。
- 恢复后通过：恢复当前 `bc6ab7baa` 实现后执行同一命令与输入，全部 `4/4` 顶层用例通过（`pass 4`, `fail 0`，退出码 0）。

### talking-head-video 工具域自动激活映射

- 输入范围：`resolveDomainsForSkill('talking-head-video')` 传入技能 slug 字符串。
- 性质：精确返回 `['assets', 'workflow', 'clip', 'media_gen']`，确保加载该技能时仅激活对应 4 个懒加载工具域。
- 属性用例：`plugins/plugins/omnimux/src/tools/activation.test.js`
- 撤回后失败：在内存将 `plugins/plugins/omnimux/src/tools/domains.js` 暂回退至 `4bbf2344e` 后运行 `node --test plugins/plugins/omnimux/src/tools/activation.test.js`，退出码为 1，断言 `actual: []` 与 `expected: [ 'assets', 'workflow', 'clip', 'media_gen' ]` 不匹配（`fail 1`）。
- 恢复后通过：恢复当前 `domains.js` 后执行同一命令与输入，全部 `9/9` 用例通过（`pass 9`, `fail 0`，退出码 0）。
