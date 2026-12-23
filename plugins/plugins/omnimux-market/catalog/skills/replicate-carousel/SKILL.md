---
name: replicate-carousel
description: 基于参考图片、视频截图或商品案例，拆解视觉结构并为新商品生成原创电商图文轮播方案。
---

# 电商轮播复刻

## 1. 目标与同族分工

> 同族分工：本技能聚焦单品 1:1 固定轮播复刻与打包；跨品类模板参数化与批量裂变见 `viral-slideshow-replicate`。

借鉴参考案例的图片数量、页面顺序、Hook 类型、信息层级、构图关系、场景氛围、卖点顺序与文案节奏，同时严格剥离原图、原模特、品牌资产、完整原文案与受保护识别元素：

| 技能 | 核心定位 | 典型输入与场景 |
| --- | --- | --- |
| `replicate-carousel`（本技能） | **单品固定电商轮播复刻** | 为单一明确商品 1:1 复刻既有电商轮播结构并打包 ZIP 交付 |
| `viral-slideshow-replicate` | 跨品类爆款图文裂变 | 需抽象参数化模板、逐页隔离露出并批产多变体社媒文案 |
| `shoppable-carousel` | 原创商品轮播设计 | 无参考案例，从商品实拍与卖点从零策划轮播图 |

## 2. 随附资产（按阶段按需读取）

| 文件 | 何时读取 |
| --- | --- |
| `references/page-workbook.md` | 逐页拆解、商品迁移与生成检查；同一页号贯穿全流程 |
| `references/templates-and-packaging.md` | 单页方案字段模板、三份清单格式与文件命名规范 |
| `references/qa-checklist.md` | 交付前五维度质量检查清单与完整流转逻辑 |
| `templates/reference-manifest.json`, `templates/page-plan.json`, `templates/generation-manifest.json`, `templates/delivery-manifest.json` | 参考、方案、生成与交付四阶段 JSON 结构模板 |
| `scripts/validate_carousel_replication.mjs` | 生图前零依赖预检门禁：校验参考映射、防缺失伪装复刻与品牌隔离 |
| `scripts/package_replicated_carousel.py` | 按序命名通过检查的成图并打包 ZIP（`--manifest` / `--output-dir` / `--zip`） |

## 3. OmniMux 工具映射

| 阶段 | 已注册工具 | 用途约束 |
| --- | --- | --- |
| 参考与商品真源 | `inspiration_get`, `products_get`, `products_read_media`, `assets_list`, `assets_get` | 区分商品实拍图与参考排版图，严禁混淆 |
| 生图与批产编排 | `omnimux_image_submit`, `workflow_create`, `workflow_node_add`, `workflow_connect`, `workflow_run` | 逐页独立任务；付费生成前须获确认 |
| 质检与入库 | `display_file`, `assets_create` | `display_file` 逐页对照原参考与商品保真度 |

## 4. 商品信息三分类铁律

- **图片直接可见**：颜色、外轮廓、图案、按钮、拉链、包装外观、可见文字；
- **用户或可靠资料确认**：材质、尺寸、容量、功能、配件、使用方式、适用人群；
- **未知信息（禁止推断或写入画面）**：内部结构、隐藏功能、防水等级、具体成分、精确尺寸、赠品、检测结果、销量、评价、折扣或医疗功效结论。

## 5. 八步标准复刻流程

1. **收集并确认参考素材**：登记参考数量、顺序、重复与缺失页；未取得对应参考时不得声称「复刻」，用户同意后方可标记为延展页（`is_extension: true`）。
2. **逐页读取参考图**：拆解每页可见文字、主体、动作、景别、机位、构图、光线、文案位置与销售作用（见 `references/page-workbook.md`）。
3. **区分商品信息来源**：建立直接可见、用户确认与未知三份事实表。
4. **建立参考结构映射**：逐页明确参考作用、保留的表现方式与新商品替换内容。
5. **制定逐页方案并运行预检门禁**：对齐 `templates/page-plan.json` 与 `references/templates-and-packaging.md` 写出方案后，必须执行：
   ```bash
   node <skill_dir>/scripts/validate_carousel_replication.mjs --plan <work_dir>/page-plan.json
   ```
6. **生成前检查**：核对商品图与参考图角色未混淆、无未替换占位符与原案例品牌残余。
7. **图片生成与保真检查**：确认审批后逐页调用 `omnimux_image_submit`，成图后经 `display_file` 逐页核查商品外观、构图与参考对应关系。
8. **质检、命名与打包交付**：核对 `references/qa-checklist.md`，按需调用 `package_replicated_carousel.py` 打包 ZIP 交付。

## 6. 硬禁止

- 严禁未运行 `validate_carousel_replication.mjs` 返回 `0` 即发起批量生图。
- 严禁把缺失参考页伪装成严格复刻，或复制原参考图的商品、模特、品牌 Logo 与完整原文案。
- 严禁把未经确认的销量、评价、折扣、配件或医疗功效带入新图。
