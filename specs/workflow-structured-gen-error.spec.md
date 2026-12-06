# 规格：结构化生成报错、候选线路定价返回与画布一键切换 (Issue 708)

## 背景与目标

当前生图、生视频与音频任务失败时，下游画布与 Agent 工具仅拿到扁平的 `error` 字符串，无法得知：
1. 失败对应哪一个真实 `model`、`group`（线路）与 `operation`（生成方式）；
2. 当前线路究竟支持哪些生成方式（`supportedOperations`）；
3. 还有哪些在售可用线路支持该生成方式，以及各自的真实目录定价（`suggestedGroups[].pricing`）。

用户与 Agent 只能在配置面板逐条摸索切线路并重试，增加排障成本与试错损耗。

本规格定义端到端的结构化生成报错契约：从上游网关透传与 `omnimux` 执行中枢（`OmnimuxError.details`）出发，经 `SeamGatewayError`、`ExecutionContext` / SSE `node_error` / `execution_error`、执行准入响应与 `workflow_run`（`summarizeNodes`），透传到画布 `MaterialNode` 与 `GenerationStateContainer` 失败卡片，并在失败卡片上提供“一键切换线路”（原子单步撤销，托管视频同步刷新 `videoLineQuote` 与变体参数）。

### 非目标
- 不编造或推算任何目录/网关未发布的定价数字或倍率；无目录报价时如实省略。
- 不改变既有错误码体系、HTTP 重试（429）与多线路故障转移策略。
- 不在节点失败时自动切换线路或自动扣费重跑：切换线路后节点恢复就绪态，由用户显式重新提交（可单步 Ctrl/Cmd+Z 撤销）。

## 接口与行为契约

### 1. 结构化生成报错契约 (`GenerationErrorDetail`)

`GenerationErrorDetail` 作为附加可读元数据随报错与快照透传，所有字段均为可序列化 JSON 值：

```ts
export interface GenerationErrorOperationDto {
  id: string;
  label: string;
  labelEn?: string;
}

export interface GenerationErrorSuggestedGroupDto {
  id: string;
  label: string;
  wireGroup?: string;
  badge?: string;
  default?: boolean;
  pricing?: CatalogChannelGroupPricingDto;
  supportedOperations?: GenerationErrorOperationDto[];
}

export interface GenerationErrorDetail {
  code?: string;
  model?: string;
  group?: string;
  groupLabel?: string;
  operation?: string;
  operationLabel?: string;
  supportedOperations?: GenerationErrorOperationDto[];
  suggestedGroups?: GenerationErrorSuggestedGroupDto[];
  pricing?: CatalogChannelGroupPricingDto;
}
```

### 2. 配套上游网关透传契约（Companion Upstream Gateway Passthrough Contract）

当上游网关在非 2xx HTTP 响应或任务终态轮询体中附带结构化排查信息时，`omnimux` 按以下白名单形状解析并向画布与 Agent 透传：

- **允许位置**：响应 JSON 顶层或 `error` 对象下读取：
  - `error.details` 或顶层 `details`
  - 若上述位置未含细节，则直接从 `error` 或顶层读取已知字段（兼容 `camelCase` 与 `snake_case`）。
- **允许字段白名单**：
  - `code`（上游错误标识）
  - `model` / `modelId` / `model_id`
  - `group` / `groupId` / `group_id` / `channelGroup` / `channel_group`
  - `groupLabel` / `group_label`
  - `operation` / `operationId` / `operation_id`
  - `operationLabel` / `operation_label`
  - `supportedOperations` / `supported_operations`（字符串数组或 `{ id, label, labelEn / label_en }` 数组，最多保留 20 项）
  - `suggestedGroups` / `suggested_groups`（`{ id, label, wireGroup / wire_group, badge, default, pricing, supportedOperations / supported_operations }` 数组，最多保留 12 项）
  - `pricing`（规范化为 `{ billingMode / billing_mode, unitPriceUsd / unit_price_usd, groupRatio / group_ratio, pointsEstimate / points_estimate, pointsNote / points_note, discountRate / discount_rate, priceRatio / price_ratio, sortWeight / sort_weight }`；仅接受有限数值或非空说明串，禁止外推补算）
