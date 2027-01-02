# 底部配置面板让位画布底栏与自动平移入视口

## 假设

在真实开发版实测第二批视频与多选工具时复现两项 P0 体验缺陷：

1. `.wf-canvas-toolbar`（`z-index: 20`）仅对 `[data-image-inline-*]` 与 `[data-video-inline-*]` 五个内联工具属性让位，未覆盖挂载在 `.react-flow` 层叠上下文内的通用 `.wf-panel-shell`，导致底栏压住变速慢放、慢放对比、拼接视频和多图合视频的底部提交区及下拉选项并拦截点击。
2. 底部 `ConfigPanelShell` 缺少集中式的打开与异步增高自动平移接入；同时 `planToolViewportPan` 在组合高度超过可用视口高度 `availH` 时固定顶边对齐 `safeTopPx`，会把竖屏视频下方较高的配置面板与提交按钮挤出底边之外；新建草稿节点在缺省 `measured.height` / `data.nodeHeight` 时回退为 `350px`，且下游面板仍按底栏未让位预留 `92px`。

本修复包含四项最小改动：

1. **底栏层叠让位扩展**：在 `workbench-theme.css` 的两处让位规则与 `prefers-reduced-motion` 块中加入 `.wf-panel-shell`，并增加 `:not(:has(.wf-canvas-toolbar .wf-node-menu--dock, .wf-canvas-toolbar__mode-menu, .wf-canvas-toolbar .wf-template-panel))` 守卫，保证打开快捷键 `N` 添加节点菜单、指针模式菜单或模板面板时底栏不被隐藏；基础 `.wf-canvas-toolbar` 与全屏 Comfy 卡片规则保持不变。
2. **底边优先对齐**：在 `planToolViewportPan.ts` 新增可选 `preferBottomVisible` 参数（默认 `false`）；当组合高度 `boxHeight >= availH` 且 `preferBottomVisible` 开启、同时 `bottomAllowance <= availH` 时对齐 `safeBottomEdge`，保留完整配置面板与提交区在可视区内；内联工具保持默认顶边优先。
3. **草稿真实高度与安全底距**：在 `runToolViewportPan.ts` 中，当 `carrier === 'downstream'` 且无内联视频条、节点缺少显式宽高时，按逐轴 `> 0` 且 `Number.isFinite(viewport.zoom) && viewport.zoom > 0` 使用 `nodeRect / viewport.zoom` 还原真实节点尺寸，同时参与 `measuredBottomAllowance` 与规划计算；因底栏已对 `.wf-panel-shell` 让位，统一使用 `safeBottomPx: 24`（移除不可达的 `DEFAULT_SAFE_BOTTOM_DOCK_PX` 分支）并传入 `preferBottomVisible: true`。
4. **集中式面板自动平移与延迟 ResizeObserver**：在 `MaterialNode/index.tsx` 抽出 `showConfigPanel = Boolean(panelVisible && !isSrtSubtitle && !hasImageInlineSlots)`，依赖 `[showConfigPanel, dragging, id, handleRevealNodeForTool]` 并以 `revealedPanelNodeIdRef` 记录已完成首帧对齐的节点，确保拖拽期间打开的面板在松手后仍补执行一次自动平移与监听挂载，而拖动已对齐的面板时不对抗用户操作；`.wf-panel-shell` 上挂载受拖拽/主按键守卫保护且经 `requestAnimationFrame` 延迟的 `ResizeObserver`（跳过期同步更新 `lastHeight` 防止松手后误触发，异步增高 > 24px 时重新对齐）。

## 证伪方式

