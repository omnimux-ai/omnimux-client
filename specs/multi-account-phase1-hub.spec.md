# 多账号与多平台统一入口收口规格（Phase 1，Closes #541）

## 假设

按照「复杂留给系统，体验留给用户」与「一概念一入口、UI-Only 计费边界、双面契约同源」原则，实施 Phase 1（PR 1）重构后，可解决多插件账号视角割裂、0 额度用户被拦截、未定义设计 Token 债务与冗余侧栏重复问题：

1. **共享原语（`plugins/packages/dsh-ui-kit`）**：
   - 新增 `dsh-ui-kit/social-platforms`（`CANONICAL_PLATFORMS`、`normalizePlatformId`、`toAnalyticsPlatformId`、`getPlatformMeta`），统一 `twitter -> x` 与 `wechat_channels -> wechat-channels` 归一化规则，清除未定义 `--dsw-platform-*` Token 依赖。
   - 新增 `dsh-ui-kit/social-seat`，将 `omnimux-publish/src/shared/social-seat.js` 提升为共享包原语，`omnimux-publish` 原路径改为薄重导出以保持向后兼容。

2. **中枢协议对齐（`plugins/plugins/omnimux`）**：
   - 在 `mount.js` 既有的 `omnimuxAccounts` Cordis Seam 上保留 `list({ provider })` 并补充只读 `seats()`（受 `omnimux_accounts_list` 门控）；`POST /omnimux/accounts/:id/renew` 永久保持 UI-Only，绝不暴露给 Seam 或 Agent 工具面。
   - `GET /omnimux/accounts` 返回行显式保障 `provider` 字段存在，便于前端与跨通道准确分流；分析常数模块接入统一平台归一化辅助函数，对外请求 Zernio 仍保持 `twitter` 线协议键。

3. **统一账号总控台（`plugins/plugins/omnimux-accounts`）**：
   - 宿主工具 `accounts_list` 与 `accounts_update_group` 取消 `tiktok_direct` 硬编码，支持聚合 `tiktok_direct` 与 `zernio` 两路官方通道账号（单路故障透出 `provider_errors`、局部降级不伪造数据），继续拒绝 Agent 修改 `agent_usable`（`account-permission-owner-only`）。
   - 前端 `api.js` 对 `listAccounts`、`listAllAccounts`、`getSeats`、`patchAccount`、`disconnectAccount`、`renewAccountSeat` 统一传入 `{ precheck: false }`，确保零额度用户仍可查看、改组、解绑或手动续期冻结席位。
   - 新增 `SeatSummaryBar.jsx` 与 `AccountInspectorDrawer.jsx`（展示归属通道、席位到期日、宽限期天数、续期预览、TikTok 发布能力徽章以及 `ConfirmModal` 保护的 UI-Only 续期操作）；`AccountCard` / `AccountTable` 透出通道与席位冻结标记；`ConnectModal` 保持无未上线渠道占位与错误脱敏。
   - 清理 `styles.js`（由 49 处降至 1 处）与 `platforms.js`（4 处清零）历史未定义 `--dsw-*` Token，在 `plugins/scripts/dsw-token-baseline.json` 将 `omnimux-accounts` 收敛至仅保留全站 `.omx-stage-sticky` 契约强制要求的 1 处 `--dsw-bg` 回退（`count: 1`）。

4. **垂直消费收口（`plugins/plugins/omnimux-publish`、`plugins/plugins/omnimux-analytics`）**：
   - `omnimux-publish/src/accounts.js` 保留展示态容错降级，同时新增 Fail-Closed 的 `readOverlayForAuthorization()`，提交与授权校验链遇损坏 `accounts.json` 直接抛出 `account-policy-unavailable` 错误；`hubtools.js` 优先经 `ctx.get('omnimuxAccounts')` Seam 读取账号。
   - `PublishStage.jsx` 退休重复的 `AccountsSidebar` 管理面与 `STAGE_VIEWS` 双 Tab 切换，将管理账号统一跳转至 `omnimux-accounts:library`，仅保留 Composer 内 `AccountPanel.jsx` 轻量目标勾选器；`omnimux-analytics` 对齐平台规范化并共用单一账号入口。

若以上改造落实，所有多平台账号、席位计费、授权与能力管理将在 `omnimux-accounts` 形成单一权威工作台，0 额度锁死与静默覆盖隐患消除，设计 Token 与工具清单保持全绿一致。

