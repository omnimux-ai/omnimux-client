# fix(workflow): 后端任务终态回写画布节点、版本协调与重开按节点补拉恢复

关联工单：#1753

## 假设

创作画布中长耗时节点生成卡在 40% 且重开后被标为 `skipped` 丢图，根因在于三条独立链路同时缺位：

1. 后端仅把生成的产物文件与 `execution.json` 落盘，不向 `WorkspaceStore` 的 `canvas.json` 回写终态节点结果；一旦前端 SSE 在完成前断开或页签卸载，产物永远无法进入画布文档。
2. 模块单例 `useExecutionStore` 在画布卸载或切换工作区时未重置，残留的僵尸 `activeRunCount > 0` 会让重开时的 `shouldConvergeInFlightOnReload(...)` 恒为 `false`，节点永久停在 40%。
3. 重开恢复仅筛选内存中仍在运行的任务（重启后内存为空），直接将孤立在飞节点收敛为 `skipped`，既不按节点查询最近已完成/失败的磁盘执行记录，也不在并发存在其它活跃任务时补拉已终态兄弟节点。

## 证伪方式

1. 无 SSE 订阅者运行 `node_complete` / `node_error` / `execution_error` 后，`WorkspaceStore` 中对应节点的 `executionStatus` 仍保持 `running` 或缺少产物与 `lastExecutionId`，即证伪后端权威回写。
2. 后端写入终态结果推进画布版本后，前端并发编辑另一节点并触发自动保存 409 时弹出冲突条或丢失任一侧更改，即证伪版本协调；若后端混入非执行字段或用户手动替换产物仍被静默合并，同样证伪冲突保护。
3. 画布卸载或切换 `workspaceId` 后 `useExecutionStore.activeRunCount` 仍大于 `0`，或重开时在 `live` 为空/存在活跃兄弟任务的情况下仍把已完成/失败节点标为 `skipped`，即证伪生命周期清理与按节点补拉恢复。

## 开源对标与方案决策

- 决策级别：L2-Light
- 决策类型：architecture
- 决策边界：在不改变 `WorkspaceStore` 乐观锁语义、不静默吞并真实内容冲突、且不新增常驻后台轮询的前提下，收口后端终态节点回写、前端并发编辑版本协调与重开按节点补拉恢复。

### 对标 1：仓内 Clip 导出回写与版本协调（`rebaseClipWrite`）

- 来源：`plugins/plugins/omnimux-workflow/src/canvas/bridge/rebaseClipWrite.ts`
- 固定版本：`3e93341867aeffeb7dc875dc0a4de495f87a1072`
- 证据引用：`plugins/plugins/omnimux-workflow/src/canvas/bridge/rebaseClipWrite.ts`（`planClipWriteRebase`）与 `plugins/plugins/omnimux-workflow/src/canvas/bridge/useWorkspacePersistence.ts`（`resolveRemoteAdvance`、`performSave`）
- 证据等级：source-read
- 借鉴点：沿用既有「服务端按白名单原子写入 + 前端 409/版本轮询仅对纯白名单增量执行 `canonicalJson` 校验后无冲突 rebase + 保留历史帧 `replayHistory` + 混入其它字段仍交回真实冲突 UI」的模式，将 `planClipWriteRebase` 与新建 `planExecutionWriteRebase` 组合为 `planHostWriteRebase`。
- 不采用及原因：不采用关闭乐观锁或整图 last-write-wins 覆盖（会静默吞并用户在另一节点的编辑与 Agent 工具修改）；也不修改既有 `rebaseClipWrite.ts` 边界，避免引入 Clip 导出回放回归。
- 反面样本或已知限制：`JSON.stringify` 对对象键序敏感，当后端 zod 与前端 `sanitizeNodes` 写出不同键序时会误判冲突；因此 `planExecutionWriteRebase` 改用 `canonicalJson` 做键序无关比较。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（基于现状最小改动）：仅在前端增加重开后按节点查磁盘补拉，不做后端回写 | 改动面更小，可缓解重开丢图 | 页签不可见且进程未崩溃时磁盘 `canvas.json` 仍长期残留 `running 40%`，Agent/外部读取画布看不到成图，且仍依赖前端曾经在场保存 | 浏览器/桌面端异常退出或用户切离页签后由 Agent 直接读取工作区快照时，节点无成图 | 放弃 |
| 方案 B（推荐方案）：共享补丁契约 + 后端终态权威回写 + 白名单 `canonicalJson` 版本协调 + 卸载重置与重开按节点补拉 | 无论断连、卸载、切画布还是 Host 重启，产物和失败态均权威收敛且不吞真实冲突 | 需维护共享执行字段白名单 `EXECUTION_OUTCOME_FIELDS` 并覆盖多节点/旧任务/删除节点竞态 | 若单节点同时被用户手动替换产物且后端回写到达，仍按保守原则交回冲突条由用户确认 | 采用 |

### 证伪条件与最小验证

