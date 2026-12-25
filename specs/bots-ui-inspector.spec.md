# Bot 检查器与群抽屉交互升级（PR 1）

- Issue：[#1202](https://github.com/omnimux-ai/omnimux-client/issues/1202)
- 目标：在 `plugins/plugins/omnimux-bots` 中抽取共享原语 `PanelPrimitives.jsx`，将右侧 `BotInspector` 与 `GroupDrawer` 升级为吸顶滚动底线头部、动态优先 `概览` 页签、无边框可折叠 `任务` 区块与 macOS Inset Grouped `设置` 分组（配合 `@container` 窄宽单列堆叠），同时严格保持 `DESIGN.md` v3.0 `--dsw-*` 语义 Token、既有 E2E 选择器契约、`readOnly` 隔离、29 项工具清单不变与数据库 Schema 不变。
- 关联契约：[DESIGN.md](../DESIGN.md)、[plugin-agent-tools-inventory.md](../plugins/docs/contracts/plugin-agent-tools-inventory.md)、[ui-copy-naming.md](../plugins/docs/contracts/ui-copy-naming.md)
- 交互演示：[bots-ui-inspector-demo.html](../ui-demo/bots-ui-inspector-demo.html)

## 假设

1. 抽取无依赖的 `PanelPrimitives.jsx`（`PanelStickyHeader`、`PanelSection`、`InsetGroup`、`PanelCompactRow`）可将吸顶滚动底线（`IntersectionObserver` + scroll 回退）、可折叠分组与无边框悬停行收敛为单一共享实现；`PanelStickyHeader` 返回 Fragment 让 `position: sticky` 直接绑定至面板滚动容器，避免短包装盒失效。
2. `BotInspector` 头部升级为 36px 可点击随机头像按钮与角标状态点（`waiting` / `running` / `idle`），并在 `.omx-bot-inspector-role` 之外的兄弟节点展示无中点实时状态摘要，既能一眼判断 Bot 运行态，又保持 `.omx-bot-inspector-header` 既有编辑/删除按钮与 `.omx-bot-inspector-role` 语义契约不回退。
3. `BotInspector` `概览` 页签前置 `待你处理`（审批项永不折叠；已暂停与等待项超过 5 条折叠）与 `正在运行`（复用 `WorkerLiveMeta` 并支持直达会话，超过 5 条折叠），`任务` 页签改用无边框可折叠 `PanelSection`（审批不可折叠，已中止与已完成区块 `≤5` 默认展开、`>5` 默认折叠以兼顾既有历史徽标回归断言与大历史降噪）。
4. `BotInspector` 与 `GroupDrawer` 的 `设置` 页签改用 `InsetGroup` 分组（分别为 4 组加危险操作、5 组含目标与危险操作），并在 `.omx-bot-inspector`、桌面 `.omx-room-drawer` 与窄屏抽屉 `.omx-room-drawer-sheet .omx-room-drawer-content` 上声明 `container-type: inline-size` 与 `@container omx-panel (max-width: 350px)` 单列堆叠规则，可消除窄侧栏双列挤压与嵌套边框墙壁感。

## 证伪方式

1. 若 `corepack pnpm --dir plugins run build:all`、`node scripts/bundle-lock.mjs`、`node scripts/workspace-check.mjs --check` 或 `corepack pnpm --dir plugins --filter omnimux-bots test`（含 `bots-ui-inspector.e2e.test.js`、`bot-team-ui.e2e.test.js`、`wave2-ui.e2e.test.js`、`apple-hig-wave1.e2e.test.js`、`apple-hig-wave2.e2e.test.js`）任一失败或存在未分类 skip，则功能或兼容假设不成立。
2. 若 `verify:tools`、`verify:licenses`、`lint:i18n`、`verify:dsw-tokens`、`verify:stages`、`guard:popover`、`test:ui`、`check:package-files`、`check:boundaries`、`verify:product-baseline` 或 `verify:no-cycles` 任一失败，则规范或边界假设不成立。
3. 若 `ui-demo/bots-ui-inspector-demo.html` 在亮/暗双主题、`1440x900` 与 `390x844` 视口出现横向溢出、中点分隔符、裸色值或滚动底线失效，则视觉假设不成立。

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：architecture
- 决策边界：本次仅修改 `plugins/plugins/omnimux-bots/src/client/`（新增 `PanelPrimitives.jsx` 与 `bots-ui-inspector.e2e.test.js`，调整 `TaskHeaderBar.jsx` 导出 `WorkerLiveMeta`、`inspector.jsx`、`GroupDrawer.jsx`、`styles.css`、`locales.js`）、`package.json`、`README.md`，以及新增本规格和 `ui-demo/bots-ui-inspector-demo.html`；不改动 `app/`、`app/deepseek-harness`、Host 逻辑、数据库 Schema 或 29 项工具清单，不引入二进制媒体或新依赖。

### 对标 1：stablyai/orca

- 来源：stablyai/orca（MIT 开源项目）
- 固定版本：42cdd4c72
- 证据引用：https://github.com/stablyai/orca/blob/42cdd4c72/src/renderer/src/components/bots/BotActivityPanel.tsx ; https://github.com/stablyai/orca/blob/42cdd4c72/src/renderer/src/components/bots/BotPanelHeader.tsx ; https://github.com/stablyai/orca/blob/42cdd4c72/src/renderer/src/components/bots/BotPanelStickyHeader.tsx ; https://github.com/stablyai/orca/blob/42cdd4c72/src/renderer/src/components/bots/BotPanelSection.tsx ; https://github.com/stablyai/orca/blob/42cdd4c72/src/renderer/src/components/bots/BotPanelRow.tsx ; https://github.com/stablyai/orca/blob/42cdd4c72/src/renderer/src/components/bots/BotNeedsYouSection.tsx ; https://github.com/stablyai/orca/blob/42cdd4c72/src/renderer/src/components/bots/BotSettingsRoot.tsx ; https://github.com/stablyai/orca/blob/42cdd4c72/src/renderer/src/components/bots/BotSettingsRows.tsx ; https://github.com/stablyai/orca/blob/42cdd4c72/src/renderer/src/components/bots/BotGroupPanelHeader.tsx
- 证据等级：source-read
- 许可证核验：MIT 许可（仅借鉴信息架构与交互机制，未复制任何 Orca 源码、样式或图标资产；新增与修改文件均为本仓原创 AGPL-3.0-only）。
- 借鉴点：Activity-first 动态优先概览（`Needs you` 中审批永不折叠、其余超阈值折叠）、吸顶滚动底线头部（`data-scrolled-under`）、无边框可折叠分段与悬停显露行操作、Inset Grouped 设置分区、群抽屉叠放成员头像簇头部。
- 不采用及原因：Orca 将编辑/删除收敛进溢出菜单并拆出子页面路由（`BotSettingsSubpage`），但本仓既有 11 项回归断言要求 `.omx-bot-inspector-header` 直接保留编辑与删除按钮，且设置项数量适中适合单页分组滚动；故保留安静幽灵风格直接按钮并采用单页 `InsetGroup`。
- 反面样本或已知限制：Orca 的样式依赖其独立 Tailwind/Radix 设计令牌与桌面主进程状态；直接移植会违背本仓 `DESIGN.md` v3.0 `--dsw-*` 与 `dsh-ui-kit` 约束。

### 对标 2：omnimux-ai/omnimux-client 现状基线

- 来源：omnimux-ai/omnimux-client
- 固定版本：a5d3f2100
- 证据引用：https://github.com/omnimux-ai/omnimux-client/blob/a5d3f2100/plugins/plugins/omnimux-bots/src/client/inspector.jsx ; https://github.com/omnimux-ai/omnimux-client/blob/a5d3f2100/plugins/plugins/omnimux-bots/src/client/GroupDrawer.jsx ; https://github.com/omnimux-ai/omnimux-client/blob/a5d3f2100/plugins/plugins/omnimux-bots/src/client/TaskHeaderBar.jsx ; https://github.com/omnimux-ai/omnimux-client/blob/a5d3f2100/plugins/plugins/omnimux-bots/src/client/styles.css
- 证据等级：source-read
- 许可证核验：AGPL-3.0-only（本仓既有代码，原位增量重构）。
- 借鉴点：直接复用 `WorkerLiveMeta`、`ApprovalRejectEditor`、`PermissionPicker`、`PausedWorkHeading`、`SessionRow`、`BotAvatar` 及全部自动保存、Escape 回滚、最小成员守卫与 `readOnly` 校验逻辑。
- 不采用及原因：现状将 6 个任务区与全量设置堆入多重带边框 `.omx-bot-card`，且 `概览` 页仅显示静态指令与目录，无法第一时间处理审批、暂停协作与实时运行任务。
- 反面样本或已知限制：`wave2-ui.e2e.test.js` 切换 `任务` 页签后直接断言 4 类终止原因徽标可见，因此在历史记录不超过 5 条时须保持默认展开，仅在超过 5 条时自动折叠。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（保持现状，仅微调边距与字号） | 改动面最小 | 无法解决 `概览` 缺少实时待办/运行态、多重边框墙壁感、窄侧栏双列挤压与群抽屉缺少身份簇问题 | Bot 同时存在审批与多个运行任务时仍需切到 `任务` 页签逐卡片翻找 | 放弃 |
| 方案 B（推荐方案：共享 `PanelPrimitives` + 动态优先 `概览` + Inset Grouped `设置` + `@container`） | 一次建立右栏检查器与群抽屉统一设计原语，兼顾零边框降噪、窄宽自适应与全部既有回归契约 | 涉及 `inspector.jsx`、`GroupDrawer.jsx` 与样式新增，需全量回归既有 E2E 选择器 | 需避免把 `BotAvatar` 点击随机或状态文本破坏既有 `.omx-bot-inspector-role` 与按钮断言 | 采用 |
| 方案 C（同步把 `GroupChatView` 与 `TaskActionDock` 合入同一 PR） | 单 PR 交付全部交互 | Diff 过大、评审与回归定位耦合，违反分阶段可回滚演进策略 | 会话流交互与右栏结构相互掩盖视觉与契约问题 | 放弃（留作 PR 2） |

### 证伪条件与最小验证

- 推翻条件：任一现有或新增单测/E2E 失败、`verify:dsw-tokens` / `lint:i18n` / `guard:popover` / `test:ui` 检出违规、`bundle.lock.json` 或工作区元数据检查失败。
- 最小实验：先通过 `ui-demo/bots-ui-inspector-demo.html` 的亮/暗双主题及 `1440x900` / `390x844` 验证，再运行 `build:all`、`bundle-lock.mjs`、`workspace-check.mjs --check`、`omnimux-bots` 全量单测及 `prepush:check --strict-research`。
- 原创与许可证声明：本规格、演示页面、`PanelPrimitives.jsx`、`bots-ui-inspector.e2e.test.js` 及全部改动代码均为本仓原创编写（AGPL-3.0-only）。

## 回归验证

### PR 1 评审修复：`PanelStickyHeader` 滚动容器绑定、`IntersectionObserver` 竞态与窄屏抽屉容器查询

- 输入范围：包含 `overflow-y: visible` 且 `scrollHeight > clientHeight` 的中间包装层、`scrollTop = 8` 时异步触发 `isIntersecting: true` 的 `IntersectionObserver` 回调、桌面及 `<960px` 窄屏 `GroupDrawer` 抽屉、无图标运行行与 `AGPL-3.0-only` SPDX 文件头。
- 性质：`findScrollContainer` 必须跳过 `overflow-y` 为 `visible`/`clip`/`hidden` 的包装节点并绑定真实滚动容器；`scrollTop > 2` 时异步 `IntersectionObserver` 不得清除 `data-scrolled-under="true"`；`stickyHeader` 必须作为 `.omx-room-drawer-content` 兄弟节点渲染以避免 `grid gap` 跳动且窄屏抽屉声明 `container-type: inline-size`。
- 属性用例：`plugins/plugins/omnimux-bots/src/client/bots-ui-inspector.e2e.test.js`
- 撤回后失败：临时将 `PanelPrimitives.jsx` 中 `findScrollContainer` 回退守卫 `overflowY === ''` 改为 `true`，执行 `node --test --test-name-pattern "PanelStickyHeader skips" plugins/plugins/omnimux-bots/src/client/bots-ui-inspector.e2e.test.js` 退出码 1（`AssertionError: actual: null, expected: 'true'`）。
- 恢复后通过：恢复 `overflowY === ''` 后重跑同一命令与 `bots-ui-inspector.e2e.test.js` 全部 4 条用例通过（退出码 0）。
- 覆盖边界：JSDOM 环境不执行真实 CSS `@container` 布局与像素重排，窄屏 `360px` 抽屉边衬与单列堆叠的静态规则由 CSS 断言覆盖，最终真实像素待 Dev 同步后目视复核。
