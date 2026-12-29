# 画布顶部工具栏窄屏与分栏防重叠自适应布局

关联工单：#1408

## 背景与目标

画布左上角创作页切换胶囊（`CanvasPageHeader`，`.wf-page-header-controls`）与右上角控制栏（`HeaderControls`，`.wf-header-controls`）目前各自独立绝对定位在画布顶角，且 `.wf-header-controls` 桌面固有宽度约 `427px`（同时 `components.css` 存在一段重复的 `.wf-page-header-controls` 声明）。当画布处于分栏窄宽度或 `390px` 窄屏视口时，两侧工具栏直接重叠，且右侧控制栏向左溢出视口边界。

目标：复用 `.wf-canvas-editor` 既有的 `workflow-canvas` 容器查询，将两侧顶栏纳入统一的弹性容器 `.wf-canvas-top-bar`，实现宽屏保持单行并允许空白区点击穿透至画布、中窄屏自动双行不重叠、`390px` 紧凑排版不溢出且下拉菜单与浮层完整不被裁切、`320px` 极窄屏内部分组折行不裁切。

## 假设

1. 独立绝对定位是导致两栏重叠的根因；在 `CanvasEditor.tsx` 用 `.wf-canvas-top-bar`（`position: absolute; top/left/right: 16px; display: flex; flex-wrap: wrap; justify-content: space-between; pointer-events: none; z-index: 20`）包裹 `<CanvasPageHeader />` 和 `<HeaderControls />`，仅在 `:has(.wf-page-dropdown-popover, .wf-zoom-popover)` 时升至 `z-index: 30`（保持默认低于 `.wf-exec-queue` 的 `z-index: 22`），可将两栏纳入同一弹性排版上下文且不阻断中间空白区的画布拖拽与点击。
2. 移除重复的 `.wf-page-header-controls` 块，将子项改为 `position: relative` 并配置 `max-width: 100%` 与 `.wf-page-header-title { min-width: 0; }`，同时不对 `.wf-canvas-top-bar` 或 `.wf-header-controls` 设置 `overflow: hidden` / `overflow-x: auto`，可防止 `.wf-zoom-popover` 与 `.wf-page-dropdown-popover` 被裁切。
3. 借助 `@container workflow-canvas` 三档断点：`max-width: 640px` 收窄外边距并约束各浮层宽度及小地图下移至 `96px`；`max-width: 480px` 紧凑化按钮（`28px`）、缩放文案（`min-width: 36px`）与分隔线使控制栏总宽低于 `366px`；`max-width: 359px` 允许两段 `.wf-header-capsule` 垂直换行并将小地图下移至 `136px`，即可覆盖 `1280px`、`560px`、`390px` 与 `320px` 全部视口与分栏场景。

## 证伪方式

在真实构建产物 `lib/canvas.js` 与锁定版本 DSH 主题（`design-platform.css` 与 `scrollbar.css`，不注入全局 `* { box-sizing: border-box }`）下，若出现以下任一结果即证伪上述假设：

1. 在 `1280×860`（暗色与亮色）下，`.wf-page-header-controls` 与 `.wf-header-controls` 不在同一水平行（纵向中心差 `> 2px`）、间距不足 `8px`、超出视口，或两栏之间空白处的 `elementFromPoint` 命中 `.wf-canvas-top-bar` 而无法穿透至画布。
2. 在 `560×800`（暗色、长标题）下，两栏发生任何矩形重叠或任一栏超出 `[0, 560]`。
3. 在 `390×844`（暗色与亮色）下，两栏未按上下双行零重叠排列、任一栏或内部按钮超出 `[8, 382]` 或相邻按钮横向重叠；打开 `.wf-zoom-popover`、切换到 `200%`、打开 `.wf-page-dropdown-popover` 或打开 `.wf-minimap-popover` 时出现被裁切、层级被遮挡或小地图压盖顶栏控制条（`minimapRect.top < ctrlRect.bottom - 1`）。
4. 在 `320×700`（暗色）下，顶栏重叠、超出 `[0, 320]`，或 `.wf-header-controls` 内两段 `.wf-header-capsule` 未能正常换行（`cap2.top < cap1.bottom - 1`）。

验证命令：

