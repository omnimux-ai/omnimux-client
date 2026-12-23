# 规格：修复剪辑分屏预览控制栏裁切、44px 按钮偏位与章节标记重叠

## 假设

1. 桌面宽窗（`> 1100px`）下右侧分屏剪辑面板宽度 `< 960px` 时，`useCompactEditorPane` 会添加 `.editor-compact` 类；但 `reference-workspace.css` 中恢复单行 flex 的 `@media (max-width: 1100px)` 只检测整窗宽度而非容器宽度，因此分屏时未命中。后加载的 `editor-responsive.css` 将 `[data-preview-transport]` 切为双行 Grid 却未解除 `height: 48px` 限制，导致静音与全屏按钮落在第二行被外层 `overflow-hidden` 裁切；同一原因让 `[data-preview-timecode] input` 保持 `16px` 字号却被压至 `width: 90px`，末尾两帧不可见。将分屏响应阈值改为 `@container clip-stage` 并放宽双行高度、按 `calc(11ch + 0.6em)` 给足时间码宽度后，宽窗分屏与窄屏下均可完整显示并点击。
2. `editor-responsive.css` 无条件对 `.editor-compact button` 施加 `min-width: 44px; min-height: 44px`，不仅在非触屏桌面分屏中撑爆顶栏操作按钮、时间线工具栏按钮（溢出 `40px` 容器）与轨道徽章（`<button>` 44px 与 `<span>` 不齐），还将 `TransitionHandle` 设计的 `18×18px` 转场 `+` 按钮撑成 `44×44px`，而 `marginLeft: -9px` 硬编码偏移仍按 `18px` 计算，导致 `+` 向右偏位 13px 遮挡后段素材标题。将 `44px` 最小触控尺寸收敛到 `@media (hover: none) and (pointer: coarse)` 并排除微小徽章/转场按钮/标记删除按钮，同时把 `TransitionHandle` 改为外层 `-translate-x-1/2` 动态居中后，桌面分屏尺寸对齐且转场 `+` 在任意按钮尺寸下均严格居中于切点。
3. `MarkerIndicator` 在轨道区内将标签居中挂于 `left: x` 且固定在 `top-1` 单行渲染，导致 `t = 0` 处标记左半被裁、相邻长标签互相叠压并完全盖住首轨片段标题。引入独立吸顶标记带（位于标尺下方、轨道滚动区上方）与确定性多行贪心防重叠排布（`computeMarkerLabelLayouts`），轨道区内仅保留 `pointer-events-none` 的纵向对齐参考线与范围高亮带，可同时消除左裁、两两重叠与首轨标题遮挡。

## 证伪方式

在独立工作树构建 `omnimux-clip` 后运行新增的纯函数属性测试 `compact-layout-markers.test.js`、基于真实打包 CSS 注射链的 Chromium DOM 几何 E2E `compact-layout-markers.e2e.test.js` 以及既有 CSS 隔离与回归套件：

- 若在 `1600px` 桌面窗口宽度下的 `760px`（暗/亮双主题）或 `480px` 分屏容器中，静音/全屏按钮底边溢出 `[data-preview-transport]` 或右边界溢出预览区，或时间码输入框 `scrollWidth > clientWidth + 1`，则假设 1 被证伪。
- 若非触屏桌面分屏下顶栏操作按钮高度 `> 32px`、时间线工具栏按钮溢出工具栏底边、轨道 `<button>` 与 `<span>` 徽章高度差 `> 2px`，或转场 `+` 按钮中心 X 与切点偏差 `> 1px`（含模拟 `44px` 触控尺寸），则假设 2 被证伪。
- 若任意测试输入（空数组、`t = 0`、密集长中文标签、同时间戳碰撞或固定种子随机 30 组样本）下存在 `left < 0`、同行相邻标签 `a.left + a.width > b.left`、或真实 DOM 中标记胶囊越界左裁/两两相交/遮挡首轨片段顶部，则假设 3 被证伪。
- 针对每项缺陷分别撤回核心修复重新构建并运行同一测试时，若业务断言未按预期失败或恢复后未通过，则验证不充分。

## 开源对标与方案决策

