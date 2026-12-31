# 多 Agent 并发编辑同一画布（P0）

- 追踪工单：#1778
- 适用插件：`omnimux-workflow`（同步更新 `omnimux`、`omnimux-market` 工具白名单与契约清单）
- 冲突策略：策略 A（同节点同字段真冲突时保留当前界面可见编辑，服务端在合并前自动落盘可恢复的 `before_merge` 历史快照，并以可关闭轻量提示条提供一键恢复）

## 假设

如果把 `omnimux-workflow` 画布持久化从“整图 `PUT + expectedVersion` 覆盖”升级为“按画布串行定序的实体级增量 `PATCH` + 字段级三路合并 + `before_merge` 历史快照 + 实时 SSE 事件流”，并在 Agent 侧提供带 `operation_id` 幂等、节点指纹校验和事务内避障排布的 `workflow_graph_mutate` 批量原子工具（同时修复 `workflow_node_add` 的异步旧坐标竞态与 `workflow_node_update` 的 `params` 整块覆盖），那么多个独立 Agent、后台执行回写与已打开的画布界面可以同时编辑同一张画布：不相交修改与同节点不同字段修改无损合并且不弹阻塞红条，同节点同字段冲突保留用户可见编辑并可一键恢复到合并前快照，且 DAG 无环与类型端口契约保持严格成立。

## 证伪方式

只要出现以下任一可观测结果即判定方案不成立并回退重议：① 两个并发写者分别修改不同节点、不同边或同一节点的不同 `params` 键后，任一修改丢失或触发阻塞式红条冲突；② 并行发起多个异步 `workflow_node_add` 仍产生重叠包围盒坐标；③ 同一 `operation_id` 重复提交建出重复节点，或不同载荷复用同一 `operation_id` 未返回 `409 operation_id_conflict`；④ 并发新增反向边（`A -> B` 与 `B -> A`）被合入并破坏 DAG 无环不变量；⑤ 同节点同字段重叠写入未生成可加载且可单调递增版本恢复的 `before_merge` 快照；⑥ 新增 `workflow_graph_mutate` 后 `verify:tools` 或 `test:agent-tools -- --budget` 报超预算/未登记失败。

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：architecture
- 决策边界：解决 `omnimux-workflow` 画布在多 Agent 并发写入、后台执行回写与用户前端编辑并存时的整图 `409` 冲突红条、异步坐标堆叠、参数静默覆盖及高频单点写版本风暴；必须保持 `.omnimux/canvases/<id>.json`（或未绑定画布 `canvas.json`）可读 JSON 单一真源、DAG 无环与 `validateCanvasConnectionStructure` 校验、`EXECUTION_OUTCOME_FIELDS` 与 Clip 导出回执保护，以及现有 `PUT` / `WorkspaceStore` 同步调用契约向后兼容。

### 对标 1：glanderness/BeefTV

- 来源：glanderness/BeefTV
- 固定版本：58c778c0bc91ff14897038d6b693928e2cd222e9
- 证据引用：https://github.com/glanderness/BeefTV/blob/58c778c0bc91ff14897038d6b693928e2cd222e9/backend/internal/canvas/document_patch.go、https://github.com/glanderness/BeefTV/blob/58c778c0bc91ff14897038d6b693928e2cd222e9/backend/internal/canvas/agent_writes.go、https://github.com/glanderness/BeefTV/blob/58c778c0bc91ff14897038d6b693928e2cd222e9/backend/internal/canvas/canvas_history.go、https://github.com/glanderness/BeefTV/blob/58c778c0bc91ff14897038d6b693928e2cd222e9/web/src/lib/canvas/canvas-document-patch.ts、https://github.com/glanderness/BeefTV/blob/58c778c0bc91ff14897038d6b693928e2cd222e9/web/src/lib/canvas/canvas-document-rebase.ts、https://github.com/glanderness/BeefTV/blob/58c778c0bc91ff14897038d6b693928e2cd222e9/web/src/services/canvas-external-writes.ts、https://github.com/glanderness/BeefTV/blob/58c778c0bc91ff14897038d6b693928e2cd222e9/agent-host/operation-bridge.mjs
- 证据等级：source-read
- 许可证核验：Apache-2.0（仅吸收架构分层、合并语义与恢复模式，全部 TypeScript 实现为本仓原创，未复制第三方代码、文案或视觉资产）
- 借鉴点：实体级增量 `DocumentPatch` + `expectedNodes`/`expectedConnections` 改前预期快照、服务端合并前强制落盘 `before_merge` 历史快照、前端确定性三路合并保留本地可见编辑、SSE 实时推送 `canvas.updated` 版本通知（消除 3s 轮询延迟）、写入操作 `operationId` 幂等重放、以及服务端最新图上的避障排布与批量原子写接口。
- 不采用及原因：不照搬其 Go + SQLite/PostgreSQL 双后端存储栈、独立的外部写入撤销账本与软认领（属 P1 范围，本 PR 聚焦 P0）、以及其 `agent-host/operation-bridge.mjs` 中对单轮写入的整画布版本接力链和遇 `stale_revision` 整批拉闸熔断逻辑（无法满足多独立 Agent 并行编辑同一画布）。
- 反面样本或已知限制：BeefTV 的 `canvas.nodes.create` / `canvas.node.update` / `canvas.nodes.configure` 等 Agent 写入接口仍以整张画布 `expectedRevision` 做严格前置校验；一旦多个独立 Agent 并发写同一画布，后提交者会被整批拒绝并触发 `canvasContextChanged` 暂停剩余操作，且 `DocumentPatch` 未覆盖节点列表重排场景需回退整文档提交。

