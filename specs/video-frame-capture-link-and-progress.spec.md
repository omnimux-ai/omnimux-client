# 片段截图创建图片节点时建立连线并呈现处理状态

- 关联工单：#1212
- 基准提交：`4289d3faa`

## 背景与目标

用户反馈点击视频节点悬浮工具栏「片段截图」（截取当前帧 / 首帧 / 尾帧）后，应从源视频节点连线到新建的独立图片节点，并清晰呈现处理状态（`正在截取画面…` 文案、骨架微光与自适应高度、以及流动中的连线反馈）。

## 假设

1. **连线缺失源于规划器与类型契约双层拦截**：`planVideoFrameCaptureDownstream.ts` 原先返回 `addEdges: []` 且 `MaterialNode/index.tsx` 未传入 `addEdges`，同时 `connectionConfig.ts` 的 `isNodeConnectionValid` 对所有 `video -> image` 返回 `type_contract`。仅对 `video -> material(image, origin === 'video_frame_capture')` 作用域放行连线（保持 `materialNodeSpec.ts` 及普通 `video -> image` 严格拒绝），即可让 `applyCanvasInputMutation` 原子提交节点与 `out -> in` 连线。
2. **处理态与连线流动缺失源于进度字段与订阅缺口**：词典已存在 `captureFrame.running`（「正在截取画面…」），但预建/重试未写入 `executionProgressMessage`，图片节点加载态固定使用 `square` 比例，`AnimatedEdge.tsx` 也只订阅 `executionStore.nodeStatuses[target] === 'running'`。同步补齐 `executionProgressMessage` 写入与结算清理、针对 `video_frame_capture` 使用 `loadingAspectRatio: 'auto'`，并在 `AnimatedEdge.tsx` 订阅目标节点的 `executionStatus === 'running' || status === 'generating'`，即可完整呈现处理态且在终态 cleanly 收敛。

## 证伪方式

若以下任一可观测结果出现，即证明对应假设不成立：

1. 点击片段截图后，`planVideoFrameCaptureProvisioning` 返回的 `addEdges` 为空，或经 `planCanvasInputMutation` 校验后未同时写入 `sourceHandle: 'out'`、`targetHandle: 'in'` 的 `video -> capture_image` 连线；或普通 `video -> image`（`image-to-image` 或普通导入图）与 `audio -> video_frame_capture` 被意外放行。
2. 截取运行态下新建/重试图片节点缺少 `executionProgressMessage: '正在截取画面…'`，或结算（成功/失败）及挂载自愈后未清空 `executionProgress` / `executionProgressMessage`。
3. `AnimatedEdge.tsx` 未订阅目标节点的 `executionStatus === 'running' || status === 'generating'`，或 `MaterialNode/index.tsx` 未在 `handleCaptureFrame` 中传入 `addEdges`、校验 `applied.status === 'allowed'` 与对 `video_frame_capture` 使用 `loadingAspectRatio: 'auto'`。

可执行验证命令：

- `node --import ./test-setup.mjs --test src/canvas/editor/utils/connectionValidator.test.mjs src/canvas/editor/utils/planVideoFrameCaptureDownstream.test.mjs tests/video-frame-capture-title-sanitize.e2e.test.mjs tests/e2e/video-frame-capture.e2e.test.mjs`（于 `plugins/plugins/omnimux-workflow` 目录执行）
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
