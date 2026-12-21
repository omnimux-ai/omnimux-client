# Spec: 内置短剧带货创作技能（short-drama-selling）

## 目标与范围

1. 新增一方内置货架技能 `short-drama-selling`（中文名：`短剧带货创作` / 英文名：`Short-Drama Selling Video`，目录 ID：`sk-omx-short-drama-selling`），登记至 `plugins/plugins/omnimux-market/catalog/index.json` 的「视频创作（`scene-video`）」热门精选，替换 `sk-omx-reverse-video-prompt`（官方货架技能总数由 `38` 增至 `39`，保持热门精选 `5` 与新品上市 `5` 守恒，探索更多由 `28` 增至 `29`，`scene-video` 官方数由 `5` 增至 `6`）。
2. 首发范围聚焦两种可扩展模式：
   - **模式 A（`drama-long`）**：45–75 秒、10–14 镜的后置植入反转短剧，前 50% 镜头严禁硬广推销品牌名、价格或促销口播，商品以破局证据或关键道具形式登场。
   - **模式 B（`feed-short`）**：15–30 秒、4–7 镜的信息流短平快剧情反转带货广告，以场景错位或情绪反转切入并在尾帧收束购买理由。
   - 数据驱动的题材原型、四主体库、画布四列 Swimlane DAG 拓扑与 Clip 五轨真实商品叠层全部采用模块化分层设计，方便后续增量扩展新模式、新题材与新模型。
3. 提供零外部依赖的确定性校验脚本 `scripts/validate_drama_selling_plan.mjs` 与 JSON Schema `schemas/drama-selling-plan.schema.json`，在建画布发起付费生片前拦截 8 类高发缺陷（结构与占位符、证据与合规、模式 A 提前硬广、语速超镜长、角色锚点缺失与同框人数超限、全屏商品叠层与口型冲突、提示词污染与烧录字幕请求、音画路线契约缺失）。
4. 更新 `create-selling-video/SKILL.md` 添加简明路由分工说明，使常规单人卖点带货、爆款逐镜复刻、纯美术设定板与多角色冲突反转短剧带货保持互斥边界。

## 假设

如果将多角色冲突反转短剧的编排方法论（模式 A 后置植入与模式 B 快节奏错位反转）收敛为符合 OmniMux 渐进式披露预算的薄入口 `SKILL.md` 与 5 份单一职责 `references/`，配合零依赖校验脚本 `validate_drama_selling_plan.mjs` 在生片前执行硬门禁，并原生映射到 OmniMux 真实已注册工具面（`products_*`、`assets_*`、`omnimux_models_list`、`canvas_write_table_node`、`workflow_*`、`clip_*`、`omnimux_speech_to_text` 与 `display_file`），则能在不新增平行插件与不硬编码第三方模型/厂商通道的前提下，让创作者在无限画布内完成四主体建档、分镜表审阅、`dry_run` 报价、三镜试生、单镜局部重跑与 Clip 真实商品叠层双版本导出，同时保持 `verify:skills` 全部静态门禁与市场货架守恒测试全绿。

## 证伪方式

1. 目录卫生、工具真源与渐进式披露校验失败：当 `short-drama-selling` 缺失任意随附资产、`SKILL.md` 超过 `140` 行或 `11,000` 字节、正文或参考文件引用了未在插件运行时注册的工具名、残留本机路径/外部厂商词/中点分隔符，或双语字段不全时，`verify:skills`（含 `verify-skill-bilingual`、`verify-skill-hygiene`、`verify-skill-quality`）及新专项测试直接失败。
2. 校验脚本双向证伪失败：构造模式 A 合法计划、模式 B 合法计划、包含否定语境合规规则（如 `禁止治愈/不得 root-cure` 与 `forbiddenClaims`）的边界合法计划，以及 8 类负向故障样本（缺字段/占位符、未核验证据或违禁疗效宣称、模式 A 前 50% 提前硬广/漏商品登场、台词超语速上限、未知角色/缺锚点/单镜正面角色超过 2 人、`real_overlay_full` 与露脸口型同镜冲突、提示词污染或请求烧录字幕、音画路线缺音色绑定或原生音色告知），分别经模块导入与 CLI 子进程运行；任一负向样本未被拦截（exit !== 1 或未命中预期规则码），或合法/否定语境样本被误杀（exit !== 0），即证伪预检门禁有效性。
3. 市场目录与打包元数据回归失败：运行 `generate-featured-skills.mjs --check`、`bundle-lock.mjs`、`workspace-check.mjs --check`、`omnimux-market` / `omnimux-inspiration` 单测与 `debrand-skills-library.e2e.test.mjs`，任一失败即证伪货架上架与兼容就绪状态。

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：workflow
- 决策边界：在 `omnimux-client` 公开仓 `omnimux-market` 内新增一方官方短剧带货内置技能 `short-drama-selling`，复用现有 `omnimux-products`、`omnimux-assets`、`omnimux-workflow`、`omnimux-clip` 与 `omnimux` Hub 真实工具面，零新增运行时依赖、零第三方代码复制、零私有路径或明文凭据；验收指标为 `verify:skills` 全绿、`validate_drama_selling_plan.mjs` 双向证伪测试全绿、市场货架 `39` 款守恒且构建锁文件一致。