### 对标 2：tldraw/tldraw（@tldraw/sync）

- 来源：tldraw/tldraw
- 固定版本：https://tldraw.dev/docs/sync（2026-12-31 核验）
- 证据引用：https://tldraw.dev/docs/sync 与 https://github.com/tldraw/tldraw
- 证据等级：official-doc
- 许可证核验：tldraw license（仅参考服务端权威定序与客户端乐观重放的架构权衡，未引入其依赖或复制源码）
- 借鉴点：对于带复杂引用绑定、几何原子性与结构约束的画布图，采用“服务端权威串行定序 + 客户端乐观重放/三路合并”而非对等 CRDT，保证图形位置等复合属性不出现半边拼凑抖动。
- 不采用及原因：本插件是本机单宿主（Node/Electron）下的持久化 JSON 工作区插件，不引入 Cloudflare Durable Objects / 全量 WebSocket 房间服务架构，沿用现有 `webServer` HTTP + SSE 席位即可达成低延迟同步。
- 反面样本或已知限制：服务端权威模型要求所有写入统一经由画布服务端入口（HTTP 或 Host `WorkspaceStore`/`GraphMutator`），绕过接口直接修改磁盘 JSON 会脱离定序队列与实时通知。

### 对标 3：yjs/yjs

- 来源：yjs/yjs
- 固定版本：https://github.com/yjs/yjs（2026-12-31 核验）
- 证据引用：https://github.com/yjs/yjs 与 https://reactflow.dev/learn/advanced-use/computing-flows
- 证据等级：official-doc
- 许可证核验：MIT（仅作路线对照，未引入依赖或复制源码）
- 借鉴点：明确记录其无模式（schema-agnostic）自动收敛能力与结构化工作流图不变量的边界对比，用于论证为何本仓不迁移至 CRDT。
- 不采用及原因：CRDT 对图语义无感知，无法在合并期阻止两个并发客户端分别写入 `A -> B` 与 `B -> A` 形成非法环路；同时会引入额外二进制状态、墓碑垃圾回收复杂度，并破坏现有可读 JSON 文件 SSOT 与 `snapshotSchema` / Feed-Slot 契约。
- 反面样本或已知限制：在 React Flow + Yjs 架构中，全局 DAG 无环约束与端口类型校验必须退化为“合并后事后检测再发起补偿删除”，会产生边闪烁回弹体验问题。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（基于现状最小改动） | 仅把 `GraphMutator` 重试次数提高并扩大前端 `rebaseExecutionWrite` 白名单 | 仍为整图 `PUT` 覆盖与整图 `expectedVersion`；Agent 并发写频繁重试甚至失败，无法支持 UI 与多 Agent 任意节点共编 | 两个 Agent 同时建节点且 UI 正在编辑文本时，整图 `PUT` 会因非白名单字段变更弹红条冻结保存；异步导入仍算出重叠坐标 | 放弃 |
| 方案 B（推荐方案） | 服务端权威串行定序 + 实体级增量 `PATCH` + 字段级三路合并 + `before_merge` 快照一键恢复 + SSE 实时推送 + `workflow_graph_mutate` 批量原子工具 + 事务内避障排布与幂等 | 需新增增量补丁、历史快照、SSE 与三路合并模块并补齐全面并发回归测试；仍要求所有写路径走接口而非直改磁盘文件 | 两个 Agent 若受上层重复派单（语义重复生成同一镜头），存储层保证不丢数据但无法自动去重，需靠任务分片或后续 P1 软认领约束 | 采用 |
| 方案 C（CRDT 全量迁移） | 毫秒级多端离线字符协同能力强 | 引入重型依赖、墓碑清理与同步状态层，破坏可读 JSON SSOT 与同步 DAG/槽位校验，迁造成本极高 | 并发新增 `A -> B` 与 `B -> A` 被无冲突合出非法环路，事后删边造成界面闪回 | 放弃 |

### 证伪条件与最小验证

