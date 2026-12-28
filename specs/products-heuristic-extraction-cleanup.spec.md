# 产品库基础提取文案清洗与小图标过滤

## 假设

当实物产品链接导入回退到本地 HTML 提取（未经过大模型改写）时，直接从整页扫描列表项、图片标签并使用过短的空格硬截断，会导致导航/语言切换文字混入卖点、结构化属性在半句处截断以及小尺寸 UI 图标混入商品图片。通过将解析范围收敛至语义主内容区（平衡剥离页面外壳与 `<noscript>`/`<template>` 且保留自定义元素名边界）、过滤隐藏列表与纯链接项、扩大单条字段上限并按句/子句/词边界截断（去除悬空英文介词与冠词），同时在图片候选与下载阶段结合路径/类名/属性、`data-srcset`/`srcset` 高清优选与光栅容器头像素尺寸校验（保留极短测试夹具兼容），可以在不改变 `link-importer.js` 公开导出契约的前提下显著提升兜底提取质量。

## 证伪方式

1. 构造含 `<header>`（含自定义 `<header-logo>`）、`<nav>`、`<footer>`、`<noscript>`、`role="tablist"`、`aria-hidden="true"`、语言切换项（`Choose your language: EN`/`ES`/`New`/`zh-CN | Home`）及纯链接/纯按钮 `<li>` 的商品页：若任一导航/隐藏/纯链接条目进入 `bullets` 或 `selling_points`，或未闭合外壳标签吞掉主内容区，则语义范围与清洗假设被证伪。
2. 对含小数点句子、中文子句及长英文结构化 `PropertyValue` 描述调用 `capText` 与 `buildProductFields`：若输出超过 `max`、在完整句前硬截断、空格截断后残留悬空英文词（如 `by`/`of`/`for`/`the`）或 175 字符级商品卖点/特性被提前截成半句，则截断假设被证伪。
3. 构造含 `.svg`/`.ico`、`/icons/`/`mega-menu`/`quick_link` 小图标、`aria-hidden="true"`、小尺寸属性与 `button__img` 的页面，以及 `16x16`/`12x14`/`48x48`/`1x300` 光栅图标响应：若任一噪点进入 `images` 或落盘 `media`，或 `iconic-lipstick.jpg`/`silicone-case.png` 等真实商品图及 `data-srcset` 最高清候选被误删，则图片过滤假设被证伪。
4. 在开启真实透明代理的环境下运行欧莱雅商品落地页导入实测，若 `selling_points` 仍含顶部导航/语言提示、`features` 在半句中断，或落盘图片仍含 `16x16`/`12x14` UI 图标，则假设被证伪。

## 回归验证

### 语义主内容提取、导航/纯链接清洗与自然边界截断

- 输入范围：包含 `<header>`（含 `<header-logo>`）、`<nav>`、`<footer>`、`<noscript>`、`role="tablist"`、`aria-hidden="true"`、纯链接/纯按钮 `<li>`、带内联链接的正文 `<li>`、混合 `<a>`+`<button>` 项、未闭合 `<header>`、带未加引号尾斜杠属性标签、`data-*` 同前缀属性、语言/地区切换文案、`zh-CN - Home`、`---`、`IT`/`AR`、含小数点/金额逗号/URL 的文本、`Vitamin A`、长结构化 `PropertyValue`（约 175 字符）、`.svg`/`.ico`/UI 图标路径、`iconic`/`silicone`/`blank-tshirt.jpg` 正常 URL、`data-srcset`（含带逗号变换段与无描述符相对路径）、800KB 级未闭合畸形 HTML 及 `fast-check` 随机生成的字符串与英文介词边界用例。
- 性质：外壳与纯链接/隐藏/混合交互列表项不进入 `bullets`/`selling_points`；自定义元素、未闭合标签与未加引号尾斜杠属性不破坏主内容；线性扫描器在大量未闭合标签下保持线性耗时；`attrOf`/属性解析不发生 `data-*` 前缀误匹配；`capText(text, max)` 输出长度恒不超过 `max`，优先句末/子句断开，保留金额逗号、URL 与大写 `Vitamin A`，空格截断不以悬空英文介词/冠词结尾；结构化属性描述完整保留；`isNoiseImageUrl` 过滤矢量与图标路径而不误伤商品名；`pickBestSrcsetUrl` 按 srcset 语法选出最高分辨率非噪点候选。
- 属性用例：`plugins/plugins/omnimux-products/src/heuristic-extraction.test.js`
- 撤回后失败：保留新增导出并暂撤 `link-html-parser.js`（语言切换过滤、纯链接过滤、悬空词清理、SVG/ICO 过滤）与 `product-field-builder.js`（`fromProps` 旧上限 `32`/`60`）后运行 `node --test plugins/plugins/omnimux-products/src/heuristic-extraction.test.js`，退出码 `1`（0 pass / 6 fail），包括 `Choose your language: EN`、`logo--dark.svg?v=2` 以及 `fast-check` 反例 `unexpected dangling word in: mascara mascara mascara mascara mascara by`。
- 恢复后通过：恢复上述改动并补齐评审修复回归断言后运行同一命令，退出码 `0`（7 pass / 0 fail）。

### 光栅商品图容器头像素尺寸解析与小图过滤

- 输入范围：PNG（`IHDR`）、GIF（逻辑屏描述符）、JPEG（`SOF` 段）、WebP（`VP8X`/`VP8L`/`VP8 ` 关键帧与非关键帧）、AVIF（单一 `ispe`、缩略图+主图多 `ispe` 冲突、12,000 层恶意嵌套 `iprp`、`rawSize=1`）字节头，含 `16x16`、`12x14`、`1x300`、`48x48` 噪点小图、`350x955`、`140x140` 真实商品图、截断短夹具（`PNG`/`WEBP` 16 字节与残缺 JPEG）及 `fast-check` 随机 `1..4000` 宽高组合。
- 性质：`sniffRasterImageDimensions` 对有效容器头准确还原 `{ width, height }`，对多 `ispe` 不一致 AVIF、深层嵌套 AVIF、截断夹具与畸形 JPEG 安全返回 `null` 不抛错或栈溢出；`isTinyProductImage(null)` 返回 `false` 保持短夹具兼容；`persistProductImages` 跳过任一边 `< 64px` 或最长边 `< 120px` 的光栅小图并保留符合尺寸的商品图。
- 属性用例：`plugins/plugins/omnimux-products/src/product-images.test.js`
- 撤回后失败：暂撤 `readImageResponse` 中的 `isTinyProductImage(sniffRasterImageDimensions(buffer))` 拦截后运行 `node --test plugins/plugins/omnimux-products/src/product-images.test.js`，退出码 `1`（13 pass / 1 fail），用例 `skips tiny UI raster icons in persistProductImages while keeping real product photos` 触发 `AssertionError [ERR_ASSERTION]`。
- 恢复后通过：恢复该拦截并运行同一命令，退出码 `0`（14 pass / 0 fail）。
