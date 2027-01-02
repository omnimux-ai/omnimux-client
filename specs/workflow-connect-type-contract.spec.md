# 工作流 Agent 工具支持视频衍生血缘来源与可自愈 `type_contract` 诊断

- 关联工单：#1830
- 问题指纹：`9362bf793c8bb257`（测试开发版 `v2.0.45` 命中 5 次，正式版 `v2.0.47` 命中 0 次）
- 基准提交：`7d74e57f8`

## 背景与目标

体验哨兵在测试开发版捕获 `omnimux-workflow` 的 `workflow_connect` 软异常：`mutation-rejected: mutation rejected by canvas validation: type_contract`（脱敏场景：尝试从视频节点连线到截图节点时被画布校验拒绝）。

## 假设

1. **普通 `video -> image` 拒绝是既有正确契约**：`connectionConfig.ts` 的 `isNodeConnectionValid` 对图片节点工具输入并集返回 `['text', 'image']`，仅当源为 `material(video)` 且目标为 `material(image, nodeKind === 'import')` 且 `origin` 属于 `ACTIVE_VIDEO_LINEAGE_MATERIAL_TYPES` 中映射到 `'image'` 的来源（`video_frame_capture` / `video_creative_intro_frame`）时放行；`ExecutionScheduler` 与 `subgraph.ts` 依赖同一判断将该类边隔离为非执行溯源边。因此不能放宽普通 `video -> image` 连线规则。
2. **Agent 工具层缺少声明视频衍生血缘 `origin` 的合法入口**：`workflow_node_add`、`workflow_node_update`、`workflow_graph_mutate` 均未暴露受控的 `origin` 字段，导致 Agent 导入视频截图或更新既有截图导入节点时无法标注 `video_frame_capture` 等已启用的非执行血缘来源，后续 `workflow_connect` 必然触发 `type_contract`。
3. **`type_contract` 错误信息与工具描述缺少可自愈线索**：`canvasConnectionStructure.ts`、`canvasInputMutationGateway.ts` 与 `GraphMutator.ts` 仅返回 `mutation rejected by canvas validation: type_contract`，未说明源节点输出类型、目标节点类型/`nodeKind`/`origin`、允许输入类型及视频衍生截图血缘例外条件；`workflow_connect` 工具描述也漏掉了该例外说明。

（证据边界：公开仓无法查看私有会话现场，无法单凭脱敏样本断言当时目标节点是缺少 `origin` 的 Agent 导入图、被 `patch.set_media` 清掉 `origin` 的节点，还是普通生图节点；本修复补齐工具契约能力与可自愈诊断，不改变普通 `video -> image` 拒绝边界。）

## 证伪方式

若以下任一可观测结果出现，即证明对应假设不成立：

1. 通过 `workflow_node_add`、`workflow_graph_mutate`（含 `ref_id` 同批连线）或 `workflow_node_update`（更新既有 `import` 图片节点）写入 `origin: 'video_frame_capture'` / `'video_creative_intro_frame'` 后，`workflow_connect(video, frame)` 仍被拒绝，或 `resolveExecutionSubgraph` 未将该边排除为非执行溯源边。
2. 任意非法 `origin`（未知字符串、`clip_export`、未启用来源 `video_depth`、空串/非字符串、与 `material_type` 不匹配、应用于 `generate` 节点、或与 `patch.set_media`/`patch.relink`/`patch.swap_reference_images` 混用）未被 `invalid-args` 拦截。
3. 普通 `video -> import image`（无 `origin`）、`video -> generate image`、`video_composition -> video_frame_capture` 或 `audio -> image` 被意外放行，或拒接消息缺少源/目标类型、目标 `nodeKind`/`origin`、允许类型或视频衍生血缘修复提示。
4. `patch.set_media` 单独执行时不再清除既有 `origin`，破坏既有媒介替换归属清理契约。

可执行验证命令：

