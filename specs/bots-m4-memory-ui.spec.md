# OmniMux Bots M4 长期记忆前端面板（SM3）

本规格承接 `specs/bots-full-ds-bot-parity.spec.md` §3.3（M4 记忆前端面板与双入口挂载），记录 SM3 交付 `MemoryPanel.jsx`、13 个 store 路由与双入口测试替换的契约与旧标准变更。

## 假设

1. **宿主与包边界契约不变**：`plugins/plugins/omnimux-bots/src/client/MemoryPanel.jsx` 仅消费 `dsh-ui-kit`、已验证导出的 `@deepseek-ai/dsh-client-ui-primitives` 图标与宿主 allowlist 语义化 `--dsw-alias-*` / `--dsw-specific-*` Token，即可同时在 `BotInspector`（Bot 自有/团队记忆）与 `GroupDrawer`（群聊记忆）稳定挂载，并通过 `UI01`–`UI12`、`verify:dsw-tokens` 与 `guard:popover`。
2. **M4 HTTP 与事件契约完备**：SM2 宿主暴露的 13 个 `/omnimux/bots/memory*` 端点与 `BOTS_MEMORY_CHANGED` 事件可支撑摘要轮询、条目增删改/置顶/分层/Portal 移动、整理批撤销、分页历史恢复、自动召回配置与问答栏完整闭环。

## 证伪方式

1. 若 `corepack pnpm --dir plugins --filter omnimux-bots test`、`verify:dsw-tokens`、`guard:popover`、`verify-test-standard-declarations.mjs` 或 `auto-qa-gate.mjs` 任一失败，或 Chromium 实测在 `1440x900`/`390x844` 亮暗主题下出现横向溢出、透明浮层、中点 `·` 或控制台错误，即证伪当前实现达标。

## 旧标准变更

因 `specs/bots-full-ds-bot-parity.spec.md` 在 `origin/main` 已存在同一测试名在 M2 阶段的旧标准变更声明（`M2 阶段接入` 占位替换），根据 `plugins/scripts/verify-test-standard-declarations.mjs` 的单文件差集口径，在此独立记录 M4 SM3 对该用例 M4 占位的正式替换：

- `plugins/plugins/omnimux-bots/src/client/bot-team-ui.e2e.test.js` :: `5-tab BotInspector switches tabs, honors M4/M5/M6 placeholders, protects Main Bot deletion, and deletes via ConfirmModal`
  - 原断言：`assert.match(h.container.textContent, /M4 阶段接入/)`（M1–M3 阶段尚未交付 M4 记忆面板时的诚实占位文案）。
  - 变更理由：M4 SM3 已正式交付 `MemoryPanel.jsx` 并挂载至 `BotInspector` 记忆标签页（同时更新分段页 `m4SegmentsPlaceholder` 说明跨分段检索已上线），移除 `M4 阶段接入` 占位文案。
  - 新期望证据：保留 `tabs[0..4]`、分段 `/第 1 段/` 与 `/第 2 段/`、M5/M6 占位及主 Bot 删改保护断言，并将记忆标签页断言更新为验证真实 `MemoryPanel` 加载摘要、条目、历史、配置与问答交互且不含 `M4 阶段接入`。
