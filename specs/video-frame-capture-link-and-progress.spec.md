# 片段截图创建图片节点时建立连线并呈现处理状态

- 关联工单：#1212
- 基准提交：`4289d3faa`

## 背景与目标

用户反馈点击视频节点悬浮工具栏「片段截图」（截取当前帧 / 首帧 / 尾帧）后，应从源视频节点连线到新建的独立图片节点，并清晰呈现处理状态（`正在截取画面…` 文案、骨架微光与自适应高度、以及流动中的连线反馈）。

## 假设

1. **连线缺失源于规划器与类型契约双层拦截**：`planVideoFrameCaptureDownstream.ts` 原先返回 `addEdges: []` 且 `MaterialNode/index.tsx` 未传入 `addEdges`，同时 `connectionConfig.ts` 的 `isNodeConnectionValid` 对所有 `video -> image` 返回 `type_contract`。仅对 `material(video) -> material(image, origin === 'video_frame_capture', nodeKind === 'import')` 作用域放行连线（保持 `materialNodeSpec.ts`、`video_composition -> video_frame_capture`、非导入生图目标及普通 `video -> image` 严格拒绝），即可让 `applyCanvasInputMutation` 原子提交节点与 `out -> in` 连线。
2. **处理态与连线流动缺失源于进度字段与订阅缺口**：词典已存在 `captureFrame.running`（「正在截取画面…」），但预建/重试未写入 `executionProgressMessage`，图片节点加载态固定使用 `square` 比例，`AnimatedEdge.tsx` 也只订阅 `executionStore.nodeStatuses[target] === 'running'`。同步补齐 `executionProgressMessage` 写入与结算清理、针对 `video_frame_capture` 使用 `loadingAspectRatio: 'auto'`，并在 `AnimatedEdge.tsx` 通过与 `getSelectedNodeIds` 同构的 `WeakMap` 缓存 `getRunningNodeIds(state.nodes)` 订阅 `executionStatus === 'running'`（不回退 `status === 'generating'`，避免陈旧状态常亮），即可完整呈现处理态且在终态干净收敛。
3. **溯源连线不得触发源视频重新执行或阻塞调度**：`video_frame_capture` 节点本身是 `nodeKind === 'import'` 的静态图片产物。若把 `video -> video_frame_capture` 连线视为普通执行边，`subset` 执行会通过上游 DFS 拉入源视频节点，`full` 执行会让截图节点无故等待源视频。通过在 `subgraph.ts` 导出 `isNonExecutingLineageEdge(edge, nodeMap)` 并在 `resolveExecutionSubgraph`（`full` / `subset` / `single`）与 `ExecutionScheduler`（`buildDependencyGraph` / `getTopologicalGroups`）统一跳过该类非执行溯源边，可确保溯源连线只表达视觉来源，不侵入执行语义。

## 证伪方式

若以下任一可观测结果出现，即证明对应假设不成立：

1. 点击片段截图后，`planVideoFrameCaptureProvisioning` 返回的 `addEdges` 为空，或经 `planCanvasInputMutation` 校验后未同时写入 `sourceHandle: 'out'`、`targetHandle: 'in'` 的 `video -> capture_image` 连线；或普通 `video -> image`（`image-to-image` 或普通导入图）、`audio -> video_frame_capture`、`video_composition -> video_frame_capture` 或 `video -> material(image, nodeKind: 'generate', origin: 'video_frame_capture')` 被意外放行。
2. 截取运行态下新建/重试图片节点缺少 `executionProgressMessage: '正在截取画面…'`，或结算（成功/失败）、重试失败分支及挂载自愈后未清空 `executionProgress` / `executionProgressMessage`。
3. `AnimatedEdge.tsx` 未通过 `WeakMap` 缓存 `getRunningNodeIds` 订阅目标节点的 `executionStatus === 'running'`（或仍回退 `status === 'generating'`），或 `MaterialNode/index.tsx` 未在 `handleCaptureFrame` 中传入 `addEdges`、校验 `applied.status === 'allowed'` 与对 `video_frame_capture` 使用 `loadingAspectRatio: 'auto'`。
4. 对 `vid_1 (generate) -> cap_1 (video_frame_capture, import) -> img_2 (generate)` 图执行 `resolveExecutionSubgraph`（`subset(['cap_1'])`、`subset(['img_2'])`、`full`、`single(['cap_1'])`）时仍包含 `vid_1` 或 `vid_1 -> cap_1` 边，或 `ExecutionScheduler` 将 `cap_1` 阻塞在 `vid_1` 之后，或普通导入图依赖边被误删。

