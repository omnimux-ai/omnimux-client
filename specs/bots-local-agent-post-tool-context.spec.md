# 本地智能体工具结果后置上下文与桌面 Golden E2E 轮次判定修复

## 问题背景

`omnimux:task-anchor` 启用后，工具调用结果写入会话时会在下一次请求前于 `role: 'tool'` 消息之后追加 `role: 'user'` 的 `runtime-context` 快照（`<system-reminder>` 包裹），宿主也可能在工具结果后追加 `developer` 或 `system` 更新。

- `omnimux-bots` 的本地智能体适配器此前反向扫描 `trailingTools` 时遇到任意非 `tool` 角色即中断，导致工具回执或权限审批结果被忽略，待决 waiter 按 fail-closed 关闭当前 CLI 会话并将后置 `<system-reminder>` 当作新用户提示转发。
- 桌面 Golden E2E 的 `bots-m2-flow.ts` 与 `bots-m3-flow.ts` 局部 `getMessagesAfterLastUser()` 未跳过 `<system-reminder>`、`<ui_context>` 与注入记忆消息，导致首轮工具调用后 `countToolsAfterLastUser()` 归零并重复触发同参数工具调用，命中宿主死循环守卫。

## 修复方案

1. `plugins/plugins/omnimux-bots/src/host/local-agents/adapter.js` 复用 `isContextOnlyMessage` 与 `isSnapshotContextSource`，在反向收集 `trailingTools` 时仅跳过 `system`、`developer` 与非唤醒上下文消息；仍严禁跳过唤醒型 `user` 消息，且不得跨过 `assistant` 边界。结算工具后按 `nonSystemIdx >= live.sentCount` 保留工具结果后或穿插在多条工具结果之间的增量非快照上下文（如静默备注）到 `live.pendingContext`，不重复注入快照。
2. `app/dsh-desktop-next/e2e/support/scripted-gateway.ts` 导出共享的 `extractMessageText`、`stripSystemReminders`、`isInjectedMemoryMessage`、`getTurnPromptText`、`getMessagesAfterLastUser`、`countToolsAfterLastUser` 与 `getToolResultsAfterLastUser`，在 `bots-m2-flow.ts`、`bots-m3-flow.ts`、`bots-m4-flow.ts` 与 `bots-m5-flow.ts` 中统一复用。

## 回归验证

### 本地智能体工具结果后置上下文截断

- 输入范围：`local-claude-code` 会话在 MCP 工具调用或权限审批 `role: 'tool'` 结果之后紧随 `runtime-context` 快照、`developer` `tool-registry` 更新或 `omnimux-bots` 静默备注，以及两条 `role: 'tool'` 结果之间穿插增量静默备注；负样本包含 `role: 'tool'` 之后的唤醒型 `role: 'user'` 消息，以及 `assistant` 边界前存在历史 `role: 'tool'` 但当前仅返回 `runtime-context` 的响应。
- 性质：后置非唤醒上下文不得阻断待决 MCP 或权限 waiter 结算，工具结果后与多条工具结果之间的增量非快照上下文在下一用户轮各保留一次且快照不重复注入；唤醒型用户消息与跨 `assistant` 边界的缺失工具结果必须维持 fail-closed，不得返回 `PERM_RESULT:allow`。
- 属性用例：`plugins/plugins/omnimux-bots/src/host/local-agents/local-agents.test.js`
- 撤回后失败：运行 `node --test --test-name-pattern="trailing runtime-context" plugins/plugins/omnimux-bots/src/host/local-agents/local-agents.test.js`，`mcpTurn2.text` 返回 `'Fake Claude (sonnet): User: <system-reminder> [OmniMux task anchor] Last tool: omnimux_bot_list_directory </system-reminder>'`，断言未匹配 `/MCP_OK\(omnimux_bot_list_directory,tools=1,hasApprove=false,isError=false\):README\.md/`（exit 1）。
- 恢复后通过：运行 `node --test plugins/plugins/omnimux-bots/src/host/local-agents/local-agents.test.js`，14/14 全部通过（fail 0，cancelled 0，skipped 0，exit 0）。

### 桌面 E2E 轮次工具计数被后置提醒清零

- 输入范围：包含 `role: 'tool'` 后紧随 `<system-reminder>`、`<ui_context>` 与注入记忆 `role: 'user'` 消息的请求列表，以及包含新唤醒用户消息和纯上下文消息的边界样本。
- 性质：后置提醒和注入记忆不得覆盖当前轮提示词或清空工具计数；新的唤醒用户消息必须重置工具计数；全部为上下文消息时回退到 `req.lastUserText`。
- 属性用例：`app/dsh-desktop-next/tests/scripted-gateway-turn-helpers.spec.ts`
- 撤回后失败：原 `bots-m2-flow.ts` / `bots-m3-flow.ts` 的局部 `getMessagesAfterLastUser()` 未跳过 `<system-reminder>`，在桌面 Golden E2E 中 `05-bots-m2-parity.spec.ts` 与 `06-bots-m3-parity.spec.ts` 均于 Turn 2 报错 `400: No scripted chat rule matched prompt: You are repeating the exact same tool call with identical arguments.`。
- 恢复后通过：运行 `cd app/dsh-desktop-next && corepack yarn vitest run tests/scripted-gateway-turn-helpers.spec.ts`，3/3 全部通过（Duration 1.72s，tests 6ms，exit 0）；端到端 Golden E2E `05`/`06`/`09` 由本 PR 触发 CI `Desktop Golden E2E (Ubuntu Xvfb)` `lane=full` 验收（本机实跑时宿主机 load avg 351 导致插件冷启超 30s 等待上限，未进入业务步骤）。
