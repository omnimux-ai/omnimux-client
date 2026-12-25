# 画布模型参数配置面板布局优化（Apple HIG + DESIGN.md v3.0）

- Issue：[#1215](https://github.com/omnimux-ai/omnimux-client/issues/1215)
- 目标：在 `plugins/plugins/omnimux-workflow` 中统一优化画布节点图像与视频参数配置浮层（`ImageParamPopover`、`VideoParamPopover` 与共享 `cfg/` 原语），将面板收敛为 `396px` 竖向紧凑布局，修复多比例单行挤压与缺失线框几何，按选项基数自适应切换分段胶囊与对称网格选择块，并中文化已知英文 `quality` 档位展示文案。
- 关联契约：[DESIGN.md](../DESIGN.md)、[ui-copy-naming.md](../plugins/docs/contracts/ui-copy-naming.md)
- 交互演示：[model-config-popover-demo.html](../ui-demo/model-config-popover-demo.html)

## 假设

1. 将浮层设计宽度由 `500px` 收敛为 `396px`（`max-width: calc(100vw - 24px)`），并将画幅比例容器由单行等分 Flex 改为 5 列多行网格（`repeat(5, minmax(0, 1fr))`，`60px` 卡片高，`12px` `tabular-nums` 标签，`< 360px` 回退为 4 列），可消除 11 个比例项下「自适应」截断成 `自...` 的缺陷，同时维持清晰的竖向呼吸节奏。
2. 在 `aspectRatioGeometry.ts` 补齐 `5:4`、`4:5`、`2:1`、`1:2`、`9:21` 显式预设并增加正数 `W:H` 动态解析与比例钳制（保留原有预设数值不变，非比例字符串仍回退 `16:9`），可消除 `4:5` 竖图等未登记比例误渲染成 `16:9` 横屏框的问题。
3. 短标签且 2 至 4 项的参数保持 Apple 风格内凹轨道分段控件（`CfgSegment`，`corner-shape: round`），基数 `>= 5`、存在长标签或单行溢出时自动升级为对称多行 `CfgChoiceTile`（2 项 2 列、3 项 3 列、4 项 2×2、5 项及以上 3 列），并在 `role="radiogroup"` 全组件补齐方向键 / Home / End 键盘导航。
4. 通过 `formatImageQualityLabel` 将已知原始英文 `quality` 枚举映射为简短中文（`auto` → `自动`、`low` → `低`、`medium` → `中`、`standard` → `标准`、`high` → `高`、`hd` → 浮层 `高清` / 摘要 `高`、`xhigh` 与 `ultra` → `超高`、`max` → `极致`），同时保留自定义非原始模型标签、未知值原样透传及底层写入/提交原始值不变。
5. 浮层表面继续遵循 `DESIGN.md` v3.0 L2 高可读不透明背板（零 `backdrop-filter`、零裸色 Hex/rgba 字面量），浅色模式使用 `--dsw-alias-bg-module-platform` 与深色模式使用 `--dsw-alias-bg-layer-2` / `--dsw-alias-bg-base` 拉开轨道及未选中卡片层次，选中态统一消费 `--omnimux-accent-*`（回退 `--dsw-alias-brand-primary`）。

## 证伪方式

1. 若 `corepack pnpm --dir plugins run build:all`、`corepack pnpm --dir plugins --filter omnimux-workflow typecheck` 或 `corepack pnpm --dir plugins --filter omnimux-workflow test`（含新增 `config-panel-popover-layout.e2e.test.mjs` 及更新后的 `viewportPositioner.test.mjs`、`aspectRatioGeometry.test.mjs`、`imageParamAdapter.test.mjs`、`VideoParamPopover.test.mjs`、`AspectCardGrid.test.mjs`、`imageParamsIntegration.test.mjs`、`image-reference-mode.e2e.test.mjs`）任一失败或存在未分类 skip，则结构或回归假设不成立。
2. 若 `guard:popover`、`verify:dsw-tokens`、`verify:stages`、`bundle-lock.mjs`、`workspace-check.mjs --check`、`verify-test-standard-declarations.mjs` 或 `prepush:check --strict-research` 任一失败，则设计系统或仓内门禁假设不成立。
3. 若 `ui-demo/model-config-popover-demo.html` 或 worktree 真实编译渲染页面在亮/暗双主题、`1440x900` 与 `390x844` 视口出现「自适应」截断、`4:5` 线框方向错误、横向溢出、对比度 `< 4.5:1` 或白叠白分层失效，则视觉与交互假设不成立。

## 开源对标与方案决策

- 决策级别：L2-Light
- 决策类型：ux-paradigm
- 决策边界：本次仅调整 `plugins/plugins/omnimux-workflow` 画布节点参数配置浮层（`cfg/`、`imageParams/`、`videoParams/SegmentControls.tsx`、`src/canvas/theme/components.css`）及对应测试、交互演示与规格文档；不改动 `omnimux-viewer`、`dsh-ui-kit`、后端/网关契约或新增不存在的模型参数（如 `background`）。

### 对标 1：omnimux-client 现网基线

- 来源：omnimux-ai/omnimux-client
- 固定版本：4289d3faa
- 证据引用：https://github.com/omnimux-ai/omnimux-client/blob/4289d3faa/plugins/plugins/omnimux-workflow/src/canvas/editor/components/MaterialNode/ConfigPanel/imageParams/ImageParamPopover.tsx ; https://github.com/omnimux-ai/omnimux-client/blob/4289d3faa/plugins/plugins/omnimux-workflow/src/canvas/editor/components/MaterialNode/ConfigPanel/videoParams/VideoParamPopover.tsx ; https://github.com/omnimux-ai/omnimux-client/blob/4289d3faa/plugins/plugins/omnimux-workflow/src/canvas/editor/components/MaterialNode/ConfigPanel/cfg/CfgAspectGrid.tsx ; https://github.com/omnimux-ai/omnimux-client/blob/4289d3faa/plugins/plugins/omnimux-workflow/src/canvas/theme/components.css ; https://github.com/omnimux-ai/omnimux-client/blob/4289d3faa/plugins/packages/dsh-ui-kit/src/tabs/Tabs.module.css
- 证据等级：source-read
- 借鉴点：复用既有 `cfg/` 统一门面架构、双选择器兼容策略（`wf-cfg-*` / `wf-video-*`）、`Tabs.module.css` 的明暗分段滑块明度阶梯及 `DESIGN.md` v3.0 连续曲率与 `--omnimux-accent-*` 强调色角色。
- 不采用及原因：现状 `500px` 浮层单行挤压 11 个画幅比例导致「自适应」截断，`quality` 6 项英文枚举挤在单条分段控件内，`aspectRatioGeometry.ts` 缺 `5:4`/`4:5`/`1:2`/`2:1`/`9:21` 导致错误回退 `16:9`，浅色下卡片与浮层同用 `bg-layer-1` 导致分层过弱，故不能原样保留。
- 反面样本或已知限制：`barControls-convergence.e2e.test.mjs` 锁定了底栏 `.wf-cfg-seg` 基础规则声明，因此浮层内 Apple 分段轨道升级需限定在 `.wf-cfg-popover .wf-cfg-seg` / `.wf-video-param-popover .wf-video-seg` 作用域内。

### 对标 2：Apple Human Interface Guidelines（Popovers / Segmented Controls）

- 来源：Apple Developer Documentation（闭源规范，仅观察交互与布局原则，未复制代码或资产）
- 固定版本：2026-12-25 核查线上文档
- 证据引用：https://developer.apple.com/design/human-interface-guidelines/popovers ; https://developer.apple.com/design/human-interface-guidelines/segmented-controls
- 证据等级：official-doc
- 借鉴点：浮层保持紧凑单列、聚焦当前参数任务；分段控件仅用于少量同级互斥短选项（2 至 4 项），以清晰轨道与抬升滑块区分当前选中；选项卡过多时拆分为规整多行网格；完整支持方向键与焦点可见环。
- 不采用及原因：本仓 `DESIGN.md` v3.0 规定 L2 Popover 禁止 `backdrop-filter` 伪毛玻璃透底并统一消费电光紫靛 `--omnimux-accent-*`（而非 macOS System Blue 或原生 Liquid Glass 模糊材质），遵循项目设计系统优先级高于 Apple 软性视觉惯例。
- 反面样本或已知限制：照搬 macOS 原生系统蓝与毛玻璃会违反 `guard-no-transparent-popover.mjs` 与 `DESIGN.md` v3.0 L2 材质约束。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（基于现状最小改动：仅修复比例网格换行与缺失线框） | 改动行数最少，无需调整面板宽度与 `viewportPositioner` 断言 | 仍保留 `500px` 松散宽度、6 项英文 `quality` 挤入分段控件、浅色白叠白分层弱及缺键盘方向键导航 | 遇到 GPT Image 6 档质量与 11 档比例时可读性与操作效率依然偏低 | 放弃 |
| 方案 B（推荐：396px 融合布局 + 5 列比例网格 + 控件自适应 + 质量中文化 + Apple 分段与双主题表面层级） | 一次解决截断、线框失真、控件拥挤、语言混杂与双主题层次问题，图像与视频共用 `cfg/` 统一升级 | 需同步更新 6 个既有测试文件中 10 条旧宽度/结构断言并补充完整声明与新 E2E 测试 | 若 `W:H` 动态解析缺少比例钳制会导致极端比例框过细不可辨，须钳制到 `[1/3, 3]` | 采用 |

### 证伪条件与最小验证

- 推翻条件：任一门禁（`guard:popover`、`verify:dsw-tokens`、`workspace-check`、`prepush:check --strict-research`）报错且无法在 `omnimux-workflow` 边界内解决，或真实浏览器渲染在亮/暗双主题下出现对比度不达标、文字截断或溢出。
- 最小实验：先通过 `ui-demo/model-config-popover-demo.html` 的 `ui-gate.mjs` 亮/暗双主题与 `1440x900` / `390x844` 渲染校验，再落地源码并通过 `build:all`、单测、E2E 与真实 Chromium 渲染复核。
- 原创与许可证声明：本规格、交互演示、全部代码改动与测试均为本仓原创实现（AGPL-3.0-only），未复制第三方源码、图标或视觉资产。

## 旧标准变更

以下既有断言因浮层设计宽度由 `500px` 调整为 `396px`、浮层壳升级为 `16px` 圆角与 `16px` 内边距、画幅网格由单行 flex 升级为 5 列多行网格（`60px` 卡片高），以及 `ImageParamPopover` 允许在 `quality` 选项 `>= 5` 时消费 `CfgChoiceTile`（生成方式选择器仍严格禁止）而需同步更新期待值，用例名称保持不变：

- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/MaterialNode/ConfigPanel/cfg/viewportPositioner.test.mjs` :: `场景 1: 正常视口居中位置 -> 上方弹出，限高 580px，bottom 坐标正确，left 对齐正确`
  - 原断言 `pos.width === 500`，随设计宽度调整为 `396`（`PANEL_WIDTH`）。
- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/MaterialNode/ConfigPanel/cfg/viewportPositioner.test.mjs` :: `场景 4: 靠视口右边缘位置 -> left 坐标向左推移，确保 left + width 不超出 viewport - VIEWPORT_PADDING`
  - 原断言按 `500px` 计算 `left = 488`，按 `396px` 调整为 `left = 592`（仍保持 `left + width === viewport.width - VIEWPORT_PADDING`）。
- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/MaterialNode/ConfigPanel/cfg/viewportPositioner.test.mjs` :: `场景 4b: 窄视口宽度夹紧 -> width = min(500, viewport-24)，left + width 不超出 viewport - 12`
  - 原断言 `resolvePanelWidth(1200) === 500`、`resolvePanelWidth(450) === 426`，按 `396px` 调整为 `396` 与 `396`（`320px` 视口仍夹紧为 `296`）。
- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/MaterialNode/ConfigPanel/videoParams/viewportPositioner.test.mjs` :: `场景 1: 正常视口居中位置 -> 上方弹出，限高 480px，bottom 坐标正确，left 对齐正确`
  - 同 `cfg/viewportPositioner.test.mjs`，宽度期待值 `500` → `396`。
- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/MaterialNode/ConfigPanel/videoParams/viewportPositioner.test.mjs` :: `场景 4: 靠视口右边缘位置 -> left 坐标向左推移，确保 left + width 不超出 viewport - VIEWPORT_PADDING`
  - 同上，按 `396px` 调整 `left = 592`。
- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/MaterialNode/ConfigPanel/videoParams/viewportPositioner.test.mjs` :: `场景 4b: 窄视口宽度夹紧 -> width = min(500, viewport-24)，left + width 不超出 viewport - 12`
  - 同上，`resolvePanelWidth(1200)` 与 `resolvePanelWidth(450)` 调整为 `396`。
- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/MaterialNode/ConfigPanel/videoParams/VideoParamPopover.test.mjs` :: `components.css 新样式块含 overflow-y:auto 与关键设计规格（32px 高度 / 胶囊圆角 999px）`
  - 浮层容器由 `border-radius: 12px; padding: 12px 16px` 升级为 `border-radius: 16px; padding: 16px`，画幅网格由单行 `display: flex` 升级为 `display: grid; grid-template-columns: repeat(5, minmax(0, 1fr))` 且卡片高由 `56px` 升级为 `60px`（`32px` 触发器 / 分段与 `8px` 时长胶囊规格保持不变）。
- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/MaterialNode/ConfigPanel/videoParams/AspectCardGrid.test.mjs` :: `CfgAspectGrid 采用 4 列网格类名与 wf-cfg-aspect-card 卡片结构`
  - `CfgAspectGrid.tsx` 注释与实现同步更新为 5 列 `repeat(5, minmax(0, 1fr))`。
- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/MaterialNode/ConfigPanel/imageParams/imageParamsIntegration.test.mjs` :: `ImageParamPopover 消费 cfg 控件族，写路径先 assertImageParamWriteKey，且不再提供生成方式选择`
  - 允许 `ImageParamPopover` 在多档 `quality` 时消费 `CfgChoiceTile`，但继续严格禁止 `生成方式`、`buildImageModeOptions`、`resolveControlKind` 与 `writeParam('operation')`。
- `plugins/plugins/omnimux-workflow/tests/e2e/image-reference-mode.e2e.test.mjs` :: `E2E: 图片参数浮层不再渲染生成方式选择器`
  - 允许 `CfgChoiceTile` 用于多档 `quality`，继续严格禁止 `wf-image-operation-mode-section`、`buildImageModeOptions` 与 `生成方式`。

## 回归验证

### 深色模式未选中规则覆盖选中态样式

- 输入范围：深色主题双重挂点（`body[data-ds-dark-theme]` 与 `html[data-theme="dark"]`）下的 `wf-cfg-aspect-card--active`、`wf-cfg-choice-tile--active` 与 `wf-cfg-duration-pill--active` 控件（含 `wf-video-*` 双选择器兄弟路径）。
- 性质：深色未选中表面规则与悬停规则均通过 `:not(...--active)` 排除选中态，选中态背景保持 `--omnimux-accent-container` 且不被 `var(--dsw-alias-bg-layer-2)` 覆盖。
- 属性用例：`plugins/plugins/omnimux-workflow/tests/e2e/config-panel-popover-layout.e2e.test.mjs`
- 撤回后失败：在 `plugins/plugins/omnimux-workflow` 目录仅撤回 `components.css` 深色未选中 `.wf-cfg-aspect-card` 规则上的 `:not(.wf-cfg-aspect-card--active):not(.wf-video-aspect-card--active)`，执行 `node --import ./test-setup.mjs --test --test-name-pattern "dark-mode unselected rules" tests/e2e/config-panel-popover-layout.e2e.test.mjs` 退出码 1，`AssertionError`: `.wf-cfg-aspect-card--active dark background must keep --omnimux-accent-container`（`actual: 'var(--dsw-alias-bg-layer-2)'`）。
- 恢复后通过：恢复该选择器排除条件后执行同一命令，1 项通过、0 项失败、0 项跳过，退出码 0。

### 二维网格方向键纵向导航斜向漂移

- 输入范围：5 列 11 项画幅网格（末行仅 1 项，含第 2 行第 1 列索引 6 按 `ArrowDown`、第 0 行第 0 列索引 0 按 `ArrowUp`、索引 10 按 `ArrowDown` 及 `Meta`/`Ctrl` 组合键）与 3 列 6 项 `CfgChoiceTile` 质量网格（索引 1 与 4 往返）。
- 性质：纵向方向键严格按列对齐移动并跳过未填满的短末行（索引 6 按 `ArrowDown` 落至第 0 行第 1 列索引 1），不斜向钳制到短行末尾；修饰键组合被忽略。
- 属性用例：`plugins/plugins/omnimux-workflow/tests/e2e/config-panel-popover-layout.e2e.test.mjs`
- 撤回后失败：在 `plugins/plugins/omnimux-workflow` 目录仅将 `radioKeyboard.ts` 中 `findNextEnabledVertical` 的短行跳过分支替换为 `const desired = Math.min(rowStart + targetCol, rowEnd);`，执行 `node --import ./test-setup.mjs --test --test-name-pattern "radiogroup 2D vertical" tests/e2e/config-panel-popover-layout.e2e.test.mjs` 退出码 1，`AssertionError` 停在索引 6 `ArrowDown` 断言（实际聚焦 `key: '21:9'` 索引 10，预期 `key: '1:1'` 索引 1）。
- 恢复后通过：恢复 `if (desired > rowEnd) { continue; }` 后执行同一命令，1 项通过、0 项失败、0 项跳过，退出码 0。
