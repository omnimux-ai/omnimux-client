# 规格：画布节点 compat 对齐真实网关 group × operation 与禁发提示 (#707)

## 背景与目标

当前画布节点存在「界面显示可提交、实际提交必失败」的三类根因：
1. 主机侧 `narrowCatalogByRouting` 当未注入画布级 `setLineConstraintResolver` 时，非托管模型会退化为未收窄的全量 `model.operations`，导致 `prepareExecutionSlotGraph` 与画布侧对 `constraints.operations` 判定不一致。
2. `canvasSlotRecompute.ts` 在 `keepUnresolvedVisualDraft` 或托管视频 `!video.variant` 早返回时直接返回原节点，残留了过期的 `node.data.compat`（仍显示旧 `status: 'ok'` / `readyToSubmit: true`）。同时对非托管线路，`resolveInputAssignment` 会把当前线路不支持的 `operation` 静默改写或视为兼容，而不是显式拦截。
3. 切换 `params.routing` 中决定线路/渠道身份的字段时，`MaterialNode/index.tsx` 未经 `applyCanvasInputMutation` 重算，且当所选 `(group, operation)` 不兼容时，节点缺少标红状态、禁发约束及“当前线路支持的生成方式”快捷切换列表。

本规格定义共享的 `(group, operation)` 兼容性评估真源，统一收敛画布 `compat`、节点标红与生成按钮禁发、以及执行准入拦截，彻底消除“显示可提交、提交必失败”。

## 接口与行为契约

### 1. 共享 `(group, operation)` 兼容真源 (`groupOperationCompat.ts` + `lineConstraints.ts`)
- 在 `lineConstraints.ts` 新增 `resolveDirectoryLineConstraints(model, inlineGroup, routing)`：直接基于 `model.channelGroups` 解析当前选定/默认正式线路（跳过 BYOK）的 `constraints`（多选时求交集，显式空集 `operations: []` 须保留为空列表）。`narrowModelByLineConstraints` 将 `Array.isArray(constraints.operations)`（含空数组 `[]`）均视为有效过滤条件。`narrowCatalogByRouting` 在未注册 `resolver` 或正式线路 `resolver` 返回空约束时，回退 `resolveDirectoryLineConstraints`。
- 新增共享 `evaluateGroupOperationCompat(...)` 作为画布 UI、`recomputeCanvasSlots`、以及执行准入 `prepareExecutionSlotGraph` / `executionReadiness` 的唯一 `(group, operation)` 判定真源：
  - 托管视频模型（`effectiveVideoVersion`）：`supportedOperations` 来源于当前选中可用分组的 `effectiveOperations`（经 `resolveOperationLabel` 本地化）；当已保存 `operation`（含别名规范化）不在该分组 `effectiveOperations` 中或 `supportedOperations` 为空时，判定 `supported: false`、`unsupportedByGroup: true`、`reasonCode: 'operation_incompatible'`。
  - 非托管模型：结合选定/默认正式分组（跳过 BYOK）的 `effectiveOperations` 与 `constraints.operations`（以及可选传入的 `lineConstraints`）推导当前线路 `supportedOperations`；当已保存 `operation` 不在 `supportedOperations` 中（且存在线路收窄或 `supportedOperations` 为空）时，同样返回 `unsupportedByGroup: true`、`reasonCode: 'operation_incompatible'`。
  - 新建未指定 `model`/`operation` 的节点：`planDefaultVisualLineParams` 若命中默认推荐 `operation` 与默认分组不兼容，不把不兼容默认操作硬塞给新节点，保证全新空节点不默认标红。

### 2. 画布重算与执行准入收敛
- `recomputeCanvasSlots.ts`：
  - `keepUnresolvedVisualDraft` 与 `video && !video.variant` 早返回路径保留用户草稿字段的同时，必须刷新写入 `data.compat`（`status: 'configuration_error'`、`readyToSubmit: false`、对应 `reasonCodes` 与 `supportedOperations`），杜绝旧 `compat` 残留。
  - 当 `groupCompat.unsupportedByGroup` 为真时，保留用户已选参数与草稿，不静默覆盖 `params.operation`，并将 `data.compat` 写入 `status: 'configuration_error'`、`reasonCodes: ['operation_incompatible']`、`groupId`、`groupLabel`、`supportedOperations`。
- `prepareExecutionSlotGraph.ts` 与 `executionReadiness.ts`：当 `groupCompat.unsupportedByGroup` 为真时，跳过 `videoNormalization` / `paramsProjection` 与 `assignment.operationId` 对 `params.operation` 的自动改写，并在 `checkPreparedNode` 阻断执行（`operation_incompatible`）。

