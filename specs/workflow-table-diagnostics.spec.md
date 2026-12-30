# 画布非素材节点免除生成诊断误报（#1592）

## 假设

`workflowDiagnostics.ts` 此前对所有节点无条件调用 `resolveNodeKind(data)`，而 `resolveNodeKind` 会把未标注 `nodeKind` 的非素材节点（如 `table`、`director`、`group`、`note`、`comment`）默认为 `'generate'`，导致误报 `orphan-node`、`missing-generation-input` 与 `missing-generation-model`。改为仅对 `type === 'material'` 或 `type === ''` 且具备合法 `MATERIAL_TYPES` 值的旧版节点运行生成诊断，并继续保留全部图结构错误检查（重复 ID、悬空边、环路）及 `output` 孤立检查，可消除误报且不放松真实生成节点约束。

## 证伪方式

1. 构造含独立 `table`、`director`、`group`、`note`、`comment` 节点与正常 `material` 有向无环图的画布快照，验证零错误零警告。
2. 对含重复 `table` ID、非素材节点悬空边与环路、遗留无 `type` 的生成节点及 `output` 节点的快照运行诊断，验证结构错误与真实生成/输出告警均正常检出。
3. 临时撤回 `isMaterialNode` 门控并重跑 `workflowDiagnostics.test.mjs`，验证退出码非 0。

## 回归验证

- 输入范围：包含 `table`、`director`、`group`、`note`、`comment` 等非素材画布节点（即使 `data.materialType` 被附带填写）的快照、重复 ID 与跨非素材节点的悬空边/环路、以及 `type: ''` 的旧版素材生成节点与 `output` 节点。
- 性质：非素材节点不得触发 `orphan-node`、`missing-generation-input` 或 `missing-generation-model`；重复 ID、悬空边、有向环及真实素材/输出节点诊断必须保留。
- 属性用例：`plugins/plugins/omnimux-workflow/src/workflow/agent/workflowDiagnostics.test.mjs`
- 撤回后失败：临时将 `workflowDiagnostics.ts` 中 `isMaterialNode` 强制置为 `true` 后运行 `node --import ./test-setup.mjs --test src/workflow/agent/workflowDiagnostics.test.mjs`，退出码 `1`（`AssertionError`，`cleanReport.warningCount` 为 `13` 而非 `0`）。
- 恢复后通过：恢复 `isMaterialNode` 白名单后运行同一测试及 `tableTools.test.mjs` 退出码 `0`（16/16 通过）。
