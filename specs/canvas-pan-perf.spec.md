# 创作画布（omnimux-workflow）平移、缩放、拖拽性能优化与量化基线

- 追踪工单：#923
- 范围：`plugins/plugins/omnimux-workflow`（`src/canvas/`、新增 `scripts/canvas-perf-bench.mjs` 及对应测试）

## 背景与研究依据

1. **框架层实证（`@xyflow/react@12.11.3`）**：
   - 核对 `@xyflow/react` 内部 `Viewport` 实现，其平移与缩放本身已采用命令式 `store.subscribe` 直接写入 DOM `transform: translate(...) scale(...)`，注释明确为保持 React 处于热路径之外（keep React out of the hot path）。
   - 当前产品共有 45 个源码文件与 10 个测试文件耦合 `@xyflow/react`；节点内部承载富交互组件（视频/音频播放器、波形 SVG、Prompt Token 编辑器、模型级联浮层、表格预览等）。盲目整库替换为 Canvas2D/WebGL（如 PixiJS / Konva）仍需自建 DOM Overlay 同步层，重构成本高且无法自动消除应用层瓶颈；升级 `@xyflow/react@13.1.0` 涉及全仓破坏性迁移，作为 Phase 4 数据门控备选。
   - **选定方案（方案 A）**：保留 `@xyflow/react@12.11.3`，根治应用层 10 处热路径缺陷并优化媒体与 GPU 合成层，同时建立自动化真实浏览器量化基准（`npm run perf:canvas`）。

2. **已核实的 10 处源码瓶颈**：
   - `CanvasEditor.tsx` 顶层订阅 `s.transform`，导致 0 节点选中时平移每帧重渲染整个根组件，并将内联 `snapGrid` 等引用反复传入 `<ReactFlow>`。
   - 7 处组件（`CanvasNodeShell`、`NodeHeader`、`FloatingTopPill`、`ConfigPanelShell`、`GroupHeader`、`GroupTopBar`、`ComfyPageNode`）订阅全量 `useViewport()`（含 `x, y, zoom`），平移时每帧触发全部节点重渲染。
   - `onlyRenderVisibleElements` 在 20–60 节点中小型画布无条件开启，导致低/中缩放平移擦过视口边缘时频繁卸载并重建媒体节点。
   - `flowNodes` 对全量节点浅拷贝新建 `data` 注入 `__catalog` / `__workspaceId`，击穿 `React.memo`。
   - `useUpstreamMedia` 在每个节点内订阅全量 `useNodes()`/`useEdges()`，`GroupNode` 订阅全量 `state.nodes`，拖拽单个节点引发 $O(N^2)$ 重渲染；`CanvasEditor` 6 个 `window` 监听因依赖 `nodes` 每帧拆装。
   - `pushHistory` 在非 force 路径与拖拽过程中每帧触发全图 `graphSignature` 与 `JSON.parse(JSON.stringify(...))` 深拷贝。
   - `useWorkspacePersistence` 订阅全量 store，包括无实质改动的鼠标悬停（`setHoveredNodeId`）也触发整图 `sanitizeNodes` + `signatureOf`。
   - `MediaPreview` 中同屏多 `<video controls>` 常驻原生控制条 Shadow DOM 合成层，且 `<img>` 缺少 `decoding="async"`。
   - `EdgeDisconnectControl` 为每条静态边常驻 SVG `<foreignObject>`；`AnimatedBeam` 为每条激活边注入独立 `<style>` 与 `feGaussianBlur` 高斯模糊滤镜。
   - 大面积 `backdrop-filter: blur(16px)` 浮层与交互期卡片 `transition` 增加合成开销。

## 假设

