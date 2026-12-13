# 修复 omnimux-social 表格单行字段超长换行问题

## 背景与范围

在「高成效作品排行」表格中，`作品标题` 单元格仅对 `<td>` 设置了 `max-width: 260px`，缺少内层块级单行省略约束与 `white-space: nowrap`；在 `dsh-ui-kit` `<Table>` 默认 `table-layout: auto; width: 100%` 下，超长英文/中文标题会多行折行并把行高撑高。本次一并修复同插件表格的兄弟路径：`高成效作品排行` 的 `作品标题`、`平台`、`账号`、指标与 `发布时间` 列，`平台数据明细` 的 `平台` 列，以及 `账号环境` 列表视图（`AccountTable.jsx`）的账号主名称、handle、分组、环境、代理及操作列。

涉及文件：
- `plugins/plugins/omnimux-social/src/client/styles.js`
- `plugins/plugins/omnimux-social/src/client/analytics/AnalyticsTablesSection.jsx`
- `plugins/plugins/omnimux-social/src/client/AccountTable.jsx`
- `plugins/plugins/omnimux-social/src/client/table-single-line.e2e.test.js`

## 假设

在 `table-layout: auto; width: 100%` 的表格中，仅给 `<td>` 设置 `max-width` 无法阻止内容换行，而仅给 `<td>` 设置 `white-space: nowrap` 会撑宽整列最小宽度；将超长文本收口到带 `display: block; width: fit-content; max-width: ...; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;` 的内层文本容器，并给数值/日期/平台/短标签与行内弹性容器补齐 `white-space: nowrap` 与 `flex-wrap: nowrap`，即可在不破坏原始 DOM 文本与 CSV 导出的前提下，让宽屏与窄屏下的所有表格单行字段严格保持单行并通过 `title` 悬停展示完整内容。

## 证伪方式

在真实无头 Chromium 中注入完整 `dsh-ui-kit`（`Table.module.css`、`DataTable.module.css`、`Button.module.css`、`Badge.module.css`）及 `omnimux-social` 样式并渲染包含超长英文+Emoji标题、无空格连续中文标题、无空格长 ASCII 串、长账号名/代理标签/多词平台名的 `AnalyticsTablesSection` 与 `AccountTable`，分别在亮/暗双主题及桌面宽屏（1280px）与窄容器（720px）下实测几何布局。若任一长文本行高高于单行基线行高超过 1–2px、超长文本未产生水平溢出截断（`scrollWidth <= clientWidth`）、行内按钮/标签发生折行，或 `title` 属性与完整原文本不一致，即证伪上述假设。

验证命令：`node --test plugins/plugins/omnimux-social/src/client/table-single-line.e2e.test.js`

## 回归验证

### 高成效作品排行与账号列表长字段单行折行

- 输入范围：包含 230+ 字符英文含 Emoji 标题、无空格连续中文标题、无空格长 ASCII 串、长 `@handle`、`WeChat Channels` 多词平台、时间戳，以及 `AccountTable` 长显示名/分组/环境名/代理标签与延迟徽标；覆盖亮/暗双主题与 1280px 桌面/900px/720px 窄容器。
- 性质：所有表格单行字段严格维持单行行高（与短标题基线误差 ≤ 1–2px），超长文本内层水平截断并显示省略号且不溢出单元格右内边距（保留焦点环空间），同时保留完整 DOM 原文与 `title` 悬停提示，行内标签/图标与操作按钮不折行。
- 属性用例：`plugins/plugins/omnimux-social/src/client/table-single-line.e2e.test.js`
- 撤回后失败：暂存 `styles.js`、`AnalyticsTablesSection.jsx` 与 `AccountTable.jsx` 修复改动后构建并运行 `node --test plugins/plugins/omnimux-social/src/client/table-single-line.e2e.test.js`，真实无头 Chromium 断言失败：`lightDesktop: post row 0 height 157px drifted from single-line baseline 49px`（退出码 1）。
- 恢复后通过：恢复上述 3 个文件修改并重跑同一命令，亮色桌面、暗色桌面、900px 中屏与 720px 暗色窄容器下全部断言通过（1 pass / 0 fail，退出码 0）。
- 兄弟路径：同步排查并修复 `平台数据明细` 平台列 `.omnimux-social-table-inline-row` 防折行、`高成效作品排行` 指标与发布时间列 `.omnimux-social-table-num` 防折行，以及 `账号环境` 列表视图 `AccountTable.jsx` 的主名称、handle、分组、环境、代理与操作列；`PublishRecordList.jsx`、`AccountCard.jsx` 与 `AnalyticsKpiGrid.jsx` 经核对已具备单行省略与 `title` 提示。
