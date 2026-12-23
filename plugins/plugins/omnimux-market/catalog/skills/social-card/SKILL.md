---
name: social-card
description: "社交封面与多页卡片排版设计（小红书、公众号、Instagram、X）：基于 Editorial 与 Swiss 双主题排版系统、平台画幅规格、标题压缩与 HTML 种子模板规划与生成高可读卡片组，并运行 validate_social_deck.mjs 校验结构。触发：社交卡片、杂志风封面、瑞士风排版、信息卡片组、social card。"
---

# 社交卡片排版（Social Card Deck）

面向小红书、Instagram、公众号与 X 的多页信息卡片与杂志风封面排版技能。共享排版内核来自 `omnimux-gateway` SSOT，通过跨仓 SHA-256 清单保持同步；本入口仅绑定 OmniMux 桌面端工具面。

## 随附共享内核（按需读取）

| 文件 | 用途 |
| --- | --- |
| [`references/style-system.md`](references/style-system.md) | 杂志风与瑞士网格双模式排版与视觉层级规范 |
| [`references/theme-presets.md`](references/theme-presets.md) | 纸面色板、字重层级与主题预设 |
| [`references/platform-specs.md`](references/platform-specs.md) | 各社媒平台画幅、安全边距与导出尺寸规范 |
| [`references/background-systems.md`](references/background-systems.md) | 多层背景与确定性 WebGL 水墨画布说明 |
| [`references/image-overlay.md`](references/image-overlay.md) | 图片压字可读性与局部遮罩规范 |
| [`references/title-shortener.md`](references/title-shortener.md) | 封面短标题压缩公式（4 类结构） |
| [`references/qa-checklist.md`](references/qa-checklist.md) | 交付前排版与可读性检查清单 |
| `assets/template-editorial-card.html` / `assets/template-swiss-card.html` | Editorial 与 Swiss 两套离线 HTML 种子模板 |
| `assets/magazine-bg-webgl.js` | 确定性水墨背景 WebGL 辅助脚本（非运行时执行入口） |
| `scripts/validate_social_deck.mjs` | 卡片 HTML deck 结构与排版预检脚本（运行时依赖 Playwright） |

> **桌面端背景说明**：桌面包不内置 `.webp` 背景贴图。背景纹理优先使用 `assets/magazine-bg-webgl.js`、纯 CSS 主题令牌、`assets_list`/`assets_get` 已有素材或经用户确认后由 `omnimux_image_submit` 生成配图。

## OmniMux 桌面端工具绑定

1. **真源与素材**：先用 `products_list` / `products_get` 读取业务信息与真实数据，再用 `assets_list` / `assets_get` 检索已有配图与截图。
2. **配图生成与批产（按需授权）**：需要补充原创背景或插图时，经用户确认范围后调用 `omnimux_image_submit`（多页批次可入 `workflow_create` / `workflow_node_add` / `workflow_connect` / `workflow_run`）。
3. **预检与预览交付**：将生成后的 HTML 卡片组用 `node <skillDir>/scripts/validate_social_deck.mjs` 执行结构校验，并用 `display_file` 展示成果；确认后可经 `assets_create` 入库。

## 边界与分工

- 纯数据/流程结构单张图改用 `infographic`；
- 爆款参考图文跨品裂变改用 `viral-slideshow-replicate`；
- 单品电商商品轮播从零策划改用 `shoppable-carousel`；
- 未经用户授权不得擅自批量调用付费生图，也不得虚构数据或来源。
