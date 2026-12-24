# Sync Upstream `ds-bot` Updates (`v0.4.12..v0.4.15`) into `omnimux-bots`

- 目标：将上游开源项目 `ds-bot`（`f45bf59c9..e818174f1`，覆盖 `v0.4.13`、`v0.4.14` 与 `v0.4.15`）中与 `omnimux-bots` 架构兼容的可靠性修复、性能热点优化、审批/外目录隔离加固、本地 CLI 智能体稳健性、只读工具并发标记、空分组清理工具（第 29 项工具 `omnimux_bot_delete_section`）及客户端 UI 与文案精修合入 `plugins/plugins/omnimux-bots`，并严格保持 DSH `0.3.0-rc.4`、`omnimux` Hub 边界、Apache-2.0 §4(b) 合规及零新增二进制媒体红线。
- 关联契约：`plugins/docs/contracts/plugin-agent-tools-inventory.md`、`DESIGN.md`、`plugins/docs/contracts/ui-copy-naming.md`

## 假设

1. 保持 `omnimux` Hub 对网关模型、凭据、连接器与隐私隔离边界的单一真源，仅同步 `ds-bot` 中与插件职责一致的协调数据库追踪（`exactSeq` / `scopedTargetSessionId` / `secretWaitTargetOf`）、异步持久化（`send-admissions.jsonl` 经 `node:fs/promises` 实现，禁止 Host 主线程同步文件 I/O）、群聊账本缓存与错误回合收尾、审批/外目录 TOCTOU 防护、本地 CLI/MCP 生命周期加固、记忆优化与客户端文案/层次精修，可以在不引入外部运行时依赖的前提下消除已知死锁与并发竞态。
2. 新增第 29 项工具 `omnimux_bot_delete_section` 仅面向主 Bot 开放且在删除前按事务复核条目数为 `0`，同时同步更新 `dsh.manifest.json`、`plugin-agent-tools-inventory.md` 与 `tools.test.js`，可使工具注册表保持 1:1 同步并通过预算与相似度门禁。
3. 客户端先交付离线前后对比 HTML 演示（`ui-demo/bots-ds-bot-v0.4.15-sync-demo.html`）并完成双主题与窄屏验收，再将 `模型 API` / `Model API` 命名、`BotFormModal` 字段层级、侧栏行内 `bot.role` 标签、分组柔和托盘样式与错误提示本地化落地至 `src/client/`，可满足零中点（`·`）、零裸 Hex/rgba 与 `--dsw-*` 白名单约束。

## 证伪方式

1. 若 `corepack pnpm --dir plugins run build:all`、`corepack pnpm --filter omnimux-bots test`、`corepack pnpm --filter omnimux test` 或任一 E2E 套件（`bot-team-ui.e2e.test.js`、`group-chat-ui.e2e.test.js`、`wave2-ui.e2e.test.js`、`wave3-ui.e2e.test.js`）失败，则集成或契约假设不成立。
2. 若 `verify:tools`、`test:agent-tools`、`verify:licenses`、`test:licenses`、`verify:decision-research`、`verify:dsw-tokens`、`lint:i18n`、`guard:popover`、`verify:stages`、`verify-tracked-media.mjs`、`verify-fix-regression-test.mjs` 或 `workspace-check.mjs --check` 任一门禁失败，则规范、许可或公开仓边界未达成。
3. 若渲染的 HTML 演示或客户端样式在亮/暗主题或 `390px` 窄屏出现横向溢出、对比度不足、未定义 Token 或中点字符，则 UI 精修未达标。

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：contract
- 决策边界：同步上游 `ds-bot` `v0.4.12..v0.4.15` 兼容更新至 `plugins/plugins/omnimux-bots`（含 `src/vendor/`、`src/host/`、`src/client/`、`dsh.manifest.json` 与 `README.md`），并将 `plugins/docs/contracts/plugin-agent-tools-inventory.md` 中的 `omnimux-bots` 工具总数由 `28` 同步更新为 `29`（新增 `omnimux_bot_delete_section`）；不修改 `app/`、Hub 私有域、隐私模块原创核心或任何跨插件公共契约外的接口，不新增运行时 npm 依赖或二进制媒体。

### 对标 1：upstream ds-bot（v0.4.15 / e818174f1）

