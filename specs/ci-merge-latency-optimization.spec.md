# CI 合并耗时优化（P0 1+2+3 与 P1 推前门禁）

- 追踪工单：#1172
- 分支：`chore/ci-merge-latency-optimization-issue-1172`

## 假设

近期 59 个已合并 PR 从创建到合并耗时分布为 min 15.0m、P25 24.8m、P50 44.9m、P75 55.1m、P90 76.8m（慢端集中于 55–111m）。拆解 200 次 workflow run 与 PR 时间线后，核心瓶颈假设如下：

1. **非必需重型检查阻塞入队**：`main` 分支仅要求 5 项必需检查，但 `plugins/scripts/pr-wait.mjs` 及常规 `gh pr checks --watch` 等待全量状态；`Desktop Golden E2E`（17–25m）对纯文档、治理脚本和插件单测也走 `full` 轨道（近 57 次运行 33 次取消）；`Release`（最高 27.6m）在插件 `package.json` 仅改非打包字段时仍触发三平台打包预演。
2. **Quality Gate 临界路径串行过重与分片失衡**：`Static gates & regression` 中位 386s（最慢 493s），其中 `Run regression tests` 独占 194–245s；`plugin-tests` 分片 `workflow-market` 已膨胀到 311s（`omnimux-workflow` 226s + `omnimux-market` 85s），而 `inspiration` 仅 123s；聚合 job `Static L0 QA & Tests` 仅因 `ci-verdict.mjs` 传递依赖 `pngjs` 仍重新安装工作区（41–47s）；`ci.yml`、`quality-gate.yml` 与 `desktop-e2e.yml` 未启用 pnpm/yarn 缓存。
3. **同 SHA 自取消与冗余 `push: main`**：`quality-gate.yml` 监听 `edited/labeled/unlabeled`（PR #665 为防修改标题/标签绕过一坑一测试门禁而保留），推送后立即 `gh pr edit` 会打断同 SHA 在途检查，故在 `AGENTS.md` 固化先改标题正文再推提交的操作顺序；同时 `ci.yml` 与 `desktop-e2e.yml` 仍在 `push: main` 重跑与 `merge_group` 相同的代码树，可安全移除。
4. **首推静态门禁漏跑**：近期 `CI` 失败 5/6 为漏刷 `bundle.lock.json`，`Quality Gate` PR 失败 6/7 为本地秒级可检的声明/回归/边界门禁。

收敛上述 4 项后，单轮 `Quality Gate` 临界路径预期从 6.4–8.2m 下降至约 3.5–4.5m，常规 PR 不再因非必需工作流干等 10–28m，且本地 `corepack pnpm prepush:check` 可提前拦截大多数首推失败。

## 证伪方式

- **本地确定性验证**：
  - `node --test scripts/prepush-check.test.mjs`、`node --test app/scripts/desktop-e2e-plan.test.mjs app/scripts/release-preflight-plan.test.mjs`；
  - `plugins/` 下 `run-workspace-tests.test.mjs`、`style-dom-probe.test.mjs`、`style-dom-probe-retry.test.mjs`、`ci-verdict.test.mjs`、`impact-matrix.test.mjs`、`pr-wait.test.mjs`、`docs-drift.test.mjs`、`verify-agents-md.test.mjs`、`verify-governance-registry.test.mjs`、`verify-decision-research.test.mjs` 全绿；
  - 拆分前后核对 `gates` 与 `script-regressions` 测试清单并集，确保零测试遗漏；
  - `corepack pnpm prepush:check --strict-research` 退出码为 0。
- **远端 CI 实测**：
  - 本 PR 的 5 项必需检查（`Plugins build and typecheck`、`Desktop app check`、`Privacy scan`、`Workspace metadata and local plugins`、`Static L0 QA & Tests`）全部转绿；
  - 核对 `static-and-tests` 日志确认无 `pnpm install` 步骤；核对各 job 缓存命中或首次写入日志；核对 `Desktop Golden E2E` 在非桌面运行时变更上走预期路由；
  - 合并后核对合入提交不再触发 `ci.yml` 与 `desktop-e2e.yml` 的 `push: main` 冗余运行。

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：workflow
- 决策边界：优化 omnimux-client 的 PR 与 `merge_group` CI 合并链路耗时，严格保留 `main` 分支 5 项必需检查名称与全部测试覆盖率，不削弱任何安全、泄露或质量门禁。

### 对标 1：deepseek-ai/deepseek-harness CI 工作流

- 来源：deepseek-ai/deepseek-harness（本仓 `app/deepseek-harness` 子模块）
- 固定版本：`22a53e17f6b4c38096bfa655da76c46f2f9887b3`
- 证据引用：`app/deepseek-harness/.github/workflows/ci.yml`、`app/deepseek-harness/.github/workflows/e2e.yml`
- 证据等级：source-read
- 许可证核验：上游公开仓库源码查阅，仅借鉴工作流分层与缓存顺序，未复制代码
- 借鉴点：在 `actions/setup-node` 前执行 `pnpm/action-setup` 并启用 `cache: pnpm`；将快速静态检查与重型 E2E/打包轨道分层，并发组按 ref 取消过期 PR 运行
- 不采用及原因：不引入自托管或企业专属 runner failover 与 16 核专属池配置，本仓面向公开 GitHub 标准托管 runner
- 反面样本或已知限制：重型 E2E 若同时挂在 `push: main` 与 `pull_request` 会在高频合入期频繁被取消，须改用定时巡检兜底

