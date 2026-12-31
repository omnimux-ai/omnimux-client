# 共享 Dev 运行时租约原子发布、释放诊断与 PID 上限校验

关联 Issue：#1759。

## 背景与目标

PR #1737 复审通过后记录了 3 项非阻断低风险改进与若干相邻细节问题，同时在隔离 HOME 回归验证中复现并定位到 1 处 macOS APFS 持久锁创建竞态：

1. **原子租约发布（P2-new-1）**：`writeLeaseExclusive` 直接 `O_EXCL` 创建并分次写入 `runtime-lease.json` 期间存在瞬时 0 字节或半写入 JSON 窗口，并发观察者可能短暂误判为 `invalid-lease`。
2. **租约释放诊断与可重试性（P2-new-2）**：`releaseLeaseWithFlock` 未导出且忽略子进程退出码、错误与 JSON `status`；释放失败或返回 `busy` 时句柄仍标记 `released = true`，吞掉异常且无法重试。
3. **POSIX PID 上限与严格校验（P2-new-3）**：JS 与 Python 双端未限制 `pid <= 2147483647`，macOS 32 位 `pid_t` 上 `os.kill(2147483648, 0)` 会抛出 `OverflowError`；Python 侧 `schemaVersion` 使用 `== 1` 会放行浮点 `1.0`，`_parse_utc_iso_ms` 未捕获 `(OverflowError, OSError, ValueError)`。
4. **相邻细节修正**：`WAIT_SECONDS_RE` 缺 `re.ASCII`（会接受非 ASCII 数字）、`reclaim-stale-lease` 未限制 stdin 读取字节数、`_reclaim_stale_lease` 与 `_release_lease` 未使用既有 `strict_json`、`dev-runtime-lease.mjs` 导入时即执行 `spawnSync` 探测 Python、`dev-sync-queue.mjs` 等待上限与输出缓冲切片不足、`sync-to-app.sh` 残留未使用的 `ISO_LEASE_WAIT_ARGS` 与 `LEASE_WAIT_ARGS`。
5. **macOS APFS `O_CREAT | O_NOFOLLOW` 并发竞态**：多进程同时对新建锁文件调用 `os.open(..., O_RDWR | O_CREAT | O_NOFOLLOW)` 会以高概率触发内核 `ENOENT`（本机 8 线程并发复测 96/100 失败），导致 `dev-sync-queue` 并发测试报错。

## 开源对标与方案决策

豁免外部开源对标调研：本改动仅修正仓库既有本机运维脚本的 POSIX 文件原子语义、参数边界校验与错误诊断，复用既有 `strict_json` 与标准库 `linkSync`/`fsyncSync`/`O_EXCL`，不引入新依赖、公共契约或 UI 改动。

- **原子硬链发布**：`writeLeaseExclusive` 写入同目录 `O_EXCL | O_NOFOLLOW`、`0o600` 临时文件并循环写完 + `fsyncSync`，再经 `linkSync` 原子发布以保留目标已存在时的 `EEXIST` 语义，`finally` 始终清理临时文件并尽力 `fsyncSync` 父目录（忽略 `EINVAL`/`EISDIR`/`EPERM`）。
- **释放结果显式化**：导出 `releaseLeaseWithFlock`，仅在无 `res.error`、退出码为 `0` 且 `status` 为 `released` 或 `noop` 时返回 `{ ok: true, status }`；句柄 `release()` 仅在 `ok: true` 时置 `released = true`，失败或 `busy` 时写 stderr 告警但不抛异常以保证 `finally` 安全且可重试。
- **双端 PID 与严格 JSON**：JS 与 Python 双端统一 `MAX_POSIX_PID = 2_147_483_647`；`_pid_is_alive` 捕获 `OverflowError` 返回 `False`；`_validate_lease_record` 使用 `type(x) is int`；`_parse_utc_iso_ms` 捕获 `(OverflowError, OSError, ValueError)`；`_reclaim_stale_lease` 与 `_release_lease` 改用 `strict_json` 并限定 `reclaim-stale-lease` stdin 读取 `8193` 字节；`WAIT_SECONDS_RE` 增加 `re.ASCII`。
- **惰性 Python 探测与锁打开去竞态**：`DEFAULT_PYTHON_BIN` 替换为按 `OMNIMUX_PYTHON_BIN` 与 `PATH` 缓存的 `resolveDefaultPythonBin()`（覆盖 `/opt/homebrew/bin/python3`、`/usr/local/bin/python3` 与 `/usr/bin/python3`）；`_open_dir_persistent_flock`、`_open_persistent_flock_file` 与 `ArchiveGuard.withProfileLocks` 统一先尝试 `O_RDWR | O_CREAT | O_EXCL | O_NOFOLLOW`，遇 `FileExistsError` 再回退 `O_RDWR | O_NOFOLLOW`（8 线程并发复测从 96/100 降为 0/100）。
- **兄弟路径收敛**：`dev-sync-queue.mjs` 切换 `resolveDefaultPythonBin()`，等待上限截断为 `86_400_000` ms 并按剩余字节预算切片 stdout/stderr；`sync-to-app.sh` 删除未使用的 `ISO_LEASE_WAIT_ARGS` 与 `LEASE_WAIT_ARGS`。

