# 有状态本地 CLI（ACP）模型通道第 1 期：连续对话与防截断

- 关联工单：[#1886](https://github.com/omnimux-ai/omnimux-client/issues/1886)
- 前置基线：[acp-stateful-channel-governance.spec.md](acp-stateful-channel-governance.spec.md)（[#1870](https://github.com/omnimux-ai/omnimux-client/issues/1870) / PR #1872）
- 关联契约：[local-agent-connection.md](../plugins/docs/contracts/local-agent-connection.md)、[plugin-security-boundaries.md](../plugins/docs/contracts/plugin-security-boundaries.md)
- 当前范围：第 1 期（主聊天 4 个已登记 ACP 品牌 `antigravity`、`cursor`、`grok`、`qwen` 切换至 `stateful-delta`）

## 假设

1. 在不改动 `app/deepseek-harness` 子模块、不引入新运行时 npm 依赖的前提下，通过新增纯逻辑预算与增量规划模块（`acp-prompt-budget.js`）、零同步 I/O 异步会话索引存储（`acp-session-store.js`）与常驻进程池（`acp-session-pool.js`），并在 `cli-registry.js` 将 4 个 ACP 品牌统一切换至 `sessionMode: 'stateful-delta'`，即可消除每轮冷启动与全量 JSON 重放引发的约 192 KiB 尾部静默截断，确保末尾用户提问始终完整送达。
2. 在 `AcpCliAdapter.resolveModel()` 返回嵌套 `context: { contextWindow }`（与真实 DSH `LlmRuntime.normalizeModelInfo` 契约一致），并将 `purpose: 'compaction'` 路由至隔离的一次性临时会话且仅在该用途放行 `maxTokens`（超限返回 `CONTEXT_WINDOW_EXCEEDED`），即可恢复 DSH 自动压缩联动而不破坏普通文字工具对 `maxTokens` 的既有拒收契约。
3. 以 `${role}:${sha256(normalizedText)}`（不依赖未知的未来 DSH `MessageId`）维护发送游标 `deliveredKeys`，并对重复技能目录与环境快照去重，即可准确识别云端模型插队（含历史 `tool-call`/`tool` 投影）、原地历史分叉与系统指令变更，配合重启后的 `session/resume` / `session/load` 与受控交接摘要降级，以及未输出前中止/报错游标回滚，保证连续对话状态一致且零残留进程。

## 证伪方式

1. 若 `acp-channel-contract.test.js` 在 5 轮连续对话与 229 → 197 → 183 技能目录刷新场景下仍出现超过 `maxPromptBytes`、多次 `session/new`、或末尾用户哨兵丢失，或未输出前取消后重试丢失/重复投递消息，或跨模型含 `tool-call`/`tool` 历史切换时仍抛 `UNSUPPORTED_CONTENT`，则第 1 期状态机与防截断假设不成立。
2. 若在真实 `@deepseek-ai/dsh-llm` `LlmRuntime` 上调用 `resolveModelInfo()` 未保留 `context.contextWindow`，或 `purpose: 'compaction'` 带 `maxTokens` 被误拒或污染主聊常驻会话游标，或超限压缩输入未能抛出 `CONTEXT_WINDOW_EXCEEDED`，或普通文本工具带 `maxTokens` 回归被放行，则自动压缩兼容假设不成立。
3. 若静态门禁 `verify-local-cli-acp-contract.mjs` 在新增模块中检出 `fs.*Sync`、缺失进程组清理、非空 `clientCapabilities` 或遗漏 `session/request_permission` 拒绝，或隔离 Dev 真机验收发现残留子进程/临时目录或 192 KiB 截断未消除，则交付假设不成立。

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：architecture, contract, security
- 决策边界：本阶段（第 1 期）实现主聊天 `antigravity`、`cursor`、`grok`、`qwen` 4 个 ACP 品牌的常驻进程池、增量游标、快照去重、嵌套 `context.contextWindow` 上报、隔离自动压缩、180 KiB 发送前硬保护、异步持久化恢复、未输出回滚与跨模型/撤回交接；不修改 `app/deepseek-harness`，不新增 npm 依赖，回环 MCP 业务工具桥与图片输入留待第 2 期。

### 对标 1：stablyai/orca

- 来源：stablyai/orca
- 固定版本：aef476d11747db19b3b80dd01b8f7d3dd1814e8d
- 证据引用：https://github.com/stablyai/orca/blob/aef476d11747db19b3b80dd01b8f7d3dd1814e8d/src/main/antigravity/acp/antigravity-acp-launch-spec.ts ; https://github.com/stablyai/orca/blob/aef476d11747db19b3b80dd01b8f7d3dd1814e8d/src/main/acp/launch/acp-session-meta.ts ; https://github.com/stablyai/orca/blob/aef476d11747db19b3b80dd01b8f7d3dd1814e8d/src/shared/native-chat/transcript/agent-session-handoff-context.ts
- 证据等级：source-read
- 许可证核验：MIT；仅参考轻量恢复优先级（`session/resume`）、仅在 `session/new` 附加 `_meta.antigravity.systemPrompt.append` 并在恢复时跳过、以及跨代理 36,000 字符交接摘要预算原则，本仓代码全部原创编写（AGPL-3.0）。
- 借鉴点：Antigravity 优先 `session/resume`；首次建会话通过 `_meta.antigravity.systemPrompt.append` 注入系统提示词且恢复时不重传；跨模型/分叉切换走受控预算摘要交接。
- 不采用及原因：不迁移至独立外部会话引擎，保留 DSH 作为主聊天统一历史真源、压缩编排与插件工具调度中心。
- 反面样本或已知限制：若实机 CLI 拒绝 `session/new` 携带 `_meta.antigravity.systemPrompt.append`，须退回首轮消息内联系统指令，不能放宽安全启动参数。

### 对标 2：dannndouglas/dsh-antigravity-acp

- 来源：dannndouglas/dsh-antigravity-acp
- 固定版本：v0.3.9（核查日期 2027-01-02）
- 证据引用：https://github.com/dannndouglas/dsh-antigravity-acp
- 证据等级：official-doc
- 许可证核验：开源社区 DSH 插件；仅参考其 180 KiB 前置护栏与保守 `contextWindow` 触发自动压缩的公开说明，未引入依赖或复制源码。
- 借鉴点：将 Antigravity 约 192 KiB 静默尾部截断前移为 180 KiB 发送前硬保护与 110,000 保守上下文容量。
- 不采用及原因：不依赖第三方单品牌插件；OmniMux 需在单一注册表内统一覆盖 4 个 ACP 品牌并复用自有清理与权限边界。
- 反面样本或已知限制：单品牌方案未处理 OmniMux 的云端工具历史互切与 Qwen/Cursor/Grok 差异化参数。

### 对标 3：omnimux-bots 本地代理有状态适配器

- 来源：omnimux-ai/omnimux-client
- 固定版本：7cf882d80
- 证据引用：plugins/plugins/omnimux-bots/src/host/local-agents/adapter.js ; plugins/plugins/omnimux-bots/src/host/local-agents/acp.js
- 证据等级：source-read
- 许可证核验：AGPL-3.0（本仓自有源码，同源对齐）。
- 借鉴点：常驻 worker 会话复用、`session/load` 重放静默排空、未输出取消游标回滚、`usage_update` 解析以及辅助一次性调用隔离策略。
- 不采用及原因：第 1 期暂不合并主聊天与 Bots 两套运行时源码，待第 2 期连同回环 MCP 工具桥统一评估收敛。
- 反面样本或已知限制：Bots 侧假设会话固定绑定单一代理，不覆盖主聊天云端/本地自由互切与撤回分叉重对齐。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（仅先切换 `antigravity`，其余 3 品牌暂留 `stateless-replay`） | 缩小首轮变更范围 | 双轨运行期维护成本高，其余品牌仍受重复技能目录膨胀与无 `context.contextWindow` 影响 | 在同一通用引擎下分批切换无法省去架构设计复杂度 | 放弃 |
| 方案 B（推荐方案：4 个 ACP 品牌同步切换 `stateful-delta`，保留 Qwen `--chat-recording=false` 与现状安全模式策略，隔离自动压缩） | 单套通用引擎统一覆盖，品牌差异全收口在注册表，零 `~/.qwen` 录屏污染，兼容性与安全性平衡最佳 | 未登录的其余品牌依赖高保真协议夹具验证（须明确标注未真机实测） | 若真实 `agy` 拒绝 `_meta` 或不支持多轮会话复用，须按重规划条件回退 | 采用 |
| 方案 C（移除 Qwen `--chat-recording=false` 并在所有品牌强制 `requireSafeMode: true`） | Qwen 支持原生跨重启 `session/load`，表面策略统一 | 污染用户 `~/.qwen` 对话历史；部分 CLI 带沙箱参数启动后不回传 `mode` 列表会导致误拒正常版本 | 正常安装的 `antigravity`/`grok`/`qwen` 特定版本会无故报 `UNSUPPORTED_OPTION` | 放弃 |

### 证伪条件与最小验证

- 推翻条件：任一契约测试（8 类矩阵）失败、真实 `LlmRuntime` 丢弃 `context.contextWindow`、`purpose: 'compaction'` 污染主会话或普通请求误放行 `maxTokens`、新增模块引入 `fs.*Sync` 或泄漏进程树/临时目录、或真机验证复现 192 KiB 截断。
- 最小实验：运行 `verify-local-cli-acp-contract.mjs`、其单测、`acp-prompt-budget.test.js`、`acp-session-store.test.js`、`acp-channel-contract.test.js`（含真实 `LlmRuntime`）、`qwen-cli-execute.test.js`、`corepack pnpm --dir plugins --filter omnimux test`、`cli-reasoning-compat.test.mjs`、`prepush-check.mjs --strict-research`，以及本机隔离 `agy` 实测与合后隔离 Dev 4 项验收。
- 原创与许可证声明：第 1 期全部新增模块、契约更新、门禁加固与测试均为本仓原创编写（AGPL-3.0），未复制第三方源码或资产。

## 已拍板产品决策

1. **4 品牌同步切换**：`antigravity`、`cursor`、`grok`、`qwen` 全部切为 `sessionMode: 'stateful-delta'`。
2. **Qwen 保持无本地录屏**：保留 `--chat-recording=false`，运行期 10 分钟内常驻复用；重启或闲置回收后 `session/load` 失联即平滑降级为受控交接摘要 + `session/new`。
3. **安全模式口径**：`cursor` 保持 `requireSafeMode: true`；`antigravity`、`grok`、`qwen` 维持启动沙箱/只读参数 + 上报 `mode` 即锁定不回退 + 无条件拒绝 `fs/*`、`terminal/*` 与 `session/request_permission`。

## 验收标准

1. `node plugins/scripts/verify-local-cli-acp-contract.mjs` 与 `node --test plugins/scripts/verify-local-cli-acp-contract.test.mjs` 全部通过。
2. `corepack pnpm --dir plugins run build:all`、`corepack pnpm --dir plugins --filter omnimux test`、`node --test app/scripts/cli-reasoning-compat.test.mjs` 与 `node scripts/prepush-check.mjs --strict-research` 全部通过。
3. 8 类契约测试全绿且零 `skip`/`only`/`todo`。
4. 隔离 Dev 真机完成 4 项验收（见 [governance spec](acp-stateful-channel-governance.spec.md#第-12-期隔离-dev-真机验收清单)），未登录品牌如实标注验证层级。

## 旧标准变更

- `plugins/plugins/omnimux/src/agents/qwen-cli.test.js` :: `Qwen adapter selects the exact ACP ID and streams role-preserving conversation text`
  - 原断言：`resolveModel('qwen-cli', model)` 返回对象不包含 `context` 字段。
  - 必须改的理由：DSH `LlmResolvedModelInfo` 契约要求适配器通过嵌套 `context: { contextWindow }` 上报上下文容量（顶层 `contextWindow` 会被 `LlmRuntime.normalizeModelInfo` 忽略），第 1 期为全部带 `defaultContextWindow` 的注册品牌补齐该字段。
  - 新期望证据：断言补充 `context: { contextWindow: 128_000 }`（对应 `cli-registry.js` 中 `qwen` 的声明值），并由 `acp-llm-runtime-contract.test.js` 经真实 `@deepseek-ai/dsh-llm` `LlmRuntime.resolveModelInfo()` 验证通过。
- `plugins/plugins/omnimux/src/agents/acp-channel-contract.test.js` :: `all registered ACP brands declare Step 0 governance metadata and Antigravity stays below 192 KiB cliff`
  - 原断言：第 0 步校验 `sessionMode` 为 `'stateless-replay'` 或 `'stateful-delta'`。
  - 必须改的理由：第 1 期将 4 个 ACP 品牌全部切换为 `'stateful-delta'` 并扩展为 8 类契约矩阵用例（重命名为 `category 1` 以便与矩阵序号一一对应）。
  - 新期望证据：`category 1` 严格要求所有已登记 ACP 品牌 `sessionMode === 'stateful-delta'` 且保留 Antigravity `<= 180 KiB` 封顶、`resumePreference: 'resume'`、`systemPromptMeta: 'antigravity'`。
- `plugins/plugins/omnimux/src/agents/acp-channel-contract.test.js` :: `reversibility control: 192 KiB truncating fixture drops trailing user prompt when stateless payload exceeds 192 KiB`
  - 原断言：经 `AcpCliAdapter` 的旧全量重放路径复现 192 KiB 尾部截断。
  - 必须改的理由：第 1 期已上线去重与预算保护，`AcpCliAdapter` 不再发出超过 180 KiB 的重复技能目录载荷；重命名为 `category 2`，改为直接向 192 KiB 截断夹具发送未去重旧版 JSON 载荷复现尾部截断，同时对比新适配器对同一超限载荷保住末尾用户哨兵。
  - 新期望证据：`category 2` 双向证伪均已实测通过。
- `plugins/plugins/omnimux/src/agents/acp-channel-contract.test.js` :: `payloads within Antigravity 180 KiB budget preserve trailing user message intact`
  - 原断言：验证 180 KiB 内单条载荷不丢失末尾用户提问。
  - 必须改的理由：已由 `category 2`（超限输入经预算保护压至 `<= 180 KiB` 且末尾哨兵完整）与 `category 5`（4 品牌 5 轮技能目录刷新去重）更严格地覆盖。
  - 新期望证据：`category 2` 与 `category 5` 全部通过。
- `plugins/plugins/omnimux/src/agents/acp-channel-contract.test.js` :: `security boundary: adapter rejects native fs, terminal, and permission escalation requests`
  - 原断言：仅覆盖一次性会话拒绝敌对 `fs/*`、`terminal/*` 与 `session/request_permission`。
  - 必须改的理由：重命名为 `category 3` 并扩展为同时覆盖一次性会话与常驻多轮会话。
  - 新期望证据：`category 3` 全部通过。
- `plugins/plugins/omnimux/src/agents/acp-channel-contract.test.js` :: `lifecycle cleanup: temporary session cwd is removed and child exits on mid-turn abort`
  - 原断言：仅覆盖中途取消清理。
  - 必须改的理由：重命名为 `category 4` 并扩展为覆盖中途取消、闲置回收、`disposeSession` 与 `dispose`。
  - 新期望证据：`category 4` 全部通过。
- `plugins/plugins/omnimux/src/agents/acp-channel-contract.test.js` :: `phase-1 readiness gate: stateful-delta brands declare contextWindow and survive multi-turn skill refresh under budget`
  - 原断言：第 0 步预留断言误写了顶层 `info.contextWindow`。
  - 必须改的理由：真实 DSH `LlmResolvedModelInfo` 使用嵌套 `info.context.contextWindow`；重命名为 `category 5` 并改为校验 `info.context?.contextWindow`、5 轮单会话复用、技能目录刷新去重、`_meta` 仅首轮附加及 `usage` 输出。
  - 新期望证据：`category 5` 与 `acp-llm-runtime-contract.test.js` 全部通过。
