# 规格：移除 Agent 默认主动引导选择角色的机制

## 假设

`omnimux-market` 注册的全局系统提示段 `tool:plaza-experts`（`PLAZA_PROMPT_LINES`）、`plaza_search` 工具描述、`tool:skillhub`（`SKILLHUB_PROMPT_LINES`）的残留引导语，以及 `skill-finder/SKILL.md` 的顺带推荐条款，会在会话未挂载专家时强制或诱导 Agent 主动调用 `plaza_search` 并通过 `ask_user_question` 引导用户选择角色。将这些入口统一收敛为被动显式守卫（仅用户明确请求查找、浏览、选择、切换或召唤广场专家时才允许调用 `plaza_*`；三处英文提示统一使用 `find, browse, choose, switch, or summon` 显式触发词）后，Agent 在普通任务中不再主动引导用户选择角色，而是直接使用默认能力与匹配技能执行任务；同时用户通过顶部预设切换器、专家市场 UI 手动召唤或显式对话口令召唤专家的路径保持完整可用。

## 证伪方式

在独立工作树内运行 `omnimux-market` 单元与真实 Cordis + `@deepseek-ai/dsh-system-prompt` 装配测试（`corepack pnpm --dir plugins --filter omnimux-market test`），并运行 `corepack pnpm --dir plugins run test:agent-tools` 与 `node plugins/scripts/verify-plugin-agent-tools.mjs`：

- 若装配后的 `tool:plaza-experts`、`tool:skillhub` 或 `plaza_search.description` 仍包含 `PRIORITY RULE (experts beat skills)`、`MUST call plaza_search FIRST`、`Do NOT use the skill tool`、`plaza_search may be used for that remainder` 或 `task needs a professional role`，或 `skill-finder/SKILL.md` 仍包含主动顺带推荐 `plaza_search` 的条款，则假设被证伪。
- 若删除主动引导后破坏了用户显式点名召唤流程（`ask_user_question` 单选、`id - 中文名`、`skip - 不用专家`、`plaza_summon({ id })` 持久化）或已挂载会话的隔离守卫，则假设被证伪。

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：contract, ux-paradigm
- 决策边界：收敛 `omnimux-market` 的专家广场提示词与工具触发契约，移除默认主动引导用户选择 Agent 角色的机制，保留用户通过界面或显式对话自选角色能力，不改工具名与持久化格式。

### 对标 1：DeepSeek Harness agent-preset-registry

- 来源：deepseek-ai/deepseek-harness
- 固定版本：22a53e17f6b4c38096bfa655da76c46f2f9887b3
- 证据引用：app/deepseek-harness/packages/preset/agent-preset-registry/README.md
- 证据等级：source-read
- 许可证核验：MIT License（app/deepseek-harness/LICENSE），仅核对预设选择机制设计，未复制上游代码。
- 借鉴点：角色/预设由用户通过配置与显式选择器（`selectedDefault` / 预设下拉）自主决定，系统提示层不拦截首轮任务强推切换角色。
- 不采用及原因：不移除已有会话级广场专家持久化能力（`session-attach`），避免破坏用户从广场手动召唤专家的现有路径。
- 反面样本或已知限制：纯静态预设选择无法在单轮对话内按用户显式口令即时挂载广场专家，因此保留显式触发的 `plaza_search` / `plaza_summon`。

### 对标 2：omnimux-market 插件与连接器被动工具守卫

- 来源：omnimux-ai/omnimux-client
- 固定版本：d1d28d580
- 证据引用：plugins/plugins/omnimux-market/src/plugin-tools.ts:17-24
- 证据等级：source-read
- 许可证核验：MIT（plugins/plugins/omnimux-market/LICENSE），同仓内部既有模式复用。
- 借鉴点：使用显式否定前置守卫（未点名目标能力时 MUST NOT 调用对应工具），从源头消除模型未经请求主动调用市场检索工具的倾向。
- 不采用及原因：不照搬 `plugin_*` / `connector_*` 的单句回复限制到普通业务任务，保留 plaza 显式点选后的 `ask_user_question` 确认流程以防止静默召唤或臆造 catalog id。
- 反面样本或已知限制：若仅删除提示词段而不保留显式否定守卫，当 `market` 工具域激活后模型仍可能依据工具存在性自行推测调用。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（基于现状最小改动）：仅弱化 `PLAZA_PROMPT_LINES` 中的 `MUST` 为可选建议 | 改动字符最少，保留现有提示词结构 | 模型仍会高频主动弹出角色选择卡，未满足移除主动引导要求 | 当任务涉及研究、文案或测评等关键词时仍可能主动调 `plaza_search` | 放弃 |
| 方案 B（推荐方案）：将 `tool:plaza-experts`、`plaza_search.description`、`tool:skillhub` 与 `skill-finder` 收敛为严格被动显式守卫 | 零主动打断，消除与 `omni-agent` Skill 优先原则的冲突，不破坏工具清单与预算基线 | 依赖模型遵循系统提示的显式否定守卫；需同步更新契约文档与既有提示词断言 | 若某模型完全无视系统提示仍调用 `plaza_search`，需通过工具层或进一步移除工具收紧 | 采用 |
| 方案 C：彻底删除 `plaza_search` / `plaza_summon` 工具、manifest 声明与客户端槽位 | 从物理层杜绝任何 `plaza_search` 调用 | 破坏用户显式在对话中搜索/召唤广场专家的能力并波及 analytics、manifest、client 契约 | 用户显式说「帮我找个专家并召唤」时将失去对话内可用工具 | 放弃 |

