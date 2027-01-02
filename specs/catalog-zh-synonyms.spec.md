# 细分中文电商同义词映射、英文词边界保护与云端回退遥测修复

## 背景与目标

在 `OmniMux Dev 2.0.45` 的 10 条中文电商真实对话端到端实测中，发现以下检索与观测缺口：
1. 窄词中文电商查询在内置模板/预设库出现零命中（`玻尿酸`、`跑鞋`、`蜡烛`、`茶室`、`静物`），且 `海报`/`poster` 被软停用词丢弃，导致多轮换词重试与耗时增加。
2. 扩充 4 字符及以上英文同义词后，纯子串匹配会引入误撞风险（如 `ring` 误中 `wearing`/`during`/`spring`、`heel` 误中 `wheel`、`scent` 误中 `fluorescent`/`iridescent`、`oral` 误中 `floral`/`coral`）。
3. 云端灵感检索（`searchInspirations` 与 `queryInspirationCatalogFallback`）在纯中文窄词首查返回 0 条时未尝试规范英文词单次回退。
4. `catalog-telemetry` 的 `parseEnvelopeMeta` 仅读取 `total_hits`/`total`/`items.length`，把仅云端命中的 `inspiration_search` 与 `assets_search` 误计为零命中或漏计。

关联工单：#1775、#1821。

## 假设

1. 在 `@omnimux/host-kit` 的单一真源 `BILINGUAL_SYNONYM_GROUPS` 中按聚焦语义拆分补齐鞋靴、蜡烛/香水、大促/海报/礼盒、耳机/数码/腕表/游戏（剔除歧义动词 `watch`）、厨电/家具/饮具、箱包/眼镜/首饰、口腔/护发与母婴词簇，并隔离 `茶室`（`tea`/`zen`/`teahouse`）避免拉入浴室/街景；#1821 进一步将 `咖啡馆`/`咖啡厅` 与 `餐厅`/`饭店`/`餐桌`/`西餐厅` 拆开，新增 `书房`/`书桌`/`居家办公` 与 `暖光`/`暖调`/`暖色`/`暖色调`/`暖黄`/`柔光`/`氛围光`/`烛光` 词簇（刻意剔除裸 `warm`、`sunset`、`bookshelf` 以防跨场景过召回）；移除 `SOFT_STOP_TERMS` 中的 `海报`/`poster`，消除 `玻尿酸`、`跑鞋`、`蜡烛`、`茶室`、`静物`、`暖光`、`书房`、`餐厅` 等细分中文词零命中或错配。
2. 对所有 3 字符及以上纯字母英文同义词扩展统一施加词边界及简单复数匹配（`(?<![a-z0-9])<term>(?:s|es)?(?![a-z0-9])`），保留 `cat->cats`、`cup->cups`、`bag->bags`、`sneaker->sneakers`、`candle->candles` 等复数召回，同时拦截 `cat->catch`、`man->many`、`ring->wearing/during/spring`、`heel->wheel`、`scent->fluorescent/iridescent`、`oral->floral/coral` 等子串误撞。
3. 通过显式 `FALLBACK_TERM_MAP` 与纯字母校验导出 `getBilingualFallbackQuery(query)`，避免返回 `618` 或错配跨组回退词，并保留含字母的型号/规格词（如 `iPhone15`、`PS5`、`SPF50`、`3D`、`3C`）而仅忽略纯时长/计量单位前缀（如 `15s`）。在 `searchInspirations` 与 `queryInspirationCatalogFallback` 中仅当云端首查 0 条、未中止且剩余壁钟预算大于 `300ms` 时单次重试，并在 `raceWithAbort` 观测延迟拒绝以防 `unhandledRejection`；在 `catalog-telemetry` 中合并本地与云端命中数，对负数夹断至 0，且在云端请求失败时避免误记 `zeroHit: true`。

## 证伪方式