- 来源：ds-bot（Apache-2.0 开源参考仓）
- 固定版本：e818174f1（tag v0.4.15，审查范围 f45bf59c9..e818174f1）
- 证据引用：https://github.com/Fei-Craft/DS-Bot/blob/e818174f1/ds-bot/src/host/tools.js ; https://github.com/Fei-Craft/DS-Bot/blob/e818174f1/ds-bot/src/host/coordination-db.js ; https://github.com/Fei-Craft/DS-Bot/blob/e818174f1/ds-bot/src/client/create-bot.js
- 证据等级：source-read
- 许可证核验：Apache-2.0（`plugins/plugins/omnimux-bots/src/vendor/` 已保留 Apache-2.0 许可证与 `NOTICE`，并在每个改动 vendor 文件顶部注明 §4(b) 变更说明；新增 `src/host/agents-context.js` 为本仓原创 AGPL-3.0 实现）。
- 借鉴点：吸收 `exactSeq` + `scopedTargetSessionId` 投递隔离、`inFlightColdObservations` 单飞合并与 `'unavailable'` 映射、群账本 `persistedSnapshot` O(1) 校验与错误回合 `finally` 清理、审批/外目录 TOCTOU 前后复查、`LoopbackMcp` `admissionEpoch`/`bindingEpoch`、读工具 `isConcurrencySafe`、主 Bot `omnimux_bot_delete_section`、以及 `模型 API` / `Model API`、侧栏 `role` 行内短标与新建表单字段层级。
- 不采用及原因：排除 `ds-bot` 独立桌面壳、浏览器/连接器/IM/秘钥库/Provider 客户端等由 `omnimux` Hub 托管的模块，排除 `ds-bot` Host 主线程同步文件 I/O（改写为 `node:fs/promises` 异步序列化），并排除独立应用 56px 折叠导航轨 `bt-rail`（本仓侧栏由 DSH `uiWorkspace` 托管）。
- 反面样本或已知限制：`ds-bot` 部分客户端组件与同步落盘路径假设单进程桌面沙箱，直接照搬会违反本仓 Host 异步 I/O 红线与 DSH 插槽边界，故均经适配后落地。

### 对标 2：omnimux-client 现有 Bots 架构与工具契约（7c3188a9e）

- 来源：omnimux-ai/omnimux-client
- 固定版本：7c3188a9e
- 证据引用：https://github.com/omnimux-ai/omnimux-client/blob/7c3188a9e/plugins/docs/contracts/plugin-agent-tools-inventory.md ; https://github.com/omnimux-ai/omnimux-client/blob/7c3188a9e/plugins/plugins/omnimux-bots/src/host/tools.js
- 证据等级：source-read
- 许可证核验：AGPL-3.0（本仓主仓许可证与 `plugins/plugins/omnimux-bots/LICENSE` 一致，原位扩展无外部非兼容引入）。
- 借鉴点：延续 `omnimux-bots` 与 `omnimux` Hub 的 HTTP/Cordis 分离边界、原版 `privacy*.js` 隔离实现、`dsh-ui-kit` 原语与 `--dsw-*` 白名单约束，以及工具清单与 `dsh.manifest.json` 的 1:1 校验流。
- 不采用及原因：不复用原有 `Built-in Model` / `内置模型` 命名与缺少 `role` 行内展示的旧侧栏布局，避免与上游新词表及工作区信息密度割裂。
- 反面样本或已知限制：存量 UI 保留的 `deleteSection`（解组并删组）仍由用户界面使用，不能直接替换其语义，因此为 Agent 单独增补事务型 `deleteEmptySection` 与 `omnimux_bot_delete_section`。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 基于现状最小改动（仅保留 v0.4.3 与 Wave 3 基线，不同步 v0.4.15） | 零同步与测试改造成本 | 遗留冷观测阻塞、审批/外目录 TOCTOU 窗口、错误群回合卡死、本地 CLI 撤销保活失效与空分组无法清理问题 | 并发读取会话历史或审批期间切换目录/私密态时触发竞态或卡死 | 放弃 |
| 方案 B（推荐方案：按边界拆分 S1-S7 选择性适配，异步持久化 + 1:1 契约同步 + 演示先行） | 完整吸收可靠性/并发/安全修复与 UI 精修，严守 Hub/DSH/Token/媒体/许可红线 | 跨 vendor/host/client/manifest 多文件协同，需要全量门禁与工作区锁重算验证 | 若未同步更新 `dsh.manifest.json`、`plugin-agent-tools-inventory.md` 或 `bundle.lock.json` 将被对应 CI 门禁阻断 | 采用 |
| 方案 C（整目录覆盖式照搬上游 `ds-bot` 文件） | 实现最省力 | 破坏 `omnimux-bots` 模块化拆分、覆写原创 `privacy*.js`、引入 Host 同步 I/O 与 Hub 禁止模块 | `verify:licenses`、`check:boundaries` 与隐私隔离测试必定失败 | 放弃 |

