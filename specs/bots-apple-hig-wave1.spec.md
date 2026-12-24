# Wave 1: `omnimux-bots` Apple HIG / `DESIGN.md` v3.0 底座与侧栏直操

- 目标：在严格遵循根目录 [DESIGN.md](../DESIGN.md)（v3.0.0）、`dsh-ui-kit`、`--dsw-*` 运行时 Token 白名单与 Apple macOS HIG 硬底线的前提下，作为 3 波改造的第 1 波独立 PR，补齐 `omnimux-bots` 客户端的材质/圆角/热区/焦点/IME 底座，并吸收上游 `Fei-Craft/DS-Bot` 经验证的侧栏右键菜单、级联分组子菜单、行内分组重命名（`F2`）、拖拽与 `Alt+方向键` 键盘排序、折叠分组头像叠堆，以及群审批内联驳回原因编辑。
- 关联契约：[DESIGN.md](../DESIGN.md)、[ui-copy-naming.md](../plugins/docs/contracts/ui-copy-naming.md)、[ui-design-guidelines.md](../plugins/docs/contracts/ui-design-guidelines.md)
- 交互演示：[bots-apple-hig-wave1-demo.html](../ui-demo/bots-apple-hig-wave1-demo.html)

## 假设

1. 复用现有 Host 已实现的 `saveSection`、`reorderSections`、`setFlags`、`setMain`、`stopBot`、`resolveApproval` 契约，无需改动 Host 存储或协议，即可完成侧栏右键菜单、行内分组重命名与选色、Bot 置顶/移动分组、分组拖拽/键盘重排。
2. 将浅色模式下「白叠白」的 25 处 `--dsw-alias-bg-layer-1` 卡片托盘替换为 `--dsw-alias-card-fill`，将 7 处浮层菜单底色切换为 `--dsw-specific-menu`（配 `--dsw-alias-bg-layer-2` 回退），并为全部正圆/胶囊补充 `corner-shape: round`，可在不改变宿主主题与品牌色阶的前提下建立清晰面层差与连续曲率语法。
3. 把 `AttentionInbox` 手写 `role="tablist"` 替换为 `dsh-ui-kit` `<Tabs>`，统一在 `GroupChatView` 复用 `ApprovalRejectEditor`，移除侧栏 `Waiting` 按钮 `onFocus` 自动弹浮层，补齐端口浮层焦点陷阱/回还与 CJK IME `nativeEvent.isComposing || keyCode === 229` 防护，可消除高频键盘误触发与焦点逃逸缺陷。

## 证伪方式

1. 若 `corepack pnpm --dir plugins run build:all`、`corepack pnpm --filter omnimux-bots test`、`guard:popover`、`verify:dsw-tokens`、`lint:i18n`、`test:ui` 或 `verify-test-standard-declarations.mjs` 任一失败，则实现假设不成立。
2. 若 `ui-demo/bots-apple-hig-wave1-demo.html` 在 `ui-gate.mjs`（`1440x900` 与 `390x844`、亮/暗双主题）或 `copy-lint.mjs` 报告客观 `FAIL`、横向溢出、对比度不足、未闭合浮层或中点分隔符，则视觉与交互达标假设不成立。
3. 若任一 Host action（如 `saveSection` 对群 `add`/`remove`、`setFlags` 对 `pinned`/`sectionId`、`reorderSections`）拒收前端构造的合法载荷，须回查 `roster.js` 契约并修正前端调用。

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：ux-paradigm
- 决策边界：本波仅改造 `plugins/plugins/omnimux-bots/src/client/`（样式、无障碍辅助、侧栏右键菜单、行内重命名、排序、折叠分组摘要、`AttentionInbox`、`GroupChatView`、`MentionInput`、`MemoryPanel`、`TaskHeaderBar`、`locales.js` 与测试）、`plugins/plugins/omnimux-bots/package.json`（仅新增测试文件 `files` 排除项）、本规格与离线演示；不修改 `app/`、`app/deepseek-harness`、`omnimux` Hub 或 Host 持久化协议，不引入新 npm 依赖或二进制媒体。

### 对标 1：upstream `Fei-Craft/DS-Bot`（`e818174f1` / `v0.4.15`）

