# OmniMux Bots 全量对齐 DS Bot v0.4.3 规格

将 `omnimux-bots` 从 `v0.1.0` 最小单 Bot 与后台子任务能力演进为与上游开源参考 DS Bot `v0.4.3`（固定提交 `5a9dc8d3dc9e2dc22679a97e7028476ace62640c`，Apache-2.0）六大核心域全量对齐的多 Bot 团队协同系统，按 **M0+M1 → M2 → M3 → M4 → M5 → M6** 六个有序垂直里程碑端到端交付。关联离线演示见[六支柱交互演示](../ui-demo/bots-projects-demo.html)，基础插件说明见[omnimux-bots README](../plugins/plugins/omnimux-bots/README.md)。

---

## 1. 六大核心支柱与 OmniMux 架构边界

### 1.1 六大核心支柱

1. **建队与 Main Bot 体系（Pillar 1 · M0+M1）**：Main Bot 分级角色权限、状态模型 `botDomain` v2、Bot 与分组侧栏（`sections`）、个体运行配置（名称/角色/指令/独立模型与思考强度/Agent 预设/权限预设/最多 8 个 `extraDirs`/颜色与头像）、五个基础团队工具，以及右侧 `BotInspector` 的概览、任务、记忆和设置页签。对话有历史分段时，在记忆和设置之间显示「分段」。[桌面验收](bots-inspector-golden.spec.md)
2. **1v1 跨 Bot 协作与后台任务闭环（Pillar 2 · M2）**：基于 `node:sqlite` 的 5 表协调真相库（`works` / `calls` / `inbox` / `waits` / `ready`）、Call & Return 工单派活（`#W…`）、阻塞反问（`ask_back`）与回复（`answer_work`）、零唤醒静默便签（`note`）、等待图 BFS 判环、硬信号停滞暂停、忙态前台 `bot-handoff` 自动分流、`fg-handoff` 前台转后台，以及后台任务 5 工具闭环与 `TaskHeaderBar`。
3. **多 Bot 群聊协作与主视图（Pillar 3 · M3）**：群聊实体（2–12 名非隐私成员、`admin` / `everyone` 回复模式）、只追加 JSONL 账本（`ledger/group-<roomId>.jsonl` 与 1v1 `pair-*.jsonl`，32 MiB LRU + 尾行截断自愈）、三态零回声协议（`visible` / `invite` / `call`，Bot 正文 `@Name` 仅高亮不唤醒）、成员隐藏原生 Session、SQLite 持久化 `room-reports`、群任务板（`group_task`）、群共享待办（`group_todo`）、群 Goal 分阶段验收（`group_goal`），以及挂载在 DSH 原生 `main` keyed slot（`omnimux-bots:room`）的群聊主视图与 `@` 补全输入。
4. **分层记忆、上下文管家与跨段检索（Pillar 4 · M4）**：Bot / 群 / 团队三作用域 Markdown 记忆（`pending.json` 原子发布 WAL + `journal.jsonl` 单条撤销）、`agent/pre-step` 四层读取机制（2% 常驻快照、增量水位更新、BM25 自动召回最多 5 条、按需读写工具）、空闲审查（过滤 `im:` / `api:` 等外部不可信注入）与每日整理（支持整批撤销，均经 Hub `omnimuxBotLlmBridge.completeAuxiliary`）、SQLite FTS5 trigram 跨段与脱敏工具输出索引（`chat-index.sqlite`）及全量升级后的 `omnimux_bot_read_own_chat`、上下文管家自动压缩检查点 `[Checkpoint N]` 与原子换段 `[Handoff]` 交接包（复用 `ctx.compaction` 与 `omnimuxBotLlmBridge.registerZeroLlmInterceptor` 零 LLM 确认）、3 个 M4 记忆工具（累计 27 个），以及集成至 `BotInspector`「记忆」标签页与 `GroupDrawer` 第 4 标签页「群记忆」的 `MemoryPanel.jsx`。
5. **隐私 Bot 单向隔离边界（Pillar 5 · M5）**：插件最早挂载 `tools/execute` 全局隔离屏障；仅用户 HTTP 操作可开关 `private`；禁任 Main Bot、禁入群聊、禁复制；强制独占非重叠 `workDir` 且零 `extraDirs`（经 `realBeyond` 规范化防软链逃逸）；拦截其他 Bot 文件/Shell/搜索/会话工具读取隐私目录、隐私记忆、隐私 Session ID 与共享宿主数据库；隐私 Bot 外发/外写强制弹 `ctx.approval.request` 审批并做 TOCTOU 二次路径复验；强制非 `'never'` 审批策略；删除后通过 `privateArchives` 持续保护目录与历史 Session ID。
6. **本地 CLI 智能体接入（Pillar 6 · M6）**：通过 Hub 桥注册 `LocalAgentAdapter`（`local-*` 路由），支持 Claude Code（`stream-json`）、Codex CLI（`app-server --listen stdio://`）与通用 ACP（20+ CLI 及自定义 `local-acp-<id>`）；惰性零子进程探测；`cleanEnv()` 剥离宿主密钥与内部变量并使用隔离 Profile；`dshSessionId ↔ cliSessionId` 映射与 `LOCAL_AGENT_SESSION_LOST` 换段；回环 HTTP/stdio MCP 暴露角色与隐私过滤后的团队工具与 `omnimux_bot_approve_cli_action` 审批桥接。

### 1.2 OmniMux Hub 复用边界与禁止项

- **复用现有生态，不造平行壳层**：浏览器控制、连接器商店、账号、工作流编排、定时任务与桌面壳由 OmniMux 与 DSH `0.2.3-alpha.2`（`4b399c39`）现有模块提供（`omnimux-browser`、`omnimux-market`、`omnimux-accounts`、`omnimux-workflow`、`schedules`、`dsh-desktop-next`），`omnimux-bots` 不引入平行外壳、`mail_*`、`group_relay` 伪工具劫持或 `show_view` 路由劫持。
- **不占顶级设置导航**：遵循 Hub [settings-placement.test.js](../plugins/plugins/omnimux/src/client/settings-placement.test.js)，单 Bot 与群聊设置放在右侧 `BotInspector`（`sidebar.right.pane.tab`）及 `ModalDialog`，全局团队与本地 CLI 配置放在 `plugins.detail.section` 与 Bots 区「团队设置」弹窗。
- **Hub 受控服务桥（`omnimuxBotLlmBridge`）**：非 Hub 插件禁直访 `ctx.llm`（见 [verify-plugin-boundaries.mjs](../plugins/scripts/verify-plugin-boundaries.mjs)）。Hub 在 [bot-llm-bridge.js](../plugins/plugins/omnimux/src/host/bot-llm-bridge.js)（经 [apply.js](../plugins/plugins/omnimux/src/host/apply.js) `ctx.reflect.provide('omnimuxBotLlmBridge', ...)`）提供 4 个最小受控能力：`listSelectableModels()`、`completeAuxiliary({ provider, model, system, prompt, maxTokens, reasoning, cacheKey, signal })`、`registerLocalAgentAdapter(routes, adapter)`、`registerZeroLlmInterceptor(predicate, fixedReply)`（不修改被深冻结的 `llm/stream` `options` 对象）。
- **首页群聊侧栏保持展开（`HOME_SCOPED_MAIN_PANELS`）**：Hub [nav-rail.js](../plugins/plugins/omnimux/src/client/nav-rail.js) 与 [sidebar-activation.js](../plugins/plugins/omnimux/src/client/workbench/sidebar-activation.js) 维护 `HOME_SCOPED_MAIN_PANELS = new Set(['omnimux-bots:room'])`，确保切入群聊主视图时 `readOfficialGlobalPanelId()` 返回 `null`、左侧 Bots / 群聊 / 项目栏保持展开。
- **HTTP 与事件通道**：Hub [bot-http.js](../plugins/plugins/omnimux/src/host/bot-http.js) 保留 `/omnimux/bots` 兼容并开放细分子路由 `/omnimux/bots/*`（`auth: 'required'`、`owner`、`sameOrigin`，256 KB 正文上限、`room-rows` 分页，以及 M4 记忆子路由 `inspect` / `remember` / `forget` / `search` / `review` / `tidy` / `undo` / `batch-undo`），广播 `omnimux:bots-changed`、`omnimux:bots-room-event`、`omnimux:bots-approval`。
- **UI 设计系统真源**：仅消费 [dsh-ui-kit](../plugins/packages/dsh-ui-kit/README.md) 与宿主 `--dsw-alias-*` / `--dsw-specific-*` 白名单 Token，弹窗/下拉浮层（包含从 `conversation.input.dock` 与 `conversation.session.header.actions` 打开的菜单）均 Portal 至 `document.body` 并使用实底不透明背景，禁止中点 `·`。

