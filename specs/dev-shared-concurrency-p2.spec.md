# 共享 Dev 并发防冲突 P2 遗留项加固

关联 Issue：#1735。

## 背景与目标

PR #1724 合入后，独立复审记录了 5 项非阻塞 P2 后续加固点：

1. **P2-A**：`runtime-lease.claim` 与 `sync-queue.lock` 在死进程回收窗口仍依赖 `renameSync` / `unlinkSync`，极端并发下存在竞态；同时 `dev-runtime-lease.mjs --exec` 的信号转发未防 `ESRCH`。
2. **P2-B**：`sync-to-app.sh --no-wait` 在环境变量含 `OMNIMUX_LOCK_WAIT_SECONDS` 时会被重执行的 `dev-runtime-lease.mjs` 覆盖为等待；`profile-lock-archive.py` 的 `_parse_wait_seconds` 未限定严格十进制格式。
3. **P2-C**：`dev-sync-queue.mjs` 在 `waitMs === 0` 时被 `waitMs || DEFAULT_WAIT_MS` 误转为 `--wait 900`，且未剥离 `OMNIMUX_LOCK_WAIT_SECONDS`。
4. **P2-D**：`dev-sync-queue.mjs --home <custom>` 在未传 `--no-restart` 时仍会尝试重启全局 `OmniMux Dev`；队列回读合并后的插件名需再次经 `normalizePlugins` 校验。
5. **P2-E**：次级重启/解锁入口（`reload-dev-app.mjs`、`dev-app-unlock.mjs`）仍沿用 `devLaunchEnv()`，未清除 7 项 `DSH_*` 数据目录与会话覆盖；`evaluateDevRestartNeed` 在指定单插件时跳过了其它已加载或声明插件与快照 `dsh-ui-kit` 检查，且 `rendererHealthy === false`、`releaseChannel !== 'development'`、`bootErrorCount: NaN`、`hostMtimeSec === null` 未 fail-closed；`sync-to-app.sh` 物化 `dsh-ui-kit` 时 `rsync -a` 保留了较旧源时间戳。

## 开源对标与方案决策

豁免外部开源对标调研：本改动仅加固仓库既有本机运维脚本，复用系统内核 `flock(2)` 与既有 `sanitizedDesktopLaunchEnv()`，不引入新依赖、公共协议或 UI 改动。

- **持久 `flock(2)` 锁文件**：在 `plugins/scripts/profile-lock-archive.py` 新增 `flock-hold` 与 `reclaim-stale-lease` 两个子命令，锁文件永不 `unlink`，由内核在持有进程退出或被 `SIGKILL` 后自动释放，消除死进程回收时的 `renameSync` TOCTOU 窗口。
- **显式 `--no-wait` 优先**：`sync-to-app.sh` 重执行 `dev-runtime-lease.mjs` 时显式传入 `--no-wait` 或 `--wait <sec>` 并 `env -u OMNIMUX_LOCK_WAIT_SECONDS`；`dev-sync-queue.mjs` 的 `buildIsolatedSyncInvocation` 在 `waitMs === 0` 时输出 `--no-wait` 并剥离 `OMNIMUX_LOCK_WAIT_SECONDS`。
- **自定义 `--home` 隔离**：`defaultRunConditionalRestart` 对比规范化路径与默认 `~/.omnimux-dev`，不一致时返回 `skipped-custom-home`，不触碰全局开发版。
- **次级入口与健康判定收敛**：`reload-dev-app.mjs` 与 `dev-app-unlock.mjs` 统一传 `sanitizedDesktopLaunchEnv()`；`evaluateDevRestartNeed` 始终覆盖清单、请求与磁盘声明插件并检查 `.materialize-snapshots/plugins/dsh-ui-kit` 时间戳；`sync-to-app.sh` 在替换受管 `dsh-ui-kit` 前刷新 `package.json` 与 `lib/index.js` 时间戳。

## 旧标准变更

- `plugins/scripts/dev-runtime-lease.test.mjs` :: `dev-runtime-lease never steals a live-PID claim file even when older than 10s`
  - 原断言：手工写入含 JSON `pid`/`token` 的 `runtime-lease.claim` 文件，断言 `acquireDevRuntimeLease` 返回 `contention` 并保留 JSON `token`。
  - 必须改的理由：`runtime-lease.claim` 已由 JSON 文件锁迁移为永不删除的内核持久 `flock(2)` 锁文件，锁归属由内核文件描述符持有，不再写入或读取 JSON `token`。
  - 新期望证据：更名为 `dev-runtime-lease never steals a held flock claim file even when older than 10s and reclaims after SIGKILL`，启动真实 `profile-lock-archive.py flock-hold` 持有锁并将 mtime 拨回 60s 以前，断言返回 `contention` 且锁文件保留；`SIGKILL` 持锁进程后立即再次获取成功。
- `plugins/scripts/dev-sync-queue.test.mjs` :: `dev-sync-queue never steals a live-PID sync-queue.lock even when older than 10s`
  - 原断言：手工写入含 JSON `pid`/`token` 的 `sync-queue.lock` 文件并推进时钟断言超时且保留 JSON `token`。
  - 必须改的理由：`sync-queue.lock` 已迁移为内核持久 `flock(2)` 锁文件（真实 `flock-hold` + `SIGKILL` 恢复测试迁移至已导入 `child_process` 的 `plugins/scripts/dev-runtime-lease.test.mjs` 以遵守测试静态导入规范），不再存在 JSON `token`。
  - 新期望证据：本文件更名为 `dev-sync-queue fails closed on symlinked sync-queue.lock without unlinking`，验证软链锁文件 fail-closed 且不误删目标；真实 `flock-hold` 不抢占及 `SIGKILL` 后恢复由 `plugins/scripts/dev-runtime-lease.test.mjs` 实测覆盖。

