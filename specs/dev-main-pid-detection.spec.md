# 桌面主进程识别排除 Electron RunAsNode 后台子进程

- Issue：[#1293](https://github.com/omnimux-ai/omnimux-client/issues/1293)
- 目标：修复单实例 OmniMux Dev 运行时，其自身以 `ELECTRON_RUN_AS_NODE=1` 拉起的 `host.js` / CLI 等子进程被三处兄弟检测逻辑误判为第二个开发版实例（`shared-instance`），导致受控重启与合并后宿主重载失败。

## 假设

1. 桌面 GUI 主进程命令行仅包含应用二进制与可选 Electron 参数（如 `--user-data-dir=...`），不含 `--type=`、JS 脚本入口或 `--expose-internals` / `--max-http-header-size=` / `--require` / `--import` / `--eval` / `-e` / `--print` / `-p` 等 Node 子进程参数。
2. 在 `plugins/scripts/dev-launch-env.mjs` 抽取单一共享判定函数 `isDesktopMainProcessCommand(command, executablePrefix)`（口径对齐 `app/dsh-desktop-next/src/desktop-installer-quit.ts`），并同步接入 `plugins/scripts/reload-dev-app.mjs`、`plugins/scripts/app-restart.mjs` 与 `plugins/scripts/dev-smoke.mjs`，可在排除后台子进程误报的同时完整保留真实多窗口并发冲突拦截（如两个不同 `--user-data-dir` 的主进程）。

## 证伪方式

1. 若 `node --test plugins/scripts/dev-launch-env.test.mjs plugins/scripts/app-restart.test.mjs plugins/scripts/dev-smoke.test.mjs plugins/scripts/worktree-delivery.test.mjs` 任一失败（含未分类 skip），或对真实单实例运行态探测返回数量不等于 `1`，则假设不成立。
2. 若临时撤回 `isDesktopMainProcessCommand` 中对 Node 子进程脚本与参数的过滤后，上述四份定向测试未能以断言失败退出非零，则回归用例无效。

## 回归验证

### 共享主进程判定（含空格路径与参数值防误伤）
- 输入范围：桌面 GUI 主进程命令行（裸二进制、`--user-data-dir=/tmp/qa-run`、`--user-data-dir=/tmp/profile.js`、`--remote-debugging-port=9229`、`--inspect=0`）与非主进程命令行（含空格路径 `OmniMux Dev.app/.../lib/host.js`、`plugin-cli.js`、`desktop-cli.mjs`、`pnpm.cjs`、`--expose-internals`、`--require`、`--import=`、`--eval`、`-e`、`--print`、`-p`、`--type=renderer`、`Helper.app`、外层 shell、跨正式/开发包、前缀碰撞二进制）
- 性质：GUI 主进程全部判定为 `true`，辅助与 Node 后台子进程全部判定为 `false`，且选项值含 `.js` 不触发误杀
- 属性用例：`plugins/scripts/dev-launch-env.test.mjs`
- 撤回后失败：移除 `NODE_CHILD_SCRIPT_RE` 与 `NODE_CHILD_FLAG_RE` 守卫后运行 `node --test --test-name-pattern=isDesktopMainProcessCommand plugins/scripts/dev-launch-env.test.mjs` → exit `1`（`AssertionError: 不应识别为 GUI 主进程: .../lib/host.js`）
- 恢复后通过：恢复后重跑同命令 → exit `0`

### app-restart 排除宿主与 CLI 子进程
- 输入范围：同一开发版二进制下的 GUI 主进程、shell 包装、`--type=renderer` 渲染子进程、`host.js`、`plugin-cli.js` 与 `desktop-cli.js`
- 性质：`inspectMainPids` 仅返回 GUI 主进程；单实例与自身 `host.js` 子进程共存时 `restartDesktopApp('dev')` 正常完成重启而不误报 `shared-instance`；真实双 GUI 主进程仍返回 `shared-instance`
- 属性用例：`plugins/scripts/app-restart.test.mjs`
- 撤回后失败：移除 `NODE_CHILD_SCRIPT_RE` 与 `NODE_CHILD_FLAG_RE` 守卫后运行 `node --test --test-name-pattern="app-restart does not report shared-instance" plugins/scripts/app-restart.test.mjs` → exit `1`（`AssertionError: Expected values to be strictly equal`）
- 恢复后通过：恢复后重跑同命令 → exit `0`

### dev-smoke 存活校验拒绝后台子进程
- 输入范围：`runtime-health.json` 清单分别对应 `host.js` 后台子进程命令行与真实 Dev GUI 主进程命令行
- 性质：`verifyHealthProcessLiveness` 对 `host.js` 子进程返回 `alive: false`，对真实 Dev GUI 主进程返回 `alive: true`
- 属性用例：`plugins/scripts/dev-smoke.test.mjs`
- 撤回后失败：移除 `NODE_CHILD_SCRIPT_RE` 与 `NODE_CHILD_FLAG_RE` 守卫后运行 `node --test --test-name-pattern=verifyHealthProcessLiveness plugins/scripts/dev-smoke.test.mjs` → exit `1`（`AssertionError: Expected values to be strictly equal`）
- 恢复后通过：恢复后重跑同命令 → exit `0`

### reload-dev-app 实例计数与受控重启
- 输入范围：单实例 Dev GUI 主进程与其 `host.js` 后台子进程共存场景，以及真实双 GUI 主进程并发场景
- 性质：`verifiedDevMainPids` 仅返回 GUI 主进程（`verifiedDevAppPids` 仍保留全部包内进程），单实例正常执行优雅重启，双 GUI 实例仍拒绝重启并返回 `shared-instance`
- 属性用例：`plugins/scripts/worktree-delivery.test.mjs`
- 撤回后失败：移除 `NODE_CHILD_SCRIPT_RE` 与 `NODE_CHILD_FLAG_RE` 守卫后运行 `node --test --test-name-pattern="不误报 shared-instance" plugins/scripts/worktree-delivery.test.mjs` → exit `1`（`AssertionError: host.js 子进程不应被算作第二个开发版实例`）
- 恢复后通过：恢复后重跑同命令 → exit `0`
