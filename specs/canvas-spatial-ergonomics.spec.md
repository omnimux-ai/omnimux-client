# Canvas Spatial Ergonomics, DAG Tidy Layout, Multi-Select Fan-In & View Controls (#607)

> Issue: #607

## 研究依据与设计取舍

- **参考来源**：[LibTV Canvas](https://www.liblib.tv/canvas) 交互实测（工作空间节点管理、视口胶囊、连线显隐、多选悬浮操作与聚合锚点）结合 `omnimux-workflow` 既有设计系统与 `plugins/docs/contracts/canvas-generation.md`。
- **对比差距（与主干源码核对）**：
  1. `CanvasEditor.tsx` 的 `handleAlignGrid` 仅按节点数组下标做 3 列网格平铺，忽略拓扑边与分层方向；复杂 DAG 整理后会打乱上游到下游的因果流向。
  2. `HeaderControls.tsx` 右上角缩放区只支持 `+` / `-` / 点击适配，缺少固定倍率预设、手动数值输入与网格吸附开关；画布缺少「隐藏静态连线（仅在悬停/选中/运行时显示）」能力，多分支大图视觉噪声高。
  3. `FloatingSelectionToolbar.tsx` 仅支持「创建资产 / 打组 / 排列」，缺少电商/短视频高频链路「创建副本」「添加到对话」「去剪辑（一键创建并接入 `video_composition`）」，且多选框右侧没有类型感知的聚合 `+` 锚点。
  4. `useKeyboardShortcuts.ts` 与 `AssetsDrawer.tsx` / `CanvasOutlineView.tsx` 缺少 `⌘F` 聚焦大纲检索、`Tab` 光标处快建、`Option/Alt + 拖拽` 原地克隆、`⌘L` 快速连线与 `⌘Enter` 快捷触发选中节点生成。
- **架构边界（吸收而非照抄）**：保留 OmniMux 顶部左右胶囊 + 底部悬浮 Dock + 宿主分屏对话 + `omnimux-clip` 独立多轨剪辑器的架构定位，不改为左侧固定图标导轨，不在画布内平行造第二套聊天浮窗或迷你剪辑时间轴。

## 假设

如果我们在不改变 OmniMux 顶部胶囊与底部悬浮坞整体布局的前提下，为画布补充基于拓扑分层的 DAG 自动整理（`⌥⇧F`）、静态连线显隐（悬停/选中/执行自动高亮）、缩放预设与网格吸附（`24px`）、多选直达动作（`创建副本` / `添加到对话` / `去剪辑` / 右侧类型感知 `+` 聚合连线）以及 `⌘F` / `Tab` / `Option+拖拽` / `⌘L` / `⌘Enter` 空间快捷键，那么用户在组织 6 个以上多模态节点与跳转剪辑/对话时的交互步数将明显下降，且不会引入浮层透底、未授权通道泄漏或表单键盘焦点的无障碍冲突。

## 证伪方式

1. 若 DAG 自动整理后同层节点重叠、连线反向倒流，或破坏折叠/展开分组的子节点相对坐标与单步撤销栈，则假设不成立。
2. 若隐藏连线后悬停节点、选中节点或运行中节点的关联边未能立即点亮，或 `Option+拖拽` / `Tab` 快建在表单输入/按钮聚焦时劫持原生焦点与键盘行为，则假设不成立。
3. 若新增浮层触发 `guard-no-transparent-popover.mjs`（透明底/`backdrop-filter`）、出现中点分隔符 `·` 或裸色值，或在亮/暗主题与 `640px` 窄分屏下溢出裁切，则假设不成立。

## 验收标准

- **AC-1（DAG 拓扑整理）**：点击顶部整理按钮或按 `⌥⇧F`，对可见顶层节点（含折叠/展开的组容器）执行左→右拓扑分层、同层重心排序与防碰撞排布，孤立节点收敛于连通分量下方网格；全程为单个可撤销历史步。
- **AC-2（连线显隐与交互揭示）**：右上角工具胶囊提供「隐藏连线 / 显示连线」开关（`aria-pressed` 同步）。开启隐藏后静态空闲连线不可见；当用户悬停源/目标节点、选中源/目标节点或边、或目标节点处于 `running` 时，相关连线立即以 `AnimatedEdge` 正常显示并响应交互。
- **AC-3（缩放预设与网格吸附）**：点击右上角缩放百分比打开不透明浮层（支持 25–200 数值输入、放大/缩小/适应画布、`50% / 100% / 200%` 预设、`网格吸附 (24px)` 切换与小地图开关）。开启网格吸附后，`localStorage` 记忆偏好且 React Flow 对齐 `24×24` 网格。
- **AC-4（多选直达工具条）**：选中 ≥ 2 个常规节点时，`FloatingSelectionToolbar` 在原有操作外提供「创建副本」「添加到对话」「去剪辑」。「添加到对话」复用 `deliverToConversation` 批量投递并合并提示；「去剪辑」当选区含至少 1 个媒体节点时自动创建 `video_composition` 并按顺序连入全部兼容节点（`text | image | video | audio`），支持单步撤销。
- **AC-5（多选聚合 `+` 锚点）**：多选框右侧居中渲染随缩放反比的聚合 `+` 锚点；点击弹出复用的 `CanvasNodeActionMenu`，仅激活兼容全部已选节点类型的下游目标（`文本` / `图片` / `视频` / `视频合成` / `音频`），选择后在右侧创建对应下游节点并将全部已选节点 `out -> in` 连入。
- **AC-6（空间快捷键与大纲搜索）**：
  - `⌘F` 打开画布大纲抽屉并聚焦搜索框，按 `Enter` 聚焦首条匹配节点；大纲条目悬停提供「添加到对话」按钮。
  - 仅在非输入框/非按钮/非菜单/非弹窗的画布上下文中按 `Tab`，于当前鼠标坐标打开快速加节点菜单并落点建节点。
  - `Option/Alt + 拖拽` 节点触发单次原地克隆（受 drag 锁防重复生成，单步撤销）。
  - `⌘L` 根据选区分布智能串联或扇入连接所选节点（全部经 `validateConnectionDetailed` 校验）。
  - `⌘Enter` 在单选就绪的生成型 `material` 节点时触发该节点生成。
- **AC-7（主题、双语与门禁合规）**：新增浮层 100% 实色背景且无 `backdrop-filter`，全部色值消费 `--wb-*` / `--dsw-alias-*` Token，UI 文案无中点 `·`，`dict.zh.ts` 与 `dict.en.ts` 完全对称，并通过亮/暗主题及 `640px` 窄分屏验证。

## 旧标准变更

- `plugins/plugins/omnimux-workflow/src/canvas/editor/ux-overhaul-workflow.test.mjs` :: `CanvasEditor & useCanvasClipboard & HeaderControls enforce undoStep, top-level grid align, viewport spawn, and visible undo/redo`
  - **原断言**：`assert.match(editor, /if\s*\(node\.parentId\)\s*return\s*node;/);` 校验 `CanvasEditor.tsx` 中的旧 3 列平铺循环。
  - **必须改的理由**：`handleAlignGrid` 已升级为委派给拓扑分层整理函数 `planDagTidyLayout(current, edges)`（支持按连接流向从左到右分层与重心排序），仅调整可见顶层节点、保持组内子节点相对坐标不变的核心保证由 `planDagTidyLayout.ts` 统一承担。
  - **新期望证据**：`ux-overhaul-workflow.test.mjs` 断言 `CanvasEditor.tsx` 调用 `planDagTidyLayout(`，并由 `planDagTidyLayout.test.mjs`（3/3）直接验证分组整体平移与子节点相对坐标不变。
- `plugins/plugins/omnimux-workflow/src/canvas/nodes/definitions/videoCompositionDownstream.test.mjs` :: `下游放置：已有素材标题按实际状态点留宽`
- `plugins/plugins/omnimux-workflow/src/canvas/nodes/definitions/videoCompositionDownstream.test.mjs` :: `下游放置：执行完成的模拟结果按文字徽标留宽`
- `plugins/plugins/omnimux-workflow/src/canvas/nodes/definitions/videoCompositionDownstream.test.mjs` :: `下游放置：已有卡片的横向长标题也占位`
  - **原断言**：在旧上限 `CANVAS_ZOOM_CONFIG.maxZoom = 1.29` 下断言避让目标纵坐标 `y = 419`（`Math.floor(4 / 1.29) = 3`）。
  - **必须改的理由**：本 PR 将缩放上限扩展至 `200%`（`CANVAS_ZOOM_CONFIG.maxZoom = 2`）且与 `videoCompositionDownstream.ts` 保持单一真源，`Math.floor(NODE_TITLE_GAP / maxZoom)` 按 `4 / 2 = 2` 计算外置标题间隙，保证在 `200%` 缩放下也不重叠。
  - **新期望证据**：上述用例按 `maxZoom = 2` 对齐新避让纵坐标 `y = 420`（`Host 首次回写` 长标题同步对齐 `200`），`videoCompositionDownstream.test.mjs` 与 `omnimux-workflow` 全量单测（3,789/3,789）全部通过。