- **合并优先级与安全边界**：
  1. 上游显式给出的结构化字段优先保留；缺失的 `groupLabel`、`operationLabel`、`supportedOperations`、`suggestedGroups` 与真实快照 `pricing` 由本地中枢/工作流目录补全（仍以网关快照真源为准）。
  2. 仅提取上述白名单字段；原始 HTTP 响应体、密钥、内部地址、原始堆栈或底层通道诊断串不得借 `details` 泄露到前端展示或持久化 `canvas.json`。
  3. 命中 `CHANNEL_UNAVAILABLE` 或 `ADAPTER_FAILED` 时，`unwrapAdapterError` 与 `createOpenAiMediaRuntime` 必须保留结构化 `details`，同时保持原有安全摘要 `message` 契约不变。

### 3. 执行中枢与工作流主机传播链路

1. `omnimux` (`generation-error-detail.js`, `errors.js`, `openai-media.js`, `execute.js`)：
   - 覆盖 `unknown-group`（未选可用线路）、`assertGuardSubmit` 拒收、`constraints.operations` / `constraints.parameters` 不匹配、HTTP 4xx 结构化拒绝、终态轮询失败、配额与渠道不可用路径。
   - 对当前已知 `operation`，`suggestedGroups` 仅收入启用且在售的非 BYOK 分组中包含该 `operation` 的候选项（从真实目录读取 `pricing`）；无特定失败分组（`unknown-group` / `line_capability_changed`）时列出全部可用分组。
2. `omnimux-workflow` 主机与接口层：
   - `SeamGatewayError` 增加可选 `details?: GenerationErrorDetail` 与 `withDetails(...)`（保留单层 `[omnimux:code]` 前缀）；`omnimuxGateway.toSeamError` 保留 `error.details`。
   - `materialGatewayExecutor` 捕获调度执行异常（含 `line_selection_required` 与网关拒绝/轮询失败），基于真实目录补全缺失的 `GenerationErrorDetail`。
   - `ExecutionContext` 在 `NodeStateSnapshot`、`SerializedContext`、`node_error` 与 `execution_error` 事件负载中附加可选 `errorDetail`，并随 `toJSON` / `fromJSON` / `ExecutionSnapshot` 往返保真；重新运行、完成或跳过节点时清除旧 `errorDetail`。
   - `executionReadiness`（准入校验）、`executionRoutes`（400 `configuration_error` 响应）与 `agentReadTools`（`workflow_run` 顶层及 `nodes[].errorDetail`）同步返回 `errorDetail`。

### 4. 画布失败卡片与一键切换线路

1. `useExecutionController` 将 `node_error` 与终态 `applySnapshot` 中的 `errorDetail` 写入 `node.data.executionErrorDetail`；`node_start`、`node_complete`、`node_skipped` 与 `settleInFlightNodes` 清理该字段。
2. `persistSanitize.ts` 剥离瞬态 `executionErrorDetail`，不写盘 `canvas.json` 且不触发保存脏标记；`executionIdentity.ts` 在计算执行指纹时忽略 `executionErrorDetail`。
3. `GenerationStateContainer`（联动 `MediaCardBody` 与 `MaterialNode`）在失败态存在 `errorDetail` 时展示：
   - 当前失败的 `model` / `group`（含对应报价标签） / `operation`；
   - `当前线路支持`（`supportedOperations`）清单；
   - `建议切换线路`（`suggestedGroups`）可点击按钮及真实目录价格标签（有 `suggestedGroups` 时渲染，无则省略）；
   - 点击建议线路按钮执行 `handleSwitchErrorGroup(groupId)`：通过 `buildCanvasErrorLineSwitchPatch` 与 `applyCanvasInputMutation(..., { undoStep: true })` 作为**单次原子撤销步**写入 `params.routing`（`allowedGroups` / `channelGroupId` / `sourceType: 'official'`），托管视频同步更新 `videoLineQuote` 与变体参数（`transitionEffectiveVideoParams`），非托管模型通过 `reconcileParamsWithContract` 收敛受限参数，同时清理失败态并刷新 `compat` 与 `slotBindings`；不在界面弹出冗余状态 Toast。

## 假设

假设在 `omnimux` `OmnimuxError.details`、`omnimux-workflow` `ExecutionContext` / SSE / `workflow_run` 与画布 `GenerationStateContainer` 间建立全链路一致的 `GenerationErrorDetail` 白名单通道后，无论是网关/目录拒收还是上游运行时任务失败，用户和 Agent 都能获得准确的 `(model, group, operation, supportedOperations, suggestedGroups + pricing)` 排障信息；用户在画布失败卡片点击一键切换线路时，可在单次原子撤销步内切换至合法线路并刷新报价与参数，而不会篡改既有限流重试、故障转移或破坏持久化干净态。

## 证伪方式