### 证伪条件与最小验证

- 推翻条件：装配后的系统提示或工具描述仍包含主动推荐/优先调用 `plaza_search` 引导语，或显式召唤、已挂载隔离回归失败，或 `verify-plugin-agent-tools.mjs` / `test:agent-tools` 失败。
- 最小实验：修改 `plaza-tools.ts`、`host.ts`、`skill-finder/SKILL.md` 与工具契约文档后，构建并运行 `omnimux-market` 单元测试、真实 Cordis + `SystemPrompt` 装配测试及 `test:agent-tools` 门禁。
- 原创与许可证声明：本改动为仓内原创调整，未复制第三方代码或视觉资产；对照引用的上游仓库仅核对设计与许可证说明。

## 旧标准变更

- `plugins/plugins/omnimux-market/src/tests/plaza-tools.test.ts` :: `PLAZA_PROMPT_LINES require composer chips and persist attachment`
  - 原断言：断言 `PLAZA_PROMPT_LINES` 包含 `PRIORITY RULE (experts beat skills)`、`Do NOT use the skill tool to inject a matching-sounding skill`、`fall back to the skill tool after plaza_search returns zero experts`、`psychological tests/assessments` 与 `expert methodology, rubric, or framework materially improves the outcome` 以及 `SKILL REQUEST FIRST`；并断言 `Copy each expert option label VERBATIM` 与不包含 `Never plaza_summon unless the user clicked a card`。
  - 变更理由：本次需求明确要求移除 Agent 默认主动引导选择角色的机制，原“专家优先强制先调 `plaza_search` 并禁止调 `skill`”规则被被动显式守卫取代；提示词中的 `VERBATIM` 措辞同步精简为 `VERBATIM labels`。
  - 新期望证据：断言包含 `Do NOT proactively search for, recommend, or guide the user to choose an expert, agent role, or persona`、未显式请求时 `MUST NOT call plaza_search or plaza_summon` 以及保留显式请求后的 `ask_user_question`、`id - `、`skip - 不用专家`、`plaza_summon({ id })`、`persists the expert`、`VERBATIM labels`、`skillhub_search`，并保留不包含 `Never plaza_summon unless the user clicked a card` 以及上述主动引导与专家优先旧条款的负向断言。

- `plugins/plugins/omnimux-market/src/tests/host.test.ts` :: `plaza-experts prompt resolves explicit skill requests without dual-search MUST conflict`
  - 原断言：断言 `PLAZA_PROMPT_LINES` 包含 `/plaza_search FIRST/` 与 `/SKILL REQUEST FIRST/`。
  - 变更理由：不再强制或默认先调用 `plaza_search`，改为仅用户显式要求广场专家时才可调用；同步将用例重命名为 `plaza-experts prompt forbids proactive role guidance and keeps explicit summon flow` 以准确反映新语义。
  - 新期望证据：重命名后的用例断言包含 `/Do NOT proactively/`、`/MUST NOT call plaza_search or plaza_summon/`、`/ask_user_question/`、`/plaza_summon\(\{ id \}\)/`、`/persists the expert/`，且不包含 `/plaza_search FIRST/`、`/PRIORITY RULE/`、`/Do not call plaza_search and skillhub_search in the same user message/`。

- `plugins/plugins/omnimux-market/src/tests/host.test.ts` :: `skillhub prompt scopes the one-sentence reply to browse-only requests`
  - 原断言：断言 `SKILLHUB_PROMPT_LINES` 包含 `/SKILL REQUEST FIRST/`（该句同时带有 `; plaza_search may be used for that remainder` 引导）。
  - 变更理由：消除复合任务中诱导调用 `plaza_search` 的残留引导语，明确其余任务直接继续处理而不调用 `plaza_search`。
  - 新期望证据：断言包含 `/ONLY asks to find, recommend, or browse skills/`、`/continue that task normally/`、`/the one-sentence limit does not apply/`、`/never proactively suggest or guide role selection/`、`/without calling plaza_search/`，且不包含 `/plaza_search may be used for that remainder/`、`/Do not call plaza_search and skillhub_search in the same user message/`。