## 证伪方式

1. **构建与单测**：在隔离工作树执行 `corepack pnpm --dir plugins --filter dsh-ui-kit check`、`corepack pnpm --dir plugins run build:all` 与 `omnimux`、`omnimux-accounts`、`omnimux-publish`、`omnimux-analytics` 全量单测及 E2E 测试全部通过。
2. **一坑一测试双向证伪**：分别验证 ① 回退 `omnimux-accounts/src/client/api.js` 的 `{ precheck: false }` 时 0 额度测试用例真实失败；② 回退 `omnimux-publish/src/accounts.js` 的 `readOverlayForAuthorization()` 时损坏 `accounts.json` 授权用例真实失败；③ 回退 `omnimux-accounts/src/index.js` 多 Provider 聚合并仅查单一通道时 Zernio 聚合及部分降级用例真实失败；恢复后全绿。
3. **静态与契约门禁**：`verify:dsw-tokens`（`omnimux-accounts` 基线从 53 收敛为仅 1 处 `.omx-stage-sticky` `--dsw-bg` 契约回退）、`verify:tools`、`test:agent-tools`、`verify:stages`、`verify:stage-scroll`、`verify:stage-inset`、`check:boundaries`、`test:gates`、`verify-test-standard-declarations.mjs`、`verify-fix-regression-test.mjs`、`bundle-lock.mjs`、`workspace-check.mjs --check` 与 `git diff --check` 全部零违规通过。
4. **实机浏览器验收**：在独立 `ego-browser` TaskSpace 验证亮/暗双主题、`1440x900` 桌面与 `390x844` 窄屏、抽屉与确认弹窗开启态、无水平溢出、零中文中点分隔符与零控制台错误。

## 旧标准变更

- `plugins/plugins/omnimux-accounts/src/client/api.test.js` :: `fixes every account operation to tiktok_direct and filters same-name foreign rows`
  - 原断言要求 `listAccounts({ provider: 'zernio', platform: 'tiktok' })` 忽略入参并强制重写为 `provider=tiktok_direct` 且丢弃 `zernio` 行。
  - 变更理由：Phase 1 统一账号总控台需同时接入 `tiktok_direct` 与 `zernio` 两路真实通道并允许显式按 provider 操作。
  - 新期望证据：修改为验证显式传 `provider` 时路由与过滤按指定通道生效（省略时保持向后兼容默认 `tiktok_direct`），并新增 `listAllAccounts()` 聚合两路真实账号及各自 `provider` 标识的断言。

- `plugins/plugins/omnimux-accounts/src/client/api.test.js` :: `keeps list polling passive and rechecks a denied account edit on user retry`
  - 原断言要求在 `window.__omnimuxQuota.ensureQuota()` 返回余额不足时前端预检拦截 `listAccounts()` 与 `patchAccount()` 并直接返回 `402`。
  - 变更理由：零额度状态下用户必须仍能查看账号列表、解绑释放槽位或查看冻结席位；额度校验应由服务端实际请求决定，`quotaGuard` 须传 `{ precheck: false }`。
  - 新期望证据：修改为验证 `listAccounts`、`listAllAccounts`、`getSeats`、`patchAccount`、`disconnectAccount`、`renewAccountSeat` 均向 `ensureQuota` 传入 `precheck === false`，在 `balance === 0` 时不阻断列表读取、解绑与续期请求，且服务端返回 `402` 时仍透出充值提示。

