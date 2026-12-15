# 工作树合入核对与清理

[收尾规则 #670](https://github.com/omnimux-ai/omnimux-client/pull/670) 来自 [#665 的实际交付](https://github.com/omnimux-ai/omnimux-client/pull/665)。`ship` 和 `remove --pr` 共用核对逻辑。PR 查询以 Git 配置的目标远端仓库为准。先确认本地任务分支与最终 PR head 一致，并核实实际合入提交位于最新远端目标的第一父提交链上，再比较 Git 树 ID。

整树有差异时，在实际合入提交第一父提交上无冲突重放最终 PR head，比较重放与合入的树 ID。沿共同基线至该第一父提交的第一父链，对每笔提交查询关联 PR，核对其已合入状态、实际合入 SHA、目标仓库及目标分支。核对使用实际 Git 对象，存在本地 grafts 时保留任务。[GitHub 提交关联 PR 接口](https://docs.github.com/en/rest/commits/commits#list-pull-requests-associated-with-a-commit)

清理核对失败时保留工作树和分支。批量 `clean` 和未指定 PR 的 `remove` 先查找与本地任务分支和最终 head 唯一匹配的已合入 PR，再复用同一套合入核对；此外 `clean` 同时清扫游离 `HEAD`、工作区洁净且提交已合入 `origin/main` 的临时构建工作树（`release-build-*`、`dev-build-*`、`smoke-build-*`），同时保留脏树、未合入游离提交及非临时构建游离工作树。`audit` 在工作树干净且分支相对 `origin/main` 有 `ahead != 0` 提交时，默认查询已合入 `PR`（可用 `--offline` 跳过联网查询）并区分准确匹配可清理与 `HEAD` 不一致告警，同时汇总 `app/dsh-desktop-next/.desktop-build` 等临时构建目录占用；`plugins/scripts/clean-tmp.mjs --stale` 清理过期 `app/dsh-desktop-next/.desktop-build/targets/*` 与运行时残余并保护 `downloads/` 下载缓存。实际删除默认使用 Git 的普通非强制命令；当任务工作树包含 `.gitmodules` 已声明子模块且经核对子模块洁净、无在途 Git 操作、匹配 `HEAD` gitlink、无隐藏索引改动、无兄弟 `alternates` 依赖且工作树未锁定时，允许使用单次 `--force` 清理并保持主检出子模块配置完整；同时清理流程仅把 `rebase-merge`/`rebase-apply` 视作进行中变基，不因孤立的 `REBASE_HEAD` 伪引用误判保留。Git 拒绝时报告仍保留的资源。

## 回归验证

### 缺少合入证据时错误清理

- 输入范围：临时 Git 仓库和裸远端中的已合入 PR。有限用例生成同文件并行修改、缺失或错误归因、重放冲突、合入树缺改动、分离 HEAD、锁定或脏的工作树。
- 性质：本次合入增量与并行 PR 归因核对失败时，任务目录、Git 工作树登记和本地分支应始终保留。核对成功时，清理仍须遵守 Git 的普通删除检查。
- 属性用例：`plugins/scripts/worktree-primary-cleanliness.test.mjs`
- 撤回后失败：用 `837f26a1` 的脚本运行 `verified squash cleanup (remove): wrong landed patch` 用例。`remove --pr` 对错误合入树返回 0 并删除工作树与分支，触发预期退出码为 1 的断言失败。
- 恢复后通过：同一用例中，`remove --pr` 因合入树与重放结果不一致返回 1，任务目录、工作树登记和原分支 SHA 均保留，断言全部通过。

### 默认 GitHub 仓库或旁支历史误充合入证据

- 输入范围：Git 目标远端和 `gh` 默认仓库指向不同仓库的任务，以及合入 SHA 只通过第二父提交进入目标历史的任务。
- 性质：只有来自 Git 目标仓库的 PR，且实际合入 SHA 位于目标分支的第一父提交链上，才可能清理。默认仓库中的同编号 PR 或旁支中的祖先关系都不能通过。
- 属性用例：`plugins/scripts/worktree-primary-cleanliness.test.mjs`
- 撤回后失败：在 `67177b98` 上运行 `foreign PR only` 与 `merge only on a side parent` 两个用例。两个命令均返回 0 并清理，触发预期退出码为 1 的断言失败。
- 恢复后通过：同一组用例中，外仓 PR 查询和旁支合入检查分别返回 1，原工作树目录、Git 登记与分支 SHA 均保留。

### 远端主干上的未提交任务误删

- 输入范围：刚从远端目标分支顶端创建的工作树和本地分支。该任务没有推送、没有打开 PR，工作树状态干净。
- 性质：`remove` 和批量 `clean` 都应保留该任务。仅有祖先关系无法证明存在对应的已合入 PR。
- 属性用例：`plugins/scripts/worktree-primary-cleanliness.test.mjs`
- 撤回后失败：在 `86217e4c` 运行 `unsubmitted task at the remote tip` 两个用例。`remove` 返回成功，`clean` 删除了目录，均触发任务应保留的断言失败。
- 恢复后通过：同一组用例中，`remove` 返回失败，`clean` 跳过该任务。两者均保留原目录和分支 SHA。

### GitHub SSH 443 远端误拒绝

- 输入范围：采用 GitHub 官方 `ssh.github.com:443` 克隆地址配置远端，且合入证据完整的任务。测试通过 Git 的 URL 重写使用本地裸远端，GitHub 回应用夹具生成。
- 性质：该远端的 PR 查询应绑定到同一个 `github.com` 仓库，已核验的任务可用 Git 普通命令清理。[GitHub 的 SSH 443 克隆格式](https://docs.github.com/en/authentication/troubleshooting-ssh/using-ssh-over-the-https-port)
- 属性用例：`plugins/scripts/worktree-primary-cleanliness.test.mjs`
- 撤回后失败：在 `86217e4c` 运行 `valid SSH over 443` 用例，脚本因无法识别仓库返回 1，触发预期成功的断言失败。
- 恢复后通过：同一用例中，正确的目标仓库通过合入核对并返回 0，工作树登记、目录和本地分支均移除。

### 批量清理失败后误删不可用工作树的登记

- 输入范围：已登记但目录暂不可读的任务工作树。Git 认为该登记已过期，暂存区和工作文件各有不同的未提交内容。
- 性质：`clean` 无法核对该任务时，应保留工作树登记、本地分支和暂存索引。目录恢复后，两份文件内容应可分别读取。
- 属性用例：`plugins/scripts/worktree-primary-cleanliness.test.mjs`
- 撤回后失败：在 `930b7a30` 运行 `batch clean preserves the index of an unavailable worktree` 用例。`clean` 返回 1，但仍通过全仓 `prune` 删除该登记，工作树列表断言失败。
- 恢复后通过：同一用例中，`clean` 返回 1，登记、暂存索引及文件版本均保留，断言通过。

### 拉取或快进触发 Git 自动回收离线任务

- 输入范围：主检出达到 Git 的自动维护阈值，另有登记仍在、目录暂时不可读的旧任务。暂存区与工作文件各有不同的未提交内容。
- 性质：清理流程的远端拉取或主检出快进应保留离线任务登记、暂存索引和本地分支。恢复目录后，两份文件内容均可读取。
- 属性用例：`plugins/scripts/worktree-primary-cleanliness.test.mjs`
- 撤回后失败：在 `385a49fa` 运行两个 `automatic maintenance prune` 用例。Git 的自动维护在清理流程中回收离线任务，登记断言均失败。
- 恢复后通过：本次拉取和快进不启动 Git 自动维护。已验证的其他任务仍可按流程清理，离线任务登记、分支及原修改均保留。

### 插件物化的源码门禁触发自动回收

- 输入范围：已合入的插件源码改动触发 `ship` 的物化路径，真实源码门禁再次拉取 `origin/main`。主检出此时达到自动维护阈值，另一个任务暂时离线。
- 性质：物化源码门禁的拉取应保留其他工作树登记、暂存索引和本地分支，已验证的插件任务仍可完成清理。
- 属性用例：`plugins/scripts/worktree-primary-cleanliness.test.mjs`
- 撤回后失败：在 `1f3ce9e9` 运行 `the materialization source gate retains unavailable worktrees`。源码门禁成功，离线任务却在拉取时被回收，登记断言失败。
- 恢复后通过：正常的 `ship` 路径调用真实源码门禁，离线登记和两份未提交内容均保留。实际安装由夹具替代，未写入共享 Dev。

### 清理父工作树时连带删除子任务

- 输入范围：父任务已压缩合入且核对证据完整，Git 在其忽略目录内还登记了独立的子工作树，子任务有未提交文件。
- 性质：`remove`、`ship` 和 `clean` 都应拒绝删除该父工作树，保留两棵工作树、两条分支及子任务未提交的文件。
- 属性用例：`plugins/scripts/worktree-primary-cleanliness.test.mjs`
- 撤回后失败：在 `34df8df4` 运行 `preserves nested worktrees and both branches`。`remove` 成功删除父任务及嵌套目录，退出码断言失败。
- 恢复后通过：三个入口均拒绝删除，父子工作树登记、分支 SHA 和子任务文件均可读。

### 跨仓嵌套工作树与显式保留

- 输入范围：已合入的父工作树内还有同仓或外仓登记的子工作树，未提交文件位于被忽略的目录中。分别执行会清理父任务的命令和显式 `ship --keep-worktree`。
- 性质：父工作树清理应始终保留两边的任务与未提交文件。显式保留工作树时，已验证合入的任务仍可完成 `ship` 的同步和验收。
- 属性用例：`plugins/scripts/worktree-primary-cleanliness.test.mjs`
- 撤回后失败：在 `06ad0ae1` 运行 `preserves a nested Git worktree from another repository` 和 `ship --keep-worktree accepts a task containing a nested worktree`。前者错误删除，后者错误拒绝，退出码断言均失败。
- 恢复后通过：三个清理入口均保留外仓子任务及父任务。同仓嵌套且显式保留时 `ship` 返回成功，两棵工作树及未提交内容保留。

### 批量清理误把嵌套任务当作顶层任务

- 输入范围：父子工作树分别压缩合入，父工作树包含子工作树。子任务有被 Git 忽略的本地草稿，正常 `git status` 为空。
- 性质：父任务因包含子工作树而无法清理时，`clean` 应始终保留父子工作树、两条分支和子任务草稿，即使子任务有独立合入证明。
- 属性用例：`plugins/scripts/worktree-primary-cleanliness.test.mjs`
- 撤回后失败：在 `c291711c` 运行 `batch clean retains an independently landed nested task`。`clean` 保留了父工作树，却单独删除了子工作树，草稿存在性断言失败。
- 恢复后通过：同一夹具中，`clean` 不把嵌套路径列为独立任务，草稿、Git 登记和两条分支均保留。

### Git 索引标记遮蔽已跟踪文件的本地修改

- 输入范围：已合入的工作树有已跟踪文件被 `assume-unchanged` 或 `skip-worktree` 遮蔽，另测试正常省略文件的干净稀疏检出。[Git 索引标记文档](https://git-scm.com/docs/git-update-index)
- 性质：索引标记使 Git 无法验证已跟踪路径时，应保留工作树、分支和文件内容。常规稀疏检出省略的文件仍允许清理。
- 属性用例：`plugins/scripts/worktree-primary-cleanliness.test.mjs`
- 撤回后失败：在 `6be2792b` 运行 `preserves tracked edits hidden` 两个用例。普通 Git 删除对两种标记都返回成功，触发退出码断言失败。
- 恢复后通过：两个任务均保留，原分支 SHA 和本地修改可读。干净稀疏检出的正向用例仍可清理。

### 稀疏检出误把规则范围内的本地删除当作省略

- 输入范围：稀疏检出包含的文件被标记 `skip-worktree` 后在本地删除。另保留一条正向用例，验证按当前规则正常省略的路径。[Git 稀疏检出文档](https://git-scm.com/docs/git-sparse-checkout)
- 性质：只允许清理按当前稀疏规则省略文件的干净任务。规则范围内的本地删除被索引隐藏时，应保留工作树及本地分支。
- 属性用例：`plugins/scripts/worktree-primary-cleanliness.test.mjs`
- 撤回后失败：在 `9188105d` 运行 `hidden deletion inside its cone` 用例。`remove` 误把本地删除当作规则省略并返回成功。
- 恢复后通过：`check-rules` 确认缺失路径应在检出中，`remove` 返回失败并保留工作树与分支，正常省略用例仍成功。

### 较旧 Git 缺少稀疏规则查询命令

- 输入范围：Git 2.39.5 或测试桩模拟缺少 `check-rules`，使用真实稀疏工作树验证正常省略及被遮蔽的范围内删除。
- 性质：缺少查询命令时，仍应按当前稀疏规则确认每个缺失路径。干净任务可清理，隐藏了本地删除的任务应保留。
- 属性用例：`plugins/scripts/worktree-primary-cleanliness.test.mjs`
- 撤回后失败：在 `73cf41bf` 运行 `sparse omissions are checked when Git lacks check-rules`，正常稀疏任务在合入验证完成后仍被错误拒绝。
- 恢复后通过：在隔离的空白索引重用同一 Git 的稀疏规则，正常任务成功清理，隐藏本地删除时保留工作树及分支。

### 暂停的 Git 操作持有未提交修改

- 输入范围：已合入的任务开始 `git merge --no-ff --no-commit --autostash`，自动暂存本地已跟踪文件，普通 `git status --porcelain` 为空。
- 性质：工作树有未完成操作时，应保留工作树、分支及其自动暂存记录。恢复操作后仍能取回原修改。
- 属性用例：`plugins/scripts/worktree-primary-cleanliness.test.mjs`
- 撤回后失败：在 `92c57241` 运行 `in-progress merge autostash`，`remove` 返回成功并删除工作树的自动暂存记录，触发退出码断言失败。
- 恢复后通过：清理被拒绝，原分支与自动暂存 SHA 保留，`git merge --abort` 可取回原文件修改。

### Git notes 冲突解决内容保存在工作树的 Git 目录内

- 输入范围：已合入任务有尚未提交的 Git notes 合并。手工解决的内容存在 `NOTES_MERGE_WORKTREE`，产品文件的 `git status --porcelain` 为空。
- 性质：清理应保留工作树、分支及手工解决内容，允许后续提交 notes 合并。
- 属性用例：`plugins/scripts/worktree-primary-cleanliness.test.mjs`
- 撤回后失败：在 `421ce615` 运行 `unresolved Git notes merge`，任务被错误删除，触发退出码断言失败。
- 恢复后通过：脚本拒绝清理，原分支和 notes 解决内容保留，`git notes merge --commit` 提交的备注与原内容一致。

### 工作树扫描期间启动 Git 操作

- 输入范围：开始时任务洁净。在扫描嵌套工作树期间，以同步夹具启动 Git notes 合并并写入解决内容。
- 性质：执行删除前应重新确认当前 Git 操作状态，保留扫描期间产生的待完成操作及内容。
- 属性用例：`plugins/scripts/worktree-primary-cleanliness.test.mjs`
- 撤回后失败：在 `04ffeb28` 运行 `rechecks Git operation state`，扫描前的状态检查通过，随后清理误删工作树及解决内容。
- 恢复后通过：扫描结束后检查到新操作，任务保留，备注仍可完成提交。

### 本地历史改写误充实际合入证据

- 输入范围：一个任务的实际合入树遗漏了补丁，但本地 Git 替换对象把它显示为正确树。另一个任务的合入提交只从第二父链可达，本地 graft 把它显示在第一父链。
- 性质：合入核对只接受目标分支的真实对象与提交关系。未经远端合入的本地改写无法让任务通过清理。
- 属性用例：`plugins/scripts/worktree-primary-cleanliness.test.mjs`
- 撤回后失败：在 `04ffeb28` 运行 `actual landing despite local Git replacements` 和 `locally grafted first-parent`，本地改写让两个无充分证据的任务均被删除。
- 恢复后通过：替换对象无法遮掩实际树差异。检测到 graft 时拒绝使用本地改写后的历史，两个任务的目录、登记和分支均保留。

### 本地替换对象改变插件物化范围

- 输入范围：主检出已对齐实际压缩合入。任务改动包含插件运行时文件，本地替换对象保留相同合入树，却把第一父提交替换成已经包含插件改动的提交。
- 性质：`ship` 和 `remove --pr` 应始终按实际合入增量执行适用的插件物化，验证成功后才清理任务。
- 属性用例：`plugins/scripts/worktree-primary-cleanliness.test.mjs`
- 撤回后失败：在 `9e2d8bbd` 运行 `materializes plugin changes despite a local parent replacement`。命令返回成功并清理，但未调用安装入口，安装凭证缺失。
- 恢复后通过：核对和物化共用实际 Git 对象。两个入口均调用正确插件的安装夹具，随后用普通 Git 操作清理。未写入共享 Dev。

### 批量清理回收离线的分离工作树索引

- 输入范围：启用 SAG 回收，Git 仍登记的分离 HEAD 工作树暂时离线，另有一份归属本仓且未登记的孤儿索引。
- 性质：工作树暂不可用时，`clean` 应保留其 Git 登记、暂存索引和 SAG 索引。目录恢复后，已登记的索引应继续保留，真正的孤儿索引可回收。
- 属性用例：`plugins/scripts/worktree-primary-cleanliness.test.mjs`
- 撤回后失败：在 `34df8df4` 运行 `SAG index of an unavailable detached worktree`。`clean` 回收了已登记的工作树索引，触发索引存在性断言失败。
- 恢复后通过：目录离线时命令报告未完成，索引保留。恢复目录后命令通过，仅回收孤儿索引。使用临时 SAG 数据和空服务桩验证，未操作真实用户索引或运行 SAG 服务。

### 孤立 REBASE_HEAD 误拦已合入工作树清理

- 输入范围：临时 Git 仓库中已通过压缩合并核验且工作区干净的任务工作树，分别注入孤立 `<gitdir>/REBASE_HEAD`（无 `rebase-merge`/`rebase-apply` 目录）以及真实进行中的 `rebase-merge` / `rebase-apply` 目录。
- 性质：仅有孤立 `REBASE_HEAD` 伪引用时，`remove`、`ship` 与 `clean` 都应正常清理工作树并删除已合入分支；存在 `rebase-merge` 或 `rebase-apply` 目录时，应继续以 `in-progress git operation` 拒绝清理并保留全部状态。
- 属性用例：`plugins/scripts/worktree-primary-cleanliness.test.mjs`
- 撤回后失败：仅撤回 `worktree_git_operation` 对 `REBASE_HEAD` 的剔除后，运行 `node --test --test-name-pattern=REBASE_HEAD plugins/scripts/worktree-primary-cleanliness.test.mjs` 失败（1 fail / exit 1），输出 `has an in-progress git operation (REBASE_HEAD); worktree and branch retained` 触发 `1 !== 0` 断言失败。
- 恢复后通过：恢复修复后重跑同一命令全部通过（1 pass / 0 fail / exit 0），`remove`、`ship`、`clean` 均清理工作树与分支；`retains worktree with active rebase-merge or rebase-apply` 用例同样通过。

### 已声明干净子模块被误判为嵌套仓库并被无 --force 拒删

- 输入范围：包含真实 `.gitmodules` 声明子模块的临时 Git 仓库，覆盖已初始化干净子模块（`remove`/`ship`/`clean`）、空子模块目录配 `<gitdir>/modules/*` 元数据，以及脏子模块、子模块 `HEAD` 漂移、子模块在途 `MERGE_HEAD`、子模块 `assume-unchanged` 隐藏改动、锁定工作树、未声明嵌套仓库及兄弟工作树 `alternates` 依赖等边界样本。
- 性质：仅当所有嵌套 `.git` 与 `modules/` 元数据均来自 `HEAD:.gitmodules` 已声明子模块、工作区与子模块均洁净且匹配 `HEAD` gitlink、无隐藏索引改动、无在途 Git 操作、无兄弟 `alternates` 依赖且工作树未锁定时，允许单次 `git worktree remove --force` 清理且主检出子模块配置保持完整；任一异常边界都必须退出非零并保留工作树与现场。
- 属性用例：`plugins/scripts/worktree-primary-cleanliness.test.mjs`
- 撤回后失败：仅撤回 `inspect_nested_git_and_submodules` 与受保护 `--force` 路径后，运行 `node --test --test-name-pattern="removes worktree with clean declared submodule|removes worktree when declared submodule dir is empty" plugins/scripts/worktree-primary-cleanliness.test.mjs` 失败（2 fail / exit 1），报 `contains a nested Git checkout` 触发 `1 !== 0` 断言失败。
- 恢复后通过：恢复修复后重跑同一命令全部通过（2 pass / 0 fail / exit 0），且全部 10 个对抗性边界用例（含绝对/相对 `alternates` 依赖、`.git` 符号链接或嵌入式目录、`modules/` 未声明杂项与扫描 fail-closed）及主仓子模块配置保持完整校验全部通过。

### 批量 clean 遗漏游离 HEAD 临时构建工作树

- 输入范围：临时 Git 仓库中的游离 `HEAD` 工作树，覆盖已合入且洁净的临时构建工作树（`release-build-*` / `dev-build-*` / `smoke-build-*`）、含未提交改动的临时构建工作树、未合入提交的游离工作树，以及非临时构建前缀的游离工作树。
- 性质：`worktree.sh clean` 应自动清理洁净且提交已合入 `origin/main` 的临时构建工作树，同时保留脏树、未合入提交或非临时构建的游离工作树。
- 属性用例：`plugins/scripts/worktree-primary-cleanliness.test.mjs`
- 撤回后失败：切回 `origin/main` 版本 `worktree.sh` 后运行 `node --test --test-name-pattern="worktree clean sweeps clean merged ephemeral build worktrees" plugins/scripts/worktree-primary-cleanliness.test.mjs` 失败（1 fail / exit 1），报 `clean merged ephemeral build worktree must be swept by clean`（`true !== false`）。
- 恢复后通过：恢复修复后重跑同一命令全部通过（1 pass / 0 fail / exit 0），仅清理已合入且洁净的临时构建树，其余三类工作树均保留。

### audit 对压缩合并 PR 未识别且缺 --offline 降级

- 输入范围：包含 `ahead != 0` 分支的本地工作树与 `gh` 桩响应，覆盖本地 `HEAD` 与远端已合并 `PR` 一致、本地 `HEAD` 偏离已合并 `PR`、无 PR 的本地提交以及显式传入 `--offline` 或无效参数。
- 性质：`worktree.sh audit` 应在联网时识别 `HEAD` 匹配的已压缩合入 `PR` 并提示 `remove <name> --pr <n>`，在 `HEAD` 不匹配时给出告警而不是推荐清理，并在 `--offline` 时跳过外部查询且对非法参数返回非零。
- 属性用例：`plugins/scripts/worktree-primary-cleanliness.test.mjs`
- 撤回后失败：切回 `origin/main` 版本 `worktree.sh` 后运行 `node --test --test-name-pattern="worktree audit detects squash-merged PRs" plugins/scripts/worktree-primary-cleanliness.test.mjs` 失败（1 fail / exit 1），仅输出 `保留：ahead=1` 未匹配 `已压缩合并 PR #998，可清理`。
- 恢复后通过：恢复修复后重跑同一命令全部通过（1 pass / 0 fail / exit 0），准确区分可清理与告警场景并在 `--offline` 下无联网报错。

### clean-tmp --stale 遗漏过期 .desktop-build 构建残余

- 输入范围：包含过期与近期 `app/dsh-desktop-next/.desktop-build/{targets/*,runtime,package-runtime,cua-native,downloads}` 的临时工作区夹具。
- 性质：`clean-tmp.mjs --stale` 应清理超过有效期阈值的 `.desktop-build` 目标版本目录与运行时暂存目录，同时严格保留近期构建目录与 `.desktop-build/downloads` 下载缓存。
- 属性用例：`plugins/scripts/clean-tmp.test.mjs`
- 撤回后失败：切回 `origin/main` 版本 `clean-tmp.mjs` 后运行 `node --test --test-name-pattern="prunes stale \.desktop-build targets" plugins/scripts/clean-tmp.test.mjs` 失败（1 fail / exit 1），报 `stale .desktop-build/runtime must be removed`（`true !== false`）。
- 恢复后通过：恢复修复后重跑同一命令全部通过（1 pass / 0 fail / exit 0），过期 `targets/*` 与 `runtime` 被清除，`downloads/` 与近期目录完整保留。

## 旧标准变更

原收尾用例要求强制删除或覆盖未跟踪的规格草稿，与新规则冲突。更新后的源码门禁要求使用 Git 的普通删除，实跑用例断言锁定、脏数据与证明不足时的保留结果。

- `plugins/scripts/worktree-cleanup-3820.test.mjs` :: `worktree.sh ship 清理路径 (#3820)`
- `plugins/scripts/worktree-cleanup-3820.test.mjs` :: `ship 路径不再使用无 --force 的普通删除`
- `plugins/scripts/worktree-cleanup-3820.test.mjs` :: `删除前调用归档，再 force 删除`
- `plugins/scripts/worktree-cleanup-3820.test.mjs` :: `归档只取本任务未跟踪的 specs，不整目录复制`

巡检与实际清理共用工作树状态检查。暂存改动、未跟踪文件和子模块改动均保留。未跟踪的规格草稿同样纳入检查。

- `plugins/scripts/worktree-cleanup-3820.test.mjs` :: `仅有未跟踪 spec 时仍可清理`
- `plugins/scripts/worktree-cleanup-3820.test.mjs` :: `有已跟踪改动时判保留，不出清理命令`
- `plugins/scripts/worktree-cleanup-3820.test.mjs` :: `未跟踪的非 spec 文件同样保守保留`
- `plugins/scripts/worktree-cleanup-3820.test.mjs` :: `grep 无匹配不得中断脚本（pipefail 兜底）`

SAG 索引断言从各自的强制删除命令迁到共用清理入口，继续检查 Git 确认工作树已删除之后才触发索引清理。

- `plugins/scripts/worktree-sag-index.test.mjs` :: `ship 删除工作树之后清理该索引`
- `plugins/scripts/worktree-sag-index.test.mjs` :: `remove 与 batch clean 同样清理索引`

单次受保护 `--force` 仅豁免经过完整洁净与声明核验的子模块工作树，其余路径仍强制保持非强制 `git worktree remove`、无双 `--force`、无 `git branch -D` 与无 `rm -rf`：

- `plugins/scripts/worktree-cleanup-3820.test.mjs` :: `交付和失败回收都服从 Git 的普通删除检查`