1. 若出现以下任一结果即证伪上述假设：
   - `玻尿酸`、`跑鞋`、`蜡烛`、`香薰蜡烛`、`茶室`、`静物`、`大促海报`、`降噪耳机`、`榨汁杯`、`暖光`、`书房`、`餐厅`、`咖啡馆` 在真实随包模板/预设库仍返回 0 条，或 `玻尿酸`/`茶室`/`客厅`/`降噪耳机`/`暖光`/`书房`/`餐厅`/`咖啡馆` 在随包云端资产库仍返回 0 条，或 `餐厅` 云端命中误返咖啡馆条目；
   - `戒指` 误中 `wearing`/`during`/`spring`、`高跟鞋` 误中 `wheel`、`香薰` 误中 `fluorescent`/`iridescent`、`口腔` 误中 `floral`/`coral` 或 `手表` 误中 `watch party`；
   - 云端灵感首查已有命中或信号预中止时仍发出二次回退请求，或遥测把 `cloud_total > 0` 记为 `zeroHit: true`；
   - 13 份 `lib/host-kit.js` 摘要不一致或 `verify:tools` / `prepush:check` 阻断。
2. 验证命令：
   - `corepack pnpm --dir plugins run verify:host-kit`
   - `node --test plugins/packages/host-kit/test/catalog-search.test.mjs plugins/plugins/omnimux/src/catalog-search/catalog-search.test.js plugins/plugins/omnimux/src/session/catalog-telemetry.test.js plugins/plugins/omnimux-inspiration/src/tools.test.js plugins/plugins/omnimux-assets/src/tools.test.js`
   - `corepack pnpm --dir plugins run verify:tools`
   - `corepack pnpm prepush:check`

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：contract
- 决策边界：通过 `@omnimux/host-kit` 单一真源新增无破坏导出 `getBilingualFallbackQuery(query)` 并强化查询期双语同义词扩展与英文词边界守卫，消除细分中文电商窄词零命中并修正云端灵感回退与零隐私遥测计数；不引入新运行时依赖或向量数据库。

### 对标 1：Open Design

- 来源：nexu-io/open-design
- 固定版本：aab2390249f4ec90277dee0da01fb5d39ab9d695
- 证据引用：packages/contracts/src/plugins/deliverable-skills.ts、apps/daemon/src/prompts/directions.ts、apps/daemon/src/design-systems/index.ts（本地固定提交源码核验）
- 证据等级：source-read
- 许可证核验：Apache-2.0（仅借鉴轻量目录发现、查询与详情分离以及遥测闭环架构思路，未复制任何代码或模板资产）
- 借鉴点：维持单一轻量检索入口与查询期匹配，结合零隐私遥测观测真实命中与零命中分布，按实测零命中样本精准迭代检索词典。
- 不采用及原因：Open Design 在自由对话中依赖 UI 预选注入而未提供跨语言统一搜索工具，不适合 OmniMux 6,900+ 混合中英文电商模板与资产库的自由检索场景。
- 反面样本或已知限制：纯靠手工列举枚举或无搜索入口会在多品类电商自由提问下遗漏长尾素材。

### 对标 2：Apache Lucene SynonymGraphFilter