- 推翻条件：若在 JSDOM + 真实 `createWorkspaceRoutes(disk)` 集成测试或并发 Agent 压力测试中，出现任一不相交改动丢失、非法成环边落盘、坐标重叠、幂等重试重复建节点，或 DSH 宿主 `webServer` 阻断 `PATCH` / `text/event-stream`，则当前设计视为被证伪，须立即停止合入并回退修订。
- 最小实验：先落地 `workspacePatchMerge.ts` 与 `WorkspaceHistoryStore.ts`，用纯 Node 单测验证不相交合并、嵌套 `params` 合并、同字段重叠触发 `before_merge` 快照及恢复、成环边原子拒绝与 `operationId` 幂等重放，再接通 SSE、前端三路合并与 `workflow_graph_mutate` 进行多写者并发集成测试。
- 原创与许可证声明：本方案全部实现均为本仓原创 TypeScript/JavaScript 代码，仅借鉴公开资料中的架构与状态机设计思路，未复制任何第三方源码、文案、图标或视觉资产；不引入新的运行时依赖，无需修改 `NOTICE`。

## P0 范围与关键不变量

1. **后端 (`omnimux-workflow`)**：
   - `WorkspacePatchPayload` / `WorkspacePatchResult` / `WorkspaceHistorySummary` / `WorkspaceEventPayload` 契约与 `PATCH /api/workspaces/:id`、`GET /api/workspaces/:id/events`、`GET /api/workspaces/:id/history`、`POST /api/workspaces/:id/history/:snapshotId/restore`。
   - `WorkspaceStore.patch` 保持同步原子写与 zod 清洗；`position` / `style` / `extent` 作为原子对象比较与合并（严禁拆出半边坐标）；保留已有终态执行回写字段与 Clip 导出回执字段；边增改一律经 `validateCanvasConnectionStructure` 校验。
   - `WorkspaceHistoryStore` 落盘目录遵循项目绑定规则（绑定项目在 `.omnimux/canvases/.history/<id>/`，未绑定自由画布在 `<workspacesDir>/<id>/history/`），经 `assertProjectWriteSafe` 防穿越，最多保留 20 份历史快照与 64 条 `operationId` 幂等记录。
   - `WorkspaceStore.enqueueWrite` 提供按画布隔离的异步串行队列；所有写入入口（`save` / `patch` / `restoreSnapshot` / `restoreHistorySnapshot`）均通过 `WorkspaceEventBus` 广播更新。
2. **前端 (`omnimux-workflow`)**：
   - `workspacePatch.ts` 复用 `persistSanitize.ts` 计算最小增量补丁，排除选中态/测量值/`blob:` URL；`rebaseGraphThreeWay.ts` 先复用 Clip/Execution 保护逻辑，再执行全量实体与字段级三路合并与历史栈（撤销/重做）变基；遇到双方新增边组合成环时保留本地边并丢弃导致成环的远端边同时标记重叠。
   - `workspaceSyncClient.ts` 独立封装 `PATCH`、历史列表/恢复与 `EventSource` 订阅，避免破坏既有针对 `./apiClient` 的 VM 桩单测。
   - `useWorkspacePersistence.ts` 在 `fetch` 可用时默认走 `PATCH` 增量保存（遇到 `404`/`405` 或无 `fetch` 测试桩平滑回退 `PUT`），订阅 SSE（120ms 防抖合并；连接态降频 15s 轮询，断开回退 3s 轮询）；策略 A 下不再以阻塞红条冻结自动保存，而是保留本地编辑、等待/标记下一次 `PATCH` 触发服务端 `before_merge` 快照并展示带一键恢复按钮的可关闭 `merge_overlap_saved` 轻量提示。
3. **Agent 工具 (`omnimux-workflow` + 白名单与清单)**：
   - 新增 `workflow_graph_mutate` 支持单次原子增改删节点与连线（`add_nodes` 含 `ref_id` 同批引用、`update_nodes` 局部 `params` 合并、`remove_node_ids`、`add_edges`/`remove_edge_ids`、`operation_id` 幂等、`expected_node_hashes` 实体指纹校验），并同步更新 `agentTools.ts`、`dsh.manifest.json`、`domains.js`、`expert-tool-domains.ts` 与 `plugin-agent-tools-inventory.md`。
   - 修复 `workflow_node_add`：将异步媒体解析移到快照读取与避障排布之前，`planOnLatest` 在最新快照上计算非重叠坐标。
   - 修复 `workflow_node_update`：在 `planOnLatest` 内按最新节点合并局部 `params`（`null` 表示删除键）。
   - `GraphMutator` 重试上限提升至 8 次，支持 `operationId`、`actor`、`expectedNodeFingerprints` 与 `planOnLatest`。

## 旧标准变更

