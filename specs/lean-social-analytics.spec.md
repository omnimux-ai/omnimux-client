# 社媒分析表格精简（#843 第二批）

沿用[冻结清单与行数](lean-retired-analytics.spec.md#frozen-counts)。第一批保留了 3,157 行生产代码。本批只改现用表格、唯一生产调用方 AnalyticsTab 和 CSV 实现。合计目标至多 3,136 行。保留请求序号、卸载保护、语言注册、旧数据格式、工具和 Host 接口。

AnalyticsTab 分别保存作品与平台的排序状态。切换条件后读取新数据时，表格可以暂时卸载，两组排序均保留。两表共享指标及表头，字段顺序、对齐、数值与日期显示不变。分别核对键盘、点击、aria-sort 和缺失值顺序。导出沿用 [#788 的数值与安全约束](fix-social-ui-audit-p0.spec.md)，独立导出函数仍可接收自定义列、排序参数或已排序的作品。

## 回归验证

### 只有平台数据时导出顺序与表格不符

- 输入范围：SocialStage 收到含作品或仅含平台统计的看板。平台播放量包括真实零值和五位数，作品含缺失指标和以等号开头的标题。
- 性质：下载行序应与当前导出的表格一致。有作品时优先导出作品，无作品时使用平台表。零值保留为 0，数值不缩写，缺失指标不伪造为零。
- 属性用例：`plugins/plugins/omnimux-social/src/client/analytics-tab.e2e.test.js`
- 撤回后失败：在第一批版本上运行 `node --test plugins/plugins/omnimux-social/src/client/analytics-tab.e2e.test.js`。按播放量升序时表格依次为 YouTube、TikTok，CSV 仍先写 TikTok，再写 YouTube。
- 恢复后通过：在导出入口传入两张表的排序结果，重跑同一命令，Node 22、24、25 均通过 4 项测试，行序与实际平台表一致。
- 兄弟路径：作品表已通过实际下载检查标题、零值、缺失值及顺序。独立调用的 `buildAnalyticsCsv`、`buildTopPostsCsv` 保留原参数，`ui-audit-p0.test.js` 覆盖排序、平台回退与自定义列。

### 同步完成后恢复了过期的筛选结果

- 输入范围：全部平台下开始同步，采集尚未返回就切到 YouTube。先完成筛选请求，再完成同步和随后的刷新。
- 性质：同步目标保持发起时的选择，结束时刷新当前筛选。表格内容和导出的来源应与当前筛选一致。
- 属性用例：`plugins/plugins/omnimux-social/src/client/ui-simplify.test.js`
- 撤回后失败：保留同步开始时捕获的刷新函数，执行 `node --test plugins/plugins/omnimux-social/src/client/{analytics-tab.e2e,ui-simplify}.test.js`，第三次读取展示 `all result 3`，期望为 `youtube result 3`。
- 恢复后通过：切换为当前筛选对应的刷新函数，以同一输入和命令复跑，13 项通过，三次查询依次为全部、YouTube、YouTube。
- 兄弟路径：筛选和重试仍使用本次渲染的查询条件。保留请求序号和卸载保护，旧请求成功与失败均不覆盖新结果。

### 切换筛选时旧表仍可导出

- 输入范围：YouTube 有一天的粉丝快照，TikTok 无记录，两者都没有作品。在全部平台中切换为 TikTok 或从 30 天切换到 7 天。等待新请求，再返回 503。
- 性质：请求等待中和失败后不能把上个筛选的数据按新条件导出。平台和作品排序相互独立，重新读取当前筛选后保留各自顺序。
- 属性用例：`plugins/plugins/omnimux-social/src/client/ui-simplify.test.js`
- 撤回后失败：保留旧 dashboard 时执行 `node --test --test-name-pattern='withholds a previous|one day of snapshots' plugins/plugins/omnimux-social/src/client/ui-simplify.test.js`，切换日期后仍可下载旧的 30 天结果。对照中的首日显示试验还会将已归档账号的快照和活跃账号的历史缓存混用。
- 恢复后通过：改变筛选时先清除旧结果，由现有占位和重试入口接管。撤回首日显示试验后复跑上述命令，9 项通过。
- 兄弟路径：账号、平台、时间和防抖搜索共用加载逻辑。同步后的静默刷新不清除相同筛选下已有的表格。请求序号与卸载保护继续生效。

## 已有数据与停止边界

无作品时，未筛选的看板仍可显示和导出首日平台数据，粉丝数 0 是有效样本。筛选到单个平台或账号后，如仅有一天快照、没有作品和趋势，保留原有筛选空态。多日趋势下仍展示平台统计。未改变存储、聚合与 HTTP 接口。

`social_accounts_manage` 可在其他入口归档账号，并留下历史快照。`buildAnalyticsDashboard` 按平台返回快照序列，粉丝总数则来自活跃账号的快照或缓存。平台序列不带采样账号 ID，且 SocialStage 传入的账号列表可能早于归档操作。试图仅在前端放开单日筛选，会把归档账号采样的 42 与另一个活跃账号缓存的 31 当作同一份统计。

测试固定了 31、0、缺失、仅缓存、归档、两者并存和页面账号列表过期的输入。要改变此空态，需能按账号核实窗口内的有效样本，涉及冻结范围外的聚合器，或引入额外明细请求。此次保留原契约。