- `plugins/plugins/omnimux-publish/src/client/AccountsSidebar.disconnect.test.js` :: `*`
  - 原断言（含模块顶层 `openDisconnect` 辅助函数断言及 4 条 `AccountsSidebar disconnect interaction` 用例：`cancels without DELETE, then deletes the selected same-name account and refreshes GET`、`uses a synchronous lock for duplicate confirms and retains the failed account for retry`、`allows another account to be disconnected after a successful close, including StrictMode remount checks`、`does not update state when a late DELETE callback resolves after unmount`）直接挂载并测试已退休的 `omnimux-publish/src/client/AccountsSidebar.jsx`。
  - 变更理由：按 Phase 1 单一账号管理入口设计，`omnimux-publish/src/client/AccountsSidebar.jsx` 已随组件整文件退休移除，`PublishStage` 与 Composer 统一通过 `window.__omnimuxWorkbench.open({ tabId: 'omnimux-accounts:library' })` 跳转账号中心；全量断开确认、同步锁、失败保留、StrictMode 与卸载安全回归测试已完整迁入统一账号中心。
  - 新期望证据：同等 4 项断开与异步竞态用例已由 [accounts-section-disconnect.test.js](plugins/plugins/omnimux-accounts/src/client/accounts-section-disconnect.test.js) 在 `omnimux-accounts` 全量覆盖并扩展了跨 `provider=zernio` 精确路由断言；同时 `omnimux-publish` 侧新增 [publish-account-handoff.test.js](plugins/plugins/omnimux-publish/src/client/publish-account-handoff.test.js) 验证 `PublishStage` 与 `AccountPanel` 的账号中心跳转与卸载安全性（均验证通过）。

- `plugins/plugins/omnimux-publish/src/client/AccountsSidebar.seat.test.js` :: `renders zero seat UI and preserves legacy 402 error text when billing_mode is off`
  - 原断言在 `AccountsSidebar` 渲染 `billing_mode=off` 无席位模式行为。
  - 变更理由：`AccountsSidebar` 已退休，席位管理与 `billing_mode` 展示统一迁入 `omnimux-accounts`（`SeatSummaryBar` + `AccountInspectorDrawer`）。
  - 新期望证据：在 `omnimux-accounts/src/client/seat-and-drawer.test.js` 验证 `billing_mode=off` 隐藏席位条且保留错误透出，`omnimux-publish` 侧改为验证 Composer `AccountPanel` 与 `handleManageAccounts` 跳转行为。

- `plugins/plugins/omnimux-publish/src/client/AccountsSidebar.seat.test.js` :: `supports zero-credit account loading, manual seat renewal with sync lock, 402 quota notify/retry, disabled 90d limit item, non-renewable frozen guard, and cap-blocked authorize`
  - 原断言在 `AccountsSidebar` 内测试零额度加载、席位续期同步锁、402 充值回调与 90 天上限禁用项。
  - 变更理由：席位续期与账号授权管理已集中到 `omnimux-accounts` 统一工作台，`omnimux-publish` 仅在 Composer `AccountPanel` 展示禁用原因与跳转引导。
  - 新期望证据：在 `omnimux-accounts/src/client/seat-and-drawer.test.js` 完整覆盖零额度加载、UI-Only 续期确认、402 配额提示、`SOCIAL_SEAT_RENEW_LIMIT` 与冻结状态防护，并验证通过。

- `plugins/plugins/omnimux-publish/src/client/accounts-capability-badges.test.js` :: `AccountsSidebar renders capability badges to distinguish same-name accounts (including handleless rows)`
  - 原断言挂载 `AccountsSidebar` 检查同类账号能力徽章展示。
  - 变更理由：`AccountsSidebar` 已退休，能力徽章在 `omnimux-publish` Composer `AccountPanel` 与 `omnimux-accounts` 总控台中保留渲染。
  - 新期望证据：在 `accounts-capability-badges.test.js` 改为验证 Composer 内的 `AccountPanel` 正确渲染 `Direct post` / `Inbox draft` / `No publish scope` 能力徽章，同时在 `omnimux-accounts` 测试验证卡片与抽屉能力徽章渲染。

- `plugins/plugins/omnimux-publish/src/client/stage-callbacks.test.js` :: `PublishStage switches between publish and accounts views and jumps from composer to accounts`
  - 原断言点击 `stage.view.accounts` Tab 并在同页内挂载 `[data-testid="accounts-sidebar"]`。
  - 变更理由：Phase 1 移除 `PublishStage` 双 Tab 与内嵌侧栏，管理账号与 Composer 的跳转入口改为调用 `window.__omnimuxWorkbench.open({ tabId: 'omnimux-accounts:library' })` 进入统一账号中心。
  - 新期望证据：修改为验证 `PublishStage` 不再挂载内嵌 `AccountsSidebar`，点击页面顶部「管理账号」与 Composer 空态 CTA 均调用 `window.__omnimuxWorkbench.open({ tabId: 'omnimux-accounts:library' })`。