- `node --import ./plugins/plugins/omnimux-workflow/test-setup.mjs --test plugins/plugins/omnimux-workflow/src/canvas/editor/components/canvasTopBarNarrow.test.mjs plugins/plugins/omnimux-workflow/src/canvas/editor/components/CanvasPageHeader.test.mjs plugins/plugins/omnimux-workflow/src/canvas/editor/components/HeaderControls.test.mjs plugins/plugins/omnimux-workflow/src/canvas/editor/components/canvasUiPolish111.test.mjs plugins/plugins/omnimux-workflow/tests/canvas-ui-craft-alignment.test.mjs plugins/plugins/omnimux-workflow/tests/header-global-exec-controls-removed.e2e.test.mjs`
- `node --test plugins/plugins/omnimux-workflow/tests/e2e/canvas-top-bar-narrow.e2e.test.mjs`

## 免调研声明

本次改动为 L1 单插件响应式布局缺陷修复，仅复用仓内 `.wf-canvas-editor` 既有 `workflow-canvas` 容器查询与现有 `--wb-*` / `--dsw-*` 语义 Token，不新增依赖、不改变公共接口、事件契约或持久化结构，无需外部开源对标调研。

## 回归验证

### 统一顶栏容器结构与容器查询断点契约

- 输入范围：`CanvasEditor.tsx` 顶栏包裹结构，以及 `components.css` 中的 `.wf-page-header-controls`、`.wf-canvas-top-bar`、`:has(.wf-page-dropdown-popover, .wf-zoom-popover)`、子项布局规则与 `@container workflow-canvas` 的 `640px` / `480px` / `359px` 三档响应式断点。
- 性质：`<CanvasPageHeader />` 与 `<HeaderControls />` 必须共同挂载在 `.wf-canvas-top-bar` 内；顶层 `.wf-page-header-controls` 仅保留一份定义（`z-index: 30`）；`.wf-canvas-top-bar` 默认 `z-index: 20` 且 `pointer-events: none`，仅在包含打开的下拉/缩放浮层时升至 `z-index: 30`；`.wf-header-controls` 不得设置 `overflow` / `overflow-x` 裁切浮层；三档断点正确约束浮层宽度、小地图位置、紧凑按钮尺寸及极窄屏内部分组换行。
- 属性用例：`plugins/plugins/omnimux-workflow/src/canvas/editor/components/canvasTopBarNarrow.test.mjs`
- 撤回后失败：仅撤回 `CanvasEditor.tsx` 与 `components.css` 并重建 `lib/canvas.js` 后运行 `node --import ./plugins/plugins/omnimux-workflow/test-setup.mjs --test plugins/plugins/omnimux-workflow/src/canvas/editor/components/canvasTopBarNarrow.test.mjs`，退出码为 1（`0 pass / 2 fail`），结构用例报 `CanvasEditor must wrap top controls inside <div className="wf-canvas-top-bar">`，样式用例报 `expected exactly one top-level .wf-page-header-controls rule: 2 !== 1`。
- 恢复后通过：恢复两处核心修复并重建 `lib/canvas.js` 后运行同一命令，全部通过（`2 pass / 0 fail / 0 skipped`，退出码 0）。

### 真实浏览器宽屏、分栏、390px 与 320px 顶栏防重叠回归

- 输入范围：生产构建产物 `lib/canvas.js` 与锁定版本 DSH 主题（`design-platform.css` 与 `scrollbar.css`，不注入全局 `* { box-sizing: border-box }`），在真实 Chromium（`ego-browser`）中覆盖 `1280×860`（暗色与亮色及中间空白点击穿透）、`560×800`（暗色长创作页标题）、`390×844`（暗色与亮色、全部按钮边界与邻接无重叠、展开 `.wf-zoom-popover` 并切换 `200%`、展开 `.wf-page-dropdown-popover` 检验层级、打开 `.wf-minimap-popover` 检验位于控制条下方）及 `320×700`（暗色两段 `.wf-header-capsule` 垂直换行）。
- 性质：宽屏单行左右分布且空白区点击穿透至画布；分栏与窄屏零重叠零越界；浮层与小地图不被裁切且层级正确；极窄屏控制条内部分组正常换行。
- 属性用例：`plugins/plugins/omnimux-workflow/tests/e2e/canvas-top-bar-narrow.e2e.test.mjs`
- 撤回后失败：仅将 `CanvasEditor.tsx` 与 `components.css` 撤回至 `origin/main` 并重建 `lib/canvas.js` 后运行 `node --test plugins/plugins/omnimux-workflow/tests/e2e/canvas-top-bar-narrow.e2e.test.mjs`，退出码为 1（`0 pass / 1 fail`），在真实 Chromium 几何对齐断言处失败：`Error: dark-1280: expected single row alignment (32 vs 37)`。
- 恢复后通过：恢复两处核心修复并重建 `lib/canvas.js` 后运行同一命令，全部通过（`1 pass / 0 fail / 0 skipped`，退出码 0）。
