# Spec: worktree.sh 单仓 `plugins/plugins` 路径解析与非运行时过滤修复（#1147）

## 问题与范围

在 `plugins/scripts/worktree.sh` 中，合并后自动物化检测函数 `dev_plugin_matches_range()` 与 `auto_materialize_and_reload()` 存在 4 处缺陷：

1. `dev_plugin_matches_range()` 硬编码旧扁平布局 `plugins/${plugin}`，在单仓 `plugins/plugins/${plugin}` 布局下 `git diff-tree -- "plugins/${plugin}"` 恒无输出，`touched` 始终为 0，即使 Dev 快照已同步到目标提交仍反复触发冗余物化。
2. `dev_plugin_matches_range()` 仅跳过 `plugins/omnimux/scripts/run-tests.mjs`，未与 `sync-stable.sh`（`--exclude node_modules --exclude '*.test.js' --exclude '*.spec.js'`）和 `auto_materialize_and_reload()`（根目录 `*.md`、`docs/`、`tests?/`、`test-support/`、`__tests__/`、`*.test.*`、`*.spec.*` 与 `scripts/run-tests.mjs`）的排除口径对齐，导致快照中不含测试文件或非运行时文档时误判未同步。
3. `dev_plugin_matches_range()` 解析 `git diff-tree --name-status --find-renames` 时将 `old_path` 与 `new_path` 字段顺序写反（Git 对 `R<score>` 输出为 `old_path\tnew_path`），重命名时误断言新路径不存在。
4. `auto_materialize_and_reload()` 的非运行时过滤正则漏掉 `plugins/plugins/*/scripts/run-tests.mjs` 与 `*.spec.*`。

修复范围仅限 `plugins/scripts/worktree.sh`、其既有用例文件 `plugins/scripts/worktree-primary-cleanliness.test.mjs` 与本规格文档，不改变 `OMNIMUX_DEV_SNAPSHOT` 测试契约，兼容 macOS `/bin/bash` 3.2（`set -u` 安全）。

## 兄弟路径排查

- `plugins/scripts/worktree.sh`：抽取单一真源 `WORKTREE_NON_RUNTIME_PLUGIN_PATH_RE`、`is_non_runtime_plugin_path`、`plugin_repo_prefix` 与 `dev_snapshot_path_matches`，统一 `dev_plugin_matches_range()` 与 `auto_materialize_and_reload()` 过滤及前缀口径，保留既有扁平布局隔离夹具兼容。
- `plugins/scripts/sync-main.sh`：仅包含允许未跟踪白名单 `OMNIMUX_PRIMARY_ALLOWED_UNTRACKED_RE`，已显式覆盖 `plugins/(docs/evidence|\.agent-reports)`。
- `plugins/scripts/sync-to-app.sh`：已通过 `PLUGINS_ROOT` 解析单仓插件目录，`sync-stable.sh` 通过 `--exclude '*.test.js' --exclude '*.spec.js'` 排除测试文件。
- `plugins/scripts/git-wt.sh`：已按 `REPO_ROOT/plugins/$input`（其中 `REPO_ROOT` 为 `plugins/`）定位，不涉本次 Dev 快照范围比对缺陷（后续若需强化单仓 `scripts/git-wt.sh` 单独跟踪）。

## 回归验证

### 单仓 Dev 快照路径匹配与非运行时文件过滤

- 输入范围：单仓 `plugins/plugins/<name>` 布局下，改动同时包含运行时文件与未物化非运行时文件（`*.test.js`、`*.spec.js`、`README.md`、`scripts/run-tests.mjs`）；多插件部分过期场景；运行时重命名（`old.js -> new.js` 与 `panel.js -> scripts/run-tests.mjs`）；仅改动 `scripts/run-tests.mjs` 与 `*.spec.js` 场景（全部通过 macOS `/bin/bash` 3.2 实跑）。
- 性质：快照运行时文件已与目标提交一致（含干净重命名）时必须跳过重复安装；多插件场景仅同步过期插件；运行时文件迁出为非运行时脚本且快照残留旧文件时必须重装；仅改动非运行时文件时必须判定无需物化。
- 属性用例：`plugins/scripts/worktree-primary-cleanliness.test.mjs`
- 撤回后失败：将 `plugins/scripts/worktree.sh` 撤回至 `46cd04b010f2` 后运行 `node --test --test-name-pattern="monorepo" plugins/scripts/worktree-primary-cleanliness.test.mjs`，退出码 1（1 pass / 4 fail），4 项新增用例均报 `AssertionError [ERR_ASSERTION]`：`mono-skip` 未匹配 `/无需重复安装/`（误触发 `[omnimux-video]` 重装）、`mono-partial` 未匹配 `/omnimux-video.*跳过重复安装/`（误重装 `[omnimux-clip omnimux-video]`）、`mono-rename-ok` 未匹配 `/无需重复安装/`（误重装 `[omnimux]`）、`mono-non-runtime` 未匹配 `/只改了插件文档或测试文件，无需物化/`（误重装 `[omnimux omnimux-video]`）。
- 恢复后通过：恢复修复后的 `plugins/scripts/worktree.sh` 并执行同一命令 `node --test --test-name-pattern="monorepo" plugins/scripts/worktree-primary-cleanliness.test.mjs`，退出码 0（5 pass / 0 fail，0 skipped）。

### 悬空软链与截断 R/C 行失败关闭守卫（#1149）

- 输入范围：单仓 `plugins/plugins/omnimux` 布局下，目标提交删除运行时文件 `src/legacy.js` 但 Dev 快照残留指向不存在目标的悬空软链；`git diff-tree` 输出缺失 `field2` 的截断 `R100`/`C100` 行以及合法 `C100` 复制行；非运行时到运行时反向重命名（`scripts/run-tests.mjs -> src/panel.js`）及多提交范围新增后删除的残留文件（均以 macOS `/bin/bash` 3.2 实跑）。
- 性质：已删除运行时路径在快照中残留悬空软链（`[ -L ]`）时必须触发重装；截断 `R`/`C` 行与缺 `field1` 普通行必须失败关闭（`return 1`）并触发重装；合法 `C100` 复制目标缺失时必须重装、一致时跳过。
- 属性用例：`plugins/scripts/worktree-primary-cleanliness.test.mjs`
- 撤回后失败：将 `plugins/scripts/worktree.sh` 撤回至 `7c3188a9e106` 后运行 `node --test --test-name-pattern="dangling symlink|truncated R/C" plugins/scripts/worktree-primary-cleanliness.test.mjs`，退出码 1（0 pass / 2 fail）：两项用例均在读取 `sync_receipt.txt` 时报 `ENOENT: no such file or directory`（旧版漏判悬空软链与截断 `R100` 行，误跳过重装）。
- 恢复后通过：恢复修复后的 `plugins/scripts/worktree.sh` 并执行同一命令 `node --test --test-name-pattern="dangling symlink|truncated R/C" plugins/scripts/worktree-primary-cleanliness.test.mjs`，退出码 0（2 pass / 0 fail，0 skipped）。