### 证伪条件与最小验证

- 推翻条件：若 `omnimux-bots` 或 `omnimux` 单元测试/E2E 失败、`verify:tools`/`test:agent-tools` 报错、`verify:licenses` 发现 Apache-2.0 通知遗漏、`verify-decision-research.mjs` 或 `verify-fix-regression-test.mjs` 失败、或 `verify:dsw-tokens`/`lint:i18n`/`verify-tracked-media.mjs` 检出违规，则阻断合入并修复。
- 最小实验：执行 `corepack pnpm --dir plugins run build:all`、`node scripts/bundle-lock.mjs`、`node scripts/workspace-check.mjs --check`、`corepack pnpm --filter omnimux-bots test`、`corepack pnpm --filter omnimux test`、`verify:tools`、`test:agent-tools`、`verify:licenses`、`test:licenses`、`verify:decision-research`、`lint:i18n`、`verify:dsw-tokens`、`verify:stages`、`guard:popover`、`verify-tracked-media.mjs` 与 `verify-fix-regression-test.mjs`。
- 原创与许可证声明：`src/host/agents-context.js`、主机侧模块适配代码、测试与前端 UI/演示为本仓原创编写（AGPL-3.0）；`src/vendor/` 下修改文件保留上游 Apache-2.0 许可并附 §4(b) 修改声明与 `NOTICE` 记录。

## 回归验证

### 冷观测中止与单聊委派等待错误本地化映射（Host 到 Client 全链路）

- 输入范围：真实 `delivery.js` `queryDeliveryStatus`（`SESSION_QUERY_ABORTED` -> `'unavailable'` + `{ details: { reason: 'observation-aborted' } }`）与 `parts-switch.js` `startSwitch`（DM 纯委派等待 -> `'busy'` + `{ details: { reason: 'delegated-work-wait' } }`），经 `registerBotRoutes` -> `createBotClient` -> `errorKey(code, details)` 传递，以及缺省 `'unavailable'` / `'busy'` 调用。
- 性质：缺省 `'unavailable'` / `'busy'` 保持向后兼容映射；携带 `observation-aborted` 或 `delegated-work-wait` 原因时分别映射至本地化键 `'observationAborted'` 与 `'delegatedWorkWait'` 并渲染完整中英文提示。
- 属性用例：`plugins/plugins/omnimux-bots/src/client/bot-team-ui.e2e.test.js`
- 撤回后失败：仅撤回 `commands.jsx` 中 `details?.reason` 分支后运行 `node --test --test-name-pattern="S7 DS Bot" --test-timeout=60000 plugins/plugins/omnimux-bots/src/client/bot-team-ui.e2e.test.js`，`errorKey('unavailable', { reason: 'observation-aborted' })` 返回 `'unavailable'`，断言预期 `'observationAborted'` 失败。
- 恢复后通过：恢复 `commands.jsx` 后运行同一命令，全部测试通过（退出码 0）；同时 `plugins/plugins/omnimux-bots/src/client/ds-bot-sync-store.test.js` 经 `registerBotRoutes` 验证真实 Host->HTTP->Client 链路通过。

### 协调数据库 `exactSeq` 精确回执与孤儿等待清理

- 输入范围：同一收件会话多条交错投递、`reissueDeliveryAttempt` / `rotateDeliveryKey`、`scopedTargetSessionId` 笔记确认及 `secretWaitTargetOf` 孤儿等待记录。
- 性质：`exactSeq` 仅确认匹配序号的投递条目，不越过邻近未读普通消息；跨作用域笔记确认受 `scopedTargetSessionId` 隔离。
- 原回归：`plugins/plugins/omnimux-bots/src/vendor/coordination-db.test.js`
- 覆盖边界：该测试覆盖协调 SQLite 存储与重试序列不变量，为防御性持久化状态机扩展；已通过独立单测验证全量回归，未单独执行逐行撤回重放。

### 回环 MCP 准入纪元与请求体超时防护

