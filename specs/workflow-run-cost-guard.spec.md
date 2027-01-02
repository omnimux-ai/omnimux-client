# 规格：workflow_run 宿主前置成本与批量审批守卫及 dry_run 遥测口径修复

## 背景与目标

在无提示批量电商工作流端到端测试中，发现两项计费安全与观测准确性缺陷：

1. **P0 — `workflow_run` 绕过宿主 `tools/pre-execute` 费用与批量审批守卫**：`plugins/plugins/omnimux/src/tools/runtime-guard.js` 已保护 `omnimux_{image,video,audio}_submit`，但 `workflow_run` 会直接通过 `executionManager.createExecution(...)` 启动包含多张图片和视频生成节点的画布执行，未经过宿主统一的批量阈值（`>= 4`）、点数上限（`> 50`）、未知报价（恒定 `allowRemember: false`）与评估器 fail-closed 拦截。
2. **P1 — `catalog-telemetry.js` 将 `workflow_run` 的非计费或失败调用误记为 `generation`**：`mountCatalogTelemetry` 未向 `recordToolResult` 传递 `exec.arguments`，且 `classifyToolOutcome` 对 `workflow_run` 未排除 `dry_run`、`charged: false`、`execution_id` 续查和错误回执。

本规格定义最小跨插件改动方案：在现有 `omnimux-workflow` 宿主服务上挂接只读 `estimateRunCost(args, exec)`（不新增 Cordis 服务名，不新增跨插件静态导入），接入 `runtime-guard.js` 与 `apply.js`，并同步修复 `catalog-telemetry.js` 与 `plugins/docs/contracts/plugin-security-boundaries.md` 第 7 节。

## 假设

假设现有 `omnimux-workflow` 服务可在 `tools/pre-execute` 执行时通过 `ctx.get('omnimux-workflow')` 懒读取到 `estimateRunCost(args, exec)`；复用只读的 `prepareExecutionAdmission` 与 `estimateSubgraphCost` 即可在不触发 `executionManager.createExecution` 的前提下准确计算目标子图的媒体节点数、多图 `n` 展开项数、已知总点数、BYOK 与未知报价节点；同时向 `recordToolResult` 传入可选第 4 参数 `args` 不会破坏既有 3 参数调用兼容性。

## 证伪方式

如果出现以下任一结果即证伪上述假设：1) `workflow_run` 在批量（`>= 4` 节点或 `n` 展开项数）、高额（`> 50` 点）、未知报价、非法 `max_points` 或评估器缺失/抛错时仍被放行至 `createExecution`；2) 未知报价节点允许会话记住（`allowRemember: true`）或被 `allow_unknown_cost` 绕过；3) `dry_run`、`charged: false`、`execution_id` 轮询或错误回执仍被 `catalog-telemetry.js` 记为 `kind: 'generation'`。

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：security, contract
- 决策边界：涉及宿主 `tools/pre-execute` 运行时安全与计费审批守卫、`plugins/docs/contracts/plugin-security-boundaries.md` 安全边界契约，以及 `omnimux-workflow` 既有宿主服务接口扩展，严禁弱化破坏性或未知价格拦截，严禁新增 Cordis 服务名或跨插件私有源码导入。

### 对标 1：openai/openai-agents-js

- 来源：openai/openai-agents-js
- 固定版本：dc14d48dabaabd22e37b53960d580c353bf7328b
- 证据引用：https://github.com/openai/openai-agents-js/blob/dc14d48dabaabd22e37b53960d580c353bf7328b/packages/agents-core/src/tool.ts
- 证据等级：source-read
- 许可证核验：MIT 许可证，仅参考动态前置审批谓词设计思路，未复制任何代码
- 借鉴点：使用按调用输入实时计算的异步审批谓词（而非静态布尔开关），使 `dry_run`、`execution_id` 轮询与无媒体画布自动豁免，而批量或未知报价任务在真正执行前暂停等待人工确认。
- 不采用及原因：不把计费策略分散硬编码到各工具定义中，以免新增或重构工具时遗漏统一阈值与交互确认卡路由。
- 反面样本或已知限制：若审批谓词抛错或返回非预期结构，宽松默认值会导致误放行；本方案在 `runtime-guard.js` 中对缺失、抛错或畸形报价强制 fail-closed。

