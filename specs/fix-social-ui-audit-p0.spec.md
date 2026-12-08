# 社媒运营工作台六维 UI/UX 审计 P0/P1 修复规格说明

- 追踪 Issue：[#783](https://github.com/omnimux-ai/omnimux-client/issues/783)
- 覆盖范围：`packages/dsh-ui-kit`（`DropdownSelect` 前缀支持）及 `plugins/omnimux-social` 全 5 个工作台视图（账号矩阵、内容发布、数据分析、风控守卫、运行环境）

## 目标与核心契约

1. **筛选器语义可读性与工具栏对齐**：`DropdownSelect` 支持可选 `prefix` 属性，收起态清晰展示筛选维度前缀（平台、分组、状态、阶段、类型、可见），同时维持下拉首项为规范值 `全部`；`RiskGuardTab` 对齐标准 `FilterBar` 左搜索右筛选布局。
2. **加载态、离线态与筛选空态分级**：区分首次加载骨架屏、本地服务离线 / 侧车停止横幅与真实空账号状态，避免冷启动时误显示全 0 告警数字；搜索/筛选无命中时提供重置筛选按钮并支持中文平台名与分组检索。
3. **弹窗生命周期、未保存守卫与操作并发锁**：所有异步 `ConfirmModal` 在请求完成前保持开启并展示 `confirmLoading`；`PublishHubTab` 在切换顶栏标签时通过 CSS 类保活草稿并阻止未保存误丢弃；`AccountInspectorDrawer` 与 `AddAccountModal` 在未保存编辑或等待登录时阻止误关；按记录/账号维度维护独立并发锁。
4. **发布校验与操作可逆性**：视频/图文模式强校验对应媒体附件，`resolveBatchCapabilities` 纳入单号覆盖能力，`PublishRecordList` 支持草稿编辑与失败/历史记录复用，固定右侧操作列宽并补齐容器查询响应式断点与 9:16 预览全览。
5. **数据分析与风控操作安全性**：`AnalyticsTab` 补齐加载/错误重试与竞态安全的防抖搜索，CSV 导出同步界面排序且输出纯数值并移除注释头；深浅主题采用高对比图表 Token；`RiskGuardTab` 展示 `retryAfterMs` 冷却倒计时、暴露 HTTP 200 `{ ok: false }` 探针失败、`释放锁` 增加二次确认、人工覆盖默认恢复 `warming` 并由开关显式控制熔断清理，审计日志展示中文可读事件。
6. **无障碍与多语言规范**：消除 `AccountCard` 嵌套交互角色与非标准硬编码底色（保留 `.omx-stage-sticky` 规范吸顶滚动契约），增加 `prefers-reduced-motion` 支持与 390px 窄屏顶栏安全边距，修正 `lint:i18n` 与双语文案键一致性。

## 旧标准变更

因 P0 审计修复主动收紧无障碍交互、异步确认安全性、发布媒体必填校验及中文化展示规范，以下既有测试断言已同步更新至新产品契约：

- `plugins/plugins/omnimux-social/src/client/social-stage.e2e.test.js` :: `renders real SocialStage DOM: SearchField live filters & clears, FilterBar uses 全部, keyboard card selection opens drawer, and tab switch works`
- `plugins/plugins/omnimux-social/src/client/account-batch-actions.test.js` :: `supports card & table multi-select, Shift range select, floating batch bar & inline network pills`
- `plugins/plugins/omnimux-social/src/client/publish-split-layout.test.js` :: `opens drawer from records before entering compose, stays on records on cancel, selects across platforms, edits per-account overrides, and submits grouped drafts cleanly`
- `plugins/plugins/omnimux-social/src/client/publish-split-layout.test.js` :: `clamps narrowed batch visibility to public when combining private-capable and public-only platforms and keeps record drawer preview styles`
- `plugins/plugins/omnimux-social/src/client/publish-async-ui.test.js` :: `closes confirm modals immediately while network is pending, displays queued badge with disabled delete, preserves headless on retry, and polls until settled`

## 回归验证

### 发布视频及图文模式的必填媒体与账号覆盖校验

- 输入范围：TikTok、X 与 YouTube 等多平台发布草稿，分别传入空媒体列表与合法视频/图片附件及单账号 `mode` 覆盖配置。
- 性质：`video` / `image` 模式无兼容媒体时 `validateAccountDraft` 必须返回 `valid === false` 并标出 `missing_video` / `missing_image`；`resolveBatchCapabilities` 在单号已覆盖至兼容模式时不再报告批量模式冲突。
- 属性用例：`plugins/plugins/omnimux-social/src/client/ui-audit-p0.test.js`
- 撤回后失败：撤回 `publish-draft-state.js` 媒体缺失拦截后运行 `node --test plugins/plugins/omnimux-social/src/client/ui-audit-p0.test.js`，`enforces media requirements by mode and eliminates false missing_content blocks when valid media exists` 在第 26 行报 `AssertionError: true !== false`（空媒体视频草稿误通过校验），退出码 `1`。
- 恢复后通过：恢复修复后重新运行 `node --test plugins/plugins/omnimux-social/src/client/ui-audit-p0.test.js`，4 项用例全部通过，退出码 `0`。

### 数据看板 CSV 纯数值与界面排序一致性导出

- 输入范围：包含千位以上播放量、表格按降序重排作品行与公式前缀标题（`=SUM(A1)`）的数据看板快照。
- 性质：`buildAnalyticsCsv` 与 `buildTopPostsCsv` 导出结果不得包含 `#` 注释头或 `K` 缩写字符串，必须按传入的排序结果输出纯数值并保留公式注入中和前缀。
- 属性用例：`plugins/plugins/omnimux-social/src/client/ui-audit-p0.test.js`
- 撤回后失败：临时恢复 `# Top Posts` 注释行并运行 `node --test plugins/plugins/omnimux-social/src/client/ui-audit-p0.test.js`，第 98 行 `exports raw unformatted numeric CSV values matching active table sort without # comment lines` 报 `AssertionError: CSV must omit # metadata comment lines`（`true !== false`），退出码 `1`。
- 恢复后通过：恢复修复后重跑同一命令，4 项用例全部通过，退出码 `0`。

### 全工作台离线容错、弹窗异步确认、风控冷却与响应式收敛

- 输入范围：JSDOM + React 挂载 `SocialStage`，模拟 503 离线恢复、中文平台检索空态、抽屉未保存关闭、代理端口 99999 越界校验、草稿 `Edit` 与未保存丢弃拦截、Analytics 骨架屏及 500 重试、`RiskGuardTab` 倒计时与 `{ ok: false }` 探针失败。
- 性质：离线/停止态不显示误导全 0，异步 `ConfirmModal` 完成前保持开启与加载态，人工覆写默认 `stage: 'warming'` 与 `clearExitBreaker: false`，且筛选空态均可直接重置。
- 原回归：`plugins/plugins/omnimux-social/src/client/ui-simplify.test.js`
- 覆盖边界：JSDOM 挂载与构建产物验证了全部交互状态机、表单校验、请求载荷及响应式 CSS 规则；真实桌面端 Electron 宿主的实时进程托管与社交平台真实账号后台采集/发布需在接入真实本地侧车环境后端到端复验。