- `plugins/plugins/omnimux-workflow/src/workflow/agent-tools.test.mjs` :: `agent seats register the fourteen tools + workflow:ops prompt section`
  - 原断言：精确锁定 `omnimux-workflow` 注册工具列表为 15 项（不含 `workflow_graph_mutate`）。
  - 变更理由：按工单 #1778 P0-3 新增批量原子工具 `workflow_graph_mutate`，宿主实际注册工具由 15 项增至 16 项，并同步更新 `dsh.manifest.json`、白名单与工具清单文档。
  - 新期望证据：运行 `src/workflow/agent-tools.test.mjs` 断言注册列表含 `workflow_graph_mutate` 且与 `dsh.manifest.json` 完全一致，且 `verify:tools` 与 `test:agent-tools -- --budget` 均通过。
- `plugins/plugins/omnimux-workflow/src/workflow/agent-tools.test.mjs` :: `pinned schemas: workflow_* tool names and parameter contracts remain equal`
  - 原断言：精确锁定 `workflow_*` 工具数为 13 项，且排除 `workflow_director` 后等于 `LEGACY_WORKFLOW_TOOL_NAMES`。
  - 变更理由：按工单 #1778 P0-3 新增 `workflow_graph_mutate`，`workflow_*` 工具数由 13 项增至 14 项；保留既有 13 个工具的参数契约断言，并新增 `workflow_graph_mutate` 关键字段断言。
  - 新期望证据：`src/workflow/agent-tools.test.mjs` 全量通过，`workflow_graph_mutate` 的 `workspace_id`、`operation_id`、`expected_node_hashes` 参数契约均被显式校验。

## 回归验证

### 删除源合成节点与终态执行清除保护

- 输入范围：`workspacePatchMerge.ts` 的 `PATCH` 合并，覆盖无并发主动清除终态 `executionStatus`（媒体替换/切线）、高 `draftRevision` 与更新 `clipExportReceipts` 并存、以及同时删除源 `video_composition` 与过期 `clip_export` 素材节点。
- 性质：不回退用户主动清除、不回退更新的导出回执列表、且不持久化指向已删除源节点的悬空连线。
- 属性用例：`plugins/plugins/omnimux-workflow/src/workflow/workspace/workspacePatchMerge.test.mjs`
- 撤回后失败：在内存暂存源码后撤回 `!serverAdvanced` 守卫与 `!actualDeletedNodeIds.has(edge.source)` 判断并运行 `node --import ./test-setup.mjs --test src/workflow/workspace/workspacePatchMerge.test.mjs`，退出码 1，`deleting source video_composition alongside stale Clip material never leaves a dangling edge` 触发 `AssertionError`。
- 恢复后通过：恢复原代码并运行同一命令，10/10 全部通过，退出码 0。

### 混合远端推进下的 Clip 刷新素材保护

- 输入范围：用户在收到混合远端推进（Clip 导出 `export-1` 升级 `export-2` 且伴随无关 Agent 节点写入）之前，在本地删除了旧的 `clip_export` 素材节点。
- 性质：`resolveRemoteAdvance` 与 `PATCH` 自动保存应保护已刷新的 Clip 素材及其持久连线，同时保留无关并发编辑与用户本地文本修改。
- 属性用例：`plugins/plugins/omnimux-workflow/src/canvas/bridge/clipPatchSync.test.mjs`
- 撤回后失败：撤回 `composeThreeWayAndClipRebase` 中对实时图先执行 `clipPlan.apply(args.local)` 的步骤并运行 `node --import ./test-setup.mjs --test src/canvas/bridge/clipPatchSync.test.mjs`，退出码 1，`Mixed remote advance (Clip export + Agent edit) via poll protects refreshed Clip material after local delete` 触发 `AssertionError`。
- 恢复后通过：恢复原代码并运行同一命令，7/7 全部通过，退出码 0。

### 批量图工具幂等重放元数据与未绑定画布缓存清理

- 输入范围：`workflow_graph_mutate` 携带相同 `operation_id` 重复提交，以及未绑定画布删除后以相同 ID 重建并复用同一 `operationId`。
- 性质：幂等重放返回完整 `refMap`、`createdNodeIds`、`addedEdges`、`skippedEdges`；删除未绑定画布同步清空内存幂等缓存；`store.save` SSE 事件透传 `actor`。
- 属性用例：`plugins/plugins/omnimux-workflow/src/workflow/graph/multiAgentConcurrency.test.mjs`
- 撤回后失败：撤回 `GraphMutator.ts` 的 `...(meta ? { meta } : {})` 透传并运行 `node --import ./test-setup.mjs --test src/workflow/graph/multiAgentConcurrency.test.mjs`，退出码 1，`workflow_graph_mutate handles ref_id wiring, idempotency, cycle rejection, and expected_node_hashes` 触发 `AssertionError`。
- 恢复后通过：恢复原代码并运行同一命令，5/5 全部通过，退出码 0。