### 对标 2：GitHub Actions Merge Queue 与 setup-node 缓存官方规范

- 来源：GitHub Docs / actions/setup-node
- 固定版本：v6.0.0 (2026-12-24)
- 证据引用：https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/configuring-pull-request-merges/managing-a-merge-queue 与 https://github.com/actions/setup-node/releases/tag/v6.0.0
- 证据等级：official-doc
- 许可证核验：官方文档与 MIT 许可动作说明，仅参考配置契约，原创编写本仓工作流
- 借鉴点：Merge Queue 场景下 `merge_group` 与最终合入树一致，无需在 `push: main` 重复跑相同必需工作流；`actions/setup-node` 配合 `cache: pnpm` 与 `cache-dependency-path` 复用 store；`gh pr checks --required` 仅阻塞必需状态检查
- 不采用及原因：暂不启用路径过滤直接跳过 required check job（容易触发 GitHub required check 永久 Pending），仍由聚合 job `Static L0 QA & Tests` 统一上报
- 反面样本或已知限制：`actions/setup-node` 要求 `pnpm` 先于 `setup-node` 出现在 `PATH` 中，顺序写反会导致缓存探测失败；且单次 `setup-node` 仅缓存一种包管理器，Yarn 4 需独立 `actions/cache`

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（基于现状最小改动） | 仅在文档口头提醒使用 `gh pr checks --required`，不改工作流 YAML | 仍保留 386–493s 串行 `gates`、311s 失衡分片、41s 聚合重装、同 SHA 取消与冗余 `push: main` | 高频并发合入时依旧频繁排队撞车、漏跑门禁返工，无法降低单轮 CI 下限 | 放弃 |
| 方案 B（推荐方案） | 结合 `--required` 等待、路由收紧、`gates` 拆分、分片重平衡、零依赖聚合、pnpm/yarn 缓存、取消/触发去重与本地 `prepush:check` | 需同步维护 `governance-manifest.json`、工作流断言单测及多增加 1 个并行 runner job | 若 `actions/setup-node` 的 `cache: pnpm` 与 Corepack 冲突，或 `script-regressions` 隐式依赖 `gates` 产物，需按实测日志回退对应步骤 | 采用 |

### 证伪条件与最小验证

- 推翻条件：任一必需检查名称漂移或卡死 Pending；拆分或重平衡后出现任何测试用例遗漏或隔离失败；`Quality Gate` 总耗时未低于原基线（中位 ~7.8–8.1m）。
- 最小实验：在本任务 PR 及 `merge_group` 上直接对比 `gates`、`script-regressions`、4 个 `plugin-tests` 分片、`static-and-tests` 与 `CI` 各 job 耗时，并核对合入后 `main` 的事件列表。
- 原创与许可证声明：全部脚本、测试与工作流改动均为本仓原创实现，未复制第三方代码或资产；复用本仓已固定的 `actions/cache@0057852bfaa89a56745cba8c7296529d2fc39830`（v4.3.0）与现有动作版本。

## 旧标准变更

- `app/scripts/desktop-e2e-plan.test.mjs` :: `skips only recognized documentation-only changes`
  - 原断言：仅豁免根 `README/CONTRIBUTING/CHANGELOG.md` 与 `docs/*.md`，并将 `specs/issue-521.spec.md` 归入 `full`。
  - 变更原因：Issue #1172（P0-1）扩展 `NON_E2E_INPUT_PATH` 以跳过不进入桌面运行时的规格文档、演示文件、非桌面工作流、根/插件治理脚本与插件单测，避免无关 PR 触发 17–25m `Desktop Golden E2E`。
  - 新期望证据：同名逻辑更新为 `skips recognized docs, specs, demos, non-desktop workflows, governance scripts, and plugin unit tests`，继续断言 `docs/example.yml`、`plugins/plugins/omnimux/skills/example/SKILL.md`、`scripts/prepare-local-plugins.mjs`、`plugins/scripts/build-all.mjs`、`plugins/scripts/omnimux.mjs` 仍走 `full`。

- `plugins/scripts/style-dom-probe.test.mjs` :: `quality gate retains existing verdict and uploads only explicit failure receipt paths`
  - 原断言：`static-and-tests.needs` 为 `['gates', 'plugin-tests', 'full-scan', 'leak-gate']`，且要求 `static-and-tests` 含 `corepack pnpm install --frozen-lockfile --ignore-scripts`（因旧 `impact-matrix.mjs` 经 `auto-qa-gate.mjs` 传递依赖 `pngjs`）。
  - 变更原因：Issue #1172（P0-2）将重型脚本/sync 回归拆至并行 job `script-regressions`，并提取零依赖 `plugins/scripts/lib/git-changed-files.mjs` 消除聚合 job 的冗余依赖安装。
  - 新期望证据：更新断言为 `needs` 含 `script-regressions`、`Require upstream jobs` 强制校验 `$SCRIPT_REGRESSIONS = success`，且 `static-and-tests` 不执行 `pnpm install`（另由 `ci-verdict.test.mjs` 新增零第三方依赖断言兜底）。