### 对标 2：langchain-ai/langchain

- 来源：langchain-ai/langchain
- 固定版本：08101315df9fb128c463ca30402b4764b51258a9
- 证据引用：https://github.com/langchain-ai/langchain/blob/08101315df9fb128c463ca30402b4764b51258a9/libs/langchain_v1/langchain/agents/middleware/human_in_the_loop.py
- 证据等级：source-read
- 许可证核验：MIT 许可证，仅参考集中式工具执行前拦截器分层，未复制任何代码
- 借鉴点：在工具执行前的集中中间件层统一维护 `interrupt_on` 风险策略与决策路由，与具体工具执行函数解耦，保证所有调用入口共享同一批准、拒绝附指导与取消契约。
- 不采用及原因：不引入外部 Python 中间件或独立 checkpointer，直接复用宿主既有 `tools/pre-execute` 钩子与 `interactiveConfirm` 队列。
- 反面样本或已知限制：集中拦截层若缺乏域内只读预检接缝，无法获知工作流画布内部节点数量与模型报价；本方案通过现有 `omnimux-workflow` 服务的 `estimateRunCost` 补齐这一缺口。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（基于现状最小改动：仅靠提示词约束或工具内 `max_points` 参数拦截） | 零跨插件改动 | 模型未传 `max_points` 或违背口头承诺时仍会直接启动批量付费生成，与单图/视频守卫口径分裂 | 无提示场景下模型可跳过 `dry_run` 直接调用 `workflow_run` 触发 10 节点付费任务 | 放弃 |
| 方案 B（推荐方案：在现有 `omnimux-workflow` 服务挂接只读 `estimateRunCost` 并接入宿主 `runtime-guard.js`） | 与 `omnimux_{image,video,audio}_submit` 共享统一阈值、交互确认卡与 fail-closed 契约，零新增 Cordis 服务名 | 需在 `omnimux-workflow` 复用 `prepareExecutionAdmission` 执行一次只读准入与成本评估 | 若服务未挂载或评估抛错，按 fail-closed 弹窗要求人工确认，不静默放行 | 采用 |

### 证伪条件与最小验证

- 推翻条件：任何带付费媒体生成节点的 `workflow_run` 在超出批量阈值、超出点数上限、含未知报价或评估器不可用时未触发人工确认；或 `dry_run` / `execution_id` / 失败回执仍被计入 `generationCalls`。
- 最小实验：分别为 `runtime-guard.js`（含真实 `apply.js` 接线）、`createWorkflowRunCostEstimator` 与 `catalog-telemetry.js` 编写针对性回归测试，核对回退 `origin/main` 必失败、恢复补丁必通过，并在隔离 Dev 环境复测批量电商工作流无提示盲测。
- 原创与许可证声明：全部实现为本仓原创代码，未复制第三方源码或资产。

## 回归验证

### 缺陷 1：workflow_run 绕过宿主 tools/pre-execute 批量与高额/未知费用审批