1. 将视口变换订阅隔离（`CanvasZoomSync` CSS 变量 `--wf-inv-scale` + 窄 `useCanvasZoom` + `MultiSelectOverlay` 条件挂载 + 按节点数自适应 `onlyRenderVisibleElements`）后，画布平移期间不再触发节点 React 重渲染，主线程 `ScriptDuration` 显著下降。
2. 通过 `CanvasRuntimeContext` 与按引用复用的 `flowNodes` 投影缓存、窄化 `useUpstreamMedia` 与 `GroupNode` 选择器、拖拽期跳过 `pushHistory` / `useWorkspacePersistence` 全图序列化与悬停节流后，拖曳单个节点不再引发无关节点重渲染与 60Hz 深拷贝风暴。
3. 通过静止/低缩放态延迟挂载 `<video controls>`（保留首帧与悬停/点击播放交互）、图像异步解码、交互态 `will-change: transform` 与边 `<foreignObject>`/`feGaussianBlur` 精简后，20 节点（28% 全览）与 60 节点场景在真实 Chrome 中分别达到 `>= 58 fps (P95 <= 18ms, 严重卡顿 0%)` 与 `>= 55 fps (P95 <= 20ms)`。

## 证伪方式

1. 若 `T0 -> T1 -> T2 -> T3` 同环境真实 Chrome 量化对比显示 `W1 (20 节点)` 仍 `< 58 fps`、`P95 > 18ms`、`severeJank > 0%`，或 `W2 (60 节点)` 仍 `< 55 fps`、`P95 > 20ms`，则原假设不成立；根据 CDP `ScriptDuration` 与 `RecalcStyle / Layout / Paint` 拆解数据，按门控升级 Phase 4A（`@xyflow/react@13.1.0`）或 Phase 4B（低缩放静态 LOD 代理）。
2. 若任一性能不变量（平移期节点 DOM 重渲染计数 `= 0`、非隐藏边悬停签名次数 `= 0`、单节点拖拽其余节点引用不变）在单测或真实浏览器探针中失败，或撤销/重做、409 持久化冲突、配置面板跟随定位、亮暗主题与窄屏布局出现任何回归，即判定对应改造不合格。
3. 可执行验证命令（在任务工作树执行）：
   - `corepack pnpm --dir plugins run build:all`
   - `corepack pnpm --filter omnimux-workflow run perf:canvas`
   - `corepack pnpm --filter omnimux-workflow run typecheck`
   - `corepack pnpm --filter omnimux-workflow test`
   - `corepack pnpm --dir plugins run verify:stages`

## 量化基线与阶段记录（T0 → T3）

实测环境：真实 headless Chrome（ANGLE Metal Renderer / Apple M4 Max，`1440×900 @2x`），由 `corepack pnpm --filter omnimux-workflow run perf:canvas` 驱动生产产物 `lib/canvas.js`。

| 场景与手势 | T0 AvgFPS | T3 AvgFPS | T0 P95 / P99 (ms) | T3 P95 / P99 (ms) | T0 掉帧 / 严重卡顿 | T3 掉帧 / 严重卡顿 | T0 Script (ms) | T3 Script (ms) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| W1 (20 节点) G1 28% 全览平移 | 60.0 | 60.0 | 16.8 / 16.8 | 16.7 / 16.8 | 0% / 0% | 0% / 0% | 161.2 | 39.3 (-76%) |
| W1 (20 节点) G2 穿越视口平移 | 60.0 | 60.0 | 16.8 / 16.8 | 16.7 / 16.8 | 0% / 0% | 0% / 0% | 120.1 | 35.7 (-70%) |
| W1 (20 节点) G3 缩放扫描 | 60.0 | 60.0 | 16.8 / 16.8 | 16.8 / 16.8 | 0% / 0% | 0% / 0% | 68.8 | 25.3 (-63%) |
| W1 (20 节点) G4 单节点拖拽 | 60.0 | 60.0 | 16.8 / 16.8 | 16.8 / 16.8 | 0% / 0% | 0% / 0% | 546.2 | 288.2 (-47%) |
| W1 (20 节点) G5 节点悬停扫掠 | 60.0 | 60.0 | 16.8 / 16.8 | 16.7 / 16.8 | 0% / 0% | 0% / 0% | 40.8 | 31.0 (-24%) |
| W2 (63 节点) G1 平移 | 60.0 | 60.0 | 16.8 / 16.8 | 16.7 / 16.7 | 0% / 0% | 0% / 0% | 280.1 | 69.8 (-75%) |
| W2 (63 节点) G4 单节点拖拽 | 60.0 | 60.0 | 16.7 / 16.8 | 16.7 / 16.8 | 0% / 0% | 0% / 0% | 1137.1 | 628.0 (-45%) |
| W3 (156 节点) G1 平移 | 58.8 | 59.7 | 16.8 / 33.4 | 16.8 / 16.8 | 2% / 1.2% | 0.6% / 0% | 656.7 | 285.9 (-56%) |
| W3 (156 节点) G4 单节点拖拽 | 40.1 | 59.7 | 33.4 / 50.0 | 16.8 / 16.8 | 47.4% / 31.6% | 0.5% / 0% | 3147.0 | 507.2 (-84%) |

