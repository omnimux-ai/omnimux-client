# 修复 omnimux_jev_decision 输出非无损 JSON 校验失败

关联 Issue：#1695。

关联契约漂移问题：`omnimux_jev_decision` 返回 `Error: tool "omnimux_jev_decision" returned invalid output: value is not lossless JSON`。

## 假设

`executeJevDecision` 在构造工具返回值时无条件写入 `id: raw.id`，且未对上游响应体执行无损 JSON 规范化。当网关 `/v1/systemone` 响应省略可选 `id`（产生值为 `undefined` 的自有属性）或包含 `-0`、非有限数值、嵌套 `undefined` 字段时，宿主 `snapshotJsonValue` 会拒绝返回值并抛出 `ToolOutputError`（`value is not lossless JSON`）。

## 证伪方式

使用脱敏的网关响应矩阵覆盖：省略 `id`/`model`/`usage`/`provider`、省略 `id` 且含 `-0` 概率与用量、显式 `id: null`、显式 `id` 且含 `-0` 分数/置信度、省略 `choice`/`confidence`/`id`、以及包含 `NaN`/`Infinity`/嵌套 `undefined` 的响应，并经真实 `mountDecisions` 挂载后的 `omnimux_jev_decision` 工具入口执行对象与数组两种 `choices` 形态。撤回核心修复时断言应精准命中 `$.id: undefined` 与 `negative-zero`，恢复修复后全部通过且满足 `isLosslessJson(res) === true`。

## 回归验证

### omnimux_jev_decision 输出包含 undefined 属性或非无损数值

- 输入范围：脱敏的 `/v1/systemone` 响应矩阵（省略 `id`、显式 `id: null`、显式字符串 `id`、嵌套 `-0`、`NaN`/`Infinity`、嵌套 `undefined` 字段、缺失 `choice`/`confidence`），以及经 `mountDecisions` 挂载后的 `choices` 对象与数组入参。
- 性质：`executeJevDecision` 与 `omnimux_jev_decision` 的返回值始终满足无损 JSON 约束（`isLosslessJson` 为 `true`），缺省 `id` 不出现在自有属性中，`-0` 归一化为 `0`，显式 `id: null` 与非空 `id` 原样保留。
- 属性用例：`plugins/plugins/omnimux/src/decisions/execute.test.js`
- 撤回后失败：在未修改 `plugins/plugins/omnimux/src/decisions/execute.js` 前运行 `node --test plugins/plugins/omnimux/src/decisions/execute.test.js`，退出码 1，12 项中 2 项失败：用例 1 报 `minimal response omitting id, model, usage, and provider: $.id: undefined`，用例 2 报 `['$.answers.decision.probabilities.C: negative-zero', '$.id: undefined']`。
- 恢复后通过：同一命令退出码 0，12/12 项全部通过。

## 兄弟路径排查

- **`plugins/plugins/omnimux/src/decisions/mount.js`**：工具 `omnimux_jev_decision` 与 `ctx.provide('decisions', api)` 的 `evaluate` 共用 `executeJevDecision`，单点修复同时覆盖双面调用链。
- **`plugins/plugins/omnimux/src/official/mount.js`** 与 **`plugins/plugins/omnimux/src/catalog-search/service.js`**：已使用 `sanitizeLosslessJson` 包裹工具返回值。
- **`plugins/plugins/omnimux/src/reader/fetch.js`**：返回字段均为字符串/布尔，`truncated` 已按条件展开省略。
- **既有后续关注项（本改动未触及）**：`plugins/plugins/omnimux/src/media/speech.js:73` 直接返回 `duration`/`url`（缺失时可能为 `undefined`），当前既有单测 `plugins/plugins/omnimux/src/media/speech.test.js:116` 明确断言 `{ duration: undefined, url: undefined }`，需单独立项核对是否对齐无损 JSON 契约。
