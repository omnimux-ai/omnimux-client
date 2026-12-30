# 派工双向可查、排队阻塞诊断与等待告警（#1590）

## 假设

1. 将调度器内工作项状态细分为 `submitted`、`queued`、`claimed`、`running` 与终态，并在 `queued` 时诊断精确阻塞原因（`workspace_write_lock` 含持锁 Bot 名与 `#W...` 单号、`target_session_busy`、`pending_session_bind`、`ready_pending_dispatch`）与超阈值等待标记 `staleWait`，可消除把“已排队”误报为“对方正在制作”的判断偏差。
2. 在接收方 `omnimux_bot_task_list` 附加来自协调库的待接单/进行中委派区段，并在 `omnimux_bot_list` 支持按 `work` 查询同一笔 `#W...` 单号与展示当前活跃委派摘要，可让派工方与执行方看到同一真源状态而无需新增工具。
3. 复用既有协调库 `listWorks`、`listCalls` 与 `cancelWork` 机制，不修改 `app/deepseek-harness/`，不改变 `createBotRuntime()` 既有 21 键返回面和 33 项工具总数。

## 证伪方式

1. 占用共享工作目录写锁后向同目录另一 Bot 发起委托，验证派工回执明确标注 `stage: queued, not yet claimed or running` 与持锁对象 `workspace_write_lock`，接收方 `omnimux_bot_task_list` 可直接查到该笔 `#W...`，派工方 `omnimux_bot_list(work='W...')` 返回一致状态。
2. 模拟排队等待超过配置阈值（`staleWaitMs`），验证双方查询均标出 `staleWait` / `[STALE]` 告警。
3. 取消仍处于 `queued` 状态的委派并释放写锁后重新调度，验证已取消工单保持 `stopped` 且绝不会自动启动。

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：contract
- 决策边界：在 `plugins/plugins/omnimux-bots` 增强 `scheduler-dispatch.js`、`scheduler.js`、`handoffs-dispatch.js`、`bot-tasks-tools.js`、`tools.js` 与 `prompt.js`；不修改 `app/deepseek-harness/`，不新增工具，不扩增 `createBotRuntime()` 既有 21 键返回面。

### 对标 1：stablyai/orca

- 来源：stablyai/orca
- 固定版本：42cdd4c72
- 证据引用：https://github.com/stablyai/orca/blob/42cdd4c72/src/main/bots/bot-project-runtime-env.ts
- 证据等级：source-read
- 许可证核验：MIT / 源码仅参考设计，未复制代码或资产。
- 借鉴点：区分任务实体存在性与实际执行状态，把阻塞原因显式呈现给调用方。
- 不采用及原因：Orca 未涉及本仓 SQLite 协调库跨 Bot 同目录写锁与 `omnimux_bot_task_list` 双口径查询问题。
- 反面样本或已知限制：若仅在回执里写 `Queued work #W1`，派工方无法分辨排队原因，接收方也无法在个人后台任务列表查到该单。

### 对标 2：omnimux-ai/omnimux-client 现状基线

- 来源：omnimux-ai/omnimux-client
- 固定版本：18b79d5bd
- 证据引用：https://github.com/omnimux-ai/omnimux-client/blob/18b79d5bd/plugins/plugins/omnimux-bots/src/host/scheduler-dispatch.js ; https://github.com/omnimux-ai/omnimux-client/blob/18b79d5bd/plugins/plugins/omnimux-bots/src/host/handoffs-dispatch.js ; https://github.com/omnimux-ai/omnimux-client/blob/18b79d5bd/plugins/plugins/omnimux-bots/src/host/bot-tasks-tools.js
- 证据等级：source-read
- 许可证核验：AGPL-3.0（本仓既有实现，原位增量演进）。
- 借鉴点：复用既有 `hasCanonicalWorkspaceConflict` / `activeClaims` / `coordDb.listWorks` 实时真源，不引入第二份状态表。
- 不采用及原因：既有 `omnimux_bot_task_list` 只过滤 `scope.bot.tasks`，遗漏了尚排在协调库中的委派工单。
- 反面样本或已知限制：展示阻塞方与发起方名称时必须继续脱敏隐私 Bot，避免跨隔离边界泄露名称。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（去掉同目录写锁允许并发） | 减少排队 | 多 Bot 并发改写同一目录导致文件覆盖与 Git 状态损坏 | 动画岗与拆图岗同时覆盖同一输出目录 | 放弃 |
| 方案 B（新增独立 `omnimux_bot_work_status` 工具） | 独立查询面 | 工具数量膨胀至 34，增加上下文成本 | 接收方仍可能习惯先查 `omnimux_bot_task_list` 而误判未收到 | 放弃 |
| 方案 C（增强既有回执 + `task_list` + `bot_list` 并透出调度器阻塞诊断） | 零新工具、两端共享同一真源、保留写锁安全 | 需保持无活跃委派时既有输出不变 | 隐私 Bot 相关条目需脱敏或拦截 | 采用 |

