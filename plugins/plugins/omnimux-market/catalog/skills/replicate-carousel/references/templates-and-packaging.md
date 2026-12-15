# 方案模板、清单字段与文件命名规范

本指南包含原主文档第 4 至 8 节的单页方案模板、参考/生成/交付清单格式与文件命名规范（对应 JSON 模板见 `templates/*.json`）。

## 1. 单页方案完整字段模板

每页按以下结构记录在逐页文档中（结构化 JSON 见 `templates/page-plan.json`）：

```markdown
## Page 01 — [页面作用]

### 图片类型
[例如：商品近景 / 手持展示 / 生活场景 / 细节特写]

### 销售作用
[例如：首图 Hook / 卖点证明 / 使用场景 / 收尾 CTA]

### 保留参考结构
- [构图关系 / 景别 / 文字位置 / 视觉节奏]

### 新商品替换内容
- 商品：[新商品名称或描述]
- 场景：[新场景]
- 卖点：[仅填写已确认卖点]

### 画面描述与镜头机位
- 景别、机位、视角、镜头方向、商品占画面比例

### 版式与英文图内文案
- 背景、图片布局、文案位置、字体层级、留白区域
- 主标题 / 辅助文案

### 商品保真要求与禁止添加
- 保持商品颜色、轮廓、材质、可见结构与品牌元素
- 禁止添加未确认内部结构、功能、配件、原参考品牌/人物/文案及未证实承诺
```

### 英文生图 Prompt 骨架

```text
Create an original ecommerce carousel image for [product].
Use the reference image only for composition, camera angle,
visual hierarchy, lighting, and text placement.

Product appearance: [真实外观]
Scene: [新场景]
Camera: [景别、机位、角度]
Composition: [版式和主体位置]
Lighting: [光线和色彩]
On-image text: "[准确英文文案]"

Place the headline at [位置].
Keep the product identity unchanged.
Do not copy the reference product, model, logo, brand assets, or original wording.
Do not add unseen features, accessories, internal structures, or unsupported claims.
```

## 2. 三份过程清单模板

- **参考清单（`templates/reference-manifest.json`）**：记录 `reference_set`、`pages[]`（`page_number`、`source_page`、`local_file`、`download_status`、`view_status`）、`missing_pages` 与 `assumptions`。
- **生成清单（`templates/generation-manifest.json`）**：记录 `planned_pages` 与每页的 `page_number`、`reference_page`、`product_image`、`reference_image`、`generation_status`、`inspection_status`、`needs_revision`。
- **交付清单（`templates/delivery-manifest.json`）**：记录 `planned_count`、`generated_count`、`approved_count`、`delivered_count`、`zip_status` 与 `files[]` 列表。

## 3. 文件命名规范

- 标准格式：`01_hook-problem.png`、`02_product-detail.png`、`03_lifestyle-use.png`、`04_feature-demo.png`、`05_trust-close.png`。
- 规则：两位数字按最终轮播顺序编号、英文小写、短横线分隔、不用中文/随机 ID/长 Prompt、保留真实扩展名（禁止把 PNG/WebP 改名为 JPG）。
- 打包命令：通过 `python3 <skill_dir>/scripts/package_replicated_carousel.py --manifest ... --output-dir ... --zip ...` 按序打包。
