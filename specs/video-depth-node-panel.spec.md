# 深度视频改为新建待生成视频节点与底部配置面板

## 变更目标

将视频节点「深度视频」工具（`video_depth`）由源节点锚定弹窗（`VideoDepthModal`）迁移为 Paradigm A：点击工具栏按钮后创建下游待生成视频草稿节点（`status: 'empty'`、`executionStatus: 'idle'`、`origin: 'video_depth'`），并在该节点正下方 `ConfigPanelShell` 内渲染 `VideoDepthConfigPanel` 完成质量档位（`fast` / `quality`）、反转深浅、并排对比参数配置与触发运行。

## 兼容与保留边界

- 保留 `planVideoDepthProvisioning`、`planVideoDepthSettlement` 与既有失联自愈、失败重试行为不变。
- 新增纯函数 `planVideoDepthDraft` 生成待生成草稿节点与溯源连线。
- 保留共享 `.wf-video-anchor-*` 与 `.wf-video-intro-switch*` 样式供其他弹窗复用。

## 旧标准变更

- `plugins/plugins/omnimux-workflow/tests/VideoToolsAdvancedOptions.test.mjs` :: `VideoDepthModal, VideoReversePromptModal, and VideoSubtitleRemoveBar interactive flows`
  - 原断言：挂载 `VideoDepthModal` 弹窗并断言 `[data-depth-mode="quality"]`、`[data-depth-invert="true"]`、`[data-depth-side-by-side="true"]`、`[data-depth-confirm="true"]` 触发 `onConfirm({ mode: 'quality', invert: true, sideBySide: true })` 并调用 `onClose`。
  - 必须改的理由：`VideoDepthModal.tsx` 已随 Paradigm A 迁移退役删除，交互入口迁至新建草稿视频节点底部的 `VideoDepthConfigPanel`；原弹窗组件已不存在，断言必须同步切换到新面板的受控状态与提交契约。
  - 新期望证据：`VideoToolsAdvancedOptions.test.mjs` 改为挂载 `VideoDepthConfigPanel` 受控宿主，断言 `data-depth-mode="quality"`、`data-depth-invert="true"`、`data-depth-side-by-side="true"` 实时写回 `{ depthMode: 'quality', depthInvert: true, depthSideBySide: true }`，点击 `data-depth-confirm="true"` 调用 `onRun` 一次；另新增 `VideoDepthConfigPanel.test.mjs` 覆盖忙碌禁用、草稿节点规划与旧弹窗退役检查，并通过真浏览器双主题与 `390px` 窄屏验收。
- `plugins/plugins/omnimux-workflow/tests/e2e/video-depth-node.e2e.test.mjs` :: `E2E 接线：视频节点胶囊 → 深度视频请求 → 路由 → video_depth 能力`
  - 原断言：静态正则断言 `MaterialNode/index.tsx` 包含 `handleDepthVideo` 与 `planVideoDepthProvisioning`（点击工具栏即弹出模态框后直跑 `running` 态节点）。
  - 必须改的理由：迁移为 Paradigm A 后，工具栏点击入口改为 `handleSpawnDepthVideoDraft` 调用 `planVideoDepthDraft` 创建 `empty + idle` 草稿节点，再由节点下方 `VideoDepthConfigPanel` 触发 `handleRetryDepthVideo` 与 `convertVideoToDepth`。
  - 新期望证据：改为断言 `handleSpawnDepthVideoDraft`、`planVideoDepthDraft` 与 `convertVideoToDepth` 完整链路，同时保留 `planVideoDepthProvisioning` 与 `planVideoDepthSettlement` 既有单测及 `E2E 旅程` 用例全量通过。
- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/MaterialNode/extractAudioIsolatedNode.test.mjs` :: `MaterialNode 提取音频先建节点契约：调用 planAudioExtractProvisioning 且源视频节点绝不写 running/error`
  - 原断言：以 `nodeSrc.indexOf('const handleDepthVideo = useCallback', handleExtractAudioIdx)` 作为切片结束边界截取 `handleExtractAudio` 函数体。
  - 必须改的理由：`MaterialNode/index.tsx` 中紧邻 `handleExtractAudio` 的深度视频回调已从 `handleDepthVideo` 重命名为 `handleSpawnDepthVideoDraft`，旧切片分隔符返回 `-1` 导致无关的音频提取契约测试报错。
  - 新期望证据：将结束边界更新为 `const handleSpawnDepthVideoDraft = useCallback`，继续完整校验 `handleExtractAudio` 的所有契约断言全部通过。
- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/MaterialNode/nodeDragHandle.test.mjs` :: `MaterialNode 拖拽与就地蜕变契约：空态图片节点支持拖入，传入 edges 并断开上游边`
  - 原断言：`assert.match(nodeSrc, /canAcceptDrop\s*=\s*kind === 'import' \|\| isEmptyImageNode/)`。
  - 必须改的理由：`video_depth` 待生成草稿节点持久化为 `nodeKind: 'import'` 以便走非云端生成路由，但必须拒绝用户向草稿节点拖入本地文件，因此 `canAcceptDrop` 新增 `!isDepthConfigNode && (...)` 守卫；同时 `MediaCardBody` 改为优先采用有效的 `kind` prop 渲染视频空态占位而非失效的上传云按钮。
  - 新期望证据：将正则更新为 `/canAcceptDrop\s*=\s*!isDepthConfigNode && \(kind === 'import' \|\| isEmptyImageNode/`，并保留其余拖拽与断边断言及新增的 `MediaCardBody` 草稿空态回归用例全量通过。
- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/ResourcePickerModal/ResourcePickerModal.test.mjs` :: `导入空态点击卡片唤起 fillImportNode，无私有 file input`
  - 原断言：`assert.match(nodeSrc, /onImport=\{kind === 'import'/)`。
  - 必须改的理由：`video_depth` 待生成草稿节点持久化 `nodeKind: 'import'`，但卡片不得挂载本地导入回调，因此 `MaterialNode/index.tsx` 为 `onImport` 增加 `!isDepthConfigNode &&` 防御性守卫。
  - 新期望证据：改为 `assert.match(nodeSrc, /onImport=\{!isDepthConfigNode && kind === 'import'/)`，继续校验导入节点仍唤起 `fillImportNode` 且无私有 `type="file"` input，并确保 `omnimux-workflow` 全量 4564 项测试全部通过。
