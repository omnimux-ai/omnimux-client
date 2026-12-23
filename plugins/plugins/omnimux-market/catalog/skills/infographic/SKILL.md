---
name: infographic
description: "结构化信息图方案与生图提示词设计：将复杂资料、数据、流程、对比或层级关系转化为清晰的阅读路径、布局选型、风格搭配与可执行生图提示词，并附四级质检清单防数据编造。触发：信息图、流程图、对比图、知识视觉化、数据可视化图、infographic。"
---

# 信息图结构设计（Infographic Design）

将报告、对比数据、操作流程或知识结构整理为易扫描的单张信息图方案、排版布局选择与精准提示词。共享设计内核来自 `omnimux-gateway` SSOT，本入口绑定 OmniMux 桌面端工具面。

## 随附共享内核（按需读取）

| 文件 | 用途 |
| --- | --- |
| [`references/layout-gallery.md`](references/layout-gallery.md) | 常见信息形状与布局图谱（流程、对比、层级、时间轴、数据卡片） |
| [`references/style-pairings.md`](references/style-pairings.md) | 受众语气与单套视觉风格配对规范 |
| [`references/checklist.md`](references/checklist.md) | P0 至 P3 信息图生成与质检清单（含数据保真、画幅匹配与防噪词） |

## OmniMux 桌面端工具绑定

1. **真实数据取证**：若信息图依赖商品参数或业务数据，先调 `products_list` / `products_get` 或读取 `assets_list` / `assets_get` 中已有素材；缺少关键数字时必须向用户确认或显式标为占位，严禁编造数据。
2. **模式判断与生图（按需授权）**：
   - 「做方案 / 整理结构 / 给提示词 / 诊断」请求直接交付结构与提示词包，不调用生图；
   - 明确要求出图且范围确认后，调用 `omnimux_image_submit` 生成单张信息图（多张系列图可走 `workflow_create` / `workflow_node_add` / `workflow_connect` / `workflow_run`）。
3. **质检与入库**：用 `display_file` 对照 `references/checklist.md` 核查数字拼写、层级清晰度与留白，通过后可经 `assets_create` 入库。

## 边界与分工

- 多页杂志风或瑞士风社交卡片组改用 `social-card`；
- 电商 Listing 多张套图分工改用 `omnimux-ecom-visual-qa`；
- 品牌商详长图文模块改用 `a-plus-content`。
