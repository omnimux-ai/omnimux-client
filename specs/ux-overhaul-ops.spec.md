# 运营与增长域插件 UX 重构规格（PR 2C-2：omnimux-accounts + omnimux-analytics + omnimux-publish + omnimux-pibrowse + omnimux-tiktok-selection，Closes #432）

## 假设

按照「复杂留给系统，体验留给用户」原则（系统能判断的不留给人、此刻没用的不出现、能替人做的直接做、同一件事处处一样、按下去有回应再按能收回、不打断人手上的事、常用的好做、会丢东西的难误碰、界面自己说明自己）以及 UI 极简克制与文案规范（禁用中点分隔符、移除未交付功能承诺与冗余成功复读、破坏性操作统一确认、错误显式可恢复），对运营与增长域 5 个插件实施重构：

1. **账号管理（`plugins/plugins/omnimux-accounts`）**：
   - 移除 `ConnectModal` 与 `EmptyState` 中未上线的 `COMING_PLATFORMS`（「即将支持」）展示，页头去除冗长 `subtitle`，将平台 Tab 全选标签统一为 `t('all')`（「全部」），并将授权按钮文案收口为简洁动宾短语（`完成授权`）。
   - `use-accounts.js` 导出 `snapshotConnectBaseline` 与 `findConnectedChange` 并通过 `useAccounts()` 暴露 `verifyConnect`，支持重授权回流与状态识别；打开授权页后通过 `watchConnect` 定时轮询检测授权落地，点击「完成授权」触发一次即时校验请求（`verifyConnect`），未检测到时留在弹窗内通过 `role="alert"` 提示，并将 HTTP 500 等技术细节映射为面向用户的错误提示。
   - 统一以 `ConfirmModal` 保护单选与批量断开操作，卡片补齐多选框与 `重新授权` 入口，去除内联嵌套确认泡与 Show-Don't-Tell 占位 banner；筛选空结果提供一键清空筛选操作。

2. **数据分析（`plugins/plugins/omnimux-analytics`）**：
   - 将 `no_accounts`、`no_data`、`unauthorized`、`fetch_failed` 统一纳入阻断空态并仅在非空时显示筛选栏；同步按钮在无账号或未登录时禁用；导出按钮改接 `PageHeader` 的 `actions` 插槽并在无数据/加载中/阻断态时禁用。
   - 移除未交付的 `inbox`（「即将推出」）Tab 与界面中点分隔符；用国际化文本替代 `⚠` 与原始 `lastError` / `hint.detail` 开发术语；补齐英文图表分档键值确保英文界面零中文残留。

3. **内容发布（`plugins/plugins/omnimux-publish`）**：
   - 补全列表表头、平台角标与 8 项指标列的 ZH/EN 双语，消除英文视图中文混杂；支持点击列表「发布时间」「状态」排序，自动隐藏全 `'-'` 指标列。
   - 对全量草稿删除补充 `ConfirmModal` 二次确认；作品编写器基于表单指纹追踪脏状态并在离开未保存草稿时提供「继续编辑 / 放弃修改 / 保存并退出」三态确认弹窗；`fetchFeedData` 区分未登录与接口错误并在账号侧栏提供可恢复登录按钮；清理冗余单条重试/删草稿成功 Toast，收敛未定义样式 Token `--dsw-alias-bg-elevated` 至 `--dsw-alias-bg-layer-2`。

