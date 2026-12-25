# 群聊会话交互与后台工作栏升级（PR 2）

- Issue：[#1202](https://github.com/omnimux-ai/omnimux-client/issues/1202)
- 目标：在 `plugins/plugins/omnimux-bots` 中基于 PR 1 合入后的 `main` 升级 `GroupChatView`、`GroupReplyPicker`、`MentionInput`、`RoomMentionTrigger` 与 `TaskActionDock`，实现单行群聊头与叠放头像簇弹层、输入区停靠单焦点审批、回复对象选择器与 `回复` 插入桥接、3 分钟同作者聚合、底部行内发言停止条、浮动 `回到最新`、以及后台工作栏手势冻结与智能插话折叠，同时保持 `DESIGN.md` v3.0 语义 Token、29 项工具清单不变与数据库 Schema 不变。
- 关联契约：[DESIGN.md](../DESIGN.md)、[plugin-agent-tools-inventory.md](../plugins/docs/contracts/plugin-agent-tools-inventory.md)、[ui-copy-naming.md](../plugins/docs/contracts/ui-copy-naming.md)
- 交互演示：[bots-ui-chat-interaction-demo.html](../ui-demo/bots-ui-chat-interaction-demo.html)

## 假设

1. 移除全宽 `.omx-room-strip` 并替换为右上角可点击叠放头像簇弹层（不透明 `--dsw-specific-menu, --dsw-alias-bg-layer-2`），可将群聊头压回单行并释放对话纵向空间；保留 `--dsh-frame-leading-clearance` 仅作用于 `.omx-room-header-top` 与可截断 `.omx-room-goal-pill`，并收紧 `.omx-room-title` 最小宽度以避免 `390px` 窄屏标题过度挤压。
2. 将群审批收敛为输入区停靠的 `GroupApprovalDock`（待审批项采用 `1 / N` 单焦点切换；`roomPaused` 恢复/待核验卡片保持全量堆叠可见以防遗漏阻断性恢复项；独立模式下内联在 `.omx-room-composer-shell` 或原生连接兜底期，原生宿主就绪后经 `conversation.input.dock` order 15 挂载），可消除审批堆顶与重复渲染。
3. 新增 `GroupReplyPicker`（`conversation.input.left` order 18）并经 `RoomMentionTrigger.jsx` 按 `sessionId` 注册/注销回复插入桥接（消费 `inputActions.setDraft` / `insertText`），可在不修改 Host `@` 提及路由契约的前提下统一管理草稿前缀与消息级 `回复` 按钮。
4. 在 `GroupChatView` 中对 3 分钟（`180000ms`）内连续同作者 Bot 消息标记 `data-grouped="true"`（隐藏重复标题行），保留 `.omx-room-msg-actions[data-align="end"]` 与 `.omx-room-copy-btn` 契约，在转录底部新增行内活跃发言停止条并在上滚超过 `160px` 时显示浮动 `回到最新` 按钮，可提升长群聊阅读连贯性。
5. 在 `TaskActionDock` 引入 `useGestureHold()`（悬停/按下/聚焦期间冻结 ID 顺序与行移除，失焦离开后释放）、相对时长（`tabular-nums`）、智能插话折叠（`activeTasks.length === 1` 保持展开以兼容既有回归，`>1` 默认折叠至 `插话` 切换按钮），对多项 `approvals` 与 `paused` 均提供 `1 / N` 单焦点切换（不同于群聊 `GroupApprovalDock` 保持 `roomPaused` 恢复卡同时可见），并在无急项时让 `.omx-task-pill` 退为 `ghost`，可降低误点与视觉噪音。

## 证伪方式

1. 若 `corepack pnpm --dir plugins run build:all`、`node scripts/bundle-lock.mjs`、`node scripts/workspace-check.mjs --check`、`omnimux-bots` 与 `omnimux` 全量单测（含 `bots-ui-chat-interaction.e2e.test.js`、`group-chat-ui.e2e.test.js`、`wave3-ui.e2e.test.js`、`apple-hig-wave1.e2e.test.js`）任一失败或存在未分类 skip，则功能或兼容假设不成立。
2. 若 `verify:tools`、`verify:licenses`、`lint:i18n`、`verify:dsw-tokens`、`verify:stages`、`guard:popover`、`test:ui`、`check:package-files`、`check:boundaries`、`verify:product-baseline` 或 `verify:no-cycles` 任一失败，则规范或边界假设不成立。
3. 若 `ui-demo/bots-ui-chat-interaction-demo.html` 在亮/暗双主题、`1440x900` 与 `390x844` 视口出现横向溢出、中点分隔符、透底浮层或交互失效，则视觉假设不成立。

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：architecture
- 决策边界：本次仅修改 `plugins/plugins/omnimux-bots/src/client/`（新增 `GroupReplyPicker.jsx` 与 `bots-ui-chat-interaction.e2e.test.js`，更新 `RoomMentionTrigger.jsx`、`MentionInput.jsx`、`GroupChatView.jsx`、`index.js`、`TaskHeaderBar.jsx`、`locales.js`、`styles.css`）、`package.json`、`README.md`，以及本规格和 `ui-demo/bots-ui-chat-interaction-demo.html`；不改动 `app/`、`app/deepseek-harness`、Host 路由、数据库 Schema 或 29 项工具清单，不引入二进制媒体或新依赖。

### 对标 1：stablyai/orca

- 来源：stablyai/orca（MIT 开源项目）
- 固定版本：42cdd4c72
- 证据引用：https://github.com/stablyai/orca/blob/42cdd4c72/src/renderer/src/components/bots/BotGroupChat.tsx ; https://github.com/stablyai/orca/blob/42cdd4c72/src/renderer/src/components/bots/BotGroupTurn.tsx ; https://github.com/stablyai/orca/blob/42cdd4c72/src/renderer/src/components/bots/BotGroupApprovalDock.tsx ; https://github.com/stablyai/orca/blob/42cdd4c72/src/renderer/src/components/bots/BotGroupReplyPicker.tsx ; https://github.com/stablyai/orca/blob/42cdd4c72/src/renderer/src/components/bots/NativeChatWorkerDockFrame.tsx ; https://github.com/stablyai/orca/blob/42cdd4c72/src/renderer/src/components/bots/WorkerDockRow.tsx ; https://github.com/stablyai/orca/blob/42cdd4c72/src/renderer/src/components/bots/WorkerDockPill.tsx
- 证据等级：source-read
- 许可证核验：MIT 许可（仅借鉴交互结构与视觉减法机制，未复制任何 Orca 源码、样式或图标资产；新增与修改文件均为本仓原创 AGPL-3.0-only）。
- 借鉴点：单行群聊头叠放头像簇弹层、底部单焦点审批停靠区与 `1 / N` 切换、输入区回复对象选择、连续消息聚合、消息级回复/复制、底部行内发言停止条、浮动回底按钮、工作栏手势冻结排序与静默幽灵态胶囊。
- 不采用及原因：Orca 工作栏依赖其主进程独立终端窗格与私有状态通道；本仓沿用 `dsh-ui-kit`、`conversation.input.*` 槽位与既有 `botsClient` HTTP 契约，并在单任务场景保留默认展开的追问输入框以兼容 `wave3-ui.e2e.test.js`。
- 反面样本或已知限制：直接照搬外部 Tailwind/Radix 样式或全量折叠单任务插话输入将违背 `DESIGN.md` v3.0 与既有测试契约。

### 对标 2：omnimux-ai/omnimux-client 现状基线

- 来源：omnimux-ai/omnimux-client
- 固定版本：d45b12bf4
- 证据引用：https://github.com/omnimux-ai/omnimux-client/blob/d45b12bf4/plugins/plugins/omnimux-bots/src/client/GroupChatView.jsx ; https://github.com/omnimux-ai/omnimux-client/blob/d45b12bf4/plugins/plugins/omnimux-bots/src/client/RoomMentionTrigger.jsx ; https://github.com/omnimux-ai/omnimux-client/blob/d45b12bf4/plugins/plugins/omnimux-bots/src/client/MentionInput.jsx ; https://github.com/omnimux-ai/omnimux-client/blob/d45b12bf4/plugins/plugins/omnimux-bots/src/client/TaskHeaderBar.jsx
- 证据等级：source-read
- 许可证核验：AGPL-3.0-only（本仓既有代码，原位增量演进）。
- 借鉴点：直接复用 `ApprovalRejectEditor`、`PausedWorkHeading`、`WorkerLiveMeta`、`BotAvatar`、`ComposerCard`、`roomForComposerSession` 及全部既有草稿重试与防重复提交逻辑。
- 不采用及原因：既有群聊头包含全宽成员芯片条且审批/暂停多卡堆叠顶部，压缩对话可视面积；Worker Dock 多任务时全部展开追问输入行且缺乏手势冻结保护。
- 反面样本或已知限制：`group-chat-ui.e2e.test.js` 严格检查 `.omx-room-header` 不直接引用 `--dsh-frame-leading-clearance`、`.omx-room-goal-pill` 可收缩截断、用户行保留 `.omx-room-msg-actions[data-align="end"]` 且 Bot 行保留 `.omx-room-copy-btn`。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（保持旧版双行群头与顶部堆叠审批） | 零代码变动 | 长群聊首屏对话区受挤压，多审批与多任务时视觉噪音高 | 4+ 成员群聊叠加 2 条待审批时对话区不足半屏 | 放弃 |
| 方案 B（推荐方案：单行头 + 头像簇弹层 + 停靠单焦点审批 + 回复选择器 + 工作栏手势冻结） | 完整释放对话视口并统一回复/审批/工作栏交互节奏，不改 Host 与 Schema | 涉及 2 个新槽位与多组件联动，需补齐独立 E2E 回归 | 需严格隔离原生宿主模式与独立渲染模式以防重复挂载审批卡 | 采用 |
| 方案 C（重造独立群聊输入编辑器替换 DSH 原生槽位） | 高度自定义输入框 | 割裂原生附件/语音/技能能力并引入双重维护成本 | 与 `conversation.input.*` 生态及原生快捷键冲突 | 放弃 |

### 证伪条件与最小验证

- 推翻条件：任一现有或新增单测/E2E 失败、`verify:dsw-tokens` / `lint:i18n` / `guard:popover` / `test:ui` 检出违规、`bundle.lock.json` 或工作区元数据检查失败。
- 最小实验：先在 `ui-demo/bots-ui-chat-interaction-demo.html` 完成亮/暗双主题及 `1440x900` / `390x844` 实测，随后运行 `build:all`、`bundle-lock.mjs`、`workspace-check.mjs --check`、`omnimux-bots` 与 `omnimux` 全量单测及 `prepush:check --strict-research`。
- 原创与许可证声明：本规格、演示页面、`GroupReplyPicker.jsx`、`bots-ui-chat-interaction.e2e.test.js` 及全部改动代码均为本仓原创编写（AGPL-3.0-only）。

## 回归验证

### PR 2 评审修复：失败消息禁止聚合、原生宿主 `回到最新` sticky 定位、切群释放审批锁与 `insertText` `span` 契约

- 输入范围：3 分钟内同作者 Bot 连续发言且尾条 `kind: 'failed'`、`useNativeHost` 原生滚动容器、`RoomComposerApprovalDock` 在途审批期间切换 `room.id`、缺失 `setDraft` 但提供 `captureInsertion`/`insertText` 的输入槽位、以及包含 `.`/`、`/`)`/`）` 尾标点的 `@Name` 前缀。
- 性质：失败消息不得标记 `data-grouped="true"` 以保留 `failed` 徽标；原生宿主模式下 `回到最新` 必须挂载于 `.omx-room-scroll-inner` 内并以 `position: sticky; bottom: calc(var(--dsh-composer-height, 0px) + 12px); z-index: 8` 避免被 `composerSeat` 遮挡；切群时必须清除 `inFlightRef` 与 `busyKey`；`insertText` 兜底必须传入 `captureInsertion()` 返回的 `span`。
- 属性用例：`plugins/plugins/omnimux-bots/src/client/bots-ui-chat-interaction.e2e.test.js`
- 撤回后失败：临时移除 `GroupChatView.jsx` 中 `withinGroupWindow` 的 `&& !isFailed` 条件，执行 `node --test --test-name-pattern "single-row avatar cluster" plugins/plugins/omnimux-bots/src/client/bots-ui-chat-interaction.e2e.test.js` 退出码 1（`AssertionError: actual: 'true', expected: null`）。
- 恢复后通过：恢复 `&& !isFailed` 后重跑同一命令及全量 `omnimux-bots` / `omnimux` 单测验证通过。
- 覆盖边界：JSDOM 环境不执行真实 CSS 层叠合成与 sticky 像素遮挡计算，原生宿主 `composerSeat`（`z-index: 9`）与 `.omx-room-jump-latest-sticky`（`z-index: 8`）的最终可视表现待 Dev 同步后目视核验。
