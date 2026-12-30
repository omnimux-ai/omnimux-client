# 技能能力预检与付费替代披露（Issue #1595）

## 目标

在运行前识别技能声明的缺失工具、模型或运行环境配置，将阻断状态纳入技能检查与团队 `env_ready` 就绪评估，并在给出候选替代模型时显式标注需用户审批与可能产生费用，避免静默切换或误标模型 ID。

## 变更范围

- `plugins/plugins/omnimux-bots/src/host/workspace-skills.js`：向后兼容解析 YAML 行内数组与多行列表；提取可选字段 `requires_tools`、`optional_tools`、`requires_models`、`optional_models`、`requires_env_profile`（未声明的旧技能不附带 `capabilities`）；新增纯函数 `auditSkillCapabilities()` 分类 `available`、`missing_required`、`missing_optional`、`unchecked`，并对候选替代强制标记 `advisoryOnly: true`、`requiresUserApproval: true`、`mayIncurCost: true` 与真实 `modelId`。
- `plugins/plugins/omnimux-bots/src/host/tools.js`：`omnimux_bot_workspace_skills` 执行时接入当前会话工具与可用模型（仅在 LLM 桥接服务存在时查询），输出能力审计汇总与候选替代披露。
- `plugins/plugins/omnimux-bots/src/host/team-blueprint.js`：`evaluateTeamReadiness` 汇总已去重技能对象并执行能力预检；存在 `blocked` 技能时 `env_ready.status` 置为 `failed`；存在 `unchecked` 且无失败时置为 `unchecked`；旧技能不受影响。
- `plugins/plugins/omnimux-bots/src/host/prompt.js`：新增静态规则禁止在缺失必需能力时未经用户确认静默切换付费替代。
- `plugins/docs/contracts/plugin-agent-tools-inventory.md`：更新 `omnimux_bot_workspace_skills` 与 `omnimux_bot_team` 清单说明。
- `plugins/plugins/omnimux-bots/src/host/skill-capability-audit.test.js`：覆盖前置解析、分类边界、工具输出与团队就绪阻断。

## 回归验证

- 输入范围：无能力声明的旧技能、声明 `requires_tools`/`optional_tools`/`requires_models`/`optional_models`/`requires_env_profile`（布尔值与名称/ID）的技能、缺失可用性探测输入（`undefined`）、显式与自动候选替代列表。
- 性质：
  1. 无能力声明的旧技能保持原结构且状态为 `ready`，不影响既有团队就绪结果。
  2. 缺失必需能力时技能状态为 `blocked` 且团队 `env_ready.status` 为 `failed`；未知可用性时为 `unchecked`。
  3. 候选替代始终使用真实 `modelId`，并带 `advisoryOnly: true`、`requiresUserApproval: true`、`mayIncurCost: true`，不自动调用。
- 属性用例：`plugins/plugins/omnimux-bots/src/host/skill-capability-audit.test.js`
- 撤回后失败：逐项撤回 `team-blueprint.js` 的 `|| skillCapabilityAudit.blockedCount > 0`、`workspace-skills.js` 的字符串 `requires_env_profile` 绑定校验 `} else if (boundSet && !boundSet.has(target.id)) {`、以及 `tools.js` 跨 Bot 工具解析 `targetAgent` 后，分别运行 `node --test plugins/plugins/omnimux-bots/src/host/skill-capability-audit.test.js` 均失败（3 次均为 exit 1）。
- 恢复后通过：恢复全部 3 处实现后重跑同一测试通过（4/4，exit 0）。
