# 群聊输入框对齐原生 DSH InputBar

## 假设

1. 群聊阶段将独立的 `<textarea>` 输入框替换为宿主原生 DSH `InputBar`（`conversation.content` + `SessionProvider` 绑定群中继会话 `room.sessionId`），完整保留 `+`、技能、拖拽/粘贴附件、`@` 文件/会话/片段及快捷键等原生能力，同时保留 `@ 成员` 选择、成员高亮与停止控制。
2. 原生按钮触发 `@ 成员` 时，只有通过 `inputActions.captureInsertion()` 读取 `detectText` 坐标并结合当前 `[data-composer-card] [contenteditable="true"]` 内 DOM 选区判断是否替换 `@` 或前置空格，才能避免内联 Chip 导致选区偏移错位及未聚焦编辑器无法插入的问题。
3. 群中继会话向成员 Bot 转发多模态内容时，需先通过 `sessionSupportsImages` 预检已知纯文本模型以避免图像块污染会话历史，并在未列明模型于运行时异步拒绝图像（`UNSUPPORTED_CONTENT` / `MODEL_DOES_NOT_SUPPORT_IMAGES`）时将受污染成员会话轮转至 `room.segments` 后以纯文本重试。
4. 群中继 `agent/pre-step` 拦截仅接收 `source.kind` 为 `user` 或 `retry` 的真实用户输入并标记 `__roomRelayed: true`，跨插件上下文与评论注入器识别该标记后跳过二次注入，从而确保零 LLM 中继语义成立。

## 证伪方式

- 运行 `node --test plugins/plugins/omnimux-bots/src/client/RoomMentionTrigger.test.js`：若存在内联扩展 Chip 导致 `draft.length > detectText.length` 时 `GroupMentionButton` 未使用 `inputActions.captureInsertion()` 坐标或未聚焦 `[contenteditable="true"]`，则假设 2 被证伪。
- 运行 `node --test plugins/plugins/omnimux-bots/src/host/groups.test.js`：若已知纯文本模型首次投递仍收到 `image` 块，或异步 `turn/end` 返回 `UNSUPPORTED_CONTENT` 后未轮转受污染成员会话并完成纯文本降级，则假设 3 被证伪。
- 运行 `node --test plugins/plugins/omnimux-bots/src/host/index.test.js` 与 `omnimux` 注入器测试集：若缺失 `source.kind` 的消息仍被写入或 `decision.__roomRelayed` 未阻断外层上下文注入，则假设 4 被证伪。

## 验收

1. 群聊输入栏使用原生 DSH `InputBar` 渲染，保留 `+`、技能、附件栏、`@` 成员选择器、群停止按钮及跨插件 Embedded 会话协同。
2. 点击 `@ 成员` 按钮聚焦当前输入卡片编辑器，按 `detectText` 选区精度打开触发菜单，且支持 `@所有人` 与成员候选筛选及词表实时更新。
3. 多模态消息按成员模型能力预检或运行期 `UNSUPPORTED_CONTENT` 轮转降级，零 LLM 群中继严格过滤非用户输入并防外层注入器重复追加；相关测试（含 `RoomMentionTrigger.test.js`、`groups.test.js`、`host/index.test.js` 及 `omnimux` 上下文与评论注入器测试）与静态门禁全部通过。

## 回归验证

### 群聊 `@ 成员` 按钮选区偏移与编辑器聚焦

