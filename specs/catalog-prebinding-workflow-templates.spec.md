# 模板预绑定、画布预设工作流工具、视觉候选卡衔接与检索遥测（P1/P2）

## 假设

PR #1651 落地 `omnimux_catalog_search` 与双语检索引擎后，自由对话已能检索 402 套创意模板、222 款营销预设、6,375+ 条公共素材与灵感库，但仍存在四段闭环断层：

1. **入口预绑定缺口**：用户在探索页点选模板产生的 `@materials/templates/<id>.tpl` 虚拟引用或视口 `view.extra.templateId` 未被冻结为只读上下文块（`systemPrompt.context`），Agent 仍可能重复发问或把 `.tpl` 当成普通本地文件搜索。
2. **画布内置预设与用户模板对 Agent 不可达**：`omnimux-workflow` 内置 10 套 `PRESET_WORKFLOW_MAP` 应用拓扑及 `TemplateStore` 用户保存模板仅服务前端 UI 与 HTTP 路由，Agent 无法列出、查看、一键实例化到画布、保存子图模板或安全删除；且 `TemplateStore.get`/`delete`/`save` 缺少模板 ID 路径遍历校验。
3. **视觉候选决策卡断层**：`omnimux_catalog_search` 未透出经 `sanitizePreviewUrl` 校验的 `previewUrl` / `previewAssetId`，且 `omni-agent` 预设未说明在方向确实存在分歧时优先使用 `omnimux_ask_creative_brief` 展示图文候选而非纯文本追问。
4. **检索利用缺乏可观测性**：运行期无法区分「先搜模板/预设或已预绑定模板再生成」与「跳过检索直接冷启动生成」，也缺少零命中率、详情读取率与简报确认率的零 PII 计数。

## 证伪方式

1. 在 `omnimux` 单测中验证：无预绑定模板时 `omnimux:template-prebinding` 输出严格为 0 字符（不破坏冷启动预算）；注入 `@materials/templates/<id>.tpl` 或 `view.extra.templateId` 后输出带 12 位 SHA-256 摘要的 `<omnimux-context kind="fact" name="prebound-template">` 块，截断后仍保留闭合标签并转义伪造闭合标签。
2. 在 `omnimux-workflow` 单测中验证：`workflow_templates` 完整覆盖 `list`（10 套内置 + 用户保存、中文召回、零命中 facets）、`get`（拒绝路径遍历 ID）、`instantiate`（空画布与非空画布自动偏移、`id` 与 `upstreamBindings` 重映射并返回 `slotNodes`、`create_workspace: true`）、`save`（全图与 `node_ids` 子图、少于 2 节点拒绝）与 `delete`（拒绝删内置、要求 `confirm: true`），且序列化定义字符数 `<= 1250`。
3. 在端到端单测中将真实 `searchUnifiedCatalog` 返回的 `previewUrl` / `previewAssetId` 直接传入 `mountCreativeBriefTool`，验证 `previewStatus: 'ready'` 且非安全 URL 被拦截。
4. 在 `catalog-telemetry.test.js` 中验证冷启动直接生成被计入 `skippedDiscoveryGenerations`，而先检索或已预绑定模板后再生成不计入，且调试日志载荷不包含任何查询词、提示词或文件路径。
5. 运行 `presets:build`、`presets:verify`、`build:all`、`omnimux-workflow` `typecheck` + `verify:m5`、`verify:tools`、`test-agent-tools.mjs --all --budget`、`verify-decision-research.mjs`、`verify-test-standard-declarations.mjs` 与 `prepush:check`。

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：architecture, contract, workflow
- 决策边界：跨 `omnimux`（`systemPrompt.context` 模板预绑定、虚拟引用导航、统一检索预览字段透出、零 PII 检索遥测）、`omnimux-workflow`（`TemplateStore` ID 安全加固、`workflow_templates` 工具与清单契约）、`omnimux-market`（`workflow` 域工具对齐）及 `omni-agent` 预设引导语。

### Open Design (nexu-io/open-design)

- 来源：nexu-io/open-design
- 固定版本：aab2390249f4ec90277dee0da01fb5d39ab9d695
- 证据引用：https://github.com/nexu-io/open-design/blob/aab2390249f4ec90277dee0da01fb5d39ab9d695/apps/daemon/src/plugins/example-binding.ts ; https://github.com/nexu-io/open-design/blob/aab2390249f4ec90277dee0da01fb5d39ab9d695/packages/contracts/src/prompts/od-next-strategy.ts ; https://github.com/nexu-io/open-design/blob/aab2390249f4ec90277dee0da01fb5d39ab9d695/specs/current/studio-chat-visual-discovery.md ; https://github.com/nexu-io/open-design/blob/aab2390249f4ec90277dee0da01fb5d39ab9d695/apps/daemon/src/strategies/od-next/discovery-observation.ts
- 证据等级：source-read
- 许可证核验：Apache-2.0（仅借鉴分层架构、摘要冻结、事实/指令隔离、按需确认与遥测设计思路，零代码/文案/资产复制，全部实现原创）
- 借鉴点：① 点选示例后做摘要冻结与 `fail-soft` 降级，用 `kind="fact"` 与可执行指令隔离；② 吸取 T69 线上经验，不强制在明确任务前弹通用风格问卷，仅在方向确有分歧时用图文候选确认；③ 记录发现行为与冷启动跳过比例，避免依赖主观抽查。
- 不采用及原因：不采用将完整技能包物化进项目只读目录与 SQLite 表的重方案，因 OmniMux 内置模板已有只读内存真源与 `omnimux_catalog_search({ detail_id })` 直读接口，走轻量 LRU `systemPrompt.context` 即可保住提示缓存与零磁盘负担。
- 反面样本或已知限制：T69 记录显示强制首轮风格表单跳过率高达 31% 至 42.1%，其中约 85% 为被动超时，因此本方案明确禁止强制前置选择卡。

