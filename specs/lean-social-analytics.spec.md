# 社媒分析表格精简（#843 第二批）

沿用[冻结清单与行数](lean-retired-analytics.spec.md#frozen-counts)。第一批保留了 3,157 行生产代码。本批只改现用表格、唯一生产调用方 AnalyticsTab 和 CSV 实现。合计目标至多 3,136 行。保留请求序号、卸载保护、语言注册、旧数据格式、工具和 Host 接口。

作品排序由 AnalyticsTab 持有，平台排序在表格内独立维护。两表共享指标及表头，字段顺序、对齐、数值与日期显示不变。分别核对键盘、点击、aria-sort 和缺失值顺序。导出沿用 [#788 的数值与安全约束](fix-social-ui-audit-p0.spec.md)，独立导出函数仍可接收自定义列、排序参数或已排序的作品。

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

### 平台筛选把单日粉丝基线当成空结果

- 输入范围：一个 YouTube 账号在查询窗口内没有作品，仅有一天快照，粉丝分别为 31、0 或缺失。再加入同平台的第二个账号，其 42 名粉丝只来自窗口外快照和缓存。另测当天只有归档账号采样，活跃账号没有粉丝数或仅有缓存 31 的情况。通过真实聚合器构造看板，选择该平台，再搜索不存在的作品。
- 性质：一个可用快照足以展示平台行并导出。0 是有效值，缺失值和未命中作品的搜索仍展示筛选空态。两天才形成趋势的规则保持不变。
- 属性用例：`plugins/plugins/omnimux-social/src/client/ui-simplify.test.js`
- 撤回后失败：原条件仅检查趋势。`node --test --test-name-pattern='one day of snapshots|currently selected platform' plugins/plugins/omnimux-social/src/client/ui-simplify.test.js` 中两个有值样本均显示空态。隔离 Host 用两个账号和三条快照复现，单日平台 31 名粉丝不可见，双日平台可见。只检查平台汇总值时，第二个账号的缓存使缺失样本也被当作首日基线，新增回归断言失败。单看序列又会让归档账号的旧快照触发空平台行。同时检查序列和总数仍可能混用归档账号的采样和活跃账号的缓存。
- 恢复后通过：聚合器只为窗口内有有效值的平台保留快照序列。没有作品搜索词且首日序列非空、平台行有数值时，还要确认筛选范围内的账号均未归档。复跑上述命令 7 项通过。
- 兄弟路径：平台与账号共用空态判断。保留无账号、未采集、单日搜索无匹配以及真正缺少指标的空态。多日趋势下搜索无匹配作品时仍展示平台统计。不改历史快照及聚合器。
- 契约边界：平台序列不带采样账号 ID。筛选到同时包含归档和活跃账号的平台时，无法确定单日采样归属，因此沿用原来的筛选空态。精确选择活跃账号时，服务端按该账号 ID 筛选快照。

### 切换平台时不能把上个范围的首日快照当作新结果

- 输入范围：全部平台中 YouTube 有一日快照，TikTok 无记录。切换到 TikTok，保持读取待定，然后返回 503。
- 性质：筛选后仅当前响应的日期范围、平台及账号均与控件相符时，才可用首日快照代替筛选空态。
- 属性用例：`plugins/plugins/omnimux-social/src/client/ui-simplify.test.js`
- 撤回后失败：使用上一版仅检查粉丝数和序列的条件，`node --test --test-name-pattern='withholds a previous' plugins/plugins/omnimux-social/src/client/ui-simplify.test.js` 在新请求等待期间仍找到导出按钮。
- 恢复后通过：对照响应自带的范围字段，原输入重新运行通过。新请求失败后也不允许下载旧的首日平台表。
- 兄弟路径：在平台、账号与日期三项上检查同一响应范围。仍由请求序号处理过期响应，保留同步失败后当前范围内的数据。
