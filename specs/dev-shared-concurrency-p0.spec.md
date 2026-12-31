# 单共享 Dev 环境多代理并发防冲突改造（第一期 P0）

关联 Issue：#1714。

## 背景与目标

多个 Agent 在各自隔离工作树中并发开发并向唯一共享 Dev 环境（`OmniMux Dev`）收口时，现有脚本存在三处真实并发缺口：

1. `app/scripts/omnimux.mjs` 的 `restart dev` 仅检查 `operation.lock`，未检查 `.materialize.lock`，且直接使用裸 `pkill -f` 而非复用 `plugins/scripts/app-restart.mjs`。
2. `verify-dev-cdp.mjs`、`dev-app-unlock.mjs`、`reload-dev-app.mjs` 缺少统一的共享 Dev 运行时互斥租约，并发调试、解锁、同步与重启可能互相打断。
3. 短时间连续合入多个 PR 时，各代理分别触发单插件同步与无条件重启，造成重复安装构建与 Dev 反复闪断。

第一期（P0）建立严格的三层锁序（`operation.lock` → `runtime-lease.json` → `.materialize.lock`），将 `restart dev` 统一收敛到指纹驱动条件重启，并新增零常驻进程的防抖合并同步队列。正式版（`~/.omnimux`、`--prod`、`OmniMux.app`）保持零触碰。

## 开源对标与方案决策

豁免外部开源对标调研：本改动仅收敛仓库既有本机脚本（`dev-upgrade-lock.mjs`、`profile-lock-archive.py`、`app-restart.mjs`、`dev-smoke.mjs`、`sync-to-app.sh`）的进程互斥与批处理协作，不引入新依赖、新公共协议或外部产品架构选型。

- **队列运行形态（方案 A）**：采用文件队列（`sync-queue.json`）+ 抢占式 Leader 防抖合并，而非 `launchd` 常驻守护进程。零后台常驻故障面、死 Leader 由存活 Follower 基于 PID 自动回收。
- **默认重启策略**：`omnimux:restart dev` 默认比对 `runtime-health.json` 与磁盘已物化插件哈希，一致则跳过重启、仅 `lib/client.js` 漂移则降级为无损页面刷新（调试口不可用时回退优雅重启）、宿主入口变化或传 `--force` 才执行优雅退出与拉起。
- **锁序与重入**：`operation.lock`（Level 1）→ `runtime-lease.json`（Level 2）→ `.materialize.lock`（Level 3）；父进程经 `OMNIMUX_DEV_RUNTIME_LEASE_ID` 向子脚本传递可重入租约，防止自锁及子进程误删父租约。
- **非破坏性探测**：`profile-lock-archive.py` 新增只读 `probe-locks` 子命令，不创建 `.materialize.lock` 文件。

## 验证范围

- `plugins/scripts/dev-runtime-lease.test.mjs`：获取/释放、重入不误删、死 PID 与过期 TTL 回收、软链/损坏 JSON/活动 `operation.lock` fail-closed、真实 Python `flock` 互操作、4 进程 `--exec` 严格互斥。
- `plugins/scripts/dev-sync-queue.test.mjs`：5 并发请求合并为 1 次物化与 1 次条件重启、已覆盖跳过且遵守 `--no-restart`、崩溃死 Leader 自动回收。
- `plugins/scripts/app-restart.test.mjs`：指纹一致跳过、仅前端刷新、调试口不可用回退重启、`--force` 覆盖、运行时租约阻断与重入、TOCTOU 二次校验计数。
- `plugins/scripts/dev-app-unlock.test.mjs`、`plugins/scripts/verify-dev-cdp.test.mjs`、`plugins/scripts/dev-smoke.test.mjs`、`plugins/scripts/dev-upgrade-lock.test.mjs`、`plugins/scripts/sync-repeat-install.test.mjs` 与 `app/scripts/omnimux-paths.test.mjs`。

## 旧标准变更

- `plugins/scripts/app-restart.test.mjs` :: `app-restart waits for active upgrade lock when waitLockMs is set and fails immediately on unsafe lock`
  - 原断言：`assert.equal(checks, 3)` 且未显式传入隔离 `devHome` / `inspectMaterializeLock`。
  - 必须改的理由：`acquireDevRuntimeLease` 在获取 `runtime-lease.json` 后新增一次 Level 1 `operation.lock` TOCTOU 复核（防止与并发升级事务竞态），同时需隔离宿主机真实的 `~/.omnimux-dev` 状态，避免测试受开发机活动升级锁污染。
  - 新期望证据：传入 `devHome: UNLOCKED_DEV_HOME` 与 `inspectMaterializeLock: () => ({ busy: false })`，严格断言 `checks === 4`（2 次忙 + 1 次空闲 + 1 次获取后 TOCTOU 复核），`unsafe` 分支仍保持 `unsafeChecks === 1` 且零等待。
- `app/scripts/omnimux-paths.test.mjs` :: `omnimux.mjs restart dev blocks active/unsafe/invalid upgrade locks while allowing dead pids, active.json-only, and restart prod`
  - 原断言：仅提供 `pkill`/`sleep`/`open` 假命令并检查 `dead-pid` 与 `active-json-only` 退出码 0 且写有轨迹文件。
  - 必须改的理由：`app/scripts/omnimux.mjs` 的 `restart dev` 已迁移到统一优雅重启入口 `restartDesktopApp('dev', ...)`，需通过 `pgrep`/`ps` 探测并确认拉起进程，且不再调用 `pkill`。
  - 新期望证据：补充 `pgrep`/`ps`/`osascript` 假命令模拟启动确认，并新增断言轨迹中不包含 `pkill`。
