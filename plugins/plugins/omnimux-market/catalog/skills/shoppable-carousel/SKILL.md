---
name: shoppable-carousel
description: 根据商品图片与已确认的商品信息规划电商商品轮播图，输出逐页方案与可执行的生图提示词。适用于 TikTok Shop 商品轮播图、电商详情页配图、商品卖点展示图。不适用于完整 A+ 详情页长图、视频脚本分镜或纯品牌海报。
---

# Shoppable Carousel 通用商品轮播图工作流

## 1. 适用边界与同族分工

动手前先确认需求归属，不适用于完整 A+ 长图、视频脚本分镜、纯品牌海报或无商品参考的虚构商品：

| 技能 | 定位 | 典型输入 |
| --- | --- | --- |
| `shoppable-carousel`（本技能） | 原创电商轮播设计 | 有商品实拍与卖点，无参考爆款，从零策划逐页轮播与提示词 |
| `replicate-carousel` | 单品固定电商轮播复刻 | 有参考电商图组，为单个明确商品 1:1 复刻视觉结构并打包交付 |
| `viral-slideshow-replicate` | 跨品类爆款图文裂变 | 有社媒爆款笔记，需参数化模板、逐页隔离露出并批产多变体文案 |

## 2. 随附资产（按阶段按需读取）

不要凭记忆复述细节，进入对应阶段时直接读取以下文件：

| 文件 | 何时读取 |
| --- | --- |
| `references/playbook-index.md` | 选方案前先看方案库索引 |
| `references/categories/{beauty,fashion,home}.md` | 商品属于美妆个护、服饰配饰或家居生活时，读对应品类方案 |
| `references/common-rules.md` | 每次规划都要遵守的通用规则 |
| `references/cross-category.md` | 商品跨多个品类、需要统一性约束时 |
| `references/planning-and-copy.md` | 选方案、拆分图片类型/销售作用与检查风险文案替换 |
| `references/prompt-and-qa.md` | 生成图片提示词组装、逐页商品保真与画面检查 |
| `references/packaging-and-delivery.md` | 单图与 ZIP 规范命名、打包前校验与交付格式 |
| `templates/carousel-plan-template.md`, `templates/prompt-template.md`, `templates/delivery-checklist.md` | 逐页方案、生图提示词与交付自检模板 |
| `schemas/carousel-plan.json`, `schemas/product-observation.json`, `schemas/image-prompt.json`, `schemas/delivery-manifest.json` | 结构化产物 JSON Schema 契约 |
| `examples/generic-example.md` | 需要完整端到端示例参考时 |
| `scripts/validate_carousel_plan.mjs` | 生图前零依赖预检脚本 |

## 3. OmniMux 工具映射

| 阶段 | 已注册工具 | 用途约束 |
| --- | --- | --- |
| 商品与资产读取 | `products_list`, `products_search`, `products_get`, `products_read_media`, `assets_list`, `assets_get` | 核对真实商品外观、卖点与可用视觉参考 |
| 图片生成与编排 | `omnimux_image_submit`, `workflow_create`, `workflow_node_add`, `workflow_connect`, `workflow_run` | 每页独立生成任务并绑定参考图；付费生成前须获确认 |
| 质检与归档 | `display_file`, `assets_create` | `display_file` 展示成图逐页复检；验收后按需入库 |

## 4. 三级信息分级与商品保真铁律

先查看全部商品图并识别主体、颜色、形状、数量、可见文字及道具边界，再将信息严格分为三类：

- **直接可见**：图片中直接确认的颜色、形状、材质、包装文字、数量、按钮/扣件/图案与人物姿态；
- **用户确认**：用户明确给出的尺寸、成分、材质名称、功能、适配型号、套装内容、颜色名称与使用方法；
- **未知（严禁写入画面）**：未展示的背面/内部结构、未提供的尺寸/包装数量、未确认的功效或兼容性。

## 5. 五步执行流

1. **商品盘点**：读取实拍图与 `products_get` 资料，建立保真清单（必须保持 vs 不得擅自增加）。
2. **选方案与写规划**：按 `references/playbook-index.md` 与 `references/planning-and-copy.md` 规划每页，确保 `image_type` 与 `sales_role` 明确分离，不机械套用固定套路。
3. **落盘预检门禁**：将方案保存为对齐 `schemas/carousel-plan.json` 的 JSON 并执行预检，退出码非 `0` 不得进入生图：
   ```bash
   node <skill_dir>/scripts/validate_carousel_plan.mjs --plan <work_dir>/carousel-plan.json
   ```
4. **独立生图与逐页质检**：按 `references/prompt-and-qa.md` 组装独立提示词，经确认后逐页调用 `omnimux_image_submit`；成图后使用 `display_file` 逐页核查商品与文字完整性。
5. **命名、打包与交付**：按 `references/packaging-and-delivery.md` 执行命名、交付前校验或 ZIP 交付。

## 6. 反模式红线

- 严禁未经 `validate_carousel_plan.mjs` 校验通过直接批量生图。
- 严禁把未展示的配件、功效、认证或赠品写进提示词或图内文案。
- 严禁将 `image_type`（画面内容）与 `sales_role`（销售作用）混填同一概念，或用失败/其他页面替代未通过检查的页面。
