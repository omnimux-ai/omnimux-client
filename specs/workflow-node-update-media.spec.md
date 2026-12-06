# 规格：workflow_node_update 支持 set_media / relink 与非文本 content 校验

## 目标

补齐 `workflow_node_update` 在工作区现有媒体节点上的原地导入、换图与重链接能力（Issue #709），使 Agent 在不删节点、不断下游连线的情况下完成媒体替换与断链恢复，并拒绝非文本节点的 `patch.content` 误写入。

## 范围与契约

1. **`patch.set_media` / `patch.relink` 输入契约（`plugins/plugins/omnimux-workflow/src/workflow/agent/agentWriteTools.ts`）**：
   - 复用与 `workflow_node_add.source` 完全同源的 `MEDIA_SOURCE_SCHEMA`（`string` 或 `{ path?, url?, assetId?, fileId? }`）与宿主 `resolveMediaSource`。
   - **互斥与组合约束**：
     - `set_media` 与 `relink` 不可同时出现（`invalid-args`）。
     - 二者均不可与 `swap_reference_images`、`prompt`、`content`、`tool`、`params` 组合传入（`invalid-args`）；允许同时传入可选 `label` 与 `position`。
     - 仅允许作用于 `type === 'material'` 且 `materialType` 属于 `image | video | audio` 的节点；非物料节点或 `text` 节点返回 `invalid-args`。
   - **运行态保护**：
     - 节点处于 `status === 'generating'`、`executionStatus === 'pending'` 或 `executionStatus === 'running'` 时拒绝写入，返回 `mutation-rejected`。
   - **`relink` 资格约束**：
     - 仅允许作用于已有导入/媒体/断链/损坏记录的节点（`resolveNodeKind(data) === 'import'`、`isMissing` / `fileMissing` / `fileCorrupted` / `isOffline === true`、`status` 属于 `offline | missing | corrupted`、`probeStatus` 属于 `missing | corrupted | error`，或已存在 `mediaUrl` / `realPath` / `relativePath` / `assetId` / `url` / `path` / `filePath` / `real_path` / 非空 `mediaAssets`）。
     - 纯空白或待生成节点（`generate` 且无既有媒体/断链标记）调用 `relink` 返回 `invalid-args`，提示改用 `patch.set_media`。
2. **原子状态迁移与异步并发安全**：
   - 在执行 `await resolveMediaSource(...)` 异步解析后，通过 `withWorkspace` 重新读取最新快照并二次核验节点存在性、`materialType` 未变、非生成中以及（若为 `relink`）资格未失，消除 I/O 期间图状态或工作区删除竞态。
   - **清理陈旧生成与媒体字段**：写入新解析的 `resolved.data` 前，先显式清空旧媒体与兼容定位字段（`url`/`path`/`real_path`/`fileName`/`thumbnailUrl`/`outputThumbnailUrl`/`coverUrl`/`outputDurationMs`/`durationMs`）、模拟态与进度字段（`simulated`/`executionProgress`/`executionProgressMessage`/`executionPreviewUrl`）、生成提示词、参数、任务/错态与探测标记（含 `executionErrorDetail`、`fileMissing`、`fileCorrupted`、`isOffline`、`probeStatus`、`audioExtractActive`/`videoExtractActive`/`sttActive`/`videoDeconstructActive`/`videoStoryboardActive`）、`managedVideoGeneration`、`compat`、槽位绑定与草稿（`slotBindings`、`slotConflicts`、`slotStandbyEdgeIds`、`videoSlotDrafts`、`videoAssetFieldDrafts`、`parkedLipSyncInputs`、`inputBindingVersion`），置 `params: {}` 与 `isMissing: false`；`set_media` 替换时同步清除派生来源归属字段（`origin`/`sourceCompositionNodeId`/`sourceVideoNodeId`/`sourceVideoPath`/`mediaHandle`/`outputMediaHandle`/`outputRevision`）。
   - **保留边界**：
     - 保留原节点 `id`、默认/用户既有 `label`（若 `patch.label` 未提供且已有非空 `label`）、原 `position`（若 `patch.position` 未提供）及全部**下游出边**（并经 `mutateWorkspaceGraph` 自动触发下游 `recomputeCanvasSlots`）。
     - 当节点存在指向自己的**上游入边**（`edge.target === nodeId`）时，在同一原子 `mutateWorkspaceGraph` 调用中经 `removeEdgeIds` 剪除，避免转为 `import` 节点后残留孤立供给边。
3. **非文本 `patch.content` 校验**：
   - 当节点 `materialType !== 'text'` 且调用方传入 `patch.content` 时，明确返回 `invalid-args` 错误，引导使用 `patch.set_media` 或 `patch.relink`。
4. **文档与工具预算约束**：
   - 同步更新 `plugins/plugins/omnimux-workflow/src/workflow/agent/agentTools.ts`（`WORKFLOW_PROMPT`）与 `plugins/docs/contracts/plugin-agent-tools-inventory.md`（`workflow_node_update` 条目），并确保 `test-agent-tools.mjs --budget` 保持零告警通过。

## 假设

假设通过共用 `resolveMediaSource` 在 `workflow_node_update` 中以“异步解析 → 重新读盘校验 → 清理旧生成/旧媒体/旧槽位与错态 → 剪除上游入边 → 单次 `mutateWorkspaceGraph` 原子写入”执行 `set_media` / `relink`，Agent 就能把已有空白或生成节点原地转为合法 `import` 媒体节点或恢复脱机/错链节点，同时保持下游引用边自动重算且不破坏并发版本号与工具上下文预算。

## 证伪方式

以下任一情况即证伪上述假设：
1. 空节点或带错误状态的生成节点经 `set_media` 导入本地路径 / URL / `assetId` / `fileId` 后，仍残留旧 `prompt` / `params` / `executionErrorDetail` / `compat` / 上游入边，或丢失既有 `label`、`position` 与下游出边。
2. 空白非媒体节点误调 `relink`、非媒体节点传 `patch.content`、模态不匹配、或正在生成中的节点未被拒绝而产生脏写。
3. `test-agent-tools.mjs --budget`、`verify:tools` 或 `omnimux-workflow` 全量测试失败。
