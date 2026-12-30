# 声明式团队蓝图与三态就绪检测（#1498）

## 假设

1. 将“新建分组 + 批量新建/引用成员 Bot + 绑定共享工作目录、技能目录与运行环境 + 创建群聊”封装为单个声明式操作 `applyTeamBlueprint`，并在预检阶段完成全量校验与前置目录审批（经 `extraFolders.approveExtraDirs`）、在部分失败时仅回滚本次新建实体并延后发送 `brief`，可消除零散多次调用并避免留下半成品团队或提前派发消息。
2. 将团队就绪度拆分为三个独立状态（`created`、`env_ready`、`workflow_verified`）并以真实磁盘目录检查、技能扫描诊断、环境探针记录和显式业务验证记录（排除 `[PASS]` 等空答复工单）为依据，可防止“建好了团队却误报已具备生产能力”。
3. 复用既有 `roster`、`groups`、`workspaceSkills` 与 `runtimeEnv` 领域服务，通过 `omnimux_bot_team` 工具（31 -> 32）与 `/omnimux/bots/teams/*` HTTP 路由提供双面交付，不改变 `createBotRuntime()` 既有 21 键返回面。

## 证伪方式

1. 构造含重复 Bot 名、非法管理员、缺失 `envProfileId` 或隐私目录重叠的团队蓝图，验证预检立即拒收且未新增任何 Bot、分组或群聊。
2. 构造第 2 个成员创建失败（模拟 `createBot` 抛错或群创建失败）的场景，验证回滚仅删除本次新建的分组与第 1 个新 Bot，既有 Bot、分组与群聊保持完好。
3. 新建含合法成员与群聊但未执行环境探针、无验证记录的团队，验证 `created === 'ready'`、`env_ready === 'unchecked'`（绝不误报 `'ready'`）、`workflow_verified === 'not_verified'`；仅在探针实际通过后 `env_ready` 转为 `'ready'`，仅在显式记录验证证据后 `workflow_verified` 转为 `'verified'`。

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：contract
- 决策边界：在 `plugins/plugins/omnimux-bots` 新增 `src/host/team-blueprint.js`、`room.readinessVerification` 持久字段、`omnimux_bot_team` 工具（31 -> 32）、HTTP `/omnimux/bots/teams*` 路由与群聊抽屉三态就绪条；不修改 `app/deepseek-harness/`，不扩增 `createBotRuntime()` 既有 21 键返回面。

### 对标 1：stablyai/orca

- 来源：stablyai/orca
- 固定版本：42cdd4c72
- 证据引用：https://github.com/stablyai/orca/blob/42cdd4c72/src/main/bots/bot-project-runtime-env.ts ; https://github.com/stablyai/orca/blob/42cdd4c72/src/main/environment-doctor/environment-doctor-check.ts
- 证据等级：source-read
- 许可证核验：MIT / 源码仅参考设计，未复制代码或资产。
- 借鉴点：区分结构化环境探针状态与实体存在性，避免只看创建回执就认为具备执行能力。
- 不采用及原因：Orca 侧重单项目启动医生检查，并未在 Bot 团队层面提供声明式蓝图原子回滚与三态业务流程验收模型。
- 反面样本或已知限制：若只展示布尔值“已就绪”，新团队在缺少实际派工交接验证时会被误当成可上线生产。

### 对标 2：omnimux-ai/omnimux-client 现状基线

- 来源：omnimux-ai/omnimux-client
- 固定版本：aa2309456
- 证据引用：https://github.com/omnimux-ai/omnimux-client/blob/aa2309456/plugins/plugins/omnimux-bots/src/host/roster.js ; https://github.com/omnimux-ai/omnimux-client/blob/aa2309456/plugins/plugins/omnimux-bots/src/host/groups-crud.js ; https://github.com/omnimux-ai/omnimux-client/blob/aa2309456/plugins/plugins/omnimux-bots/src/host/runtime-env.js
- 证据等级：source-read
- 许可证核验：AGPL-3.0（本仓既有实现，原位增量演进）。
- 借鉴点：直接编排既有 `roster`、`groups`、`workspaceSkills` 与 `runtimeEnv` 服务，保持工具与 HTTP 单一事实来源，复用 `extraFolders.approveExtraDirs` 在实体创建前逐目录完成前置审批。
- 不采用及原因：继续让 Agent 分步调用 `omnimux_bot_create` x N、`omnimux_bot_group_create` 和多次 `omnimux_bot_list` 会在中途失败时遗留半成品实体且缺乏统一就绪视图。
- 反面样本或已知限制：回滚步骤必须严格追踪本次新建 ID 列表，严禁误删已存在 Bot、分组或群聊。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（仅靠提示词引导 Agent 顺序调用现有工具） | 零代码变更 | 中途失败遗留孤儿 Bot/分组，反复弹多次目录审批，无三态就绪度 | 创建第 4 个成员失败后留下 3 个无群成员与空分组 | 放弃 |
| 方案 B（仅返回单一“已创建”布尔状态） | 接口简单 | 混淆“实体建好”“环境跑通”“流程验收”，掩盖断链或缺失环境 | 团队创建成功但缺运行时依赖，直接派工必失败 | 放弃 |
| 方案 C（预检 + 前置审批 + 增量回滚蓝图 + 诚实三态就绪检测） | 一次创建、失败不污染存量且不提前发 brief、明确区分创建/环境/流程验证 | 新增 1 项工具（31 -> 32）与 `room.readinessVerification` 字段 | 回滚本身遇到磁盘故障时保留原始错误并记录告警日志 | 采用 |