1. `planToolViewportPan.test.mjs` 验证 `workbench-theme.css` 对 `.wf-panel-shell` 让位且排除底栏弹出菜单、`prefers-reduced-motion` 覆盖、`preferBottomVisible` 保持高节点底部提交区在视口内、`panViewportForTool` 从 DOM 尺寸推导草稿节点真实高度并使用 `safeBottomPx: 24`，以及 `MaterialNode` 集中式自动平移接入。
2. `Toolbar.test.mjs`、`Toolbar.iconOnly.test.mjs`、`canvas-config-panel-follow-node.e2e.test.mjs` 与全部第二批及图片专用配置面板单测全绿。
3. `tsc`（canvas 与 host）、`verify:dsw-tokens`、`verify:canvas-select:diff`、`verify:silent-catch:diff` 及 `prepush:check` 全绿。
4. 在从开发版二进制拉起的隔离完整运行环境中，零手动平移打开变速慢放、按镜头拆段、慢放对比、拼接视频、3 图合成配乐视频与对口型面板，断言 `.wf-canvas-toolbar` 隐藏且不可点、提交按钮位于视口内并命中 `elementFromPoint`，关闭面板后底栏恢复可见可点。

## 免调研声明

本 PR 为 #1871 修复已复现的画布层叠与视口自动平移缺陷，直接复用 #1725 建立的 `.wf-canvas-toolbar` 让位规则与 `planToolViewportPan` / `runToolViewportPan` 架构，不新增依赖，不改变公共接口、持久化 Schema 或插件工具契约。

## 旧标准变更

- `plugins/plugins/omnimux-workflow/src/canvas/editor/utils/planToolViewportPan.test.mjs` :: `panViewportForTool handles containerRect offset, zoom != 1, normal-flow video bar, downstream panel, and missing nodeEl`
  - 原断言：下游 `ConfigPanelShell` 分支按底栏未让位计算 `safeBottomPx = 92`，对应 `calls[0].y` 为 `-74` 与 `-102`。
  - 必须改的理由：#1871 修复后 `.wf-canvas-toolbar` 对 `.wf-panel-shell` 让位，下游面板不再需要避让底栏，改为 `safeBottomPx = 24`。
  - 新期望证据：`calls[0].y` 更新为 `-6` 与 `-34`；在隔离工作树跑 `node --test plugins/plugins/omnimux-workflow/src/canvas/editor/utils/planToolViewportPan.test.mjs` 全绿，且在隔离开发版浏览器实测中 6 个底部配置面板打开时底栏均为 `visibility: hidden`、`pointer-events: none`。
- `plugins/plugins/omnimux-workflow/src/canvas/editor/utils/planToolViewportPan.test.mjs` :: `workbench-theme.css yields .wf-canvas-toolbar below active inline tools without affecting comfy fullscreen`
  - 原断言：仅校验内联工具 5 个 `data-*` 属性触发 `.wf-canvas-toolbar` 让位，用例标题未包含 `.wf-panel-shell` 与底栏菜单守卫。
  - 必须改的理由：#1871 扩展让位规则覆盖 `.wf-panel-shell` 并新增底栏弹出菜单排除守卫，同步扩展断言并更新用例名为 `workbench-theme.css yields .wf-canvas-toolbar below active inline tools and .wf-panel-shell while keeping dock menus visible`。
  - 新期望证据：原有用例对基础 `z-index: 20`、全部 5 个内联属性、`comfy-fullscreen` 排除及 `prefers-reduced-motion` 的断言全部保留并收紧为逐规则校验，新增 `.wf-panel-shell` 与 `:not(:has(.wf-canvas-toolbar .wf-node-menu--dock, .wf-canvas-toolbar__mode-menu, .wf-canvas-toolbar .wf-template-panel))` 断言；撤回后该用例失败，恢复后 18/18 通过。

## 回归验证

### 底部配置面板被画布底栏遮挡

