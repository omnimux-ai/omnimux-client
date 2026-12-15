# 只读 Git 守卫禁可选锁与受控陈旧锁恢复

关联 Issue：[#1019](https://github.com/omnimux-ai/omnimux-client/issues/1019)。

## 背景与目标

1. 仓库内多个 PreToolUse 守卫与只读运维脚本（`plugins/scripts/guard-worktree.mjs`、`plugins/scripts/guard-quality-loop.mjs`、`plugins/scripts/verify-product-baseline.mjs`、`app/scripts/ops/guard-worktree.mjs`、`plugins/scripts/worktree.sh`、`plugins/scripts/sync-main.sh`、`plugins/scripts/sync-to-app.sh`、`app/scripts/worktree.sh` 及同类只读状态查询脚本）此前调用 `git status`、`git diff`、`git ls-files` 时未携带 `--no-optional-locks` 与 `GIT_OPTIONAL_LOCKS=0`。在启用 `core.untrackedcache=true` 且高并发 I/O 触发超时中断时，Git 进程在持有 `.git/index.lock` 期间收到 `SIGTERM` 会遗留 0 字节 `.git/index.lock`，阻断主检出快进与工作树清理。
2. 当真实写操作异常中断导致主检出残留陈旧 0 字节 `.git/index.lock` 时，`guard-worktree.mjs` 继续禁止直接命令行删除 `.git/*`，同时在版本管理的权威脚本 `plugins/scripts/worktree.sh` 提供受控子命令 `unlock-stale-lock [--dry-run]`（由 `guard-worktree.mjs` 按与 `rescue-primary` 相同的权威脚本校验、禁用危险环境变量与参数白名单门禁放行）。

## 关键不变量

- 所有只读 Git 探测（守卫、状态检查、洁净度检查、审查资料包）均显式传递 `--no-optional-locks` 与 `GIT_OPTIONAL_LOCKS=0`，不再触发 `.git/index.lock` 写入。
- `guard-worktree.mjs` 维持主检出 Default-Deny 物理写保护：任何直接 `rm`、`unlink` 删除 `.git/index.lock` 的命令仍被拒绝，仅在提示中引导使用 `bash plugins/scripts/worktree.sh unlock-stale-lock`。
- `worktree.sh unlock-stale-lock` 仅接受无参数或 `--dry-run`，并同时满足全部硬条件才移除主检出 `.git/index.lock`：目标为非符号链接常规文件、大小严格为 `0` 字节、距最后修改时间 ≥ 60 秒、无其他进行中 Git 操作哨兵（`MERGE_HEAD`、`rebase-merge` 等）、无任何非只读句柄占用或活跃 `git` 进程操作主检出（允许非 Git 进程如 IDE 文件监听器的纯只读 `r` 句柄）、删除前二次 `lstat` 确认 `(dev, ino, size, mtimeMs)` 未变化。

## 回归验证

### 主检出与桌面守卫只读 Git 探测及 unlock-stale-lock 门禁

- 输入范围：开启 `core.untrackedcache=true` 的临时 Git 仓库，分别向 `plugins/scripts/guard-worktree.mjs` 与 `app/scripts/ops/guard-worktree.mjs` 传入主检出写入、`git reset --hard`、物化检查、直接 `rm`/`unlink .git/index.lock` 以及合法/伪造/篡改/越权参数/环境变量劫持的 `unlock-stale-lock` 命令，并用前置 `PATH` 的透明 Git 包装器记录真实调用参数与 `GIT_OPTIONAL_LOCKS`。
- 性质：全部只读 Git 探测必须同时传递 `GIT_OPTIONAL_LOCKS=0` 与首参 `--no-optional-locks` 且不生成 `.git/index.lock`；直接 `rm`/`unlink .git/index.lock` 始终拒绝并提示 `worktree.sh unlock-stale-lock`；`unlock-stale-lock` 仅放行主检出未篡改权威脚本的无参或 `--dry-run` 调用。
- 属性用例：`plugins/scripts/guard-worktree.test.mjs`
- 撤回后失败：撤回核心实现后运行 `node --test --test-name-pattern="unlock-stale-lock|no-optional-locks|GIT_OPTIONAL_LOCKS" scripts/guard-worktree.test.mjs`，两条用例均失败（`Expected GIT_OPTIONAL_LOCKS=0 for git call: rev-parse --show-toplevel`, `'UNSET' !== '0'`，以及未匹配 `/worktree\.sh unlock-stale-lock/`）。
- 恢复后通过：恢复修复并运行同一命令，新增两条用例及全量 `guard-worktree.test.mjs` 全部通过，退出码为 0。

### 质量闭环守卫 taskChangeSet 只读查询触发可选锁

- 输入范围：临时 `omnimux-dsh` 仓库中存在未跟踪源码文件，运行 `guard-quality-loop.mjs` 的 `taskChangeSet` 并由前置 `PATH` 包装器记录所有真实 `git status`、`git diff` 调用。
- 性质：`taskChangeSet` 的全部只读 Git 查询必须携带 `GIT_OPTIONAL_LOCKS=0` 与 `--no-optional-locks`，且完整识别未跟踪改动。
- 属性用例：`plugins/scripts/guard-quality-loop.test.mjs`
- 撤回后失败：撤回 `guard-quality-loop.mjs` 中 `git()` 修复后运行 `node --test --test-name-pattern="GIT_OPTIONAL_LOCKS" scripts/guard-quality-loop.test.mjs`，报 `Expected GIT_OPTIONAL_LOCKS=0 for: -C ... status --porcelain -uall`（`'UNSET' !== '0'`）。
- 恢复后通过：恢复修复后运行 `node --test --import ./scripts/local-evidence-fixture-preload.mjs scripts/guard-quality-loop.test.mjs`，58/58 全部通过，退出码为 0。

### 工作树脚本只读禁锁与陈旧 0 字节主检出锁受控恢复

- 输入范围：临时主检出与远端裸仓库，覆盖 `worktree.sh list` / `sync-main.sh` `omnimux_primary_is_clean` 只读探针，以及 `worktree.sh unlock-stale-lock` 的无锁幂等、`--dry-run`、≥ 60 秒陈旧 0 字节锁（含非 Git 纯只读监听句柄）、以及 7 类非法场景（< 60 秒新锁、非空锁、符号链接、目录、`MERGE_HEAD` 在途哨兵、活跃写句柄 `r+` 占用、非法参数）。
- 性质：只读 `status` 查询均携带 `GIT_OPTIONAL_LOCKS=0` 与 `--no-optional-locks`；`unlock-stale-lock` 仅清理满足全部不变量的陈旧 0 字节主检出锁并恢复 `git merge --ff-only`，其余场景全部拒绝并保留原锁文件。
- 属性用例：`plugins/scripts/worktree-primary-rescue.test.mjs`
- 撤回后失败：撤回 `worktree.sh` 与 `sync-main.sh` 修复后运行 `node --test --test-name-pattern="unlock-stale-lock|no-optional-locks|GIT_OPTIONAL_LOCKS" scripts/worktree-primary-rescue.test.mjs`，分别报 `unknown command: unlock-stale-lock`（`1 !== 0`）与 `Expected GIT_OPTIONAL_LOCKS=0 for: -C ... status --porcelain`（`'UNSET' !== '0'`）。
- 恢复后通过：恢复修复后运行同一命令及全量 `worktree-primary-rescue.test.mjs` 全部通过，且清锁后 `git merge --ff-only origin/main` 成功对齐远端提交，退出码为 0。

## 旧标准变更

- `plugins/scripts/guard-worktree.test.mjs` :: `reuses the first ordered query chain for literal ordinary segments at one cwd`
  - 原断言：校验 `decideMainCheckoutBuildCommand` 记录的 7 次只读 `git` 参数向量为 `rev-parse --show-toplevel`、`rev-parse --absolute-git-dir`、`rev-parse --path-format=absolute --git-common-dir`（不含 `--no-optional-locks` 前缀）。
  - 变更理由：本次修复在 `guard-worktree.mjs` 的 `git()` 封装中为全部只读探测统一前置 `--no-optional-locks` 以避免触发可选索引锁，导致记录的真实 `argv` 带上该前缀；复用顺序与调用次数（7 次完全一致、不增加查询数）约束保持不变且更严格。
  - 新期望证据：`node --test --test-name-pattern="reuses the first ordered query chain" scripts/guard-worktree.test.mjs` 实跑通过，7 次有序调用与多段复用断言完全匹配。
- `plugins/scripts/guard-worktree.test.mjs` :: `keeps invalid cwd, unreadable metadata, and failed ls-files conservative`
  - 原断言：mock `git` 脚本直接以 `case "$1" in rev-parse)` 分派子命令，用于放行 `rev-parse` 并令后续 `ls-files` 失败返回 `deny` 与 `/Git.*读取/`。
  - 变更理由：`guard-worktree.mjs` 为全部只读 Git 探测前置了 `--no-optional-locks`，导致 `$1` 变为 `--no-optional-locks`；在 mock `git` 头部增加 `if [ "$1" = "--no-optional-locks" ]; then shift; fi` 后恢复原本“放行 `rev-parse`、仅令 `ls-files` 失败”的测试意图，主断言 `deny` 与 `/Git.*读取/` 未减弱。
  - 新期望证据：`node --test scripts/guard-worktree.test.mjs` 全量通过。