### 对标 1：wangcanyu/daihuo-fanpai

- 来源：wangcanyu/daihuo-fanpai
- 固定版本：3de5fbcbab60
- 证据引用：https://github.com/wangcanyu/daihuo-fanpai/blob/3de5fbcbab60/DESIGN.md 与 https://github.com/wangcanyu/daihuo-fanpai/blob/3de5fbcbab60/SKILL.md 与 https://github.com/wangcanyu/daihuo-fanpai/blob/3de5fbcbab60/TYPE_LIBRARY.md 及 Issue #2 https://github.com/wangcanyu/daihuo-fanpai/issues/2
- 证据等级：source-read / issue-postmortem
- 许可证核验：MIT；仅借鉴分层设计、结构标签分类与剪辑分流原则，未复制第三方代码、提示词原文或媒体资产。
- 借鉴点：吸收「结构型（T1-T4）与雷点修饰词（M1-M7）正交矩阵」「阶段间 JSON 文件契约解耦」「剧情喜剧保留动作呼吸感不做盲目静音裁切，同步交付净声主档与包装版」等工程化方法论。
- 不采用及原因：不采用其 21 个独立本地 Python 执行脚本及 LibTV/豆包/即梦专用 CLI 通道；OmniMux 已具备统一网关模型目录、React Flow 无限画布与多轨剪辑工坊，在 Skill 内重造平行执行器会割裂单一调用面并带来跨平台依赖风险。
- 反面样本或已知限制：Issue #2 反映单通道 CLI 排队等待耗时过长；该仓 v3.0 自身重构移除 70 余个旧模型补丁文件，印证在 Skill 内硬编码模型兼容补丁会随上游迭代迅速产生维护债。

### 对标 2：tttg2010/tj-short

- 来源：tttg2010/tj-short
- 固定版本：1cfa9a346161
- 证据引用：https://github.com/tttg2010/tj-short/blob/1cfa9a346161/docs/methodology.md 与 https://github.com/tttg2010/tj-short/blob/1cfa9a346161/docs/comparison.md
- 证据等级：source-read
- 许可证核验：MIT；仅吸收方法论原则，未复制任何代码、脚本或示例文案。
- 借鉴点：吸收「角色/场景/商品道具/电商证据四库先于分镜提示词建立」「多视图设定板用于设计建档、视频直出时改用拆出的洁净单人参考图」「先用 3 个关键镜头试生验证人物与商品再扩量」「商品作为破局证据而非硬广口播」。
- 不采用及原因：不采用其单一中转站 `salpx` 与 `wan3.0` 硬绑定客户端，以保持模型选择完全由 OmniMux 实时目录驱动。
- 反面样本或已知限制：`docs/comparison.md` 明确指出该项目不替代后期剪辑工具，且旧视频通道已随上游变动删除，说明强绑定单一外部 API 容易失效。

### 对标 3：gaoxu470638184/drama-commerce 与 anyhui/douyin-drama-commerce-skill

