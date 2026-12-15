# Phase 4 Batch 4.4b — Channel Contract Reconciler & Catalog Governance Convergence (#875)

## 规范演进背景

`channelContractReconciler.ts` 的 `buildChannelContract` 此前在未收到外部 `baseConstraints` 或线路 `constraints` 为空时，硬编码构造 `['1:1', '16:9', '9:16', '4:3', '3:4']`、`['1024x1024', '1K', '2K']`、`['720p', '1080p']`、`[5, 10]` 等伪造默认列表，违反「模型能力与参数枚举只来自真实契约，不自造默认值」红线。

Batch 4.4b 新增 `deriveChannelBaseConstraints(model, operationId)` 从真实目录模型/操作提取基准约束并传入调用方，同时清除 `buildChannelContract` 内部的硬编码枚举与 `'CNY'` 兜底：当分组和模型未声明约束时保持空集，而非编造候选项。

## 旧标准变更

- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/MaterialNode/ConfigPanel/channelContractReconciler.test.mjs` :: `constructs ChannelContract from ChannelGroupItem`
  - 原断言：`assert.ok(contract.constraints.supportedAspectRatios.length > 0)`（依赖未声明任何比例约束的官方分组仍硬编码产出 `['16:9', '9:16', '1:1']`）。
  - 变更理由：退场 `channelContractReconciler.ts` 硬编码伪造枚举后，未声明比例约束的分组不再编造默认比例集合。
  - 新期望：`assert.deepEqual(contract.constraints.supportedAspectRatios, [])` 与 `assert.equal(contract.constraints.defaultAspectRatio, '')`。
- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/MaterialNode/ConfigPanel/channelContractReconciler.test.mjs` :: `defends against null/undefined in baseConstraints and enforces non-negative maxReferenceImages`
  - 原断言：`assert.equal(contract.constraints.defaultDuration, 5)`（依赖未声明时长约束的分组硬编码默认时长 `5`）。
  - 变更理由：无真实模型/线路声明时不得伪造 `defaultDuration = 5`；无声明保持 `undefined`，而线路显式声明 `duration.fixed = 5` 时 `baseConstraints` 中的 `null` 不得覆盖。
  - 新期望：未声明分组 `contract.constraints.defaultDuration === undefined`；声明了 `duration.fixed = 5` 的分组传 `defaultDuration: null` 时保持 `5`。
- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/MaterialNode/ConfigPanel/channelContractReconciler.test.mjs` :: `defends against non-finite or negative defaultDuration and maxPromptLength in baseConstraints`
  - 原断言：传入 `defaultDuration: -10` 后仍断言 `assert.equal(contract.constraints.defaultDuration, 5)`。
  - 变更理由：无真实声明时 `-10` 被过滤后应保留 `undefined`（而非伪造 `5`），声明了 `duration.fixed = 5` 时 `-10` 不覆盖 `5`。
  - 新期望：未声明分组在 `-10` 下返回 `undefined`；显式声明 `duration.fixed = 5` 的分组在 `-10` 下保留 `5`。
- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/MaterialNode/ConfigPanel/channelContractReconciler.test.mjs` :: `strictly guards and filters invalid element types in aspectRatio/duration/resolution constraints and falls back on empty`
  - 原断言：全非法/空约束数组回退至伪造列表 `['16:9', '9:16', '1:1']`、`[5, 10]`、`['720p', '1080p']`。
  - 变更理由：退场硬编码伪造枚举后，全非法约束过滤为空集时应保持未约束空值，不再虚构参数清单。
  - 新期望：`supportedAspectRatios` 为 `[]`、`supportedDurations` 为 `undefined`、`supportedResolutions` 为 `[]`。
- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/MaterialNode/ConfigPanel/channelContractReconciler.test.mjs` :: `filters out non-array supportedAspectRatios/supportedDurations/supportedResolutions in baseConstraints`
  - 原断言：`assert.ok(Array.isArray(contract.constraints.supportedDurations))`（依赖未声明时长约束的分组在 `supportedDurations` 被过滤后仍硬编码回退 `[5, 10]`）。
  - 变更理由：退场 `channelContractReconciler.ts` 硬编码默认时长后，无声明分组过滤非法数组保持 `undefined`；当分组显式声明 `duration.fixed = 5` 时过滤 `{ not: 'array' }` 保留 `[5]` 数组。
  - 新期望：未声明分组 `contract.constraints.supportedDurations === undefined`；声明 `duration.fixed = 5` 的分组 `assert.deepEqual(declared.constraints.supportedDurations, [5])`。
