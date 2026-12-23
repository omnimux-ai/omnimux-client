---
name: viral-slideshow-replicate
description: 爆款图文深度拆解、模板逆向参数化与跨品类多页裂变生成；支持逐页产品露出隔离（仅首尾、全露、不露或自定义）、跨品类冲突词清洗、生图前脚本强校验与多平台发帖文案生成。
---

# 爆款图文裂变

把已验证的爆款多页社媒图文拆解为可复用骨架，在保留原始“真实手机感、叙事弧线、叠字排版与证据节奏”的前提下，安全迁移到任意目标商品并批量生成多套图文变体与发帖文案。

## 1. 适用边界与技能分工

动手前先确认用户意图，避免误用同系列技能：

| 技能 | 核心定位 | 输入与典型场景 |
| --- | --- | --- |
| `viral-slideshow-replicate`（本技能） | **爆款图文裂变 / 跨品模板批量化** | 有爆款参考笔记或跨品类灵感，需要抽象参数化模板、逐页控制产品露出/隐藏、隔离源主题冲突词并批产多变体图文与平台文案 |
| `replicate-carousel`（电商轮播复刻） | 单品固定电商轮播复刻 | 为单个明确电商商品 1:1 复刻既有轮播视觉布局并打包 ZIP 交付 |
| `shoppable-carousel`（制作商品轮播图） | 原创商品轮播设计 | 无参考爆款图文，直接从目标商品资料从零策划电商轮播图 |

---

## 2. 随附资产（按阶段按需读取）

不要凭记忆复述提示词原文，进入对应阶段时直接读取以下文件：

| 文件 | 用途 |
| --- | --- |
| `references/kernel-methodology.md` | 跨宿主共享内核：多页图文层级、叙事弧线、平台差异与复刻隔离规范 |
| `references/01-source-deconstruction-prompts.md` | Phase 1：全局叙事、四维度拆解、复刻 JSON、文本取证与生图规划提示词 |
| `references/02-template-reverse-prompts.md` | Phase 2：图文内容逆向模板与帖子描述逆向模板（`{{placeholder}}` 参数化） |
| `references/03-replication-planner-prompt.md` | Phase 3：统一跨品复刻规划系统提示词、数据结构规范与 7 角色叠字文案策略 |
| `references/04-image-prompt-builder.md` | Phase 4：逐页产品参考图决策、隐藏页上下文剥离与 10 段式生图 Prompt 组装 |
| `references/05-caption-and-copy-prompts.md` | Phase 5：冲突主题重写、批量变体 JSON 生成与 TikTok / 小红书 / Instagram 文案 |
| `templates/replication-plan.schema.json` | 计划文件 `replication-plan.json` 的标准结构约束 |
| `scripts/validate_replication_plan.mjs` | 零依赖 CLI 预检门禁：生图前强制拦截政策飘移、产品泄露与冲突词残留 |

---

## 3. OmniMux 工具映射规范

所有外部能力严格调用 OmniMux 已注册工具，禁止臆造旧工具名：

| 阶段 | 已注册工具 | 用途与关键参数约束 |
| --- | --- | --- |
| 灵感与素材采集 | `inspiration_search`, `inspiration_get`, `inspiration_rival_post`, `inspiration_create`, `inspiration_update` | 检索并读取参考爆款图文原图、原始标题及正文标签 |
| 商品与参考图真源 | `products_list`, `products_search`, `products_get`, `products_read_media` | 获取目标商品名称、品牌、卖点、禁用声明（claim boundaries）及真实商品图路径 |
| 素材库复用/入库 | `assets_list`, `assets_search`, `assets_get`, `assets_create` | 查找可复用底图/参考素材，或在验收后保存成品图文 |
| 单页生图 | `omnimux_image_submit` | 必填 `prompt`, `dest`，按模板传 `aspectRatio`（模型含多个 op 时传对应 `operation`）；`allowProduct === true` 时 `references` 传 `[{ type: "image", role: "reference", pathOrUrl: "<商品参考图>" }]`（需显式槽位时可加 `targetSlot: "reference_image"`），并在 `prompt` 正文用 `@图片1` 指代该图；`allowProduct === false` 时 `references` 必须为空数组 `[]` |
| 画布批产（可选） | `workflow_create`, `workflow_node_add`, `workflow_node_update`, `workflow_connect`, `workflow_run`, `workflow_snapshot` | 需要把多页批量编排到工作流画布执行时使用 |
| 交付预览与发帖 | `display_file`, `omnimux_publish_create` | `display_file` 展示成图供人工与视觉质检；调用 `omnimux_publish_create` 前必须获得用户明确确认 |

---

## 4. 两阶段端到端执行流

### Stage A：拆解、模板抽象与方案确认（Phase 1 至 Phase 3）

