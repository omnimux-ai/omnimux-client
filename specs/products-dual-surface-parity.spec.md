# omnimux-products 双面工具对齐与防上下文膨胀改造

关联工单：#1665

## 目标与范围

基于项目级「双面同源交付 + 按需领域加载 + 动作聚合 + 列表瘦身」规范，一次性关闭 `omnimux-products` 单插件全部 7 项排查缺口（保留既有回收站 `trash.js`、`moveProductToTrash`、`getRaw`、`restoreRecord` 语义不变）：

1. **新增惰性工具 `products_import_from_link`**：复用 `createHubSeams` + `importProductFromUrl` + `captureSiteScreenshots` + `persistProductImages` + 共享 `draftMedia` 登记表，支持 `mode: "draft" | "create" | "update"`（默认 `"draft"`，先返回解析草稿与已落盘首屏/商品图供核对校正），`update` 模式省略 `url` 时自动沿用已存 `link` 重试 `import_failed` 记录并恢复 `active`；同时支持 `merge_strategy: "fill_empty" | "overwrite"` 与 `overrides`。清零 `omnimux-products` 在 `plugin-route-tool-parity.json` 的 3 条存量 `legacy-ratchet`。
2. **`brand_strategy` 校验与局部合并**：`src/brand-strategy.js` 新增 `BRAND_STRATEGY_MODULE_KEYS`、`assertKnownBrandStrategyKeys`、`mergeBrandStrategy`、`summarizeBrandStrategy`（保持 `normalizeBrandStrategy` 既有宽容解析兼容不变）；工具边界遇未知顶层模块键抛 `brand-strategy-invalid` 并列出全部 6 个合法键名；`products_update` 支持 `brand_strategy_mode: "merge" | "replace"`（默认 `"merge"`）。
3. **统一虚拟引用读写**：`src/library.js` 抽出 `findProductIndex` 统一 `normalizeProductLookupKey`，使 `get` / `getRaw` / `update` / `remove` 均一致支持 `@产品/<名称>`、`@product/<id>`、handle 与 id。
4. **列表筛选与防膨胀瘦身**：`library.list()` 支持校验后的 `kind` 与 `status` 过滤；新增 `toolListViewOf(view)` 用 `has_brand_strategy` + `brand_strategy_modules` 替代列表项里的完整 `brand_strategy` 大对象（HTTP `/state` 与 `productsLibrary.list()` 继续保留 `listViewOf` 兼容 UI）。
5. **增量素材管理与独立换封面**：`products_update` 支持 `add_media` / `remove_media_ids`（与整表 `media` 互斥，更新成功后清理被移除的托管副本）与独立 `cover_media_id` / `cover_index` 校验切换（越界或不存在直接报错并提示可用 ID）。
6. **断链素材诊断**：`viewOf` 暴露脱敏 `missing_media: [{ id, original_name }]`（不泄露 `real_path`），供 `products_get` 诊断。
7. **提示词与按需域同步**：更新 `PRODUCTS_PROMPT`、`dsh.manifest.json`、`omnimux/src/tools/domains.js`、`omnimux-market/src/expert-tool-domains.ts`、`plugin-agent-tools-inventory.md`、`plugin-route-tool-parity.json`、`README.md` 与 `budget-baseline.json`。

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：contract
- 决策边界：在不破坏既有 HTTP `/omnimux/products/*` 界面契约与回收站语义的前提下，确定 `omnimux-products` Agent 工具契约扩展（新增 `products_import_from_link`、增强 `products_list`/`search`/`create`/`update`、列表摘要瘦身与品牌战略局部合并）。

### 对标 1：deepseek-ai/deepseek-harness

- 来源：deepseek-ai/deepseek-harness
- 固定版本：a27af8b2726eccfcbdbffc1c79b5100248bb81bc
- 证据引用：app/deepseek-harness/packages/core/tools/README.md、app/deepseek-harness/docs/core-guidelines/prompt.md
- 证据等级：source-read
- 许可证核验：MIT（仅阅读仓内只读子模块源码与规范核对 Schema 子集和提示词 P.1 准则，未复制或修改上游源码）
- 借鉴点：严格遵守 DSH JSON Schema 支持子集（不使用 `minimum`/`maximum`/`minLength`/`maxLength`/`format`/`anyOf`/`allOf`/`type: [...]`），返回无损 JSON（无 `undefined` 与数组稀疏空洞），将参数语义收口在工具描述内。
- 不采用及原因：不在插件侧自建并行工具注册或跳过 `ctx.tools` 执行管道；统一走 `ctx.tools.register` 并由 `omnimux` 按需域协调器通过 `tools.restrict({ deny })` 隐藏。
- 反面样本或已知限制：DSH Schema 不校验数值范围与最小长度，故 `cover_index`、枚举、URL 与未知 `brand_strategy` 键均须在 `execute()` 内做显式校验并返回可读错误。

