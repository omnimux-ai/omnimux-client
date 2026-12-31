# social-analytics-chart-polish

关联工单：#1798

处理 PR #1787 独立复审留下的 4 条非阻塞改进建议：渐变止点自定义属性化、单平台非零粉丝曲线渐变断言补齐、无重叠快照文案口径对齐窗口首尾两日，以及 SVG 交互图表读屏语义修正。

## 假设

1. 在 `LineAreaChart` 中将 `var(--...)` 平台色直接写入 SVG 表现属性 `stopColor` 缺乏跨内核一致性保证；迁移到 CSS 自定义属性 `--omnimux-social-stop-color` 配合 `.omnimux-social-analytics-svg-stop` 的 `stop-color` 可同时稳定兼容十六进制色值与宿主语义变量。
2. `anaFollowerNoOverlapNote` 中文文案原先使用「连续两日」，与 `aggregator.js` 实际比较窗口内首尾快照日（`dates[0]` 与 `dates[dates.length - 1]`）的口径不一致。
3. `SimpleBarChart` 在 `<svg role="img">` 内嵌套了无 `role="list"` 父级的 `role="listitem"` 语义，且 `LineAreaChart` 焦点命中框的 `aria-label` 仅包含日期缺少对应数值，影响辅助技术读屏准确性。
4. 现有 `analytics-sparse-empty.e2e.test.js` 未直接覆盖非零单平台粉丝曲线的渐变止点属性，需以独立测试文件补齐。

## 证伪方式

1. **端到端断言证伪**：新增 `analytics-chart-polish.e2e.test.js`，断言单平台非零 YouTube 与 TikTok 粉丝图渐变 `<stop>` 的 `stop-color` HTML 属性为 `null` 且 `--omnimux-social-stop-color` 设置正确、`SimpleBarChart` 使用 `role="group"` 且无 `role="listitem"` 后代、`LineAreaChart` 命中矩形 `aria-label` 包含日期与格式化数值、中英文 `anaFollowerNoOverlapNote` 口径对齐；任意一条失败即证伪。
2. **真实浏览器证伪**：在 `ego-browser` 中加载编译后的 `AnalyticsTab` 与 `DESIGN.md` 双主题令牌，实测 YouTube 单平台粉丝曲线计算后 `stopColor` 为 `rgb(255, 0, 0)`、TikTok 在暗/亮主题下分别为 `rgb(176, 178, 255)` 与 `rgb(79, 70, 229)`，且读屏属性与截图均正确。

## 免调研声明

本任务仅针对 `omnimux-social` 既有图表组件进行 4 处细节精修，完全复用既有 `DESIGN.md` v3.0 令牌与 `dsh-ui-kit` 组件，不新增依赖或变更跨插件公共契约与数据结构，无需额外开源对标调研。

## 目标与范围

1. `plugins/plugins/omnimux-social/src/client/styles.js`：`.omnimux-social-analytics-svg-stop` 读取 `var(--omnimux-social-stop-color, var(--omnimux-accent-solid, var(--dsw-alias-brand-primary)))`。
2. `plugins/plugins/omnimux-social/src/client/analytics/SvgChart.jsx`：
   - `LineAreaChart` 渐变 `<stop>` 改为 `className="omnimux-social-analytics-svg-stop"` + `style={{ '--omnimux-social-stop-color': color }}`（无自定义色时 `undefined`）。
   - `LineAreaChart` 提取 `formatReadoutAt(idx)` 复用于读数条与命中矩形 `aria-label`；交互态 `<svg>` 使用 `role={isSingle ? 'img' : 'group'}`。
   - `SimpleBarChart` 使用 `<svg role="group">` 与柱组 `role="graphics-symbol"`（移除 `role="listitem"`）。
3. `plugins/plugins/omnimux-social/src/client/locales.js`：将 `anaFollowerNoOverlapNote` 中英文对齐窗口首尾两日口径。
4. 新增 `plugins/plugins/omnimux-social/src/client/analytics-chart-polish.e2e.test.js`，不改动既有测试文件。

## 验收口径

- `omnimux-social` 构建与全量分析测试、`verify:stages`、`verify:dsw-tokens`、`guard:popover`、`lint:i18n`、`test:ui`、`verify-anti-slop.test.mjs`、`prepush:check` 全绿。
- 真实浏览器双主题核验通过并记录 `docs/evidence/social-analytics-chart-polish-qa.json`。
- 完成真实撤回失败、恢复通过验证并记录在下方 `## 回归验证`。

## 回归验证

### LineAreaChart 命中矩形 aria-label 缺少数值及渐变止点与读屏角色回归

- 输入范围：`SvgChart.jsx` 中 `LineAreaChart` 焦点命中矩形 `aria-label`、单系列渐变 `<stop>` 自定义属性 `--omnimux-social-stop-color`（YouTube `#FF0000` 与 TikTok `var(--omnimux-accent-solid, ...)`）及 `SimpleBarChart` 的 `role="group"` / `role="graphics-symbol"` 语义。
- 性质：命中矩形 `aria-label` 须同时包含日期与格式化数值；渐变止点不得直接写 `stop-color` 表现属性；交互式 `<svg>` 不得嵌套无列表父级的 `role="listitem"`。
- 属性用例：`plugins/plugins/omnimux-social/src/client/analytics-chart-polish.e2e.test.js`
- 撤回后失败：临时将 `SvgChart.jsx` 中 `aria-label={formatReadoutAt(idx)}` 撤回为 `aria-label={String(labels[idx] || "")}` 后运行 `node --test src/client/analytics-chart-polish.e2e.test.js`，断言 `'11-23' !== '11-23  4.00%'` 失败（退出码 `1`）。
- 恢复后通过：恢复代码后运行同一命令，全部 2/2 通过（退出码 `0`）。

## 兄弟路径排查

- 排查 `omnimux-social` 客户端所有 `<svg role="img">` 与 `anaFollowerNoOverlap` 引用：仅 `AccountCard.jsx` 的纯静态平台图标使用 `role="img"`（无焦点子节点，合理保留）；`AnalyticsChartsSection.jsx` 与 `AnalyticsKpiGrid.jsx` 共同消费更新后的 `anaFollowerNoOverlapNote` / `anaFollowerNoOverlapTag`；`analytics-sparse-empty.e2e.test.js` 与 `analytics-tab.e2e.test.js` 零改动通过。