## 回归验证

### `releaseLeaseWithFlock` 诊断与 `handle.release()` 可重试性

- 输入范围：假可执行返回 `{"status":"busy"}`（退出 0）、非零退出（`exit=1`）、无效 JSON，以及首次返回 `busy`、二次转调真实 Python 的假可执行。
- 性质：仅在退出 0 且 `status` 为 `released`/`noop` 时返回 `ok: true`；`busy` 时告警且不抛异常，保留 `runtime-lease.json` 且允许二次调用成功释放。
- 属性用例：`plugins/scripts/dev-runtime-lease.test.mjs`
- 撤回后失败：在内存将 `plugins/scripts/dev-runtime-lease.mjs` 中 `if (parsed?.status === 'released' || parsed?.status === 'noop')` 暂改为 `if (true || ...)` 后运行定向用例，退出码为 1，`AssertionError [ERR_ASSERTION]`。
- 恢复后通过：写回修复后同一用例通过，退出码为 0。

### JS 与 Python 双端 `MAX_POSIX_PID` 上限校验

- 输入范围：`runtime-lease.json` 中 `pid: 2147483648` 及 `pid: 1000000000000000000000000000000`、`schemaVersion: 1.0`、重复 JSON 键、超过 `8192` 字节 stdin。
- 性质：JS `inspectDevRuntimeLease` 返回 `invalid-lease`；Python `reclaim-stale-lease` 返回 `{"status":"invalid-lease"}`（退出 0、不抛 `OverflowError`、不改写原文件），超长 stdin 非 0 退出并报 `1..8192 bytes`。
- 属性用例：`plugins/scripts/dev-runtime-lease.test.mjs`
- 撤回后失败：分别回退 JS `parsed.pid > MAX_POSIX_PID` 与 Python `type(pid) is not int or pid <= 0 or pid > MAX_POSIX_PID` 后运行定向用例，均以退出码 1 与 `AssertionError [ERR_ASSERTION]` 失败。
- 恢复后通过：写回修复后同一用例通过，退出码为 0。

### `WAIT_SECONDS_RE` 仅接受 ASCII 数字

- 输入范围：`flock-hold --wait ٥`（阿拉伯-印度数字 U+0665）。
- 性质：必须以退出码 3 拒绝并报 `invalid --wait seconds`。
- 属性用例：`plugins/scripts/dev-runtime-lease.test.mjs`
- 撤回后失败：在内存移除 `WAIT_SECONDS_RE` 的 `re.ASCII` 标志后运行定向用例，退出码为 1，`AssertionError [ERR_ASSERTION]`。
- 恢复后通过：写回修复后同一用例通过，退出码为 0。

### 原子发布与 APFS `O_CREAT | O_EXCL` 持久锁并发创建

- 输入范围：6 并发进程循环获取、探测与释放 `runtime-lease.json`，以及 5 轮 × 6 并发进程同时对新建锁文件调用 `profile-lock-archive.py flock-hold`（macOS APFS 8 线程并发压力复测）。
- 性质：并发原子发布期间不得暴露 0 字节或半写入 `invalid-lease`/`unsafe-lease` 且不得残留 `.tmp`；并发新建持久锁文件不得触发 macOS APFS `O_CREAT | O_NOFOLLOW` 内核 `ENOENT` 竞态。
- 原回归：`plugins/scripts/dev-runtime-lease.test.mjs`
- 覆盖边界：并发时序窗口在非 macOS 或低负载下未必每次稳定复现；本机 macOS APFS 8 线程复测已证实无 `O_EXCL` 时 `O_RDWR | O_CREAT | O_NOFOLLOW` 失败 96/100，改用 `O_CREAT | O_EXCL` 遇 `FileExistsError` 回退 `O_RDWR | O_NOFOLLOW` 后降为 0/100；同文件兄弟路径 `_open_persistent_flock_file`（已复用 `_open_dir_persistent_flock`）与 `ArchiveGuard.withProfileLocks`（已同步改用 `O_CREAT | O_EXCL` 回退打开）已一并排查收敛。