1. **采集输入真源**：读取用户提供的参考图文（或通过 `inspiration_get` / `inspiration_rival_post` 获取），并用 `products_get` / `products_read_media` 读取目标商品及商品参考图。缺商品或无参考素材时先澄清或补齐。
2. **源爆款五维度深拆解**：按 `references/01-source-deconstruction-prompts.md` 提取逐页 `visible_text`、`viral_soul`、构图、字体 DNA、产品/道具拆分（`marketing_product` vs `props`）及反广告负向词，沉淀需要彻底清理的 `sourceConflictTerms`（如原爆款所属的冲突人群、禁用功效或无关标签）。
3. **逆向抽象通用模板**：按 `references/02-template-reverse-prompts.md` 将具体实体全部参数化为 `{{placeholder}}`，对齐 `templates/replication-plan.schema.json`，明确页数、画幅比例与每页标准角色（`hook`、`pain_point`、`solution`、`proof`、`cta`、`transition`、`summary`）。
4. **跨品规划与露出策略锁定**：按 `references/03-replication-planner-prompt.md` 生成各变体每页文案与基础画面意图，并确定：
   - **生图模式（`imageSourceMode`）**：`ai`（全页重绘 10 段式 Prompt）或 `smart`（优先复用底图结构，仅重绘或产品置换页调生图）。
   - **产品露出策略（`exposurePolicy`）**：`first_last`（默认，仅首尾页露出产品，其余归于痛点/日常共鸣）、`all`（全页带货）、`none`（纯情绪/干货无产品露出）、`custom`（指定 `customAllowedPages`）。
5. **【用户确认门控 User Gate #1】**：在产生生图消耗前，向用户简明呈现：**模板页数与画幅 / `imageSourceMode` / `exposurePolicy` 与逐页 `allowProduct` / 待隔离冲突词 / 各变体每页叠字文案与标题摘要**，等待确认。若用户在首轮指令中已明确写明「直接生成」或等价免确认指令，跳过暂停并直接进入 Stage B。

### Stage B：Prompt 组装、脚本硬校验、出图与质检交付（Phase 4 至 Phase 5）

6. **组装 10 段式生图 Prompt**：严格按 `references/04-image-prompt-builder.md` 拼装 `variants[].pages[].imagePrompt`：
   - **隐藏页（`allowProduct === false`）铁律**：文案、Headline、Body 与正面 Prompt **严禁正面提及**目标商品名、品牌名、成分名、包装形式（pouch/bottle/box/jar/label/logo）或 `@图片1`；仅在 `NEGATIVE PROMPT / DO NOT GENERATE:` 区块声明禁止生成任何商品与包装；`references` 必须为空数组 `[]`。
   - **露出页（`allowProduct === true`）铁律**：必须绑定至少 1 张真实商品参考图并在 `imagePrompt` 显式使用 `@图片1` 保持真实包装形态，禁止泛化为通用瓶罐。
   - **反广告化约束**：每页必须保留 `NEGATIVE PROMPT / DO NOT GENERATE:` 尾注，显式排斥 `polished advertisement`、`clean ad`、`stock photo`、`clinic brochure`、`vector infographic`、`studio product shot`。
7. **落盘计划并执行强制生图前门禁（Pre-Gen CLI Gate）**：把完整计划保存为 `<work_dir>/replication-plan.json`，然后**必须先执行校验脚本**（返回码非 `0` 绝对禁止调用 `omnimux_image_submit`）：
   ```bash
   node <skill_dir>/scripts/validate_replication_plan.mjs --plan <work_dir>/replication-plan.json
   ```
   若返回非 `0`，按报错码（如 `product-policy-mismatch`、`hidden-page-product-leak`、`hidden-page-packaging-leak`、`source-topic-conflict-leak`、`unresolved-placeholder`）定点修订 JSON 后重跑至退出码 `0`。
8. **调用生图并执行视觉质检**：逐页按 `allowProduct` 分流调用 `omnimux_image_submit`（`smart` 模式下纯换字页可按规划复用底图；若需批量可视化编排可辅以 `workflow_create` + `workflow_run`）。成图后读取图片并用 `display_file` 展示，逐项核查：
   - 图内叠字完整、清晰、无乱码或边缘裁切；
   - `allowProduct === false` 页画面中未意外出现商品包装或品牌字样；
   - `allowProduct === true` 页与参考商品外观一致。不达标即局部修正 Prompt 后重绘。
9. **生成多平台文案与最终交付**：按 `references/05-caption-and-copy-prompts.md` 产出对齐 `targetPlatform`（TikTok / 小红书 / Instagram / other）的 `title`、`caption` 与 `hashtags` 并去重多变体表达。通过 `assets_create` 按需将成品图入库；如需创建发布任务，**必须另获用户明确同意后**才可调用 `omnimux_publish_create`。

---

## 5. 反模式红线

- **严禁静默绕过校验脚本**：禁止未经 `validate_replication_plan.mjs` 返回 `0` 直接提交批量生图。
- **严禁隐藏页正说包装或偷偷传参考图**：`allowProduct === false` 页传商品图会导致生图模型强制把包装绘入痛点生活场景，直接毁掉原生反广告感。
- **严禁保留源图冲突主题或未替换占位符**：如将母婴/特定病症模板复刻到日常营养/男女性精力产品时，必须在 `sourceConflictTerms` 彻底清洗原敏感词、无关人群标签与 `{{...}}` 占位符。
- **严禁未经授权调用发帖写入**：`omnimux_publish_create` 仅在用户明确指令发布或存草稿时执行。