## 回归验证

### 持久 `flock` 认领锁不得在持有期间被抢占

- 输入范围：真实 `profile-lock-archive.py flock-hold` 持有 `runtime-lease.claim`（mtime 拨回 60s 以前），伴随死 PID 陈旧 `runtime-lease.json`。
- 性质：内核 `flock` 仍被存活进程持有时不得回收或删除 `runtime-lease.claim`，竞争方必须返回 `contention`；持锁进程被 `SIGKILL` 后下一次获取立即成功。
- 属性用例：`plugins/scripts/dev-runtime-lease.test.mjs`
- 撤回后失败：在内存将 `plugins/scripts/profile-lock-archive.py` 中 `_reclaim_stale_lease` 的 `fcntl.flock(claim_fd, fcntl.LOCK_EX | fcntl.LOCK_NB)` 暂替换为无操作并运行 `node --test --test-name-pattern 'never steals a held flock claim file' plugins/scripts/dev-runtime-lease.test.mjs`，退出码为 1，`AssertionError [ERR_ASSERTION]` 报 `actual: true, expected: false`。
- 恢复后通过：写回修复后同一用例 1/1 通过，完整文件通过，退出码为 0。

### 同步队列 `waitMs=0` 透传 `--no-wait` 且剥离 `OMNIMUX_LOCK_WAIT_SECONDS`

- 输入范围：`buildIsolatedSyncInvocation` 传入 `waitMs: 0` 且环境含 `OMNIMUX_LOCK_WAIT_SECONDS: '300'` 及同步覆盖环境变量。
- 性质：必须输出 `--no-wait`（而非 `--wait 900`）并剥离 `OMNIMUX_LOCK_WAIT_SECONDS`。
- 属性用例：`plugins/scripts/dev-sync-queue.test.mjs`
- 撤回后失败：在内存将 `plugins/scripts/dev-sync-queue.mjs` 中 `effectiveWaitMs === 0` 分支退回 `(waitMs || DEFAULT_WAIT_MS)` 并运行 `node --test --test-name-pattern 'isolates Prod, validates plugin names, and strips dangerous env vars' plugins/scripts/dev-sync-queue.test.mjs`，退出码为 1，`AssertionError [ERR_ASSERTION]` 报 `actual: false, expected: true`。
- 恢复后通过：写回修复后同一用例 1/1 通过，完整文件通过，退出码为 0。

### 指定单插件重启仍检测其它宿主与快照 `dsh-ui-kit` 漂移

- 输入范围：`evaluateDevRestartNeed` 传入 `plugins: ['omnimux-assets']`，同时 `omnimux` 宿主入口变更、快照目录 `dsh-ui-kit` mtime 晚于 `processStartEpochSec`、仅前端变化且 `hostMtimeSec` 为 `null`，或清单含 `rendererHealthy: false` / `safeMode: true` / `releaseChannel: 'production'` / `bootErrorCount: 'NaN'`。
- 性质：作用域重启不得漏检其它已加载/已声明插件与共享 UI kit 的宿主变更，异常或不可信清单均须 fail-closed 触发重启。
- 属性用例：`plugins/scripts/app-restart.test.mjs`
- 撤回后失败：在内存将 `plugins/scripts/app-restart.mjs` 退回仅检查 `requested` 的旧分支并运行 `node --test --test-name-pattern 'checks full manifest, snapshot dsh-ui-kit mtime' plugins/scripts/app-restart.test.mjs`，退出码为 1，`AssertionError [ERR_ASSERTION]` 报 `actual: { action: 'skip', reason: 'up-to-date' }` 与预期 `hostChanged: ['omnimux']` 不一致。
- 恢复后通过：写回修复后同一用例 1/1 通过，完整文件通过，退出码为 0。

### 解锁入口剥离 `DSH_*` 数据目录与会话覆盖

- 输入范围：`unlockDevApp` 在父进程环境同时携带 `DSH_HOME`、`DSH_DESKTOP_NEXT_HOME`、`DSH_PROFILE` 与 `ELECTRON_RUN_AS_NODE` 时拉起 `OmniMux Dev`。
- 性质：传递给 `open` 的环境必须剔除全部 `DSH_*` 覆盖与 `ELECTRON_RUN_AS_NODE`。
- 属性用例：`plugins/scripts/dev-app-unlock.test.mjs`
- 撤回后失败：在内存移除 `plugins/scripts/dev-app-unlock.mjs` 中传递给 `launchApp` 的 `env: sanitizedDesktopLaunchEnv()` 并运行 `node --test --test-name-pattern 'strips DSH_\\* overrides alongside ELECTRON_RUN_AS_NODE' plugins/scripts/dev-app-unlock.test.mjs`，退出码为 1，`AssertionError [ERR_ASSERTION]` 报 `actual: '/wrong/dsh', expected: undefined`。
- 恢复后通过：写回修复后同一用例 1/1 通过，完整文件通过，退出码为 0。
