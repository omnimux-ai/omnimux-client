---
name: a-plus-content
description: "Amazon A+ 与独立站商详模块规划：将商品真源与核心卖点拆解为可扫描、可信的详情页模块架构、标题/对比/品牌故事文案层级与视觉提示词包，并严格守卫绝对化宣称与合规边界。触发：A+ 内容、商详页、品牌故事模块、详情页排版、a plus content。"
---

# 品牌 A Plus 商详图（Amazon A+ Content）

围绕买家下单前核心疑问设计 Amazon A+、独立站详情页与品牌故事模块架构，统一产出模块清单、文案层级、视觉留白提示词与合规核查项。共享方法论内核来自 `omnimux-gateway` SSOT，本入口绑定 OmniMux 桌面端工具面。

## 随附共享内核（按需读取）

| 文件 | 用途 |
| --- | --- |
| [`references/kernel-methodology.md`](references/kernel-methodology.md) | 模块化说服架构、文案层级、合规与真实性底线 |
| [`schemas/input.schema.json`](schemas/input.schema.json) | 产品 brief 与约束输入结构 |
| [`schemas/plan.schema.json`](schemas/plan.schema.json) | 模块规划方案 JSON 结构 |
| [`schemas/output.schema.json`](schemas/output.schema.json) | 文案与视觉交接输出结构 |

## OmniMux 桌面端工具绑定

1. **商品真源锁定**：先调用 `products_list` / `products_get` 获取已核实参数、卖点与实拍参考图；用 `assets_list` / `assets_get` 复用已有品牌素材与场景图。
2. **模块视觉生成（按需授权）**：
   - 纯规划或文案请求只输出模块结构、文案与视觉提示词包；
   - 用户授权生图后，优先通过 `omnimux_image_submit` 先验证首屏模块风格锚点，再通过 `workflow_create` / `workflow_node_add` / `workflow_connect` / `workflow_run` 批量渲染各模块配图。
3. **核验与入库**：调用 `display_file` 复核图文留白、参数真实性与无绝对化/未认证徽章，确认后通过 `assets_create` 入库。

## 边界与分工

- Listing 主副图 9 图规划与白底像素检测改用 `omnimux-ecom-visual-qa`；
- 单品正侧背多角度补齐改用 `multi-angle-product-image`；
- 单张数据/流程信息图改用 `infographic`。