可执行验证命令：

- `node --import ./test-setup.mjs --test src/canvas/editor/utils/connectionValidator.test.mjs src/canvas/editor/utils/planVideoFrameCaptureDownstream.test.mjs src/workflow/execution/subgraph.test.mjs tests/video-frame-capture-title-sanitize.e2e.test.mjs tests/e2e/video-frame-capture.e2e.test.mjs`（于 `plugins/plugins/omnimux-workflow` 目录执行）
- `corepack pnpm --filter omnimux-workflow test`

## 旧标准变更

- `plugins/plugins/omnimux-workflow/src/canvas/editor/utils/planVideoFrameCaptureDownstream.test.mjs` :: `three captures create three distinct non-overlapping standalone image nodes with zero edges`
  - 原断言：`assert.deepEqual(plan.addEdges, [])`。
  - 变更理由：用户要求点击「片段截图」后从源视频节点连线并创建图片节点，同时呈现处理状态。
  - 新期望：`plan.addEdges` 返回 1 条 `out -> in` 连线（`source: 'vid_1'`，`target: 'frame_<seq>'`），`plan.addNodes[0].data.executionProgressMessage` 写入 `'正在截取画面…'`，结算成功或失败后均清空 `executionProgressMessage`。
- `plugins/plugins/omnimux-workflow/tests/video-frame-capture-title-sanitize.e2e.test.mjs` :: `E2E 链路：多行社媒标题视频截图从构建标签到路由与结算全链路返回 200 并清洗标题`
  - 原断言：`assert.deepEqual(prov.addEdges, [])`。
  - 变更理由：端到端链路现需通过 `planCanvasInputMutation` 原子提交节点与 `video -> video_frame_capture` 连线，并验证处理态文案与终态清理。
  - 新期望：`prov.addEdges` 包含 1 条 `vid_social -> cap_social_1`（`out -> in`）连线，`planCanvasInputMutation` 返回 `status: 'allowed'`，运行态保留 `'正在截取画面…'`，结算后清空 `executionProgressMessage`。
- `plugins/plugins/omnimux-workflow/tests/e2e/video-frame-capture.e2e.test.mjs` :: `E2E 旅程：连续截取首帧/当前帧/尾帧产生 3 个独立无连线图片节点，源视频零侵入`
  - 原断言：`assert.deepEqual(prov.addEdges, [])`。
  - 变更理由：与用户要求「点击片段截图后应该链接并创建一个图片节点并呈现处理状态」一致；保持用例名不变以对齐历史记录。
  - 新期望：每次截图 `prov.addEdges` 包含 1 条 `vid_1 -> cap_<seq>`（`out -> in`）连线，同时源视频节点仍零侵入（保持 `executionStatus: 'completed'`）。

## 回归验证

### `connectionConfig` 拒绝 `video -> video_frame_capture` 连线（#1212）

- 输入范围：源视频节点连接至 ① `origin === 'video_frame_capture'` 的导入图片节点、② 普通导入图片节点（无 `origin`）、③ `image-to-image` 生图节点；以及源音频节点连接至 `origin === 'video_frame_capture'` 图片节点。
- 性质：仅 `video -> material(image, origin === 'video_frame_capture')` 放行通过并允许 `planCanvasInputMutation` 原子提交节点与连线；其余 `video -> image` 与 `audio -> video_frame_capture` 均继续以 `type_contract` 拒绝。
- 属性用例：`plugins/plugins/omnimux-workflow/src/canvas/editor/utils/connectionValidator.test.mjs`
- 撤回后失败：仅撤回 `connectionConfig.ts` 中的 `video -> video_frame_capture` 作用域放行分支，在 `plugins/plugins/omnimux-workflow` 运行 `node --import ./test-setup.mjs --test src/canvas/editor/utils/connectionValidator.test.mjs src/canvas/editor/utils/planVideoFrameCaptureDownstream.test.mjs`，退出码为 1（`20 pass / 2 fail / 0 skipped`），精确失败用例为 `video can connect to video_frame_capture image node only` 与 `planCanvasInputMutation commits linked frame capture node and clears progress on settlement`。
- 恢复后通过：恢复 `connectionConfig.ts` 后联跑 `connectionValidator.test.mjs`、`planVideoFrameCaptureDownstream.test.mjs`、`tests/video-frame-capture-title-sanitize.e2e.test.mjs` 与 `tests/e2e/video-frame-capture.e2e.test.mjs`，退出码为 0（`31 pass / 0 fail / 0 skipped`）。

