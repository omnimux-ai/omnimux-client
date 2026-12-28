# 桌面端端到端测试模块分流与多智能体协作精简

- 追踪工单：#1376
- 分支：`chore/desktop-e2e-routing-and-bots-slim`

## 假设

基于云端 `Desktop Golden E2E (Ubuntu Xvfb)`（Run `52220403038`）实测，当前总耗时 `21m 47s`（距 25 分钟强制超时仅剩 3 分钟余量），其中：

1. 环境准备与编译打包仅 `2m 49s`（13%）。
2. 全部 15 组串行端到端用例耗时 `18m 50s`（87%）：9 组已随正式桌面包发行的核心用例合计 `6m 48s`；6 组处于 `alpha` 隔离层（未打入正式桌面包）的 `omnimux-bots` 专项用例合计 `11m 50s`（M1 `102.2s`、M2 `122.3s`、M3 `138.4s`、M4 `113.2s`、M5 `145.5s`、M6 `89.0s`）。

按已确认的方案 1 与方案 3（暂不动并行度配置）：

1. 在 `app/scripts/desktop-e2e-plan.mjs` 中将常规桌面改动路由到 9 组核心用例，改动 `bots-m2-flow.ts` 至 `bots-m6-flow.ts` 时精确拉起受影响的专项用例；`plugins/plugins/omnimux-bots/**`、`plugins/packages/dsh-ui-kit/`、`plugins/packages/host-kit/`、`bots-m1-flow.ts`（同时被两份核心用例引用）、`schedule`、`workflow_dispatch`、`plugin-tiers.json`、测试框架/策略/路由配置与未知路径仍 fail-closed 执行全量 15 组。
2. 在 `bots-m1-flow.ts` 至 `bots-m6-flow.ts` 中引入 `fullParity = options.fullParity ?? Boolean(recorder)` 开关：打包发布验收脚本 `run-packaged-bots-acceptance.ts` 传入 `recorder` 时保留 100% 全量 AC-1..AC-10 截图与校验；Golden 端到端模式保留真实启停、核心主链路、跨边界隔离、审批写盘与 `SIGKILL` 崩溃恢复，仅把已由 `omnimux-bots` 轻量单测/界面测试覆盖的重复规则往返（含 M3 的 15.8 秒硬等待）、多轮重复深浅色/390px 巡检与冗余预热回合收敛到 `fullParity` 分支，并在 `bot-team-ui.e2e.test.js` 补齐浮层/抽屉固定定位与窄屏约束样式、主题不透明表面 token 与中英文文案零中点回归断言。

## 证伪方式

- **路由单测**：运行 `node --test app/scripts/desktop-e2e-plan.test.mjs app/scripts/verify-desktop-golden-policy.test.mjs`，确认常规桌面改动仅选中 9 组核心用例、各 `bots-m*-flow.ts` 精确选中受影响的专项用例，且 `plugin-tiers.json`、`omnimux-bots/**`、harness/config/policy、未知路径与 `schedule`/`workflow_dispatch` 均 fail-closed 回退全量。
- **策略与合规校验**：运行 `node app/scripts/verify-desktop-golden-policy.mjs` 确认返回 `OK`（`vitest.golden.config.ts` 未放宽、`fileParallelism: false` 与 `maxConcurrency: 1` 未改、`OMNIMUX_PRODUCT_BUNDLES` 契约完整）。
- **轻量测试覆盖**：运行 `omnimux-bots` 客户端与宿主关键单测（含新增 CSS 窄屏/不透明表面/零中点断言），确认被收敛的规则与样式均已有确定性快速测试覆盖。
- **端到端与云端实测**：本 PR 改动 `app/scripts/desktop-e2e-plan.mjs`，云端 `Desktop Golden E2E (Ubuntu Xvfb)` 会 fail-closed 运行全部 15 组用例，可直接对比 6 组专项用例与全量总耗时的前后变化。

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：workflow
- 决策边界：优化桌面端端到端测试模块分流与 `alpha` 专项用例冗余校验；严守 `verify-desktop-golden-policy.mjs`、不改变 `vitest.golden.config.ts` 串行配置、不削弱 `run-packaged-bots-acceptance.ts` 打包验收覆盖，不修改 `release.yml` 与 `r2-publish.yml`。

### 对标 1：Playwright 官方测试分层与 CI 分片指南

- 来源：Playwright Docs (Best Practices & Sharding)
- 固定版本：2026-12-28 官方文档
- 证据引用：https://playwright.dev/docs/best-practices 与 https://playwright.dev/docs/ci
- 证据等级：official-doc
- 许可证核验：仅参考官方测试工程实践，未复制第三方代码或资产。
- 借鉴点：避免在端到端流程中使用固定长时间 `waitForTimeout` 与重复的纯规则校验；将确定性规则下沉到单元测试，端到端聚焦真实启动、关键跨进程主链路与持久恢复。
- 不采用及原因：暂不启用并行 worker（方案 2 需先单独完成端口与临时目录隔离审计）。
- 反面样本或已知限制：若部分端到端流间存在隐式状态依赖，跳过子步骤可能导致后置断言失效，因此须保留完整状态创建并通过真实端到端实跑校验。

### 对标 2：GitHub Actions 按路径精选测试用例（`desktop-e2e-plan.mjs` 既有契约）

- 来源：omnimux-ai/omnimux-client
- 固定版本：`3287a7234`
- 证据引用：`app/scripts/desktop-e2e-plan.mjs` 与 `.github/workflows/desktop-e2e.yml`
- 证据等级：source-read
- 许可证核验：本仓自有模块原创扩展。
- 借鉴点：沿用既有 `lane: 'specs'` 与 fail-closed `FULL` 契约，不改动 `.github/workflows/desktop-e2e.yml` 即可安全按改动选择核心 9 组或指定专项用例，未知输入和定时巡检一律回退全量。
- 不采用及原因：不通过修改 `vitest.golden.config.ts` 的 `include`/`exclude` 过滤用例（违反 `verify-desktop-golden-policy.mjs`）。
- 反面样本或已知限制：`plugins/plugins/omnimux-bots/**` 变动仍会触发全量 15 组，确保未预期的跨层影响被覆盖。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（基于现状最小改动） | 保持全部 PR 跑满 15 组及全部重复校验，不改代码 | 单次 21m 47s 贴近 25m 超时线，普通桌面改动被 `alpha` 专项用例拖慢 12 分钟 | 稍遇执行机抖动即超时判红 | 放弃 |
| 方案 B（推荐方案） | 常规桌面 PR 只跑 9 组核心用例 + 精简 `alpha` 专项用例中已单测覆盖的重复步骤（打包验收模式保持全量） | 需维护 `BOTS_FLOW_TO_SPECS` 映射表与 `fullParity` 分支 | 新增 bots 依赖文件漏配映射时可能触发核心而非专项（已对 `plugins/plugins/omnimux-bots/**` 与共享 harness 严格 fail-closed 回退全量） | 采用 |

### 证伪条件与最小验证

- 推翻条件：`verify-desktop-golden-policy.mjs` 报错；常规桌面改动漏跑 9 组核心用例；`run-packaged-bots-acceptance.ts` 因参数变更或提前跳过丢掉截图/验收步骤；任一精简后的 `04`–`09` 专项用例在云端失败。
- 最小实验：本地通过路由单测、策略门禁、`omnimux-bots` 关键单测与 `prepush:check --strict-research`，并在本 PR 云端运行完整 15 组 Ubuntu Xvfb 端到端验证实际提速与全绿。
- 原创与许可证声明：全部改动均为本仓原创编写，未复制第三方代码或资产。
