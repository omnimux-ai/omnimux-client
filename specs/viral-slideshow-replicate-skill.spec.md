# Spec: 内置爆款图文裂变技能（viral-slideshow-replicate）与电商轮播复刻边界收敛

## 目标与范围

1. 将参考工作流中沉淀的「整组图文拆解 -> 模板逆向与动态槽位参数化 -> 跨商品规划与反广告化防泄露提示词组装 -> 7 类页面角色文案与多平台发帖文案生成」能力蒸馏为 OmniMux 一方内置技能 `viral-slideshow-replicate`（中文名：`爆款图文裂变` / 英文名：`Viral Slideshow Replication`，目录 ID：`sk-omx-viral-slideshow-replicate`）。
2. 将原 `replicate-carousel`（`sk-omx-replicate-carousel`）收窄并重命名为「电商轮播复刻 / E-Commerce Carousel Replication」，与 `viral-slideshow-replicate`（偏内容矩阵、跨品/跨主题模板裂变、分角色页序规划与严苛品牌防泄露）、`shoppable-carousel`（从零原创商品轮播）形成互斥边界。
3. 提供零外部依赖的确定性计划校验脚本 `scripts/validate_replication_plan.mjs`，在调用生图工具前强制拦截模板完整性缺失、逐页 `allowProduct` 策略漂移、参考图绑定不一致、隐藏页产品/包装泄露、跨品类冲突词残留及未解析占位符。

## 假设

如果一个爆款参考图文的视觉骨架通过结构化五层拆解、模板槽位参数化与强制 `allowProduct` / 冲突词隔离后映射到 OmniMux 真实工具链（`inspiration_*`、`products_*`、`assets_*`、`omnimux_image_submit`、`display_file`、`omnimux_publish_create`），并由零依赖 CLI 脚本 `validate_replication_plan.mjs` 在生图前执行硬校验，则在不复刻原品牌与未暴露页包装的前提下，能稳定产出结构一致且跨品适配的多页图文计划、生图提示词及多平台发帖文案，同时将既有货架技能总数从 37 扩展至 38 而保持热门精选（5）与新品上市（5）守恒、市场双语门禁与 hygiene 门禁全绿。

## 证伪方式

1. 目录与规范校验失败：当 `viral-slideshow-replicate` 缺少必要元数据、`SKILL.md` / `references/01~05` / `templates/replication-plan.schema.json` / `scripts/validate_replication_plan.mjs`，或出现未注册工具名、中点分隔符、遗留品牌词、本机私有路径、双语缺失时，`verify:skill-bilingual`、`verify:skill-hygiene` 或新技能端到端测试失败并直接指出缺口。
2. 校验脚本双向证伪失败：分别构造合法图文复刻计划与逐项违规计划（缺失模板字段、`allowProduct` 与策略不一致、允许页缺参考图、隐藏页强塞参考图、隐藏页正面提示词出现目标产品或包装词、仅出现在 `DO NOT GENERATE:` 否定句后的误报边界、跨品类冲突词泄露、`{{placeholder}}` 未替换、缺少防广告尾注）通过模块导入与 CLI `node scripts/validate_replication_plan.mjs --plan ...` 双向执行；任一负向用例未被拦截（exit !== 1 或未命中预期规则码），或正向/否定语境边界用例被误杀（exit !== 0），即证伪校验门禁有效性。
3. 市场与打包全链路回归：运行 `generate-featured-skills.mjs --check`、`bundle-lock.mjs`、`workspace-check.mjs --check`、`verify-public-boundaries.mjs`、`omnimux-market` / `omnimux` / `omnimux-inspiration` 单测与门禁脚本，任一失败即证伪交付就绪。

## 旧标准变更

因新增一方官方货架技能 `sk-omx-viral-slideshow-replicate`（总数由 37 升至 38、非热门/非新品使探索更多由 27 升至 28），并将 `sk-omx-replicate-carousel` 展示名称由「复刻爆款图文 / Carousel Replication」更名为「电商轮播复刻 / E-Commerce Carousel Replication」，同步更新以下既有测试中的目录计数与技能名称断言：

- `plugins/scripts/generate-featured-skills.test.mjs` :: `GEN-04：真实目录生成的快照仍是 36 条精选 / 6 个场景分类，且与磁盘快照逐字节一致`
- `plugins/scripts/verify-skill-bilingual.test.mjs` :: `GATE-01：市场目录 36/36 官方货架技能双语齐备（门禁验收证据）`
- `plugins/scripts/verify-skill-bilingual.test.mjs` :: `GATE-03（故障注入）：缺失字段被定位到 id 与字段名，且不通过`
- `plugins/scripts/verify-skill-bilingual.test.mjs` :: `GATE-06：CLI 端到端——正常目录 exit 0，故障目录 exit 1 且不空转`
- `plugins/plugins/omnimux-inspiration/src/explore/skills/skills-tab.test.js` :: `featured-skills-data: 快照文件格式与约束`
- `plugins/plugins/omnimux-market/src/client/skill-recommendations.test.js` :: `shipped configuration covers every recommended skill and validates clean`
- `plugins/plugins/omnimux-market/src/client/skill-scenario.test.js` :: `场景 taxonomy：6 个垂直场景，每个都有成员，36 个技能无未映射孤儿`
- `plugins/plugins/omnimux-market/src/client/skill-scenario.test.js` :: `场景分类栏：全部 + 6 个垂直场景，数量为真实目录计数`
- `plugins/plugins/omnimux/tests/e2e/debrand-skills-library.e2e.test.mjs` :: `验证全量快照与目录中零品牌残留，author均为Official且tags无原厂词汇`
- `plugins/plugins/omnimux/tests/e2e/creatify-skills-library-refactor.e2e.test.mjs` :: `默认呈现全部技能，置顶热门精选(3)、新品上市(6)与探索更多(103)分区`
- `plugins/plugins/omnimux-market/tests/e2e/market-hot-picks-new-arrivals-5.spec.js` :: `E2E-3 新品上市专区严格限制为 5 个技能且不与热门精选重叠，总数严格守恒 36`
- `plugins/plugins/omnimux-market/tests/e2e/market-creatify-cards.spec.js` :: `buildWorkshopCategories() 返回 6 个垂直场景分类，默认全部`
- `plugins/plugins/omnimux-market/tests/e2e/sealeap-external-skills.spec.js` :: `广场「全部」视图严格守恒 36 项，零外部技能泄露；单场景官方置顶在先`
- `plugins/plugins/omnimux-market/src/client/skill-picker-logic.test.js` :: `tiktok-agent preset carries complete per-skill metadata across 4 categories (33 skills)`
- `plugins/plugins/omnimux-market/src/client/skill-linkage.test.js` :: `Issue #2609：两款技能同时上架技能货架（catalog/index.json），保留 image-static 形式并归属场景分类`
- `plugins/plugins/omnimux-market/src/client/preset-skill-lookup.test.js` :: `15 款技能都在货架上，且分类、文案、封面齐备`
- `plugins/plugins/omnimux-market/tests/e2e/social-media-external-skills.spec.js` :: `全 6 场景二级筛选胶囊、官方置顶排序、真实许可徽章与外部环境前置提示正常渲染`