- `app/scripts/omnimux-paths.test.mjs` :: `real acquireDesktopDataOperationLock interoperates end-to-end with dev-upgrade-lock, omnimux.mjs restart dev, and omnimux-dev-reset.sh`
  - 原断言：仅提供 `pkill`/`sleep`/`open` 假命令并验证 `omnimux.mjs restart dev` 返回 0，未阻止调用 `pkill`。
  - 必须改的理由：`app/scripts/omnimux.mjs` 的 `restart dev` 已迁移到统一优雅重启入口 `restartDesktopApp('dev', ...)`，移除裸 `pkill -f`，改为通过 `pgrep`/`ps`/`osascript`/`open` 探测与确认拉起。
  - 新期望证据：在 `fakeBin` 中提供 `pgrep`/`ps`/`osascript`/`open` 假命令并保留 `pkill` 陷阱，显式断言轨迹中不含 `pkill` 且包含 `open -a OmniMux Dev`，升级锁活动期间仍被阻断且零调用任何假命令。
- `plugins/scripts/test-dx-pipeline.mjs` :: `desktop Dev restart uses the installed Dev bundle explicitly`
  - 原断言：严格比对 `pkill -f`、`sleep 1`、`open -a /Applications/OmniMux Dev.app` 的旧命令行轨迹。
  - 必须改的理由：`app/scripts/omnimux.mjs` 的 `restart dev` 已统一委托 `restartDesktopApp('dev', ...)`，不再执行裸 `pkill -f`，改为基于 `pgrep`/`ps`/`osascript`/`open` 的优雅重启与启动确认。
  - 新期望证据：改用带状态标记文件的 `open`/`osascript`/`pgrep`/`ps` 假命令并保留 `pkill` 陷阱，验证未运行时通过 `open -a OmniMux Dev` 拉起、运行中 `--wait` 等待锁释放后经 `osascript` 退出再 `open` 拉起、全程不调用 `pkill`，且软链锁仍零等待失败。

## 回归验证

### 多文件宿主改动与健康校验

- 输入范围：`runtime-health.json` 状态与 `processStartEpochSec`、插件 `version`、`entrySha256`、`clientSha256`、`hostMtimeSec`、`mtimeSec`、新增未列入清单的插件以及存活校验结果（覆盖正常一致、仅前端产物变化、入口哈希不变但宿主 mtime 晚于进程启动、版本不一致、入口哈希缺失、新增磁盘插件与 PID 复用）。
- 性质：仅在进程存活匹配且宿主侧指纹未变时允许跳过重启或降级为页面刷新；其余任意宿主侧变更或状态不确定均 fail-closed 触发重启。
- 属性用例：`plugins/scripts/app-restart.test.mjs`
- 撤回后失败：在内存将 `plugins/scripts/app-restart.mjs` 暂退回 `HEAD~1` 实现并运行 `node --test plugins/scripts/app-restart.test.mjs`，`evaluateDevRestartNeed skips when up-to-date, reloads on client-only drift, and restarts on host drift` 退出码为 1 并报 `AssertionError [ERR_ASSERTION]`。
- 恢复后通过：写回修复后同一命令 18/18 全部通过，退出码为 0。

### 存活进程认领锁不得被时间阈值抢占

- 输入范围：`runtime-lease.claim` 记录的持有 PID 仍存活且文件 mtime 被拨回 60s 以前（超过原 10s 阈值），伴随死 PID 陈旧租约。
- 性质：持有进程存活时不得抢占认领锁，竞争方必须返回 `contention` 并保留原 `token`。
- 属性用例：`plugins/scripts/dev-runtime-lease.test.mjs`
- 撤回后失败：在内存仅禁用 `plugins/scripts/dev-runtime-lease.mjs` 的 `isAlive(existing.claim.pid)` 拦截并运行 `dev-runtime-lease never steals a live-PID claim file even when older than 10s`，退出码为 1，`AssertionError [ERR_ASSERTION]` 显示 `actual: true, expected: false`。
- 恢复后通过：写回修复后同一用例 1/1 通过，完整文件 12/12 通过，退出码为 0。

### 同步队列锁不得抢占存活进程

- 输入范围：`sync-queue.lock` 记录的持有 PID 仍存活且文件 mtime 被拨回 60s 以前，使用推进的时钟触发获取超时边界。
- 性质：队列锁持有进程存活时不得被窃取删锁，竞争方应在等待超时后抛错且保留原锁 `token`。
- 属性用例：`plugins/scripts/dev-sync-queue.test.mjs`
- 撤回后失败：在内存仅禁用 `plugins/scripts/dev-sync-queue.mjs` 的 `!isAlive(existing.lock.pid)` 守卫并运行 `dev-sync-queue never steals a live-PID sync-queue.lock even when older than 10s`，退出码为 1，`AssertionError [ERR_ASSERTION]: Missing expected rejection`（预期匹配 `/获取同步队列锁超时/`）。
- 恢复后通过：写回修复后同一用例 1/1 通过，完整文件 6/6 通过，退出码为 0。