### 片段截图预建缺少 `out -> in` 连线与处理态文案清理（#1212）

- 输入范围：连续执行 `first` / `current` / `last` 截图预建并传入 `runningMessage: '正在截取画面…'`，通过 `planCanvasInputMutation` 原子提交，随后分别走成功结算与失败结算分支。
- 性质：预建返回 1 条 `sourceHandle: 'out'`、`targetHandle: 'in'` 连线并在 `addNodes[0].data.executionProgressMessage` 写入 `'正在截取画面…'`；经 `planCanvasInputMutation` 返回 `status: 'allowed'`；成功与失败结算均显式清空 `executionProgress` 与 `executionProgressMessage`。
- 属性用例：`plugins/plugins/omnimux-workflow/src/canvas/editor/utils/planVideoFrameCaptureDownstream.test.mjs`
- 撤回后失败：在保留导出的前提下仅撤回 `planVideoFrameCaptureDownstream.ts` 的 `addEdges: [linkingEdge]`、`executionProgressMessage` 写入与结算清理逻辑，运行 `node --import ./test-setup.mjs --test src/canvas/editor/utils/connectionValidator.test.mjs src/canvas/editor/utils/planVideoFrameCaptureDownstream.test.mjs`，退出码为 1（`20 pass / 2 fail / 0 skipped`），精确失败用例为 `three captures create three distinct non-overlapping standalone image nodes with zero edges` 与 `planCanvasInputMutation commits linked frame capture node and clears progress on settlement`。
- 恢复后通过：恢复 `planVideoFrameCaptureDownstream.ts` 后联跑上述 4 份定向测试，退出码为 0（`31 pass / 0 fail / 0 skipped`）。

### 片段截图非执行溯源边误入执行子图与调度依赖（#1212）

- 输入范围：`vid_1 (material/video/generate) -> cap_1 (material/image/import, origin: 'video_frame_capture') -> img_2 (material/image/generate)` 链路，以及对照链路 `img_src (import, 无 origin) -> img_2 (generate)` 和 `nodeKind: 'generate'` 且携带 `origin: 'video_frame_capture'` 的负样本。
- 性质：`isNonExecutingLineageEdge` 仅匹配 `material(image, origin === 'video_frame_capture', nodeKind === 'import')`；`resolveExecutionSubgraph` 在 `subset(['cap_1'])`、`subset(['img_2'])`、`full`、`single(['cap_1'])` 中均排除该溯源边且不拉入 `vid_1`；`ExecutionScheduler` 将 `vid_1` 与 `cap_1` 同时置于第 0 层且 `canExecute('cap_1') === true`；普通导入图依赖边在 `subset` 与调度器中保持不变。
- 属性用例：`plugins/plugins/omnimux-workflow/src/workflow/execution/subgraph.test.mjs`
- 撤回后失败：在保留导出的前提下仅让 `subgraph.ts` 中 `isNonExecutingLineageEdge` 返回 `false`，在 `plugins/plugins/omnimux-workflow` 运行 `node --import ./test-setup.mjs --test src/workflow/execution/subgraph.test.mjs`，退出码为 1（`1 pass / 3 fail / 0 skipped`），精确失败用例为 `isNonExecutingLineageEdge only matches material image import nodes with video_frame_capture origin`（`false !== true`）、`resolveExecutionSubgraph excludes source video across subset, full, and single modes`（`subset(['cap_1'])` 误拉入 `'vid_1'`）与 `ExecutionScheduler does not block video_frame_capture import image on source video`（第 0 层缺少 `'cap_1'`）。
- 恢复后通过：恢复 `subgraph.ts` 后单跑 `subgraph.test.mjs` 退出码为 0（`4 pass / 0 fail / 0 skipped`），联跑 5 份定向测试退出码为 0（`35 pass / 0 fail / 0 skipped`）。
