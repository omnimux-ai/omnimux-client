# 工作区技能自动发现、Bot 技能源绑定与会话目录热同步（#1496）

## 假设

1. DSH `0.4.0-rc.1` 的 `SkillRegistry.registerProvider` 支持经 `agent.ctx.skills` 挂载作用域级 Provider（通过 `scopeOf(ctx)` 隔离到单 Agent 图层），调用 `control.invalidate()` 会递增修订号并触发 `skills/change` 事件，使当前会话无需重启即可刷新技能目录。
2. 团队成员绑定跨工作区 `skillDirs`（最多 8 个目录）后，扫描 `.dsh/skills`、`.agents/skills`、`.claude/skills`（或直接技能根目录）即可枚举有效 `SKILL.md`，并通过显式 `warnings` 暴露断链、循环符号链接与无效 frontmatter。
3. 所有扫描与读取路径必须经过 `isGuardedDataDir` 与双向 `checkDirectoryOverlap`（对非隐私 Bot 拦截隐私目录及隐私归档目录），确保技能绑定不能成为跨边界读取通道。

## 证伪方式

1. 以真实 `SkillRegistry` + `createScope` 构造双 Bot 隔离测试：给 Bot A 绑定工作区技能目录后，验证 Bot A 的 `skills.list({ scope: scopeA })` 含该技能而 Bot B 的 `skills.list({ scope: scopeB })` 不含该技能；移除绑定并调用 `invalidate()` 后 Bot A 立即不可见。若串扰或未刷新即证伪。
2. 在临时目录构造断链符号链接、目录循环符号链接、缺失 `description` 的无效 `SKILL.md` 及越界指向受保护数据目录的符号链接，验证扫描返回显式 `warnings`、不死循环、不泄露受保护内容。若静默忽略、挂起或泄露即证伪。
3. 临时将 `agent-scopes.js` 中 `skills.registerProvider` 接线回退或跳过 `invalidate()`，运行 `workspace-skills.test.js` 确认失败，恢复后确认通过。

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：contract
- 决策边界：在 `plugins/plugins/omnimux-bots` 新增 `omnimux_bot_workspace_skills` 只读工具（总工具数 29 -> 30）、`GET /omnimux/bots/skills` 与 `POST /omnimux/bots/skills/scan` 路由、Bot/Room `skillDirs` 字段（上限 8）、检查器技能来源管理 UI，并经 `agent.ctx.skills.registerProvider` 做作用域级热同步；不修改 `app/deepseek-harness/`，不复制第三方代码。

### 对标 1：stablyai/orca

- 来源：stablyai/orca
- 固定版本：42cdd4c72
- 证据引用：https://github.com/stablyai/orca/blob/42cdd4c72/src/main/bots/bot-skill-projects.ts ; https://github.com/stablyai/orca/blob/42cdd4c72/src/main/bots/bot-turn-linked-skills.ts ; https://github.com/stablyai/orca/blob/42cdd4c72/src/main/bots/bot-own-skills.ts
- 证据等级：source-read
- 许可证核验：MIT / 源码仅参考设计，未复制代码或视觉资产。
- 借鉴点：将 Bot 的跨项目技能源定义为显式绑定清单（独立于岗位提示词），每次扫描同时产出已准入技能与缺失/异常诊断；技能目录变更时生成新指纹并触发活会话同步，解除绑定后旧技能即时退出可见列表。
- 不采用及原因：Orca 在每个 Bot 私有主目录下创建/同步整套本地符号链接目录（并在 Windows 维护受管拷贝与备份清单），而 OmniMux 已运行在具备原生作用域 `SkillRegistry` 的 DSH 运行时上，直接挂载 `registerProvider` 可零磁盘副本、无跨平台链接兼容包袱。
- 反面样本或已知限制：Orca 的 `bot-skill-projects.ts` 在 `admittedSkill` 中用 `lstat(skillFile).isFile()` 直接拒绝符号链接 `SKILL.md`，在以符号链接分发单文件的资产库布局下会静默漏扫；且 `scanSkillProject` 在 `.agents/skills` 命中后即跳过 `.claude/skills`，可能遗漏同仓双目录共存的技能。

