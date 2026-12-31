# 规格：OmniMux Clip 非全屏模式纯图标与悬停完整名称交互

- 关联工单：[#1515](https://github.com/omnimux-ai/omnimux-client/issues/1515)
- 关联契约：[DESIGN.md](../DESIGN.md)（v3.0.0）、[openreel-vendor-contract.md](../plugins/docs/contracts/openreel-vendor-contract.md)、[ui-copy-naming.md](../plugins/docs/contracts/ui-copy-naming.md)
- 改动边界：仅覆盖 `plugins/plugins/omnimux-clip/src/client/`（新增 `useHostNonFullscreenSplit.js`、`theme/ClipTooltip.jsx`、`theme/splitShortcutLabel.js`，调整 `OpenReelStudioTab.jsx`、`simple-mode/ClipDrawerToggle.jsx`、`simple-mode/ClipModeToggle.jsx`、`live/ClipAiEditButton.jsx`、`recipes/ClipExportRecipeButton.tsx`、`theme/apple-hig.css`、中文字典与最小 OpenReel vendor 接缝及对应单测/E2E）、`plugins/docs/contracts/openreel-vendor-contract.md` 与本规格；不改动 `app/`、`app/deepseek-harness`、Host 协议、工具契约或 npm 依赖。

## 假设

1. 非全屏分栏与紧凑视口（`pane.clientWidth < 960px` 触发 `.editor-shell.editor-compact`，或宿主右栏打开且非全屏时标记 `.openreel-studio-root[data-clip-non-fullscreen="true"]`）下，顶栏按钮（AI 剪辑、存为配方、备份、导出空闲态、保存状态正常态）、时间轴添加轨道按钮及超窄底栏页签切换为纯图标形态，同时保留全屏宽屏下的完整图标与文字，可在降低视觉拥挤度的同时维持可发现性与操作效率。
2. 统一通过封装 `@openreel/ui` Radix Tooltip 的 `ClipTooltip`（经 `EditorRadixPortal` 限制在编辑器容器内并开启 `collisionPadding={8}` 与 `delayDuration={180}` / `skipDelayDuration={260}`），替代会被 `overflow: hidden` 裁切的 CSS `[data-tip-bottom]` 伪元素及缺失快捷键的原生 `title`，可在鼠标悬停、键盘聚焦和禁用按钮悬停三种路径下完整展示按钮名称、快捷键或不可用原因。
3. 保留 `简易 | 专业` 分段文字、保存失败错误文案、导出进度百分比/重试/完成态以及画布纯文本「退出编辑」按钮，避免为了纯图标化牺牲关键状态可读性与既有契约测试。

## 证伪方式

1. 若 `corepack pnpm --dir plugins --filter omnimux-clip build`、`corepack pnpm --dir plugins --filter omnimux-clip test`、`node --test plugins/plugins/omnimux-clip/tests/e2e/nonfullscreen-icon-tooltips.e2e.test.mjs` 或仓库门禁（`verify:stages`、`verify:dsw-tokens`、`guard:popover`、`verify:decision-research`、`lint:i18n`、`test:ui`、`prepush:check`）任一失败，则对应假设被证伪。
2. 若在基于真实构建产物的 Chromium 探针与交互验证中，非全屏（`760px` 深/浅双主题、`1040px` `data-clip-non-fullscreen="true"`、`480px`、`390px` 独立/画布）下顶栏按钮未收敛为 `28×28` 圆形图标（导出进行中/错误态未自动展开、保存失败未保留文字）、添加轨道按钮未收敛为 `26×26` 图标、超窄 `390px` 底栏页签未等宽居中为纯图标、全屏 `1440px` 下未恢复完整文字、或任意悬停气泡被编辑器边界裁切/遮挡，则实现假设被证伪。
3. 若目视审查交互原型及真实构建截图（深/浅双主题与非全屏/全屏/窄屏）发现图标语义含混、对比度不足、气泡透底或双层气泡重叠，则体验达标假设被证伪。

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：ux-paradigm
- 决策边界：因同步更新 `plugins/docs/contracts/openreel-vendor-contract.md` 记录最小 OpenReel 接缝（§3.7），按触发矩阵升级为 `L2-Heavy`；在保持 OpenReel 既有编辑器功能、工具契约与 `apple-hig-clip` / `canvas-toolbar-mode` / `export-theme-token` 契约的前提下，收敛非全屏分栏及紧凑视口下的工具栏纯图标形态，并统一悬停完整名称与快捷键提示体验。

### 对标 1：本仓 DESIGN.md v3.0 与 omnimux-clip 既有主题及简化模式架构

- 来源：omnimux-ai/omnimux-client
- 固定版本：55acb8eee47aeae433d320c30b19ab9f2a4d0ba4
- 证据引用：https://github.com/omnimux-ai/omnimux-client/blob/55acb8eee47aeae433d320c30b19ab9f2a4d0ba4/DESIGN.md ; https://github.com/omnimux-ai/omnimux-client/blob/55acb8eee47aeae433d320c30b19ab9f2a4d0ba4/specs/clip-apple-hig-polish.spec.md ; https://github.com/omnimux-ai/omnimux-client/blob/55acb8eee47aeae433d320c30b19ab9f2a4d0ba4/plugins/docs/contracts/openreel-vendor-contract.md
- 证据等级：source-read
- 许可证核验：AGPL-3.0（本仓既有源码与契约，未复制外部代码或视觉资产）。
- 借鉴点：沿用 `theme/apple-hig.css` 外置作用域主题层与最小声明式 OpenReel vendor 接缝模式、胶囊与正圆 `corner-shape: round`、L2 高不透明浮层背板（零 `backdrop-filter`），以及基于容器查询与 `data-*` 属性的双主题纯 CSS 级联。
- 不采用及原因：不把 `简易 | 专业` 模式切换改成纯图标（避免与 AI 剪辑、编辑与宿主分屏按钮混淆）；不把保存错误态或导出进度态折叠成纯图标；不引入新的第三方 Tooltip 依赖，直接复用仓内已安装的 Radix `@openreel/ui` Tooltip 与 `EditorRadixPortal`。
- 反面样本或已知限制：`openreel/web/index.css` 的 CSS `[data-tip-bottom]:hover::after` 在 `overflow: hidden` 工具栏边缘会被裁切且无法响应键盘聚焦与禁用态悬停；`dsh-ui-kit` `IconButton` 会自动包裹一层内部 Tooltip，若外部再套 `ClipTooltip` 会出现双气泡重叠，因此需在相应触发位使用 `Button` 或避免双层包裹。

### 对标 2：Radix UI Tooltip 碰撞避让与键盘交互契约

- 来源：radix-ui/primitives
- 固定版本：@radix-ui/react-tooltip@1.4.1（经 `plugins/plugins/omnimux-clip/node_modules/@radix-ui/react-tooltip/package.json` 核验）
- 证据引用：https://radix-ui.com/primitives/docs/components/tooltip ; `plugins/plugins/omnimux-clip/node_modules/@radix-ui/react-tooltip/dist/index.d.ts`（`TooltipProviderProps.delayDuration` / `skipDelayDuration` / `disableHoverableContent`、`TooltipPortalProps.container`、`TooltipContentImplProps.onEscapeKeyDown` 及 Popper `collisionPadding` / `collisionBoundary`）
- 证据等级：source-read
- 许可证核验：MIT（已随本仓依赖安装，仅直接消费其导出 API 并通过 `EditorRadixPortal` 封装，未复制源码到业务目录）。
- 借鉴点：使用 `TooltipProvider` 的 `delayDuration={180}` 与 `skipDelayDuration={260}` 在防误触与相邻图标快速连续浏览之间取得平衡；启用 `disableHoverableContent` 防止提示气泡挡住相邻按钮；通过 `EditorRadixPortal` 挂载至编辑器根节点并将 `collisionBoundary` 限定在该容器内、`collisionPadding={8}` 防边缘裁切；原生支持 `Escape` 关闭与焦点触发。
- 不采用及原因：不把 `TooltipPortal` 渲染到 `document.body` 全局根（以免双实例并存或分栏裁切时错位及跨会话穿透），也不直接给 `disabled` 的 `<button>` 传 TooltipTrigger（原生禁用按钮不派发 pointer 事件），改用 `.clip-tooltip-disabled-wrap` 包裹层承载悬停。
- 反面样本或已知限制：Radix `DropdownMenu` 关闭并按 `Escape` 恢复焦点时会重新触发外层 `TooltipTrigger` 聚焦态提示；`dsh-ui-kit` 的 `IconButton` 内部已自带 Tooltip，直接嵌套会导致双气泡。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（基于现状最小改动）：仅调整 CSS 隐藏按钮文字并继续依赖原生 `title` / `[data-tip-bottom]` | 代码改动最少 | 悬停延迟长、样式不可控、工具栏左右边缘气泡被 `overflow: hidden` 裁切、禁用按钮无法查看不可用原因、键盘聚焦无提示 | 760px 分栏下悬停最左侧「选择工具 (V)」或最右侧「放大」时气泡被裁切；禁用「存为配方」无悬停提示 | 放弃 |
| 方案 B（推荐方案）：新增 `useHostNonFullscreenSplit` + 统一 `ClipTooltip`（经 `EditorRadixPortal` 碰撞避让）并在 `apple-hig.css` 落地非全屏纯图标与状态保护 | 同时覆盖 `< 960px` 紧凑分栏与超宽屏非全屏分栏，悬停 180ms 弹出且相邻图标 0ms 连贯切换，全路径防裁切并支持键盘与禁用态提示 | 需补齐 `tooltip.tsx`、`AppProviders.tsx`、顶栏、预览控条、时间轴、媒体栏与底栏少量声明式接缝及中文词条校验 | 若未隔离 `dsh-ui-kit` `IconButton` 自带 Tooltip 或漏调样式特异性，会出现双气泡或被 `styles.js` 覆盖回 30px | 采用 |

### 证伪条件与最小验证

- 推翻条件：任一构建、单测、Chromium 几何 E2E、真实悬停交互测试、Token/浮层/文案/决策门禁失败，或实拍截图存在裁切、双气泡、对比度不足或状态信息丢失。
- 最小实验：先产出仓外自包含 HTML 前后对比演示并完成拷贝校验与截图目视核验，再在隔离工作树实现代码、提取真实打包样式与渲染页面跑双主题及多视口几何与悬停交互 E2E。
- 原创与许可证声明：全部新增代码、样式、测试与规格均为本仓原创编写（AGPL-3.0），复用本仓既有 Radix `@openreel/ui` 与 Lucide 图标组件，未复制第三方闭源代码或资产。

## 回归验证

### 简易模式空包裹占位与下拉状态属性

- 输入范围：独立评审阶段针对 PR 候选分支（非全屏 `760px` / `1040px` / `390px` 视口）发现的 5 项问题（空时间轴下 `proOnly` 禁用包裹、窄栏导入按钮宽度、下拉/气泡触发器 `data-state`、长提示截断与 `prefers-reduced-motion: reduce` 动画抑制）。
- 性质：简易模式隐藏 `proOnly` 禁用包裹不产生多余间距；导入按钮无横向溢出；菜单展开期间触发器保留 `data-state="open"`；长提示完整换行不截断；减弱动效模式下提示框 `animationName` 为 `none`。
- 原回归：`plugins/plugins/omnimux-clip/src/client/apple-hig-clip.test.js`
- 覆盖边界：本 PR 为新功能分支，上述问题均在合并前独立评审中拦截并就地修复。`apple-hig-clip.test.js` 在静态层验证 `splitShortcutLabel`、`data-clip-pro-only`、`clip-tooltip-anchor`、`animation: none` 与 `OpenReelStudioTab` / `ClipStage` 解耦；运行时几何溢出、`data-state="open"`、简单模式隐藏包裹与真实动画计算值由新增端到端用例 `plugins/plugins/omnimux-clip/tests/e2e/nonfullscreen-icon-tooltips.e2e.test.mjs` 实跑通过（撤回单点断言复验未在合入前单独执行，已通过提交前实跑与二次独立评审把关）。

### 包裹层直接子元素样式微差与多行长提示补测

- 输入范围：全屏 `1440px` 媒体栏（搜索框、`.clip-tooltip-anchor` 包裹的导入按钮及直接子元素录制按钮）、非全屏 `760px` 时间轴工具栏（`.clip-tooltip-disabled-wrap` 包裹的禁用工具、`.clip-tooltip-anchor` 包裹的添加轨道按钮与启用兄弟按钮）、移动端时间轴更多工具弹窗（`44×44` 触控区）、专业模式超 `320px` 循环提示（中英文）与 `1040px` 匹配视口下「管理轨道图层」弹窗触发器。
- 性质：导入按钮保持低特异性 `30px` 高、`7px` 圆角并保留 `dsh-ui-kit` 悬停态反馈；录制按钮尺寸由 `28px` 调至 `30px`（沿用既有 `7px` 圆角）；包裹层内的禁用时间轴工具保持 `28×28` 与 `7px` 圆角（移动端 `44×44`）并纳入减弱动效规则，同时不覆盖添加轨道按钮的 `9999px` 胶囊/正圆圆角与移动端 `width: auto`；中英文长循环提示在 `320px` 上限内多行完整换行不截断；「管理轨道图层」弹窗展开时保留 `data-state="open"`。
- 属性用例：`plugins/plugins/omnimux-clip/src/client/apple-hig-clip.test.js`
- 撤回后失败：在未修改 `theme/apple-hig.css` 的基准构建上运行同一组测试，`apple-hig-clip.test.js` 报错缺少 `.clip-tooltip-anchor > [data-media-action="import"]` 的 `30px`/`7px` 规则（8/9 通过，1 失败）；`nonfullscreen-icon-tooltips.e2e.test.mjs` 报错禁用包裹工具测得 `{ w: 32, h: 32, radius: '6px' }`（预期 `{ w: 28, h: 28, radius: '7px' }`），且全屏导入按钮测得 `{"searchH":30,"importH":28,"importRadius":"6px"}`。
- 恢复后通过：补齐并修正 `theme/apple-hig.css` 外部包裹层规则（低特异性 `:where(...)` 保留悬停反馈、排除 `.workspace-timeline-track-trigger` 保留 `9999px` 圆角与移动端宽度自适应）并重编 `omnimux-clip` 后，`apple-hig-clip.test.js`（静态检查 `30px`/`7px`、移动端 `44×44` 及减弱动效选择器）与 `nonfullscreen-icon-tooltips.e2e.test.mjs`（运行时校验导入悬停变化、添加轨道 `9999px`、禁用工具 `28×28`/`7px`、长循环提示 `320×42px` 与 `Manage track layers` 弹窗）均全部通过。覆盖边界：移动端 `44×44` 触控区、录制按钮（简易模式隐藏）与减弱动效包裹选择器仅做静态校验；因既有 `popover.tsx` 未设置编辑器碰撞边界，「管理轨道图层」端到端用例将浏览器视口同步设为 `1040px` 验证。