### 对标 2：omnimux-ai/omnimux-client

- 来源：omnimux-ai/omnimux-client
- 固定版本：27144eafde4c10d998ce106e3ce21dc4d161f5b9
- 证据引用：plugins/plugins/omnimux-products/src/http-routes.js、plugins/plugins/omnimux-products/src/link-importer.js、plugins/plugins/omnimux/src/tools/domains.js、plugins/scripts/agent-tools-suite/budget.mjs
- 证据等级：source-read
- 许可证核验：AGPL-3.0（复用仓内既有导入管线、共享接缝与预算门禁，全部新增代码为原创实现）
- 借鉴点：直接复用 `createHubSeams` + `importProductFromUrl` + `captureSiteScreenshots` + `persistProductImages` + 共享 `draftMedia` 登记表作为唯一事实来源，并将链接导入/建档/更新/失败重试聚合成单一惰性工具 `products_import_from_link`（沿用 `omnimux-clip` 的高内聚动作聚合模式），守住单工具 `<= 2000` 字符与冷启动 0 字符预算。
- 不采用及原因：不拆分为 `products_parse_url` + `products_retry_import` + `products_add_media` + `products_set_cover` 等多个碎工具，避免工具列表膨胀与跨步误选；不修改 `listViewOf` 以免破坏 UI `/state` 接口兼容性。
- 反面样本或已知限制：离线或无 `headlessSkill` / 浏览器环境时，`importProductFromUrl` 会按既有设计显式降级到启发式提取并携带 `analysis.reason` 与 `screenshots.reason`，不会伪造就绪状态。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（现状/基线：保持 7 个基础 CRUD 工具，解析与重试仅留界面） | 无新增工具或 Schema 改动 | 智能体无法触发原生解析与双端首屏截图，易漏填战略模块、误覆写素材或列表倾倒大对象 | 粘贴官网链接要求建档时无法调用自动解析与首屏捕获 | 放弃 |
| 方案 B（一按钮一工具拆分 5+ 新工具） | 单工具参数极简 | 激活 `products` 域后工具数飙升，描述相似度高且增加选型错误率 | `test:agent-tools --budget` 易触发增长上限与重复工具告警 | 放弃 |
| 方案 C（选定方案：仅新增 1 个聚合惰性工具 `products_import_from_link` 默认 `draft` + 增强现有工具 + `toolListViewOf` 瘦身） | 工具总数仅 7→8，冷启动 0 字符，完整覆盖链接解析/重试/局部合并/增量素材/断链诊断，并清零产品库路由棘轮 | `products_update` 与 `products_import_from_link` 须精炼参数描述以控制单工具 `<= 2000` 字符 | 若 `overrides` 含非法 `brand_strategy` 或媒体路径，须在落库前校验报错避免脏写或孤儿副本 | 采用 |

### 证伪条件与最小验证

- 推翻条件：任一 `omnimux-products` 工具超出 `2000` 字符预算或相似度 `>= 0.8`、输出包含 `undefined`、虚拟引用更新失败、未知 `brand_strategy` 键被静默丢弃、冷启动 `omni-agent` 提前暴露 `products_import_from_link`、或 `verify:tools` 仍报告 `omnimux-products` 存在 `legacy-ratchet`。
- 最小实验：运行 `omnimux-products`/`omnimux`/`omnimux-market` 单测、`verify-cross-plugin-tool-sync.test.mjs`、`verify-plugin-agent-tools.mjs`、`test-agent-tools.mjs --all --budget`、`registry:verify` 与 `prepush-check.mjs`。
- 原创与许可证声明：本 PR 全部新增源码、测试与文档均为本仓原创编写，未复制任何第三方或上游代码文本。

## 回归说明

本 PR 新增并增强产品库工具与辅助函数，保持所有既有 `tools.test.js`、`brand-strategy.test.js`、`library.test.js` 用例标题与断言不变，并在同文件新增覆盖全部 7 项改造及虚拟引用更新缺陷的回归测试；跨插件测试覆盖 `domains.js` 与 `expert-tool-domains.ts` 1:1 同步与冷启动隐藏/按需解锁。
