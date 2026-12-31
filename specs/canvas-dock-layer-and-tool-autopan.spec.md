# 底部全局工具栏让位与开启工具自动平移镜头

## 假设

画布内联工具（如「图层分离」「情绪调节」「扩图」及视频内联编辑条）渲染在 `.react-flow` 层叠上下文内部，而 `.react-flow` 携带内联 `z-index`，导致兄弟元素 `.wf-canvas-toolbar`（`z-index: 20`）会覆盖在活动内联底栏之上并拦截点击；同时开启内联工具、情绪调节从第 1 步展开到第 2 步或创建下游卡片（高清放大、智能抠图、对口型、预设与提示词反推续写）时，画布镜头不会自动将节点与配置面板移入可视安全区，导致底栏被遮挡或窄屏偏移。

本 PR 在不改动全局模态与全屏 Comfy 卡片层级的前提下完成两项修复：

1. **底部悬浮工具栏层叠让位**：当 `.wf-canvas-root:not(.wf-canvas-root--comfy-fullscreen) .wf-canvas-editor` 内存在任一 `[data-image-inline-top-bar]`、`[data-image-inline-bottom-panel]`、`[data-image-inline-overlay]`、`[data-video-inline-bar]` 或 `[data-video-inline-overlay]` 时，将 `.react-flow` 抬升至 `z-index: 15 !important`，并将 `.wf-canvas-toolbar` 降为 `z-index: 5; opacity: 0; pointer-events: none; visibility: hidden;`（兼顾 `prefers-reduced-motion: reduce` 禁用过渡）。基础 `.wf-canvas-toolbar` 仍保持 `z-index: 20; pointer-events: auto;`，且不影响顶部页头、小地图、执行队列、抽屉、拖入遮罩及全屏 Comfy 层级。
2. **工具开启与下游建卡自动平移镜头**：新增纯规划模块 `planToolViewportPan.ts` 与 DOM/React Flow 桥接模块 `runToolViewportPan.ts`。内联工具使用 `safeBottomPx: 24`（并挂载 `ResizeObserver` 监测 `[data-image-inline-bottom-panel]` 高度增长超过 24px 且未按住主按键拖拉时重对齐；`pointerup`/`pointercancel` 在捕获阶段及 `window` `blur` 时复位并同步释放后高度）。顶/底回退间距按已挂载槽位对称门控：已测到底栏但无顶栏时（如情绪调节第 2 步、多角度、打光、宫格切分与视频内联条）仅保留 `32px` 标题安全间距，避免虚假 `84px` 顶距造成底部贴边；已测到顶栏且无底栏时（裁剪、标注、去水印）底部回退为 `0`。C 类下游卡片（高清放大、智能抠图、图片与音频对口型、预设与提示词反推续写；默认面板宽度复用 `DEFAULT_ORIGIN_PANEL_SHELL_WIDTH` `600`）保留底部悬浮工具栏并使用 `safeBottomPx: 92` 避开底栏。组合高度超出安全区时仅轻度缩小并下限钳制在 `0.65`（不高于原缩放，也不拉回已小于 `0.65` 的缩放），窄屏超宽面板水平居中，尊重 `prefers-reduced-motion: reduce`。画布多选入口的 `VideoLipSyncModal` 暂不纳入本次单节点聚焦范围。

## 证伪方式

1. `planToolViewportPan.test.mjs` 验证可见无操作、最小上移、`390px` 窄屏水平居中、`parentId` 嵌套坐标与环路保护、超高栈 `0.65` 缩放下限与顶边优先、C 类下游卡片 `safeBottomPx: 92` 避让、DOM 测量与 `prefers-reduced-motion: reduce` 以及 `workbench-theme.css` 层叠契约。
2. `Toolbar.test.mjs`、`Toolbar.iconOnly.test.mjs`、`focusCanvasNode.test.mjs`、`ImageLayerSeparationOverlay.test.mjs`、`ReversePromptActionsBar.test.mjs`、`specialPanels.test.mjs` 全绿，确认既有底栏与聚焦契约未回归。
3. `omnimux-workflow` 的 `typecheck`、`build`、`verify:dsw-tokens` 与根仓 `corepack pnpm prepush:check` 全部通过。
4. 合并前或收尾阶段在真实浏览器（`canvas-harness.mjs`）实看深浅主题与 `390px` 窄屏下图层分离、情绪调节第 2 步、高清放大、智能抠图、对口型与 720 度全景图均无底栏遮挡且镜头自动对齐。

## 免调研声明

本 PR 为 #1602 验收后发现的局部画布层叠与视口聚焦改进，复用仓内已有的 `.wf-canvas-root--comfy-fullscreen .react-flow { z-index: ... !important }` 模式、`useReactFlow().getViewport/setViewport` 与 `prefers-reduced-motion` 约定，不引入新依赖、不改变公共接口或插件工具契约。
