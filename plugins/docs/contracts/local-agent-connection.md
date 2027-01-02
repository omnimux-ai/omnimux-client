---
title: "本机 CLI 接入"
id: "contract-local-agent-connection"
type: "contract"
status: "living"
authority: "L1"
date: "2026-11-24"
updated: "2027-01-02"
---

# 本机 CLI 接入

## CLI 启动

Host 从当前 PATH 和常见的用户安装目录解析 CLI。版本检查、授权探测、CLI 模型探测、登录和文字执行使用相同的可执行文件解析与扩展 PATH。macOS 后台登录直接传递程序和参数。 [启动配置](../../plugins/omnimux/src/agents/local.js) [登录启动](../../plugins/omnimux/src/agents/auth.js)

列表发现与慢速模型探测分离：`GET /omnimux/agents?models=cached` 仅返回安装状态、版本、轻量非 ACP 登录态与未过期的内存缓存模型（ACP 展示缓存上限 30 秒），缓存未命中时标记 `modelsSource: 'pending'` 且不启动模型或 ACP 子进程，也不会凭 `pending` 状态停用已有的 `cliOwned` 订阅路由。单项按需探测走 `GET /omnimux/agents/models?id=<id>[&refresh=1]`，与既有鉴权和源校验一致，并发读取共享同一个在途探测；Host 挂载后延迟预热已安装的 ACP、已登录、可复用或已配置品牌，并在卸载时取消定时器与中止信号。默认 `GET /omnimux/agents` 仍保持完整探测语义。

Terminal 回退沿用 Host HOME 和 CLI Profile 设置，清除 Host 未设置的 Profile 覆盖项。Codex 文字执行在临时工作目录启动，关闭标准输入，完成后清理工作目录。

## 授权和主聊天连接

首次引导可以复用本机 CLI 授权，也可以在应用内登录。复用授权时先注册对应账号的 CLI 模型。Hub 优先读取 DSH `modelController.catalog()`（旧宿主兼容回退 `sessionController.modelCatalog()`），核对目标渠道至少有一个可选模型后才完成连接。 [Host 模型目录](../../plugins/omnimux/src/host/http.js) [CLI 模型来源](../../../specs/cli-model-catalog.spec.md)

| 入口 | 成功结果 | 可恢复失败 |
| --- | --- | --- |
| `POST /omnimux/agents/import-auth` | 返回 `connected: true`、渠道和可选模型 | CLI 未报告有效账号模型时返回 HTTP 422 `cli-models-unavailable`。已注册模型尚未出现在主聊天时返回 HTTP 503 `composer-models-unavailable` |
| `POST /omnimux/agents/oauth/start` 与状态查询 | 授权尝试完成为 `authorized` 和 `connected: true` | 目标目录为空时，尝试进入 `failed` 并带 `composer-models-unavailable` |
| `POST /omnimux/agents/select`，`requireComposer: true` | 保存本机助手设置并返回 `composerConnected: true` | 目标目录为空时返回 HTTP 503 `composer-models-unavailable` |

目录未就绪时保留已保存的授权，界面显示「待连接」，用户可通过 `agents/select` 重试。CLI 自管授权的助手先启用 ACP 路由，等相应模型可选时才完成连接。设置发生版本冲突时保留原主聊天默认模型，HTTP 写入口返回 409，OAuth 尝试报告失败。

连接入口在助手设置保存后更新主聊天默认模型，可通过 `setAsDefault: false` 关闭该更新。默认模型开始写入后，OAuth 等待写入结果，状态返回 `cancellable: false`。写入失败时返回 `composer-default-unavailable`，首次引导保留重试入口。 [Agent 路由](../../plugins/omnimux/src/agents/http.js)

OAuth 按发起入口恢复。切换入口并发起新授权时，替换仍可取消的旧尝试。旧尝试正在保存默认模型时，新请求返回 409，允许稍后重试。

首次引导写入助手设置时记录待完成状态。返回上一步或重开界面仍可继续，直到运行模式保存成功。此前已配置的档案仍按已有配置进入主界面。 [首次引导](../../plugins/omnimux/src/client/NativeRuntimeSetup.jsx)

## 文字工具的 CLI 设置

已安装的 CLI 可通过 `POST /omnimux/agents/select`（`requireComposer: false`）独立保存本机文字执行配置（后端兼容保留）。设置页顶部的用途选择器仅覆盖媒体生成场景（`image`、`video`、`audio`），不再渲染「文字工具」与「素材理解」分流下拉框；桌面端后台文字工具默认跟随当前会话模型，或由 `omnimux.toolModel` 显式覆盖。

