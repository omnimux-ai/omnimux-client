# 首屏截图卡片固定尺寸与等比缩放适配

跟踪工单：#1716。

## 背景与根因

`plugins/plugins/omnimux-products/src/client/ScreenshotPreview.jsx` 当前将电脑端与手机端首屏卡片分别设为 `aspectRatio: '16:9'` 与 `aspectRatio: '9:16'`，并通过 `MediaCard` 的 `coverUrl` 渲染满铺 `object-fit: cover`。结果手机端卡片高度约为电脑端的 3 倍，并列排版失衡，且横向或竖向原图会被裁切。

## 假设

1. 将 `SHOT_VIEWPORTS` 中双视口卡片统一固定为 `SHOT_CARD_ASPECT_RATIO = '4:3'`（不改动 `dsh-ui-kit` 公共 API），通过 `MediaCard` 已有 `coverNode` 槽位挂载居中自适应舞台 `.omnimux-products-shot-stage` 与 `object-fit: contain` 的 `.omnimux-products-shot-img`，可使两张卡片保持完全相同的尺寸，同时等比完整呈现 `1440 × 900` 与 `390 × 844` 原图。
2. 缺图态 `.omnimux-products-shot-cell.is-missing` 通过网格 `align-items: stretch` 与 `height: 100%; box-sizing: border-box;` 与相邻有图卡片等高；点击卡片切换封面不触发任何尺寸抖动。
3. 样式仅消费宿主 `--dsw-alias-*` 令牌，截图内缘采用 `outline`（`outline-offset: -1px`）而非容器边框叠加白底，满足圆角缩略图无黑白边约束与 `prefers-reduced-motion: reduce`。

## 证伪方式

- 若在真实构建 `ProductFormPage` 的深色 `1440 × 900`、浅色 `1440 × 900` 与窄屏 `390 × 844` 渲染下，任意视口出现 `|card0.width - card1.width| > 1px`、`\|card0.height - card1.height\| > 1px`、封面槽比例偏离 `4:3` 超过 `0.03`、图片裁切/拉伸变形、切换封面产生高度变化或出现横向溢出，则假设不成立。
- 若存在 `dsh-ui-kit` 改动、`styles.js` 新增裸色值、或破坏 `client-form-subscreen.test.js` 与 `verify-product-secondary-page.mjs` 既有契约断言，则假设不成立。

## 验收项

- `SHOT_CARD_ASPECT_RATIO === '4:3'`，电脑端与手机端 `SHOT_VIEWPORTS` 项均引用该常量。
- `ScreenshotPreview` 通过 `coverNode` 渲染 `.omnimux-products-shot-stage` 与 `.omnimux-products-shot-img`，不再把原图 URL 交给会裁切的 `coverUrl`。
- `.omnimux-products-shot-img` 使用 `object-fit: contain` 并在舞台内等比缩放，桌面图保持横比、手机图保持竖比且不越出舞台边界。
- 缺图态单元格与同行有图卡片等高；点击卡片可正常切换封面高亮。
- 覆盖深色、浅色与 `390px` 窄屏真实构建浏览器校验，无破图、无白边黑边、无横向溢出。

## 回归验证

### 首屏截图卡片固定 4:3 尺寸与等比缩放适配

- 输入范围：数字产品导入或编辑表单的双视口首屏截图（电脑端 `1440 × 900` 与手机端 `390 × 844` / `780 × 1688`）、单侧缺图态、空预览地址回退占位态，以及深色、浅色与 `390px` 窄屏视口。
- 性质：两张首屏卡片始终保持固定 `4:3` 封面槽比例与一致宽高；原图经 `coverNode` 舞台按 `object-fit: contain` 等比缩放居中且不越出舞台边界；空 `srcOf` 时不传 `coverNode` 与 `coverUrl` 以保留 `MediaCard` 内置占位；缺图单元格与同行有图卡片等高；点击切换封面无高度抖动；样式仅用 `--dsw-alias-*` 令牌并支持 `prefers-reduced-motion: reduce`。
- 属性用例：`plugins/plugins/omnimux-products/src/client/screenshot-preview.test.js`
- 撤回后失败：回退 `ScreenshotPreview.jsx` 与 `styles.js` 至基线后执行 `node --test plugins/plugins/omnimux-products/src/client/screenshot-preview.test.js`，退出码 `1`（0 通过 / 4 失败）：`SHOT_CARD_ASPECT_RATIO` 为 `undefined !== '4:3'`；渲染卡片比例为 `'16:9' !== '4:3'`（双用例）；样式缺失 `align-items: stretch;`。
- 恢复后通过：恢复修复代码后执行同一命令退出码 `0`（4 通过 / 0 失败）；另 `omnimux-products` 全量测试 624/624 通过，真实打包页面浏览器实测桌面双卡均为 `254 × 251`（封面比 `1.333`）、桌面图 `236 × 147.5`（`1.6 === 1.6`）、手机图 `79.9 × 173`（`0.462 === 0.462`）、切换封面 `heightShiftPx = 0`、深浅主题与 `390px` 窄屏均无横向溢出。兄弟路径已排查：`ProductGrid.jsx` 与 `ProductMediaSection.jsx` 已采用统一缩略图几何尺寸，`ScreenshotPreview.jsx` 为唯一首屏截图卡片网格。
