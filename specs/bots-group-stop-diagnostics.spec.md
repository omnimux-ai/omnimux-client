# 群聊停机原因分类、半成品保留与禁误判引导（#1591）

## 假设

1. 此前群成员回合停止时，`groups-turns.js` 仅向账本写入 `kind: 'stopped', text: '[Stopped]'`，丢失停机原因类型、原因摘要和停止前已输出的半成品片段；`room-reports.js` 仅输出 `Stopped before finishing: <Name>.`，容易让主 Bot 误判为 `[PASS]` 或在未排查原因时盲目重派。
2. 将 `status === 'stopped'` 分类为 `user`、`timeout`、`inbox_discarded`、`upstream_cancelled` 或 `unknown`，清理并截断单行 `stopReason`（上限 200 字符）与可选 `partialPreview`（上限 300 字符），同步写入账本与协调库 `stopWork` 元数据，并在群汇报中保留 `Stopped before finishing: <Name>.` 前缀同时附带详情与不自动重派引导，可在不破坏既有契约（如 `stoppedByTurnGuard` 返回空 `text`）的前提下恢复停机可诊断性。

## 证伪方式

1. 构造用户停止、后台任务超时、收件箱丢弃、上游取消与未知原因停止的群回合，验证账本与协调库均记录准确的 `stopCause`、`stopReason` 与脱换行截断的 `partialPreview`。
2. 验证 `room-reports.js` 结算汇报保留 `Stopped before finishing: <Name>.` 前缀，并含 `cause=`、`reason=`、`partial=` 及禁止当作 `[PASS]` 或盲目重派的引导语。
3. 临时撤回 `classifyGroupStop` 的原因分类后重跑 `group-stop-diagnostics.test.js`，验证退出码非 0。

## 回归验证

- 输入范围：群成员回合因用户停止（`stoppedByRequest`）、后台作业超时（`stoppedByJob`）、收件箱丢弃（`Discarded from inbox`）、上游取消（`aborted`/`cancelled`）和未知原因终止，包含多行超长 `stopReason` 与部分输出文本（及 `[PASS]` 不误写入 `partialPreview`）。
- 性质：账本行和协调库 `stopWork` 元数据必须记录精确 `stopCause`、单行截断 `stopReason`（<=200 字符）与可选单行截断 `partialPreview`（<=300 字符）；`stoppedByTurnGuard` 仍须保持返回对象 `text === ''`；群结算汇报必须保留 `Stopped before finishing: <Name>.` 前缀并附带详情与不视为 `[PASS]` 或盲目重派的提示。
- 属性用例：`plugins/plugins/omnimux-bots/src/host/group-stop-diagnostics.test.js`
- 撤回后失败：临时移除 `groups-turns.js` 中 `if (!result.following && Array.isArray(waiter.chunks)) waiter.chunks.length = 0` 后运行 `node --test plugins/plugins/omnimux-bots/src/host/group-stop-diagnostics.test.js`，退出码 `1`（旧 Turn 1 分片泄露进超时 `partialPreview`）；同样临时移除 `groups-recovery.js` 中 `partialText` 采集也会退出码 `1`。
- 恢复后通过：恢复上述改动后运行 `group-stop-diagnostics.test.js`、`ds-bot-sync-groups.test.js`、`groups-modules.test.js`、`groups.test.js`、`index-modules.test.js`、`scheduler-modules.test.js`、`tools.test.js`、`privacy.test.js` 与 `coordination-db.test.js` 退出码 `0`（203/203 通过，含未改动的 `groups.test.js:4105`），且 `verify-no-cycles.mjs` 扫描 3244 文件 0 循环依赖。