- 决策级别：L2-Light
- 决策类型：ux-paradigm
- 决策边界：修复 `omnimux-clip` 在桌面宽窗分屏（`.editor-compact`）下的预览控制栏裁切与时间码截断、全局 44px 按钮偏位、以及时间线章节标记重叠与遮挡首轨标题三项问题，不改变工程数据结构、工具契约、轨道排序或既有轨道头隐藏轨道名约定。

### 对标 1：本仓 omnimux-clip 既有容器查询与触控隔离模式

- 来源：omnimux-ai/omnimux-client
- 固定版本：d1d28d580
- 证据引用：plugins/plugins/omnimux-clip/src/client/openreel/web/components/editor/reference-workspace.css、plugins/plugins/omnimux-clip/src/client/theme/media-gallery-card.css:152
- 证据等级：source-read
- 借鉴点：沿用本仓已在 `reference-workspace.css`（`@container clip-stage`、`@container preview-controls`）和 `media-gallery-card.css:152`（`@media (hover: none) and (pointer: coarse)`）落地的响应式容器查询与触控媒体隔离模式，使分屏行为由面板真实宽度而非整窗宽度决定。
- 不采用及原因：不把 `useCompactEditorPane` 改成仅触屏触发（会破坏分屏下三栏折叠与单栏编辑切换），也不修改 `editor-responsive.css:68-75` 的 `44px` 标尺与入出点高度（与 `Timeline.tsx` 中表头高度计算耦合）。
- 反面样本或已知限制：当前 `reference-workspace.css` 与 `editor-responsive.css` 中同时存在 `@media (max-width: 1100px)` 与不同优先级的选择器，直接叠加 `!important` 会加剧后续维护时的覆盖冲突。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（基于现状最小改动）：保留 `@media (max-width: 1100px)` 与全局 44px，仅加局部 `!important` 覆盖按钮高度与标记 `z-index` | 改动行数最少 | 宽窗分屏仍无法触发单行控制栏规则；新加微小按钮仍会被 44px 误伤；单行标记依然左裁与相互覆盖 | `1600px` 宽窗打开 `760px` 分屏或连续添加 3 个长标题标记时问题全部重现 | 放弃 |
| 方案 B（推荐方案）：分屏控制栏改用 `@container clip-stage` / `@container preview-controls` 并对齐优先级；44px 限定触控媒体查询并排除微小控件，`TransitionHandle` 改为 `-translate-x-1/2` 居中；章节标记移入独立吸顶标记带并做确定性多行防重叠排布 | 从根因同时解决分屏裁切、时间码截断、桌面按钮撑爆、转场偏位与标记遮挡；轨道点击与拖拽坐标完全不受影响 | 标记带在存在标记时会额外占用 `24px`–`64px` 纵向空间；极密集同点标记在超过 `maxRows = 3` 时折叠为仅旗标图标（悬停显示全文） | 若标记数量超过视口高度或极端缩放 `< 10 px/s`，需依赖紧凑图标模式与悬停提示阅读全文 | 采用 |

### 证伪条件与最小验证

- 推翻条件：任一新增属性测试或 Chromium DOM 几何 E2E 在修复后失败，或既有的 `openreel-css-bundle.test.js`、`simple-mode.e2e.test.js`、`track-header-controls.e2e.test.js` 出现回归。
- 最小实验：先在工作树外忽略路径构建高保真 HTML 演示并实看亮/暗主题与 `760px`/`480px`/`390px` 布局；再落地 6 个源码文件，跑 `omnimux-clip` 构建、单测、Chromium E2E 及撤回/恢复双向验证。
- 原创与许可证声明：全部改动为本仓原创修复，未复制第三方代码或视觉资产；复用本仓已包含的 `Flag` 图标与既有语义 CSS 变量。

## 回归验证

### 预览控制栏静音与全屏按钮裁切及时间码截断

