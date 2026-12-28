# CI 并发占用收敛与范围分流（前 4 项）

- 追踪工单：#1327
- 分支：`chore/ci-concurrency-footprint-issue-1327`

## 假设

基于过去 24 小时 100 轮 Actions 运行统计，`omnimux-client` 每个普通 PR 会拉起 13 个并发任务（合并队列同样 13 个），在组织免费 20 并发上限下频繁引发全组织排队。主分支在 #1329 已合入工作区去重、`quality-gate.yml` 移除 `edited`/`labeled`/`unlabeled` 触发、以及全链路步骤超时加固，同时远端合并队列规则集 `27606618` 已调为 `max_entries_to_build: 2`、`min_entries_to_merge_wait_minutes: 2`。本变更在此基础上补齐其余缺口（保持 5 项分支保护必过检查名不变，暂不调整 `release.yml` 与 `r2-publish.yml`）：

1. 非必需的 `Desktop Golden E2E` 仍会在所有 PR 上拉起执行机，过去 24 小时在 PR 上触发 22 次，单次占坑 15–20 分钟，而每日定时全量巡检已覆盖。增加 `on.pull_request.paths` 过滤后，无关插件、脚本与纯文档 PR 可直接 0 执行机跳过。
2. `ci.yml` 的 `Plugins build and typecheck` 与 `Desktop app check` 尚无按改动跳过机制，纯文档、纯脚本与无关单插件 PR 仍会执行完整插件构建与桌面端安装校验。增加 fail-closed `changes` 分类作业（`merge_group` 恒全量），在保留全部 5 项必查状态名的前提下按改动范围跳过无关作业。
3. #1329 新增的 `plugins/scripts/quality-gate-plan.mjs` 与 `scripts/ci-scope.mjs` 存在双份规则，且缺少部分跨插件反向依赖与未知插件目录 fail-closed 处理。将 `scripts/ci-scope.mjs` 作为唯一分类真源并由 `quality-gate-plan.mjs` 直接委托复用，可在不改变 `quality-gate.yml` `plan` 输出接口的前提下避免跨插件改动漏测。

## 证伪方式

- **本地确定性验证**：
  - `node --test scripts/ci-scope.test.mjs scripts/verify-public-boundaries.test.mjs scripts/check-pr-body.test.mjs scripts/bundle-lock.test.mjs scripts/verify-lockfile-registry.test.mjs app/scripts/desktop-e2e-plan.test.mjs`；
  - `plugins/` 下 `quality-gate-plan.test.mjs`、`run-workspace-tests.test.mjs`、`style-dom-probe.test.mjs`、`verify-fix-regression-test.test.mjs`、`verify-governance-registry.test.mjs`、`verify-test-standard-declarations.test.mjs`、`verify-decision-research.test.mjs`、`ci-verdict.test.mjs`、`docs-drift.test.mjs`、`verify-agents-md.test.mjs` 全绿；
  - 3 份修改的工作流 YAML 解析通过；
  - `corepack pnpm prepush:check --strict-research` 退出码为 0。
- **远端 CI 与规则实测**：
  - 本 PR 5 项必需检查全部通过；本 PR 修改了 `.github/workflows/desktop-e2e.yml`（故意纳入 `paths:` 自检），因此 `Desktop Golden E2E` 在本 PR 会触发以验证工作流本身，而后续无关插件、文档与脚本 PR 将 0 执行机跳过；
  - 远端读回规则集 `27606618` 确认 `max_entries_to_build == 2` 与 `min_entries_to_merge_wait_minutes == 2`。

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：workflow
- 决策边界：在 #1329 已落地优化的基础上补齐 `desktop-e2e.yml` 路径过滤、`ci.yml` `plugins`/`app` 范围分流与统一反向依赖分类器，严格保留 `main` 分支 5 项必需检查名与 fail-closed 安全性；不包含 `release.yml` 与 `r2-publish.yml` 触发路径调整。

### 对标 1：同组织网关仓 `omnimux-ai/omnimux-gateway` 范围分类器

