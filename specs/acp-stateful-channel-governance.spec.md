# 有状态本地 CLI（ACP）模型通道第 0 步治理基线

- 关联工单：[#1870](https://github.com/omnimux-ai/omnimux-client/issues/1870)
- 关联契约：[local-agent-connection.md](../plugins/docs/contracts/local-agent-connection.md)、[plugin-security-boundaries.md](../plugins/docs/contracts/plugin-security-boundaries.md)
- 当前范围：第 0 步（治理、契约、声明式元数据、静态门禁与可执行契约测试夹具）

## 假设

1. 在不改动 `app/deepseek-harness` 子模块、不修改 `plugins/plugins/omnimux/src/agents/acp-cli.js` 运行时行为、不引入新运行时依赖的前提下，通过升级《本机 CLI 接入》活契约、在 `cli-registry.js` 中补齐声明式治理元数据（`sessionMode`、`defaultContextWindow`、`maxPromptBytes`、`cleanupPolicy`、`security`），并落地静态门禁与契约测试套件，即可在后续第 1/2 期开发前锁定容量声明、防截断上限、进程清理与权限隔离边界。
2. 将静态门禁 `plugins/scripts/verify-local-cli-acp-contract.mjs` 与契约测试 `plugins/plugins/omnimux/src/agents/acp-channel-contract.test.js` 同时接入 `scripts/prepush-check.mjs`、`.github/workflows/quality-gate.yml` 和 `plugins/scripts/governance-manifest.json`，能够自动拦截新接入 ACP 品牌遗漏容量声明、Antigravity 单条上限越过约 192 KiB 静默尾部截断崖壁、开放原生 `fs`/`terminal` 能力或遗漏契约登记的退化改动。
3. 在契约测试中内置可反向对照的 192 KiB 尾部静默截断模拟夹具（复现多轮技能目录刷新场景），并按 `sessionMode === 'stateful-delta'` 预留第 1 期就绪断言，可以确保门禁既不依赖真实凭据与网络，也不会退化为永远通过的空测。

## 证伪方式

1. 若 `plugins/scripts/verify-local-cli-acp-contract.mjs` 在仓库当前基线上失败，或在其单测中面对缺失 `defaultContextWindow`、Antigravity `maxPromptBytes` 超过 `184320` 字节（180 KiB）、`cleanupPolicy.killProcessGroup !== true`、开启 `allowNativeFs`/`allowNativeTerminal`、契约文档漏记品牌、适配器声明原生文件或终端能力、或测试文件含 `test.skip` 等变异输入时仍返回通过，则静态门禁假设不成立。
2. 若 `plugins/plugins/omnimux/src/agents/acp-channel-contract.test.js` 中的 192 KiB 尾部静默截断复现夹具在超过 192 KiB 的多轮技能目录刷新载荷下未能真实丢弃末尾用户提问，或适配器在敌对能力探测下未拒绝 `fs/read_text_file`、`fs/write_text_file`、`terminal/create` 与 `session/request_permission`，或正常结束与中途取消后未清理临时工作目录，则契约测试假设不成立。
3. 若 `corepack pnpm --dir plugins run build:all`、`corepack pnpm --dir plugins --filter omnimux test`、`verify-governance-registry.test.mjs`、`verify-agents-md.test.mjs`、`doc-lint.mjs`、严格模式 `verify-decision-research.mjs` 或 `corepack pnpm prepush:check -- --strict-research` 任一失败，则集成交付假设不成立。

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：architecture, contract, security, workflow
- 决策边界：本阶段（第 0 步）仅建立走官方本机 CLI 协议的有状态 DSH 模型通道治理基线，范围限定为决策规格、活契约升级、cli-registry 声明式治理字段、静态预检与 CI 门禁以及可执行契约测试夹具；不修改 app/deepseek-harness、不改动主聊天 ACP 运行时行为、不新增 npm 依赖。

### 对标 1：stablyai/orca

- 来源：stablyai/orca
- 固定版本：aef476d11747db19b3b80dd01b8f7d3dd1814e8d
- 证据引用：https://github.com/stablyai/orca/blob/aef476d11747db19b3b80dd01b8f7d3dd1814e8d/src/main/antigravity/acp/antigravity-acp-launch-spec.ts ; https://github.com/stablyai/orca/blob/aef476d11747db19b3b80dd01b8f7d3dd1814e8d/src/main/acp/acp-dialects/antigravity-context-window.ts ; https://github.com/stablyai/orca/blob/aef476d11747db19b3b80dd01b8f7d3dd1814e8d/src/main/acp/launch/acp-session-meta.ts ; https://github.com/stablyai/orca/blob/aef476d11747db19b3b80dd01b8f7d3dd1814e8d/src/shared/native-chat/transcript/agent-session-handoff-context.ts ; https://github.com/stablyai/orca/blob/aef476d11747db19b3b80dd01b8f7d3dd1814e8d/src/shared/agent-session/requests/agent-session-context-budget.ts
- 证据等级：source-read
- 许可证核验：MIT；仅参考会话生命周期、模型家族工作预算、初始化系统指令去重与跨代理受控交接摘要设计原则，本仓规格、契约、门禁与测试全部原创编写（AGPL-3.0），未复制任何源码或资产。
- 借鉴点：长驻会话与轻量恢复（`resumePreference: 'resume'`）、按模型家族维护工作上下文预算、仅在 `session/new` 附加系统提示词并在恢复时跳过避免重复和破坏前缀缓存、跨代理切换时严格按预算（36K 字符上限）裁剪交接摘要。
- 不采用及原因：不照搬 Orca 独立于 DSH 的宿主会话引擎与原生终端托管模型；OmniMux 主聊天须保留 DSH 作为统一历史真源、技能编排与业务工具仲裁者，避免与画布、剪辑、社媒插件割裂。
- 反面样本或已知限制：Orca 将整场对话托管给单一外部代理并依赖大量厂商方言特判（如 `agy` 丢弃未重建会话或返回占位模型 ID），跨代理切换仍需一次性摘要交接且方言维护面较重。

### 对标 2：dannndouglas/dsh-antigravity-acp

- 来源：dannndouglas/dsh-antigravity-acp
- 固定版本：v0.3.9（核查日期 2027-01-02）
- 证据引用：https://github.com/dannndouglas/dsh-antigravity-acp
- 证据等级：official-doc
- 许可证核验：开源社区 DSH 插件；仅参考其公开文档中针对官方 `agy acp` 通道的 192 KiB 截断护栏、保守 `contextWindow` 声明与本地回环 MCP 权限收口原则，未引入依赖或复制源码。
- 借鉴点：走官方未修改 CLI 协议避免私有接口风控；将 Antigravity 约 192 KiB 尾部静默截断转化为约 180 KiB 前置保护线与保守上下文窗口声明以倒逼 DSH 自动压缩提前介入；禁用原生 ACP 文件/终端能力并将 DSH 工具经本地回环 MCP 回流统一审批。
- 不采用及原因：不直接依赖外部社区插件或其专有工具搜索封装；OmniMux 已有自有回环 MCP 桥与 Hub 运行时权限护栏，须在仓内同源治理。
- 反面样本或已知限制：社区单品牌插件的私有会话存储与工具分页策略仅围绕单一代理构建，直接依赖会引入上游漂移与供应链风险；仅保留工具往返态时仍需精细管理历史去重。

### 对标 3：omnimux-bots 本地代理有状态适配器与现有主聊天 ACP 基线

- 来源：omnimux-ai/omnimux-client
- 固定版本：ffe8b47152e02abf50ea40604c490acd7bd8cf88
- 证据引用：plugins/plugins/omnimux-bots/src/host/local-agents/adapter.js ; plugins/plugins/omnimux-bots/src/host/local-agents/acp.js ; plugins/plugins/omnimux/src/agents/acp-cli.js ; plugins/plugins/omnimux/src/agents/cli-registry.js
- 证据等级：source-read
- 许可证核验：AGPL-3.0（本仓自有源码，同源对齐）。
- 借鉴点：吸收 Bots 侧已验证的 `session/load` 与 `session/new` 会话复用、Turn-1/Turn-N 增量游标与失败回滚（`rollbackIfPreAnswer`）、回环 MCP 工具桥与审批回流设计。
- 不采用及原因：第 0 步暂不合并或改写两套运行时源码，先以契约、声明式元数据、静态门禁与契约测试框架锁定边界，再由第 1 期按垂直切片落地运行时升级。
- 反面样本或已知限制：当前主聊天 `acp-cli.js` 仍为每轮新建沙箱进程的全量 JSON 重放且未声明 `contextWindow`，连续刷新技能目录时会在约 192 KiB 处触发静默尾部截断并跳过 DSH 自动压缩；Bots 侧则未覆盖主聊天特有的跨云端/本地模型自由互切与撤回分叉。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（基于现状最小改动：仅在文档口头提醒 192 KiB 限制，不设注册表声明字段与 CI 门禁） | 改动最小 | 无法阻止新接入 ACP 品牌遗漏容量声明或安全上限，两周内易退化 | 新增 ACP 品牌漏填容量上限或放宽 native fs 权限时 CI 仍绿 | 放弃 |
| 方案 B（推荐方案：第 0 步先立规——决策规格 + 升级活契约 + cli-registry 声明式治理元数据 + 静态门禁入 prepush/CI + 可执行契约测试与 192 KiB 复现夹具） | 零线上运行时风险，先将 7 条不变量与 8 类契约用例钉入自动门禁，后续第 1/2 期按契约分期交付 | 需维护静态门禁脚本、governance-manifest 登记与契约测试同步 | 若第 1 期切入有状态实现时未同步翻转 sessionMode 或跳过真机验收，仍需真机清单兜底 | 采用 |
| 方案 C（跳过立规，一步到位重构主聊天 ACP 运行时、合并 Bots 引擎并接入全量业务工具桥） | 单次交付功能最全 | 改动横跨主聊天、Bots、审批与多模态，回滚面大且缺乏前置契约标尺 | 双大脑工具归属与跨模型撤回边界未对齐即编码，极易引发隐蔽状态错乱 | 放弃 |

### 证伪条件与最小验证

- 推翻条件：若新增静态门禁在变异缺省字段（缺失 `defaultContextWindow`、Antigravity `maxPromptBytes` 越界、允许 native fs/terminal 或遗漏契约登记）时仍返回退出码 0，或 192 KiB 截断复现夹具在超限载荷下无法复现尾部截断与最新用户消息丢失，或 `prepush`、`governance-registry`、`doc-lint` 任一失败，则第 0 步门禁有效性假设不成立。
- 最小实验：在隔离工作树运行 `verify-local-cli-acp-contract.mjs`、`verify-local-cli-acp-contract.test.mjs`（含变异负例）、`acp-channel-contract.test.js`（含 192 KiB 反向对照）、`verify-governance-registry.test.mjs`、`verify-agents-md.test.mjs`、严格模式 `verify-decision-research.mjs` 与 `prepush:check --strict-research`。
- 原创与许可证声明：本阶段新增规格、契约章节、静态门禁脚本、单测与契约夹具均为本仓原创编写（AGPL-3.0），未复制任何第三方源码或资产。

## 分期演进路线（第 0 步 / 第 1 期 / 第 2 期）

| 阶段 | 状态 | 核心范围 | 退出标准 |
| --- | --- | --- | --- |
| 第 0 步：治理与门禁基线 | 当前已实现（本 PR） | L2-Heavy 决策规格、活契约升级、`cli-registry.js` 声明式元数据、静态预检与 CI 门禁、可执行契约测试与 192 KiB 截断复现夹具 | 静态门禁、契约测试与 `prepush:check --strict-research` 全部绿灯，零运行时行为改动 |
| 第 1 期：有状态连续对话与防截断 | 已实现（[#1886](https://github.com/omnimux-ai/omnimux-client/issues/1886) / [第 1 期规格](acp-stateful-channel-phase1.spec.md)） | 进程常驻复用与闲置回收、Turn-1/Turn-N 增量游标、系统指令首次附加与技能目录去重、向 DSH 上报嵌套 `context.contextWindow` 与隔离自动压缩、180 KiB 前置保护线、持久化 `sessionId` 恢复、未输出取消回滚与跨模型/撤回交接摘要 | 对应品牌 `sessionMode` 切换为 `'stateful-delta'` 并通过 8 类契约测试与下述隔离 Dev 真机验收 |
| 第 2 期：主聊天本地工具桥与多模态 | 规划中 | 关闭外部代理原生文件/终端执行，将 OmniMux 业务工具经本地鉴权回环 MCP 桥回流统一权限审批与 `runtime-guard.js`，补齐图片输入并评估与 `omnimux-bots` 运行时收敛 | 权限拒绝、审批回流、多模态与跨插件边界测试全绿并完成隔离 Dev 真机验收 |

## 第 1/2 期隔离 Dev 真机验收清单

以下真机项目仅在后续第 1 期与第 2 期变更运行时行为时必须于隔离 Dev 逐项执行并留证（第 0 步无运行时改动，不适用）：

1. **多轮连续对话与技能目录刷新**：使用真实 Google 账户登录的本机 Antigravity CLI 连续对话 5 轮以上，中途增删工作区技能触发目录刷新，确认无 192 KiB 截断报错、无冷启动卡顿且最新提问完整答复。
2. **重启恢复续聊**：强制重启隔离 Dev 客户端后打开原会话继续提问，确认优先恢复原外部会话并在失联时平滑降级为受控交接摘要，不出现死循环或丢失最新消息。
3. **跨模型切换与撤回重试**：在同一会话内在云端 API 模型与 Google 账户之间来回切换，并撤回上一轮消息重发，确认上下文不串台且界面能力边界提示准确。
4. **进程树零残留**：关闭或切走会话及超过闲置回收窗口后，核对后台无残留 ACP 子进程与临时工作目录。
