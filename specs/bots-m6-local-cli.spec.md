# OmniMux Bots M6 本地 CLI 智能体接入与 MCP 审批桥（Issue #695）

本规格承接 [bots-full-ds-bot-parity.spec.md](./bots-full-ds-bot-parity.spec.md) 第 3.6 节与第 4 节 AC-9b，定义在 `omnimux-bots` 接入 Claude Code、Codex CLI 及通用 ACP（22 个内置 CLI 与自定义 `local-acp-<id>`）本地智能体、隔离 Profile、回环 HTTP/stdio MCP 团队工具桥与第 28 号工具 `omnimux_bot_approve_cli_action` 的契约、安全边界及验证方案。

## 核心设计决策

1. **三类本地驱动与纯传输分层**：
   - 从上游固定基线 `5a9dc8d3dc9e2dc22679a97e7028476ace62640c` 按 Apache-2.0 §4(b) 纳入 4 个无宿主耦合传输原语至 `plugins/plugins/omnimux-bots/src/vendor/local-agents/`：`lines.js`（64 MiB 行分帧）、`jsonrpc.js`（JSON-RPC 2.0 对端）、`mcp.js`（`127.0.0.1:0` 回环 Streamable HTTP MCP 服务端，使用 `crypto.timingSafeEqual` 校验 Bearer Token、拒收浏览器 `Origin` 请求并限制 4 MiB 请求体）、`mcp-stdio.js`（零相对导入 stdio 桥，读取 `OMNIMUX_BOTS_MCP_URL` / `OMNIMUX_BOTS_MCP_TOKEN`，支持在打包 `app.asar` 环境下解压至 `0o700` 临时目录独立执行）。
   - `src/host/local-agents/` 下全部引擎探测、进程管理、协议适配与 Tool 定义按 OmniMux 架构原创实现，使用统一 MCP 服务器标识 `omnimux_bots`（避免连字符在部分 CLI 中被改写）。
2. **DSH `0.2.3-alpha.2` `LlmAdapter` 完整适配与 Hub 桥接**：
   - `omnimux` Hub `bot-llm-bridge.js` 在 `registerLocalAgentAdapter` 将 `omnimux-bots` 注册对象包装为真实 `LlmAdapter` 子类（补全 `providerInfo`、`providerRetryPolicy`、`imageRequestPricing`、`imageRequestTarget`、`listModels`、`resolveModel`、`prepareCall`、`stream` 全部 8 个方法），并暴露 `notifyModelsUpdated` 与 `listRegisteredProviders` 避免插件直访 `ctx.llm`。
   - Hub `refreshLiveLlmSnapshot()` 过滤 `local-*` 路由，避免 Bot 本地 CLI 引擎泄漏至 Hub 全局工具模型选择器。
   - 全部 `LOCAL_AGENT_*` 错误均在 `stream()` 内部作为 `{ type: 'finish', reason: { kind: 'error', failure: { code, message } } }` 返回，避免 `normalizeLlmFailure()` 将未包装的异常折叠为 `'UNKNOWN'`；`LOCAL_AGENT_QUOTA` 优先于 `CONTEXT_WINDOW_EXCEEDED` 判定；`resolveModel()` 始终返回正整数 `contextWindow` 且仅在支持思考强度时声明非空 `reasoning.efforts`，防止 `compaction-basic` 切模失败与 `UNSUPPORTED_REASONING_EFFORT`。
   - `CodexEngine` 严格保证每个活跃会话及每次 `ask()` 单次调用拥有独立操作系统进程，防止内存线程复用旧回环 MCP 地址或跨会话环境变量污染。
3. **第 28 号工具 `omnimux_bot_approve_cli_action` 与审批不变量**：
   - 通过 `defineTool` 声明 `omnimux_bot_approve_cli_action({ action, detail? })` 并在 `dsh.manifest.json` 与 `plugins/docs/contracts/plugin-agent-tools-inventory.md` 完成 28/28 工具 1:1 登记。
   - 仅当驱动回调提供合法 `allow_once` 选项时才桥接审批卡片，绝不将「仅允许一次」静默升级为永久授权；仅当审批结果 `isError !== true` 且严格解析 JSON `{ "decision": "allow" }` 时放行，并在回传时二次复核只读权限，普通用户输入文本绝不解除待审批动作。
4. **惰性探测、`cleanEnv()`、隔离 Profile 与隐私边界**：
   - 插件激活与 `listModels()` 零子进程启动；仅用户打开设置或发起模型/刷新请求时执行受超时与进程组强杀保护的有界探测。
   - `cleanEnv()` 剥离 `OMNIMUX_`、`DSH_`、`DS_BOT_`、`DEEPSEEK_`、`ANTIGRAVITY_`、`AGY_`、`GIT_CONFIG_*`、`ELECTRON_RUN_AS_NODE` 及宿主 API 密钥；隔离 Profile 仅在未与系统/全局目录或其他 Profile 重叠且通过 Env 黑名单校验后以 `0o700` 创建，删除后进入 `retiredProfiles` 防止后续新建同 ID 静默重绑旧 Bot。
   - 用户切换 Bot 引擎（内置模型 / 本地 CLI）时自动触发分段换段（`followEngine`）并清空不适用的 `extraDirs` 与 `agentPreset`；若为隐私 Bot，界面显式告知「隐私 Bot 的内置文件与 Shell 隔离不覆盖本地 CLI 自带工具」。

## 假设