- 来源：gaoxu470638184/drama-commerce 与 anyhui/douyin-drama-commerce-skill
- 固定版本：db21bab7fdc5 与 aa91b823d88c
- 证据引用：https://github.com/gaoxu470638184/drama-commerce/blob/db21bab7fdc5/SKILL.md 与 https://github.com/gaoxu470638184/drama-commerce/blob/db21bab7fdc5/references/delivery-checklist.md 与 https://github.com/anyhui/douyin-drama-commerce-skill/blob/aa91b823d88c/references/workflows.md
- 证据等级：source-read
- 许可证核验：均为 MIT；仅吸收合规分级、成本分层与钩子验证思路，未复制文档原文或脚本。
- 借鉴点：吸收「输入/证据/假设/待核验」四级事实标注与每句卖点绑定证据编号的前置合规框架、「反精致原生感与成本分级（静态原图合成不烧视频模型）」、「交付附 2 个备选 3 秒开场钩子变体思路」。
- 不采用及原因：两仓均偏重文稿策划脚手架，缺少可视化画布编排、多模态生成前报价拦截、素材抽检及多轨时间轴成片交付。
- 反面样本或已知限制：缺少机检级别的视频/音频/商品叠层客观验收规范，无法单独闭环出片质量稳定性。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（基于现状最小改动）：扩展现有 `create-selling-video` 追加短剧章节 | 改动面最小，无需更新市场货架计数与快照测试 | 现有技能职责聚焦常规卖点短视频；强塞多角色四主体库、模式 A 后置植入、画布四列 DAG 与 Clip 叠层规则会导致入口膨胀并突破单文件职责边界，易引起误触发 | 用户仅需 15 秒常规商品展示时被强拉入四主体建档流程；或做 60 秒反转短剧时缺乏前 50% 无硬广硬门禁 | 放弃 |
| 方案 B（推荐方案）：新增独立一方内置 Skill `short-drama-selling`（薄总控 + 5 份模块化 `references/` + Schema + 零依赖校验脚本） | 与现有 38 个货架技能职责清晰互斥；原生适配 `omnimux-workflow`（`.htable`、DAG、`dry_run` 报价、3 镜试生）与 `omnimux-clip`（真实原图叠层、双版本导出）；新增题材与模型无需改写主干 | 需同步注册市场目录、重算精选快照并更新 11 个既有计数测试文件及 `bundle.lock.json` | 当用户仅需纯剧本/策划方案，或当前账号目录暂无可用视频线路时，必须显式走「剧本 + 画布分镜表」降级交付，不得阻塞于生片阶段 | 采用 |
| 方案 C（重插件方案）：新建独立插件 `omnimux-short-drama` 与专属前端页面 | 可定制专用短剧表单界面与状态存储 | 与 `omnimux-workflow`、`omnimux-assets`、`omnimux-products`、`omnimux-clip` 形成平行入口，违反单一调用面原则，维护成本显著高于收益 | 当画布节点协议或网关模型目录演进时，专属插件需维护双份适配逻辑 | 放弃 |

### 证伪条件与最小验证

- 推翻条件：① 任意测试商品在「Schema 规划 -> 校验脚本 -> 画布 `.htable` 与四列 DAG 节点编排 -> Clip 叠层装配」路径中因缺少已注册工具而被迫引入外置第三方执行器；② `SKILL.md` 超过 `140` 行或 `11,000` 字节或 `verify:skills` 任一门禁失败；③ `validate_drama_selling_plan.mjs` 在双向证伪测试中漏检任一负向缺陷或误杀合法否定语境。
- 最小实验：先落地 Schema、`validate_drama_selling_plan.mjs` 与双向证伪测试覆盖模式 A/B 正向与 8 类负向故障样本，再完成 5 份参考文档与市场目录注册，实跑 `verify:skills`、`generate-featured-skills.mjs --check`、`omnimux-market` / `omnimux-inspiration` 单测与 `workspace-check.mjs --check`。
- 原创与许可证声明：本规格与 `short-drama-selling` 全部内容（文档、题材原型、Schema、校验脚本、测试夹具）均为 OmniMux 原创实现，许可证为 `MIT`，未复制任何第三方仓库代码、文案、提示词模板或媒体资产；公开仓内不含任何本机路径、用户名、明文密钥或外部厂商私有契约。

## 旧标准变更

