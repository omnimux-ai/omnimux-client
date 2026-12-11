# 群聊界面方案 A：原生贴底输入框、屏蔽首页空白引导与 1:1 消息对齐（Issue #831）

## 背景

`omnimux-bots` 群聊接入 DSH 原生输入框后，仍暴露出三类影响主流程体验的视觉与架构缺陷：群聊中 `RoomConversationHost` 向 `conversation.content` 传入 `variant: 'main'` 导致 `.composerSeat` 在空白态与少消息场景悬浮半空；群聊中继会话（`bot-room-relay-*`）在无消息时被首页引导与快捷方式误判为空白会话而注入推广卡片；群聊消息列表与系统事件仍采用全宽边框卡片并附带“我”字样标题，未与 1:1 及 DS Bot 对话视觉规范对齐。

## 假设

1. 将 `RoomConversationHost` 传给 `conversation.content` 的 `variant` 从 `'main'` 调整为 `'embedded'`（保留 `phase: 'active'` 与 `hero: false`），并补齐 `.omx-room-conversation > [data-slot="omnimux-bots.room.conversation"]` 与 `.omx-room-scroll-inner` 的 flex 高度伸展后，原生 `.embeddedBody[data-content-phase='active'] .composerSeat` 的 `position: sticky; bottom: 0; margin-top: auto;` 规则将接管布局，使原生输入框在空白群聊和少消息群聊中均牢固贴底且不阻塞消息滚动。
2. 在 `plugins/plugins/omnimux/src/client/session-guide/state.js` 导出 `isBotRoomRelaySession` 并在 `isBlankConversation` 中显式返回 `false`，同时在 `SessionGuide`、`ComposerQuickShortcuts`、`ComposerQuickShortcutControls` 与 `ExpertBootstrapBar` 传入 `sessionId` 并拦截 `bot-room-relay-*` 会话后，空白群聊界面不再挂载首页引导与快捷入口，保持纯正群聊协作视图，同时 1:1 普通空白会话行为完全不变。
3. 在 `GroupChatView.jsx` 与 `styles.css` 中，用户消息复用 `@deepseek-ai/dsh-client-ui-primitives` 的 `UserMessageBubble` 实现右对齐紧凑气泡并附轻量复制操作，Bot 回复去除全宽外框直接平铺展现头像、名称、管理员徽标、时间戳、原生 `MarkdownText`（含 `@提及` 的回复保留零回声高亮与 tooltip，0 额外唤醒）及 `dsh-ui-kit` `IconButton` 悬停复制动作，可完整对齐 1:1 对话质感并保持既有群聊选择器与工具链路兼容。

## 证伪方式

1. 构建并单测验证：`corepack pnpm --dir plugins run build:all`、`corepack pnpm --dir plugins --filter omnimux test`、`--filter omnimux-inspiration test` 与 `--filter omnimux-bots test` 全绿；单测分别验证 `bot-room-relay-*` 会话下 4 处引导组件均渲染为空、`RoomConversationHost` 输出 `variant: 'embedded'`、`UserMessageBubble` / `MarkdownText` / 零回声 `mark.omx-room-mention[data-zero-echo="true"]` 与复制按钮状态切换符合预期。
2. 工作区与 Token 静态门禁：`node scripts/bundle-lock.mjs` 与 `node scripts/workspace-check.mjs --check`、`node plugins/scripts/verify-plugin-load.mjs --only omnimux omnimux-inspiration omnimux-bots`、`node plugins/scripts/verify-dsw-tokens.mjs`、`copy-lint.mjs` 及无中点检测全部通过。
3. 真实 Chromium 运行态验证：挂载真实构建产物 `omnimux-bots/lib/client.js` 于无头 Chromium（1440x900 亮/暗双主题及 390x844 窄屏），实测空白群聊与少消息群聊下输入框底部与滚动容器底部贴合（差值约 0px）、无横向溢出、用户气泡右对齐、Bot 平铺渲染 GFM 表格与零回声 `@提及`，以及悬停复制操作视觉可核查。