- 来源：ds-bot（Apache-2.0 参考项目，本波客户端实现为本仓原创 AGPL-3.0 编写）
- 固定版本：e818174f1
- 证据引用：https://github.com/Fei-Craft/DS-Bot/blob/e818174f1/ds-bot/src/client/context-menu.js ; https://github.com/Fei-Craft/DS-Bot/blob/e818174f1/ds-bot/src/client/sidebar.js
- 证据等级：source-read
- 许可证核验：仅借鉴交互范式，不复制源码；新文件 `SidebarContextMenu.jsx` 与 `a11y-helpers.js` 为本仓原创 AGPL-3.0。
- 借鉴点：右键菜单支持键盘方向键与级联「移至分组」子菜单、分组菜单内直接选色与上下移动、`F2` 行内重命名分组（收起侧栏自动取消）、拖拽与 `Alt+上下` 排序、折叠分组显示前 3 位成员小头像叠堆与聚合状态点。
- 不采用及原因：不搬移 `ds-bot` 独立桌面壳 56px 导航轨、浏览器窗格、连接器与秘钥库菜单项，也不将 Bot/群删除降级为跳过确认框的单步操作（保留本仓默认聚焦「取消」的 `ConfirmModal`）。
- 反面样本或已知限制：上游部分右键项依赖本地 Electron 窗口 API 或独立 Host 字段，不适用于 DSH 0.3 插件槽位。

### 对标 2：omnimux-client 现有 `DESIGN.md` v3.0 与 `omnimux-bots` 客户端基线（`9096ca2b0`）

- 来源：omnimux-ai/omnimux-client
- 固定版本：9096ca2b0
- 证据引用：https://github.com/omnimux-ai/omnimux-client/blob/9096ca2b0/DESIGN.md ; https://github.com/omnimux-ai/omnimux-client/blob/9096ca2b0/plugins/plugins/omnimux-bots/src/client/tree.jsx ; https://github.com/omnimux-ai/omnimux-client/blob/9096ca2b0/plugins/plugins/omnimux-bots/src/client/AttentionInbox.jsx
- 证据等级：source-read
- 许可证核验：AGPL-3.0（本仓既有代码）。
- 借鉴点：延续宿主 `--dsw-*` 453 个白名单 Token 与 `--omnimux-accent-*` 默认电光紫靛动态强调色、`dsh-ui-kit` `<Tabs>` / `<Button>` / `<IconButton>` / `<ConfirmModal>` 原语以及 `createPortalSafe` 门户机制。
- 不采用及原因：保留 `ConfirmModal` 确认流的同时淘汰高频分组重命名/选色的模态框流，淘汰浅色下「白叠白」的 `bg-layer-1` 托盘与 24px 过小主控热区。
- 反面样本或已知限制：既有测试对 `.omx-task-popover` 与 `.omx-mem-move-menu` 固定断言了 `var(--dsw-alias-bg-layer-2)`，迁移到 `--dsw-specific-menu` 时需在 `## 旧标准变更` 逐条声明。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 维持现状（保留弹窗式分组编辑、无右键菜单、24px 按钮与 `bg-layer-1` 托盘） | 零改动成本 | 浅色模式白叠白、高频动作反复弹模态框、Tab 键误弹 `Waiting` 浮层、CJK 输入法误触发提交 | 浅色桌面与键盘盲操下可用性明显劣于 macOS 原生侧栏 | 放弃 |
| Wave 1 混合方案（`DESIGN.md` v3.0 底座 + Apple HIG 硬底线 + `ds-bot` 侧栏直操与右键菜单） | 零协议变动一次性补齐视觉材质、热区、焦点、IME 与侧栏直操效率 | 涉及多处样式与 E2E 断言联动，需严格通过 `ui-gate`、`guard:popover` 与旧标准声明门禁 | 若拖拽或右键菜单未处理视口边界/IME/收起态将产生溢出或误触发 | 采用 |
| 整套照搬 `ds-bot` 独立桌面侧栏与 Settings 视觉风格 | 与 `ds-bot` 表面一致 | 违背 `DESIGN.md` v3.0 双主题与电光紫靛体系，并破坏 DSH `uiWorkspace` 宿主边界 | `verify:dsw-tokens`、`check:boundaries` 与视觉一致性验收必然失败 | 放弃 |

### 证伪条件与最小验证