- `plugins/plugins/omnimux-publish/src/client/ux-overhaul-publish.test.js` :: `AccountPanel and AccountsSidebar expose Sign-in CTA when hub returns 401`
  - 原断言同时挂载 `AccountPanel` 与 `AccountsSidebar` 检查 401 登录引导按钮。
  - 变更理由：`AccountsSidebar` 已退休，401 登录引导在 `omnimux-publish` 侧由 `AccountPanel` 承担，账号管理登录引导在 `omnimux-accounts` 承担。
  - 新期望证据：保留对 `AccountPanel` 401 登录引导 CTA 的完整断言，移除对已退休 `AccountsSidebar` 的直接导入。

- `plugins/plugins/omnimux-publish/tests/e2e/publish-tiktok-flow.e2e.test.mjs` :: `restores StageViewSwitch (publish / accounts) inside sticky header and mounts AccountsSidebar`
  - 原断言正则匹配 `PublishStage.jsx` 导出 `STAGE_VIEWS = ['publish', 'accounts']`、`StageViewSwitch` 与 `<AccountsSidebar>`。
  - 变更理由：Phase 1 收口 `omnimux-publish` 为专注内容发布的单一工作台视图，账号全量管理跳转至 `omnimux-accounts:library`。
  - 新期望证据：修改为验证 `PublishStage.jsx` 不再内嵌 `AccountsSidebar` 或 `STAGE_VIEWS`，且提供跳转 `omnimux-accounts:library` 的管理账号入口。

- `plugins/plugins/omnimux-publish/tests/e2e/publish-tiktok-flow.e2e.test.mjs` :: `upgrades AccountsSidebar search control to SearchField and binds handleTabKey on StageViewSwitch`
  - 原断言正则检查已退休 `AccountsSidebar.jsx` 内的 `SearchField` 及 `StageViewSwitch` 键盘事件绑定。
  - 变更理由：`AccountsSidebar.jsx` 与 `StageViewSwitch` 已随单入口收口退休，`handleTabKey` 本身及发布筛选 Tab 键盘行为仍在。
  - 新期望证据：改为验证 `PublishStage` / `PublishControlBar` 保留 `handleTabKey` 键盘导航行为，账号搜索栏由 `omnimux-accounts` 的 `FilterBar`（`SearchField`）承载。

- `plugins/plugins/omnimux-accounts/src/tools.test.js` :: `omnimux-accounts tools lifecycle`
  - 原断言仅向 `omnimuxAccounts.list` 查询 `{ provider: 'tiktok_direct' }`，并将 `zernio` 账号 `acc_zernio` 视为非法跨源行拒绝改组。
  - 变更理由：Phase 1 将 `omnimux-accounts` 升级为统一多通道账号中心，默认同时聚合 `tiktok_direct` 与 `zernio` 两条官方通道并允许按通道更新分组，同时继续拒收缺少 `provider` 或未知通道行以及 Agent 擅自修改 `agent_usable`。
  - 新期望证据：改为验证 `accounts_list` 默认聚合 `tiktok_direct` 与 `zernio` 账号、支持 `provider` 过滤、允许修改两路官方通道账号分组，并继续对 `acc_missing` / `acc_unknown` 报 `account-provider-mismatch` 及对 `agent_usable` 报 `account-permission-owner-only`。

- `plugins/plugins/omnimux-accounts/src/client/ux-overhaul-accounts.test.js` :: `ConnectModal drops late connect/verify callbacks after close and verifyConnect preserves newer watchers`
  - 原 Case 3 `fetch` mock 拦截所有含 `/accounts` 的请求并假设 `useAccounts()` 初始 `refresh()` 只发 1 次请求，从而在 `verifyCount === 2` 时挂起等待 `verifyConnect`。
  - 变更理由：`useAccounts().refresh()` 在 Phase 1 会并发拉取 `tiktok_direct`、`zernio` 与 `/omnimux/accounts/seats`，而单平台 `verifyConnect('tiktok', ...)` 仅轮询 `tiktok_direct`。
  - 新期望证据：将 Case 3 与 Case 4 的 `fetch` mock 显式区分 `/omnimux/accounts/seats`（返回 `billing_mode: 'off'`）与 `?provider=zernio`（返回空列表），保留 `verifyCount === 2` 对 `provider=tiktok_direct` 的并发竞争挂起及全部原有竞态断言不减弱。
