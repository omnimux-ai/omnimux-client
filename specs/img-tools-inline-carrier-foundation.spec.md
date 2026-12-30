# 图片工具内联宿主与下游专属面板路由底座

## 假设

现有 `omnimux-workflow` 图片工具的 13 个交互组件全部经 `createPortal(document.body)` 渲染在全屏遮罩弹窗中，割裂了无限画布空间上下文；仓库内已具备 `ConfigPanelShell`（节点正下方反向缩放配置面板外壳）与 `VideoNodeInlineToolHost`（视频卡片内联覆层与底部条宿主）。新增对称的 `ImageNodeInlineToolHost`（三插槽：`top-bar` / `overlay` / `bottom-panel`）以及 `ConfigPanel` 按 `nodeData.origin` 分发的 `originPanelRegistry`，可以在不破坏既有工具运行态、不显著膨胀 `MaterialNode/index.tsx` 的前提下，为后续 PR 2–8 逐个迁出弹窗并落地新建类型卡专属面板提供唯一底座。

## 证伪方式

1. 静态与单测：验证 `inlineCarrier` 仅将 `customize` 与 `lightbox` 判为弹窗模式，其余编辑模式均为内联载体；验证 `ImageNodeInlineToolHost` 在 `top-bar` / `overlay` / `bottom-panel` 三插槽下输出预期容器与反缩放样式并响应 Escape；验证 `originPanelRegistry` 在未注册 `origin` 时回退默认面板且不改变既有 `ConfigPanel` 行为。
2. 全量门禁：`corepack pnpm --dir plugins run build:all`、`verify:dsw-tokens`、`guard:popover`、`verify:decision-research`、`verify-anti-slop.test.mjs`、`prepush:check` 以及 `omnimux-workflow` 相关单测全绿。
3. 推翻条件：若内联宿主导致节点选中态与既有 `FloatingTopPill` 或 `ConfigPanelShell` 双重渲染、或破坏 `MaterialNode` 现有拖拽/缩放/连线事件隔离，则回退并调整事件边界。

## 开源对标与方案决策

- 决策级别：L2-Light
- 决策类型：ux-paradigm
- 决策边界：为 `omnimux-workflow` 图片节点建立无全屏遮罩的三插槽内联工具宿主与基于 `nodeData.origin` 的下游配置面板路由表，确保单文件 ≤ 350 行且零硬编码模型。

### 对标 1：仓内既有内联与锚定底座（`VideoNodeInlineToolHost` 与 `ConfigPanelShell`）

- 来源：`plugins/plugins/omnimux-workflow/src/canvas/editor/components/VideoTools/VideoNodeInlineToolHost.tsx` 与 `MaterialNode/ConfigPanel/ConfigPanelShell.tsx`
- 固定版本：`18b79d5bdec4c35ee41844777630f8ca8587cdfd`
- 证据引用：`plugins/plugins/omnimux-workflow/src/canvas/editor/components/VideoTools/VideoNodeInlineToolHost.tsx`、`plugins/plugins/omnimux-workflow/src/canvas/editor/components/MaterialNode/ConfigPanel/ConfigPanelShell.tsx` 实现 `slot="overlay" | "bar"` 与 `scale(1/zoom)` 反向缩放节点下方锚定外壳，以及 `resolveConfigPanelWidth` 窄屏宽度收敛公式
- 证据等级：source-read
- 借鉴点：复用 `useCanvasZoom` + `inverseScaleForZoom` 与 `nodrag nowheel nopan` 事件隔离契约，并在无 React 依赖的 `inlineCarrier.ts` 中镜像 `resolveConfigPanelWidth` 宽度收敛公式，直接挂载在 `MaterialNode` DOM 内
- 不采用及原因：不把 `ImageNodeInlineToolHost` 强行合并进 `VideoNodeInlineToolHost`，因图片工具多出 `top-bar` 顶部胶囊与 `bottom-panel` 表单面板两类独立几何插槽，拆开更清晰且避免耦合视频状态机
- 反面样本或已知限制：`VideoNodeInlineToolHost` 仅提供 `overlay` 与 `bar` 两个插槽，无法直接承载顶部工具条与底部复杂表单并存的元素编辑或重绘场景

### 对标 2：LibTV 无限画布图片工具交互载体

