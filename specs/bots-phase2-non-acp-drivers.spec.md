# 本地智能体专有协议驱动补齐：Pi（RPC）、Muse（MSP）与 ZCode（app-server）（阶段二）

- 关联工单：[#1548](https://github.com/omnimux-ai/omnimux-client/issues/1548)（延续阶段一 [#1493](https://github.com/omnimux-ai/omnimux-client/issues/1493) / PR [#1524](https://github.com/omnimux-ai/omnimux-client/pull/1524)）
- 关联契约：[plugin-agent-tools-inventory.md](../plugins/docs/contracts/plugin-agent-tools-inventory.md)、[plugin-security-boundaries.md](../plugins/docs/contracts/plugin-security-boundaries.md)

## 假设

1. 在 `plugins/plugins/omnimux-bots/src/host/local-agents/` 新增三个原创 AGPL-3.0 专有协议驱动 `pi.js`（`pi --mode rpc` JSONL）、`muse.js`（`muse serve` MSP JSON-RPC 2.0）与 `zcode.js`（`zcode app-server --stdio` JSON-RPC 2.0），并在 `engines.js`、`discover.js`、`adapter.js`、`index.js`、`AgentBrandIcon.jsx` 中完成注册、模型发现、每会话独立子进程隔离、回环 MCP 工具注入与权限/只读闭环后，OmniMux Bots 可完整对齐全部 28 个内置 Bot 智能体（内置本地 CLI 总数由 29 升至 32：1 claude、1 codex、27 acp、1 pi、1 muse、1 zcode）。
2. 复用本仓既有的 `JsonRpcPeer`、`wireProcess`、`lineSplitter`、`EventQueue`、`LoopbackMcp` 与 `cleanEnv()`/`probeEnv()` 安全边界，无需新增任何 npm 运行时依赖、无需改动数据库 Schema 或 29 项工具清单（审批继续通过 `omnimux_bot_approve_cli_action` 桥接）。
3. 针对三个协议的真实安全边界分别实施 fail-closed 保护：Pi 无交互审批协议，因此在只读与一次性 `ask()`/`purpose` 模式下显式附加 `--tools read,grep,find,ls --no-mcp` 且 MCP 临时扩展读取环境变量后立即 `delete process.env.OMB_PI_MCP_SERVERS` 防止令牌泄露给子进程；Muse 按 `grantedCapabilities.has('sessionMcp')` 门控 MCP 注入，过滤 `contributor` 模型，对 `approval/decide` 过期 `requirementId` 最多重试一次并在只读下自动拒绝；ZCode 剥离不安全的继承 `ZCODE_*` 变量（仅保留存储与配置白名单），模型探测强制隔离到临时目录 `ZCODE_STORAGE_DIR`/`ZCODE_SESSION_DB_PATH`，并按 `requestId` 去重 1-10 秒重复广播的权限请求。

## 证伪方式

1. 若 `phase2-drivers.test.js` 中任一真实子进程 + 真实 `LoopbackMcp` 集成断言失败（包括流式增量与去重、会话恢复与 `LOCAL_AGENT_SESSION_LOST`、MCP 工具往返与令牌清理、只读 fail-closed、权限重复广播去重、过期 `requirementId` 重试、ZCode 探测临时目录隔离与环境变量剥离、压缩、取消、异常退出分类），则驱动实现假设不成立。
2. 若 `corepack pnpm --dir plugins/plugins/omnimux-bots test`、`corepack pnpm --dir plugins run verify:decision-research`、`corepack pnpm --dir plugins run build:all` 或 `corepack pnpm prepush:check` 任一失败（含未分类 skip），则集成兼容性或公开仓门禁假设不成立。
3. 若 `BotAgentPicker` 未按 `railOrder`（Pi 7、Muse 25、ZCode 28）渲染三个引擎或未使用专用单色 `<svg>` 品牌标识，或 Pi（`permissionModes: []`）仍误展示通用权限选择器，则客户端对齐假设不成立。
4. 若新增代码引入任何运行时依赖、泄露令牌到子进程环境、向真实 `~/.zcode/cli/db/db.sqlite` 写入探测会话、包含本机路径或第三方复制代码/资产，则安全与许可证边界假设不成立。

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：architecture
- 决策边界：本次仅在 `plugins/plugins/omnimux-bots` 内新增 `pi.js`、`muse.js`、`zcode.js`、3 个伪 CLI 测试夹具（`fixtures/fake-{pi,muse,zcode}.mjs`）与 `phase2-drivers.test.js`，增量修改 `engines.js`、`discover.js`、`adapter.js`、`index.js`、`AgentBrandIcon.jsx`、`create-bot-1to1-align.e2e.test.js` 与 `README.md`，并新增本规格文档。不修改 `app/deepseek-harness`，不新增 npm 依赖，不改动工具清单与数据库 Schema。

### 对标 1：badlogic/pi-mono 与 stablyai/orca 协议参考

- 来源：stablyai/orca 与 badlogic/pi-mono
- 固定版本：stablyai/orca commit `a7db3c3762e51d1caf3c63449979196734ef3771`；badlogic/pi-mono commit `6549fef836a13f6e9e8a073761c809616e5dd19a`
- 证据引用：https://github.com/stablyai/orca/blob/a7db3c3762e51d1caf3c63449979196734ef3771/src/main/muse/msp/msp-protocol.ts ; https://github.com/stablyai/orca/blob/a7db3c3762e51d1caf3c63449979196734ef3771/src/main/zcode/structured/session-lifecycle/zcode-structured-session-commands.ts ; https://github.com/stablyai/orca/blob/a7db3c3762e51d1caf3c63449979196734ef3771/src/main/pi/rpc/launch/rpc-launch.ts ; https://github.com/badlogic/pi-mono/blob/6549fef836a13f6e9e8a073761c809616e5dd19a/packages/coding-agent/docs/rpc.md ; https://github.com/badlogic/pi-mono/blob/6549fef836a13f6e9e8a073761c809616e5dd19a/packages/coding-agent/docs/rpc-commands.md ; https://github.com/badlogic/pi-mono/blob/6549fef836a13f6e9e8a073761c809616e5dd19a/packages/coding-agent/docs/json.md
- 证据等级：source-read
- 许可证核验：两者均为 MIT；本次仅核对公开线协议字段与启动语义，所有驱动代码、伪 CLI 夹具、测试与品牌 SVG 图标均为本仓原创编写（AGPL-3.0），未复制任何源码、文案或视觉资产。
- 借鉴点：吸收 Pi RPC 严格 LF JSONL 分帧、`get_available_models` / `set_model` / `set_thinking_level` / `prompt` / `agent_settled` 与按会话注入 MCP 扩展并立即清理环境变量的做法；吸收 Muse MSP `initialize` 能力协商（`sessionMcp`）、`contributor` 模型过滤、`item/delta` 增量与 `approval/decide` 过期 `requirementId` 单次重试语义；吸收 ZCode `ZCODE_*` 安全白名单剥离、临时目录模型探测隔离、`session/event` 事件翻译、`v4/command sendText` 原子携带模式与 `planEnabled`，以及按 `requestId` 去重重复权限广播的设计。
- 不采用及原因：不照搬 Orca 桌面版专属的账户凭据覆盖推送（v2 overlay push）、PTY 中继、后台压缩/标题托管扩展及复杂的外部子智能体时间线存储，因为 OmniMux Bots 运行于宿主无头 `LlmAdapter` 抽象之上，直接复用仓内既有 `JsonRpcPeer`、`lineSplitter`、`LoopbackMcp` 与 `adapter.js` 生命周期更小且可独立维护。
- 反面样本或已知限制：Pi 不发出交互审批请求，只读隔离完全依赖 `--tools read,grep,find,ls --no-mcp`；ZCode 每 1-10 秒会用新 JSON-RPC 帧 ID 重发同一业务 `requestId` 的未决权限请求，且探测模型必须隔离 `ZCODE_STORAGE_DIR`/`ZCODE_SESSION_DB_PATH` 避免污染真实会话库；Muse 部分版本不授予 `sessionMcp` 能力且 `approval/decide` 可能返回过期 `requirementId`。此外本机未预装 `pi`/`muse`/`zcode` 二进制，现阶段真协议实测依赖原创伪 CLI 夹具覆盖，真机联调标为未验证。

### 对标 2：omnimux-client 现有本地智能体基线

- 来源：omnimux-ai/omnimux-client
- 固定版本：`f46253c89`（AGPL-3.0）
- 证据引用：https://github.com/omnimux-ai/omnimux-client/blob/f46253c89/plugins/plugins/omnimux-bots/src/host/local-agents/engines.js ; https://github.com/omnimux-ai/omnimux-client/blob/f46253c89/plugins/plugins/omnimux-bots/src/host/local-agents/adapter.js ; https://github.com/omnimux-ai/omnimux-client/blob/f46253c89/plugins/plugins/omnimux-bots/src/host/local-agents/codex.js ; https://github.com/omnimux-ai/omnimux-client/blob/f46253c89/plugins/plugins/omnimux-bots/src/host/local-agents/claude.js ; https://github.com/omnimux-ai/omnimux-client/blob/f46253c89/plugins/plugins/omnimux-bots/src/host/local-agents/index.js
- 证据等级：source-read
- 许可证核验：AGPL-3.0（本仓现有主干基线，原位扩展）。
- 借鉴点：复用 `CodexEngine` 的每会话独立进程模型、`ClaudeEngine` 的 `0o700` 临时提示词目录与退出清理模式、`adapter.js` 的统一 `mcp_call` / `permission` / `omnimux_bot_approve_cli_action` 队列语义、`discover.js` 的 `cleanEnv()`/`probeEnv()`/`probeSignIn()` 基础设施以及 `fixtures/fake-*.mjs` 端到端进程测试模式。
- 不采用及原因：不把 `pi`/`muse`/`zcode` 设为共享跨会话单例进程（避免会话间 MCP URL、鉴权令牌与工作目录互相串扰）；也不新增平行审批通道或平行工具名。
- 反面样本或已知限制：既有 `adapter.js` 仅对 `codex` 做每会话独立引擎生命周期管理（`ephemeralCodex` / `live.codexEngine`），需泛化为 `perSessionEngines` / `live.ownedEngine` 才能干净回收 `pi`/`muse`/`zcode` 进程与临时目录。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（基于现状最小改动：把 Pi/Muse/ZCode 塞进通用 ACP 列表） | 改动行数最少 | 协议完全不匹配，三个 CLI 均无法建立会话、发现模型或收发消息 | 直接运行 `pi acp` / `muse acp` / `zcode acp` 会因未知子命令或非 ACP 帧格式失败 | 放弃 |
| 方案 B（推荐方案：三个原创每会话原生驱动复用 `JsonRpcPeer`/`lineSplitter`/`LoopbackMcp`） | 零新依赖、原生支持模型探测/推理强度/会话恢复/回环 MCP/权限桥接与安全隔离 | 新增约 3 个驱动模块、3 个伪 CLI 夹具与完整集成测试 | 需维护与上游 CLI 线协议演变的一致性，缺本机真机 CLI 时真机联调留待后续实测 | 采用 |
| 方案 C（要求用户额外安装第三方桥接器 `muse-acp`/`zcode-acp`） | 宿主侧少写协议驱动 | 增加外部依赖、安装门槛、版本漂移与供应链风险 | 用户已装官方 CLI 仍显示不可用或因桥接版本滞后丢失权限/流式事件 | 放弃 |

### 证伪条件与最小验证

- 推翻条件：任一伪 CLI 集成测试在流式去重、MCP 往返与令牌清理、只读 fail-closed、权限去重/重试或临时目录隔离上失败；或既有 985 条测试、`build:all`、`verify:decision-research`、`prepush:check` 任一红灯。
- 最小实验：先实现 3 个原生驱动与对应伪 CLI 夹具，运行 `phase2-drivers.test.js` 验证全部真实子进程 + `LoopbackMcp` 链路，再跑客户端选择器断言、全量测试与 `prepush:check`。
- 原创与许可证声明：新增 `pi.js`、`muse.js`、`zcode.js`、`fixtures/fake-{pi,muse,zcode}.mjs`、`phase2-drivers.test.js`、3 枚品牌 SVG 图标与本规格文档均为本仓原创编写（AGPL-3.0）。

## 回归验证

### 用例 1：每会话引擎在 `open()` 非会话丢失失败时清理子进程

- 输入范围：Muse 与 ZCode 在 `session/start` 或 `session/create` 返回临时 `-32000` 错误（非 `LOCAL_AGENT_SESSION_LOST`）后，同一会话立即发起重试回合。
- 性质：失败的每会话子进程必须退出且不滞留为孤儿进程，`adapter.js` 清理 `live.ownedEngine` 后重试回合可以正常拉起新进程并完成回复。
- 属性用例：`plugins/plugins/omnimux-bots/src/host/local-agents/phase2-drivers.test.js`
- 撤回后失败：在修复前运行该用例，Muse 失败子进程未退出，断言报错 `AssertionError: failed Muse open() child must exit (false !== true)`。
- 恢复后通过：修复 `adapter.js` 失败分支（`!live.handle` 时执行 `closeLiveSession(live)`）以及 `muse.js`、`zcode.js` 的 `open()`/`ensurePeer()`/`listModels()` 异常回收后，重试回合与子进程退出断言全部通过。

### 用例 2：Pi 在 `sandboxPolicy` 或 `rt.readOnly()` 下强制只读

- 输入范围：`bot.permission` 未配置或为默认值，仅由 `sandboxPolicy.resolve()` 返回 `{ mode: 'read-only' }` 或 `rt.readOnly()` 返回 `'plan'` 的 Pi 会话。
- 性质：Pi 无交互审批通道，必须在这两种只读来源下同样以 `--tools read,grep,find,ls --no-mcp` 启动且不注入回环 MCP 服务。
- 属性用例：`plugins/plugins/omnimux-bots/src/host/local-agents/phase2-drivers.test.js`
- 撤回后失败：在修复前运行该用例，Pi 未传入只读工具白名单参数，断言报错 `AssertionError: null !== 'read,grep,find,ls'`。
- 恢复后通过：修复 `adapter.js` 在 `isReadOnlySession?.(sessionId)` 为真时优先取 `'read-only'` 后，两种来源的只读参数与无 MCP 断言全部通过。

### 用例 3：取消后清理滞留等待器与尾部事件不污染下一轮对话

- 输入范围：Pi、Muse 与 ZCode 在取消响应阶段先发出一条尾部文本增量再发出取消终态事件，紧接着在同一会话发起正常对话回合与 `compact()`。
- 性质：`adapter.js` 的 `raceNextWithAbort` 在取消时从 `queue.waiters` 移除等待器并在 `cancel()` 后清空 `queue.events`，保持 `src/vendor/local-agents/jsonrpc.js` 零改动；驱动抑制本地取消期间的尾部增量与 `ABORTED` 终态，取消后立即发起的新回合返回干净回复且 `compact()` 成功。
- 属性用例：`plugins/plugins/omnimux-bots/src/host/local-agents/phase2-drivers.test.js`
- 撤回后失败：在修复前运行该用例，Pi、Muse、ZCode 取消后的下一回合均被缓冲的 `ABORTED` 污染，断言报错 `AssertionError: 'error' !== 'stop'`。
- 恢复后通过：在 `adapter.js`（`raceNextWithAbort` 与 `queue.events.length = 0`）以及 `pi.js`、`muse.js`、`zcode.js` 同步取消确认与旧回合屏蔽后，三家驱动取消后紧跟的回合与压缩断言全部通过。

### 用例 4：Pi 模型探测在中断或卸载时终止子进程

- 输入范围：`PiEngine.listModels()` 已发出 `get_available_models` 请求且远端 CLI 持续挂起无响应时，调用 `eng.dispose()`（对应 `index.js` 中 `signal` 中止或插件卸载清理 `activeProbeEngines`）。
- 性质：`listModels()` 必须在超时（15 秒）前立即以中止错误退出，且挂起的探测子进程被关闭输入并终止，不滞留为孤儿进程。
- 属性用例：`plugins/plugins/omnimux-bots/src/host/local-agents/phase2-drivers.test.js`
- 撤回后失败：在修复前运行该用例，`PiEngine.dispose()` 仅遍历空的 `this.sessions`，断言报错 `AssertionError [ERR_ASSERTION]: PiEngine.listModels() must settle promptly after dispose() (true !== undefined)`。
- 恢复后通过：在 `PiEngine` 中维护 `this.probeCleanups` 登记探测中断回调（中止等待中的 spawn 与 `pending` 请求并终止子进程）、在 `finally` 移除并在 `dispose()` 执行后，中止结算与子进程退出断言全部通过。

### 用例 5：ZCode 重复权限广播在首次应答后延迟到达时不重复弹窗

- 输入范围：ZCode 会话先发出 `requestId: 'zc-late-dup-req-1'` 的权限请求帧，等宿主完成首次审批并回写结果后，再以相同 `requestId` 发送第二个延迟重复帧，随后在同一会话发出新的不同 `requestId: 'zc-dup-req-1'` 权限请求。
- 性质：延迟到达的同 `requestId` 重复帧必须直接复用该会话已记录的首次决定而不再次向 `s.queue` 推送审批工具调用；不同 `requestId` 仍须正常弹出一次审批并完成应答。
- 属性用例：`plugins/plugins/omnimux-bots/src/host/local-agents/phase2-drivers.test.js`
- 撤回后失败：在修复前运行该用例，`settlePermission` 结算后即刻删除 `pendingPermissions` 键导致延迟重复帧被当作新请求入队，断言报错 `AssertionError [ERR_ASSERTION]: Expected values to be strictly equal: actual 'tool-calls' !== expected 'stop'`。
- 恢复后通过：在 `ZcodeEngine` 每个会话句柄中维护 FIFO 上限 256 的 `settledPermissions` 映射，`onRequest` 命中时直接返回原决策，并在会话关闭或进程退出时随 `this.sessions` 清理后，连续 5 次运行与全量测试全部通过。

## 旧标准变更

- `plugins/plugins/omnimux-bots/src/client/create-bot-1to1-align.e2e.test.js` :: `AgentBrandIcon renders cohesive monochrome SVG marks for cloud and all 29 built-in engines with profile badge and custom fallback`
  - 原断言：`expectedIds.length === 30`（cloud + 29 个内置引擎）
  - 变更理由：第二阶段新增 Pi、Muse、ZCode 三个专有协议本地 CLI 驱动，内置引擎数量从 29 增至 32，同步将用例名与数量断言收紧为 33（cloud + 32 个内置引擎），保留全部单色 SVG、profile 角标与自定义缩写回退检查。
  - 新期望证据：`create-bot-1to1-align.e2e.test.js` 对应新用例校验 `expectedIds.length === 33`，并在全量 1064/1064 单测中通过全部 33 枚图标检查。
