# 规格：OmniMux Clip Apple HIG 与 DESIGN.md v3.0 视觉及交互精修

- 关联契约：[DESIGN.md](../DESIGN.md)（v3.0.0）、[openreel-vendor-contract.md](../plugins/docs/contracts/openreel-vendor-contract.md)、[ui-copy-naming.md](../plugins/docs/contracts/ui-copy-naming.md)
- 改动边界：仅覆盖 `plugins/plugins/omnimux-clip/src/client/`（新增 `theme/apple-hig.css`，调整 `theme/dsw-map.css`、双入口样式加载顺序、13 处最小声明式 OpenReel vendor 接缝、`openreel/web/index.css` 双主题片段色板及新增静态与 Chromium 几何 E2E）、`plugins/docs/contracts/openreel-vendor-contract.md` 与本规格；不改动 `app/`、`app/deepseek-harness`、Host 协议、工具契约或 npm 依赖。

## 假设

1. 截图暴露的核心视觉与交互问题（底栏 4 列网格留空 25%、左上角入点/出点单行折词且英文含中点 `·`、工具栏缩放滑块被 Tailwind `important` 规则拉满整行、9 枚高饱和实心蓝标记与 2px 粗竖线抢占视觉焦点、切点常驻方框 `[+]` 遮挡片段标题、图片片段标题条硬编码视频蓝色造成蓝头紫身、顶栏多框套框与圆角不统一、播放三角几何偏左）均可在 `openreel/` 外置主题层 `src/client/theme/apple-hig.css` 配最小声明式接缝解决，无需改写工程存储、工具契约或重排编辑器核心架构。
2. 将 `theme/dsw-map.css` 中的 `--bg-1`、`--bg-2`、`--bg-elev`、`--border`、`--border-strong`、`--tl-bg`、`--track-bg` 对齐到 `DESIGN.md` v3.0 的 `--dsw-alias-card-fill`、`--dsw-alias-bg-module-platform`、`--dsw-specific-menu`、`--dsw-alias-border-l1/l2`、`--dsw-specific-sidebar-fill`，同时严格保留 `--accent`、`--accent-strong`、`--accent-fg` 为 `var(--dsw-...)` 与 `--accent-divider` 的 `color-mix` 派生，可在消除浅色模式「白叠白」的同时保持既有 `export-theme-token.test.js` 契约绿灯。
3. 将 `theme/apple-hig.css` 控制为零裸色字面量、零 `backdrop-filter`、零 `transition: all`、全选择器作用域在 `.openreel-studio-root` / `.omnimux-clip-stage` 下并包含 `@media (prefers-reduced-motion: reduce)` 与胶囊/正圆 `corner-shape: round`，既能对齐 Apple macOS 桌面工具视觉与 `DESIGN.md` v3.0 规范，也能通过 `guard:popover`、`verify:dsw-tokens` 与 `openreel-css-bundle.test.js` 门禁并在实时 WebGPU 视频回放旁避免额外 GPU 模糊开销。

## 证伪方式

1. 若 `corepack pnpm --dir plugins run build:all`、`corepack pnpm --filter omnimux-clip test`、`node --test plugins/plugins/omnimux-clip/tests/e2e/editor-dialogs.e2e.test.mjs` 或仓内门禁（`verify:dsw-tokens`、`guard:popover`、`verify:stages`、`lint:i18n`、`test:ui`、`verify:decision-research`、`doc-lint`、`verify-tracked-media`、`workspace-check`）任一失败，则对应假设被证伪。
2. 若在基于真实打包 `lib/client.js` 样式注射链的 Chromium 探针 `apple-hig-clip.e2e.test.js` 中，在 `1440px`、`760px`（深/浅双主题）或 `390px` 下出现底栏第 4 空列或横向溢出、入点/出点单行折词或溢出、缩放滑块宽度 `> 150px`、顶栏按钮高度 `> 32px` 或裁切、时间码截断、桌面精确指针下空切点转场按钮未在静息态隐藏或有转场按钮未居中于切点（误差 `> 1px`）、标记胶囊重叠或遮挡首轨片段，或播放三角形未在暂停态做光学右移，则实现假设被证伪。
3. 若目视审查前后对比 HTML 演示与真实打包渲染截图（深/浅双主题与宽/分屏/窄三视口）发现对比度不足、层次不清、元素裁切或浅色模式白叠白，则视觉达标假设被证伪。

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：ux-paradigm
- 决策边界：在保持 OpenReel 编辑器功能、工具面与既有测试契约不变的前提下，按 Apple HIG 与 `DESIGN.md` v3.0 精修 `omnimux-clip` 的顶栏、预览控条、时间轴工具栏、入出点读数、标尺刻度、章节标记带、转场浮标、轨道头徽章、片段与底栏 3 列胶囊 Dock，并同步补齐 `openreel-vendor-contract.md` 接缝清单，覆盖深/浅双主题、简易/专业双模式、独立工坊与画布 Portal 双入口以及 390px 窄屏、紧凑分屏与宽屏视口。