4. **指纹浏览器（`plugins/plugins/omnimux-pibrowse`）**：
   - 后端 `installer.js` / `dispatcher.js` / `index.js` 增加 `AbortSignal` 与 `cancel_install`（仅在 `downloading` 阶段可取消，立即复位为 `idle` 并清理 `.part` 临时文件，绝不中断 `extracting` 阶段；保持 8 个宿主工具数量与契约清单同步）。
   - 前端补齐全量 EN/ZH 双语与 4 字无连接词 Top Tabs（`配置管理 / 代理规则 / 扩展团队 / 运行环境`），维度筛选与创建选择器使用语义占位；回收站视图隐藏不适用筛选并增加 `清空回收站` `ConfirmModal`，删配置与重置硬件指纹均受 `ConfirmModal` 保护；域名规则编辑切换增设未保存放弃确认；代理诊断与团队审计日志改为结构化表格并将原始 JSON 收进折叠 `<details>`；各未启动空态直给启动/环境入口，下载仅在 `downloading` 态暴露取消按钮。

5. **TikTok 跟爆选品（`plugins/plugins/omnimux-tiktok-selection`）**：
   - 后端新增受宿主会话鉴权（`auth: 'required'`）与 `realpathSync` 路径边界限制的 `GET /omnimux/tiktok-selection/assets/media/:itemId/:slotId` 媒体流路由，严格校验白名单 MIME 并附带 `X-Content-Type-Options: nosniff`；前端素材工坊直接渲染真实 `<img>`、`<video controls>` 与结构化脚本卡片。
   - 三闸筛选提交改为非阻塞（`awaitCompletion: false`）并支持 2 秒轮询与可见「停止任务」按钮；证据抽屉展示结构化核验指标并将原始 JSON `.omnimux-ttsel-evidence-pre` 收进默认折叠 `<details>`；选品库重置立即重查，删词条、删定时任务与恢复默认设置均补齐 `ConfirmModal`，定时执行按行锁定 `runningScheduleId`，空提交按钮禁用。
   - 修复 `scan-ui-gates` 全部 `[UI01]`/`[UI02]` 违规（原生按钮与 JSX 内联样式）、`<Badge variant="danger">` -> `error`、删除确认弹窗失效属性（`description`/`loading` -> `message`/`confirmLoading`）、样式 `@media` 重复块与 Stage `--dsw-bg` 别名，保留 6 项既定 Top Tabs 与发现页既有契约。

若以上改造落实，5 个运营与增长域插件可实现完整双语、可预测确认防护、非阻塞实时控制、真实素材回显与零 UI 门禁违规。

## 证伪方式

1. **静态与契约门禁**：在任务工作树运行 `corepack pnpm --dir plugins run build:all`、`node scripts/bundle-lock.mjs`、`node scripts/workspace-check.mjs --check`、`cd app && corepack yarn typecheck`、`scan-ui-gates.mjs`（5 个目标插件 0 违规）、`verify:dsw-tokens`、`verify:tools`、`verify:stages`、`verify:stage-scroll`、`lint:i18n`、`check:boundaries`、`verify-test-standard-declarations.mjs`、`verify-fix-regression-test.mjs` 与 `git diff --check`。
2. **单测与双向对照**：5 个插件全部原有单元测试与本次新增 UX 回归及安全测试（`ux-overhaul-accounts.test.js`、`ux-overhaul-analytics.test.js`、`ux-overhaul-publish.test.js`、`ux-overhaul-pibrowse.test.js`、`installer.test.js`、`ux-overhaul-tiktok-selection.test.js`、`ux-overhaul-media-route.test.js`）全数通过；关键修复通过真实 DOM 状态与路由断言验证可判别失败。
3. **高保真演示与 Dev 实测**：`ui-demo/ux-overhaul-ops-demo.html` 经 `ego-browser` 亮/暗双主题 1280px/390px 交互核验；合并后同步本地 Dev 并实际复核关键流程。

## 旧标准变更

- `plugins/plugins/omnimux-accounts/src/client/connect-modal-ui.test.js` :: `renders platform grid, coming channels strip and row-oriented cards in styles.js`
  - 原断言要求 `STYLES` 包含 `.omnimux-accounts-coming-strip` 规则并在测试名中绑定即将上线渠道条。
  - 变更理由：遵循「此刻没用的就不出现」与禁止展示未交付能力原则，移除 `ConnectModal` 中的未上线渠道展示区域，改为断言 `ConnectModal.jsx` 不再渲染 `omnimux-accounts-coming-section`（并在 `ux-overhaul-accounts.test.js` 验证无 `COMING_PLATFORMS` 残留）。