- 来源：`https://www.libtv.com` 实机画布交互观察
- 固定版本：`2026-12-30` 实机核查
- 证据引用：`https://www.libtv.com` 画布图片节点工具实机观察：仅「自定义工具栏」与「全屏预览」使用弹窗遮罩；其余编辑工具使用原节点原地覆层/锚定面板，或点击即建下游输出类型卡并在新卡下方挂载专属配置面板
- 证据等级：local-run
- 借鉴点：严格区分 A（弹窗）、B（原节点原地交互）、C（新建类型卡 + 下方专属面板）、D（零面板即时派生）四类载体，保持画布空间连贯
- 不采用及原因：不照搬其云端硬编码积分徽章与第三方超分品牌名，参数与模型继续严格走 OmniMux 实时网关目录契约

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（基于现状最小改动：继续使用 `createPortal(document.body)` 仅去掉模糊遮罩） | 改动文件最少 | 面板无法随画布缩放/平移跟随节点位置，遮挡连线且与 `ConfigPanelShell` 双轨并行 | 拖动画布或缩放 50%–150% 时浮层与节点卡片脱离错位 | 放弃 |
| 方案 B（推荐方案：对称 `ImageNodeInlineToolHost` + `originPanelRegistry` 路由） | 原生跟随节点与缩放，复用既有 `ConfigPanelShell` 与事件隔离原语，按 8 个 PR 平滑迁移 | 需在 `MaterialNode` 增加 3 个插槽挂点并逐个迁移旧弹窗组件 | 卡片 `overflow: hidden` 会裁剪扩图外框，需在 PR 5 为扩图模式单独放行 `overflow: visible` | 采用 |

### 证伪条件与最小验证

- 推翻条件：画布缩放/平移时内联插槽脱离节点边界，或 `guard:popover` / `verify:dsw-tokens` 报错无法在纯 Token 下满足对比度。
- 最小实验：本 PR 先落盘零侵入底座与单测，既有弹窗工具保持行为不变，验证构建与全量关联单测通过后再在 PR 2–8 逐个切换工具。
- 原创与许可证声明：全部实现为本仓原创代码，未复制第三方源码或视觉资产。

## 旧标准变更

- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/MaterialNode/configPanelSelectionLock.test.mjs` :: `ConfigPanelShell 不再对 ConfigPanel 调用 useClickOutside / onClose`
  - 原断言：`assert.match(nodeSrc, /<ConfigPanelShell>/)` 与 `assert.doesNotMatch(nodeSrc, /<ConfigPanelShell onClose=/)`。
  - 变更理由：本 PR 为 `ConfigPanelShell` 引入按 `nodeData.origin` 动态传入的 `width` 属性（`<ConfigPanelShell width={resolveConfigPanelShellWidth(nodeData)}>`），原有不含属性的字面量标签正则无法匹配；同时原 `onClose=` 反向断言在标签带属性时存在漏判风险。
  - 新期望证据：改用 `assert.match(nodeSrc, /<ConfigPanelShell(?:\s|>)/)` 与 `assert.doesNotMatch(nodeSrc, /<ConfigPanelShell[^>]*\bonClose=/)`，在保留「不接受 `onClose`」不变量的同时覆盖带属性写法。

## 回归验证

### 内联宿主 Escape 门控与顶部避让

- 输入范围：`ImageNodeInlineToolHost` 在 `mode` 属于内联模式、`inlineHostSlots` 为空或已挂载时渲染三类插槽。
- 性质：未挂载任何内联插槽时 `MaterialNode` 不传入 `onDismiss`（避免捕获阶段提前劫持尚未迁出工具的 Escape）；`top-bar` 始终按 `-(topOffset * counterScale)` 避让 `NodeHeader` 并使用 `width: max-content` 防 50% 宽度收缩。
- 属性用例：`plugins/plugins/omnimux-workflow/src/canvas/editor/components/ImageTools/ImageNodeInlineToolHost.test.mjs`
- 撤回后失败：撤回 `top: -(topOffset * counterScale)`、`width: max-content;` 或 `hasImageInlineSlots` 门控后运行 `node --test plugins/plugins/omnimux-workflow/src/canvas/editor/components/ImageTools/ImageNodeInlineToolHost.test.mjs`，断言失败退出码为 1。
- 恢复后通过：同一命令恢复后全部通过，退出码为 0。

### 下游配置面板宽度非法值回退

- 输入范围：`originPanelRegistry` 登记的 `panelWidth` 为 `0`、负数、`NaN` 或正有限整数。
- 性质：非法宽度一律回退至 `DEFAULT_ORIGIN_PANEL_SHELL_WIDTH`（`600`），仅正有限整数原样生效。
- 属性用例：`plugins/plugins/omnimux-workflow/src/canvas/editor/components/MaterialNode/ConfigPanel/originPanelRegistry.test.mjs`
- 撤回后失败：撤回 `Number.isFinite(entry.panelWidth) && entry.panelWidth > 0` 校验后运行该测试，`test_bad_width` 返回 `0` 而非 `600`，断言失败退出码为 1。
- 恢复后通过：同一命令恢复后全部通过，退出码为 0。