- 输入范围：桌面 `1600px` 宽窗下挂载 `760px`（暗/亮双主题）与 `480px` 分屏 `.openreel-studio-root .editor-shell.editor-compact` 容器，时间码值为 `"00:00:00:00"`，包含播放、静音与全屏按钮。
- 性质：`[data-preview-tools]` 内静音与全屏按钮尺寸均 `>= 24px` 且完全位于控制栏与预览区边界内；时间码输入框 `scrollWidth <= clientWidth + 1` 不截断末两位帧数。
- 属性用例：`plugins/plugins/omnimux-clip/src/client/compact-layout-markers.e2e.test.js`
- 撤回后失败：在工作树临时撤回 `reference-workspace.css`（改回 `@media (max-width: 1100px)`）与 `editor-responsive.css`（改回双行 grid、`width: 90px`）后重编并运行 `node --test src/client/compact-layout-markers.e2e.test.js`，退出码 1：`AssertionError [ERR_ASSERTION]: dark760 timecode truncated: scrollWidth=109, clientWidth=90`。
- 恢复后通过：恢复修复并重编后运行同一命令，退出码 0（`dark760`、`light760` 与 `dark480` 下静音/全屏按钮与时间码全部通过）。

### 桌面分屏 44px 按钮撑爆与转场加号偏位

- 输入范围：非触屏桌面 `1600px` 宽窗下 `760px` 分屏容器内的顶栏操作按钮（`.workspace-export` / `.omnimux-clip-ai-edit`）、`40px` 高时间线工具栏按钮、轨道徽章（`<button>` 与 `<span>`）及转场切点 `[data-timeline-transition]`（含正常 `18px` 与模拟触屏 `44px` 两种宽度）。
- 性质：顶栏按钮高度 `<= 32px`；工具栏按钮底边不超出工具栏；轨道 `<button>` 与 `<span>` 徽章高度差 `<= 2px` 且 `<= 28px`；转场按钮在任意宽度下中心 X 与切点偏差 `<= 1px`。
- 属性用例：`plugins/plugins/omnimux-clip/src/client/compact-layout-markers.e2e.test.js`
- 撤回后失败：临时撤回 `editor-responsive.css` 全局 44px 排除规则后重编运行 `node --test src/client/compact-layout-markers.e2e.test.js`，退出码 1：`AssertionError [ERR_ASSERTION]: dark760 export button bloated: 44`；单独撤回 `TransitionHandle.tsx`（去掉 `-translate-x-1/2` 并恢复 `marginLeft: -(BADGE_SIZE / 2)`）运行同一 E2E，退出码 1：`AssertionError [ERR_ASSERTION]: 44px touch txBtn center off cut: 120.734375 vs 107.744`（偏右 +13px）。
- 恢复后通过：恢复修复并重编后运行同一命令，退出码 0（顶栏、工具栏、轨道徽章高度与转场中心偏差均满足断言）。

### 时间线章节标记重叠与首轨标题遮挡

- 输入范围：空标记、单点 `t = 0`、3 个密集长中文标签样本（`0s`、`2.7s`、`3.367s` 跨 `10 / 20 / 32 / 60 / 120 px/s`）、完全同时间戳碰撞样本及固定种子（`20261223`）随机生成的 30 组密集标记样本。
- 性质：所有标记 `placement.left >= 0`，同行相邻标签满足 `a.left + a.width <= b.left`（零重叠），空标记时 `rowCount === 0 && stripHeight === 0`；真实 DOM 中 `pill.left >= strip.left`、胶囊两两零相交且 `pill.bottom <= firstTrackClip.top`。
- 属性用例：`plugins/plugins/omnimux-clip/src/client/compact-layout-markers.test.js`
- 撤回后失败：临时撤回 `marker-layout.ts` 行内宽度钳制并运行 `node --test src/client/compact-layout-markers.test.js`，退出码 1：`AssertionError [ERR_ASSERTION]: row 0 overlap between same-0 [48, 122] and same-3 [48, 122]`；单独撤回 `Timeline.tsx` 吸顶标记带并运行 `node --test src/client/compact-layout-markers.e2e.test.js`，退出码 1：`AssertionError [ERR_ASSERTION]: dark760 marker m1 clipped left: 35.65625 < 108`。
- 恢复后通过：恢复修复并重编后同时运行 `node --test src/client/compact-layout-markers.test.js src/client/compact-layout-markers.e2e.test.js`，退出码 0（纯函数属性用例与 Chromium DOM 几何 E2E 全部通过；4 个以上完全同时间戳标记折叠后，标尺旗标与 Markers 面板仍保留访问入口，标尺旗标在同一点自然重合）。
