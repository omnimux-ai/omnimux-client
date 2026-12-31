# 继承锁二次探测 TOCTOU 收口与持久锁非阻塞回退

关联 Issue：#1768。

## 背景与目标

PR #1764 独立评审通过后，记录了 1 项既有的相邻 TOCTOU 与 3 项小建议：

1. **继承锁二次探测 TOCTOU（P2）**：`plugins/scripts/profile-lock-archive.py` 中 `ArchiveGuard.withProfileLocks` 与 `main()` 的 `check-locks` 分支在 `lstat()` 后直接按路径 `os.open(lock, os.O_RDWR | os.O_NOFOLLOW)` 打开 `probe`，未锚定 `dir_fd` 且未复核 `os.fstat(probe)` 的 `stat.S_ISREG` 与 `(st_dev, st_ino)`。
2. **`FileExistsError` 回退缺少 `O_NONBLOCK`（Nit）**：`_open_dir_persistent_flock` 回退打开 `os.open(name, os.O_RDWR | nofollow, dir_fd=parent_fd)` 时未叠加 `O_NONBLOCK`。
3. **测试覆盖补齐（Nit）**：补充继承 FD 分支与 `check-locks` 的 FIFO/软链/inode 替换与模拟 TOCTOU 用例，以及 `_check_json_depth` 的转义反斜杠、转义引号和精确 64/65 层边界用例。

## 开源对标与方案决策

豁免外部开源对标调研：本改动仅抽离既有 `profile-lock-archive.py` 中的继承锁校验逻辑并叠加 POSIX `O_NONBLOCK` 标志，不引入新依赖、公共契约或 UI 改动。

- **共用锚定校验函数**：新增 `_verify_inherited_lock(root: pathlib.Path, fd: int) -> None`，先以 `O_RDONLY | O_DIRECTORY | O_NOFOLLOW` 打开 `root`，经 `dir_fd` 调用 `os.lstat` 与 `os.open(".materialize.lock", os.O_RDWR | O_NOFOLLOW | O_NONBLOCK, dir_fd=parent_fd)`，并复核 `probe` 描述符为普通文件且 `(st_dev, st_ino)` 与传入 `fd` 一致，再执行 `flock` 冲突探测；`withProfileLocks` 与 `check-locks` 统一复用。
- **回退非阻塞打开**：`_open_dir_persistent_flock` 的 `FileExistsError` 回退路径叠加 `O_NONBLOCK`，防止并发换入特殊设备文件时阻塞。

## 回归验证

### `_verify_inherited_lock` 经 `dir_fd` 阻断 `probe` 阶段 TOCTOU

- 输入范围：真实子进程向 `check-locks` 与 `lock` 传入已加锁继承 FD（分别覆盖正常、FIFO、软链与 inode 替换场景），并在内存模拟 `os.lstat` 与 `os.open` 之间替换 `.materialize.lock` 以及 `probe` 的 `fstat` 返回 `S_IFIFO`。
- 性质：FIFO 与软链必须以退出码 `3` 拒绝并报 `unsafe or symlink`，inode 替换报 `inode mismatch`，`os.lstat` 与 `os.open` 之间的替换必须报 `changed during probe`，非普通文件 `probe` 必须报 `probe file is unsafe`。
- 属性用例：`plugins/scripts/dev-runtime-lease.test.mjs`
- 撤回后失败：在内存将 `_verify_inherited_lock` 中 `probe_info` 的 `(st_dev, st_ino)` 比较暂替换为 `if False:` 后运行定向用例，退出码为 `1`，`AssertionError [ERR_ASSERTION]` 报 `inherited FD does not hold lock`（未拦截替换）。
- 恢复后通过：写回 `_verify_inherited_lock` 校验后重跑 `inherited lock probe enforces dir_fd TOCTOU checks, rejects FIFO/symlink, and uses O_NONBLOCK fallback`（覆盖 `check-locks` 与 `lock` 的正常/FIFO/软链/inode 替换、`changed during probe` 与 `probe file is unsafe`），1/1 通过，输出 `OK`，退出码为 `0`。

### `_open_dir_persistent_flock` 回退打开携带 `O_NONBLOCK`

- 输入范围：目标锁文件已存在时调用 `_open_dir_persistent_flock`，记录触发 `FileExistsError` 后不带 `O_EXCL` 的回退 `os.open` 标志位。
- 性质：当平台存在 `os.O_NONBLOCK` 时，回退打开必须包含 `os.O_NONBLOCK`；同时补充 `_check_json_depth` 的转义反斜杠、转义引号及 64/65 层边界校验。
- 属性用例：`plugins/scripts/dev-runtime-lease.test.mjs`
- 撤回后失败：在内存移除 `_open_dir_persistent_flock` 回退 `os.open` 中的 `nonblock` 标志后运行定向用例，退出码为 `1`，`AssertionError [ERR_ASSERTION]` 报 `missing O_NONBLOCK in 258`。
- 恢复后通过：写回 `nonblock` 回退标志后重跑 `inherited lock probe enforces dir_fd TOCTOU checks, rejects FIFO/symlink, and uses O_NONBLOCK fallback` 确认 `FileExistsError` 回退 `os.open` 包含 `O_NONBLOCK` 且退出码为 `0`；另跑 `strict_json depth guard handles escaped backslashes, escaped quotes, and exact 64/65 boundary` 通过。
