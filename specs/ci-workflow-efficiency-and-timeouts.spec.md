# CI 检查精简、按改动分片与超时保护

## 假设

1. 在 `pull_request` 阶段由 `plugins/scripts/quality-gate-plan.mjs` 按改动路径仅执行受影响的插件分片与 `script-regressions`（共享包、锁文件、枢纽插件、核心运行器或无法识别路径均 fail-closed 回退全量），同时在 `merge_group` 始终运行完整权威矩阵，可在不降低合入质量的前提下显著减少单插件 PR 对云端 runner 的占用。
2. 移除 `.github/workflows/ci.yml` 中 `workspace` job 与 `plugins` / `app` 完全重复的插件构建与桌面 Yarn 安装校验步骤后，全部必需检查覆盖范围保持不变，单次运行耗时与 runner 消耗降低。
3. 为活动工作流的拉取代码、依赖安装、二进制下载与各 job 显式设置 `timeout-minutes`，并移除 `quality-gate.yml` 的 `edited`/`labeled`/`unlabeled` 触发类型，可避免单步卡死拖满 20 分钟以上以及改标题或贴标签中断在途检查。

## 证伪方式

1. 若 `quality-gate-plan.mjs` 在 `merge_group`、共享包、锁文件、未知路径或无效 SHA 下未回退到全量矩阵，或 `static-and-tests` 放过被错误跳过的必需任务，则分片方案被证伪。
2. 若移除 `ci.yml` `workspace` job 中重复步骤后，`workspace-check.mjs --check` 及相关边界测试失败，或 `plugins` / `app` 不再覆盖对应构建与 `link:` 解析校验，则精简方案被证伪。
3. 若任一工作流 YAML 解析失败、丢掉既有必需检查名（`Static L0 QA & Tests`、`Plugins build and typecheck`、`Workspace metadata and local plugins`、`Desktop app check`、`Privacy scan`），或 `verify-fix-regression-test.test.mjs` 等元门禁未同步通过，则改动须修正或回退。

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：workflow
- 决策边界：精简重复 CI 工作量、为拉取代码等易挂步骤增加短超时并移除非代码事件打断触发；不可改动约束包括保留 5 项必查状态名、保持 `merge_group` 为全量权威校验、对未知或共享输入严格 fail-closed。

### 对标 1：GitHub Actions 必查矩阵与 `skipped` 语义

- 来源：https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-a-merge-queue
- 固定版本：GitHub Docs（2026-12-28 核验）
- 证据引用：https://docs.github.com/en/actions/using-workflows/workflow-syntax-for-github-actions#jobsjob_idtimeout-minutes 与 https://docs.github.com/en/actions/using-workflows/events-that-trigger-workflows#pull_request
- 证据等级：official-doc
- 许可证核验：仅参考官方工作流语义文档，未复制第三方代码或资产。
- 借鉴点：使用 `plan` job 输出动态矩阵并通过 `static-and-tests` 聚合 job 统一上报固定必需检查名，在 `pull_request` 阶段允许按判定条件跳过无关分片，避免路径过滤导致必查检查挂起；同时为 checkout、install 与 job 配置短 `timeout-minutes` 防止单步挂死。
- 不采用及原因：不在必需工作流顶层使用 `paths:` 过滤，因为未触发时 GitHub 不会上报检查状态并会导致合并阻塞；也不在 `merge_group` 上启用按改动跳过，确保合入主干前仍跑完整权威矩阵。
- 反面样本或已知限制：若 `plan` 分类器漏掉新的共享目录可能导致 PR 阶段少跑受影响测试，因此分类器对未知顶层路径一律回退全量，并由 `merge_group` 兜底。

### 对标 2：GitHub Actions `gitleaks` 固定版本与校验实践

