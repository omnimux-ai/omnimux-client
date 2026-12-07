# feat(omnimux-social): 账号卡片启动按钮悬停显隐与文案精简

## 目标

精简社媒账号卡片底栏常态视觉噪音，在保留原有零高度抖动与完整可访问性的前提下：
- 将主入口词条 `openBrowser` 由「打开窗口」/「Open Window」统一改为「启动」/「Launch」。
- 将账号卡片上的 `.omnimux-social-acc-launch-btn` 默认隐藏，仅在鼠标悬停、键盘聚焦（`:focus-visible` / `:has(:focus-visible)`）、`⋮` 菜单展开或无悬停触屏设备（`@media (hover: none)`）时显现。

## 改动范围

1. [`locales.js`](../plugins/plugins/omnimux-social/src/client/locales.js)：更新 `zh.openBrowser` 为 `'启动'`、`en.openBrowser` 为 `'Launch'`，同步作用于账号卡片、表格行、详情抽屉与运行环境页。
2. [`AccountCard.jsx`](../plugins/plugins/omnimux-social/src/client/AccountCard.jsx)：将 `Button.omnimux-social-acc-launch-btn` 包裹于 `.omnimux-social-acc-launch-wrap`，卡片根节点补充与 `<Menu>` 同步的 `data-menu-open` 状态属性（基于 `effectiveMenuOpen = menuOpen && !isBusy`）。
3. [`styles.js`](../plugins/plugins/omnimux-social/src/client/styles.js)：定义 `.omnimux-social-acc-launch-wrap` 默认态（`opacity: 0; pointer-events: none`）及卡片 `:hover`、`:focus-visible`、`:has(:focus-visible)`、`[data-menu-open="true"]` 与 `@media (hover: none)` 显隐规则，仅过渡 `opacity`。
4. [`account-card-menu.test.js`](../plugins/plugins/omnimux-social/src/client/account-card-menu.test.js)：补充双语词条、包装容器结构、`data-menu-open` 联动与注入样式规则校验。

## 验收标准

- 真实渲染构建产物 Chromium 校验通过：卡片非悬停常态下全部「启动」按钮计算样式为 `opacity === '0'` 且 `pointerEvents === 'none'`；鼠标悬停目标卡片后对应按钮 `opacity === '1'` 且 `pointerEvents === 'auto'`、卡片高度零跳变；未绑定容器卡片悬停仍呈禁用态；点击卡片内开关并移开鼠标后按钮恢复隐藏。
- `omnimux-social` 单测、全仓静态门禁（`verify:dsw-tokens`、`verify:stages`、`verify:product-baseline`、`qa:gate`、`guard:popover`、`copy-lint`、`workspace-check`）全部通过。

## 假设

1. 卡片底栏左右两端已有独立 `align-items: center`，通过外层 `span.omnimux-social-acc-launch-wrap` 占位控制 `opacity` 与 `pointer-events`，可在隐藏与显现切换时保持卡片高度和底栏宽度严格恒定，且不覆盖 `<Button disabled>` 的原生 `dsh-ui-kit` 禁用透明度样式。
2. 使用 `:focus-visible` 与 `:has(:focus-visible)`（而非 `:focus-within`）可避免鼠标点击卡片内开关后移走指针时因聚焦残留导致按钮长期不隐藏。

## 证伪方式

- 在真实 Chromium 中依次执行“静态未悬停 -> 悬停卡片 1 -> 移至未绑定卡片 3 -> 点击卡片 1 开关后将指针移出卡片”四步，检查计算样式 `opacity`、`pointerEvents` 与卡片 `boundingBox.height`；若按钮残留可见、禁用样式被吞掉或高度变化超过 `0px` 即证伪并修正。