- 输入范围：并发 `detach`/`rebind` 切换、`admissionEpoch` 开关边界及慢请求体超时（HTTP 408）。
- 性质：过期 `bindingEpoch` 或已关闭 `admissionEpoch` 的外部 MCP 调用立即被拒绝，不路由至旧宿主实例。
- 原回归：`plugins/plugins/omnimux-bots/src/vendor/local-agents/m6-vendor.test.js`
- 覆盖边界：离线测试夹具模拟回环 HTTP 连接与超时定时器，真实外部本地 CLI 进程的进程间管道时机需在 Dev 运行态补充观察。

### 群回合错误收尾与丢弃调用结算

- 输入范围：成员回合在派发前抛出异常、`agent/inbox/discarded` 丢弃未认领房间投递及已停止成员守卫。
- 性质：`finally` 清理必然释放 `activeSpeakers` 与 `coordDb` 工单占用，避免群聊永久卡死；丢弃事件仅结算匹配且未受停止守卫阻塞的等待者。
- 原回归：`plugins/plugins/omnimux-bots/src/host/groups-runtime-modules.test.js`
- 覆盖边界：覆盖群运行时模块化夹具下的状态机不变量（本次新增群回合错误收尾与 `agent/inbox/discarded` 用例位于 `plugins/plugins/omnimux-bots/src/host/ds-bot-sync-groups.test.js`），真实多模型并行并发节奏依赖真实网关响应时序。

### 会话冷观测合并与 `SESSION_QUERY_ABORTED` 归类

- 输入范围：并发冷 `observeSession` 调用（含独立 `AbortSignal` 与 `SESSION_QUERY_ABORTED` 抛出），验证 `delivery.js` `queryDeliveryStatus` 与 `readSessionEvidence` 错误映射。
- 性质：同一冷会话的并发观测合并为单飞查询并隔离取消信号；`SESSION_QUERY_ABORTED` 稳定抛出 `'unavailable'` 且附带 `details: { reason: 'observation-aborted' }`。
- 原回归：`plugins/plugins/omnimux-bots/src/host/delivery.test.js`
- 覆盖边界：通过桩 `sessionQuery` 验证单飞合并与 `details.reason` 契约（本次新增独立 `queryDeliveryStatus` 与 `readSessionEvidence` 冷观测用例位于 `plugins/plugins/omnimux-bots/src/host/ds-bot-sync-delivery.test.js`），真实 DSH 磁盘日志与长超时行为需在真实运行时复核。

### 异步 `send-admissions.jsonl` 持久化与启动淘汰竞态防护

- 输入范围：冷启动已落盘超过 `6144`（`SEND_ADMISSIONS_COMPACT_THRESHOLD`）条历史记录时，`ensureLoaded()` 尚未落定前并发调用 `recordSendAttempt`，以及损坏行容错与预步骤丢失提示词恢复。
- 性质：异步 `send-admissions.jsonl` 在启动淘汰期间仍保留最新实时写入记录并成功落盘（Host 主线程零同步 I/O），损坏行自动回退冷扫。
- 原回归：`plugins/plugins/omnimux-bots/src/host/bot-tasks-modules.test.js`
- 覆盖边界：通过临时目录与受控异步时序验证启动淘汰与持久化（本次新增异步 `send-admissions.jsonl` 与预步骤丢失提示词恢复用例位于 `plugins/plugins/omnimux-bots/src/host/ds-bot-sync-bot-tasks.test.js`），真实宿主高频发送压力需在集成运行时观察。

### 审批谱系隔离与子代理 `ownerSessionId` 驳回守卫

- 输入范围：已归档/阻塞/切换中分段的审批请求、以及子代理（`origin: 'subagent'`）在父会话活跃期与阻塞期被驳回的 `onApprovalRejected` 分发。
- 性质：非活跃分段不产生审批项；仅当子代理关联的 `ownerSessionId` 仍活跃时触发 `onApprovalRejected`，父会话阻塞后自动抑制驳回回调。
- 原回归：`plugins/plugins/omnimux-bots/src/host/approvals.test.js`
- 覆盖边界：通过模拟 `approval/request` 责任链与状态切换验证归属解析与回调守卫，真实原生审批弹窗竞态依赖桌面宿主事件流。

### `alwaysAllow` 额外目录异步 TOCTOU 漂移与隐私隔离防护