### 3. 画布节点标红、禁发与“当前线路支持的生成方式”清单
- `MaterialNode/index.tsx`：切换 `params.routing` 中渠道组/来源身份字段（`allowedGroups`、`channelGroupId`、`group`、`sourceType`）时走 `applyCanvasInputMutation` 触发 `compat` 与槽位重算（仅改策略 `strategy` 仍走轻量更新）；当 `groupOpCompat` 不支持或 `compat.status === 'configuration_error'` 且含 `operation_incompatible` 时，为节点挂载 `wf-material-node--compat-error` 标红态及 `StatusBadge` 红色告警徽标（未选中时同样可见）。
- `ConfigPanel/index.tsx`：当 `groupCompat.unsupportedByGroup` 为真时跳过视频挂载自动迁移（避免静默改写 `params.operation`），由 `blockGenerate` 阻断提交，并在禁用态提示与 `wf-group-op-compat-banner` 警示区中列出“当前线路支持的生成方式”可点击切换胶囊（点击即切换 `operation`，立即解除标红并恢复可生成状态）及“切换线路”按钮；当 `supportedOperations` 为空时给出切换线路提示。

## 假设

假设将 `resolveDirectoryLineConstraints` 与 `evaluateGroupOperationCompat` 设为共享真源后，主机侧与画布侧在面对 `effectiveOperations` 与 `constraints.operations` 时得出完全一致的 `(group, operation)` 支持集；当节点选中不支持当前 `operation` 的线路时，`recomputeCanvasSlots` 与 `ConfigPanel` 会在保留用户已有草稿的同时立即将 `data.compat` 收敛为 `configuration_error`、标红节点并禁用生成，并在“当前线路支持的生成方式”中给出准确可一键切换的操作清单。

## 证伪方式

以下任一可观测结果即证明上述假设不成立：
1. 选中的 `(group, operation)` 不在真实网关分组支持范围内时，`recomputeCanvasSlots` 仍留下 `compat.status === 'ok'`、`readyToSubmit: true`，或未选中节点无红色警示态，或生成按钮仍未禁用，或执行准入仍放行提交。
2. 主机侧未调用 `setLineConstraintResolver` 时，非托管模型 `constraints.operations` 在 `narrowCatalogByRouting` 中失效。
3. 界面未展示“当前线路支持的生成方式”清单，或点击清单中的受支持生成方式后未能清除标红并恢复生成按钮。
4. 可执行验证命令：`corepack pnpm --dir plugins --filter omnimux-workflow run build`、`corepack pnpm --dir plugins --filter omnimux-workflow run typecheck`、`corepack pnpm --dir plugins --filter omnimux-workflow test`、`corepack pnpm --dir plugins run lint:i18n`、`corepack pnpm --dir plugins run verify:tools`、`node scripts/workspace-check.mjs --check`。

## 旧标准变更

- `plugins/plugins/omnimux-workflow/src/shared/graph/catalogReconcile.test.mjs` :: `retains the retired-line draft when the default is missing or lacks required parameter choices`
  - 原断言：`assert.deepEqual(next.nodes[1].data, node.data)` 要求整包 `node.data`（含未更新的旧 `compat` 字段）与输入节点逐字相等。
  - 必须改的理由：`#707` 要求 `keepUnresolvedVisualDraft` 早返回路径在保留用户草稿的同时立即刷新 `data.compat`（将过期兼容态收敛为 `status: 'configuration_error'`、`readyToSubmit: false`、`reasonCodes: ['line_selection_required']`），否则画布节点会残留过期可提交状态。
  - 新期望与证据：解构剥离 `compat` 后断言 `assert.deepEqual(draft, node.data)`（保留全部草稿、参数与槽位绑定），并显式断言 `compat.status === 'configuration_error'`、`compat.readyToSubmit === false` 与 `reasonCodes` 深等 `['line_selection_required']`；`catalogReconcile.test.mjs` 与全量 `omnimux-workflow` 测试实跑通过。

- `plugins/plugins/omnimux-workflow/src/shared/graph/catalogReconcile.test.mjs` :: `does not reinterpret a quoted managed route as legacy when its variant catalog disappears`
  - 原断言：`assert.deepEqual(result.nodes[0].data, node.data)` 要求整包 `node.data` 与输入节点逐字相等。
  - 必须改的理由：`#707` 要求托管模型缺少 `effectiveVideoVersion` 进入 `keepUnresolvedVisualDraft` 时同步刷新 `data.compat`（`status: 'configuration_error'`、`readyToSubmit: false`、`reasonCodes: ['line_selection_required']`），避免画布继续显示旧可提交态。
  - 新期望与证据：解构剥离 `compat` 后断言 `assert.deepEqual(draft, node.data)` 保留原草稿与参数，并显式断言刷新后的 `compat` 阻断提交；`catalogReconcile.test.mjs` 与全量 `omnimux-workflow` 测试实跑通过。
