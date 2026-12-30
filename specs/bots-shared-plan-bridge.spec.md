# 共享团队计划成员视角与作用域错误区分（Issue #1594）

## 目标

在不改动只读子模块 `app/deepseek-harness/` 的前提下，通过 `omnimux_bot_group_goal` 打通单会话计划与多 Bot 群目标之间的信息同步：授权群成员可直接查看归属人、状态、交付物、阻塞项和 `assigned_to_me`，仅能通过 `report` 自报本人负责的任务，并严格区分 `session-scope-mismatch`、`forbidden`（无存在性侧信道）与 `not-found`。

## 变更范围

- `plugins/plugins/omnimux-bots/src/vendor/goals-reducer.js`：补充可选任务字段 `deliverable`（上限 500）与 `blocker`（上限 300），在 `taskGoal` 中支持维护、`reworkGoal` 中清空过期值，并新增纯函数 `reportGoalTask`（限制仅更新本人任务且禁止成员自行标记 `done`）。
- `plugins/plugins/omnimux-bots/src/host/group-goals.js`：
  - `ledgerLines` 与 `memberLines` 展示任务 ID、归属、交付物、阻塞项及 `assigned_to_me` 分组。
  - `executeGoalAction` 在 `show` 与结果对象中附带结构化 `plan`（含 `assigned_to_me`），对未授权调用统一返回 `forbidden`。
  - 新增 `action="report"`，受限于本人任务与非终态（`pending`/`working`/`reported`）。
  - 区分 `session-scope-mismatch`（`tree_...` 会话本地任务树 ID）、`forbidden`（非成员与隐私 Bot 对存在或不存在群聊返回一致错误）与 `not-found`（主 Bot 查无此群或合法任务 ID 不存在）。
  - 收紧工具定义描述并补充 `report`、`deliverable`、`blocker`，确保保持在 2000 字符预算内。
- `plugins/plugins/omnimux-bots/src/host/prompt.js`：在群聊规则中简短提示使用 `omnimux_bot_group_goal show/report` 同步群目标并避免传入会话本地 `tree_...` ID。
- `plugins/plugins/omnimux-bots/dsh.manifest.json`、`plugins/docs/contracts/plugin-agent-tools-inventory.md`：同步 12 个动作与自报契约说明。
- `plugins/plugins/omnimux-bots/src/protocol.js`、`plugins/plugins/omnimux/src/host/bot-http.js`：登记 `session-scope-mismatch` 错误码并映射为 HTTP 400。
- `plugins/plugins/omnimux-bots/src/host/shared-plan-bridge.test.js`：新增端到端、存在性侧信道、非当前阶段拦截、字段校验与真实 HTTP 边界回归测试。

## 回归验证

- 输入范围：授权群成员与观察成员、群管理员、主 Bot、非成员 Bot、隐私 Bot、`group` 与 `task_id` 中的合法 ID / 不存在 ID / `tree_...` 会话本地 ID。
- 性质：
  1. 授权成员 `action="show"` 可见 `assigned_to_me`、归属、交付物与阻塞项，且 `action="report"` 写入的交付物与阻塞项即时同步到主 Bot 视图和结构化 `plan`。
  2. 成员无法越权修改他人任务、无分配任务或将任务设为 `done`；返工会清除旧的 `deliverable` 和 `blocker`。
  3. 非成员与隐私 Bot 对存在与不存在群聊均得到完全一致的 `forbidden`（无存在性泄漏）；主 Bot 对不存在群聊得到 `not-found`；传入 `tree_...` 返回可操作的 `session-scope-mismatch`。
- 属性用例：`plugins/plugins/omnimux-bots/src/host/shared-plan-bridge.test.js`
- 撤回后失败：逐项撤回 `goals-reducer.js` 归属校验 `if (task.botId !== actorBotId)`、当前活跃阶段校验 `if (number - 1 !== goal.current || stage.status !== 'active')`、`group-goals.js` 直调前置鉴权 `if (!canAccessBefore)`、以及 `bot-http.js` 的 `session-scope-mismatch` 状态码映射后，分别运行 `node --test plugins/plugins/omnimux-bots/src/host/shared-plan-bridge.test.js` 均失败（4 次均为 exit 1）。
- 恢复后通过：恢复全部 4 处实现后重跑同一测试通过（3/3，exit 0）。
