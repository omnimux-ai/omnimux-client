# 多选悬浮栏「更多」菜单精简（`floating-selection-more-menu`）规范

## 目标与边界

精简无限画布多选悬浮工具栏（`FloatingSelectionToolbar`）的常驻按钮数量，避免同时展示过多操作导致窄屏与中屏拥挤：

- 外露保留 4 项高频核心操作：**打组**、**添加到对话**、**去剪辑**、**布局**，并新增 1 个**更多**下拉菜单。
- 将低频及按选区条件出现的动作统一收纳进「更多」下拉菜单：常驻项为**创建资产**、**创建副本**；存在条件媒体动作时以分隔线隔开，按既有选区规则展示**拼接视频**、**分屏对比**、**多图合视频**、**对口型**（保留原有可用/禁用态与提示文案）。
- 仅改动 `plugins/plugins/omnimux-workflow/` 与本规范文件；零改动 `MultiSelectOverlay.tsx`、`CanvasEditor.tsx`、`omnimux-video` 与 `omnimux`。
- 保留既有 `.wf-floating-selection-bar__items` 滚动容器与 2 条竖向分隔线；两个下拉菜单容器均置于滚动容器之外，避免菜单被 `overflow-x: auto` 裁切；「布局」与「更多」共享同一互斥开关状态并接入统一 `useCanvasDismissLayer`。

## 假设

1. 既有调用方（`MultiSelectOverlay.tsx`）已经传入所有操作回调和条件显隐/禁用状态，无需修改外层接口签名。
2. 既有的中英文文案键（`group.float.*`）除新增 `group.float.more` 与 `group.float.moreTitle` 外均可直接复用，且不包含中点符号。
3. 图标 `Ellipsis` 已在 `FloatingTopPill.tsx` 与 `group-operation-compat.e2e.test.mjs` 的图标替身清单中存在。

## 证伪方式

- 在 `FloatingSelectionToolbar.test.mjs` 中通过源码契约检查与 JSDOM 渲染交互测试验证：
  - 外露栏仅渲染「打组」「添加到对话」「去剪辑」「布局」「更多」，默认不渲染「创建资产」「创建副本」及 4 个条件媒体按钮。
  - 点击「更多」展开菜单后正确展示常驻项、分隔线与条件媒体项；点击可用项触发对应回调并关闭菜单，点击禁用项不触发回调且保持菜单打开。
  - 「布局」与「更多」互斥切换，按下 `Escape` 或点击空白区域可关闭菜单，组件失活或选区不足 2 个节点时重置菜单状态。
  - 全部 `<button>` 显式声明 `type="button"`，零 `--accent` 类名，中英双语文案对称且无中点。
- 在 `canvas-ui-craft-alignment.test.mjs` 中确认 `AC-5`（2 条竖向分隔线、`去剪辑` 仅在 `canSendToClip` 为真时使用反色主按钮样式、样式不含裸色值与 `backdrop-filter`）保持通过。
- 在 `canvasDismissLayer.test.mjs`、`canvas-spatial-ergonomics.test.mjs` 与 `group-operation-compat.e2e.test.mjs` 中确认无回归。
- 在隔离浏览器中验证深浅双主题、`390px` 窄屏、双视频/双图片菜单内容切换、点击「多图合视频」关闭菜单并打开配置弹窗、与「布局」互斥及 `Escape` 关闭。

## 开源对标与方案决策

- 决策级别：L2-Light
- 决策类型：feature
- 决策边界：在不改变任何业务回调和条件规则的前提下，调整多选悬浮工具栏的信息层级与下拉菜单归类。
- 参考依据：仓内既有 `FloatingTopPill.tsx` 的「更多」溢出交互与 `FloatingSelectionToolbar.tsx` 既有的「布局」下拉菜单样式。
- 取舍：保持菜单内联相对定位（置于滚动容器之外），不额外引入 Portal 层，以保持与现有 `useCanvasDismissLayer` 和键盘事件守卫的最小耦合。

## 旧标准变更

- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/FloatingSelectionToolbar.test.mjs` :: `FloatingSelectionToolbar 三大操作按钮均为中性胶囊，打组按钮不含 --accent 高亮类名`
  - 原断言：要求顶层存在直接绑定 `onClick={onCreateAsset}` 的 `.wf-floating-selection-bar__btn` 按钮，且顶层只有 `onCreateAsset` / `onGroup` / `layout` 三个操作按钮断言。
  - 修改理由：本需求将「创建资产」与「创建副本」连同条件媒体动作统一收纳至「更多」下拉菜单，`onCreateAsset` 改为菜单项 `.wf-floating-selection-bar__menu-item`，顶层中性按钮变为 `onGroup`、`layout` 与 `more`。
  - 新期望证据：同名测试更新为断言顶层 `onGroup`、`layout`、`more` 为中性 `.wf-floating-selection-bar__btn`，`onCreateAsset` 与条件媒体项位于 `更多` 下拉菜单中，并通过新增 JSDOM 交互测试验证展开、互斥切换、禁用拦截与关闭行为。
