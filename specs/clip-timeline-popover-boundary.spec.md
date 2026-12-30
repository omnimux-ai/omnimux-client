# 规格：OmniMux Clip 窄分屏下编辑器弹层边界收敛

- 关联工单：[#1515](https://github.com/omnimux-ai/omnimux-client/issues/1515)
- 关联契约：[DESIGN.md](../DESIGN.md)（v3.0.0）、[openreel-vendor-contract.md](../plugins/docs/contracts/openreel-vendor-contract.md)
- 改动边界：仅覆盖 `plugins/plugins/omnimux-clip/src/client/openreel/ui/components/popover.tsx`、`plugins/plugins/omnimux-clip/src/client/theme/apple-hig.css`、`plugins/docs/contracts/openreel-vendor-contract.md`、`plugins/plugins/omnimux-clip/src/client/apple-hig-clip.test.js`、`plugins/plugins/omnimux-clip/tests/e2e/nonfullscreen-icon-tooltips.e2e.test.mjs` 与本规格；不改动 `app/`、`app/deepseek-harness`、Host 协议、工具契约或 npm 依赖。

## 假设

1. 在宿主窗口宽于右侧编辑区（例如 `1200×800` 宿主窗口中的 `760×700` 或 `560×700` 非全屏分栏）时，`PopoverContent` 缺失 `collisionBoundary` 会让 Radix Popper 退回到宿主视口边界计算位移，导致「更多时间工具」等较宽弹层向右越出编辑区。
2. 沿用 `tooltip.tsx` 的容器边界约定（`useEditorPortalRoot()` 作为 `collisionBoundary`、`collisionPadding = 8`），并在 `theme/apple-hig.css` 中将弹层基础 `max-width` 约束在 `calc(100cqi - 24px)`、仅对 `top`/`bottom` 方向弹层叠加 `var(--radix-popover-content-available-width)` 取最小值（既尊重调用方更严格的 `collisionPadding`，又避免 `left`/`right` 侧向弹层被侧边余量压窄）、提升 `.workspace-timeline-advanced > div` 选择器权重以覆盖打包后 Tailwind `.h-12` 工具类（保留移动端 `gap: 8px` 与 `padding: 8px`），同时补齐不透明 `.bg-popover` 背板，可使窄分屏下所有工具完整可见、不透底且不越出编辑区。

## 证伪方式

1. 若 `corepack pnpm --dir plugins --filter omnimux-clip build`、`corepack pnpm --dir plugins --filter omnimux-clip test`、`nonfullscreen-icon-tooltips.e2e.test.mjs`、`apple-hig-clip.e2e.test.js`、`track-header-controls.e2e.test.js` 或仓库门禁（`verify:dsw-tokens`、`guard:popover`、`lint:i18n`、`test:ui`、`prepush:check`）任一失败，则假设被证伪。
2. 若在 `1200×800` 宿主视口内的 `760×700`（深色/浅色，含嵌套「轨道图层」弹层）或 `560×700` 编辑窗格中，「更多时间工具」弹层任意边越出窗格、发生水平/垂直裁切（如缩放滑块不可见）、或背板出现半透明透底，则假设被证伪。

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：ux-paradigm
- 决策边界：因同步更新 `plugins/docs/contracts/openreel-vendor-contract.md` 记录 `popover.tsx` 最小接缝，按触发矩阵按 `L2-Heavy` 执行；收敛编辑区弹层在窄分屏内的碰撞边界、换行高度与不透明背板，不引入新依赖。

### 对标 1：本仓 Tooltip 边界模式与容器查询规范

- 来源：omnimux-ai/omnimux-client
- 固定版本：0e0fad3e989ff8c54a063370430cd391530aea01
- 证据引用：https://github.com/omnimux-ai/omnimux-client/blob/0e0fad3e989ff8c54a063370430cd391530aea01/plugins/plugins/omnimux-clip/src/client/openreel/ui/components/tooltip.tsx ; https://github.com/omnimux-ai/omnimux-client/blob/0e0fad3e989ff8c54a063370430cd391530aea01/plugins/plugins/omnimux-clip/src/client/theme/dsw-map.css
- 证据等级：source-read
- 许可证核验：AGPL-3.0（本仓既有源码与主题规范，未复制外部代码或资产）。
- 借鉴点：复用 `tooltip.tsx` 已落地的 `EditorRadixPortal` + `useEditorPortalRoot()` + `collisionPadding={8}` 模式，以及 `dsw-map.css` 在 `.openreel-studio-root` 定义的 `container: clip-stage / inline-size` 容器查询单位（`100cqi`），并与 `apple-hig.css` 中不透明浮层背板约定对齐。
- 不采用及原因：不在 `Timeline.tsx` 单点逐个传入 `collisionBoundary`（其余编辑区弹层在分屏下仍会越界）；不开启 `backdrop-filter` 模糊层以符合 `apple-hig.css` 既有视觉约束。
- 反面样本或已知限制：打包作用域转换把 `reference-workspace.css` 包成 `:where(.openreel-studio-root)`（权重 `(0,1,1)`），而 Tailwind 工具类 `.h-12` 被编译为 `.openreel-studio-root .h-12`（权重 `(0,2,0)`），导致换行规则在原样式表中被 `.h-12` 覆盖并锁死 `48px` 高度；因此须在 `apple-hig.css` 中显式提升覆盖权重。

### 对标 2：Radix UI Popover 与 Floating UI 碰撞避让机制

- 来源：radix-ui/primitives
- 固定版本：@radix-ui/react-popover@1.3.1（底层依赖 @radix-ui/react-popper@1.4.0）
- 证据引用：plugins/plugins/omnimux-clip/node_modules/@radix-ui/react-popover/package.json（`1.3.1`，声明依赖 `@radix-ui/react-popper: 1.4.0`）; plugins/plugins/omnimux-clip/node_modules/@radix-ui/react-popover/dist/index.js（`--radix-popover-content-available-width`、`--radix-popover-content-available-height`）; `pnpm-lock.yaml` 固定的 `@radix-ui/react-popper@1.4.0`（从 `@radix-ui/react-popover` 依赖上下文解析 `dist/index.js` 中的 `detectOverflowOptions`、`altBoundary: hasExplicitBoundaries`、`shift` 与 `size` 中间件）
- 证据等级：source-read
- 许可证核验：MIT（已随本仓依赖安装，仅直接消费其导出 API，未复制源码）。
- 借鉴点：显式传入编辑器根容器作为 `collisionBoundary` 时，`@radix-ui/react-popper` 会启用 `altBoundary: true`，使 `strategy: "fixed"` 定位的 `shift` 与 `size` 中间件改为相对编辑器容器而非浏览器窗口计算碰撞与可用空间（`--radix-popover-content-available-height`）。
- 不采用及原因：不把 `PopoverPrimitive.Portal` 移出编辑器容器或改为 `strategy: "absolute"`（会破坏现有焦点隔离与滚动裁切行为），也不新增第三方定位库。
- 反面样本或已知限制：当嵌套弹层触发器位于外层弹层顶行且指定 `side="top"` 时（如「管理轨道图层」），内层弹层会锚定在按钮上方并略微覆盖外层弹层顶边；本改动通过不透明背板避免底框文字透出，未改动 `Timeline.tsx` 的锚定边。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（基于现状最小改动）：仅在 CSS 中把弹层 `max-width` 改为 `calc(100cqi - 24px)`，不修改 `popover.tsx` | 零 vendor 组件改动 | `PopoverContent` 仍按宿主 `1200px` 视口计算 `align="start"` 位移 | `760px` 分屏下 `720px` 宽弹层仍向右偏移到 `x = 1200`，右侧按钮依然越出编辑区 | 放弃 |
| 方案 B（推荐方案）：在 `popover.tsx` 默认绑定 `collisionBoundary={portal}` 与 `collisionPadding={8}`，并在 `apple-hig.css` 约束 `100cqi` 最大宽度、换行高度与不透明背板 | 一次修复覆盖所有编辑区弹层，窄分屏下不越界、不裁切换行工具、双主题背板不透底 | 需在 `openreel-vendor-contract.md` 登记 1 处最小 vendor 接缝，并跑通相邻弹层 E2E 回归 | 若外部调用方刻意传入自定义 `collisionBoundary`，组件保留 `collisionBoundary ?? (portal ?? undefined)` 优先权 | 采用 |

### 证伪条件与最小验证

- 推翻条件：任一单测、目标或相邻 E2E、静态门禁失败，或实拍截图显示越界、工具被裁切、浅色背板失效或透底。
- 最小实验：先在未修改 `popover.tsx` 与 `apple-hig.css` 的基准构建上运行静态断言与 `760px`/`560px` 端到端用例确认越界失败，再应用修复后重建、跑全量测试并目视复查 4 张实拍截图。
- 原创与许可证声明：全部改动为本仓原创编写（AGPL-3.0），直接消费本仓已安装的 MIT 协议 Radix 依赖，未复制第三方代码或视觉资产。

## 回归验证

### 窄分屏「更多时间工具」弹层越界、高度裁切与半透明透底

- 输入范围：`1200×800` 宿主视口内的 `760×700`（深色与浅色主题，含嵌套「轨道图层」弹层）和 `560×700`（深色主题）编辑区，以及编辑区弹层基础组件与主题样式。
- 性质：`PopoverContent` 默认将 `collisionBoundary` 绑至编辑器容器并转发 `collisionPadding`（默认 `8`）；基础弹层 `max-width` 受限于 `calc(100cqi - 24px)`，`top`/`bottom` 弹层额外叠加 `var(--radix-popover-content-available-width)` 取最小值（不放宽效果选择器等调用方的 `collisionPadding={16}` 限制，也不压窄 `left`/`right` 侧向弹层）；`.workspace-timeline-advanced > div` 覆盖打包后的 `.h-12` 以允许完整换行（保留移动端 `gap: 8px` 与 `padding: 8px`，无垂直裁切且尾段缩放滑块完整可见）；`.bg-popover` 在深浅双主题下呈现不透明背板（深色 `rgb(44, 44, 46)`，浅色 `rgb(255, 255, 255)`，不覆写显式 `bg-bg-1` / `bg-bg-2` / `clip-track-delete-popover` 弹层）。
- 属性用例：`plugins/plugins/omnimux-clip/src/client/apple-hig-clip.test.js`
- 撤回后失败：在未修改 `popover.tsx` 与 `theme/apple-hig.css` 的基准构建上，`apple-hig-clip.test.js` 9/10 通过、1 失败（缺少 `useEditorPortalRoot` 导入）；`nonfullscreen-icon-tooltips.e2e.test.mjs` 2/3 通过、1 失败（`morePopover 760px dark right overflows pane: {"rr":{"l":0,"r":760,"t":0,"b":700},"el":{"l":480,"r":1200,"t":305,"b":371,"w":720,"h":66,"scrollW":718,"clientW":718}}`）。首轮截图核查还捕获两处实测缺陷：打包后的 `.openreel-studio-root .h-12`（`3rem` / `48px`）将工具行锁死在 `48px`，使外层「更多时间工具」弹层实测高 `66px`（`48px` 行高 + `16px` 内边距 + `2px` 边框，隐藏缩放及尾段工具并在 `560px` 裁切「添加轨道」），且 `--dsw-specific-menu` 在未启用 `backdrop-filter` 下呈半透明（深色 `alpha 0.639`、浅色 `alpha 0.702`）导致播放键和时间码透底。
- 恢复后通过：补齐 `popover.tsx` 边界绑定与 `apple-hig.css` 分方向宽度限制（基础 `calc(100cqi - 24px)`、`top`/`bottom` 叠加 `available-width` 取最小值）、换行高度（桌面作用域限定 `gap`/`padding`）、不透明背板规则，并强化静态值锚定断言与端到端稳定态等待及 `760px` 浅色/`560px` 深色断言后，`omnimux-clip` 全量单测 `628/628` 通过，`nonfullscreen-icon-tooltips.e2e.test.mjs` `3/3` 通过（`more760`：`l:32 r:752 t:277 b:371 w:720 h:94 advScrollH:92 advClientH:92 rgb(44,44,46)`；`layers760`：`l:412 r:752 t:123 b:283.75 w:340 h:160.75 rgb(44,44,46)`；`more760Light`：`l:32 r:752 t:277 b:371 w:720 h:94 advScrollH:92 advClientH:92 rgb(255,255,255)`；`more560`：`l:16 r:552 t:277 b:371 w:536 h:94 advScrollH:92 advClientH:92 rgb(44,44,46)`），相邻回归 `apple-hig-clip.e2e.test.js` 与 `track-header-controls.e2e.test.js` `4/4` 通过。覆盖边界：其他使用 `PopoverContent` 的低频子面板（如混音器/效果面板/代理设置）与触屏移动端 `gap: 8px` 仅通过共享 `popover.tsx`、样式作用域排除与相邻 E2E 保障，未逐一打开实拍。

## 旧标准变更

- `plugins/plugins/omnimux-clip/tests/e2e/nonfullscreen-icon-tooltips.e2e.test.mjs` :: `Pro mode wraps >320px loop tooltip without truncation and opens Manage track layers popover`
  - 原断言：把宿主浏览器视口临时改为 `1040×800` 并把编辑器宽度放大到 `1040px` 规避 `popover.tsx` 缺少 `collisionBoundary` 的越界；用 `studio.locator('[aria-label="轨道图层"]').first()` 定位图层弹层、用未按文案限定的 `studio.locator('[role="tooltip"]').first()` 等待焦点恢复提示，并只检查了提示框可见与 `data-state="open"`。
  - 必须修改的理由：本改动正是为了修复 `760px` 及更窄分屏在更宽宿主窗口（`1200×800`）下弹层越出编辑区的缺陷，继续放大视口到 `1040px` 将无法验证修复生效；同时旧的 `[role="tooltip"]` 选择器缺少文案限定。
  - 新期望证据：移除 `1040px` 视口规避，保持宿主 `1200×800`、编辑区 `760×700`（深色/浅色，含嵌套「轨道图层」弹层）和 `560×700`（深色），新增编辑区四边碰撞校验、`.workspace-timeline-advanced` 垂直不裁切校验、尾段缩放滑块可见性校验、双主题不透明背板校验（深色 `rgb(44, 44, 46)`、浅色 `rgb(255, 255, 255)`）以及按 `/管理轨道图层/` 限定的 `.clip-tooltip-content` 焦点提示校验；重编后该用例 `3/3` 全通过（详细实测矩形见上节「恢复后通过」）。