- 来源：apache/lucene（Apache Lucene Analysis 官方文档）
- 固定版本：Lucene SynonymGraphFilter（2026-12-31 核查官方文档）
- 证据引用：https://lucene.apache.org/core/9_10_0/analysis/common/org/apache/lucene/analysis/synonym/SynonymGraphFilter.html
- 证据等级：official-doc
- 许可证核验：Apache-2.0（仅借鉴查询期同义词扩展与词边界隔离原则，未引入 JVM 依赖或复制源码）
- 借鉴点：优先在查询期执行同义词扩展，并严格尊重词边界，避免把扩展词作为裸子串注入物理索引而破坏精确匹配与短语边界。
- 不采用及原因：本仓插件随客户端本地轻量化分发且必须保持零外部依赖（`lib/host-kit.js` 自包含构建），不引入完整搜索引擎或索引期扁平化管线。
- 反面样本或已知限制：文档明确指出索引期扁平化同义词图（`FlattenGraphFilter`）容易造成短语边界过匹配或漏匹配；因此本方案坚持查询期扩展并对 3+ 字符纯字母英文同义词加词边界正则保护。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（基于现状最小改动：仅扩充词表，不加英文词边界也不导出回退 helper） | 改动行数最少 | 新增 `ring`/`heel`/`scent`/`oral` 子串误撞显著增多；云端灵感对纯中文窄词仍持续零命中 | 查询 `戒指` 命中含 `wearing`/`during` 的无关视频，`玻尿酸` 云端灵感返回 0 条 | 放弃 |
| 方案 B（引入本地 embedding / 向量库依赖） | 语义泛化能力更强 | 增加客户端包体积、模型下载与跨平台兼容成本，违反轻量化零依赖原则 | 离线或受限网络环境无法下载向量模型，且小词库易过度召回无关素材 | 放弃 |
| 方案 C（推荐方案：查询期扩充电商词簇 + 英文同义词全长度词边界 + `getBilingualFallbackQuery` 单次回退 + 遥测合并云端计数） | 零新依赖、13 插件同源生效、精准消除已观测零命中且拦截误撞 | 仍需维护领域同义词表，极冷门新造词需后续按遥测补录 | 未收录的生僻品牌词或新造网络词仍会依赖模型换词或云端回退 | 采用 |

### 证伪条件与最小验证

- 推翻条件：若在真实随包模板/预设/云端资产库上出现细分中文词仍零命中、英文词边界造成显著误撞或漏召回，或单次回退在云端接口触发超时放大，则回退并调整词簇/策略。
- 最小实验：先以 `git show origin/main:...` 验证旧实现 8/8 失败且遥测误报 `zeroHit: true`，再落地本提交并跑通 5 份属性测试文件共 33 项测试（32 通过、1 项可选宿主环境跳过、0 失败）与真实随包库断言，合入后同步 Dev 对 `T1`、`T7`、`T9` 做真实对话前后对比复测。
- 原创与许可证声明：全部实现为本仓原创纯 JavaScript 逻辑，无第三方代码或资产复制。

## 回归验证

### 共享双语检索引擎细分中文同义词与英文词边界保护

- 输入范围：中文电商细分词（`玻尿酸`、`跑鞋`、`蜡烛`、`香薰蜡烛`、`茶室`、`静物`、`大促主图海报`、`降噪蓝牙耳机`、`榨汁杯`、`猫粮`、`气泡果茶`、`风衣`）、场景与灯光词簇（`暖光`/`柔光`/`暖调`、`书房`/`书桌`/`居家办公`、`餐厅`/`饭店`/`西餐厅` 与 `咖啡馆`/`咖啡厅` 拆分）、非组合复合词跨簇子词屏蔽（`咖啡馆`/`咖啡厅`/`咖啡机` 屏蔽 `咖啡`、`居家办公` 屏蔽 `居家`、`背景音乐` 屏蔽 `背景`、`无火香薰` 屏蔽 `香薰`、`运动鞋` 屏蔽 `运动`，独立重复词 `咖啡馆咖啡` 保留双词）与双意图白名单（`痛点反转`/`种草图文`/`产品特写`）、易误撞英文同义词（`戒指`/`ring`、`高跟鞋`/`heel`、`香薰`/`scent`、`口腔`/`oral`、`手表`/`wristwatch`、`暖光`/`amber`、`书房`/`study`/`desk`）、3 字母复数名词（`pets`/`cats`/`dogs`/`cups`/`mugs`/`bags`）与 `getBilingualFallbackQuery` 输入。
- 性质：细分中文词通过聚焦同义词簇命中目标英文条目且 `茶室` 不误拉浴室场景；`暖光`/`柔光`/`暖调` 命中暖柔光条目而不误撞 `Chamber`（`amber` 边界）；`书房`/`书桌`/`居家办公` 均严格隔离 `Desktop`/`Studio`/`Studying`/`Bathroom`；`餐厅`/`饭店`/`西餐厅` 与 `咖啡馆`/`咖啡厅` 彼此隔离且 `咖啡馆`/`咖啡厅` 不再误中 `wine`/`juice`/`soda`/`ice`/`matcha` 饮品簇；3 字符及以上纯字母英文同义词按词边界及简单复数（`(?:s|es)?`）匹配；`海报` 在多词查询中保留；`getBilingualFallbackQuery` 对纯中文词返回显式或纯字母规范英文回退词，不返回 `618`，并保留显式字母/型号词（如 `skincare`、`3C`、`iPhone15`、`SPF50`、`3D`）。
- 属性用例：`plugins/packages/host-kit/test/catalog-search.test.mjs`
- 撤回后失败：使用 `git show origin/main:plugins/packages/host-kit/src/catalog-search.js` 实跑同一组输入断言时，#1775 前 8/8 中文细分词未命中目标项且 `getBilingualFallbackQuery` 不存在；#1821 首版提交 `06e3d8b1b` 未做区间屏蔽时，`咖啡馆`/`咖啡厅` 额外发射 `咖啡` 误拉饮品簇（21 条模板中 12 条无关并包含 `Venue Walkthrough Review`，203 条云端资产中 194 条为饮品/音效），`居家办公` 额外发射 `居家` 膨胀至 133 模板 / 3,910 云端资产。
- 恢复后通过：重编 13 份 `lib/host-kit.js`（`0e4ce75f2582`）后运行 `node --test plugins/packages/host-kit/test/catalog-search.test.mjs`，8/8 用例全部通过。