### 1.3 DSH `0.2.3-alpha.2`（`4b399c39`）运行时适配清单

| 编号 | 宿主能力现状 | 适配实现位置 | 适配策略 |
|---|---|---|---|
| **C16** | `sessionController.selectModel` 会改写全局 `agentDefaultModel` | `omnimux-bots/src/host/runtime-config.js` | 按 Bot 串行化 `selectModel` 调用，并在每次调用后立即 `await ctx.agentDefaultModel.saveSelection(prior)` 还原用户默认模型。 |
| **D1** | 缺少静默无唤醒入队原语 | `omnimux-bots/src/host/scheduler.js` | `omnimux_bot_note` 仅写 SQLite `inbox(kind='note', wake=0)`；`agent/pre-step` 仅在真实唤醒回合第 1 步附带，并在 `session/event` 观测到持久化 `user/message` 后按行 `ackInboxSeq`。 |
| **D2** | 无独立的崩溃冷日志读取器 | `omnimux-bots/src/host/scheduler.js` | 启动扫描 `listInterruptedWorks()` 后调用 `ctx.sessionQuery.observeSession({ projectionMode: 'none' })` 对账，运行中则接管、未入队则重排、工具中断或日志不可读置为 `needs_verification`。 |
| **D3** | 单 Session 运行与同目录写锁边界 | `omnimux-bots/src/host/scheduler.js` | `kickScheduler` 单飞泵按 `priority_rank` 认领 `ready` 工单，强制单 Session 互斥与同目录写锁互斥（绝不阻塞用户前台对话）。 |
| **D4** | DSH `0.2.3-alpha.2` 无 `exec.yieldTurn()` | `omnimux-bots/src/host/scheduler.js` | `omnimux_bot_ask_back` 调用 `exec.concludeTurn()` 并登记 `yieldedSessions`，在 `agent/pre-step`（`step > 1`）返回 `{ kind: 'enter', messages: [] }` 确定性让出回合同时保持工单 `waiting`。 |
| **M4 Hub 桥与压缩复用** | 非 Hub 插件禁直访 `ctx.llm`，且 `omnimux-bots` `peerDependencies` 锁定核心 DSH 包范围 | `omnimux-bots/src/host/{memory,memory-review,memory-tidy,parts}.js` | `memory.js` / `memory-review.js` / `memory-tidy.js` / `parts.js` 全部通过 `omnimuxBotLlmBridge.completeAuxiliary` 发起辅助推理；`parts.js` 通过运行时 `ctx.get('agentPresets')?.serviceFor(agent, 'compaction')` / `ctx.get('compaction')` 与 `omnimuxBotLlmBridge.registerZeroLlmInterceptor` 实现检查点与 `[Handoff]` 零 LLM 确认（不修改深冻结 `'llm/stream'` options，且不向 `peerDependencies` 新增 `@deepseek-ai/dsh-compaction`）。 |
| **Policy Guard** | `user-approval` 在策略为 `'never'` 时会短路 `'approval/request'`，且 `setApprovalPolicy` 仅接受 `'ask' \| 'never'`（传 `'always'` 抛 `TypeError`） | `omnimux-bots/src/host/{privacy,runtime-config}.js` | 隐私 Bot 拒绝 `'never'` 类预设（如 `'danger-full-access'`）并强制收敛为 `'ask'`（绝不用 `'never'` 或非法 `'always'`），确保外发与外写审批卡片必然弹出并在通过后执行 TOCTOU 二次校验。 |

---

## 2. DS Bot v0.4.3 全量对齐表

### 2.1 28 个 `omnimux_bot_*` 工具契约表

所有工具均通过 `defineTool` 声明字面顺序 `name` → `description` → `parameters` → `output: { schema, render }`，单工具声明不超过 2000 字符，1:1 登记至 [dsh.manifest.json](../plugins/plugins/omnimux-bots/dsh.manifest.json) 与 [工具契约清单 §3.17](../plugins/docs/contracts/plugin-agent-tools-inventory.md)。

