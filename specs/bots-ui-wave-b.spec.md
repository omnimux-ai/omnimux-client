# Wave B: `omnimux-bots` 群聊 Markdown 混排、Orca 交互深化与实时状态条

- Issue：[#1217](https://github.com/omnimux-ai/omnimux-client/issues/1217)
- 目标：在 `plugins/plugins/omnimux-bots` 深化群聊阅读与交互体验（保留 `DESIGN.md` v3.0.0 `--dsw-*` / `--omnimux-*` Token 与既有 29 项工具清单及数据库 Schema 不变）：含 `@提及` 的 Bot 回复保留原生 `MarkdownText`（表格、代码高亮与复制按钮）并对非代码节点标注 `<mark class="omx-room-mention">`；空群展示最多 4 位成员快捷 `@` 开聊按钮；基于 Host `row.route` 确定性信号在未唤醒任何 Bot 的用户消息下渲染轻提示；增强底部发言状态条（成员头像、脉冲运行点、`liveTool.name` 与运行时长）；补齐 `加载更早` 滚动锚定、`回到最新 (N)` 未读计数、跨天日期分隔、失败 Bot 错误明细、连续 `[PASS]` 折叠、加载骨架、公告文本点击展开与 `< 960px` 缩窗自动收起 `GroupDrawer`；`GroupReplyPicker` 与 `MentionInput` 改用 `useLayoutEffect` 实测浮层高度并保护输入焦点。
- 关联契约：[DESIGN.md](../DESIGN.md)、[plugin-agent-tools-inventory.md](../plugins/docs/contracts/plugin-agent-tools-inventory.md)、[ui-copy-naming.md](../plugins/docs/contracts/ui-copy-naming.md)
- 交互演示：[bots-ui-wave-b-demo.html](../ui-demo/bots-ui-wave-b-demo.html)

## 假设

1. 将含 `@提及` 的 Bot 消息从简化版 `renderSafeMarkdown` 切换至原生 `MarkdownText` 并以 `RoomMarkdownWithMentions` 仅在 `CODE`/`PRE`/`A`/`KBD`/`MARK`/`SCRIPT`/`STYLE`/`BUTTON` 之外的文本节点后处理包裹 `<mark class="omx-room-mention">`，同时在 `useLayoutEffect` 清理阶段按逆序还原原文本节点，可在不引入 `NotFoundError` 的前提下恢复 GFM 表格与代码高亮并保留 `data-zero-echo="true"` 提示。
2. 仅依据 Host 已落库的 `row.route`（`kind === 'visible'` 或 `kind === 'invite'` 且 `to` 为空）判定未唤醒用户消息，且先向后扫描是否存在后续用户消息再结合 `activeSpeakersCount` 抑制当前回合提示，可避免历史未唤醒消息在后续回合发言时闪烁消失。
3. 在 `handleLoadEarlier` 确认返回了新的更早消息后记录滚动锚点，在 `useLayoutEffect` 按高度差恢复 `scrollTop` 并以 `suppressNextAutoScrollRef` 抑制紧随其后的自动滚底 `useEffect`，且在覆写 `prevRowMetaRef` 前捕获 `delta` 累加未读数，可保持阅读位置并准确更新全部 3 处 `回到最新 (N)` 按钮（原生吸顶、原生连接中回退与非原生滚动）。
4. 将 `GroupReplyPicker` 的浮层定位与首次聚焦/键盘监听拆分为独立 `useLayoutEffect`（依赖 `[open, members.length, replyMode]`）和 `useEffect`（仅依赖 `[open]`），并在 `MentionInput` 的 `@` 按钮增加 `onMouseDown` `preventDefault()`，可避免背景成员刷新抢回焦点以及点击 `@` 触发输入框失焦。
5. 为 `.omx-room-notice-toggle-text` 配置 `height: auto` 与 `white-space: normal`，移除首个公告标签按钮上重复的 `aria-label`；为 `.omx-room-code` / `.omx-room-inline-code` 补齐等宽字体栈与 `4px` 圆角；为 `.omx-room-live-dot` 与 `.omx-room-skeleton-line` 提供 `prefers-reduced-motion: reduce` 动画降级，可符合 `DESIGN.md` v3.0.0 与无障碍规范。

## 证伪方式

1. 若 `corepack pnpm --dir plugins run build:all`、`node scripts/bundle-lock.mjs`、`node scripts/workspace-check.mjs --check` 或 `corepack pnpm --dir plugins --filter omnimux-bots test`（含 `group-chat-ui.e2e.test.js`、`bots-ui-chat-interaction.e2e.test.js`、`apple-hig-wave2.e2e.test.js`、`bots-ui-wave-a.e2e.test.js` 与 `bots-ui-wave-b.e2e.test.js`）任一失败或出现未分类 skip，则假设不成立。
2. 若 `verify:dsw-tokens`、`lint:i18n`、`guard:popover`、`test:ui`、`verify:tools`、`verify:licenses`、`check:boundaries` 或 `verify:no-cycles` 任一失败，则规范或边界假设不成立。
3. 若 `ui-demo/bots-ui-wave-b-demo.html` 在亮/暗双主题及 `1440x900` / `390x844` 视口出现横向溢出、中点分隔符或交互失效，则视觉假设不成立。

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：architecture
- 决策边界：本次仅修改 `plugins/plugins/omnimux-bots/src/client/`（`GroupChatView.jsx`、`GroupReplyPicker.jsx`、`MentionInput.jsx`、`locales.js`、`styles.css` 与新增 `bots-ui-wave-b.e2e.test.js`）、`package.json`、`README.md`、本规格与 `ui-demo/bots-ui-wave-b-demo.html`；不改动 `app/`、`app/deepseek-harness`、Host 数据库 Schema 或 29 项工具清单，不引入新依赖或二进制媒体。

### 对标 1：stablyai/orca

- 来源：stablyai/orca（MIT 开源项目）
- 固定版本：492ea6360
- 证据引用：https://github.com/stablyai/orca/blob/492ea6360/src/renderer/src/components/bots/groups/BotGroupChatStart.tsx ; https://github.com/stablyai/orca/blob/492ea6360/src/renderer/src/components/bots/groups/BotGroupUnaskedLine.tsx ; https://github.com/stablyai/orca/blob/492ea6360/src/renderer/src/components/bots/BotRowActivityLine.tsx
- 证据等级：source-read
- 许可证核验：MIT 许可（仅对标空群快捷开聊、未唤醒消息轻提示与实时状态行信息层级，未复制任何 Orca 源码、样式或图标资产；本仓改动均为原创 AGPL-3.0-only）。
- 借鉴点：空群直接提供可点击的 `@成员` 起手项；仅在确定未触发任何 Bot 回复时展示克制的单行提示；发言状态条同时呈现头像、当前活动与耗时。
- 不采用及原因：Orca 依赖独立桌面渲染层与 Tailwind/Radix 体系；本仓保持 `DESIGN.md` v3.0.0 `--dsw-*` / `--omnimux-*` Token 与 `dsh-ui-kit` 原语。
- 反面样本或已知限制：若对未携带 `row.route` 的旧历史消息猜测未唤醒状态会产生误报，因此本仓严格限定基于确定性 `row.route` 字段展示。

### 对标 2：omnimux-ai/omnimux-client 现状基线

- 来源：omnimux-ai/omnimux-client
- 固定版本：19881f8ad
- 证据引用：https://github.com/omnimux-ai/omnimux-client/blob/19881f8ad/plugins/plugins/omnimux-bots/src/client/GroupChatView.jsx ; https://github.com/omnimux-ai/omnimux-client/blob/19881f8ad/plugins/plugins/omnimux-bots/src/client/GroupReplyPicker.jsx ; https://github.com/omnimux-ai/omnimux-client/blob/19881f8ad/plugins/plugins/omnimux-bots/src/client/MentionInput.jsx
- 证据等级：source-read
- 许可证核验：AGPL-3.0-only（本仓既有代码，原位增量增强）。
- 借鉴点：复用 `MarkdownText`、`BotAvatar`、`formatRelativeAge`、`mentionSpans` 与既有 `data-room-event="pass"|"stopped"` 选择器。
- 不采用及原因：基线中只要消息含 `@` 即降级为简化 Markdown 丢失表格与高亮，`loadEarlier` 未锚定滚动位置，浮层定位依赖硬编码高度 `220`/`240`。
- 反面样本或已知限制：React 19 环境下直接篡改宿主组件生成的文本节点而不在 effect 清理阶段还原，存在卸载或更新触发 `NotFoundError` 的风险。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（基于现状最小改动：保持简化版 `renderSafeMarkdown` 仅补齐滚底/状态条样式） | 改动面最小、不引入 DOM 后处理 | 含 `@` 消息仍丢失 GFM 表格与代码高亮，浮层继续使用硬编码高度 `220`/`240` | Bot 回复含 `@成员` 与表格时表格退化为原始管道符文本 | 放弃 |
| 方案 B（推荐方案：复用宿主 `MarkdownText` + 可逆文本节点 `@提及` 后处理） | 与单聊渲染一致，保留表格与代码高亮，无额外依赖 | 需在 `useLayoutEffect` cleanup 逆序还原文本节点防止协调异常 | 需确保跳过 `CODE`/`PRE`/`A` 等标签避免破坏代码块与链接 | 采用 |
| 方案 C（改用猜测文本正则判断未唤醒消息） | 兼容无 `row.route` 旧消息 | 误报率高，容易把普通跟进消息误标为未唤醒 | 在群回复模式下未写 `@` 但仍唤醒管理员的消息会被错误提示 | 放弃 |

### 证伪条件与最小验证

- 推翻条件：任一现有或新增单测/E2E 失败、`verify:dsw-tokens` / `lint:i18n` / `guard:popover` / `test:ui` 检出违规、`bundle.lock.json` 或工作区元数据检查失败。
- 最小实验：先完成 `ui-demo/bots-ui-wave-b-demo.html` 亮/暗双主题与 `1440x900` / `390x844` 验证，再跑 `build:all`、`omnimux-bots` 全量单测、撤回/恢复对照验证与 `prepush:check --strict-research`。
- 原创与许可证声明：本规格、HTML 演示、`bots-ui-wave-b.e2e.test.js` 及全部改动均为本仓原创编写（AGPL-3.0-only）。

## 回归验证

### Wave B: 群聊 `回到最新 (N)` 未读增量与 `loadEarlier` 滚动锚定

- 输入范围：处于上翻态（`showJumpLatest === true`）的群聊消息流，点击 `加载更早` 追加 2 条旧消息（高度增量 200px），随后通过 `subscribeRoomEvents` 连续推送新消息并点击回底按钮；同时覆盖 `RoomMarkdownWithMentions` 表格与 `@提及` 混排、空群 4 位快捷开聊、确定性 `isUnaskedOwnerRow`、发言状态条、日期分隔、失败明细、连续 `[PASS]` 折叠、`< 960px` 收起抽屉与浮层实测高度。
- 性质：上翻态加载更早历史后 `scrollTop` 必须精确偏移高度差而不跳底；上翻态收到新消息后全部 `回到最新` 按钮必须显示真实增量计数 `(N)`，点击回底后清零。
- 属性用例：`plugins/plugins/omnimux-bots/src/client/bots-ui-wave-b.e2e.test.js`
- 撤回后失败：临时将 `GroupChatView.jsx` 中预先捕获 `const delta = rows.length - prevRowMetaRef.current.count` 的写法撤回为在 updater 回调内直接读取 `prevRowMetaRef.current.count`（该 ref 在同一次 `useLayoutEffect` 尾部被覆盖），执行 `node --test --test-name-pattern "loadEarlier preserves scroll anchor" plugins/plugins/omnimux-bots/src/client/bots-ui-wave-b.e2e.test.js` 退出码 1（`ROLLBACK_EXIT=1`，`AssertionError [ERR_ASSERTION]: Expected values to be strictly equal: '回到最新' !== '回到最新 (1)'`）。
- 恢复后通过：恢复 `delta` 预捕获后重跑同一命令退出码 0（`RESTORE_EXIT=0`，`pass 1 / fail 0`），`bots-ui-wave-b.e2e.test.js` 全部 8 条用例通过。
- 覆盖边界：JSDOM 环境不执行真实 CSS 布局与动画合成，脉冲运行点、骨架屏、表格列宽与多行公告展开的最终像素效果待 Dev 同步后目视复核。
