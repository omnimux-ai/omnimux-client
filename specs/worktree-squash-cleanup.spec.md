# 工作树合入核对与清理

[收尾规则 #670](https://github.com/omnimux-ai/omnimux-client/pull/670) 来自 [#665 的实际交付](https://github.com/omnimux-ai/omnimux-client/pull/665)。`ship` 和 `remove --pr` 共用核对逻辑。PR 查询以 Git 配置的目标远端仓库为准。先确认本地任务分支与最终 PR head 一致，并核实实际合入提交位于最新远端目标的第一父提交链上，再比较 Git 树 ID。

整树有差异时，在实际合入提交第一父提交上无冲突重放最终 PR head，比较重放与合入的树 ID。沿共同基线至该第一父提交的第一父链，对每笔提交查询关联 PR，核对其已合入状态、实际合入 SHA、目标仓库及目标分支。[GitHub 提交关联 PR 接口](https://docs.github.com/en/rest/commits/commits#list-pull-requests-associated-with-a-commit)

清理核对失败时保留工作树和分支，批量 `clean` 只处理可直接证明属于远端提交历史的任务。实际删除使用 Git 的普通命令，Git 拒绝时报告仍保留的资源。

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
