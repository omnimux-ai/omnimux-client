# Wave A: `omnimux-bots` P0 硬缺陷修复与设计系统底座收敛

- Issue：[#1217](https://github.com/omnimux-ai/omnimux-client/issues/1217)
- 目标：在 `plugins/plugins/omnimux-bots` 修复源码级 UI 审计核实的 7 组 P0 硬缺陷（暗色错误提示对比度、浮层层级/圆角/字号/曲率/吸顶双底线/动效降级、Worker Dock 时长/截断/回车/停止释放手势冻结/动态定位与驳回回焦、进群默认滚底与原生模式单停止按钮、管理员模式回复选择器语义拆分、工具卡错误展示与召回结果、`PermissionPicker` 32px 对齐与无障碍属性、弹窗常驻内联错误及 `TaskReportModal` 跨状态保持与复制/重试），严格遵循 `DESIGN.md` v3.0.0 `--dsw-*` / `--omnimux-*` Token 与既有 29 项工具清单及数据库 Schema 不变边界。
- 关联契约：[DESIGN.md](../DESIGN.md)、[plugin-agent-tools-inventory.md](../plugins/docs/contracts/plugin-agent-tools-inventory.md)、[ui-copy-naming.md](../plugins/docs/contracts/ui-copy-naming.md)
- 交互演示：[bots-ui-wave-a-demo.html](../ui-demo/bots-ui-wave-a-demo.html)

## 假设

1. 将 `.omx-task-error` 从实底 `--dsw-alias-state-error-secondary`（暗色白字压红底对比度仅 `3.15:1`）切换为 `DESIGN.md §3.4` 柔和错误色阶（`--dsw-alias-interactive-bg-hover-danger` + `--dsw-alias-state-error-primary`），并将 `.omx-mem-move-menu` / `.omx-perm-menu` 层级抬升至 `1030`（高于 `<Drawer>` `1000`），统一 4 处 L2 浮层圆角为 `16px`、`>= 12px` 字号底线、移除 12 处矩形容器误用的 `corner-shape: round`、消除吸顶头部双底线并补全 `prefers-reduced-motion` 名单，可在不改动宿主主题的前提下消除硬视觉与可访问性缺陷。
2. Host `tasksView()` 发射 `startedAt` 而非 `updatedAt`/`createdAt`；为 `TaskActionDock` 增加 `startedAt` 回退与浮层打开期 30s 定时刷新、标题单行省略、`TaskFollowUpRow` 回车追发（守卫 IME）、显式停止后即时 `releaseId`、内容变化/ResizeObserver 动态重定位以及驳回 `Escape` 回焦，可修复真实运行态时长为空、徽章挤压裁切与停止后残留在运行列表的问题。
3. 在 `GroupChatView` 按 `(room.id, scrollEl)` 追踪首次滚底并在原生宿主滚动模式下隐藏重复头部 `全部停止` 按钮，在 `GroupReplyPicker` 管理员模式拆分默认 `@管理员` 与 `@所有人` 广播选项，可消除进群停留顶部、双停止按钮与回复路由语义不一致。
4. 在 `BotToolViews` 统一解析 `phase === 'done' | 'error' | 'running'`，对全部 8 张工具卡在错误态展示真实报错并移除重名创建失败时的错误跳转链接，在 `omnimux_bot_recall` 完成态展示召回结果；在 `PermissionPicker` 对齐 32px 高度、右对齐箭头、`staticScale`、`aria-controls`、`aria-current` 与强调色容器。
5. 在 `commands.jsx` 为全部表单与确认弹窗改用常驻 `ModalInlineError`（保留 `CommandError` Toast 导出供非弹窗场景复用），并在 `TaskReportModal` 将 `task.status` 从拉取依赖中解耦、补齐等宽字体栈与复制/重试按钮，可避免弹窗失败 4 秒自动消失和报告翻页时状态变更清空内容。

## 证伪方式

1. 若 `corepack pnpm --dir plugins run build:all`、`node scripts/bundle-lock.mjs`、`node scripts/workspace-check.mjs --check` 或 `corepack pnpm --dir plugins --filter omnimux-bots test`（含 `BotToolViews.test.js`、`bots-ui-wave-a.e2e.test.js` 与全部既有回归）任一失败或出现未分类 skip，则修复假设不成立。
2. 若 `verify:tools`、`verify:licenses`、`lint:i18n`、`verify:dsw-tokens`、`verify:stages`、`guard:popover`、`test:ui`、`check:package-files`、`check:boundaries`、`verify:product-baseline` 或 `verify:no-cycles` 任一失败，则规范或边界假设不成立。
3. 若 `ui-demo/bots-ui-wave-a-demo.html` 在亮/暗双主题、`1440x900` 与 `390x844` 视口出现横向溢出、中点分隔符或交互失效，则视觉假设不成立。

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：architecture
- 决策边界：本次仅修改 `plugins/plugins/omnimux-bots/src/client/`（`styles.css`、`locales.js`、`TaskHeaderBar.jsx`、`AttentionInbox.jsx`、`inspector.jsx`、`GroupChatView.jsx`、`GroupReplyPicker.jsx`、`BotToolViews.jsx`、`PermissionPicker.jsx`、`commands.jsx`、`BotToolViews.test.js` 与新增 `bots-ui-wave-a.e2e.test.js`）、`package.json`、`README.md`、本规格与 `ui-demo/bots-ui-wave-a-demo.html`；不改动 `app/`、`app/deepseek-harness`、Host 数据库 Schema 或 29 项工具清单，不引入新依赖或二进制媒体。

### 对标 1：stablyai/orca

- 来源：stablyai/orca（MIT 开源项目）
- 固定版本：492ea6360
- 证据引用：https://github.com/stablyai/orca/blob/492ea6360/src/renderer/src/components/bots/BotRowActivityLine.tsx ; https://github.com/stablyai/orca/blob/492ea6360/src/renderer/src/components/bots/groups/BotGroupReplyPicker.tsx ; https://github.com/stablyai/orca/blob/492ea6360/src/renderer/src/components/bots/BotGroupChat.tsx
- 证据等级：source-read
- 许可证核验：MIT 许可（仅对标状态时长语义、单焦点停止动作与回复目标清晰度，未复制任何 Orca 源码、样式或图标资产；本仓改动均为原创 AGPL-3.0-only）。
- 借鉴点：运行态时长绑定真实启动时间并在列表更新时保持单焦点操作不闪烁、回复对象显式区分默认对象与广播、停止动作单一且即时反映状态变化。
- 不采用及原因：Orca 依赖独立桌面进程通道与 Tailwind/Radix 令牌；本仓沿用 `DESIGN.md` v3.0.0 `--dsw-*` / `--omnimux-*` Token 与 `dsh-ui-kit` 原语。
- 反面样本或已知限制：照搬外部组件样式会导致与宿主主题、`dsh-ui-kit` 及现有 E2E 门禁冲突。

### 对标 2：omnimux-ai/omnimux-client 现状基线

- 来源：omnimux-ai/omnimux-client
- 固定版本：5fa5fec47
- 证据引用：https://github.com/omnimux-ai/omnimux-client/blob/5fa5fec47/plugins/plugins/omnimux-bots/src/client/styles.css ; https://github.com/omnimux-ai/omnimux-client/blob/5fa5fec47/plugins/plugins/omnimux-bots/src/client/TaskHeaderBar.jsx ; https://github.com/omnimux-ai/omnimux-client/blob/5fa5fec47/plugins/plugins/omnimux-bots/src/client/BotToolViews.jsx ; https://github.com/omnimux-ai/omnimux-client/blob/5fa5fec47/plugins/plugins/omnimux-bots/src/client/commands.jsx
- 证据等级：source-read
- 许可证核验：AGPL-3.0-only（本仓既有代码，原位增量修复）。
- 借鉴点：完整保留 `dsh-ui-kit` `ConfirmModal` 默认聚焦取消、`CommandError` 既有导出、既有 `role="menuitem"` 选择器与 29 项工具契约。
- 不采用及原因：现状存在暗色 `3.15:1` 红底错误块、`z-index` 遮挡、`startedAt` 漏读、工具卡吞报错与弹窗 4 秒自动消失错误。
- 反面样本或已知限制：现有 `BotToolViews.test.js` 锁定 `BOT_TOOLVIEW_KEYS.length === 8`，本次不新增工具卡键，仅修现有 8 张卡片错误与召回行为。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（保持现状，直接推进群聊新特性） | 节省前期修复时间 | 暗色报错对比度不达标、`z-index` 菜单被遮挡、Worker Dock 时长恒空与工具卡吞报错继续带入下一阶段 | `<960px` 窄屏下群记忆「移动至」完全不可见，真实运行态活跃任务时长永远为空 | 放弃 |
| 方案 B（推荐方案：独立 Wave A 先修 P0 缺陷与底座） | 以最小风险清零已核实缺陷，保持 PR 边界清晰可回滚 | 涉及 10 个客户端文件与新增回归用例，需同步跑全量门禁与演示验收 | 需严防修改 `styles.css` 与弹窗错误组件破坏既有 838 条测试 | 采用 |
| 方案 C（将 Wave A 与 Wave B 及二级面板/侧栏合并单 PR） | 只需一次评审与合入 | Diff 范围过大，耦合群聊富文本渲染与基础样式修复，排查与回滚成本高 | 任一局部回归阻塞全部修复上线 | 放弃（Wave B 独立为下一 PR） |

### 证伪条件与最小验证

- 推翻条件：任一现有或新增单测/E2E 失败、`verify:dsw-tokens` / `lint:i18n` / `guard:popover` / `test:ui` 检出违规、`bundle.lock.json` 或工作区元数据检查失败。
- 最小实验：先在 `ui-demo/bots-ui-wave-a-demo.html` 完成亮/暗双主题及 `1440x900` / `390x844` 实测，再跑 `build:all`、`bundle-lock.mjs`、`workspace-check.mjs --check`、`omnimux-bots` 全量单测及 `prepush:check --strict-research`。
- 原创与许可证声明：本规格、HTML 演示、`bots-ui-wave-a.e2e.test.js` 及全部改动均为本仓原创编写（AGPL-3.0-only）。

## 回归验证

### Wave A: `TaskActionDock` `startedAt` 相对时长回退与其余 P0 回归

- 输入范围：仅含 `startedAt`（无 `updatedAt`/`createdAt`）的运行中后台任务；错误态 `omnimux_bot_create` / `omnimux_bot_group_create` / `omnimux_bot_delegate` 与完成态 `omnimux_bot_recall`；`admin` 回复模式的 `GroupReplyPicker`；`TaskReportModal` 从 `running` 切换至 `done`；`SectionFormModal` 提交返回 `conflict`；以及 `styles.css` 对比度/层级/圆角/字号不变量。
- 性质：`TaskActionDock` 必须回退读取 `startedAt` 并渲染 `3m` 相对时长；失败重名创建工具卡不得跳转已有 Bot/群；`omnimux_bot_recall` 完成态必须展示 `resultText`；弹窗错误必须以 `role="alert"` 内联常驻。
- 属性用例：`plugins/plugins/omnimux-bots/src/client/bots-ui-wave-a.e2e.test.js`
- 撤回后失败：临时将 `TaskHeaderBar.jsx` 中 `task.updatedAt ?? task.startedAt ?? task.createdAt` 撤回为 `task.updatedAt ?? task.createdAt`，执行 `node --test --test-name-pattern "TaskActionDock shows startedAt" plugins/plugins/omnimux-bots/src/client/bots-ui-wave-a.e2e.test.js` 退出码 1（`ROLLBACK_EXIT=1`，`AssertionError [ERR_ASSERTION]: actual: '', expected: /3m/`）。
- 恢复后通过：恢复 `startedAt` 回退后重跑同一命令退出码 0（`RESTORE_EXIT=0`），同时 `plugins/plugins/omnimux-bots/src/client/BotToolViews.test.js` 与 `bots-ui-wave-a.e2e.test.js` 共 10/10 通过（1.6s），`omnimux-bots` 全量 845/845 通过（0 失败 / 0 跳过）。
- 覆盖边界：JSDOM 环境不执行真实 CSS 像素合成与 Electron `<Drawer>` 层叠光栅化，暗色对比度、32px 选择器视觉对齐及 `.omx-mem-move-menu` 在窄屏抽屉之上的最终像素表现待 Dev 同步后目视复核。
