# 缓存安全上下文迁移、长任务状态锚点与缓存命中遥测（#1363）

Status: active

## 目标与范围

1. **预算与非门控动态段审计**：在 `plugins/packages/host-kit/src/tools.js` 为 `createDomainGatedPromptText` 返回函数打上 `__omnimuxDomainGated` 标记；在 `plugins/scripts/agent-tools-suite/budget.mjs` 单独统计 `sectionChars` 与 `contextChars`，并输出 `nonGatedDynamicSections`。
2. **可变动态提示词迁至缓存安全通道（`systemPrompt.context`）**：将 `omnimux-browser`（`tool:bridge-browser`）、`omnimux-bots`（`omnimux-bot-memory`）与 `omnimux-market`（`plaza:attached-expert`、`plaza:trial-skill`）迁至 `systemPrompt.context(..., { interpolate: false })`（仅在旧桩缺少 `.context` 时回退 `.section`），避免动态状态改写已缓存系统提示词前缀。
3. **长任务状态锚点（`omnimux:task-anchor`）**：新增 `plugins/plugins/omnimux/src/session/task-anchor.js`，以有界 LRU（≤ 64 会话，`session/disposed` 清理）维护激活领域、固定模型与最近错误恢复提示（硬上限 600 字符，冷启动空会话 0 字符），通过 `required: true, interpolate: false` 注册至 `systemPrompt.context`（不新增 `ctx.provide` 服务）。
4. **缓存命中遥测（`cache-telemetry.js`）**：新增 `plugins/plugins/omnimux/src/session/cache-telemetry.js`，监听 `session/event` 的 `assistant/message`，按 DSH disjoint `TokenUsage` 口径（`cacheReadTokens / (inputTokens + cacheReadTokens + cacheWriteTokens)`）计算会话与全局命中率，仅输出数值与截断会话前缀，绝不记录正文或密钥（不新增 `ctx.provide` 服务）。

## 旧标准变更

- `plugins/plugins/omnimux-browser/tests/composition.spec.ts` :: `boots the bridge, authenticates over a real socket, and drives real gateway RPCs`
  - **原标准**：断言 `tool:bridge-browser` 注册在 `assemble().sections`。
  - **新标准**：`tool:bridge-browser` 已迁至缓存安全的 `systemPrompt.context`，优先读取 `assemble().contexts`（兼容回退 `.sections`）。
- `plugins/plugins/omnimux-browser/tests/composition.spec.ts` :: `keeps browser tool visibility and prompt text aligned across disconnect and reconnect`
  - **原标准**：断言 `tool:bridge-browser` 注册在 `assemble().sections`。
  - **新标准**：同上，优先读取 `assemble().contexts`。
- `plugins/plugins/omnimux-bots/src/host/memory.test.js` :: `M4 memory 3-scope CRUD, overflow to earlier.md, secret & 14-day re-add guards, and private journal isolation`
  - **原标准**：测试 `omnimux-bot-memory` 从 `h.promptSections` 读取。
  - **新标准**：`omnimux-bot-memory` 已迁至 `systemPrompt.context`，测试从 `h.promptContexts` 读取并保留 `order: 10320` 与 `interpolate: false` 断言。
- `plugins/plugins/omnimux-bots/src/host/memory.test.js` :: `M4 1v1 and group memory reviews execute on idle, exclude im:/api:/via:/system, fence untrusted text, and persist entries`
  - **原标准**：测试 `omnimux-bot-memory` 从 `h.promptSections` 读取。
  - **新标准**：`omnimux-bot-memory` 已迁至 `systemPrompt.context`，测试从 `h.promptContexts` 读取。
- `plugins/plugins/omnimux-market/src/tests/host-cordis-root.test.ts` :: `plaza:trial-skill falls back to omnimuxBots.roomSessionForMemberSession for group member turns`
  - **原标准**：测试 `plaza:trial-skill` 从 `sections` 数组读取。
  - **新标准**：`plaza:trial-skill` 已迁至 `systemPrompt.context`，测试从 `contexts` 数组读取并新增 `interpolate === false` 断言。

## 验收标准

1. `task-anchor.test.js`、`cache-telemetry.test.js`、隔离 `apply.test.js`、`omnimux-bots` `memory.test.js`、`omnimux-browser` `composition.spec.ts`、`omnimux-market` `host-cordis-root.test.ts` 与 `omni-agent-tool-activation.test.ts` 均通过。
2. `build:all`、`typecheck`、`test-agent-tools.mjs --budget` 与 `prepush:check` 均通过。