因新增一方官方货架技能 `sk-omx-short-drama-selling`（官方货架技能总数由 `38` 增至 `39`，探索更多由 `28` 增至 `29`，热门精选 `5` 与新品上市 `5` 保持守恒，`scene-video` 官方成员由 `5` 增至 `6`），同步更新以下既有测试中的目录计数断言与说明注释（每条声明格式严格对齐 `verify-test-standard-declarations.mjs`）：

- `plugins/plugins/omnimux-inspiration/src/explore/skills/skills-tab.test.js` :: `featured-skills-data: 快照文件格式与约束`
  原断言：`snapshot.skills.length === 38`。理由：新增一方货架技能 `sk-omx-short-drama-selling` 并重算精选快照。新期望：`snapshot.skills.length === 39`，其余格式与 6 场景分类约束不变。
- `plugins/plugins/omnimux-inspiration/tests/e2e/creatify-skills-library-refactor.e2e.test.mjs` :: `默认呈现全部技能，置顶热门精选(3)、新品上市(6)与探索更多(103)分区`
  原断言：`exploreCards.length === 28`（5+5+28=38）。理由：新增技能落入「探索更多」分区，热门与新品保持 5+5 守恒。新期望：`exploreCards.length === 29`（5+5+29=39）。
- `plugins/plugins/omnimux-market/src/client/skill-recommendations.test.js` :: `shipped configuration covers every recommended skill and validates clean`
  原断言：`config.featuredSkills.length === 38`。理由：`skill-recommendations.json` 纳入 `sk-omx-short-drama-selling`。新期望：`config.featuredSkills.length === 39`，且首页精选仍为其子集。
- `plugins/plugins/omnimux-market/src/client/skill-scenario.test.js` :: `场景 taxonomy：6 个垂直场景，每个都有成员，36 个技能无未映射孤儿`
  原断言：`counts.total === 38`。理由：新增官方技能归属 `scene-video`。新期望：`counts.total === 39`，6 个场景均无未映射孤儿。
- `plugins/plugins/omnimux-market/src/client/skill-scenario.test.js` :: `场景分类栏：全部 + 6 个垂直场景，数量为真实目录计数`
  原断言：`categories[0].count === 38`。理由：「全部」分类计数来自真实目录。新期望：`categories[0].count === 39`。
- `plugins/plugins/omnimux-market/tests/e2e/market-creatify-cards.spec.js` :: `buildWorkshopCategories() 返回 6 个垂直场景分类，默认全部`
  原断言：`cats[0].count === 38`。理由：工坊分类汇总包含新增官方技能。新期望：`cats[0].count === 39`。
- `plugins/plugins/omnimux-market/tests/e2e/market-hot-picks-new-arrivals-5.spec.js` :: `E2E-3 新品上市专区严格限制为 5 个技能且不与热门精选重叠，总数严格守恒 36`
  原断言：`items.length === 38` 且探索更多剩余数 `28`。理由：官方技能总数增至 39，热门 5 与新品 5 不变。新期望：`items.length === 39` 且探索更多剩余数 `29`。
- `plugins/plugins/omnimux-market/tests/e2e/sealeap-external-skills.spec.js` :: `广场「全部」视图严格守恒 36 项，零外部技能泄露；单场景官方置顶在先`
  原断言：`totalInAll.size === 38`。理由：广场「全部」视图新增 `sk-omx-short-drama-selling`，零外部技能泄露约束不变。新期望：`totalInAll.size === 39`。
- `plugins/plugins/omnimux/tests/e2e/debrand-skills-library.e2e.test.mjs` :: `验证全量快照与目录中零品牌残留，author均为Official且tags无原厂词汇`
  原断言：`snapshot.skills.length === 38` 与 `activeSkills.length === 38`。理由：新增一方原创 MIT 技能纳入快照与激活目录。新期望：`snapshot.skills.length === 39` 与 `activeSkills.length === 39`，去品牌化与归属校验不变。
- `plugins/scripts/generate-featured-skills.test.mjs` :: `GEN-04：真实目录生成的快照仍是 36 条精选 / 6 个场景分类，且与磁盘快照逐字节一致`
  原断言：`snapshot.skills.length === 38`。理由：从真实目录重算的精选快照增加 1 项。新期望：`snapshot.skills.length === 39`，与磁盘快照逐字节一致。