### 证伪条件与最小验证

- 推翻条件：预检漏放重复名/缺失环境/隐私重叠并在失败前写入了实体；回滚误删存量实体；新建无探针团队误报 `env_ready === 'ready'` 或 `workflow_verified === 'verified'`。
- 最小实验：编写 `team-blueprint.test.js` 覆盖预检拒收、中途失败回滚、单次目录审批、诚实三态就绪度、记录验证证据与权限隔离，并执行回退/恢复证伪。
- 原创与许可证声明：全部实现为本仓原创编写（AGPL-3.0），未复制第三方代码或资产。

## 回归验证

### 团队蓝图失败回滚与诚实三态就绪度

- 输入范围：含重复 Bot 名、非法管理员、缺失 `envProfileId`、隐私目录重叠、隐私 Bot 成员、主 Bot 试图传 `main: true` 的预检拒收输入；第 2 个成员在 `sessionController.rename` 抛出失败时的部分失败场景；合法创建但未执行探针、无验证记录的新团队与后续探针通过、验证记录写入场景；以及隐私 Bot 探测存在与不存在群名时的权限拦截。
- 性质：部分失败回滚仅删除本次新建的 Bot 与分组并保留既有实体；未绑定/未检查环境探针时 `env_ready.status` 必须保持 `'unchecked'`，未产生验证记录或已完成工单时 `workflow_verified.status` 必须保持 `'not_verified'`；隐私 Bot 对任意群名均返回 `forbidden`。
- 属性用例：`plugins/plugins/omnimux-bots/src/host/team-blueprint.test.js`
- 撤回后失败：临时移除 `team-blueprint.js` 回滚 `catch` 分支中的 `await roster.deleteBot(botId)` 后运行 `node --test plugins/plugins/omnimux-bots/src/host/team-blueprint.test.js`，断言 `['Chief', 'CreatedThenRolledBack']` 不等于 `['Chief']`，退出码 `1`。
- 恢复后通过：恢复 `await roster.deleteBot(botId)` 后运行同一测试与受影响全量测试集，3/3 全部通过，退出码 `0`。

## 旧标准变更

- `plugins/plugins/omnimux-bots/src/host/tools.test.js` :: `5 M1 tools enforce when gating, execute double-checks, approval requests, and output.render`
  - 原断言：`memberAgent` 与 `mainAgent` 的 `mountBotTeamTools` 工具集不含 `omnimux_bot_team`（共 8 项团队配置工具）。
  - 必须改的理由：#1498 新增面向所有活跃非隐私 Bot 会话的 `omnimux_bot_team` 工具（`readiness` 且 `run_probes !== true` 时并发安全，`create` 仅主 Bot，`record_verification` 仅主 Bot 或群管理员），须纳入成员与主 Bot 可见集合（项目会话仍不可见）。
  - 新期望证据：补充 `omnimux_bot_team` 后 `tools.test.js` 全量通过，且项目会话仍为空集。
- `plugins/plugins/omnimux-bots/src/host/tools.test.js` :: `all 31 omnimux_bot_* tools match manifest, pass 2000-char & <0.8 Dice budgets, and contain zero middle dots`
  - 原断言：断言 `defs.length === 31`，未涵盖按动作与参数区分并发安全性的 `omnimux_bot_team`。
  - 必须改的理由：#1498 新增第 32 项工具 `omnimux_bot_team`，用例名与总数期望同步更新为 32，并将 `omnimux_bot_team` 纳入 `actionGatedReadVerbs`。
  - 新期望证据：`defs.length === 32`、与 `dsh.manifest.json` 完全一致且通过 2000 字符、`< 0.8` Dice 与零中点检查。
- `plugins/plugins/omnimux-bots/src/host/tools.test.js` :: `all 31 omnimux_bot_* tools enforce exact when-gating across Project, Member, Group Member, Group Admin, Main Bot, and Local CLI`
  - 原断言：用例标题写作 `31`。
  - 必须改的理由：#1498 将插件工具总数扩展为 32。
  - 新期望证据：更新标题后 `tools.test.js` 全量通过。
- `plugins/plugins/omnimux-bots/src/host/privacy.test.js` :: `HTTP-only private flag: omitted from AI tool schemas, rejected in tool execute, accepted via HTTP`
  - 原断言：`assert.equal(h.tools.size, 31)`。
  - 必须改的理由：#1498 新增第 32 项工具 `omnimux_bot_team` 后，`omnimux-bots` 注册工具总数变为 32。
  - 新期望证据：`assert.equal(h.tools.size, 32)` 通过，且 `omnimux_bot_create`/`update`/`approve_cli_action` 仍不含 `private` 参数。