| # | 里程碑 | OmniMux 工具名 | DS Bot `v0.4.3` 原名 | 核心参数 | 可见作用域（`when`） | `output: { schema, render }` | `confirm` |
|---|---|---|---|---|---|---|---|
| 1 | M1 | `omnimux_bot_list` | `list_bots` | `bot?`, `group?` | 全部 Bot 会话 | 文本摘要 + 列表渲染 | 否 |
| 2 | M1 | `omnimux_bot_create` | `create_bot` | `name`, `role`, `instructions`, `brief?`, `model?`, `effort?`, `work_dir?`, `section?`, `avatar?` | 仅 Main Bot（主聊/群内） | Bot 对象摘要 + 卡片渲染 | 否 |
| 3 | M1 | `omnimux_bot_update` | `update_bot` | `bot?`, `name?`, `role?`, `instructions?`, `color?`, `avatar?`, `model?`, `effort?`, `work_dir?`, `extra_dirs?`, `section?` | 全员改自己 / Main 改非隐私他人 | 更新字段摘要 + 卡片渲染 | 否 |
| 4 | M1 | `omnimux_bot_stop` | `stop_bot` | `bot`, `reason?` | 仅 Main Bot | 中止状态摘要 + 状态渲染 | 否 |
| 5 | M1 | `omnimux_bot_list_models` | `list_bot_models` | 无 | 全部 Bot 会话 | 模型列表摘要 + 表格渲染 | 否 |
| 6 | M2 | `omnimux_bot_delegate` | `delegate_work` | `to`, `goal`, `follow_up_to?`, `deliver_to?`, `when?`, `request_id?` | 全部 Bot（非群后台任务） | 工单 `#W…` 摘要 + 工单渲染 | 否 |
| 7 | M2 | `omnimux_bot_ask_back` | `ask_back` | `question`, `work_id?` | 被派活执行中会话 | 反问阻塞回执 + 卡片渲染 | 否 |
| 8 | M2 | `omnimux_bot_answer_work` | `answer_work` | `answer`, `work_id?` | 派活方会话 | 恢复工单回执 + 状态渲染 | 否 |
| 9 | M2 | `omnimux_bot_cancel_work` | `cancel_work` | `target`, `reason?` | 派活方 / Main Bot | 取消计数摘要 + 状态渲染 | 否 |
| 10 | M2 | `omnimux_bot_note` | `note_bot` | `to`, `note` | 私聊会话 | 静默入队回执 + 便签渲染 | 否 |
| 11 | M2 | `omnimux_bot_start_task` | `task_start` | `title`, `brief`, `workdir?` | Bot 主聊与群会话 | 字符串回执（M2 起对齐 DS Bot）+ 卡片渲染 | 否 |
| 12 | M2 | `omnimux_bot_task_send` | `task_send` | `task`, `text` | Bot 主聊与群会话 | 追加指令回执 + 状态渲染 | 否 |
| 13 | M2 | `omnimux_bot_task_stop` | `task_stop` | `task` | Bot 主聊与群会话 | 停止任务回执 + 状态渲染 | 否 |
| 14 | M2 | `omnimux_bot_task_list` | `task_list` | 无 | Bot 主聊与群会话 | 任务列表摘要 + 列表渲染 | 否 |
| 15 | M2 | `omnimux_bot_task_read` | `task_read` | `task` | Bot 主聊与群会话 | 分页全文摘要 + 文本渲染 | 否 |
| 16 | M3 | `omnimux_bot_group_create` | `create_group` | `members`, `name?`, `notice?`, `avatar?`, `admin?`, `mode?`, `section?` | 仅 Main Bot | 群聊摘要 + 卡片渲染 | 否 |
| 17 | M3 | `omnimux_bot_group_update` | `update_group` | `group`, `name?`, `avatar?`, `notice?`, `add_members?`, `remove_members?`, `admin?`, `mode?`, `work_dir?`, `extra_dirs?`, `section?` | Main Bot / 群管理员 | 群变更摘要 + 状态渲染 | 否 |
| 18 | M3 | `omnimux_bot_group_delete` | `delete_group` | `group`, `confirm` | 仅 Main Bot | 归档删除回执 + 确认渲染 | **是（`confirm: true`）** |
| 19 | M3 | `omnimux_bot_group_post` | `post_to_group` | `group`, `message`, `intent?`, `report_back?` | Main 任意群 / 成员本群 | 发帖与回报 ID 摘要 + 卡片渲染 | 否 |
| 20 | M3 | `omnimux_bot_group_read` | `read_group_chat` | `group`, `seq?`, `before_seq?`, `query?` | Main 任意群 / 成员本群 | 账本行列表摘要 + 消息渲染 | 否 |
| 21 | M3/M4 | `omnimux_bot_read_own_chat` | `read_own_chat` | `query?`, `around?`, `part?`, `call_id?`, `offset?`, `group?` | 全部 Bot 会话 | 跨段检索结果 + 片段渲染 | 否 |
| 22 | M3 | `omnimux_bot_group_task` | `group_task` | `action`, `goal?`, `id?`, `status?`, `progress?`, `result?`, `reason?`, `bot?`, `group?` | 仅群内成员会话 | 群任务板变更摘要 + 列表渲染 | 否 |
| 23 | M3 | `omnimux_bot_group_todo` | `group_todo` | `group`, `action`, `text?`, `id?`, `done?` | 群内及可见群会话 | 待办清单摘要 + 清单渲染 | 否 |
| 24 | M3 | `omnimux_bot_group_goal` | `group_goal` | `group`, `action`, `title?`, `brief?`, `objective?`, `acceptance?`, `constraints?`, `stages?`, `items?`, `bot?`, `task_id?`, `stage?`, `status?`, `note?`, `evidence?` | Main / 管理员写；成员只读 | 群 Goal 状态摘要 + 阶段渲染 | 否 |
| 25 | M4 | `omnimux_bot_remember` | `bot_remember` | `text`, `replace?`, `topic?`, `until?`, `pin?`, `always?`, `scope?` | 全部 Bot 会话 | 记忆写入回执 + 条目渲染 | 否 |
| 26 | M4 | `omnimux_bot_forget` | `bot_forget` | `entry`, `topic?`, `always?`, `scope?` | 全部 Bot 会话 | 删除与撤销 ID 摘要 + 状态渲染 | 否 |
| 27 | M4 | `omnimux_bot_recall` | `bot_recall` | `query?`, `topic?`, `scope?` | 全部 Bot 会话 | BM25 / 主题全文摘要 + 片段渲染 | 否 |
| 28 | M6 | `omnimux_bot_approve_cli_action` | `approve_agent_action` | `action`, `detail?` | 仅本地 CLI Bot 会话 | `{ decision: 'allow' | 'deny' }` | 否 |

### 2.2 Apache-2.0 `src/vendor/*` 合规复用矩阵

仅将无宿主耦合的纯逻辑核以固定上游 commit `5a9dc8d3dc9e2dc22679a97e7028476ace62640c` 纳入 `plugins/plugins/omnimux-bots/src/vendor/`，逐文件记录字节数与 SHA-256 至 [license-registry.json](../plugins/scripts/license-registry.json) 与 [omnimux-bots LICENSE](../plugins/plugins/omnimux-bots/LICENSE)；凡需裁剪或替换品牌/工具依赖的模块，必须按 Apache-2.0 §4(b) 在文件头注明修改日期与变更说明。

| 里程碑 | 目标文件（`src/vendor/...`） | DS Bot `v0.4.3` 源文件 | 裁剪与 §4(b) 改造说明 |
|---|---|---|---|
| M1（已引入） | `threads.js` | `ds-bot/src/host/threads.js` | 原封复用（已登记） |
| M2 | `coordination-db.js` | `ds-bot/src/host/coordination-db.js` | **§4(b) 适配**：`node:sqlite` 5 表协调状态机；剥离 DS Bot 宿主生命周期 `install(rt)`（L3442–3551）与未用辅助 `isFatalCorruptError`（L19–21），更新文件头注释与 L569 损坏告警前缀 `'ds-bot: ...'` → `'omnimux-bots: ...'`，并在文件头与 `LICENSE` 附 Apache-2.0 §4(b) 修改声明 |
| M2 | `handoff-budget.js` | `ds-bot/src/host/handoff-budget.js` | 纯字节预算与结果裁剪，原封复用 |
| M3 | `mentions.js` | `ds-bot/src/shared/mentions.js` | 纯 `@Name`/`@all` 跨端一致解析，原封复用 |
| M3 | `room-message.js` | `ds-bot/src/host/room-message.js` | 三态零回声纯协议函数，原封复用 |
| M3 | `group-replies.js` | `ds-bot/src/shared/group-replies.js` | 纯回复合并助手，原封复用 |
| M3 | `goals-reducer.js` | `ds-bot/src/host/goals.js`（L1–458） | **§4(b) 抽取改造**：仅提取纯 Goal 状态机与归一化函数（L1–458），剥离 `defineTool`、`@deepseek-ai/*`、`./tools.js` 与 `install(rt)`（L460–952），内联并导出 `GOAL_IDLE_NUDGES = 2`、`GOAL_STAGE_REWORK_LIMIT = 4` 与代理对安全的 `headOf` 垫片，导出 `DUTY_*`/`NUDGE_LINE`/`RESUME_LINE` 等常量并将 `DS Bot`/`group_goal` 去品牌替换为 `OmniMux Bots`/`omnimux_bot_group_goal`，附 Apache-2.0 §4(b) 修改声明 |
| M4 | `memory-entries.js` | `ds-bot/src/host/memory-entries.js` | 纯 Markdown 记忆解析与密钥过滤，原封复用 |
| M4 | `memory-search.js` | `ds-bot/src/host/memory-search.js` | 纯 BM25 评分与索引构建，原封复用 |
| M4 | `memory-pending.js` | `ds-bot/src/host/memory-pending.js` | 纯 `pending.json` WAL 校验，原封复用 |
| M4 | `steward.js` | `ds-bot/src/host/steward.js` | **§4(b) 适配**：纯上下文管家阈值计算（`linesFor`）、提示词模板、JSON 决策解析（`parseDecision`）、检查点计数与工具配对安全截取核心（`selectRetainedRange`，不调用 `completeAuxiliary`）；内联纯 `estimateTokens` 垫片（源自 `text.js`），将 `'DS Bot'` 去品牌为 `'omnimux-bots'`、`'read_own_chat'` 对齐为 `'omnimux_bot_read_own_chat'`，附 Apache-2.0 §4(b) 修改声明 |
| M4 | `context-pack.js` | `ds-bot/src/host/context-pack.js` | **§4(b) 适配**：统一上下文重建纯逻辑（工具轨迹/交接/检查点/CLI 重放/摘要/回退上下文/私聊简报）；保留复用 `./handoff-budget.js`（`utf8Bytes`），内联纯垫片 `REPLY_KIND`、`textOf`、`estimateTokens`、`clip`，设 `DEFAULT_TOOL_SKIP = new Set(['ask_user_question'])`（移除 `group_relay` 等上游专有工具），将注释 `'DS Bot'` 与 `'read_own_chat'` 对齐为 `'omnimux-bots'` 与 `'omnimux_bot_read_own_chat'`，附 Apache-2.0 §4(b) 修改声明 |
| M4 | `context-messages.js` | `ds-bot/src/host/context-messages.js` | **§4(b) 适配**：非唤醒与纯上下文消息权威分类器（`CLOCK_SOURCE_KINDS`、`CONTEXT_ONLY_SOURCE_KINDS`、`isSilentBotSource`、`isClockSource`、`isSnapshotContextSource`、`isContextOnlySource`、`isContextOnlyMessage`）；内联并导出 `SOURCE_KIND = 'omnimux-bots'`（对齐 `delivery.js` `BOTS_SOURCE_KIND`）及 `omnimux-bots-*` 记忆/时钟/转发来源常量，将 `isSilentBotSource` 对齐 `delivery.js`（`silent === true` 或 `role` 为 `note` / `cancelled` / `stopped` / `task-handoff`），附 Apache-2.0 §4(b) 修改声明 |
| M6 | `local-agents/lines.js` | `ds-bot/src/host/local-agents/lines.js` | 64 MiB 行分帧纯传输原语，原封复用 |
| M6 | `local-agents/jsonrpc.js` | `ds-bot/src/host/local-agents/jsonrpc.js` | 纯 JSON-RPC 2.0 对端协议，原封复用 |
| M6 | `local-agents/mcp.js` | `ds-bot/src/host/local-agents/mcp.js` | **§4(b) 适配**：`serverInfo` 对齐 `omnimux-bots`，Tool 名对齐 `omnimux_bot_*` |
| M6 | `local-agents/mcp-stdio.js` | `ds-bot/src/host/local-agents/mcp-stdio.js` | **§4(b) 适配**：环境变量前缀与日志标识去品牌化 |

