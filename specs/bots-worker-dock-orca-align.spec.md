# 后台工作栏（WorkerDock）对齐 Orca UI 与交互改版

- Issue：[#1494](https://github.com/omnimux-ai/omnimux-client/issues/1494)
- 目标：对标 `stablyai/orca`（固定提交 `42cdd4c72`）的 `WorkerDock` 实现，重构 `plugins/plugins/omnimux-bots` 的 `TaskActionDock`（后台工作栏），消除非 macOS 主题下的浮层透底叠影、胶囊左偏冗余、面板头/分组头/卡片套娃与操作按钮另起一行占位问题，并补齐悬停桥接、三态打开源、折叠式行内插话、优先级排序、滚动柔边渐隐与键盘列表导航。
- 关联契约：[DESIGN.md](../DESIGN.md)、[ui-copy-naming.md](../plugins/docs/contracts/ui-copy-naming.md)
- 交互演示：[bots-worker-dock-orca-demo.html](../ui-demo/bots-worker-dock-orca-demo.html)

## 假设

1. 将 `.omx-worker-dock-popover` 的背景从 `--dsw-specific-menu`（在无 `html[data-platform='darwin']` 环境下解析为半透明 `rgba(48, 49, 54, 0.64)` / `rgba(252, 253, 254, 0.7)`）改为 100% 不透明的 `var(--dsw-alias-bg-layer-2, var(--dsw-alias-bg-base))`，可在禁用 L2 浮层 `backdrop-filter` 的门禁约束下彻底消除背后对话文字透底叠影。
2. 将触发胶囊改为水平居中 `28px` 浮起胶囊（优先级状态标 + 直接动态计数 + 旋转上箭头，移除静态「后台工作栏」文字与嵌套彩色 Badge），并让浮层以胶囊水平中点为轴居中锚定在上方 `8px`，可在减少视觉噪音的同时让状态优先级与展开方向一目了然。
3. 移除常规态浮层顶部的「后台工作栏 + ×」标题栏与单类列表下的分组标题，仅在 `readOnly` 态保留极简只读提示条、仅在同时存在任务与协作委派时渲染发丝分隔线与缩进分组头，并改为无边框平铺列表行、整行点击直达会话、行尾操作按钮在悬停/聚焦/触屏时原地覆盖耗时，可显著压缩垂直高度并消除套娃感。
4. 通过外层 `overflow: visible` 容器上的 `::after` 透明桥接区覆盖与胶囊之间的 `8px` 缝隙、将 hover-close 宽限从 `150ms` 提升到 `240ms`、区分 `'hover' | 'press' | 'key'` 三态打开源、默认折叠所有任务的「插话」表单并在展开时自动钉住、支持二级 `Escape` 与 `ArrowUp`/`ArrowDown`/`Home`/`End` 键盘导航、按紧急度排序并配合现有手势冻结，可消除移鼠闪关与误点并提升键盘可达性。

## 证伪方式

1. 若 `ui-demo/bots-worker-dock-orca-demo.html` 在亮/暗双主题、`1440x900` 与 `390x844` 视口实测中出现文字透底、横向溢出、对比度不达标、中点分隔符或悬停/键盘交互异常，则 UI 方案假设不成立。
2. 若 `corepack pnpm --dir plugins run build:all`、`corepack pnpm --dir plugins --filter omnimux-bots test`、`verify:stages`、`verify:dsw-tokens`、`guard:popover`、`test:ui`、`lint:i18n`、`verify:decision-research`、`node --test plugins/scripts/verify-anti-slop.test.mjs` 或 `corepack pnpm prepush:check` 任一失败，则实现或门禁兼容假设不成立。
3. 若针对实底背景、紧急度排序、整行点击冒泡隔离与二级 `Escape` 的回归用例在撤回核心改动后未失败，则回归测试有效性假设不成立。

## 开源对标与方案决策

- 决策级别：L2-Light
- 决策类型：ux-paradigm
- 决策边界：仅改动 `plugins/plugins/omnimux-bots` 客户端 `TaskActionDock`（`src/client/TaskHeaderBar.jsx`、`src/client/worker-dock-helpers.js`、`src/client/styles.css` 与对应测试）、新增 `specs/bots-worker-dock-orca-align.spec.md` 与 `ui-demo/bots-worker-dock-orca-demo.html`；不修改 `app/`、`app/deepseek-harness`、SQLite Schema、29 项工具清单，不引入新运行时依赖或二进制媒体。

### 对标 1：stablyai/orca

- 来源：stablyai/orca（MIT 开源项目）
- 固定版本：42cdd4c72
- 证据引用：https://github.com/stablyai/orca/blob/42cdd4c72/src/renderer/src/components/native-chat/tools/tasks/dock/WorkerDockRoster.tsx ; https://github.com/stablyai/orca/blob/42cdd4c72/src/renderer/src/components/native-chat/tools/tasks/dock/WorkerDockPill.tsx ; https://github.com/stablyai/orca/blob/42cdd4c72/src/renderer/src/components/native-chat/tools/tasks/dock/WorkerDockRow.tsx ; https://github.com/stablyai/orca/blob/42cdd4c72/src/renderer/src/components/native-chat/tools/tasks/dock/WorkerDockRowAction.tsx ; https://github.com/stablyai/orca/blob/42cdd4c72/src/renderer/src/components/native-chat/tools/tasks/dock/WorkerDockGlyph.tsx ; https://github.com/stablyai/orca/blob/42cdd4c72/src/renderer/src/components/native-chat/tools/tasks/dock/WorkerDockGroupedRows.tsx ; https://github.com/stablyai/orca/blob/42cdd4c72/src/renderer/src/components/native-chat/tools/tasks/dock/use-worker-dock-popover.ts ; https://github.com/stablyai/orca/blob/42cdd4c72/src/renderer/src/components/native-chat/tools/tasks/dock/worker-dock-card-order.ts ; https://github.com/stablyai/orca/blob/42cdd4c72/src/renderer/src/components/native-chat/tools/tasks/dock/worker-dock-scroll-anchor.ts
- 证据等级：source-read
- 许可证核验：MIT 许可，仅借鉴交互结构、状态机边界与视觉克制原则，未复制第三方源码或视觉资产；全部代码为本仓原创 AGPL-3.0-only 实现。
- 借鉴点：100% 实底浮层防透底、水平居中细胶囊配优先级状态标（3×3 纯 CSS 点阵波纹 / 琥珀 / 红 / 空心环）与旋转箭头、无冗余头部/关闭按钮与仅混合列表显示缩进分组标签、无外框整行点击直达会话、悬停/聚焦/触屏时行尾操作原地替换耗时、`::after` 悬停桥接区与 `150ms`/`240ms` 延迟及 `hover | press | key` 三态打开源、紧急度排序与手势冻结、列表 `ArrowUp`/`ArrowDown`/`Home`/`End` 导航以及滚动 `mask-image` 柔边渐隐。
- 不采用及原因：不照搬 Orca 的虚拟列表窗口化、跨聊远端 `Elsewhere` 行、Tailwind/Radix 依赖与独立桌面终端进程心跳，以免引入与 DSH `0.4.0-rc.1` / `dsh-ui-kit` 无关的复杂度；同时保留 OmniMux 独有的任务行内「插话（排队/纠偏/打断）」能力（默认全部折叠，点击后展开并钉住浮层）。
- 反面样本或已知限制：Orca 的行尾纯图标 Stop/Clear 在中文多类任务与协作工单并存时容易与「关闭浮层」混淆，因此行尾操作按钮保留明确短动词（`插话`、`停止任务`、`取消工单`）；同时本仓 `conversation.input.dock` 槽位是合成层包含块，必须延续 `createPortalSafe(..., document.body)` 而不使用 Orca 的文档流内 `absolute` 堆叠定位。

### 对标 2：omnimux-ai/omnimux-client 现状基线

- 来源：omnimux-ai/omnimux-client
- 固定版本：2c302732a
- 证据引用：https://github.com/omnimux-ai/omnimux-client/blob/2c302732a/plugins/plugins/omnimux-bots/src/client/TaskHeaderBar.jsx ; https://github.com/omnimux-ai/omnimux-client/blob/2c302732a/plugins/plugins/omnimux-bots/src/client/styles.css
- 证据等级：source-read
- 许可证核验：AGPL-3.0-only（本仓既有代码，原位演进）。
- 借鉴点：直接复用现有 `useGestureHold`、`TaskFollowUpRow`、`createPortalSafe`、`formatRelativeAge`、`WorkerLiveMeta`、`resolveApprovalReason` 与既有类名语义钩子（`.omx-worker-dock-pill`、`.omx-worker-dock-running`、`.omx-worker-dock-approvals`、`.omx-task-card`、`.omx-work-card`、`.omx-worker-row-compact`）。
- 不采用及原因：保留 `--dsw-specific-menu`、左对齐重胶囊、固定标题/关闭栏、双层边框卡片、常驻「打开会话」按钮以及无桥接 `150ms` hover-close 会持续造成叠字难读、重心歪斜、信息稀疏与移鼠误关。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（基于现状最小改动：仅把背景改为不透明实底） | 改动行数最少 | 仍保留胶囊左偏冗余、头部/分组头/双层卡片套娃、常驻第二行按钮、单任务展开重表单、无悬停桥接与无键盘列表导航 | 只有 2 条协作工单时浮层仍占据大量无效高度，从胶囊移鼠到浮层易闪关 | 放弃 |
| 方案 B（推荐方案：完整对齐 Orca 交互骨架，保留 OmniMux 插话与门户契约） | 一次消除透底叠影与全部 6 项高频交互摩擦，复用现有 DSH Token 与 `dsh-ui-kit` 控件 | 需调整 4 处既有 E2E 对旧 DOM 的断言并新增单测与 E2E | 须通过 `UI01–UI12`、`guard-no-transparent-popover` 与 `verify-dsw-tokens`，且避免 `overflow-y: auto` 裁掉 `::after` 悬停桥接 | 采用 |
| 方案 C（取消浮层，改为对话底部常驻内联展开列表） | 无需处理浮层定位与悬停桥接 | 永久挤压对话消息可视区，存在 3 条以上工作时严重遮挡阅读与输入 | 窄屏 `390px` 或多任务场景下对话正文几乎不可见 | 放弃 |

### 证伪条件与最小验证

- 推翻条件：若演示页面或实装插件在亮/暗双主题、`1440x900` 或 `390x844` 下出现透底、截断、溢出、按钮误触或对比度不足，或任一静态门禁/单测/E2E 失败，则阻断合入并修正。
- 最小实验：先在 `ui-demo/bots-worker-dock-orca-demo.html` 用真实背景文字叠加验证 0 透底与全交互态，再实现 `worker-dock-helpers.js`、`TaskHeaderBar.jsx` 与 `styles.css`，运行全套构建、测试、双向回归证伪与 `prepush:check`。
- 原创与许可证声明：本规格、交互演示 HTML、`worker-dock-helpers.js`、`TaskHeaderBar.jsx` 改造、`styles.css` 样式及全部测试均为本仓原创编写（AGPL-3.0-only），未复制第三方代码或视觉资产。

## 回归验证

### R1 浮层 100% 实底防透底契约

- 输入范围：`.omx-worker-dock-popover` 的背景声明、悬停桥接 `::after` 伪元素、`.omx-worker-dock-list[data-scroll-fade]` 渐隐规则、`.omx-worker-row-open:hover` 透明底色与 `.omx-worker-row-detail` `white-space: normal`。
- 性质：`.omx-worker-dock-popover` 必须使用 100% 不透明的 `var(--dsw-alias-bg-layer-2, var(--dsw-alias-bg-base))`（禁用在非 macOS 下半透明的 `--dsw-specific-menu`），外层 `overflow: visible` 配底部仅在 `hover` 态激活的 `8px` `::after` 悬停桥接区（精确填满 `8px` 间隙不压住胶囊顶部热区），内层滚动区配置 `black` `mask-image` 柔边渐隐与聚焦环内缩防裁切，行尾操作在悬停/聚焦/触屏时切回 flex 流（`position: relative`）与标题并排截断防叠字，可点击行不叠加双层悬停底色。
- 属性用例：`plugins/plugins/omnimux-bots/src/client/worker-dock-orca.e2e.test.js`
- 撤回后失败：临时将 `styles.css` 中 `.omx-worker-dock-popover` 的 `background` 退回 `var(--dsw-specific-menu, var(--dsw-alias-bg-layer-2))`，执行 `node --test --test-name-pattern="CSS enforces opaque surface" plugins/plugins/omnimux-bots/src/client/worker-dock-orca.e2e.test.js` 退出码 `1`（`AssertionError`: 正则未匹配到 `--dsw-alias-bg-layer-2` 实底声明）。
- 恢复后通过：恢复实底声明后重跑同一命令退出码 `0`（`pass 1`）。

### R2 紧急度排序与交互状态机（全行点击隔离、悬停钉住、键盘导航与二级 `Escape`）

- 输入范围：包含旧时间戳 `waiting_approval` 任务、新时间戳 `running` 任务与 `queued` 协作委派的混合工作列表，以及 `150ms` hover-open / `240ms` hover-close、行内按钮冒泡隔离、方向键穿梭与插话输入框焦点下的 `Escape`。
- 性质：`waiting_approval` 必须排在较新的 `running` 任务之前；点击行尾操作按钮不得触发整行会话跳转；悬停期间点击胶囊升级为钉住态；首次 `Escape` 仅收起插话编辑条并回焦「插话」按钮，二次 `Escape` 关闭浮层并回焦胶囊。
- 属性用例：`plugins/plugins/omnimux-bots/src/client/worker-dock-orca.e2e.test.js`
- 撤回后失败：临时将 `worker-dock-helpers.js` 中 `compareWorkerDockItems` 退回 `return 0`，执行 `node --test --test-name-pattern="mixed list shows group label" plugins/plugins/omnimux-bots/src/client/worker-dock-orca.e2e.test.js` 退出码 `1`（`AssertionError`: `actual: [ 't-run', 't-ask', 'w1' ]`, `expected: [ 't-ask', 't-run', 'w1' ]`）。
- 恢复后通过：恢复 `compareWorkerDockItems` 优先级比较后重跑同一命令退出码 `0`（`pass 1`）；全量 `worker-dock-orca.e2e.test.js` 4/4 通过。

## 旧标准变更

- `plugins/plugins/omnimux-bots/src/client/apple-hig-wave1.e2e.test.js` :: `Wave 1: styles.css and locales enforce DESIGN.md v3.0 material, corner-shape, hit areas, focus rings, and zero middots`
  - 原断言：将 `.omx-worker-dock-popover` 与其他浮层一并断言使用 `var(--dsw-specific-menu, var(--dsw-alias-bg-layer-2))`。
  - 变更理由：宿主 `design-platform.css` 在非 `html[data-platform='darwin']` 环境下将 `--dsw-specific-menu` 解析为 `rgba(48, 49, 54, 0.64)` / `rgba(252, 253, 254, 0.7)`，而 L2 浮层禁止 `backdrop-filter`，导致严重透底叠字。
  - 新期望证据：拆分 `.omx-worker-dock-popover` 改为显式断言 `background: var(--dsw-alias-bg-layer-2, var(--dsw-alias-bg-base))`；实测通过（`pass 1`）。

- `plugins/plugins/omnimux-bots/src/client/bots-ui-chat-interaction.e2e.test.js` :: `PR 2: TaskActionDock gesture-hold freeze, >1 steer collapse, relative age, 1/N switcher, and quiet TaskHeaderBar pill`
  - 原断言：① 首行耗时匹配 `/2m/`（依赖未排序原始数组顺序 `['任务甲', '任务乙']`）；② 通过点击 `button[aria-label="关闭"]` 关闭浮层后重开验证冻结重置。
  - 变更理由：① 对标 Orca 后默认按紧急度与最近时间倒序排序，`任务乙`（`<1m`）排在 `任务甲`（`2m`）之前；② 常规态浮层移除冗余标题与 `×` 关闭按钮，改由胶囊切换、`Escape` 或外部点击关闭。
  - 新期望证据：校验初始耗时顺序 `['<1m', '2m']`，悬停冻结期间把 `任务甲` 更新至 `now - 1_000` 后仍保持 `['任务乙', '任务甲']`，通过点击 `.omx-worker-dock-pill` 关闭再重开后刷新为 `['任务甲', '任务乙']`；实测通过（`pass 1`）。

- `plugins/plugins/omnimux-bots/src/client/wave3-ui.e2e.test.js` :: `Wave 3 UI E2E: Worker Dock pill, 150ms hover, interrupt send mode, background task header, default perm name, waiting popover, and sidebar search/fold`
  - 原断言：① 1 个活跃任务时直接查询展开的插话输入框；② 点击文本为「打开会话」的独立按钮跳转后台任务会话。
  - 变更理由：① 所有任务无论数量默认折叠「插话」表单，避免悬停即弹重表单；② 整行点击直达会话取代独立「打开会话」按钮。
  - 新期望证据：先点击行内「插话」再切换 `interrupt` 并发送追问，随后点击 `[data-omx-worker-open="t-act-1"]` 验证打开 `s-act-1`；实测通过（`pass 1`）。

- `plugins/plugins/omnimux-bots/src/client/bots-ui-wave-a.e2e.test.js` :: `Wave A: TaskActionDock shows startedAt age, sends follow-up on Enter, releases stopped task from hold, and handles reject Escape`
  - 原断言：1 个活跃任务时直接查询 `input[placeholder="输入追问或纠偏指令"]` 并按 Enter 发送。
  - 变更理由：与 Orca 对齐后任务行默认折叠追问表单。
  - 新期望证据：先点击行内「插话」展开输入框再按 Enter 发送；实测通过（`pass 1`）。