### 对标 1：本仓 DESIGN.md v3.0 与 omnimux-clip 外置主题架构

- 来源：omnimux-ai/omnimux-client
- 固定版本：7be4c32604bc185ed0e5179245160ba6cdcaafd4
- 证据引用：https://github.com/omnimux-ai/omnimux-client/blob/7be4c32604bc185ed0e5179245160ba6cdcaafd4/DESIGN.md ; https://github.com/omnimux-ai/omnimux-client/blob/7be4c32604bc185ed0e5179245160ba6cdcaafd4/plugins/docs/contracts/openreel-vendor-contract.md ; https://github.com/omnimux-ai/omnimux-client/blob/7be4c32604bc185ed0e5179245160ba6cdcaafd4/plugins/plugins/omnimux-clip/src/client/simple-mode/simple-mode.css
- 证据等级：source-read
- 许可证核验：AGPL-3.0（本仓既有代码与设计系统文档，未复制第三方闭源代码或视觉资产）。
- 借鉴点：沿用 `omnimux-clip` 已在 `media-gallery-card.css`、`track-header.css`、`simple-mode.css` 验证的「外置作用域样式表 + 最小声明式 vendor 接缝」模式，以及 `DESIGN.md` v3.0 的中性面层阶梯（`bg-base` / `card-fill` / `bg-module-platform`）、`corner-shape: round` 胶囊语法、光学居中微偏移与精准合成层过渡。
- 不采用及原因：不在 `theme/apple-hig.css` 内引入 `backdrop-filter` 毛玻璃或裸色 Hex/rgba 字面量（避免在视频回放旁触发多余 GPU 合成与违背 `guard:popover` / `DESIGN.md` Token 单一真源），也不把 macOS 系统蓝硬编码进剪辑器（保留 `--dsw-*` / `--omnimux-*` 宿主语义强调色）。
- 反面样本或已知限制：`tailwind.openreel.config.js` 启用了 `important: '.openreel-studio-root'`，使 Tailwind 工具类 `.w-full` 特异性高于普通 `:where(.openreel-studio-root)` 选择器；且 `openreel/web/index.css` 注入晚于 `reference-workspace.css` 并遗漏暗色 `--c-video`/`--c-text`/`--c-audio`/`--c-music`，`src/client/styles.js` 也在 `apple-hig.css` 之后声明 `.workspace-saved { display: inline-flex }`。外置覆盖与窄屏隐藏规则必须显式提高特异性并在 `openreel/web/index.css` 补齐暗色片段色板。

### 对标 2：omnimux-bots Wave 1 Apple HIG / DESIGN.md v3.0 精修基线