以下任一现象即证伪上述假设：
1. 上游网关返回含 `supported_operations` / `suggested_groups` / `pricing` 的失败体，或 `executeMedia` 因 `constraints.operations` / `assertGuardSubmit` 拒收时，`OmnimuxError.details` 或下游 SSE `node_error` / `workflow_run` 丢失结构化字段。
2. `ExecutionContext` 持久化/恢复、SSE 回填或 `workflow_run` 返回的节点摘要缺少 `errorDetail`，或 `persistSanitize.ts` 将瞬态 `executionErrorDetail` 写入 `canvas.json`。
3. 画布失败卡片未展示 `model` / `group` / `operation`、`当前线路支持` 或 `建议切换线路` 及其真实价格；或点击切换线路未更新 `routing` / `videoLineQuote` / 变体参数，或无法通过单次 `undo()` 完整回退。
4. 验证命令：`corepack pnpm --dir plugins run build:all`、`corepack pnpm --dir plugins/plugins/omnimux test`、`corepack pnpm --dir plugins/plugins/omnimux-workflow run typecheck`、`corepack pnpm --dir plugins/plugins/omnimux-workflow test`、`corepack pnpm --dir plugins/plugins/omnimux-workflow run verify:tools`、`corepack pnpm --dir plugins/plugins/omnimux-workflow run test:agent-tools`、`node plugins/scripts/verify-dsw-tokens.mjs`、`node scripts/bundle-lock.mjs --check`、`node scripts/workspace-check.mjs --check`。

## 回归验证

### 早期路由 unknown-group 与线路变更缺失结构化 details

- 输入范围：直接调用 `executeOmnimuxMedia('video', ...)` 且模型启用 `effectiveVideo` 但省略 `group`、`group` 指向不存在/停用线路（`resolveExecutionPlan` / `resolveMediaRoute`），或提交通道期间账户视图切换导致 `assertEffectiveVideoRouteCurrent` 抛出 `unknown-group`。
- 性质：三类早退路径均须抛出 `code === 'unknown-group'` 的 `OmnimuxError`，并挂载按真实目录过滤后的 `details`（含 `model`、`operation`、`suggestedGroups` 及其 `pricing`/`supportedOperations`，账号切换场景保留 `details.code === 'line_capability_changed'`）。
- 属性用例：`plugins/plugins/omnimux/src/media/generation-error-detail.test.js`
- 撤回后失败：在 `execution-plan.js`、`route.js` 与 `execute.js` 补全前运行 `node --test plugins/plugins/omnimux/src/media/generation-error-detail.test.js`，直调早退样本返回 `err.details === undefined`，断言 `err.details?.model === 'atlas-fixture-71'` / `err.details?.code === 'line_capability_changed'` 失败。
- 恢复后通过：补全上述三处后运行 `node --test plugins/plugins/omnimux/src/media/generation-error-detail.test.js` 全部通过（退出码 0）。

### ADAPTER_FAILED 包装码与原始传输字段泄露至 err.details

- 输入范围：上游传输层返回 HTTP 500 触发 `ADAPTER_FAILED`、`unwrapAdapterError` 拆包 `cause.details` 中混入 `code: 'ADAPTER_FAILED'` 与 `body`，或 `attachGenerationErrorDetail` 合并原有含 `body`/`rawSecret` 的 `details` 对象。
- 性质：`err.code` 保留 `'ADAPTER_FAILED'`，而 `err.details` 中不得出现 `code: 'ADAPTER_FAILED'` 包装码及 `body`/`rawBody`/`response`/`headers`/`request` 等原始传输或非白名单键，同时保留 `guardCode`/`field` 等准入诊断字段与目录 `suggestedGroups`。
- 属性用例：`plugins/plugins/omnimux/src/media/generation-error-detail.test.js`
- 撤回后失败：在修改 `errors.js` 与 `generation-error-detail.js` 前运行 `node --test plugins/plugins/omnimux/src/media/generation-error-detail.test.js`，断言 `unwrapped.details?.code` 为 `undefined` 时返回 `'ADAPTER_FAILED'` 失败（退出码 1）。
- 恢复后通过：过滤 `IGNORED_WRAPPER_CODES` 并白名单收缩 `pickAttachedDetails` 与 `attachGenerationErrorDetail` 保留键后，运行 `node --test plugins/plugins/omnimux/src/media/generation-error-detail.test.js plugins/plugins/omnimux/src/gate/guard.test.js plugins/plugins/omnimux/src/media/execute-fallback.test.js` 38/38 全部通过（退出码 0）。
