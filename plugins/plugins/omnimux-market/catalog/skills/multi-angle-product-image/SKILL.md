---
name: multi-angle-product-image
description: "单品多角度一致产品图规划与提示词包：基于商品实拍参考图锁定外观轮廓、颜色材质与结构锚点，补齐正面、三分之四、侧面、背面、顶部、底部、细节与包装视图并标明不可见结构缺口。触发：多角度产品图、三视图、正侧背、商品角度补齐、multi angle product。"
---

# 多角度商品图（Multi-Angle Product Image）

将单个商品的已有实拍参考转化为结构严谨、跨图身份一致的多视角展示方案与提示词包，降低买家对外观、尺寸与细节的不确定性。共享方法论内核来自 `omnimux-gateway` SSOT，本入口绑定 OmniMux 桌面端工具面。

## 随附共享内核（按需读取）

| 文件 | 用途 |
| --- | --- |
| [`references/kernel-methodology.md`](references/kernel-methodology.md) | 一致性优先级、一级不可漂移锚点、角度矩阵与证据缺口规则 |
| [`schemas/input.schema.json`](schemas/input.schema.json) | 输入商品与参考图证据结构 |
| [`schemas/plan.schema.json`](schemas/plan.schema.json) | 多角度矩阵规划 JSON 结构 |
| [`schemas/output.schema.json`](schemas/output.schema.json) | 输出提示词包与风险清单结构 |

## OmniMux 桌面端工具绑定

1. **商品与实拍锚点读取**：调用 `products_list` / `products_get` 获取商品档案，并用 `assets_list` / `assets_get` 读取全部已有角度实拍图。
2. **锚点试生与画布编排（按需授权）**：
   - 先区分「有实拍证据」「仅可谨慎推断（标注假设）」「不可见结构（严禁凭空补画，列出补拍清单）」。
   - 仅规划请求止步于角度矩阵与提示词包；用户明确授权出图后，用 `omnimux_image_submit` 先试生 1 至 2 张基准角度，或用 `workflow_create` / `workflow_node_add` / `workflow_connect` / `workflow_run` 批量锁定同一参考锚点生成。
3. **核验与入库**：用 `display_file` 逐张比对轮廓比例、颜色材质、接口按键与 Logo 一致性，确认通过后调用 `assets_create` 入库。

## 边界与分工

- 完整 Listing 9 图转化矩阵与白底像素质检改用 `omnimux-ecom-visual-qa`（可配 `ecommerce-image` 类目拍法指南）；
- 详情页长图文模块改用 `a-plus-content`；
- 单张竞品参考图安全改版改用 `image-recreation`。
