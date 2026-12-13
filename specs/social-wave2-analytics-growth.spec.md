# Wave 2: 数据分析作品增长轨迹、健康诊断、分页控件与采集/探活加固

关联 Issue: `#938`

## 假设

1. 在 `analytics/store.js` 为每条作品持久化受控上限的真实历史点序列（`history[]` 上限 60 条，缺省归一化为 `[]`，绝不伪造历史基线），并在 `analytics/aggregator.js` 中基于真实历史计算单作增长增量（`viewsDelta` / `likesDelta` / `viewsRate` / `windowHours`）、作品健康诊断（`zero_views` / `stalled` / `surging`）、跨快照真实交集粉丝净增（`followerDiff`，仅对比首尾日均存在快照的账号交集并附 `comparedAccountCount`）以及多作品对比（`compareWorks`，支持 2–5 条），可在零外部付费 API 下为运营提供可信赖的复盘与异动排查依据。
2. 在客户端引入可复用的 `PaginationBar`（同时服务于数据分析作品表与发布中心记录列表，默认每页 20 条）、`WorkCompareCard`（勾选 2–5 条作品横向对比）以及不透明滑出抽屉 `WorkGrowthDrawer`（单作指标卡 + 历史快照明细 + 单作 CSV 导出），同时保留作品表首列纯标题文本与主表 CSV 导出列结构兼容，可消除长列表一次性渲染拥挤并提供闭环增长洞察。
3. 将采集器升级为支持繁体数字（`萬`/`億`）、抖动节奏滚动并结合连续 2 轮无新作品/无高度增长早停、TikTok 图文标题 `imagePost.title` 与 `originCover` 提取、YouTube 繁体频道与 `lockup` 播放量解析，同时硬化 `login-probe.js`（容器仅停止时保留原有 `logged_in` 而非降级 `unknown`、支持经 `sessionPool` 静默探测、识别快手 `kuaishou.server.webday7_st` 与 TikTok `/about` 访客跳转、按账号执行指数退避），能显著降低多账号采集与状态巡检的误报和封控风险。

## 证伪方式

1. **存储、增量、交集粉丝与多作对比证伪**：在 `src/analytics/wave2-analytics-growth.test.js` 新增并验证：① 单作品连续写入 >60 个历史点时严格截断保留最新 60 条，同日无变化合并、同日增量追加，单点作品的 `growth` 保持 `null`；② 首尾日账号集合不同时，`followerDiff` 仅取交集账号作差（无交集时返回 `null`）；③ 准确判定 `zero_views`（播放 0）、`surging`（增幅显著）与 `stalled`（>=24h 无新增播放）；④ `compareWorks` 对 <2 或 >5 条输入报错，对 2–5 条输出对齐的领先标记；⑤ `GET /analytics/works/:workId/history`、`POST /analytics/compare` 与 `social_analytics`（`work_history`/`compare_works`）双面返回一致结果；⑥ `buildWorkHistoryCsv` 正确防公式注入。
2. **采集器与静默探活证伪**：扩展 `src/analytics/collectors/collectors.test.js` 与新建 `src/accounts/login-probe.test.js`，验证：① `parseHumanCount` 解析 `1.5萬` / `2.3億`；② 连续 2 步零新增且页面高度无变化时滚动提前停止；③ TikTok `imagePost.title` / `originCover` 与 YouTube 繁体文本准确抽取；④ `probeAccountLogin` 对停止的 `logged_in` 容器保持 `logged_in`、支持 `silentProbe` 走 `sessionPool`、捕获快手 `webday7_st` 与 TikTok `/about`、并遵守 `30s -> 60s -> 120s -> 300s` 失败指数退避。
3. **UI 交互、演示与全仓门禁证伪**：产出 `ui-demo/social-wave2-analytics-growth-demo.html` 在真实 `ego-browser` 下验证亮/暗双主题、窄屏 `390px`、多选对比卡片与滑出趋势抽屉打开态；在 `src/client/wave2-analytics-ui.e2e.test.js` 验证健康筛选、2–5 条对比卡片、趋势抽屉 + 单作历史 CSV 导出、分析表与发布记录共用 `PaginationBar`；运行 `omnimux-social` 构建/单测及全套门禁与 `bundle-lock.mjs` / `workspace-check.mjs`。

## 验收范围与交付清单

- 采集与探活后端：`src/analytics/collectors/{common,tiktok,youtube}.js`、`src/accounts/{login-flow,login-probe}.js`
- 存储、聚合与接口：`src/analytics/{store,aggregator,service}.js`、`src/http-routes.js`、`src/dispatcher.js`、`src/index.js`、`dsh.manifest.json`、`README.md`、`plugins/docs/contracts/plugin-agent-tools-inventory.md`
- 客户端组件与页面：`src/client/PaginationBar.jsx`、`src/client/analytics/{WorkCompareCard,WorkGrowthDrawer,AnalyticsTablesSection,AnalyticsTab,csv}.*`、`src/client/PublishHubTab.jsx`、`src/client/{api,locales,styles}.*`