- `plugins/plugins/omnimux-accounts/tests/e2e/connect-modal-flow.spec.js` :: `renders dedicated coming channels strip for secondary channels`
  - 原断言要求 `ConnectModal.jsx` 渲染 `.omnimux-accounts-coming-section` 与 `.omnimux-accounts-coming-strip`。
  - 变更理由：与上方一致，移除未交付渠道预告条后改写为反向守护断言，确保 `ConnectModal.jsx` 与 `EmptyState.jsx` 均不渲染未上线渠道列表（目录常量 `COMING_PLATFORMS` 仍完整保留供后续接入）。

- `plugins/plugins/omnimux-accounts/src/client/stage-ux-spacing.test.js` :: `passes subtitle to PageHeader in AccountsStage`
  - 原断言要求 `AccountsStage.jsx` 向 `<PageHeader>` 传入 `subtitle={t('subtitle')}`。
  - 变更理由：贯彻界面简洁原则、避免页头冗余解释性副标题，改为简洁标题并在用例中显式验证不再传入 `subtitle`。

- `plugins/plugins/omnimux-accounts/src/client/stage-ux-spacing.test.js` :: `formats platform Tabs with simplified "平台" and standard localized labels`
  - 原断言要求 `FilterBar.jsx` 平台 Tabs 首项使用 `t('platform')`（「平台」）。
  - 变更理由：配合平台统一筛选短命名标准与 UI 收敛契约 `AC-2`，平台全选标签统一为 `t('all')`（「全部」），避免「平台」歧义标签。

- `plugins/plugins/omnimux-publish/src/client/usePublishFeed.test.js` :: `executeSingleRetry triggers task retry and shows toast`
  - 原断言期望单条任务重试成功后调用 Toast 输出 `'已下发重试'`。
  - 变更理由：遵循「Show, Don't Tell」原则，任务重试状态已在列表徽章实时更新，去除成功复读 Toast 并在原用例断言 `toast === ''`（失败错误 Toast 保持不变）。

- `plugins/plugins/omnimux-publish/src/client/usePublishFeed.test.js` :: `executeDeleteDraft handles success and failure`
  - 原断言期望删除单条草稿成功后调用 Toast 输出 `'已删除草稿'`。
  - 变更理由：草稿删除后列表行已即时移除，无需再弹成功复读 Toast，改为断言成功分支 `toast === ''` 同时保留失败分支报错断言与 `ux-overhaul-publish.test.js` 批量删草稿 ConfirmModal 校验。

- `plugins/plugins/omnimux-publish/src/client/usePublishFeed.test.js` :: `executeBatchDeleteDrafts deletes only drafts in selection`
  - 原断言期望批量删除草稿全部成功后调用 Toast 输出 `'已删除 2 条草稿'`。
  - 变更理由：遵循「Show, Don't Tell」原则，批量删除成功后列表已刷新并移除对应草稿行，不再弹窗复读正常成功回执（部分失败、空选择与异常仍保留明确报错/引导 Toast），改为断言无报错时 `toast === ''` 并在 `ux-overhaul-publish.test.js` 验证部分失败报错回执。

- `plugins/plugins/omnimux-publish/src/client/usePublishFeed.test.js` :: `executeBatchDeleteDrafts ignores selections that are no longer in the list`
  - 原断言期望批量删除已选草稿成功后调用 Toast 输出 `'已删除 1 条草稿'`。
  - 变更理由：与上方一致，遵循「Show, Don't Tell」契约去除无报错清理的成功复读 Toast，仅在部分失败或无有效草稿可删时保留反馈，并在原用例断言 `toast === ''`。
