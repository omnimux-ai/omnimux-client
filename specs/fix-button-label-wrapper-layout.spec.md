# 修复 dsh-ui-kit Button 多元素复合布局与 UI12 门禁

## 背景与根因

1. `dsh-ui-kit` 的 `Button` 组件将所有 `children` 无条件包进一层 `<span className="dshUk-Button-label">`（默认 `display: inline`）。当消费方在 `<Button>` 内传入多个兄弟元素（纵向卡片标题与说明、横向图标与文案卡、两端对齐下拉选项、带色点的指标胶囊、阶段步骤卡等）时，外层 `<button>` 上的 `flex-direction`、`gap`、`justify-content`、`align-items` 只能作用于这唯一一个内联包装层，导致子元素挤在同一行、间隙坍塌或图标尺寸塌陷。
2. 全仓部分旧组件各自手写 `> span { display: contents / flex }` 兜底，但 `omnimux-workflow`、`omnimux-assets`、`omnimux-analytics`、`omnimux-inspiration` 与 `omnimux-tiktok-selection` 仍有同类未修补路径；同时 `ThreeGatePanel` 在 `<Button>` 内嵌套块级 `<div>`。
3. 全局把 `.label` 改为 `display: contents` 会破坏单行按钮的 `min-width: 0` 省略号截断、`loadingLabel` 的不透明度，以及现有依赖 `.dshUk-Button-label` 盒模型的浏览器测试，因此仅在传入 2 个及以上 React 元素子节点时启用 `.labelContents { display: contents; }`。
4. `[hidden]` 遇作者 `display: flex` 覆写会造成元素宽度归零后仍把子元素绘制在窗口边缘外；将「`<Button>` 内禁写 `<div>`」与「`.hidden` 目标不得被无 `[hidden]` 规则的 `display` 规则覆写」纳入静态与 Hook 门禁 `UI12`（沿 `guard-ui-rules.mjs` 与 `scan-ui-gates.mjs` 单一真源）。

## 方案

1. `plugins/packages/dsh-ui-kit/src/button/Button.tsx` 与 `Button.module.css`：新增内部纯函数 `hasMultipleElementChildren(children)`（基于 React `$$typeof` 与 `react.fragment` 递归统计元素子节点，不额外引入 `Children`/`isValidElement` 以兼容轻量测试 shim，达到 2 即提前返回 `true`）；命中时追加 `(0,1,0)` 特异性的 `.labelContents { display: contents; }`，保留原有 `> span`（`(0,1,1)+`）规则优先权及单标签/插值/loading 按钮盒模型。
2. 兄弟路径加固：
   - `plugins/plugins/omnimux-assets/src/client/styles.js`：`.omnimux-assets-cloud-dimension-option-label` 补齐 `min-width: 0`，保证 `justify-content: space-between` 下长标签正常省略。
   - `plugins/plugins/omnimux-analytics/src/client/styles.js`：`.omnimux-analytics-pill-dot` 补齐 `flex-shrink: 0`，防窄容器压缩圆点。
   - `plugins/plugins/omnimux-workflow/src/client/styles.js`：`.omnimux-assets-tab .omnimux-assets-card-text` 补齐 `min-width: 0`。
   - `plugins/plugins/omnimux-tiktok-selection/src/client/ThreeGatePanel.jsx`：`Button` 内的 `<div className="omnimux-ttsel-step-metrics">` 改为 `<span className="omnimux-ttsel-step-metrics">`。
3. 门禁 `UI12`（`plugins/scripts/guard-ui-rules.mjs` 与 `plugins/scripts/scan-ui-gates.mjs`）：
   - 禁止在 `dsh-ui-kit` `<Button>...</Button>` 内部书写块级 `<div`；
   - 当源码文件以 `.hidden =` 或 `setAttribute('hidden', ...)` 控制元素显隐，且同文件 CSS 对该选择器显式设置 `display: flex|inline-flex|grid|inline-grid|block`（且非 `:not([hidden])`）时，要求存在同源 `[hidden]` 的 `display: none` 规则。

## 验收标准

- AC-1：传入 2 个及以上 React 元素子节点的 `Button` 在亮/暗双主题与宽/窄视口（1280px / 390px）下，纵向卡片、横向动作卡、两端对齐选项、指标胶囊圆点与步骤卡均满足真实 Chromium 几何距离与对齐断言。
- AC-2：单字符串、文本插值、单元素、带 `leadingIcon` 及 `loading` 的 `Button` 不附带 `.dshUk-Button-labelContents`，保留盒模型、`min-width: 0` 截断与 `loadingLabel` 透明度；已有 `> span` 覆写规则继续生效。
- AC-3：`UI12` 静态扫描与 Hook 门禁全仓通过（0 UI12 违规），并能准确拦截 `<Button>` 内 `<div>` 与无 `[hidden] { display: none }` 保护的 `.hidden` 显式布局规则。

## 证伪方式

- 在真实 Chromium 端到端测试中验证：移除 `.labelContents { display: contents; }` 后，纵向卡片行内挤叠、横向动作卡换行错位、指标胶囊圆点塌成 0px 宽，全部几何断言明确失败；恢复后全绿。
- 在 `guard-ui-design.test.mjs` 构造 `<Button><div>...</div></Button>` 与缺少 `[hidden] { display: none }` 的 `.hidden` 夹具（含 `${CONST}` 模版 ID 与 `exempt-ui12` 豁免），验证 `UI12` 明确返回 `deny` 与 `[UI12]` 报错。
