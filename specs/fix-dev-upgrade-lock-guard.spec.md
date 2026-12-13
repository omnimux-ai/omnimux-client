# 共享 Dev 升级事务锁门禁防并发物化与重启冲突

关联工单：#904

## 背景与根因

在共享 macOS Dev 升级过程中，`app/dsh-desktop-next/src/dev-upgrade-transaction.ts` 通过 `acquireDesktopDataOperationLock` 在 `<homeDir>-upgrade-control/data-directory/operation.lock` 持有互斥操作锁（`app/dsh-desktop-next/src/desktop-data-operation-lock.ts`）。然而其余会读写 `~/.omnimux-dev` 或拉起 `/Applications/OmniMux Dev.app` 的运维脚本与物化入口从未检查该锁文件：当升级处于多 GB 备份与校验窗口时，并行会话在 PR 合并后执行 `sync`、`restart dev`、`reload-dev-app`、`dev-app-unlock` 或 `dev-reset`，会直接写入 Dev profile 或重新拉起 Dev 进程，触发 `assertDevStopped` 或 `verifyArchive` 校验失败。

## 方案与兄弟路径排查

- **只读 Fail-Closed 锁检语义**：新增 `plugins/scripts/dev-upgrade-lock.mjs`，仅以只读、禁止符号链接跟随（`lstat` + `O_RDONLY | O_NOFOLLOW`）且上限 `8192` 字节的方式校验 `<homeDir>-upgrade-control/data-directory/operation.lock`，严格核对 `{ createdAt, id, operation, pid }` 契约及 `pid` 存活状态（不删除、不改写锁文件）。
- **放行与隔离边界**：仅在存有存活进程锁或遇到不安全/损坏/超大/符号链接锁状态时阻断；已退出死 PID 过期锁与切换完成后的纯 `active.json` 验收态（允许继续 `sync --dev` 与重启验收直到 `accept-dev`）保持放行；生产目标（`~/.omnimux`、`restart prod`）不受 Dev 升级锁影响。
- **兄弟入口全量覆盖**：`app/scripts/omnimux.mjs`（`restart dev`）、`plugins/scripts/app-restart.mjs`（`restartDesktopApp('dev')`）、`plugins/scripts/reload-dev-app.mjs`（`restartDevApp`）、`plugins/scripts/dev-app-unlock.mjs`（`unlockDevApp`）、`plugins/scripts/profile-lock-archive.py`（`check-locks` 与 `lock`，覆盖 `sync-to-app.sh` 与 `sync-stable.sh` 构建与写入前拦截，触发退出码 4）及 `app/scripts/omnimux-dev-reset.sh`（实跑退出码 3，`--dry-run` 给告警）。

## 回归验证

### 共享 Dev 升级锁在 6 个兄弟入口中的只读拦截与边界放行（含随机属性测试与真实锁互操作）

- 输入范围：通过 `fast-check` 与真实锁原语覆盖 `active`（存活 PID 与随机非空 `operation`）、`corrupt-json`（畸形 JSON）、`symlink`（控制目录或锁文件符号链接）、`oversized`（超过 `8192` 字节）、`dead-pid`（已退出子进程 PID）、`active-json-only`（仅含 `active.json` 待验收态），并联合驱动 `dev-upgrade-lock.mjs`、`app/scripts/omnimux.mjs`、`app/scripts/omnimux-dev-reset.sh`、`plugins/scripts/app-restart.mjs`、`plugins/scripts/reload-dev-app.mjs`、`plugins/scripts/dev-app-unlock.mjs`、`plugins/scripts/profile-lock-archive.py`、`plugins/scripts/sync-to-app.sh`、`plugins/scripts/sync-stable.sh` 及关联生产目标（`restart prod`、`.omnimux/profiles/omnimux`）。
- 性质：对任意目标 Dev 锁状态，只要存在存活 PID 持有的 `operation.lock` 或控制目录/锁目录/锁文件呈现符号链接、非常规文件、超限体积或非法 JSON/字段结构，6 个共享 Dev 入口均以非零状态（或 `dev-upgrade-in-progress`）停止于发信号、写文件、构建与 `open`/`osascript`/`pkill` 之前；已退出 PID 过期锁、纯 `active.json` 态与生产环境目标始终不被阻断，且全程不删除或改写锁文件。
- 属性用例：app/scripts/omnimux-paths.test.mjs
- 撤回后失败：在未修改 6 个生产脚本前执行 `node --test app/scripts/omnimux-paths.test.mjs plugins/scripts/app-restart.test.mjs plugins/scripts/dev-upgrade-lock.test.mjs` 退出码 `1`（21 pass / 7 fail，总 28 项）：`omnimux.mjs restart dev` 在 `fast-check` 第 3 轮对 `mode: "active"` 返回退出码 `0` 并输出重启成功；`omnimux-dev-reset.sh` 未输出升级锁报错；`app-restart` 对活跃锁与符号链接锁返回 `true`；`reload-dev-app` 返回 `'not-running'` 而非 `'dev-upgrade-in-progress'`；`profile-lock-archive.py check-locks` 在活跃锁下仍返回状态码 `10`。
- 恢复后通过：完成 `dev-upgrade-lock.mjs` 及 6 个兄弟入口修复后，重跑 `node --test app/scripts/omnimux-paths.test.mjs plugins/scripts/dev-upgrade-lock.test.mjs plugins/scripts/app-restart.test.mjs plugins/scripts/dev-app-unlock.test.mjs plugins/scripts/test-dx-pipeline.mjs plugins/scripts/verify-governance-registry.test.mjs scripts/verify-public-boundaries.test.mjs` 退出码 `0`，52/52 全部通过（0 skipped）；`app` 侧 `test:script-paths`、`check:architecture` 与 `typecheck` 通过；`sync-targets.test.mjs` 与 `sync-repeat-install.test.mjs` 全部通过。
- 覆盖边界：各 CLI、物化与重启入口在独立临时 `HOME`、桩 Git、`pkill`/`open` 追踪夹具与 mock 进程表下测试，不修改本机真实 `~/.omnimux`；真实 `acquireDesktopDataOperationLock` 原语在 `app/scripts/omnimux-paths.test.mjs` 中直接调用并验证加锁拦截与释放后恢复放行；脚本锁门禁无法拦截外部不经过上述入口直接裸执行系统 `open -a` 的行为。