关键副作用消减：
- `G3:zoom-sweep` 期间 `NodeHeader` 属性变更次数（`HdrMut`）：W1 `980 -> 0`、W2 `1520 -> 0`；总属性变更（`AttrMut`）：W1 `1044 -> 0`、W2 `1759 -> 0`。
- `W3` 压测拖拽期间 LoAF（>50ms 长动画帧）由 `15` 次降至 `1` 次，严重卡顿率从 `31.6%` 降至 `0%`。
- 所有帧率、P95/P99、严重卡顿率、掉帧率与 LoAF 均满足 Phase 0 约定门禁，无需升级 Phase 4A/4B。

## 旧标准变更

- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/CanvasNodeShell.test.mjs` :: `CanvasNodeShell 契约：统一包裹类名、反缩放、四角标与连接桩插槽`
  - 原断言要求组件直接调用 `useViewport()`；现改为命令式 `--wf-inv-scale` 与窄订阅 `useCanvasZoom()`，替换为断言使用 `useCanvasZoom` 且不包含 `\buseViewport\b`，保留 `inverseScaleForZoom` 契约断言。
- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/CanvasNodeShell.test.mjs` :: `FloatingTopPill 契约：支持声明式 actions 数组与反向缩放`
  - 原断言要求直接调用 `useViewport()`；现改为 `useCanvasZoom()` 并保留 `inverseScaleForZoom` 契约，避免平移期间悬浮胶囊逐帧重渲染。
- `plugins/plugins/omnimux-workflow/src/canvas/editor/ux-overhaul-workflow.test.mjs` :: `CanvasEditor & useCanvasClipboard & HeaderControls enforce undoStep, top-level grid align, viewport spawn, and visible undo/redo`
  - 原断言检查 `CanvasEditor.tsx` 内联 `useStore((s) => s.transform)`；现将该订阅下沉到仅在 `>= 2` 节点多选时挂载的 `MultiSelectOverlay.tsx`，改为断言 `CanvasEditor.tsx` 不含 `s.transform` 订阅且渲染 `<MultiSelectOverlay`，并在 `MultiSelectOverlay.tsx` 验证原 `s.transform` 与几何依赖。
- `plugins/plugins/omnimux-workflow/tests/canvas-spatial-ergonomics.test.mjs` :: `Design & copy gates: Component wiring, unclipped dropdown bar, modal guards, and zero middle dot`
  - 原断言直接在 `CanvasEditor.tsx` 匹配 `MultiSelectOutputHandle` 与内联 `[24, 24]`；现按抽出组件后结构验证 `<MultiSelectOverlay` 与 `MultiSelectOutputHandle` 接线，并验证静态常量 `SNAP_GRID: [number, number] = [24, 24]` 传入 `snapGrid`。