### OpenReel Video (Augani/openreel-video)

- 来源：Augani/openreel-video
- 固定版本：ed150e8900a6b75713d4fd57418ea132e1a0a888
- 证据引用：https://github.com/Augani/openreel-video/blob/ed150e8900a6b75713d4fd57418ea132e1a0a888/packages/agent/src/lazy-tool-groups.ts
- 证据等级：source-read
- 许可证核验：MIT（仅对标懒加载域内动作聚合模式，零代码复制，全部实现原创）
- 借鉴点：在既有的 `workflow` 懒加载域内以单个动作聚合工具承载模板管理，控制首轮与激活后的 Schema 体积。
- 不采用及原因：不将 10 套内置画布拓扑全量内联进系统提示词，也不拆分成 5 个独立工具，以免挤爆 `omnimux-workflow` 的工具字符预算棘轮。
- 反面样本或已知限制：多工具拆分会带来额外描述重复与预算压力，同时增加模型选错工具的概率。

### 备选方案与权衡

| 方案 | 核心机制 | 优点 | 缺点与风险 | 结论 |
|---|---|---|---|---|
| 拆分 5 个画布模板独立工具 | 分别注册 `list`/`get`/`instantiate`/`save`/`delete` 工具 | 单工具入参最简单 | 序列化总体积逼近或突破 `omnimux-workflow` 1.1x 预算上限，且与既有 `workflow_page` 动作聚合风格不一致 | 不采用 |
| 静态系统提示词内联预绑定模板与全部画布预设 | 把模板内容直接拼进 `systemPrompt.section` | 无需动态上下文钩子 | 每次切换模板都会破坏提示缓存前缀，且冷启动上下文暴涨 | 不采用 |
| 强制首轮弹出视觉方向确认卡 | 每次创作任务先弹 `omnimux_ask_creative_brief` | 用户可看图选择 | 违背 Open Design T69 实证结论，显著拖慢明确需求与已预绑定模板任务 | 不采用 |
| `systemPrompt.context` 事实隔离预绑定 + 单工具 `workflow_templates` + 按需图文确认 + 零 PII 遥测（选定） | 仅在预绑定时输出 `<=1400` 字符只读事实块；`workflow_templates` 单工具 `<=1250` 字符；仅在分歧时走 `omnimux_ask_creative_brief`；内存态零 PII 计数 | 冷启动零膨胀、预算稳健、与现有 `TemplateStore`/`GraphMutator`/`creative-brief` 同源、可量化观测 | 需维护 `omnimux`、`omnimux-workflow` 与 `omnimux-market` 域清单及契约文档对齐 | 选定 |

### 证伪条件与最小验证

- 推翻条件：若冷启动无预绑定会话的 `omnimux:template-prebinding` 输出非空；若 `omnimux` 或 `omnimux-workflow` 超过 `budget-baseline.json` 1.1x 上限；若 `workflow_templates(action: "instantiate")` 产出的图未通过 `GraphMutator` 校验或遗漏 `upstreamBindings` 重映射；或若遥测调试日志泄露查询正文/提示词/文件路径，则方案不成立。
- 最小实验：运行覆盖预绑定、导航、画布模板工具、预览卡片衔接与遥测的定向单测 + `verify:tools` + `test-agent-tools.mjs --all --budget` + `prepush:check`。
- 原创与许可证声明：全部新增源码、测试与文档均为 OmniMux 仓内原创实现，未复制任何第三方代码、提示词原文或资产；外部仓库仅用于架构模式只读对标。

## 旧标准变更

- `plugins/plugins/omnimux-workflow/src/workflow/agent-tools.test.mjs` :: `agent seats register the fourteen tools + workflow:ops prompt section`
  - 原断言：Host 默认注册 `omnimux-workflow` 工具总数为 `14`，排除 `workflow_director` 后的排序列表（`LEGACY_AGENT_TOOL_NAMES`）不含 `workflow_templates`。
  - 必须改的理由：本次按规格在 `omnimux-workflow` 的 `workflow` 懒加载域新增 1 个动作聚合工具 `workflow_templates`（复用 10 套 `PRESET_WORKFLOW_MAP` 内置拓扑与 `TemplateStore`）。
  - 新期望证据：总数更新为 `15`，列表包含 `workflow_templates`，且与 `omnimux-workflow/dsh.manifest.json`（15 个）、`domains.js`、`expert-tool-domains.ts` 及 `plugin-agent-tools-inventory.md`（`omnimux-workflow` 15 个）通过 `verify:tools` 一致性核验。
- `plugins/plugins/omnimux-workflow/src/workflow/agent-tools.test.mjs` :: `pinned schemas: workflow_* tool names and parameter contracts remain equal`
  - 原断言：`workflow_` 前缀工具总数为 `12`，列表（`LEGACY_WORKFLOW_TOOL_NAMES`）不含 `workflow_templates`。
  - 必须改的理由：新增 `workflow_templates` 后 `workflow_` 前缀工具由 `12` 个增至 `13` 个。
  - 新期望证据：总数更新为 `13`，列表包含 `workflow_templates`，且 `templateTools.test.mjs`、`agent-tools.test.mjs` 与 `test-agent-tools.mjs --all --budget` 全部通过。
