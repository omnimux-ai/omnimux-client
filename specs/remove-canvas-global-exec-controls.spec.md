# 移除画布顶栏全局执行控制胶囊（Issue #1188）

- **关联 Issue**：`omnimux-ai/omnimux-client#1188`
- **影响范围**：`plugins/plugins/omnimux-workflow`

## 背景与方案

画布右上角 `HeaderControls` 当前在执行中、已暂停或终态时会渲染独立的全局执行控制胶囊（`.wf-header-capsule--exec`），包含状态药丸（如 `执行中 (0/1)`）与暂停、恢复、取消、重置按钮。单节点与分组执行已下沉至节点卡片和分组顶部栏，用户要求移除这组画布级全局控制按钮。

本次改动范围：

1. `plugins/plugins/omnimux-workflow/src/canvas/editor/components/HeaderControls.tsx`：移除 `useExecutionStore` 订阅、`STATUS_LABEL_KEYS`、执行控制回调 props（`onPauseExecution`、`onResumeExecution`、`onCancelExecution`、`onResetExecution`）、`Play`/`Pause`/`X`/`RotateCcw` 未使用图标导入、`DictKey` 未使用类型导入以及 `.wf-header-capsule--exec` 整块 JSX；更新顶部注释。
2. `plugins/plugins/omnimux-workflow/src/canvas/editor/CanvasEditor.tsx`：移除传递给 `HeaderControls` 的上述 4 个回调 props 及对应 `CanvasEditorProps` 字段。
3. `plugins/plugins/omnimux-workflow/src/canvas/App.tsx`：移除传递给 `CanvasEditor` 的上述 4 个回调 props。
4. `plugins/plugins/omnimux-workflow/src/canvas/theme/components.css`：清理仅服务于顶栏执行胶囊与已移除一键运行按钮的死样式（`.wf-header-capsule--exec-standalone*`、`.wf-header-capsule__btn--run-all*`、`.wf-header-capsule__status-pill*`），并同步移出 `prefers-reduced-motion` 选择器清单中的 `.wf-header-capsule--exec-standalone`。
5. `plugins/plugins/omnimux-workflow/src/canvas/editor/components/ExecutionQueuePanel.tsx` 与 `plugins/plugins/omnimux-workflow/README.md`：更新与顶栏执行控制条相关的过期注释和文档描述。

明确保留：

- 顶栏其余两段胶囊：视口与缩放胶囊（撤销/重做、自适应视口、缩小、缩放百分比及弹层、放大）和辅助工具与小地图胶囊（隐藏/显示连线、整理布局、只读执行队列抽屉开关 `onToggleQueue`、小地图开关、分屏布局下拉）。
- 单节点与分组执行入口（`onExecuteNodeIds`）、`useExecutionController`、`executionStore`、只读 `ExecutionQueuePanel`、宿主执行暂停/恢复/取消接口与 Agent 工具 `workflow_execution_control`。
- 未挂载的历史遗留 `ExecutionBar.tsx` 及其 `.wf-exec-bar*` 样式由 #975 独立跟踪，本次不改动；`dict.{zh,en}.ts` 中的 `exec.*` 词条继续保留以维持既有测试契约。

## 假设

1. 移除 `HeaderControls` 中的 `.wf-header-capsule--exec` 分支和 `useExecutionStore` 订阅后，画布在 `idle`、`pending`、`running`、`paused`、`completed`、`error` 与 `cancelled` 所有执行状态下均不再于右上角渲染全局状态药丸或暂停/恢复/取消/重置按钮，且仅保留视口缩放与辅助工具两段胶囊及其分隔线。
2. 清理 `CanvasEditor.tsx`、`App.tsx` 上的 4 个回调 props 及 `components.css` 中对应的顶栏执行控制死样式后，不会破坏类型检查、其余顶栏按钮交互、只读队列抽屉、节点/分组执行或宿主与 Agent 工具面执行控制能力。

## 证伪方式

1. 新增端到端组件测试 `plugins/plugins/omnimux-workflow/tests/header-global-exec-controls-removed.e2e.test.mjs`，使用 `esbuild` 打包真实 `HeaderControls.tsx` 与 `useExecutionStore`，在 JSDOM 中遍历 `idle`、`pending`、`running (0/1)`、多任务并发 `running (1/3)`、`paused`、`completed`、`error`、`cancelled` 共 8 个状态；若任意状态下出现 `.wf-header-capsule--exec`、`.wf-header-capsule--busy`、`.wf-header-capsule--terminal`、`.wf-header-capsule__status-pill`、暂停/恢复/取消/重置按钮或状态文案，或剩余胶囊数不为 2、核心按钮缺失，即证伪当前方案。
2. 在真实 Chromium 中运行画布 harness（`scripts/canvas-harness.mjs`），核查暗色执行中、亮色缩放弹层展开及 `390px` 窄屏三种视口与主题；若出现残余执行胶囊、分隔线异常、弹层裁切或布局错位，即证伪当前方案。
3. 在 `HeaderControls.test.mjs` 追加源码与样式断言，并执行 `omnimux-workflow` 构建、类型检查、单测、`verify:stages`、`verify-anti-slop`、`bundle-lock`、`workspace-check` 与 `prepush:check`。

## 免调研声明

本次属于单个画布顶栏组件（`HeaderControls.tsx`）内的 L1 级界面元素减法，延续已合入的「移除全画布一键运行按钮」与「按节点并发执行」既有决策；不涉及新架构、新运行时依赖、公共契约变动或跨模块协议变更，无需额外外部开源对标调研。