### 对标 2：omnimux-ai/omnimux-client 现状基线

- 来源：omnimux-ai/omnimux-client
- 固定版本：55acb8eee
- 证据引用：https://github.com/omnimux-ai/omnimux-client/blob/55acb8eee/plugins/plugins/omnimux-bots/src/host/agent-scopes.js ; https://github.com/omnimux-ai/omnimux-client/blob/55acb8eee/plugins/plugins/omnimux-bots/src/host/extra-folders.js ; https://github.com/omnimux-ai/omnimux-client/blob/55acb8eee/app/deepseek-harness/packages/skill/skill/src/index.ts
- 证据等级：source-read
- 许可证核验：AGPL-3.0（本仓既有实现，原位增量演进）。
- 借鉴点：复用 `folders.js` 的 `isGuardedDataDir` / `checkDirectoryOverlap` 隐私边界与 `agent-scopes.js` 的 `agent/created` + `agent/disposed` 生命周期托管；直接复用 DSH `SkillRegistry.registerProvider` 与 `control.invalidate()` 契约。
- 不采用及原因：现状下 `omnimux-bots` 仅在 `extra-folders.js` 同步可写目录而不绑定技能源，导致跨工作区技能无法进入会话技能目录，迫使 Agent 手动翻查资产库索引与文件正文。
- 反面样本或已知限制：若仅靠修改 `systemPrompt` 拼接技能清单而未接入 `SkillRegistry`，原生 `skill` 工具与命令目录仍无法发现或按需加载正文，且每次配置变更都会破坏前缀缓存。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（基于现状最小改动：仅在岗位指令里手写技能路径） | 零新工具与零 Schema 改动 | 技能清单易陈旧、无法被原生 `skill` 工具发现、污染提示词且无断链检测 | 旧项目迁移或新增技能时 Bot 无感知，依然手动全盘搜索 | 放弃 |
| 方案 B（本地物化符号链接目录到 Bot 数据根） | 复用 `skill-filesystem` 默认扫描 | 需跨平台处理 Windows 拷贝、悬空链接回收与多进程锁，增加磁盘写入复杂度 | 多 Bot 并发绑定/解绑同一目录时易出现悬空链接或残留副本 | 放弃 |
| 方案 C（作用域级 `SkillRegistry.registerProvider` + `omnimux_bot_workspace_skills`） | 零磁盘副本、原生支持 `skill` 工具按需加载、双 Bot 严格隔离、热失效刷新并显式回报断链与解析告警 | 新增 1 项只读工具（29 -> 30）与 Bot/Room 可选 `skillDirs` 字段 | 若运行环境未注入 `skills` 服务（极窄单测桩），需安全降级并在工具与 UI 明示 | 采用 |

### 证伪条件与最小验证

- 推翻条件：真实 DSH `SkillRegistry` 对作用域级 `registerProvider` 出现跨 Bot 泄露、或 `control.invalidate()` 未刷新 `skills.list({ scope })` 结果。
- 最小实验：在 `workspace-skills.test.js` 中挂载真实 `SkillRegistry` 与两个 `createScope` 作用域，实测绑定/隔离/热更新/解绑、循环符号链接、断链与隐私目录拦截。
- 原创与许可证声明：全部代码与交互界面为本仓原创实现，未复制 `stablyai/orca` 源码、文案或视觉资产；遵循 AGPL-3.0 协议分发。

## 回归验证

### 作用域级技能目录隔离、热失效刷新与双端绑定

