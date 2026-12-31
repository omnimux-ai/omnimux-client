# social-analytics-sparse-empty-ui

关联工单：#1781

优化 `omnimux-social`「增长复盘」（`AnalyticsTab`）在空数据、窗口无作品、单周期与少数据场景下的图表与页面展示效果，对齐 [DESIGN.md](../DESIGN.md) v3.0 令牌与交互规范。

## 假设

1. 现有 `SvgChart.jsx` 对固定小 `viewBox`（`560x180`、`420x42`、`520x160`）叠加 `width: 100%; height: auto`，在桌面宽屏下将坐标轴文字、圆点与柱条整体放大 1.5–2.5 倍，产生失真大圆点、巨号刻度与纯白厚条。
2. `LineAreaChart` 在 `isPercent` 下执行了 `Math.min(1, ...)` 硬截断，导致超过 `100%` 的互动率（例如 `2103.33%`）被错误钉在 `100%` 顶线，与 KPI 卡片数值矛盾；整数序列使用通用 `computeNiceMax` 会在低值时产生 `0.5` 小数刻度。
3. `aggregator.js` 始终输出 168 个热力图网格单元，全零时 `cells.length === 0` 永不触发，页面铺满 168 个空白方块；且窗口内有账号/粉丝但 0 作品时重复渲染 5 张空图表卡片，无匹配搜索时还因 `followerEvolution.hasTrend === true` 漏触发 `isFilteredEmpty`。
4. 缺少 `followerEvolution.daysCount === 0` 的文案区分、平台明细表空态、健康筛选空态一键重置入口、策略洞察真实非空计数，以及缺失 KPI（`—`）与真实 `0` 的视觉层级区分。

## 证伪方式

1. **纯数学与比例证伪**：新增 `analytics-sparse-empty.test.js`，断言 `computeNiceScale(21.0333, { isPercent: true })` 上限高于 `21.0333`（不钉死 `1`），`computeNiceScale(1, { integerOnly: true })` 刻度全为整数（不含 `0.5`），且单点/双点/四点/多点坐标与柱宽几何满足边界约束；若任一断言失败则说明缩放算法未修复。
2. **渲染与 DOM 行为证伪**：新增 `analytics-sparse-empty.e2e.test.js`，断言单点高互动率渲染 1:1 像素 SVG（无 `100%` 截断、含直接数值标注与单期提示）、横向柱图改用 HTML/CSS 语义排行列表、全零指标与全零 168 格热力图展示诚实空态、窗口无作品收敛为单卡片并提供 `90d` 切换、无匹配搜索即使有粉丝趋势也触发筛选空态、`daysCount === 0` 显示待采集文案、平台空表与健康筛选空态正常显示且支持重置。
3. **真实浏览器几何证伪**：在真实 Chromium 中加载编译后的 `AnalyticsTab` 与 `DESIGN.md` 双主题令牌，测量 1440px 暗/亮色与 390px 窄屏下的 SVG 高度、坐标轴渲染字号（约 12px）、横向条高度（8px）、无水平溢出及悬浮读数交互，并人工目检截图。

## 免调研声明

本任务仅针对 `omnimux-social` 插件内部「增长复盘」图表与空/少数据视图做局部 UI 精修与缺陷修复，严格复用仓库既有 `DESIGN.md` v3.0 令牌（`--dsw-alias-*` / `--omnimux-accent-*`）与 `dsh-ui-kit` 基础组件，不新增第三方依赖，不改动跨插件契约、工具 Schema、持久化数据结构或 `aggregator.js` 后端接口，因此无需额外外部开源对标调研。

## 目标与范围

1. **新增纯图表数学模块**：`plugins/plugins/omnimux-social/src/client/analytics/chart-math.js`（`computeNiceScale`、`formatPercentTick`、`computePlotX`、`computeLabelStep`、`computeBarGeometry`、`classifyChartDataState`）。
2. **图表组件升级**：`SvgChart.jsx` 实现 `useContainerWidth` 1:1 CSS 像素 SVG、`ChartEmptyState`、HTML/CSS 排行 `HorizontalBarChart`（含平台徽标、背景轨与占比）、`LineAreaChart`（无 100% 截断、单期引导线/直读标签/提示、少点柔和填充、悬浮/聚焦读数）、`SimpleBarChart`（整数刻度、少点居中柱宽与直读数值）、`HeatmapGrid`（全零空态与稀疏提示）。
3. **页面与空态收敛**：`AnalyticsChartsSection.jsx`、`AnalyticsTab.jsx`、`AnalyticsKpiGrid.jsx`、`AnalyticsTablesSection.jsx` 收敛窗口无作品重复空卡，补齐 `daysCount === 0`、无匹配搜索、平台空表、健康筛选重置与策略洞察非空计数，弱化缺失 KPI 的 `—` 展示。
4. **样式与双语文案**：`styles.js` 与 `locales.js` 严格遵循 `UI01–UI12`、字阶 `>= 12px`、零裸色、零中点 `·` 与中英文键对称。
5. **非目标**：不修改 `aggregator.js` 聚合口径、不改动 `dsh-ui-kit` 共享包、不新增图表第三方依赖。

## 验收口径

- `omnimux-social` 构建与全量测试通过，`verify:stages`、`verify:dsw-tokens`、`guard:popover`、`lint:i18n`、`test:ui`、`verify-anti-slop.test.mjs` 与 `prepush:check` 全绿。
- 真实浏览器完成 5 场景验收（单点高互动率复现、窗口无作品、少数据与全零指标、多平台常规、390px 窄屏）并完成亮/暗双主题目检；结构化记录落盘 `docs/evidence/social-analytics-sparse-empty-ui-qa.json`。
- 完成至少一处真实 Bug 的撤回失败、恢复通过回归记录并填入下方 `## 回归验证`。

## 回归验证

### 百分比纵轴硬截断在 100% 导致高互动率点位失真

- 输入范围：`chart-math.js` 中 `computeNiceScale(21.0333, { isPercent: true })` 与 `LineAreaChart` 单点高互动率渲染（`er = 21.0333`，即 `2103.33%`）。
- 性质：百分比坐标轴上限必须按真实百分比量级向上取整，不得被硬截断为 `1`（`100%`）；同时单点渲染须保留直接数值标注且 `HeatmapGrid` 对全零 168 格输出空态。
- 属性用例：`plugins/plugins/omnimux-social/src/client/analytics-sparse-empty.test.js`
- 撤回后失败：临时将 `chart-math.js` 的 `const niceMax = nicePct / 100` 撤回为旧逻辑 `const niceMax = Math.min(1, nicePct / 100)` 后运行 `node --test src/client/analytics-sparse-empty.test.js`，断言 `percent scale must never clamp above 100%` 失败（退出码 `1`）。
- 恢复后通过：恢复代码后运行 `node --test src/client/analytics-sparse-empty.test.js src/client/analytics-sparse-empty.e2e.test.js`，全部 4/4 通过（退出码 `0`）。

## 兄弟路径排查

- 检查 `SimpleBarChart`、`LineAreaChart`（用于 `多指标互动趋势` 与 `粉丝演化趋势`）、`HorizontalBarChart`（用于 `各平台作品分布` 与 `各平台点赞分布`）及 `HeatmapGrid`：均已统一移除固定小 `viewBox` 无上限放大与小数刻度问题，并确认 `analytics-tab.e2e.test.js` 原有 CSV 导出回退用例保持不变且通过。