已授权主聊天时，设置页仍查询本机 CLI 的登录状态。CLI 已退出且提供登录入口时，可先完成本机登录再保存配置。

设置页的授权导入、应用内登录和主聊天默认使用 `composerOnly: true`，保留文字工具已保存的设置。重新授权或重试时，同渠道的主聊天默认模型仍可选就继续使用。扫描返回的 `subscription.isChatDefault` 指示该渠道是否已是主聊天的有效默认渠道。 [设置面板](../../plugins/omnimux/src/client/RuntimeModeSection.jsx) [文字工具契约](plugin-agent-tools-inventory.md#31-omnimux执行中枢-hub)

只有账号授权的助手在设置页显示主聊天模型。默认使用自动选择，同渠道的当前默认模型仍可选时继续沿用。用户也可显式选择聊天默认模型，重扫后选中的模型不可用时提示重新选择，提交后由 Host 返回 422 `composer-model-unavailable` 并保留原默认。

## CLI 自管授权

Cursor Agent、Antigravity CLI 和 Grok Build 的登录由厂商 CLI 完成。macOS 可从本机助手打开登录终端。无法启动登录终端的平台可使用界面提供的厂商命令。登录完成后，用户可连接主聊天或独立保存本机文字工具。

| 品牌 | 登录 | 文本会话 |
| --- | --- | --- |
| Cursor Agent | `cursor-agent login` | `cursor-agent acp` |
| Antigravity CLI | `agy acp --login` | `agy acp` |
| Grok Build | `grok login` | `grok agent stdio` |

探测检查厂商程序的身份。只有别名指向已识别的 Cursor Agent（沿用 `CURSOR_DATA_DIR` / `XDG_CONFIG_HOME`）或 Grok 可执行文件（沿用 `GROK_HOME`）时才接受 `agent`。手动登录命令也使用已验证的绝对路径和启动配置。厂商 CLI 保管授权，`subscription.usesLocalCli` 表示该品牌具备本机聊天适配器，`routeConfigured` 表示已启用线路。普通设置扫描重新核验新品牌的授权，未获授权时隐藏模型。基于 ACP 会话核验授权的目录结果在后台最多复用五秒。

接入同类 CLI 时，在品牌能力表声明可执行文件、授权和 ACP 参数，复用 Host 的文本适配器。订阅类与本机 CLI 模型目录同步时保留标准化后的 `reasoningEfforts`（过滤超出 DSH 枚举的等级如 Codex `ultra`，并将 `none` 映射为 `off`；上游显式关闭或仅返回 `none`/空集合时写为 `reasoningEfforts: false` 避免内置目录误开）、`contextWindow` 与 `input` 模态，并在状态刷新接口比对 `llm-pi-ai` `user` 写入层（回退 `base`）的模型数组深相等，确保旧档案可升级且在真实配置默认值物化下幂等。ACP 模型目录由当前 CLI 会话报告，优先按 `_meta.reasoningEfforts`（兼容 `availableModels` 与 `configOptions` 模型项，升序规范化）、`<id>-<effort>` 变体归并（不误挂未暴露推理选项的编排模型）与通用 `thought_level` / `reasoning_effort` 选项组装每模型独立 `reasoning`，同一次枚举复用完整模型记录。ACP 发送提示词前在会话应用安全模式后依次切换 `model` 并设置推理等级（任一步均核验 `safeModes` 未被回退），不支持请求值（含模型 `_meta` 限制）时于发送前返回 `UNSUPPORTED_REASONING_EFFORT`。接入时由主聊天共用的 DSH 模型服务查询并解析目标线路。用户明确选择的模型仍可用时，同线路其他模型的变更不阻塞接入。接入结果就绪后，工具目录在后台刷新。

默认模型的版本核验与写入共用 DSH 配置编辑器的写锁。接入等待期间的主聊天选模事件或默认配置变更会使旧提交返回 409。对当前会话重复选择同一个模型沿用 DSH 的幂等行为。连接时确认已是默认的模型也进入写锁，保留原配置。浏览器授权记录发起时的设置版本。实际发送前开启新会话核对模型。

首次引导中已下架的显式模型保留为不可选状态，提交后提示重选。普通文字工具设置在所选模型移出目录后显示 CLI 默认选项，用户可保存。断开线路只移除主聊天的模型。旧档案的 Qwen 连接继续有效。 [品牌能力](../../plugins/omnimux/src/agents/cli-registry.js) [ACP 适配器](../../plugins/omnimux/src/agents/acp-cli.js)

从仓库根运行 `corepack pnpm --filter omnimux test` 验证启动、授权和连接状态。 [启动回归验收](../../../specs/fix-cli-launch-composer-readiness.spec.md#验收) [品牌接入验收](../../../specs/local-cli-brand-parity.spec.md#验收) [推理等级回归验收](../../../specs/fix-cli-reasoning-efforts.spec.md#验收标准)

## 有状态本地 ACP 模型通道契约

本节为走官方本机 CLI 协议（ACP）的主聊天模型通道（`antigravity`、`cursor`、`grok`、`qwen`）的唯一权威契约。演化背景、对标证据与隔离 Dev 真机验收清单见 [有状态本地 CLI（ACP）模型通道第 0 步治理基线](../../../specs/acp-stateful-channel-governance.spec.md) 与 [第 1 期规格](../../../specs/acp-stateful-channel-phase1.spec.md)。

### 当前已实现（第 0 步治理基线 + 第 1 期有状态连续对话与防截断）

- **统一声明式注册表**：[cli-registry.js](../../plugins/omnimux/src/agents/cli-registry.js) 为每个 ACP 品牌声明以下只读治理字段（4 个品牌已统一切换为 `stateful-delta`，品牌差异全部收口在注册表内）：

| 品牌 ID | providerId | 当前会话模式 | `defaultContextWindow` | `maxPromptBytes` | 闲置回收与进程组清理 | 原生能力与安全模式 |
| --- | --- | --- | --- | --- | --- | --- |
| `qwen` | `qwen-cli` | `stateful-delta` | `128000` | `262144`（256 KiB） | 10 分钟，强制杀进程组 | 禁原生 fs/terminal；保留 `--chat-recording=false`，运行期复用，重启/回收后走受控交接摘要 |
| `cursor` | `cursor-cli` | `stateful-delta` | `128000` | `262144`（256 KiB） | 10 分钟，强制杀进程组 | 禁原生 fs/terminal，`requireSafeMode: true` 强制安全模式 |
| `antigravity` | `antigravity-cli` | `stateful-delta` | `110000` | `184320`（180 KiB） | 10 分钟，强制杀进程组 | 禁原生 fs/terminal；优先 `session/resume`，首次 `session/new` 通过 `_meta` 附加系统指令，启用安全模式 |
| `grok` | `grok-cli` | `stateful-delta` | `128000` | `262144`（256 KiB） | 10 分钟，强制杀进程组 | 禁原生 fs/terminal，启动沙箱/计划参数，上报模式即锁定不回退 |

- **Antigravity 180 KiB 护栏依据**：Antigravity 官方 CLI 在单条输入超过约 192 KiB 时会从末尾静默截断，多轮刷新全量技能目录时容易丢失用户最新提问；注册表强制将 `antigravity`（含 `antigravity-cli`）的 `maxPromptBytes` 封顶在 `184320` 字节（180 KiB），并声明保守上下文容量 `110000`（经嵌套 `context: { contextWindow }` 上报给 DSH `LlmRuntime`）供自动压缩提前介入。安全模式策略：`cursor` 维持 `requireSafeMode: true`（未提供安全模式即拒发）；`qwen`、`grok`、`antigravity` 维持启动沙箱/只读参数 + 上报 `mode` 选项即锁定并核验不被回退 + 无条件拒绝全部 `fs/*`、`terminal/*` 与 `session/request_permission`。
- **第 1 期已落地的 7 项运行时不变量**（模块：[acp-prompt-budget.js](../../plugins/omnimux/src/agents/acp-prompt-budget.js)、[acp-session-store.js](../../plugins/omnimux/src/agents/acp-session-store.js)、[acp-session-pool.js](../../plugins/omnimux/src/agents/acp-session-pool.js)、[acp-cli.js](../../plugins/omnimux/src/agents/acp-cli.js)）：
  1. **进程与会话所有权**：同一会话复用常驻 ACP 进程与外部 `sessionId`，按 `cleanupPolicy.idleTimeoutMs` 闲置回收，受并发上限 `maxWorkers` LRU 约束；退出、异常、闲置、`session/disposed` 或插件卸载时按进程组清理整个子进程树。
  2. **只发增量与快照去重**：以 `${role}:${sha256(text)}` 维护 Turn-1/Turn-N 发送游标（不依赖未知的未来 DSH `MessageId`），后续轮次仅投递新增消息；系统指令在 Antigravity 仅于 `session/new` 通过 `_meta` 附加一次并在恢复时跳过，重复刷新的技能目录与环境快照去重。
  3. **上下文容量上报、自动压缩隔离与前置保护**：`resolveModel()` 返回嵌套 `context: { contextWindow }`（优先取模型上报值，兜底取注册表 `defaultContextWindow`）；`options.purpose === 'compaction'` 路由至隔离一次性临时会话且仅在该用途放行 `maxTokens`（普通请求继续拒绝 `maxTokens`），超限抛出 `CONTEXT_WINDOW_EXCEEDED` 驱动自动压缩；发送前按 `maxPromptBytes` 执行阶梯裁剪，严禁截断用户最新提问。
  4. **持久化恢复与失败回滚**：按会话通过 `node:fs/promises` 原子落盘最小无敏感状态（无凭据、无原始对话文本），重启或回收后优先 `session/resume` / `session/load`（静默排空重放通知），失联时自动降级为受控交接摘要（历史轮次封顶 36,000 字符）+ `session/new`；模型尚未输出即取消或失败时回滚发送游标，必要时强杀进程组防脏态。
  5. **跨模型切换与撤回同步**：同一会话在云端模型（含历史 `tool-call` / `tool` 结果受控文本投影）与本地 ACP 代理之间互切，或撤回分叉（新子会话 `sessionId` 配合销毁旧会话 / 同会话前缀不匹配）时，自动作废旧外部会话并用受控摘要重新对齐。
  6. **主机边界与零敏感日志**：Host 运行时全部文件操作使用 `node:fs/promises`（严禁同步 `fs.*Sync`），常驻传输按单帧与单轮重置 `MAX_PROTOCOL_BYTES` 与取消标记，凭据与令牌不落盘也不进日志。
  7. **统一注册表扩展**：新增同类本地 ACP 品牌只允许在 [cli-registry.js](../../plugins/omnimux/src/agents/cli-registry.js) 补齐声明字段，禁止在业务层散落品牌特判。
- **静态门禁与可执行契约测试**：[verify-local-cli-acp-contract.mjs](../../scripts/verify-local-cli-acp-contract.mjs) 校验注册表必填字段与 Antigravity `<= 180 KiB` 封顶、本文档覆盖、适配器与常驻池零原生 `fs`/`terminal` 能力声明、`session/request_permission` 拒绝、零 `fs.*Sync`、`MAX_PROTOCOL_BYTES` 与进程组清理，以及契约测试零 `skip`/`only`/`todo`；[acp-channel-contract.test.js](../../plugins/omnimux/src/agents/acp-channel-contract.test.js) 覆盖全部 8 类契约测试矩阵（含真实 `@deepseek-ai/dsh-llm` `LlmRuntime` 集成校验）。

### 规划中（第 2 期：主聊天本地工具桥与多模态）

- 维持 `security.allowNativeFs === false` 与 `security.allowNativeTerminal === false`，主聊天业务工具仅通过带鉴权的本地回环 MCP 桥回流 DSH 统一权限审批与 `runtime-guard.js`，补齐图片输入能力，并评估与 `omnimux-bots` 有状态本地代理运行时收敛。

### 契约测试矩阵（8 类必测项）

1. 品牌元数据与 Antigravity 180 KiB 封顶校验（已落地）。
2. 192 KiB 尾部静默截断反向对照复现（已落地，显式以 `stateless-replay` 对照验证崖壁存在）。
3. 敌对 `fs/*`、`terminal/*` 与越权 `session/request_permission` 拒绝（已覆盖一次性与常驻多轮会话）。
4. 正常完成、中途取消、闲置回收、`disposeSession` 与 `dispose` 后的进程树与临时目录清理（已落地）。
5. 多轮增量投递、技能目录刷新去重与 Antigravity `_meta` 系统指令仅首轮附加（第 1 期已落地）。
6. 真实 `@deepseek-ai/dsh-llm` `LlmRuntime` 联调：嵌套 `context.contextWindow`、`purpose: 'compaction'` 隔离执行与超限 `CONTEXT_WINDOW_EXCEEDED`（第 1 期已落地）。
7. 进程崩溃、闲置回收、重启 `session/resume` / `session/load` 恢复、失联降级与未输出取消/失败游标回滚（第 1 期已落地）。
8. 云端模型（含工具调用历史）与 ACP 代理往返切换、撤回分叉重对齐（第 1 期已落地；MCP 审批回流待第 2 期）。

验证命令：从仓库根运行 `node plugins/scripts/verify-local-cli-acp-contract.mjs` 与 `node --test plugins/scripts/verify-local-cli-acp-contract.test.mjs plugins/plugins/omnimux/src/agents/acp-channel-contract.test.js`。
