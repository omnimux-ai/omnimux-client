# 媒体素材卡槽移除按钮锚定与正圆几何修复（#1626）

## 问题描述

`omnimux-viewer` 的 `MediaSlotGroup` 素材卡槽条（`.omx-slot-card`，尺寸 `40px × 56px`，扣除 `1px` 边框后内区 `38px × 54px`）上的移除按钮（`.omx-slot-remove`）存在以下问题：

1. **尺寸过大且内缩遮挡主体**：按钮固定为 `20px × 20px`（悬停放大至 `22px`）并置于 `top: 4px; right: 4px;` 的卡片内侧，横向占满卡片一半以上，直接压住人像与主体顶部区域，并与左上角 `.omx-slot-badge-mark`（`top: 3px; left: 3px;`）拥挤碰撞。
2. **缺少正圆曲率声明**：宿主 `ui-theme` 全局样式注入 `* { corner-shape: superellipse(1.5); }`，`.omx-slot-remove` 仅声明 `border-radius: 999px` 未配对 `corner-shape: round`，被拉成臃肿圆角方块。
3. **对比度、层叠与无障碍缺口**：按钮文字使用 `var(--dsw-alias-label-primary)`，在浅色主题下对深色半透遮罩和错误红底均对比度不足；存在重复 `border` 声明、`#ef4444` 裸色回退与 `backdrop-filter: blur(4px)`；悬停 `.omx-slot-card` 未抬升 `z-index`；缺少 `:focus-visible` 焦点环、触屏常显策略与 `prefers-reduced-motion` 悬停缩放收敛。

## 假设

将 `.omx-slot-card` 改为 `overflow: visible` 并新增内层 `.omx-slot-card-media`（`overflow: hidden; border-radius: 7px`）承载媒体裁剪，将 `.omx-slot-remove` 调整为 `16px × 16px` 正圆（`border-radius: 50%; corner-shape: round`）锚定于右上外角（`top: -6px; right: -6px;`），配 `::after { inset: -2px }`（`border-box` 扣除 `1px` 边框后实际点击热区为 `18px × 18px`，保留与相邻卡片间 `2px` 间隙）、官方高对比语义 Token、悬停/聚焦提层（`z-index: 20`）、`prefers-reduced-motion` 收敛以及 `.omx-mv-prompt-row .omx-slot-row` 的上右留白（`padding: 8px 8px 8px 6px; margin: -8px -2px -8px -6px`），即可消除主体遮挡、超椭圆变形、滚动容器裁切与亮暗对比度缺陷，同时不影响叠卡扇开、相邻卡片布局与点击删除功能。

## 证伪方式

1. 在真实 Chromium 中加载 `MediaSlotGroup` 与 `styles.js` 及宿主主题令牌（子模块可用时加载 `base.css`、`design-platform.css`、`gradient-shadow-text.css`、`corner-shape.css`，未检出子模块的工作树使用与上游 RGB 值及 `corner-shape: superellipse(1.5)` 一致的 `FALLBACK_HOST_THEME_CSS`），分别检查深色与浅色主题、多卡并排（悬停首卡，旁置空视频/音频槽）、满 3 张叠卡摊开、带 `标记 1` 角标卡片、无 `+` 按钮的最右单卡（`max=1`）以及 `390px` 窄屏视口下的实际几何与像素截图：验证按钮为 `16px × 16px` 正圆且跨出卡片右上外角、横向覆盖卡片不超过 `12px`、不被 `.omx-slot-row` 裁切、不与相邻卡片重叠、悬停层叠高于兄弟卡与 `+` 按钮、点击首卡移除按钮后只剩原本的第二张卡片、亮暗主题与悬停错误红态均清晰可读。
2. 对接入 `omnimux-viewer/scripts/run-tests.mjs` 的回归测试 `plugins/plugins/omnimux-viewer/src/media-viewer/slot-remove-anchor.e2e.test.js` 执行双向证伪：临时撤回 `MediaSlotGroup.jsx` 与 `styles.js` 修复后运行必须因业务断言失败返回非零退出码，恢复后同一命令必须全部通过返回退出码 `0`。

## 改动范围

