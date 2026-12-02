# 规格说明：工作流按模态并发池、429 有界退避与可配置 max_parallel（#567）

## 假设

- 多镜并行工作流中不同模态（生图/生视频/音频/文本）的上游配额与长尾耗时不同，此前全局单一 `DEFAULT_SEAM_CONCURRENCY = 2` 会让少数慢视频任务阻塞全部分支的提交与轮询。
- 将短生命周期的提交阶段与按模态隔离的等待/对账信号量解耦（`submit: 6`、`image: 6`、`video: 4`、`audio: 4`、`text: 6`），在遇到 HTTP 429 时先释放信号量槽位再按 `Retry-After`（上限 3 次）退避重试，同时保持显式 `maxConcurrency` / `OMNIMUX_WORKFLOW_MAX_SEAM_CONCURRENCY` 全局覆盖优先级，能够在不扩大故障面且不引入死锁/槽位泄漏的前提下提升多模态并发吞吐。
- 将默认 `maxParallel` 从 `3` 提高至 `4` 并在 `workflow_create`、`workflow_run` 与 `POST /workspaces/:id/executions` 开放 `1..16` 整数 `max_parallel` 校验入口，与工作区快照既有 Schema 区间保持一致。

## 核心改动

1. **`omnimuxGateway.ts` 并发与限流退避**
   - 当传入正数 `maxConcurrency` 或环境变量 `OMNIMUX_WORKFLOW_MAX_SEAM_CONCURRENCY` 时，沿用单全局信号量保持向后兼容。
   - 默认路径启用短生命周期 `submitSemaphore`（默认 `6`）与按模态独立池（`image: 6, video: 4, audio: 4, text: 6`），并支持按模态选项与环境变量覆写。
   - 信号量 `acquire(signal)` 支持中止清理 waiter；捕获 HTTP 429（精确匹配 `429` 状态或限流错误码）时在 `finally` 释放信号量后再睡眠等待 `Retry-After` 或指数抖动退避（默认最多重试 3 次），非 429 错误与已中止调用不重试。
2. **默认并发度 `4` 与 `1..16` 参数开放**
   - 统一导出 `DEFAULT_MAX_PARALLEL = 4` 与 `isValidMaxParallel`（`1..16` 安全整数），同步更新画布默认设置、调度器、执行管理器、无头执行入口、持久化恢复默认值及便携工作流文件默认值。
   - 在 `workflow_create`、`workflow_run`（禁止与 `execution_id` 混用）及 `POST /workspaces/:id/executions` 接入严格范围校验与透传，同步更新 `plugins/docs/contracts/plugin-agent-tools-inventory.md`。

## 旧标准变更

- `plugins/plugins/omnimux-workflow/src/workflow/seam-gateway.test.mjs` :: `并发上限：宽 DAG（maxParallel=8）下 seam 并发被压到 ≤2（默认值）`
- `plugins/plugins/omnimux-workflow/src/workflow/agent-tools.test.mjs` :: `workflow_snapshot default returns a compact summary`

## 证伪方式

- 在 `plugins/plugins/omnimux-workflow/src/workflow/seam/modalityConcurrency.test.mjs` 与既有套件执行 `corepack pnpm --dir plugins --filter omnimux-workflow test`、`corepack pnpm --dir plugins run typecheck`、`corepack pnpm --dir plugins run verify:tools` 与 `corepack pnpm --dir plugins run test:agent-tools`，实测验证：4 路慢视频阻塞期间 6 路图片仍并发完成、`submit` 不受长轮询阻塞、显式 `maxConcurrency` 保留生效、429 在释放信号量后最多重试 3 次且非 429 与 `AbortSignal` 不误重试、越界或非法 `max_parallel` 全部失败关闭且默认 `maxParallel === 4`。