---

## 3. 调研与显式范围/契约演进决策

### 3.1 `omnimux_bot_start_task` M2 契约演进（Survey #1）

- **M1 基线保持**：M1 保持 `v0.1.0` 既有输入 `{ title, brief }` 与 JSON 返回 `{ botId, taskId, sessionId }`，确保现有基线门禁与单测零破坏。
- **M2 显式切换**：M2 将 `omnimux_bot_start_task` 升级为 DS Bot `task_start` 对等契约，增加可选 `workdir` 参数，返回值切换为结构化文本摘要（含任务 ID、标题与路由提示）加 `output: { schema, render }`，并同步在 M2 PR 中更新 [scope.test.js](../plugins/plugins/omnimux-bots/src/host/scope.test.js)、[index.test.js](../plugins/plugins/omnimux-bots/src/host/index.test.js)、`dsh.manifest.json` 与 `plugin-agent-tools-inventory.md` §3.17。

### 3.2 `omnimux_bot_read_own_chat` M3 → M4 演进（Survey #2）

- **M3 轻量可用**：M3 先行交付 `omnimux_bot_read_own_chat` 的当前会话 `sessionController.page` 内存扫描回退实现，满足成员在群聊/私聊内回溯近期自身对话的需求。
- **M4 全量升级**：M4 引入 `<dataDir>/chat-index.sqlite`（FTS5 trigram + 脱敏 `tool_outputs` 表）与 `parts.js` 分段交接机制后，无缝升级为支持跨分段全文检索、`around` 锚点窗口定位、旧段交接笔记读取与 `call_id` 工具输出分页回溯。

### 3.3 首启默认 Main Bot 与隐私 Bot 删除后保护（已批准产品决策）

- **首启默认 Main Bot 策略**：
  1. 当 `omnimux-bots` 已启用且 Bot 列表为空时，侧栏空态同时提供「创建默认主 Bot」一键引导与「自定义创建」弹窗入口，不自动污染或干扰纯项目会话用户。
  2. 用户通过任意入口创建团队中的首个 Bot 时，自动将其纳入 `mainBotIds`（设为 Main Bot）；Main Bot 不可设为隐私 Bot（`private: true`），团队内有存活 Bot 时至少保留 1 个非隐私 Main Bot。
  3. 存量 `v1` 状态迁移至 `v2` 时，首个已有 Bot 自动成为 Main Bot。
- **隐私 Bot 删除后保护（`privateArchives`）**：
  1. 删除隐私 Bot 时，系统**不删除**用户原工作目录中的任何真实文件，而是将原 `workDir` 规范路径、归档标识与历史 Session ID 写入 `state.privateArchives`。
  2. 只要条目仍在 `privateArchives` 中，`privacy.js` 对其他所有 Bot 及群聊继续屏蔽该路径树与 Session ID。
  3. 仅当用户在团队设置弹窗中经二次确认弹窗显式「解除保护」后，才从 `privateArchives` 移除对应保护条目。

### 3.4 M4 分层记忆、审查整理与上下文管家契约

- **三作用域不变量与上限**：`MEMORY_LIMITS = { entry: 300, group: 12_000, bot: 8_000, team: 4_000, topic: 16_000, topics: 40 }`，`WINDOW_SHARE = 0.02`（常驻 `MEMORY.md` 快照单作用域不超过模型可用窗口的 2%），`agent/pre-step` BM25 自动召回每轮最多注入 `5` 条，14 天删除再写入防护采用 `READD_SIMILARITY = 0.8` 与 `READD_SHARED_MIN = 2`，并拦截密钥/口令/证件号与外部不可信输入（如 `im:` / `api:` 来源注入）。
- **工具面与 `chat-index.sqlite`**：M4 新增 `omnimux_bot_remember`、`omnimux_bot_forget`、`omnimux_bot_recall` 并将 `omnimux_bot_read_own_chat` 升级为 FTS5 trigram 跨段与 `call_id` 检索，M4 完成后累计工具数为 **27** 个（全量 28 个工具于 M6 补齐）。
- **宿主桥接与压缩服务**：`memory-review.js`、`memory-tidy.js`、`memory.js` 与 `parts.js` 均经 `omnimuxBotLlmBridge.completeAuxiliary` 与 `omnimuxBotLlmBridge.registerZeroLlmInterceptor` 运行，不直访 `ctx.llm`，不修改深冻结 `'llm/stream'` options，且不在 `omnimux-bots` `peerDependencies` 中添加 `@deepseek-ai/dsh-compaction`。
- **界面双入口与 Hub HTTP**：`MemoryPanel.jsx` 同时接入右侧 `BotInspector`「记忆」标签页与 `GroupDrawer` 第 4 标签页「群记忆」（替换 M3 占位文案），通过 Hub `/omnimux/bots/*` 记忆子路由提供三作用域浏览、写入/删除、单条撤销、审查/整理状态及整批撤销。

### 3.5 M5 隐私 Bot 单向隔离、策略守卫与归档保护契约