- 输入范围：通过真实 DSH `SkillRegistry` + `createScope` 创建两个 Bot 作用域（Bot A 绑定含 `.dsh/skills`、`.agents/skills`、`.claude/skills`、符号链接目录、重复链接、真实循环符号链接、断链、破损根与无效 frontmatter 的工作区，Bot B 不绑定），同时经 `omnimux_bot_create`/`update`、`omnimux_bot_group_create`/`update`、`omnimux_bot_workspace_skills` 及 HTTP `GET /omnimux/bots/skills`、`POST /omnimux/bots/skills/scan` 核验隐私与审批边界。
- 性质：Bot A 可见并按需加载已绑定技能且与 Bot B 严格隔离；解绑并调用 `invalidateSkills` 后触发 `skills/change` 并立即清除；隐私 Bot 技能对其他 Bot 拦截，受保护数据目录与隐私重叠目录输出显式告警且不泄露内容。
- 属性用例：`plugins/plugins/omnimux-bots/src/host/workspace-skills.test.js`
- 撤回后失败：临时将 `src/host/agent-scopes.js` 中 `skillsSvc` 置为 `undefined`（跳过 `skillsSvc.registerProvider`），执行 `node --test plugins/plugins/omnimux-bots/src/host/workspace-skills.test.js` 退出码 `1`，`AssertionError`: `root.skills.list({ scope: agentA })` 返回 `[]`，期望 `['scene-assembly']`。
- 恢复后通过：恢复 `agent.ctx.get('skills')` 后重跑同一命令退出码 `0`（`pass 4 / fail 0`）。

## 旧标准变更

- `plugins/plugins/omnimux-bots/src/host/tools.test.js` :: `5 M1 tools enforce when gating, execute double-checks, approval requests, and output.render`
  - 原断言：`memberAgent` 与 `mainAgent` 的 `mountBotTeamTools` 工具集不含 `omnimux_bot_workspace_skills`（共 6 项团队配置工具）。
  - 必须改的理由：#1496 新增面向所有活跃 Bot 会话的只读工具 `omnimux_bot_workspace_skills`，须纳入成员与主 Bot 可见清单（项目会话仍不可见）。
  - 新期望证据：补充 `omnimux_bot_workspace_skills` 后 `tools.test.js` 全量通过，`verify:tools` 校验 239/239 对齐。
- `plugins/plugins/omnimux-bots/src/host/tools.test.js` :: `all 29 omnimux_bot_* tools match manifest, pass 2000-char & <0.8 Dice budgets, and contain zero middle dots`
  - 原断言：断言 `defs.length === 29`（仅 7 项常驻只读工具）。
  - 必须改的理由：#1496 新增第 30 项工具 `omnimux_bot_workspace_skills`（只读并发安全），用例名与数量期望同步更新为 30。
  - 新期望证据：`defs.length === 30`、与 `dsh.manifest.json` 严格一致且通过 2000 字符、`< 0.8` Dice 与零中点检查。
- `plugins/plugins/omnimux-bots/src/host/tools.test.js` :: `all 28 omnimux_bot_* tools enforce exact when-gating across Project, Member, Group Member, Group Admin, Main Bot, and Local CLI`
  - 原断言：用例标题写作 `28`，未显式断言 `omnimux_bot_workspace_skills` 对普通成员可见。
  - 必须改的理由：#1496 扩展工具总数至 30 并补充成员会话可见性断言。
  - 新期望证据：`alphaToolsBefore.includes('omnimux_bot_workspace_skills')` 为 `true` 且 `projectAgent` 仍为空集，全量通过。
- `plugins/plugins/omnimux-bots/src/host/privacy.test.js` :: `HTTP-only private flag: omitted from AI tool schemas, rejected in tool execute, accepted via HTTP`
  - 原断言：`assert.equal(h.tools.size, 29)`。
  - 必须改的理由：#1496 新增第 30 项只读工具 `omnimux_bot_workspace_skills` 后，`omnimux-bots` 注册工具总数变为 30。
  - 新期望证据：`assert.equal(h.tools.size, 30)` 通过，且 `omnimux_bot_create`/`update`/`approve_cli_action` 仍不含 `private` 参数。
