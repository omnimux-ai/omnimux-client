# 升级锁 PID 上限、Profile 锁文件类型与严格 JSON 深度加固

关联 Issue：#1763。

## 背景与目标

PR #1760 独立评审通过后记录了 3 项既有脚本的 P2 边界隐患，同时排查出 JS 侧 `dev-upgrade-lock.mjs` 存在同类进程号溢出误判存活的兄弟路径：

1. **升级锁 PID 上限与溢出防护（P2-1）**：`plugins/scripts/profile-lock-archive.py` 的 `ArchiveGuard.assert_no_active_upgrade_lock` 未校验 `pid <= 2147483647`，也未在 `os.kill(pid, 0)` 外捕获 `OverflowError`，超大 PID 会直接抛 traceback 退出；`plugins/scripts/dev-upgrade-lock.mjs` 的 `isProcessAlive` 捕获 `error?.code !== 'ESRCH'`，会将 Node 在超大 PID 上抛出的 `ERR_INVALID_ARG_TYPE` 误判为存活，且 `readLockJson` 缺少 `MAX_POSIX_PID` 上限。
2. **Profile 锁文件类型复核（P2-2）**：`ArchiveGuard.withProfileLocks` 新建或打开 `.materialize.lock` 时未校验 `os.lstat` 与 `os.fstat` 普通文件类型（FIFO 或设备文件被换入时可在 `flock` 前绕过）；继承 FD 分支与 `check-locks` 分支亦缺少普通文件类型复核。
3. **严格 JSON 嵌套深度防护（P2-3）**：`strict_json` 未限制嵌套深度且未捕获 `RecursionError`，8192 字节内构造深层嵌套数组可能在不同 Python 小版本（如 Python 3.12）上触发 `RecursionError` 逃出 `_reclaim_stale_lease` 与 `_release_lease`。

## 开源对标与方案决策

豁免外部开源对标调研：本改动仅收紧仓库既有本机运维脚本的边界校验并复用既有 `_open_persistent_flock_file`，不引入新依赖、公共契约或 UI 改动。

- **双端 `MAX_POSIX_PID = 2_147_483_647` 与存活语义**：`ArchiveGuard.assert_no_active_upgrade_lock` 补充 `record["pid"] > MAX_POSIX_PID` 校验与 `OverflowError` 转报 `ValueError`；`dev-upgrade-lock.mjs` 的 `isProcessAlive` 拦截超大 PID 并仅在 `error?.code === 'EPERM'` 时视作存活，`readLockJson` 对超大 PID 返回 `invalid-lock`。
- **复用锚定锁打开入口**：`ArchiveGuard.withProfileLocks` 的新建/打开分支直接调用 `_open_persistent_flock_file(str(lock))`（保留 APFS `O_CREAT | O_EXCL | O_NOFOLLOW` 回退打开及 `stat.S_ISREG` 校验）；继承 FD 分支与 `check-locks` 分支同步核查 `not S_ISLNK` 与 `S_ISREG`。
- **字符串感知 JSON 深度检查**：`strict_json` 增加 `MAX_JSON_DEPTH = 64` 的 `_check_json_depth`（跳过字符串字面量与转义符），并捕获 `RecursionError` 转报 `ValueError`。

## 回归验证

### 升级锁双端 `MAX_POSIX_PID` 上限与溢出防护

- 输入范围：`operation.lock` 写入 `pid: 2147483648` 与 `pid: 1000000000000000000000000000000`，以及直接调用 `isProcessAlive(2147483648)` 和 `isProcessAlive(1000000000000000)`。
- 性质：Python `profile-lock-archive.py lock` 必须以退出码 `3` 拒绝且无 `Traceback`/`OverflowError`；JS `inspectDevUpgradeLock` 返回 `{ busy: true, reason: 'invalid-lock' }`，`isProcessAlive` 返回 `false`。
- 属性用例：`plugins/scripts/dev-runtime-lease.test.mjs`
- 撤回后失败：分别回退 Python `assert_no_active_upgrade_lock` 与 JS `dev-upgrade-lock.mjs` 的 `MAX_POSIX_PID` 校验并运行定向用例，两者均以退出码 `1` 与 `AssertionError [ERR_ASSERTION]` 失败。
- 恢复后通过：写回修复后同一用例通过，退出码为 `0`。

### `withProfileLocks` 拒绝 FIFO 与软链 `.materialize.lock`

- 输入范围：在 `<profile>/.materialize.lock` 分别放置 `os.mkfifo` 创建的 FIFO 与指向外部文件的软链。
- 性质：`profile-lock-archive.py lock` 必须在 5 秒内以退出码 `3` 拒绝且 stderr 报 `unsafe or symlink`（不得阻塞或绕过普通文件校验）；兄弟路径继承 FD 分支与 `check-locks` 已同步补齐 `stat.S_ISREG` 校验。
- 属性用例：`plugins/scripts/dev-runtime-lease.test.mjs`
- 撤回后失败：在内存将 `ArchiveGuard.withProfileLocks` 的 `fd = _open_persistent_flock_file(str(lock))` 暂退回原始 `os.open(lock, os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW, 0o600)` 后运行定向用例，退出码为 `1`，`AssertionError [ERR_ASSERTION]` 报未匹配 `/unsafe or symlink/`。
- 恢复后通过：写回修复后同一用例通过，退出码为 `0`。

### `strict_json` 限制嵌套深度并放行字符串内括号

- 输入范围：`100` 层嵌套数组 `'['.repeat(100) + ']'.repeat(100)` 分别写入 `runtime-lease.json`（测试 `reclaim-stale-lease` 与 `release-lease`）、`reclaim-stale-lease` stdin 与 `operation.lock`；另将含 `100` 对方括号的字符串值通过 `profile-lock-archive.py json` 解析。
- 性质：深层嵌套必须转为可预期 `ValueError`（`reclaim-stale-lease` 遇坏现有文件返回 `invalid-lease`、`release-lease` 返回 `noop`、坏 stdin 与 `operation.lock` 退出码 `3` 报 `nesting depth`），且无 `Traceback`/`RecursionError`；字符串内括号正常返回退出码 `0`。
- 属性用例：`plugins/scripts/dev-runtime-lease.test.mjs`
- 撤回后失败：在内存旁路 `strict_json` 中的 `_check_json_depth` 调用后运行定向用例，退出码为 `1`，`AssertionError [ERR_ASSERTION]` 报未匹配 `/nesting depth/`。
- 恢复后通过：写回修复后同一用例通过，退出码为 `0`。