- 来源：omnimux-ai/omnimux-client（specs/bots-apple-hig-wave1.spec.md）
- 固定版本：7be4c32604bc185ed0e5179245160ba6cdcaafd4
- 证据引用：https://github.com/omnimux-ai/omnimux-client/blob/7be4c32604bc185ed0e5179245160ba6cdcaafd4/specs/bots-apple-hig-wave1.spec.md
- 证据等级：source-read
- 许可证核验：AGPL-3.0（本仓既有规格与实现；无第三方代码复制）。
- 借鉴点：复用同一仓内已验证合入的浅色托盘面层拆分（`--dsw-alias-card-fill` 替换「白叠白」`bg-layer-1`）、浮层菜单材质（`--dsw-specific-menu` 配回退）、正圆/胶囊显式 `corner-shape: round`、以及双主题与 `390px` 窄屏验收流程。
- 不采用及原因：不照搬 `omnimux-bots` 的侧栏右键菜单、行内重命名、排序与 `ConfirmModal` 业务组件（这些属于聊天机器人列表管理，不适用于多轨剪辑时间轴）；也不改动 `omnimux-clip` 的 Host 协议或工具契约。
- 反面样本或已知限制：直接替换旧 Token 时若未检查既有断言（如 `export-theme-token.test.js` 对 `--accent*` 和 `--accent-divider` 的约束），容易引发契约测试回归，因此必须保持强调色派生链路不变并配套真实打包 CSS 几何 E2E。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（基于现状最小改动）：仅修底栏 `repeat(3)` 与 `TimelineRange` 换行 | 改动面最小，风险极低 | 保留缩放滑块占满工具栏、实心蓝标记抢焦、常驻 18 个方框转场按钮、图片片段蓝头紫身、浅色白叠白与多框噪音 | 深/浅主题与密集多轨时间轴的视觉层级和可用性缺陷依然存在 | 放弃 |
| 方案 B（推荐方案）：外置 `theme/apple-hig.css` + `dsw-map.css` 面层校准 + 13 处最小声明式接缝与双主题色板同步 | 一次性收敛 Apple HIG 排版、圆角、渐进披露、光学居中、双主题层次与全部几何缺陷，且与上游 OpenReel 同步成本低 | 涉及多处 CSS 优先级与既有测试正则边界核对，需补齐静态与真实 Chromium 几何回归 | 若未按契约顺序注入样式或误改受守护选择器，会触发 `openreel-css-bundle` 或 `compact-layout-markers` 失败 | 采用 |

### 证伪条件与最小验证

- 推翻条件：任一新增或既有单测、Chromium DOM 几何 E2E、静态 Token/浮层/文案/文档/媒体门禁失败，或前后对比实拍截图出现对比度不足、溢出裁切或白叠白。
- 最小实验：先在仓外目录交付自包含交互 HTML 前后对比演示并用 `copy-lint.mjs` + 浏览器截图目视核验，再提取真实打包 `lib/client.js` 注入样式在 Chromium 核查深/浅双主题及 `1440px`/`760px`/`390px` 视口，并跑 `omnimux-clip` 构建、全套单测/E2E 与仓库门禁。
- 原创与许可证声明：本任务全部新增样式、接缝代码、规格与测试均为本仓原创编写（AGPL-3.0），未复制任何第三方代码、图标或视觉资产；复用本仓已包含的 Lucide 图标与语义 CSS 变量。

## 回归验证

### 窄屏 390px 双入口嵌套与已保存提示隐藏

- 输入范围：独立工坊（`.openreel-studio-root > .omnimux-clip-stage`）与画布 Portal（`.omnimux-clip-stage > .openreel-studio-root`）在 `390px` 宽度、`data-clip-ui-mode="simple"` 下的顶栏 DOM。
- 性质：两种真实 DOM 嵌套均命中窄屏隐藏规则，`.workspace-saved` 计算样式为 `none`，AI 剪辑按钮宽 `28px`（`<= 29px`）。
- 属性用例：`plugins/plugins/omnimux-clip/src/client/apple-hig-clip.e2e.test.js`
- 撤回后失败：撤回 `.openreel-studio-root .editor-shell .workspace-topbar .workspace-saved` 为 `.openreel-studio-root.omnimux-clip-stage .workspace-topbar .workspace-saved` 后运行 `corepack pnpm --filter omnimux-clip build && node --test plugins/plugins/omnimux-clip/src/client/apple-hig-clip.e2e.test.js`，退出码 1，`AssertionError [ERR_ASSERTION]: dark390 standalone must hide .workspace-saved so project title stays legible`（`actual: 'flex', expected: 'none'`）。
- 恢复后通过：恢复修复版后运行同一命令，退出码 0，独立与画布 390px 用例全部通过。