- **原创宿主模块与零新增 Vendor**：`plugins/plugins/omnimux-bots/src/host/privacy.js` 为 100% 原创 AGPLv3 宿主代码（与上游参考 `ds-bot/src/host/privacy.js` 标准化行重叠率 `< 15%`），不向 `src/vendor/*` 新增文件，不使用静默空 `catch {}` 块，并仅通过 `ctx.get?.(...)` 读取可选宿主服务（遵守 `verify-plugin-load.mjs`）。
- **最早 `tools/execute` 与 `tools/pre-execute` 屏障**：`src/host/index.js` 在 `offStep` 之后、`approvals` 与 `extraFolders` 之前挂载 `privacy = createPrivacyService(...)`，注册 `{ prepend: true }` 级 `tools/pre-execute`、`tools/execute` 与 `agent/created` 监听；`callerOf(exec)` / `callerBotIdOf(exec)` 沿 `agent.id` / `agent.session?.id` 与 `session.header.parentSession` 链回溯并带环检测（`seen = new Set()`），保证子智能体（subagent）继承所属 Bot 的隐私作用域。
- **仅用户 HTTP 可设 `private`（27 工具契约不变）**：`private` 标记仅允许用户通过受鉴权 Hub HTTP 界面创建或切换，严禁暴露在 `omnimux_bot_create` / `omnimux_bot_update` 参数模式中且 AI 工具调用携带 `private` 时以 `forbidden` 拒绝；M5 不新增任何 Agent 工具，维持 `tools.js` 与 `dsh.manifest.json` 27 个工具 1:1 同步。
- **角色、群聊、复制、`extraDirs` 与独占 `workDir` 不变量**：
  - 隐私 Bot 不可设为主 Bot（创建 `main: true`、`setMain` 晋升或对主 Bot 开启 `private` 均拒收），不可加入任何群聊且已有群成员不可切换为 `private: true`（`roster.js` 与 `groups.js` 双向校验），不可克隆/复制（`assertNotPrivateClone`），且 `extraDirs` 必须为空（切入 `private: true` 时同步清理已登记的 writable roots）。
  - 隐私 Bot 必须拥有独立非团队 `workDir`（`cleanWorkDir` 结果不得为 `undefined`，禁止回退团队默认工作区 `workspaceId`）。
  - `checkDirectoryOverlap` 经 `realBeyond` 规范化防祖先软链逃逸，执行双向非重叠校验：当候选为隐私 Bot 时校验 `teamDir`、全部其他 Bot（`workDir` / `workspaceId` / `extraDirs`）、全部群聊（`workDir` / `extraDirs` / 活跃非空 `memberDirs`）与 `privateArchives`；当候选为非隐私 Bot 或群聊时校验其不重叠任何活跃隐私 Bot 与 `privateArchives`（含 `workDir`、`archivePath` 与 `extraDirs`）。