### 证伪条件与最小验证

- 推翻条件：排队回执仍未区分 `queued` 与执行中；接收方 `omnimux_bot_task_list` 看不到排队中委托；取消排队工单后释放锁仍被启动；隐私 Bot 名称泄露。
- 最小实验：编写 `handoffs-visibility.test.js` 覆盖写锁排队、双向查询一致性、等待超时告警、取消不误启与隐私脱敏，并执行回退/恢复证伪。
- 原创与许可证声明：全部实现为本仓原创编写（AGPL-3.0），未复制第三方代码或资产。

## 回归验证

- 输入范围：同目录写锁排队中的跨 Bot 委派（`workspaceMode: 'write'`）、`ready.enqueued_at` 超过 `staleWaitMs` 的等待工单、含隐私 Bot（`private: true`）与 `privacyScoped: true` 非隐私 Bot 的持锁和查询、SQLite `holdsWorkspace`（`needs_verification` + `delivery_probe_timeout`）与 `session_verification_hold` 阻塞、群作用域 `kind: 'task'` 与 `originKind: 'request_dedup'` 过滤、自建任务去重、闭库状态、以及释放全部 SQLite 锁后的排队态取消重调度路径。
- 性质：排队回执与双向查询必须区分 `submitted`、`queued`、`claimed` 与 `running` 并透出真实阻塞原因及持锁对象；超过等待阈值（优先以 `ready.enqueued_at` 计）必须标记 `staleWait` / `[STALE]`；对主 Bot 与普通 Bot 的隐私或不存在工单查询均须统一拒绝且 `privacyScoped` 与已删除 Bot 不得泄露原 ID 或单号；1v1 任务列表不得混入群内任务或重复展示自建任务；取消排队工单后即使释放全部写锁并触发定向/全局调度也保持 `stopped` 且不得启动。
- 属性用例：`plugins/plugins/omnimux-bots/src/host/handoffs-visibility.test.js`
- 撤回后失败：临时将 `scheduler-dispatch.js` 中 `const wsBlocker = findCanonicalWorkspaceBlocker(work)` 置空后运行 `node --test plugins/plugins/omnimux-bots/src/host/handoffs-visibility.test.js`，退出码 `1`（`AssertionError`，回执退化为 `waiting: ready_pending_dispatch`，未匹配 `/workspace_write_lock/`）。
- 恢复后通过：恢复 `findCanonicalWorkspaceBlocker(work)` 后运行同一测试退出码 `0`；联动 `handoffs.test.js`、`bot-tasks.test.js`、`scheduler.test.js`、`index-modules.test.js`、`tools.test.js`、`privacy.test.js` 及 `verify:tools`、`verify:dsw-tokens`、`lint:i18n`、`guard:popover` 均通过。

## 旧标准变更

- `plugins/plugins/omnimux-bots/src/host/scheduler-modules.test.js` :: `scheduler.js preserves exact 5-export surface, helper identity, and 26-key service API`
  - 理由：为调度器内部服务新增只读诊断方法 `explainQueuedWork` 与只读阈值 `staleWaitMs`（供 `handoffs-dispatch.js`、`bot-tasks-tools.js` 与 `tools.js` 共用同一实时真源），不改变 `createBotRuntime()` 对外 21 键返回面和 33 项工具数量。
  - 新期望与证据：用例标题与 `EXPECTED_SERVICE_KEYS` 由 26 键扩展为 28 键（新增 `explainQueuedWork` 与 `staleWaitMs`），实跑 `scheduler-modules.test.js`、`index-modules.test.js` 与 `test-standard-declarations` 门禁通过。