- 输入范围：`covered()` 异步 `fs.resolve` + `fs.processPath` 悬停期间发生切换中状态或 `bot.model` 漂移、`approveFolder()` 悬停期间归属变更，以及隐私 Bot 请求额外目录写权限。
- 性质：任何异步 I/O 前后的上下文漂移均中止自动放行并拒绝越权审批，隐私 Bot 始终维持 `'ask'` 隔离。
- 原回归：`plugins/plugins/omnimux-bots/src/host/extra-folders.test.js`
- 覆盖边界：通过受控异步门控桩模拟 `processPath` 与审批挂起期间的漂移，真实文件系统的符号链接竞态依赖操作系统级验证。

### 只读工具 `isConcurrencySafe` 互斥边界与空分组清理工具

- 输入范围：全量 29 项 `omnimux_bot_*` 工具定义（7 项只读工具、3 项按 `action` 分流的只读动词、以及其余全部变更工具与 `omnimux_bot_delete_section`）。
- 性质：仅白名单只读工具及只读子动作返回 `isConcurrencySafe === true`，所有变更工具绝不声明 `isConcurrencySafe() === true`；`omnimux_bot_delete_section` 仅主 Bot 可用且按事务校验空分组。
- 原回归：`plugins/plugins/omnimux-bots/src/host/tools.test.js`
- 覆盖边界：覆盖静态工具注册表与隔离工具执行契约，实际并发调度器并行执行时机依赖 DSH 运行时工具执行器。

### 单聊纯委派等待 `/new-part` 守卫与调度器 `exactSeq` 投递

- 输入范围：单聊会话仅存在 `waiting-work` 委派等待时的 `startSwitch(..., { manual: true })`、带 `exactSeq` 的卡片回复与相邻未读收件消息、以及未提交前台任务中止/失败。
- 性质：单聊纯委派等待拒绝换段并抛出 `code === 'busy'` 且 `details.reason === 'delegated-work-wait'`；调度器精确按 `exactSeq` 确认不吞并相邻消息。
- 原回归：`plugins/plugins/omnimux-bots/src/host/parts-modules.test.js`
- 覆盖边界：同时配合 `plugins/plugins/omnimux-bots/src/host/scheduler-modules.test.js` 验证换段与调度确定性状态机（本次新增单聊纯委派等待与空分组删除用例位于 `plugins/plugins/omnimux-bots/src/host/ds-bot-sync-parts-roster.test.js`），未涵盖进程外部崩溃后的硬重启恢复。

### 本地 CLI 取消防保活、目录重试阶梯与登录探测

- 输入范围：未确认停止时的 45 分钟保活抑制、ACP 空目录 `[500, 1500]` 退避、Codex 自定义 `config.toml` 鉴权跳过、Windows `.exe` 大小写折叠与 Qoder 认证探测。
- 性质：存在待确认取消时不触发暖保活；目录探测失败不污染缓存；跨平台路径与自定义配置鉴权判定一致。
- 原回归：`plugins/plugins/omnimux-bots/src/host/local-agents/local-agents.test.js`
- 覆盖边界：通过离线路径/环境变量桩覆盖各平台分支，Windows 原生可执行文件权限与真实 CLI 二进制启动依赖对应宿主平台环境。

## 旧标准变更

- `plugins/plugins/omnimux-bots/src/client/bot-team-ui.e2e.test.js` :: `5-tab BotInspector switches tabs, renders M4/M5 live controls and M6 placeholder, protects Main Bot deletion, and deletes via ConfirmModal`
  - 原断言：`assert.match(h.container.textContent, /内置模型/)`。
  - 变更理由：S7 同步上游 `#4219` 将引擎标签「内置模型 / Built-in Model」更名为「模型 API / Model API」，与前端模型选择器分组词表一致。
  - 新期望证据：`assert.match(h.container.textContent, /模型 API/)` 通过实测。

- `plugins/plugins/omnimux-bots/src/host/privacy.test.js` :: `HTTP-only private flag: omitted from AI tool schemas, rejected in tool execute, accepted via HTTP`
  - 原断言：`assert.equal(h.tools.size, 28)`。
  - 变更理由：S6 新增仅主 Bot 可用的空分组清理工具 `omnimux_bot_delete_section`，插件工具总数由 `28` 增至 `29`。
  - 新期望证据：`assert.equal(h.tools.size, 29)` 通过实测。

- `plugins/plugins/omnimux-bots/src/host/scheduler-modules.test.js` :: `scheduler-dispatch and scheduler-events wire delivery metadata, stripped turns, and listeners cleanly`
  - 原断言：`assert.equal(listeners.size, 3)`。
  - 变更理由：S3 同步上游事件监听以处理 `agent/inbox/discarded`，`scheduler-events` 注册监听器数量由 `3` 增至 `4`。
  - 新期望证据：`assert.equal(listeners.size, 4)` 通过实测。