### 统一目录检索真实库召回与云端灵感零命中回退

- 输入范围：真实随包模板与预设库的 `玻尿酸`、`跑鞋`、`蜡烛`、`香薰蜡烛`、`茶室`、`静物`、`大促海报`、`降噪耳机`、`榨汁杯`、`暖光`、`书房`、`居家办公`、`餐厅`、`咖啡馆`、`咖啡厅` 查询，`茶室`/`暖光`（`< 40`）、`书房`/`居家办公`/`餐厅`（`< 20`）、`咖啡馆`/`咖啡厅`（`< 15`）召回规模上限与 `餐厅`/`咖啡馆` 模板零重叠、`prompt`/`description` 正文中含 `wearing`/`during`/`spring` 的非首饰真实模板负例检查，以及 `inspirationCatalog` 云端零命中/剩余预算 `<= 300ms`/首查命中/预中止场景。
- 性质：上述细分词全部返回 `total_hits > 0`；规模收窄（实测模板数：`暖光` 15、`书房` 8、`居家办公` 8、`餐厅` 1、`咖啡馆` 4、`咖啡厅` 4），`餐厅` 与 `咖啡馆` 零重叠；至少 10 条真实含 `wearing`/`during`/`spring` 的非首饰模板不被 `戒指` 误召回；云端灵感回退仅在首查 0 条、未中止且剩余壁钟预算大于 `300ms` 时重试 1 次规范英文词。
- 属性用例：`plugins/plugins/omnimux/src/catalog-search/catalog-search.test.js`
- 撤回后失败：修复前 `origin/main` 缺少新增同义词与 `queryInspirationCatalogFallback` 单次回退分支，#1776 合入后 `T9` 复测中 `暖光` 返回 0 条、`餐厅` 与 `咖啡馆` 混淆；#1821 首版提交 `06e3d8b1b` 未屏蔽跨簇子词时，`咖啡馆` 膨胀至 21 条（含 `餐厅` 唯一模板 `Venue Walkthrough Review`），`居家办公` 膨胀至 133 条。
- 恢复后通过：应用区间屏蔽并重打 13 份 `lib/host-kit.js`（`0e4ce75f2582`）后运行 `node --test plugins/plugins/omnimux/src/catalog-search/catalog-search.test.js`，5/5 用例全部通过。

### 目录发现遥测云端命中计数修复