- `corepack pnpm --dir plugins --filter omnimux-workflow run build`
- `node --import ./test-setup.mjs --test src/workflow/agent/workflowLineageConnect.test.mjs src/canvas/editor/utils/connectionValidator.test.mjs src/workflow/execution/subgraph.test.mjs src/workflow/agent-graph-tools.test.mjs src/workflow/agent-tools.test.mjs src/workflow/graph/graph-mutator.test.mjs src/workflow/agent/agentNodeUpdate.test.mjs`（于 `plugins/plugins/omnimux-workflow` 目录执行）

## 免调研声明

本任务属单插件 `omnimux-workflow` 既有视频衍生血缘契约的局部缺陷修复与工具面补齐，直接复用仓内既有单一真源 `src/shared/videoTools/lineageOrigins.ts`（`ACTIVE_VIDEO_LINEAGE_MATERIAL_TYPES`）与 `src/shared/graph/connectionConfig.ts`（`isNodeConnectionValid`），不引入新依赖、新工具、新路由或跨模块协议变更，无需外部开源选型调研。

## 回归验证

### Agent 工具缺少视频衍生血缘 `origin` 入口与可自愈 `type_contract` 诊断（#1830）

- 输入范围：使用临时 `workspacesDir` 的真实 `mountWorkflowHost` 实例、`dist/index.js`、`validateCanvasConnectionStructure` 与 `resolveExecutionSubgraph`，覆盖：① `workflow_node_add` / `workflow_graph_mutate`（含 `add_nodes` 与 `update_nodes` 同批连线）/ `workflow_node_update` 写入 `video_frame_capture`、`video_creative_intro_frame`、`video_trim`、`video_separate_audio`、`video_transcribe` 等已启用来源并连线及子图隔离；② 普通 `video -> import image`、`video -> generate image`、`video_composition -> video_frame_capture`、`audio -> image` 拒绝态及诊断明细；③ 未知、`clip_export`、未启用（`video_depth`）、空串/非字符串、类型不匹配、非 `import` 节点、非 `material` 节点、在血缘导入节点上切离 `tool: 'import'`、及与 `set_media`/`relink`/`swap_reference_images` 混用的负样本，含既有 `generate` 媒体节点提示验证；④ `patch.set_media` 单独替换清除 `origin` 与入边，以及文本血缘节点清空 `content` 或写 `prompt` 转回 `generate` 时清除 `origin`。
- 性质：合法的已启用视频衍生血缘 `import` 节点可通过三个写入工具声明并在 `workflow_connect` / `workflow_graph_mutate` 中连线通过且被执行子图排除；所有非法 `origin` 入参、状态漂移与冲突组合被 `invalid-args` 拒绝；所有非法 `video -> image` 与 `audio -> image` 仍以 `mutation-rejected` / `type_contract` 拒绝并返回含源/目标类型、`nodeKind`、`origin`、允许类型及修复指引的可自愈消息；返回值均为无 `undefined` 的无损 JSON。
- 属性用例：`plugins/plugins/omnimux-workflow/src/workflow/agent/workflowLineageConnect.test.mjs`
- 撤回后失败：在未修改生产源码的基线 `7d74e57f8` 上运行 `node --import ./test-setup.mjs --test src/workflow/agent/workflowLineageConnect.test.mjs`，退出码为 1（`0 pass / 4 fail / 0 skipped`）：① `workflow_node_add` 丢弃 `origin: 'video_frame_capture'`（`undefined !== 'video_frame_capture'`）；② `workflow_connect` 拒绝消息缺少 `/video -> image/`；③ 拒绝消息缺少 `/nodeKind=generate/`；④ 非法 `origin: 'arbitrary_origin'` 未被拦截（`undefined !== 'invalid-args'`）。
- 恢复后通过：应用修复并按评审补齐状态漂移守卫、非 `material` 拦截与测试覆盖后重建 host，运行同一命令及关联回归套件，退出码为 0（定向 7 组 `69 pass / 0 fail / 0 skipped`，`workflowLineageConnect.test.mjs` `4 pass / 0 fail / 0 skipped`；此前全插件 `test-agent-tools.mjs --all --budget` 全部 251 个工具 Layer 1 至 Layer 5 通过，`omnimux-workflow` 工具定义 `22057` 字符且本轮未再改动 Schema 或描述）。
