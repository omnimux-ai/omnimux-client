---
name: image-recreation
description: "商业参考图安全改编与 Style Bible 风格统一：拆解参考图的构图、光线与卖点表达逻辑，剥离竞品品牌、包装与受保护元素，迁移为用户自有商品的原创图片方案、提示词包与批量一致性规则。触发：参考图改版、风格复刻、竞品图安全改编、Style Bible、image recreation。"
---

# 参考图风格复刻（Image Style Recreation）

提炼参考图或竞品视觉中可复用的商业构图、光影与信息层级，同时严格剥离第三方商标、包装、肖像与受保护识别元素，安全迁移至用户自有商品。共享方法论内核来自 `omnimux-gateway` SSOT，本入口绑定 OmniMux 桌面端工具面。

## 随附共享内核（按需读取）

| 文件 | 用途 |
| --- | --- |
| [`references/kernel-methodology.md`](references/kernel-methodology.md) | 商业逻辑拆解、可迁移 vs 必须替换矩阵、Style Bible 与发布前四问 |
| [`schemas/input.schema.json`](schemas/input.schema.json) | 参考图与自有商品输入结构 |
| [`schemas/style-bible.schema.json`](schemas/style-bible.schema.json) | 批量风格圣经结构定义 |
| [`schemas/output.schema.json`](schemas/output.schema.json) | 安全改编方案与提示词包输出结构 |

## OmniMux 桌面端工具绑定

1. **商品与参考读取**：调用 `products_list` / `products_get` 锁定自有商品外观与真实卖点；用 `assets_list` / `assets_get` 读取参考图与自有商品实拍图。
2. **改编生成（按需授权）**：
   - 先交付「参考拆解 + 可迁移/必替换清单 + Style Bible + 提示词包」；
   - 仅当用户明确要求出图并确认数量范围后，调用 `omnimux_image_submit` 试生单张锚点图，或多图批量走 `workflow_create` / `workflow_node_add` / `workflow_connect` / `workflow_run`。
3. **对照审查与入库**：用 `display_file` 并排核对自有商品保真度与是否残留竞品混淆元素，通过后经 `assets_create` 入库。

## 边界与分工

- 无需参考图、从零规划 9 图套图与白底质检改用 `omnimux-ecom-visual-qa`；
- 多页社媒轮播模板跨品裂变改用 `viral-slideshow-replicate`；
- 单品固定多角度一致性补齐改用 `multi-angle-product-image`。