- `plugins/plugins/omnimux-bots/src/host/bot-tasks-modules.test.js` :: `bot-tasks.js preserves exact 4-export surface, helper identity, and 22-key service API`
  - 原用例名及断言：验证 `bot-tasks` 服务导出键数为 `22`。
  - 变更理由：S3 新增预步丢失提示恢复相关 3 个服务方法（`clearLostUserPrompt`、`hasLostUserPrompts`、`recoverLostPrompts`），导出键数由 `22` 增至 `25`。
  - 新期望证据：更名后用例 `bot-tasks.js preserves exact 4-export surface, helper identity, and 25-key service API` 验证 25 个键通过实测。

- `plugins/plugins/omnimux-bots/src/host/bot-tasks-modules.test.js` :: `bot-tasks lifecycle, handoff, and events honor runtime.disposed and register cleanup listeners cleanly`
  - 原断言：`assert.equal(listeners.size, 4)`。
  - 变更理由：S3 注册 `agent/inbox/claimed` 监听用于检测预步丢失提示，监听数由 `4` 增至 `5`。
  - 新期望证据：`assert.equal(listeners.size, 5)` 通过实测。

- `plugins/plugins/omnimux-bots/src/host/groups-runtime-modules.test.js` :: `groups-turns registers lifecycle listeners, skips startup parent wake while adopting, and honors runtime.disposed`
  - 原断言：`assert.equal(listeners.size, 3)`。
  - 变更理由：S2 在 `groups-turns` 注册 `agent/inbox/discarded` 监听并返回 `offDiscarded`，监听数由 `3` 增至 `4`。
  - 新期望证据：`assert.equal(typeof groupTurns.offDiscarded, 'function')` 与 `assert.equal(listeners.size, 4)` 通过实测。

- `plugins/plugins/omnimux-bots/src/host/tools.test.js` :: `5 M1 tools enforce when gating, execute double-checks, approval requests, and output.render`
  - 原断言：未检查 `isConcurrencySafe` 且工具总数 `28`。
  - 变更理由：S6 同步只读工具 `isConcurrencySafe` 标注与新增主 Bot `omnimux_bot_delete_section`（共 `29` 个工具）。
  - 新期望证据：`tools.test.js` 扩展校验 29 个工具及只读并发白名单并全部通过。

- `plugins/plugins/omnimux-bots/src/host/tools.test.js` :: `all 28 omnimux_bot_* tools match manifest, pass 2000-char & <0.8 Dice budgets, and contain zero middle dots`
  - 原用例名及断言：验证 `defs.length === 28`。
  - 变更理由：S6 新增第 29 项工具 `omnimux_bot_delete_section`，同步更新 `dsh.manifest.json` 与工具清单契约。
  - 新期望证据：更名后用例 `all 29 omnimux_bot_* tools match manifest, pass 2000-char & <0.8 Dice budgets, and contain zero middle dots` 断言 `defs.length === 29` 通过实测。

- `plugins/plugins/omnimux-bots/src/vendor/m4-vendor.test.js` :: `memory-copy uses OmniMux Bots branding, omnimux_bot_* tool names, and zero middle dots`
  - 原用例名及断言：未覆盖 PR `#4183` 新增跨源去重与 profile-drift prompt 段落。
  - 变更理由：S1 同步 `memory-copy.js` 的跨源指令去重与整理提示段（保持零中点与 OmniMux Bots 品牌词）。
  - 新期望证据：更名后用例 `memory-copy uses OmniMux Bots branding, omnimux_bot_* tool names, #4183 prompt sections, and zero middle dots` 通过实测。

- `plugins/plugins/omnimux-bots/src/vendor/m4-vendor.test.js` :: `memory-tidy-planner selects bounded entries, parses tidy JSON, and plans merge/retire/move/about mutations`
  - 原断言：基于旧阈值与未排序候选集的整理选择断言。
  - 变更理由：S1 同步上游 `memory-tidy-planner.js` 新常量（`TIDY_ENTRIES_MIN = 4`、`PROFILE_SHARE_MAX = 2`）与未审优先排序逻辑。
  - 新期望证据：更新后用例验证新阈值、配额与排序不变量全部通过实测。