- 输入范围：`inspiration_search`（0 本地 + `cloud_total: 12`、0 本地 + 0 云端、`cloud_status: 'timeout'` 且 `cloud_total: 0`、`total: 0` + `cloud_total: 12`）与 `assets_search`（0 本地 + `cloud_total: 20`、0 本地 + 仅 `cloud_assets` 数组、`cloud_total: -3` 负数夹断）响应信封。
- 性质：遥测按本地与云端合并计算 `hitCount` 与 `zeroHit`（负数夹断为 0 且 `total: 0` 不遮蔽 `cloud_total`），云端失败状态且 0 命中时不计入 `zeroHitCalls`。
- 属性用例：`plugins/plugins/omnimux/src/session/catalog-telemetry.test.js`
- 撤回后失败：使用 `git show origin/main:plugins/plugins/omnimux/src/session/catalog-telemetry.js` 实跑同一组输入，`inspiration_search`（`cloud_total: 12`）被误记为 `hitCount: 0` 且 `zeroHit: true`，`assets_search`（`cloud_total: 20`）返回 `hitCount: null`。
- 恢复后通过：应用本提交后运行 `node --test plugins/plugins/omnimux/src/session/catalog-telemetry.test.js`，3/3 用例全部通过。

### 灵感工具云端零命中双语回退

- 输入范围：`searchInspirations` 在云端返回空数组（`玻尿酸`）、剩余预算 `<= 300ms`、超时后延迟拒绝、首查直接命中及 `AbortController` 预中止信号下的调用。
- 性质：仅在云端首查 0 条、未中止且剩余时间预算大于 `300ms` 时重试 1 次 `skincare`，首查命中与预中止不触发二次调用，超时后的底层拒绝被观测记录而不触发 `unhandledRejection`。
- 属性用例：`plugins/plugins/omnimux-inspiration/src/tools.test.js`
- 撤回后失败：修复前 `searchInspirations` 不含 `getBilingualFallbackQuery` 单次回退逻辑，云端对 `玻尿酸` 返回空数组后直接返回 0 条结果。
- 恢复后通过：应用本提交后运行 `node --test plugins/plugins/omnimux-inspiration/src/tools.test.js`，5/5 用例全部通过。

### 资产工具随包云端库细分中文词召回

- 输入范围：随包真实云端资产目录（`manifest.json` + `index.json`）上的 `玻尿酸`、`茶室`、`客厅`、`降噪耳机`、`暖光`、`书房`、`居家办公`、`餐厅`、`咖啡馆`、`咖啡厅` 查询（随包云端资产无 `still life`/`tabletop` 条目，故 `静物` 仅在真实模板库断言）。
- 性质：十项查询均返回 `cloud_total > 0` 且 `cloud_assets` 非空（实测云端资产数：`暖光` 15、`书房` 112、`居家办公` 112、`餐厅` 2、`咖啡馆` 9、`咖啡厅` 9），`餐厅` 命中均含 `restaurant` 而不含 `cafe`，`咖啡馆` 命中 `< 30` 且均匹配 `cafe`/`coffee`/`咖啡`（无饮品或音效噪声），`居家办公` 命中 `< 200`。
- 属性用例：`plugins/plugins/omnimux-assets/src/tools.test.js`
- 撤回后失败：修复前 `origin/main` 共享双语词典不含上述词映射，且 #1821 首版提交 `06e3d8b1b` 未屏蔽跨簇子词时，`咖啡馆` 云端资产膨胀至 203 条（仅 9 条含咖啡馆，其余为饮品/音效），`居家办公` 膨胀至 3,910 条。
- 恢复后通过：#1821 应用区间屏蔽并重打 13 份 `lib/host-kit.js`（`0e4ce75f2582`）后重跑 5 份规格测试共 33 项（32 通过、1 项可选宿主环境跳过、0 失败），其中本文件 12 项（11 通过、1 项可选宿主环境跳过、0 失败），`assets_search matches narrow Chinese e-commerce synonyms against shipped cloud catalog` 耗时 1426ms 通过。