- `plugins/scripts/verify-skill-bilingual.test.mjs` :: `GATE-01：市场目录 36/36 官方货架技能双语齐备（门禁验收证据）`
  原断言：`checked === 38`、`passed === 38` 且格式输出匹配 `/38\/38/`。理由：新增技能双语字段齐全并纳入双语门禁。新期望：`checked === 39`、`passed === 39` 且输出匹配 `/39\/39/`。
- `plugins/scripts/verify-skill-bilingual.test.mjs` :: `GATE-03（故障注入）：缺失字段被定位到 id 与字段名，且不通过`
  原断言：`report.checked === 38`。理由：真实目录总技能数增加 1 项。新期望：`report.checked === 39`，故障注入定位行为不变。
- `plugins/scripts/verify-skill-bilingual.test.mjs` :: `GATE-06：CLI 端到端——正常目录 exit 0，故障目录 exit 1 且不空转`
  原断言：输出匹配 `/38\/38/`，`report.checked === 38`、`report.passed === 38`。理由：CLI 扫描真实目录总技能数增加 1 项。新期望：输出匹配 `/39\/39/`，`report.checked === 39`、`report.passed === 39`。

其余两处非受阻同步变更：`plugins/plugins/omnimux-market/src/client/skill-plaza.js` 注释更新为 `39` / `29`；`plugins/plugins/omnimux-market/tests/e2e/social-media-external-skills.spec.js` 中 `scene-video` 的 `officialCount` 由 `5` 更新为 `6`。

- `plugins/plugins/omnimux-market/tests/e2e/short-drama-selling-skill.spec.js` :: `short-drama-selling: 货架注册、推荐清单、精选快照与 create-selling-video 分工一致`
  原断言：`item.isHot === false`。理由：按运营配置将 `sk-omx-short-drama-selling` 提升为热门精选并取消 `sk-omx-reverse-video-prompt` 的热门精选，热门精选维持 5 款守恒。新期望：`sk-omx-short-drama-selling` 为 `isHot === true`、`badge === 'HOT'` 且含「热门精选」标签，`sk-omx-reverse-video-prompt` 为 `isHot === false`、`badge === ''` 且不含「热门精选」标签。

## 回归验证

### PR 评审补交触发的 skill-plaza 注释行改动

- 输入范围：PR #1104 内唯一命中产品源码路径的文件 `plugins/plugins/omnimux-market/src/client/skill-plaza.js`（仅第 336 行注释计数 `38/28 -> 39/29`，无可执行代码变更），以及评审整改提交 `ffff0ddcc731` 对 `plugins/plugins/omnimux-market/catalog/skills/short-drama-selling/scripts/validate_drama_selling_plan.mjs` 与目录计数测试的完善。
- 性质：`skill-plaza.js` 仅同步说明注释，不改变任何运行时逻辑；`short-drama-selling` 校验脚本的 8 类门禁与否定语境边界由 `plugins/plugins/omnimux-market/tests/e2e/short-drama-selling-skill.spec.js` 全量覆盖，货架 39 款守恒由 `plugins/plugins/omnimux-market/tests/e2e/market-hot-picks-new-arrivals-5.spec.js` 等测试覆盖。
- 覆盖边界：本 PR 为新增一方内置技能的 `feat` 变更而非缺陷修复；`skill-plaza.js` 无可执行逻辑变更，不存在可构造撤回后断言失败的源码回归用例，替代验收为上述双语、目录守恒与校验脚本双向测试全绿。

## 无回归测试声明

### PR 评审补交触发的 skill-plaza 注释行改动

本 PR 为 `feat(market): add built-in short-drama-selling skill` 新增功能变更，仅因评审整改提交 `ffff0ddcc731` 使用了 `fix(market):` 前缀且主提交曾更新 `plugins/plugins/omnimux-market/src/client/skill-plaza.js` 单行注释（`38/28 -> 39/29`）而触发一坑一测试门禁。该源码文件零运行时逻辑改动，无法构造撤回后失败的源码回归；评审整改实际修改的校验脚本与计数断言已由 `plugins/plugins/omnimux-market/tests/e2e/short-drama-selling-skill.spec.js` 与 `plugins/plugins/omnimux-inspiration/tests/e2e/creatify-skills-library-refactor.e2e.test.mjs` 完整覆盖。
