# Fix Social Login Completion Loop, Implicit 1:1 Browser Environment & Account Delete Cleanup (#777)

## Scope

1. Fix the interactive login-import completion loop (`useLoginSession`, `AddAccountModal`, `AccountInspectorDrawer`, `redact`, `accounts/store`, `login-flow`, `dispatcher`, `styles`) so completing platform sign-in reliably persists the account, auto-closes the modal, surfaces errors cleanly inside the dialog and above modal backdrops (`z-index: 1200`), and tolerates transient polling or post-login probe failures.
2. Converge social accounts and browser isolation to an implicit 1:1 model (`AddAccountModal`, `AccountInspectorDrawer`, `AccountsMatrixTab`, `dispatcher`, `login-flow`, `pibrowse-driver`, `consistency`, `locales`, `index`): remove manual container selection dropdowns from account creation and inspection, auto-provision 1:1 environments on account creation when runtime is ready, sync proxy updates down to bound environments, and clean up orphaned new-account profiles on failed/cancelled logins.
3. Deduplicate proxy selector labels across `AddAccountModal` and `AccountInspectorDrawer` via shared `formatProxyOptionLabel` so `host:port` named proxies never render `host:port:port`.
4. Synchronously stop, trash, and purge exclusive underlying browser environments upon single or batch account deletion (`deleteProfile !== false`), skipping shared legacy profiles while surface-warning on cleanup failures.

## Acceptance Criteria

- Completing interactive sign-in recovers across 1 to 4 transient polling errors during saving, exits `settling` cleanly on terminal `404` or persistent failure with inline alert and re-enabled action buttons, renders Toast above modal overlays (`z-index > 1000`), and auto-closes `AddAccountModal` on completion.
- `GET /omnimux/social/accounts/login/:id` returns HTTP 200 for legitimate accounts with mid-word `sk-...` CDN avatar URLs and strips OAuth query tokens from `detected.url` without false-positive HTTP 500 `secret-redaction-guard` errors, while preserving blocking on real standalone secrets.
- `AddAccountModal` and `AccountInspectorDrawer` omit container selection dropdowns, render deduplicated proxy labels (`203.0.113.10:12324`), show friendly platform state (`正在保存账号` without raw UUIDs), and update delete confirmation copy to reflect synchronous browser environment removal.
- Single and batch account deletion automatically stop, trash, and purge unshared browser environments (skipping shared profiles or opt-out flags, and warning without failing account deletion when runtime is offline).

## 假设

1. 将前端轮询从并发 `setInterval` 收敛为带代际取消和有限重试的 `setTimeout` 链、提高 Toast 层级，并在服务端收敛 `sk-` 词界误判与 OAuth 查询参数清洗，消除登录成功后弹窗卡在写入态的阻塞问题。
2. 删除账户时检查剩余账号是否仍引用同一 `profileId`，可保证只清理被删除账号独占的底层环境而不会误删历史共享环境。

## 证伪方式

- 在工作树内分别撤回三类核心修复并固定新增属性测试用例，验证可复现原始业务断言失败；恢复全部修复后重跑全量测试及构建后真实 Chromium 验收通过。

## 回归验证

### 前端登录轮询单错停表与提示遮挡

- 输入范围：`useLoginSession` 在 `settling` 态经历 `1..4` 次瞬态 HTTP 500 轮询失败后恢复 `completed`、连续第 `5` 次或 `404` 终态失败、取消后延迟到达的旧轮询响应，以及 `STYLES` 中 `.omnimux-social-toast` 层级。
- 性质：瞬态抖动自动重连并在完成后触发一次 `onLoggedIn` 关闭弹窗；终态失败必退出 `settling` 切为 `error` 并在弹窗内展示错误提示；Toast `z-index` 严格大于弹窗遮罩（`1000`）。
- 属性用例：`plugins/plugins/omnimux-social/src/client/login-env-lifecycle.test.js`
- 撤回后失败：运行 `node --test src/client/login-env-lifecycle.test.js`（仅撤回 `.omnimux-social-toast` 为 `z-index: 600`），断言 `toast z-index must exceed Modal mask 1000, got ... z-index: 600` 失败（退出码 1）；继续撤回 `use-login-session.js` 瞬态重试与错误态迁移后运行同一命令，用例超时未完成关窗闭环失败（退出码 1）。
- 恢复后通过：恢复两处核心修复后运行 `node --test src/client/login-env-lifecycle.test.js`，`2/2` 全部通过（耗时约 `1068ms`，退出码 0）。

### 服务端防泄漏误杀及删号未同步清理专属环境

- 输入范围：由 `fast-check` 生成的含词中 `sk-<16..24>` 路径头像 CDN URL 与含 `access_token=`/`session_token=` 的登录回调 URL、真实泄露串、异常 `enrichAccounts`、超时 `finalProbe`，以及独占/共享/离线/拒绝删除时的单删与批量删号组合。
- 性质：合法词中 `sk-` 与登录页 URL 经 `HTTP GET /accounts/login/:id` 稳定返回 `200 completed` 且脱敏保留完整头像，真实密钥仍被 `containsLeakedSecret` 拦截；独享环境在删号时按 `stop -> trash -> purge` 顺序清理，共享或离线场景安全降级而不阻塞删号。
- 属性用例：`plugins/plugins/omnimux-social/src/accounts/login-env-lifecycle.test.js`
- 撤回后失败：撤回 `src/redact.js` 词界负向后顾与 `src/dispatcher.js` 删号清理后运行 `node --test src/accounts/login-env-lifecycle.test.js`，两项用例均失败（退出码 1）：第 1 项在 `login-env-lifecycle.test.js:131` 因合法头像 `.../tasksk-aaaaaaaaaaaaaaaa/avatar.jpeg` 被误判为 `null` 而断言失败；第 2 项在 `login-env-lifecycle.test.js:256` 因 `profileCleanup` 为 `undefined`（未触发清理）而断言失败。
- 恢复后通过：恢复 `src/redact.js` 与 `src/dispatcher.js` 后运行 `node --test src/accounts/login-env-lifecycle.test.js`，`2/2` 全部通过（耗时约 `314ms`，退出码 0）。

### 代理选项端口重复拼接与弹窗容器暴露

- 输入范围：由 `fast-check` 生成的 IPv4 与端口在 `hostPort`（名称已含 `host:port`）、自定义名称与空名称三种模式下的代理条目，并在 `AddAccountModal` 与 `AccountInspectorDrawer` 验证。
- 性质：`formatProxyOptionLabel` 对 `host:port` 命名代理不得重复拼接 `:${port}`，添加弹窗与详情抽屉均不展示人工选择容器下拉框。
- 属性用例：`plugins/plugins/omnimux-social/src/client/login-env-lifecycle.test.js`
- 撤回后失败：将 `src/client/platforms.js` 中 `formatProxyOptionLabel` 退回无条件拼接 `${name || host}:${port}` 后运行 `node --test src/client/login-env-lifecycle.test.js`，用例在 `login-env-lifecycle.test.js:400` 失败并输出 `AssertionError [ERR_ASSERTION]: duplicate port in "0.0.0.0:1024:1024"`（退出码 1）。
- 恢复后通过：恢复 `formatProxyOptionLabel` 后运行 `node --test src/accounts/login-env-lifecycle.test.js src/client/login-env-lifecycle.test.js`，`4/4` 全部通过（退出码 0）。