- **DSH `0.2.3-alpha.2` 非 `'never'` 审批策略守卫**：针对 `user-approval/src/index.ts:302` 在 `effectivePolicy === 'never'` 时直接短路返回 `'rejected'`，且 `setApprovalPolicy` 仅接受 `'ask' | 'never'`（传入 `'always'` 会抛出 `TypeError`），`privacy.js` 与 `runtime-config.js` 在创建、编辑、会话配置（`configureSession`）、`agent/created`、`tools/pre-execute` 与 `tools/execute` 全路径拒绝 `'never'` 类预设（如 `'danger-full-access'`），并将隐私 Bot（含无显式预设而继承默认 `'never'` 或存在 `'never'` override 的会话及其子会话）的沙盒收敛为 `'workspace-write'`、审批策略强制设为 `'ask'`。
- **TOCTOU 外发/外写二次复验契约（SM2）**：隐私 Bot（或隐私作用域工作流）发起外部写入或对外发送（委派、便签、反问、回复、取消、能力共享或跨工作目录写入）时，须通过 `privacy.setCrossBoundaryGuard` 注入的守卫触发显式审批，并在用户批准后立即复验目标、规范化路径与内容哈希，若在审批期间发生漂移则 fail-closed 拒绝执行。
- **`privateArchives` 删除后保护（既定决策 R1.2）**：删除隐私 Bot 时保留 `workDir` 磁盘文件不动，通过 `realBeyond` 规范化 `workDir` 并收集全部历史 `sessionIds`（含 `coordDb` 关联会话），以 `archiving: true` 写入 `state.privateArchives` 并在 `memory.archiveBotMemory` 完成后回填 `archivePath`、清除 `archiving`；`indexSessions` 将 `privateArchives[].sessionIds` 纳入 `ownedSessionIds` / `blockedSessionIds` / `inputBlocked` 持续屏蔽，直至用户在团队设置中经显式二次确认调用 `releaseArchive(id, { confirmed: true })` 解除保护。
- **DSH `0.2.3-alpha.2` 沙盒边界与 `strictShell` 闭合白名单有限威胁模型**：
  1. **DSH `0.2.3-alpha.2` 沙盒边界**：`ctx.sandbox` / `ctx.sandboxPolicy`（`dsh-sandbox-local`）仅提供操作系统级**写隔离**（macOS Seatbelt `(allow default)` + `(deny file-write*)`、Linux `--ro-bind / /` / Landlock `readOnly: ['/']`、Windows 读取不设防），不提供内核级 `privateDirs` 读排除原语。因此 `bash` / `pwsh` / `terminal_send` 的跨 Bot 读隔离统一在 `tools/execute` 隐私屏障中执行结构化门控，同时明确工作区内既有本地可执行脚本文件（如 `node docs/a.js`、`awk -f docs/notes.txt`）属于同操作系统账号下的可信团队文件（其写入与软链目标已分别受 `write` / `edit` / `apply_patch` 与 `ownerInText` 隐私边界拦截）。
  2. **`strictShell` 闭合白名单（默认拒绝）**：当 `hasOtherProtectedBots(self) === true` 时，`bash` / `pwsh` / `terminal_send` 对命令、标志、展开语法与终端编辑字符实施默认拒绝：
     - **受允许命令与标志**：仅放行已审计的无逃逸核心读/处理工具（其中全部带选项核心工具均采用声明式 `OptionSpec` 解析器：`grep`/`egrep`/`fgrep`、`rg`、`ls`/`dir`、`sort`、`printf`、`diff`、`file`、`wc`、`stat`、`cat`/`head`/`tail`/`nl`/`uniq`/`cut`/`paste`/`comm`/`cmp`/`tr`/`rev`/`fold`/`fmt`/`column`/`readlink`/`realpath`/`which`/`type`/`pwd`/`basename`/`dirname`，以及 `pwsh` 下的 `STRICT_PWSH_CMDLET_SPECS` 如 `get-childitem`/`gci`/`get-content`/`select-string` 等；逐字符校验短选项簇、按 `argShort`/`argLong` 消费内联或后续参数并对 `-f`/`-o`/`-T` 等路径操作数无长度上限直接截取 `optStr.slice(pos + 1)` 送入 `privacy.js` 与 `cross-boundary-guard.js` 目录边界检查，彻底消除 `16`/`64` 固定截断上限；对全部未显式列入白名单的未知短/长选项及 `-r`/`-R`/`-d`/`-D`/`-L`/`-H`/`-z`/`--follow`/`--pre`/`--search-zip`/`--compress-program`/`printf -v`、`diff` 目录操作数与 `-l`/`--paginate`/`--from-file`/`--to-file`（同时将 `--context`/`--unified` 收敛至 `optArgLong`）、`file` 的 `-f`/`--files-from`/`-m`/`-M`/`--magic-file`/`-L`/`--dereference`/`-z`/`-Z`/`--uncompress*`/`-C`/`-S`、`wc --files0-from`、`stat -L`/`--dereference` 与 `pwsh` `gci`/`get-childitem` `-Recurse`/`-FollowSymlink` 一律 fail-closed 拒绝）、`cd`/`chdir`/`pushd`/`popd`（含 `stat` + `X_OK` 可达性校验、子 Shell 帧栈与条件/失败分支单调并集跟踪，上限 32）、安全循环/占位关键字、`awk`（仅零操作数 `--version`/`-W version` 或 `-f <非 stdin 脚本>`）、脚本运行时（仅零操作数版本查询或白名单参数配显式非 stdin 脚本文件）、无 `-L/-H/-follow/-exec*` 等动作标志的 `find`、受限 `xargs`（禁 stdin 重定向/`-a`/占位符/非管道；管道仅允许 `ls` 到 `wc` 或安全输出/路径基元 `echo`/`basename`/`dirname`/`true`/`false`），以及经声明式短选项簇/长选项解析器校验（未知选项默认拒绝、全路径校检危险环境变量）的安全包装器（`env`/`exec`/`timeout`/`time`/`arch`/`nice`/`stdbuf`/`caffeinate`/`command`/`builtin`/`nohup`）。
     - **闭合词法展开与变量拒收规则（`strictShell` POSIX & PTY）**：
       1. **波浪号与混合 Token 拒收**：默认拒绝全部目录栈/用户波浪号展开（`~+`、`~-`、`~+N`、`~-N`、`~user`）以及任何将 `~` 与花括号 `{...}`、引号/转义或 `$` / `${...}` 组合的 Token（含命令参数、重定向与赋值右值，如 `"~"`、`~""`、`""~+`、`~{"",+}`、`\~`）；仅放行纯字面未加引号的 `~` 或 `~/...`（词首或赋值 `=` / `:` 后，按 `home` 解析），或纯单引号字面文本 `'...'`（如 `echo 'literal ~'`，Bash 不对其执行波浪号展开）。
       2. **可展开变量/参数引用与变量声明/赋值拒收**：拒绝一切可由 Bash 展开的参数与变量引用（含未加引号或双引号 `"..."` 内的 `$VAR`、`${VAR}`、`$HOME`、`$PWD`、`$OLDPWD`、`$IFS`、`$1`、`$@`、`$*`、`$_` 等全部位置/特殊/普通参数展开，以及全部 `${...}` 修饰符、切片、间接引用与数组下标）；仅放行纯单引号字面文本 `'...$FOO...'`、ANSI-C 字面 `$'...'` 与反斜杠转义 `\$FOO` / `"\$FOO"` 等 Bash 不执行参数展开的字面形式。同时默认拒绝全部 Shell 变量声明/作用域/修改内置命令（`local`、`readonly`、`declare`、`typeset`、`export`、`unset`）与独立或命令前缀内联变量赋值（`VAR=...`、`VAR+=...`、`VAR[...]=...`），并同步保留无界 `$IFS` 分词（无静默 64 词截断）与 `readonly`/`declare -r`/`typeset -r` 作为 `strictShell: false` 纵深防御解析能力。
       3. **未引号花括号展开拒收**：拒绝任何包含 `~`、`$`、`/`、`\` 或 `..` 的未加引号花括号展开（如 `{1..9}`、`{..,x}`、`{a/b,c}`、`{$A,b}`、`{~+,a}`）；仅放行不含上述字符的简单局部文件名/扩展名花括号（如 `docs/{a,b}.txt`、`ls {sub,docs}`）。
     - **默认拒绝项**：其余未列举二进制（如 `ed`/`sqlite3`/`ex`/`vi`/`gdb`/`sed`/`tar`/`git`/`script` 等）、子 Shell 解释器、动态求值、TTY/历史修改器（`stty`/`bind`/`fc`/`history`、`terminal_send` `!` 历史展开）以及控制/退格/Tab/ESC 编辑字节（`terminal_send` 仅允许 `\n` 与可打印 UTF-8，`bash`/`pwsh` 仅额外允许 `\t` 与 `\r\n`）一律 fail-closed 拦截。

### 3.6 M6 本地 CLI 智能体接入、隔离 Profile 与审批桥契约

- **纯传输层复用（`src/vendor/local-agents/*`）与 ASAR 独立执行**：按 Apache-2.0 §4(b) 纳入 `lines.js`、`jsonrpc.js`、`mcp.js`、`mcp-stdio.js`（共 4 个纯传输模块，登记至 `license-registry.json` 与 `omnimux-bots/LICENSE`），保留 `mcp-stdio.js` 零相对导入以支持 `app.asar` 环境下解压至 `0o700` 临时目录由外部 CLI 启动的 `node` 直接执行。
- **三类驱动、惰性探测与隔离边界**：
  1. `ClaudeEngine`（`stream-json`）、`CodexEngine`（`app-server --listen stdio://`，单会话独立进程）与 `AcpEngine`（22 个内置 CLI + 自定义 `local-acp-<id>`，支持 `http -> stdio -> none` MCP 降级），统一以 `omnimux_bots` 作为回环 MCP 服务器标识。
  2. 插件启动与 `listModels()` 零子进程探测；显式探测使用隔离 `probeEnv` 与进程组超时清理；运行时 `cleanEnv()` 剥离宿主密钥与内部变量；隔离 Profile（`CLAUDE_CONFIG_DIR` / `CODEX_HOME`）禁止目录重叠与危险 env，删除后写入 `retiredProfiles` 防重绑。
  3. 仅用户可切换 Bot 引擎并自动触发分段换段（同时清空不适用的 `extraDirs` 与 `agentPreset`）；`omnimux_bot_approve_cli_action` 成为第 28 个团队工具，严格校验证据源、`allow_once` 选项存在性、`{ "decision": "allow" }` JSON 响应与回传时只读权限，并向隐私 Bot 用户显式揭示本地 CLI 自带工具不受隐私 Bot 文件/Shell 守卫约束。

---

## 4. 跨里程碑验收标准（AC-1 至 AC-10）

每个垂直里程碑 PR 合并前，须跑通仓内全部自动化门禁、Node 24 `dist:mac-smoke` 打包，并在隔离桌面应用中使用免密钥 Mock 模型通过 `app/scripts/verify-desktop-acceptance.mjs` 校验（绑定最终 HEAD SHA 与 `inputsSha256`，`status: "verified"`，`0` 意外浏览器错误，覆盖亮/暗双主题、打开态浮层与 `390px` 窄屏）：

- **AC-1（首页与草稿隔离回归）**：在项目会话保留未发送草稿，在 Bots、任务、群聊与项目间切换并刷新后，各会话草稿互不覆盖、左侧树分组与折叠态正常恢复。
- **AC-2（归属隔离与项目搜索过滤）**：Bot 主对话、后台任务、历史分段与群成员会话的 Session ID 均被归属索引屏蔽，不出现在项目目录树，且项目正文搜索（包括 20+ Bot 会话干扰）不泄漏任何 Bot/群会话。
- **AC-3（幂等投递与 `SIGKILL` 冷恢复）**：同一 `request_id` 重试不重复建单或重发消息；`SIGKILL` 重启宿主后，`coordination.sqlite`、`ledger/*.jsonl` 与待处理收件箱完成冷恢复对账，不丢报、不双发。
- **AC-4（Beta 门禁与双主题/窄屏自适应）**：新 Profile 默认关闭 `omnimux-bots`，显式启用并在升级后保留；亮/暗双主题、打开态菜单/弹窗及 `390px` 窄屏抽屉下无横向溢出、对比度合规、键盘 `Escape`/焦点陷阱正常。
- **AC-5（M1 · 团队、Main Bot 与运行配置闭环）**：空态提供「创建默认主 Bot」与「自定义创建」；首个 Bot 自动成为 Main Bot；向 Main Bot 发送建队请求后连续调用 `omnimux_bot_create` 在侧栏生成带角色/指令的团队成员；普通 Bot 无权调用 `create`/`stop`；切换单 Bot 模型不污染全局默认模型（C16）；`extraDirs` 命中目录自动放行写入；编辑与 `ConfirmModal` 删除生效。
- **AC-6（M2 · 1v1 协作与后台任务闭环）**：Main Bot 并发调用 `omnimux_bot_delegate` 派活（`#W1`、`#W2`），验证 `ask_back` 挂起让回合（D4）与 `answer_work` 恢复、零唤醒 `omnimux_bot_note` 仅在下一次唤醒第 1 步附带并在 `user/message` 后 ack（D1）、前台忙态自动派生 `bot-handoff`、`TaskHeaderBar` 展示活跃任务/停滞暂停「继续」/隐藏审批卡片，以及 `omnimux_bot_task_send/stop/list/read` 闭环。
- **AC-7（M3 · 多 Bot 群聊协作与主视图）**：切入 `omnimux-bots:room` 主视图时首页左侧 Bots / 群聊 / 项目栏保持展开；用户发言与 `@` 补全按 `resolveUserInvite` 唤醒；Bot 正文 `@Name` 仅高亮不自动唤醒（零回声）；群内委派按 `room_work` 栅栏汇总；`room-reports` 在群轮次与审批落定后原子回报发起方；`group_task` / `group_todo` / `group_goal` 实时更新；`omnimux_bot_group_delete` 触发 `confirm: true`；隐藏成员审批与「全部停止」生效。
- **AC-8（M4 · 分层记忆、管家与跨段检索）**：个人/群/团队三层记忆通过 `pending.json` 原子发布并可在 `MemoryPanel` 执行单条撤销与整理整批撤销；`agent/pre-step` 生效 4 层读取（含 2% 上限与 BM25 召回）；`omnimux_bot_remember` 拦截密钥与 14 天重复写入；长对话触发检查点或原子换段交接包（零 LLM 确认）；`omnimux_bot_read_own_chat` 通过 FTS5 精确找回旧段与 `call_id` 工具输出。
- **AC-9（M5 · 隐私单向隔离）**：仅用户 HTTP 可开启 `private`；禁任 Main Bot、禁入群、零 `extraDirs`、目录非重叠与 `realBeyond` 软链逃逸拦截；其他 Bot 文件/Shell/搜索/会话工具无法触及隐私目录/记忆/Session ID/共享 DB；隐私 Bot 外发外写强制弹审批并做 TOCTOU 二次校验；删除隐私 Bot 后 `privateArchives` 持续屏蔽直到团队设置二次确认解除。
- **AC-10（M6 · 本地 CLI 智能体接入）**：支持免密钥本地 Fake CLI（Claude `stream-json` / Codex JSON-RPC / ACP stdio）探测、`cleanEnv()` 隔离、增量对话、`LOCAL_AGENT_SESSION_LOST` 换段、回环 HTTP/stdio MCP 鉴权与团队工具调用，以及 `omnimux_bot_approve_cli_action` 审批桥接。

---

## 5. Quality Loop 契约

## 假设

1. **宿主能力与门禁边界成立**：固定提交 `4b399c39` 的 DSH `0.2.3-alpha.2` 与现有 Hub `omnimux` 允许通过 `ctx.reflect.provide` 暴露 `omnimuxBotLlmBridge`（含 `completeAuxiliary` 与 `registerZeroLlmInterceptor`）并通过 `HOME_SCOPED_MAIN_PANELS` 保留群聊主视图左侧栏，且 M4 累计 27 个（全量 28 个）`omnimux_bot_*` 工具声明可满足 `verify-plugin-agent-tools.mjs` 的字符上限与相似度阈值，无需向 `omnimux-bots` `peerDependencies` 新增 `@deepseek-ai/dsh-compaction`。
2. **DSH 运行时回退路径确定有效**：在缺少 `exec.yieldTurn()` 与原语级零唤醒便签的宿主版本上，M2 的 `concludeTurn() + agent/pre-step` 让回合策略与 `inbox(kind='note', wake=0) + session/event` 确认机制能够等价实现不提前结案的阻塞反问与零唤醒便签；M4 的 `chat-index.sqlite` FTS5 trigram 索引与 `ctx.compaction` + `registerZeroLlmInterceptor` 能够完整实现跨段检索与零 LLM 确认交接。
3. **Apache-2.0 纯逻辑核与桌面包装可独立验收**：DS Bot `v0.4.3` 的纯逻辑核心（含 M4 记忆条目/BM25/WAL/上下文管家/打包/消息分类 6 模块）在剥离 `defineTool` 与宿主耦合后可在 Node 24 与 Chromium/Electron 44 下独立通过单测，离线 6 支柱演示、`MemoryPanel` 双入口界面与隔离 `dist:mac-smoke` + Mock LLM 能够提前暴露跨组件布局、Token、许可与数据契约缺陷。
4. **M5 原创隐私屏障与 DSH 审批策略收敛成立**：原创 `src/host/privacy.js` 以 `{ prepend: true }` 最早挂载于 `tools/execute` 与 `tools/pre-execute`（先于 `approvals` 与 `extraFolders`），配合 `realBeyond` 双向非重叠校验、`privateArchives` 会话索引屏蔽、将隐私 Bot 审批策略严格收敛为 `'ask'`（避开 `user-approval` `'never'` 短路与 `'always'` `TypeError`），以及在 DSH `0.2.3-alpha.2` 仅隔离写入的约束下对 `bash` / `pwsh` / `terminal_send` 实施 `strictShell` 闭合白名单、闭合词法展开与变量拒收（非 `~/...` 波浪号与混合引号/花括号/`$` Token、一切可展开 `$VAR`/`${VAR}` 与修饰符、变量声明与作用域内置命令 `local`/`readonly`/`declare`/`typeset`/`export`/`unset`、内联赋值 `VAR=...`、`VAR+=...`、含 `~`/`$`/`/`/`\`/`..` 的未引号花括号）、声明式包装器选项簇校验、单调 `cd` 帧栈与 TTY 控制字节门控（假定工作区既有本地脚本为可信团队文件），能够在不修改上游 DSH 与保持 27 工具不变的前提下实现单向隔离与 TOCTOU 防护。

## 证伪方式

1. **若宿主门禁或 DSH 适配假设失效**：在工作树执行 `corepack pnpm --dir plugins run check:boundaries`、`verify:tools`、`test:agent-tools`、`verify:licenses`、`test:licenses`、`verify:plugin-load` 或隔离桌面 `verify-desktop-acceptance.mjs` 时，任一工具声明、边界约束、C16 默认模型还原、D1/D4 协作、M4 `completeAuxiliary`/`registerZeroLlmInterceptor` 或 `chat-index.sqlite` FTS5 跨段检索用例失败（如默认模型被改写、便签触发额外唤醒、`ask_back` 提前结案或记忆超 2% 窗口上限），即证伪对应假设，须立即停止推进后续里程碑并修正宿主桥或回退逻辑。
2. **若演示/规格或隐私隔离假设失效**：运行 `node ui-demo/bots-projects/build.mjs --verify-vendor`、`model.test.mjs`、`copy-lint.mjs`、`ui-gate.mjs` 或 Playwright 交互走查时，出现 vendor 哈希漂移、非法 `--dsw-*` Token、中点 `·`、`MemoryPanel` 窄屏横向溢出、控制台错误、`realBeyond` 软链逃逸或隐私泄漏，即证伪当前设计已达标，必须回修实现与演示并重验至全绿。
3. **若 M5 隐私边界与审批策略守卫失效**：执行 `omnimux-bots` 单测与静态检查时，若出现以下任一反例即证伪 M5 实现并阻断推进：隐私 `tools/execute` 晚于 `extraFolders` 触发、`omnimux_bot_create` / `omnimux_bot_update` 接受 `private`、已有群成员或无独立 `workDir` Bot 可切为 `private`、`realBeyond` 未拦截 `teamDir` / `room.memberDirs` / `privateArchives` 或软链逃逸、`strictShell` 未能默认拒绝未列举二进制/短选项簇包装器/危险环境变量/`xargs` 管道路径注入/复杂波浪号与混合 Token/可展开 `$VAR` 或 `${...}` 引用/变量声明与赋值（`local`/`readonly`/`declare`/`typeset`/`export`/`unset`/`VAR=...`）/受限未引号花括号展开/`cd` 状态漂移或 `terminal_send` 控制编辑字节（或误杀约定纯字面良性白名单指令）、DSH `ApprovalService.effectivePolicy` 在隐私 Bot 或其子会话上仍为 `'never'`（或传 `'always'` 抛 `TypeError`）、删除隐私 Bot 后误删磁盘文件或历史 `sessionIds` 脱离 `ownedSessionIds` 屏蔽、未二次确认即可解除 `privateArchives`，或 `src/host/privacy.js` 与上游参考行重叠率 `>= 15%`。

---

## 旧标准变更

以下 2 条既有具名测试用例因本规格 §3.1 已批准的 M2 `omnimux_bot_start_task` 契约演进（返回值由 `{ botId, taskId, sessionId }` 切换为结构化文本摘要加 `output: { schema, render }`，以及后台任务 5 工具统一收口至 `createBotTasksService` 并对前台会话可见）而同步更新断言，原有作用域隔离、幂等性、权限校验与关闭释放约束全部保留：

- `plugins/plugins/omnimux-bots/src/host/scope.test.js` :: `Harness step admission exposes the start tool only to the foreground owner`
  - 原断言：`assert.deepEqual(await names(foreground), ['omnimux_bot_start_task'])`（仅 1 个启动工具）。
  - 变更理由：M2 交付后台任务 5 工具闭环（`omnimux_bot_start_task`、`omnimux_bot_task_send`、`omnimux_bot_task_stop`、`omnimux_bot_task_list`、`omnimux_bot_task_read`），全部挂入 `createBotTasksService` 且仅对前台会话暴露。
  - 新期望证据：更名为 `Harness step admission exposes the 5 task tools only to the foreground owner`，断言 `names(foreground)` 精确等于上述 5 个工具，`[child, task, other]` 仍返回 `[]`，`root.tools.schemas().length === 5`，关闭后全部清空。
- `plugins/plugins/omnimux-bots/src/host/index.test.js` :: `a Bot start-task tool is scoped, authority-bound, idempotent, and disposed on close`
  - 原断言：`assert.equal(first.botId, foreground.botId)` 与 `runtime.run(newTask(first.botId, ...))`。
  - 变更理由：按 §3.1 将 `omnimux_bot_start_task` 返回值从对象切换为结构化文本摘要，故字符串不存在 `.botId` 属性。
  - 新期望证据：保留 `assert.deepEqual(await definition.execute(args, exec), first)`、`assert.deepEqual([...taskAgent.tools.keys()], [])` 与 `assert.equal(agent.tools.size, 0)`，并新增断言 `typeof first === 'string'`、`/镜头交接/u` 匹配、`runtime.snapshot().tasks` 仅新增 1 条属于 `foreground.botId` 的任务、`options.when({ agent: taskAgent }) === false`、`state.rootTools.size === 0` 与 `newTask(foreground.botId, { requestId: 'tool:reserved' })` 拒收 `{ code: 'invalid' }`。
- `plugins/plugins/omnimux-bots/src/client/bot-team-ui.e2e.test.js` :: `5-tab BotInspector switches tabs, honors M4/M5/M6 placeholders, protects Main Bot deletion, and deletes via ConfirmModal`
  - 原断言：`assert.match(h.container.textContent, /M2 阶段接入/)`（M1 阶段尚未交付 M2 任务控制面板时的诚实占位文案）。
  - 变更理由：M2 已正式交付 `BotInspector` Tasks 标签页真实任务控制面板并移除 `M2 阶段接入` 占位文案。
  - 新期望证据：断言 Tasks 标签页展示 `/分镜评审/`、`/活跃任务/`、`/查看报告/` 且 `h.container.textContent.includes('M2 阶段接入') === false`，M4/M5/M6 占位与主 Bot 删改保护断言完整保留。
- `plugins/plugins/omnimux-bots/src/host/tools.test.js` :: `all 15 omnimux_bot_* tools match manifest, pass 2000-char & <0.8 Dice budgets, and contain zero middle dots`
  - 原断言：`assert.equal(defs.length, 15)`（M1+M2 阶段 15 个工具与 `dsh.manifest.json` 1:1 对齐）。
  - 变更理由：M3 交付 9 个群聊与跨回合检索工具（总计 24 个 `omnimux_bot_*` 工具并全部登记至 `dsh.manifest.json`），原测试同处校验 `assert.deepEqual(regNames, manifestNames)` 必须随清单同步扩展至 24 个工具。
  - 新期望证据：更名为 `all 24 omnimux_bot_* tools match manifest, pass 2000-char & <0.8 Dice budgets, and contain zero middle dots`，断言 `defs.length === 24`、`regNames` 与 `manifestNames` 精确相等，并保留全部 2000 字符上限、`< 0.8` Dice 相似度与零中点 `·` 校验。
- `plugins/plugins/omnimux-bots/src/host/tools.test.js` :: `all 24 omnimux_bot_* tools match manifest, pass 2000-char & <0.8 Dice budgets, and contain zero middle dots`
  - 原断言：`assert.equal(defs.length, 24)`（M3 阶段 24 个工具与 `dsh.manifest.json` 1:1 对齐）。
  - 变更理由：M4 SM2 交付 3 个长期记忆工具（`omnimux_bot_remember`、`omnimux_bot_forget`、`omnimux_bot_recall`，总计 27 个 `omnimux_bot_*` 工具并全部登记至 `dsh.manifest.json` 与 `plugin-agent-tools-inventory.md` §3.17），`assert.deepEqual(regNames, manifestNames)` 随清单扩展至 27 个工具。
  - 新期望证据：更名为 `all 27 omnimux_bot_* tools match manifest, pass 2000-char & <0.8 Dice budgets, and contain zero middle dots`，断言 `defs.length === 27`、`regNames` 与 `manifestNames` 精确相等，并保留全部 2000 字符上限、`< 0.8` Dice 相似度与零中点 `·` 校验。
- `plugins/plugins/omnimux-bots/src/host/tools.test.js` :: `all 24 omnimux_bot_* tools enforce exact when-gating across Project, Member, Group Member, Group Admin, and Main Bot`
  - 原断言：用例标题声明 `24`，仅校验已有 24 工具在 Project / Member / Group Member / Group Admin / Main Bot 间的 `when` 门控隔离。
  - 变更理由：M4 SM2 新增 3 个长期记忆工具（总计 27 个 `omnimux_bot_*` 工具），门控用例标题同步更名为 `27` 并增加断言验证 `omnimux_bot_remember`、`omnimux_bot_forget`、`omnimux_bot_recall` 仅对活跃 Bot 会话暴露、项目会话仍返回 `[]`。
  - 新期望证据：更名为 `all 27 omnimux_bot_* tools enforce exact when-gating across Project, Member, Group Member, Group Admin, and Main Bot`，保留全部既有项目会话 `[]` 与群角色隔离断言，并新增 3 个记忆工具门控断言。
- `plugins/plugins/omnimux-bots/src/host/bot-tasks.test.js` :: `start_task falls back cleanly when context > 60% or different workdir, and fg-handoff is idempotent`
  - 原断言：`assert.match(initPrompt, /Recent conversation context:/)`（M2 阶段本地拼接纯文本回退标题）。
  - 变更理由：M4 SM1 Advisory 2 将 `bot-tasks.js` 的 `summarizeRecentSessionContext` 对齐至 Apache-2.0 `vendor/context-pack.js` 的 `buildFallbackContext`（DSH 块数组格式提取），统一输出 canonical 标题 `[Recent context from your own chat]`，替代旧本地硬编码标题。
  - 新期望证据：保留 `overThreshold` 强制非分叉新建后台任务、上下文携带（含用户提示与助手回复内容）及 `fg-handoff` 幂等重放等全部行为断言，将标题正则同步更新为 `/\[Recent context from your own chat\]/`。
- `plugins/plugins/omnimux-bots/src/client/group-chat-ui.e2e.test.js` :: `GroupChatView, MentionInput, approvals/pauses, live streaming, and all 4 GroupDrawer tabs execute full M3 lifecycle`
  - 原断言：`assert.match(stage.textContent, /M4/)`（M3 阶段 `GroupDrawer` 第 4 标签页「群记忆」尚未接入 M4 记忆面板时的占位断言）。
  - 变更理由：M4 SM3 已正式在 `GroupDrawer`「群记忆」标签页接入 `MemoryPanel.jsx`（传入 `roomId`），移除 M4 占位文案（`BotInspector` 同类 M4 占位变更声明见 `specs/bots-m4-memory-ui.spec.md`）。
  - 新期望证据：保留全部 M3 群聊与 Drawer 其余标签页断言，并将「群记忆」标签页断言更新为验证真实 `GroupDrawer` 群记忆面板加载 `roomId` 记忆视图、添加/撤销条目与零中点约束。