- 输入范围：覆盖仅 `dry_run: true` 与 `execution_id` 豁免（驼峰 `dryRun: true` 不得豁免）、`max_points` 非数值/非有限/负数/超 50 阈值（且 `max_points > 50` 仍先评估报价，含未知报价节点时强制 `allowRemember: false`）、评估器缺失/抛错/畸形载荷（含 `status: 'quoted'` 且 `mediaNodeCount === 0`）fail-closed、`invalid`/`free`/小额/单 BYOK 放行、批量 `>= 4` 节点或 `n` 展开项数（含 BYOK）、总点数 `> 50`、未知报价混合批量强制 `allowRemember: false`（即便带 `allow_unknown_cost` 与 `max_points`）及异步中止 `cancel`（真实 `apply.js` 懒接线回归位于 `plugins/plugins/omnimux/src/host/apply.test.js`）。
- 性质：`runtime-guard.js` 对需计费的 `workflow_run` 强制复用统一阈值、未知报价禁用会话记住与 fail-closed 审批语义，豁免无副作用调用并透传非法图自愈错误。
- 属性用例：`plugins/plugins/omnimux/src/tools/runtime-guard.test.js`
- 撤回后失败：在临时回退 `origin/main` 的 `runtime-guard.js` 与 `apply.js` 后运行 `node --test plugins/plugins/omnimux/src/tools/runtime-guard.test.js`，第 456 行断言失败（`AssertionError: actual undefined !== expected 'deny'`），未拦截非法 `max_points` 及后续批量/高额/未知报价路径。
- 恢复后通过：恢复补丁后重跑 `node --test plugins/plugins/omnimux/src/tools/runtime-guard.test.js plugins/plugins/omnimux/src/session/catalog-telemetry.test.js plugins/plugins/omnimux-workflow/src/workflow/agent/costEstimate.test.mjs`，16/16 全部通过（exit 0）。

### 缺陷 2：omnimux-workflow 缺少供宿主预检消费的只读子图成本与批量评估入口

- 输入范围：覆盖 5 新品防晒批量画布（5 图 + 5 视频共 10 节点 62.5 点）、单图 `n: 4` 项数展开、纯导入免费画布、已知与未知报价混合画布、已登记模型 BYOK 画布、未绑定项目 `project-required`、模型就绪错误 `configuration-error`、无效 `max_parallel`/画布/子图及 `dry_run`/`execution_id` 豁免。
- 性质：`createWorkflowRunCostEstimator` 在不调用 `executionManager.createExecution` 的前提下返回与 `workflow_run` 一致的准入、批量项数和报价状态。
- 属性用例：`plugins/plugins/omnimux-workflow/src/workflow/agent/costEstimate.test.mjs`
- 撤回后失败：临时回退 `origin/main` 的 `agentReadTools.ts` 后运行 `node --test plugins/plugins/omnimux-workflow/src/workflow/agent/costEstimate.test.mjs`，因缺少 `createWorkflowRunCostEstimator` 导出导致测试文件失败（`pass 0, fail 1`）。
- 恢复后通过：恢复补丁后单独及联合重跑 `costEstimate.test.mjs`，5/5（及联合 16/16）全部通过（exit 0）。

### 缺陷 3：catalog-telemetry 将 workflow_run 的 dry_run、轮询与失败回执误计入 generation

- 输入范围：覆盖 `mode: 'dry_run'`、`charged: false`、`args.dry_run: true`、`args.execution_id` 续查、错误回执（`isError: true`、`ok: false`、`error: 'configuration_error'`）、未实现驼峰 `args.dryRun: true` 仍计入真实生成、真实新执行回执，以及 `mountCatalogTelemetry` 在 `tools/result` 上透传 `exec.arguments`。
- 性质：`workflow_run` 仅在非失败、非预演、非续查的新执行调用上计入 `kind: 'generation'`，并保持 3 参数调用向后兼容。
- 属性用例：`plugins/plugins/omnimux/src/session/catalog-telemetry.test.js`
- 撤回后失败：临时回退 `origin/main` 的 `catalog-telemetry.js` 后运行 `node --test plugins/plugins/omnimux/src/session/catalog-telemetry.test.js`，第 213 行断言失败（`actual: { sessionPrefix: 'sess-wf-tele', tool: 'workflow_run', kind: 'generation', skippedDiscovery: true }`, `expected: null`）。
- 恢复后通过：恢复补丁后重跑 `node --test plugins/plugins/omnimux/src/tools/runtime-guard.test.js plugins/plugins/omnimux/src/session/catalog-telemetry.test.js plugins/plugins/omnimux-workflow/src/workflow/agent/costEstimate.test.mjs`，16/16 全部通过（exit 0）。