- `plugins/plugins/omnimux-viewer/src/media-viewer/MediaSlotGroup.jsx`：在 `.omx-slot-card` 内新增 `.omx-slot-card-media` 包裹角标与媒体节点（保留 `.omx-slot-remove` 为直接子元素），并将移除图标 SVG 调整为 `8 × 8`（`strokeWidth="1.65"`）。
- `plugins/plugins/omnimux-viewer/src/media-viewer/styles.js`：调整 `.omx-slot-card` 为 `overflow: visible` 并在 `:hover`/`:focus-within` 提层至 `z-index: 20`；新增 `.omx-slot-card-media` 承担圆角裁剪；将 `.omx-slot-remove` 改为 `16px × 16px` 正圆外角徽标（`top: -6px; right: -6px; corner-shape: round;`）并使用 `--dsw-alias-button-contrast-fill`、`--dsw-alias-label-primary-inverted`、`--dsw-alias-bg-layer-1`、`--dsw-alias-state-error-primary`、`--dsw-alias-label-on-color`、`--dsw-shadow-lv1`，移除重复 `border`、裸色 `#ef4444` 与 `backdrop-filter`；以 `.omx-slot-group .omx-slot-card .omx-slot-remove:hover` 匹配选择器权重确保 `scale(1.06)` 生效，补齐 `::after { inset: -2px }`（`18px × 18px` 实际点击热区）、`:focus-visible`、粗指针展开态可见与 `prefers-reduced-motion` 下同权重 `:hover { transform: scale(1) }`；将 `.omx-mv-prompt-row .omx-slot-row` 留白调为 `padding: 8px 8px 8px 6px; margin: -8px -2px -8px -6px`。
- `plugins/plugins/omnimux-viewer/scripts/run-tests.mjs`：将 `slot-remove-anchor.e2e.test.js` 接入包内默认 `test` 脚本，随 CI `Plugin tests (rest)` 自动执行。
- `plugins/plugins/omnimux-viewer/src/media-viewer/slot-remove-anchor.e2e.test.js`：新增真实 Chromium 几何与交互回归测试，覆盖 CSS 契约、亮暗主题、圆角形态、防裁切、防邻卡碰撞、悬停提层以及点击首卡后剩余图片身份核验。

## 回归验证

### 媒体素材卡槽移除按钮锚定、正圆形态与对比度修复

- 输入范围：`MediaSlotGroup` 渲染的图片卡槽（单卡、多卡并排旁置空视频/音频槽、满 3 张叠卡摊开、带 `标记 1` 角标卡片、最右 `max=1` 无追加按钮卡片），深浅双主题、`390px` 窄屏与宿主 `corner-shape: superellipse(1.5)` 全局样式（未检出子模块的工作树使用 `FALLBACK_HOST_THEME_CSS` 精确色值）。
- 性质：`.omx-slot-card` 使用 `overflow: visible` 并在悬停/聚焦提层至 `z-index: 20`，内层 `.omx-slot-card-media` 保持 `overflow: hidden; border-radius: 7px`；`.omx-slot-remove` 为 `16px × 16px` 正圆（`border-radius: 50%; corner-shape: round`，Chromium 计算值为 `superellipse(1)`），跨出卡片右上外角且横向覆盖不超过 `12px`，`::after { inset: -2px }` 实际热区为 `18px × 18px`，无 `backdrop-filter` 与重复 `border`；悬停切换至危险红语义 Token（`scale(1.06)`），`prefers-reduced-motion: reduce` 下保持 `scale(1)`；不被 `.omx-slot-row` 裁切、不与相邻卡片重叠，真实点击首卡移除按钮后只剩 1 张且 `src` 严格匹配原第二张卡片。
- 属性用例：`plugins/plugins/omnimux-viewer/src/media-viewer/slot-remove-anchor.e2e.test.js`
- 撤回后失败：临时将 `MediaSlotGroup.jsx` 与 `styles.js` 恢复至 `HEAD`（`origin/main`）后运行 `node --test plugins/plugins/omnimux-viewer/src/media-viewer/slot-remove-anchor.e2e.test.js`，返回退出码 `1`（2 fail / 0 pass：`AssertionError: .omx-slot-card 必须改为 overflow: visible`，以及真实 Chromium 断言 `darkStrip: .omx-slot-card 必须使用 overflow: visible`，实际 `'hidden'` 预期 `'visible'`）。
- 恢复后通过：恢复改动后执行同一命令返回退出码 `0`（2 pass / 0 fail / 0 skip）。

兄弟路径排查：全屏预览 `.omx-fp-composer-dock` 直接复用 `MediaSlotGroup` 与 `.omx-slot-remove` 规则，同步生效且无局部覆盖；`omnimux` 的 `.omx-att-card__remove-btn` 已采用外角 `16px × 16px`（`top: -4px; right: -4px;`）与独立 `.omx-att-card__media-frame` 裁剪；`omnimux-workflow` 的 `.wf-grid-attachment-remove-btn` 已采用 `14px × 14px`（`top: -4px; right: -4px;`）外角圆形；`.wf-slot-well__clear` 位于 `47px × 47px` 方形槽内且已有独立样式与无障碍定位，本次未改动以免越界；另主输入框内 `.omx-slot-badge-mark`（`标记 1`）因存量缺少 `white-space: nowrap` 折为两行（`35px × 25.59px`），悬停时与 `.omx-slot-remove` 仍存在 `10px × 7px` 残留重叠（`.omx-slot-remove` 在 `z-index: 8` 保持可点），作为独立存量问题留待另案处理。

## 免调研声明

本次改动属于单组件（`MediaSlotGroup`）视觉定位与既有设计系统 Token 缺陷修复，直接复用宿主 `ComposerAttachments.module.css` 的高对比圆形移除按钮 Token（`--dsw-alias-button-contrast-fill`、`--dsw-alias-label-primary-inverted`、`corner-shape: round`）以及本仓 `omx-att-card__remove-btn` 外角徽标裁剪分离模式，不引入新依赖、新协议或跨模块契约变更，因此豁免外部开源对标调研。