- 输入范围：标准与全部已注册底部 `ConfigPanelShell`（含第一批与第二批工具面板），覆盖常驻底栏态、打开快捷键 `N` 添加节点菜单与指针模式菜单态、全屏 Comfy 排除态及 `prefers-reduced-motion: reduce`。
- 性质：打开任意 `.wf-panel-shell` 时，`.react-flow` 提升至 `z-index: 15` 且 `.wf-canvas-toolbar` 降为 `z-index: 5`、`opacity: 0`、`pointer-events: none`、`visibility: hidden`；打开底栏自有菜单时底栏保持可见可点；关闭面板后底栏恢复可见可点。
- 属性用例：`plugins/plugins/omnimux-workflow/src/canvas/editor/utils/planToolViewportPan.test.mjs`
- 撤回后失败：在隔离目录还原 `workbench-theme.css` 与 `runToolViewportPan.ts` 至 `origin/main` 后运行 `node --test plugins/plugins/omnimux-workflow/src/canvas/editor/utils/planToolViewportPan.test.mjs`，返回码 1（12/17 通过、5/17 失败）；`panViewportForTool handles containerRect offset, zoom != 1, normal-flow video bar, downstream panel, and missing nodeEl` 报 `actual: -74, expected: -6`，且 `workbench-theme.css yields .wf-canvas-toolbar below active inline tools and .wf-panel-shell while keeping dock menus visible` 因缺少 `.wf-panel-shell` 与底栏菜单守卫失败。
- 恢复后通过：恢复改动并补全 `.wf-template-panel` 守卫与逐规则校验后，运行 `node --test src/canvas/editor/utils/planToolViewportPan.test.mjs` 及全部 11 个相关测试套件共 54/54 通过（其中 `planToolViewportPan.test.mjs` 18/18），退出码为 0。

### 底部配置面板默认掉出可视区

- 输入范围：竖屏 720×1280 / 1080×1920 高视频节点配合高 529px–702px 底部配置面板、无 `measured.height` / `data.nodeHeight` 的新建草稿节点、异步增高镜头列表及背景音乐音量行，以及默认 `preferBottomVisible: false` 的内联工具。
- 性质：开启 `preferBottomVisible` 且 `bottomAllowance <= availH` 时对齐 `safeBottomEdge` 保留完整底部面板与提交按钮；无显式尺寸草稿节点从 `nodeRect / viewport.zoom` 还原真实高度；`MaterialNode` 仅在 `[showConfigPanel, id, handleRevealNodeForTool]` 变化时通过双 `rAF` 触发自动平移，并挂载受拖拽/主按键守卫保护且经 `rAF` 延迟的 `ResizeObserver`（增高 > 24px 时重新对齐）。
- 属性用例：`plugins/plugins/omnimux-workflow/src/canvas/editor/utils/planToolViewportPan.test.mjs`
- 撤回后失败：在隔离目录还原 `planToolViewportPan.ts`、`runToolViewportPan.ts`、`MaterialNode/index.tsx` 至 `origin/main` 后运行同一测试命令，`planToolViewportPan: preferBottomVisible keeps tall portrait node ConfigPanel footer inside viewport` 报 `actual: false, expected: true`，`panViewportForTool derives draft node height from DOM rect when measured/nodeHeight are absent` 因回退 350px 高度失败，`MaterialNode wires centralized showConfigPanel auto-pan and rAF-deferred ResizeObserver` 因缺少集中式自动平移失败。
- 恢复后通过：恢复改动并补充零轴尺寸守卫与拖拽后补对齐后，运行 `node --test src/canvas/editor/utils/planToolViewportPan.test.mjs` 及全部 11 个相关测试套件共 54/54 通过（其中 `planToolViewportPan.test.mjs` 18/18），退出码为 0。

- **兄弟路径排查**：`.wf-panel-shell` 为全部 C 类与标准底部配置面板的唯一挂载外壳；内联工具保持既有 `carrier: 'inline'` 与 `preferBottomVisible: false` 顶边优先行为；底栏弹出菜单与模板面板打开时通过 `:not(:has(.wf-canvas-toolbar .wf-node-menu--dock, .wf-canvas-toolbar__mode-menu, .wf-canvas-toolbar .wf-template-panel))` 保持可见可用；`--comfy-fullscreen` 保持原规则排除。