- 输入范围：群聊中继会话 `bot-room-relay-1` 内，输入栏含扩展 `clipboardText` 与内联 `@file.txt` 装饰 Chip（`draft.length` 大于 `detectText.length`），光标分别位于未聚焦编辑器末尾 `@` 后及单词中间字符后，点击 `data-omx-room-mention` 按钮。
- 性质：点击按钮先读取 `inputActions.captureInsertion()` 的 `detectText` 坐标与预聚焦 DOM 选区，自动聚焦同卡片 `[data-composer-card] [contenteditable="true"]` 编辑器，仅在紧密跟随 `@` 时回退 1 位替换 `@`，而在非空白字符后触发时保持偏移并补加前置空格。
- 属性用例：`plugins/plugins/omnimux-bots/src/client/RoomMentionTrigger.test.js`
- 撤回后失败：仅撤回 `plugins/plugins/omnimux-bots/src/client/RoomMentionTrigger.jsx` 至修复前提交 `d7122422` 后运行 `node --test plugins/plugins/omnimux-bots/src/client/RoomMentionTrigger.test.js`，结果为 2 pass / 1 fail，用例 `GroupMentionButton captures detectText offsets, detects DOM @/whitespace around inline chips, and focuses editor` 在 `RoomMentionTrigger.test.js:359` 断言聚焦计数 `0 !== 1` 失败。
- 恢复后通过：恢复 `plugins/plugins/omnimux-bots/src/client/RoomMentionTrigger.jsx` 后重跑同一命令与输入，3/3 用例全部通过，退出码为 0。

### 群成员文本模型多模态预检与污染会话轮转

- 输入范围：同一群聊同时包含支持图像的模型（`openai/gpt-4o`）、声明纯文本的模型（`deepseek/deepseek-chat`）及未声明输入模态的自定义模型（`custom/unlisted-chat`），发送纯图片附件消息并触发运行期 `turn/end` `UNSUPPORTED_CONTENT` 错误对象。
- 性质：预检通过 `sessionSupportsImages` 在首次投递前为已知纯文本模型剥离 `image` 分片而不污染或轮转会话；未声明模型在运行期返回 `UNSUPPORTED_CONTENT` 或 `MODEL_DOES_NOT_SUPPORT_IMAGES` 时，`ensureMemberSession` 将受污染会话归档至 `room.segments[botId]`，清理旧可写根目录并切换至新 clean 会话完成纯文本降级回复。
- 属性用例：`plugins/plugins/omnimux-bots/src/host/groups.test.js`
- 撤回后失败：撤回 `plugins/plugins/omnimux-bots/src/host/groups.js` 与 `plugins/plugins/omnimux-bots/src/host/runtime-config.js` 至修复前提交 `d7122422` 后运行 `node --test plugins/plugins/omnimux-bots/src/host/groups.test.js`，结果为 15 pass / 1 fail，用例 `postUserMessage supports attachment-only posts, rotates poisoned member session on reactive error, and pre-skips images for text-only models` 在 `groups.test.js:1870` 断言已知纯文本模型首次投递是否包含图像分片失败（实际 `true !== false`）。
- 恢复后通过：恢复两份源码后重跑同一命令与输入，16/16 用例全部通过，退出码为 0。

### 中继零 LLM 拦截去重与未标识来源过滤

- 输入范围：向群中继会话 `agent/pre-step` 输入混合消息数组，涵盖 `source.kind` 为 `user` 的图文消息、`omnimux-workbench` / `skill-creator` / `session-reference` 允许转发的上下文、`runtime-context` 以及缺失 `source.kind` 的未标识消息（`c-undef`）。
- 性质：中继仅转发 `source.kind` 为 `user` 或 `retry` 的真实用户消息（过滤缺 `source.kind` 与系统内部消息），转发后清零 `messages` 并打上 `__roomRelayed: true` 标记，使外层跨插件工作台、会话模型与评论注入器跳过二次注入（兄弟注入器路径同步在 `omnimux` 三个测试文件中覆盖验证）。
- 属性用例：`plugins/plugins/omnimux-bots/src/host/index.test.js`
- 撤回后失败：仅撤回 `plugins/plugins/omnimux-bots/src/host/index.js` 至修复前提交 `d7122422` 后运行 `node --test plugins/plugins/omnimux-bots/src/host/index.test.js`，结果为 47 pass / 1 fail，用例 `relay session POST /groups/:id/session + zero-LLM agent/pre-step forwards attachments & allowlisted contexts` 在 `host/index.test.js:1584` 断言 `decision.__roomRelayed === true` 失败（实际 `undefined !== true`）。
- 恢复后通过：恢复 `plugins/plugins/omnimux-bots/src/host/index.js` 后重跑同一命令与输入，48/48 用例全部通过，退出码为 0。