1. **Hub 与 DSH `0.2.3-alpha.2` 运行时适配充分**：通过 Hub `omnimuxBotLlmBridge` 包装 8 方法 `LlmAdapter`、暴露 `notifyModelsUpdated` / `listRegisteredProviders`、扩展 `bot-http.js` 状态映射、从 `refreshLiveLlmSnapshot()` 过滤 `local-*`，并结合 `resolveModel()` 固定正整数 `contextWindow` 与 `finish: error` 错误回传，即可在不修改 `app/deepseek-harness` 源码且不新增 `omnimux-bots` DSH `peerDependencies` 的前提下完整驱动 3 类本地 CLI 协议与 28 个工具。
2. **原生界面与打包环境等价可测**：`LocalAgentsPanel.jsx` 复用一套组件同时服务 `TeamSettingsDialog` 与 `plugins.detail.section`，配合 Node 无凭据 Fake Claude / Fake Codex / Fake ACP 夹具，能够在单测、`bot-team-ui.e2e.test.js`、双语 Golden E2E（`09-bots-m6-parity.spec.ts`）及 `dist:mac-smoke` + `verify-desktop-acceptance.mjs` 中端到端覆盖探测、Profile 隔离、MCP 调用、`omnimux_bot_approve_cli_action`、`LOCAL_AGENT_SESSION_LOST` 换段重放与 `SIGKILL` 恢复。

## 证伪方式

1. 若 `check:boundaries`、`verify:tools`、`test:agent-tools`、`verify:licenses`、`test:licenses`、`verify:plugin-load`、`verify:dsw-tokens`、`verify:package-files`、`verify:slot-contracts`、`verify:desktop-golden-policy.mjs` 或 `omnimux-bots` / `omnimux` 单测出现任一失败（包括 `llm.stream` 正则误触、`ctx.tools.get().execute` 越权、许可 SHA-256 漂移或 28 工具清单失配），即证伪对应实现或边界适配。
2. 若在 `09-bots-m6-parity.spec.ts`、已有 `08-bots-m5-parity.spec.ts` 或 `dist:mac-smoke` `--milestone m6` 打包验收中出现引擎切段失败、未经 `allow_once` 二次确认放行 CLI 动作、ASAR 下 `mcp-stdio.js` 无法拉起、`LOCAL_AGENT_SESSION_LOST` 丢消息或 `TeamSettingsDialog` 回归，即证伪当前设计已达标，须回修后重验全绿。

## 旧标准变更

- `ui-demo/bots-projects/model.test.mjs` :: `privacy invariants, privateArchives retention on delete, double-confirm release, and local CLI rollover`
  - 原断言：调用 `setBotEngine(state, 'visual', 'local-codex-cli')` 后手工调用 `nextPart` 才断言 `segments.length === 1`。
  - 变更理由：M6 正式规定在内置模型与本地 CLI 间切换引擎时自动开启新对话分段（`setBotEngine` 内部即触发换段），随后再显式调用 `nextPart` 分段数为 `2`。
  - 新期望证据：保留隐私不变量、归档保留、二次确认解除与 `setBotEngine` 后立即断言 `segments.length === 1`、再次调用 `nextPart` 后断言 `segments.length === 2` 的完整覆盖。

- `plugins/plugins/omnimux-bots/src/host/tools.test.js` :: `all 27 omnimux_bot_* tools match manifest, pass 2000-char & <0.8 Dice budgets, and contain zero middle dots`
  - 原断言：断言全量已注册工具数 `defs.length === 27`。
  - 变更理由：M6 按计划新增第 28 号本地 CLI 动作审批桥工具 `omnimux_bot_approve_cli_action` 并同步登记到 `dsh.manifest.json` 与工具契约清单。
  - 新期望证据：挂载 `installLocalAgents` 后断言 `defs.length === 28`、100% 与清单同名对齐，且满足字符长度上限、<0.8 Dice 重复度预算与无中点约束。

- `plugins/plugins/omnimux-bots/src/host/tools.test.js` :: `all 27 omnimux_bot_* tools enforce exact when-gating across Project, Member, Group Member, Group Admin, and Main Bot`
  - 原断言：校验 27 个工具在 5 类内置模型会话身份下的 `when` 门控。
  - 变更理由：M6 纳入第 28 号工具 `omnimux_bot_approve_cli_action`，并规定该工具仅在本地 CLI Bot 会话下可见、对全部内置模型会话保持隐藏。
  - 新期望证据：保留全部内置会话身份的既有精确门控断言，并新增 `local-claude-code/sonnet` 本地 CLI 会话可见第 28 号工具的正反向校验。

- `plugins/plugins/omnimux-bots/src/client/bot-team-ui.e2e.test.js` :: `5-tab BotInspector switches tabs, renders M4/M5 live controls and M6 placeholder, protects Main Bot deletion, and deletes via ConfirmModal`
  - 原断言：设置页签断言渲染 M6 占位文案 `M6 阶段启用`。
  - 变更理由：M6 已将 `BotInspector` 设置页签中的 `M6 阶段启用` 占位卡片替换为真实可用的本地 CLI 引擎状态卡与「配置本地智能体」入口。
  - 新期望证据：显式断言不再出现 `M6 阶段启用`，校验渲染「本地智能体」「内置模型」「配置本地智能体」，并新增 M6 `LocalAgentsPanel` / `TeamSettingsDialog` / 隐私披露专项 UI 用例。

- `plugins/plugins/omnimux-bots/src/host/privacy.test.js` :: `HTTP-only private flag: omitted from AI tool schemas, rejected in tool execute, accepted via HTTP`
  - 原断言：断言全量已注册工具数量 `assert.equal(h.tools.size, 27)`。
  - 变更理由：M6 新增第 28 号本地 CLI 动作审批桥工具 `omnimux_bot_approve_cli_action`，该工具同样不接受 AI 传入 `private` 参数。
  - 新期望证据：保留 `private` 参数省略、工具执行拒绝与 HTTP 设置私钥隔离的既有断言，并验证 28 个工具均不含 `private` 属性。
