# 群目标完成回报待确认交接引导（Issue #1596）

## 目标

在不改动只读子模块 `app/deepseek-harness/` 及 `completionAuthority` 权限边界的前提下，当群目标所有阶段通过或完成并触发非人工回报回合唤醒主 Bot 时，明确提示呈现交付物并等待用户直接确认后再关闭会话级目标，同时在 `omnimux_bot_group_goal(action='show')` 与 `omnimux_bot_team(action='readiness')` 中确定性暴露 `pendingUserConfirmation`。

## 变更范围

- `plugins/plugins/omnimux-bots/src/vendor/goals-reducer.js`：新增纯函数 `describeGoalPendingConfirmation(goal)`，统一返回 `none`、`awaiting_final_confirmation` 或 `delivered_pending_user_confirmation` 及交接引导文本。
- `plugins/plugins/omnimux-bots/src/host/group-goals.js`：`notifyMainGoalOutcome`（完成分支）附带 `Session goal handoff (pending user confirmation)` 引导；`goalLedger` 与 `executeGoalAction(action='show')` 在需要时追加提示文本并返回 `pendingUserConfirmation`。
- `plugins/plugins/omnimux-bots/src/host/room-reports.js`：`deliverRoomReport` 在目标完成或全部阶段通过时附带待确认交接引导，并在 `resultMeta` 中携带 `pendingUserConfirmation`。
- `plugins/plugins/omnimux-bots/src/host/team-blueprint.js`：`evaluateTeamReadiness` 返回对象新增 `pendingUserConfirmation`。
- `plugins/docs/contracts/plugin-agent-tools-inventory.md`：更新 `omnimux_bot_group_goal` 与 `omnimux_bot_team` 清单说明。
- `plugins/plugins/omnimux-bots/src/host/goal-close-handoff.test.js`：覆盖纯函数状态、目标 `show`、团队就绪度、群回报与主 Bot 直接完成通知。

## 回归验证

- 输入范围：无目标、草拟中、执行中未全通、全部阶段已通过、已完成、已停止的群目标，以及有无等待群回报的完成通知。
- 性质：
  1. 全部阶段已通过时返回 `awaiting_final_confirmation`；已完成时返回 `delivered_pending_user_confirmation`；其余状态返回 `{ required: false, status: 'none' }`。
  2. `notifyMainGoalOutcome` 与 `deliverRoomReport` 均明确告知主 Bot 当前为非人工回报回合，需向用户呈现交付物并等待直接确认后再关闭会话级目标。
  3. `action='show'` 与 `evaluateTeamReadiness` 确定性返回一致的 `pendingUserConfirmation` 字段，不改变 DSH `completionAuthority`。
- 属性用例：`plugins/plugins/omnimux-bots/src/host/goal-close-handoff.test.js`
- 撤回后失败：在 `plugins/plugins/omnimux-bots/src/vendor/goals-reducer.js` 中临时将 `describeGoalPendingConfirmation` 的 `if (goal?.status === 'complete') {` 改为 `if (false) {`，运行 `node --test plugins/plugins/omnimux-bots/src/host/goal-close-handoff.test.js` 失败（exit 1）。
- 恢复后通过：恢复该条件后重跑同一测试通过（3/3，exit 0）。