### 专业宽屏时间轴工具栏双重自动左边距

- 输入范围：`1440px` 宽屏、`data-clip-ui-mode="pro"` 与 `data-clip-ui-mode="simple"` 下的时间轴工具栏（`.workspace-timeline-summary` 与 `.workspace-timeline-zoom-group`）。
- 性质：专业宽屏下 `.workspace-timeline-summary` 与 `.workspace-timeline-zoom-group` 间距 `<= 24px`；简易宽屏下缩放组贴右边缘（`zoomRightInset <= 24px`）。
- 属性用例：`plugins/plugins/omnimux-clip/src/client/apple-hig-clip.e2e.test.js`
- 撤回后失败：撤回 `.workspace-timeline-zoom-group` 的 `margin-left: 12px` 为 `margin-left: auto` 后运行 `corepack pnpm --filter omnimux-clip build && node --test plugins/plugins/omnimux-clip/src/client/apple-hig-clip.e2e.test.js`，退出码 1，`AssertionError [ERR_ASSERTION]: pro1440 summary-to-zoom gap too large: 470.46875px`（`actual: false, expected: true`）。
- 恢复后通过：恢复修复版后运行同一命令，退出码 0，专业与简易宽屏工具栏对齐断言全部通过。

### 顶栏 AI 剪辑与存为配方按钮 28px 高度对齐

- 输入范围：`1440px`（简易/专业）、`760px`（暗/亮双主题）与 `390px`（独立/画布）共 6 组顶栏胶囊实例。
- 性质：`.omnimux-clip-ai-edit` 与 `.omnimux-clip-export-recipe` 在全部宽度与双入口下渲染高度均为 `28px`，不被后注入 `styles.js` 覆盖为 `30px`。
- 属性用例：`plugins/plugins/omnimux-clip/src/client/apple-hig-clip.e2e.test.js`
- 撤回后失败：撤回基础选择器特异性为 `.openreel-studio-root .omnimux-clip-ai-edit` 后运行 `corepack pnpm --filter omnimux-clip build && node --test plugins/plugins/omnimux-clip/src/client/apple-hig-clip.e2e.test.js`，退出码 1，`AssertionError [ERR_ASSERTION]: dark1440 AI edit button must match 28px pill height, got 30px`（`actual: 30, expected: 28`）。
- 恢复后通过：恢复修复版后运行同一命令，退出码 0，6 组实例按钮高度全部为 `28px`。

### 静息转场按钮默认隐藏（无头桌面端兼容）

- 输入范围：`apple-hig.css` 中 `[data-timeline-transition]:not([data-has-transition="true"]):not([data-transition-active="true"])` 的静息隐藏与触控设备 `@media (hover: none) and (pointer: coarse)` 规则。
- 性质：静息隐藏不依赖 `@media (hover: hover)`（使无物理鼠标的 Linux / 无头 Chromium 默认 `opacity: 0`），且触控粗指针设备保留 `opacity: 0.7`。
- 属性用例：`plugins/plugins/omnimux-clip/src/client/apple-hig-clip.test.js`
- 撤回后失败：保留 `@media (hover: hover) and (pointer: fine)` 外壳时运行 `node --test plugins/plugins/omnimux-clip/src/client/apple-hig-clip.test.js`，退出码 1，`AssertionError [ERR_ASSERTION]: idle transition handle hiding must not be gated inside @media (hover: hover)`（另见远端 Ubuntu CI 首轮 `dark1440 idle transition handle must stay hidden on desktop fine pointer '1' !== '0'`）。
- 恢复后通过：移除 `@media (hover: hover) and (pointer: fine)` 外壳后运行同一命令及 `apple-hig-clip.e2e.test.js`，退出码 0，静息默认隐藏与触控 `0.7` 规则全部通过。