- 推翻条件：若 `ui-gate.mjs` / `copy-lint.mjs` 报错、`guard:popover` / `verify:dsw-tokens` / `lint:i18n` / `test:ui` / `omnimux-bots test` / `verify-test-standard-declarations.mjs` / `bundle-lock.mjs --check` / `workspace-check.mjs --check` 任一失败，则阻断合入并修复。
- 最小实验：先跑 `ui-gate.mjs` 与 `copy-lint.mjs` 实测 HTML 演示（亮/暗、`1440x900` / `390x844`），落地代码后跑 `corepack pnpm --dir plugins run build:all`、`corepack pnpm --filter omnimux-bots test` 与全部静态/契约/锁文件门禁。
- 原创与许可证声明：Wave 1 新增的 `a11y-helpers.js`、`SidebarContextMenu.jsx`、`apple-hig-wave1.e2e.test.js`、规格与演示均为本仓原创编写（AGPL-3.0）。

## 回归验证

- `corepack pnpm --dir plugins run build:all`：15/15 插件构建通过（4.57s），`node scripts/bundle-lock.mjs` 已重算 15 插件锁文件。
- `node --test --test-reporter=spec plugins/plugins/omnimux-bots/src/client/apple-hig-wave1.e2e.test.js`：9/9 通过（涵盖 Bot/群/分组右键菜单与级联子菜单、`F2` 行内重命名与 IME/Enter+Blur/重挂载焦点回还/收起取消、拖拽与 `Alt+方向键` 排序、折叠分组头像叠堆与聚合状态点、`Waiting` 按钮忽略 `focus` 自动展开与悬停不抢焦点、`AttentionInbox` `<Tabs>` 与焦点陷阱、`GroupChatView` `ApprovalRejectEditor` 与切群清空、`MentionInput` `aria-activedescendant`/IME/单次插入、`MemoryPanel` 移动菜单键盘导航、`styles.css` 与 `locales.js` 静态不变量）。
- `corepack pnpm --filter omnimux-bots test`：812/812 通过（0 失败，0 跳过，17.4s；包含 `wave2-ui.e2e.test.js` 与 `wave3-ui.e2e.test.js`）。
- 交互演示 `ui-demo/bots-apple-hig-wave1-demo.html`：`copy-lint.mjs --kind workspace` 通过（0 FAIL，5 WARN 均为演示长行按钮文案）；经 `ego-browser` 实测亮/暗双主题及 `1440px`/`390px` 窄屏无横向溢出、无中点分隔符（截图保存在仓外验收目录）。
- 说明：本 PR 为 `feat`（客户端交互与设计系统升级），未改变 Host 持久化协议，无 `fix` 类撤回/恢复缺陷单。

## 旧标准变更

- `plugins/plugins/omnimux-bots/src/client/bot-team-ui.e2e.test.js` :: `TaskHeaderBar and TaskActionDock render nothing for project sessions, portal popover to body, handle sendTask/stopTask/report pagination, fg-handoff, paused/approvals, and readOnly`
  - 原断言：`background:\s*var\(--dsw-alias-bg-layer-2\)`（`.omx-task-popover`）。
  - 变更理由：遵循 DESIGN.md v3.0 L2 浮层菜单材质语义，改用 `var(--dsw-specific-menu, var(--dsw-alias-bg-layer-2))`，保留 `--dsw-alias-bg-layer-2` 回退。
  - 新期望证据：同文件测试与 `apple-hig-wave1.e2e.test.js`（9/9）、`guard:popover`（0 阻断）均通过。
- `plugins/plugins/omnimux-bots/src/client/group-chat-ui.e2e.test.js` :: `M4 GroupDrawer MemoryPanel handles group add/history-undo, 390px narrow drawer, readOnly, and memory errors`
  - 原断言：`background:\s*var\(--dsw-alias-bg-layer-2\)`（`.omx-mem-move-menu`）。
  - 变更理由：遵循 DESIGN.md v3.0 L2 浮层菜单材质语义，改用 `var(--dsw-specific-menu, var(--dsw-alias-bg-layer-2))`，保留 `--dsw-alias-bg-layer-2` 回退。
  - 新期望证据：同文件测试与 `apple-hig-wave1.e2e.test.js`（9/9）、`guard:popover`（0 阻断）均通过。