- 来源：omnimux-ai/omnimux-gateway
- 固定版本：`0e6096eb76b2d60e410397ebf54cf7b0934ba4ea`
- 证据引用：`scripts/ops/ci-scope.mjs` 与 `.github/workflows/ci.yml`
- 证据等级：source-read
- 许可证核验：AGPL-3.0 同组织公开仓，仅借鉴 fail-closed 分类结构、动态范围输出与必需门禁 step-level skip 模式，原创编写本仓插件依赖分片映射
- 借鉴点：遇到未知路径、缺失/非法 SHA、空 diff 或非 `pull_request` 事件一律回退全量；必需检查保留 job 名称并在首步强校验分类作业成功与合法布尔值
- 不采用及原因：不照搬网关的 Go/model-contract 规则，改按本仓 `app/`、`plugins/plugins/<name>` 与跨插件依赖图建立反向分片映射
- 反面样本或已知限制：若新增插件目录未登记至 `PLUGIN_TO_SHARDS`，会 fail-closed 退回全量并由 `ci-scope.test.mjs` 的目录一致性断言立即拦截

### 对标 2：GitHub Actions 路径过滤、动态矩阵与 Merge Queue 官方文档

- 来源：GitHub Docs (Actions & Merge Queue)
- 固定版本：2026-12-28 官方文档
- 证据引用：https://docs.github.com/en/actions/using-workflows/workflow-syntax-for-github-actions#onpushpull_requestpull_request_targetpathspaths-ignore 与 https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/configuring-pull-request-merges/managing-a-merge-queue
- 证据等级：official-doc
- 许可证核验：官方文档参考，配置均为本仓原创编写
- 借鉴点：非必过重型 E2E 通过 `on.pull_request.paths` 跳过无关 PR（0 runner）；必查作业保留 job 名称并在步骤级跳过；Merge Queue 通过调低 `max_entries_to_build` 并适度延长凑批等待降低瞬时并发峰值
- 不采用及原因：不直接对分支保护必过检查使用顶层 `paths:` 过滤（会导致必过上下文永久 Pending）
- 反面样本或已知限制：修改 `.github/workflows/desktop-e2e.yml` 的 PR 本身会触发一次 E2E 自检；其余无关 PR 直接跳过

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（基于现状最小改动） | 保留 #1329 现状，不再新增 `desktop-e2e.yml` 路径过滤与 `ci.yml` 范围跳过，也不合并双份分类器 | 无关 PR 仍持续触发 15–20 分钟 E2E 并跑满 `plugins`/`app` 构建，且跨插件反向依赖缺口持续存在 | 免费并发上限仍易被无关任务占满，跨插件改动可能在 PR 阶段漏跑受影响分片 | 放弃 |
| 方案 B（推荐方案） | 路径过滤 E2E + `ci.yml` fail-closed 分流 + `scripts/ci-scope.mjs` 作为唯一真源供 `quality-gate-plan.mjs` 复用 | 需维护 `PLUGIN_TO_SHARDS` 与元门禁断言 | 新增插件漏登记或跨插件新增隐式依赖时可能扩大或遗漏分片（已通过目录全覆盖单测与保守反向依赖映射兜底） | 采用 |

### 证伪条件与最小验证

- 推翻条件：任一必需检查名变化或卡 Pending；分类器异常或 `merge_group` 未回退全量；纯单插件改动漏跑反向依赖它的分片；#1329 的工作区去重或超时加固出现回退。
- 最小实验：运行全部相关单测与 `prepush:check --strict-research`，校验修改工作流 YAML 合法性，验证本 PR 5 项必查状态全绿及规则集 `27606618` 读回一致。
- 原创与许可证声明：全部代码与配置均为本仓原创编写，未复制第三方源码或资产。

## 旧标准变更

- `plugins/scripts/quality-gate-plan.test.mjs` :: `single-plugin PR changes run only their owning shard without script-regressions`
  - 原断言：仅校验插件自身所属分片（`omnimux-workflow -> ['workflow']`、`omnimux-bots -> ['rest']`、`omnimux-market -> ['market-inspiration']`），未覆盖跨插件反向依赖测试分片。
  - 变更原因：工单 #1327 将 `quality-gate-plan.mjs` 统一委托给 `scripts/ci-scope.mjs`，按仓库内实际跨插件引用关系补齐反向依赖分片（`omnimux-workflow -> ['workflow', 'rest']`、`omnimux-bots -> ['hub', 'rest']`、`omnimux-market -> ['hub', 'workflow', 'market-inspiration']`），避免 PR 阶段漏测受影响的下游插件。
  - 新期望证据：补充无跨插件引用样本 `omnimux-products -> ['rest']` 证明孤立插件仍只跑单分片，并更新 `omnimux-workflow`、`omnimux-bots`、`omnimux-market` 与组合改动断言至完整反向依赖分片集合。