- 来源：https://docs.github.com/en/actions/security-for-github-actions/security-guides/security-hardening-for-github-actions
- 固定版本：GitHub Docs（2026-12-28 核验）
- 证据引用：https://docs.github.com/en/actions/security-for-github-actions/security-guides/security-hardening-for-github-actions#using-third-party-actions
- 证据等级：official-doc
- 许可证核验：仅参考官方安全加固文档，所有工作流改动均为本仓原创编写。
- 借鉴点：统一将 `quality-gate.yml` 中的 `actions/checkout@v4` 固定到本仓已使用的完整 commit SHA，并在 `ci.yml` 的 `gitleaks` 下载步骤补齐 `--retry 3 --max-time 60` 与官方 SHA-256 校验，减少无响应下载与供应链漂移风险。
- 不采用及原因：本轮不一次性升级 `setup-node`/`setup-pnpm`/`upload-artifact` 的大版本，避免把无关工具链变更混入超时与精简改造。
- 反面样本或已知限制：仅靠短超时无法消除远端网络瞬断本身，但能把原本 20 多分钟以上的挂死收敛为 5 分钟内明确失败并快速重跑。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（基于现状最小改动） | 保持全量 PR 矩阵与 `edited`/`labeled`/`unlabeled` 触发，仅手动取消卡死任务 | 零配置改动，但单插件 PR 继续跑满 4 个分片且 `ci.yml` 重复构建安装，标签与正文编辑持续打断在途检查 | 并发 3 路队列开启后，单次 checkout 挂起或无谓重跑会迅速占满执行机 | 放弃 |
| 方案 B（推荐方案） | 动态 `plan` 分片（`merge_group` 恒全量）+ 去 `ci.yml` 重复步骤 + 固定 checkout 与短超时 + 去掉标签/编辑打断 | 新增约 15 秒的 `plan` job，且涉及修改 PR 标题/标签后不再自动重跑 `fix` 校验（仍由 `synchronize` 与 `merge_group` 兜底） | 若分类规则漏配新增根目录，fail-closed 会自动回退全量，避免漏测 | 采用 |

### 证伪条件与最小验证

- 推翻条件：`quality-gate-plan.mjs` 对 `merge_group` 或共享输入未返回全量，或 `static-and-tests` 在非预期跳过下误报通过，或精简后的 `ci.yml` `workspace` job 出现缺少依赖/构建产物的真实失败。
- 最小实验：运行 `quality-gate-plan.test.mjs`、`verify-fix-regression-test.test.mjs`、`run-workspace-tests.test.mjs`、`style-dom-probe.test.mjs`、`workspace-check.mjs --check` 及 `corepack pnpm prepush:check --strict-research`，并检查全部修改工作流的 YAML 合法性。
- 原创与许可证声明：全部脚本、测试与工作流配置均为本仓原创编写，未复制第三方代码或资产。

## 旧标准变更

- `plugins/scripts/verify-fix-regression-test.test.mjs` :: `quality-gate.yml 真实执行 fix 回归测试门禁与其单测（元门禁）`
  - 原断言：`quality-gate.yml` 的 `pull_request.types` 匹配 `[opened, synchronize, reopened, edited, labeled, unlabeled]`。
  - 变更理由：移除 `edited`、`labeled`、`unlabeled` 触发类型，避免改标题、更新正文或贴标签（含 `qa:pass` 标签自身变化）取消并重启在途检查；缺陷标题/标签仍会在 `opened`/`synchronize`/`reopened` 与 `merge_group` 复核。
  - 新期望证据：断言更新为匹配 `types: [opened, synchronize, reopened]`，本地元门禁测试通过。
- `plugins/scripts/run-workspace-tests.test.mjs` :: `CI shards cover every workspace package exactly once and match the workflow matrix`
  - 原断言：`workflow.jobs['plugin-tests'].strategy.matrix.shard` 为静态数组 `[...SHARD_NAMES]`。
  - 变更理由：`plugin-tests` 矩阵已改为由 `plan` job 动态输出 `fromJSON(needs.plan.outputs.shards)`，分片权威来源仍唯一绑定 `run-workspace-tests.mjs` 的 `SHARD_NAMES` / `TEST_SHARDS`。
  - 新期望证据：断言工作流使用 `${{ fromJSON(needs.plan.outputs.shards) }}` 且 `planQualityGate({ eventName: 'merge_group' }).shards` 严格等于 `[...SHARD_NAMES]`，本地测试通过。
- `plugins/scripts/style-dom-probe.test.mjs` :: `quality gate retains existing verdict and uploads only explicit failure receipt paths`
  - 原断言：`static-and-tests` 仅依赖 5 个上游 job，且要求 `SCRIPT_REGRESSIONS` 与 `PLUGIN_TESTS` 无条件为 `success`。
  - 变更理由：新增 `plan` job 后，`static-and-tests` 依赖扩展为 6 个 job，且仅在非 `merge_group` 并由 `plan` 明确判定无需执行时允许 `script-regressions` / `plugin-tests` 为 `skipped`；`merge_group` 仍强制全量 `success`。
  - 新期望证据：断言更新为校验 `PLAN`、`GATES`、`LEAK_GATE` 恒为 `success`，以及三个条件任务仅在非 `merge_group` 且对应输出满足条件时允许 `skipped`，本地测试通过。