- 推翻条件：若既有 `clipWriteHistory`、`submissionSaveBarrier` 或 `seam-gateway` 用例证明 `node_complete` / `node_error` 不得推进 `WorkspaceStore.version`，或发现 `EXECUTION_OUTCOME_FIELDS` rebase 导致任一真实冲突被吞并，则停止合并并回退至更窄策略。
- 最小实验：通过 `executionCanvasWriteback.test.mjs`、`rebaseExecutionWrite.test.mjs`、`executionReopenRecovery.test.mjs` 与全量 `omnimux-workflow` 测试验证回写、版本协调、清理与补拉四条链路全部通过且无既有回归。
- 原创与许可证声明：全部实现为本仓原创代码，沿用仓库 AGPL-3.0 协议，未复制任何第三方代码或视觉资产。

## 回归验证

### 后端终态结果直写画布与磁盘按节点补拉

- 输入范围：零 SSE 订阅者下的图像/文本 `node_complete`、带既有 `taskId` 的 `node_error` / `execution_error`、已删除节点与更旧运行并发结束，以及重启后内存为空时带 `nodeIds` 查询的跨工作区记录。
- 性质：终态结果与错误直接写入 `WorkspaceStore` 并清掉实时进度字段，失败不覆盖既有 `taskId`，重复写入不额外递增版本号，不复活已删节点也不被更旧运行覆盖，且重启后 `GET /executions?nodeIds=...` 仅返回当前工作区各节点最新记录。
- 属性用例：`plugins/plugins/omnimux-workflow/src/workflow/execution/executionCanvasWriteback.test.mjs`
- 撤回后失败：在内存临时禁用 `ExecutionManager.ts` 中的 `onNodeOutcome` 接线后运行 `node --test plugins/plugins/omnimux-workflow/src/workflow/execution/executionCanvasWriteback.test.mjs`，图像/文本完成与失败 2 项业务断言失败（预期 `'completed'` / `'error'`，实际仍为 `'running'`，exit 1）。
- 恢复后通过：恢复同一文件后运行同一命令，4/4 全部通过（exit 0）。

### 后端回写与前端并发编辑无冲突版本协调

- 输入范围：基准图、仅含 `EXECUTION_OUTCOME_FIELDS` 终态增量的远端快照（含不同对象键序与边变更拒绝）、含其它节点本地编辑/删除/更新运行/手动替换产物的本地快照、`WorkspaceStore` + `createWorkspaceRoutes` 真实 409 自动保存场景，以及 3s 外部轮询合并后触发旧 1s 防抖定时器场景。
- 性质：纯执行字段远端推进（含不同对象键序）可干净 rebase 到并发本地编辑并清掉本地新增瞬态进度字段而不触发 `conflict`；3s 轮询合并后旧 1s 防抖定时器会以合并图重排而不会把已完成节点回退成 `running`；混入非执行字段、改边或本地手动改动同一产物字段时拒绝静默合并；已删节点不复活、本地更新运行不被覆盖。
- 属性用例：`plugins/plugins/omnimux-workflow/src/canvas/bridge/rebaseExecutionWrite.test.mjs`
- 撤回后失败：在内存临时让 `planHostWriteRebase` 跳过 `planExecutionWriteRebase` 后运行 `node --test plugins/plugins/omnimux-workflow/src/canvas/bridge/rebaseExecutionWrite.test.mjs`，纯执行协调与 409 自动保存 2 项业务断言失败（`expected clean rebase` 得到 `undefined`，以及最终版本预期 `3` 实际停在 `2`，exit 1）。
- 恢复后通过：恢复同一文件并补充键序无关、边变更拒绝、瞬态进度清理与 3s 轮询重排旧防抖用例后运行同一命令，4/4 全部通过（exit 0）。

### 卸载/切画布清理内存执行态与重开按节点补拉恢复

- 输入范围：活跃运行中卸载控制器或切换 `workspaceId`（`ws_a` 到 `ws_b`）；重启后 `live` 列表为空但节点滞留 `running 40%`；同时存在 1 条活跃任务与已完成兄弟节点；无 `lastExecutionId` 的旧 `taskId` 节点、显式 `lastExecutionId` 指向 404 的节点、显式 `lastExecutionId` 遇到瞬时 500 失败的节点，以及活跃运行 `nodeStates` 尚未列出下游节点的场景。
- 性质：卸载或切换工作区立即关闭全部 SSE 流并把 `useExecutionStore` 重置为 `activeRunCount === 0`；重开时即使无活跃列表或存在其它活跃节点，仍按节点补拉最新已完成产物或错误详情；仅在确认 404 且活跃列表全部加载成功时把显式 `lastExecutionId` 收敛为 `skipped`，瞬时 500 失败和匹配到活跃运行但尚无 `nodeStates` 的下游节点均保留在飞态。
- 属性用例：`plugins/plugins/omnimux-workflow/src/canvas/hooks/executionReopenRecovery.test.mjs`
- 撤回后失败：在内存临时将 `useExecutionController.ts` 清理钩子里的 `resetScope()` 退回为仅 `closeStream()` 后运行 `node --test plugins/plugins/omnimux-workflow/src/canvas/hooks/executionReopenRecovery.test.mjs`，切换工作区与卸载清理断言失败（`activeRunCount` 预期 `0`，实际为 `1`，exit 1）。
- 恢复后通过：恢复同一文件并补充瞬时 500 与活跃下游保护用例后运行同一命令，4/4 全部通过（exit 0）。
