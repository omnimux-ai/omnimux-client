# 修复 `quota-classifier.js` 将上游渠道供应商余额耗尽误判为用户额度不足

- **关联工单**：Issue #729
- **所属包**：`plugins/plugins/omnimux`

## 根因与兄弟路径排查

当网关后端上游供应商（例如 `apimart_error` / `upstream_error` / `[token_id=12345] insufficient balance`）因供应商侧渠道余额不足拒单（经 `ADAPTER_FAILED` 内嵌 JSON 字符串或 HTTP 402/403/5xx 返回）时：

1. [channel-classifier.js](../plugins/plugins/omnimux/src/errors/channel-classifier.js) 与 [quota-classifier.js](../plugins/plugins/omnimux/src/errors/quota-classifier.js) 原先不解析带前缀字符串内嵌的 JSON，也未区分「OmniMux 自身用户额度不足」与「上游渠道供应商余额不足」，因而将所有 `insufficient balance` 误归类为 `quota-exceeded`，不仅提示用户账号余额不足，还会阻断 `execute.js` 中的多分组故障转移。
2. 当 `openai-media.js` 识别为 `CHANNEL_UNAVAILABLE` 并保留原始 `status: 402` 重抛给 `execute.js` 时，`execute.js` 再次以 `{ error, cause }` 调用 `classifyQuotaFailure`，原实现会因内层已脱敏的 `CHANNEL_UNAVAILABLE` 错误仍带有 `status: 402` 而把它重新翻回 `quota-exceeded`。
3. 兄弟路径排查：
   - [client/quota-failure.js](../plugins/plugins/omnimux/src/client/quota-failure.js) 与 [client/quota-gate.js](../plugins/plugins/omnimux/src/client/quota-gate.js)：直接复用 `hasQuotaEvidence` 与 `classifyQuotaFailure`，同步受益，无需额外分叉。
   - [media/vendors/omnimux.js](../plugins/plugins/omnimux/src/media/vendors/omnimux.js)：轮询失败提示 `FAILURE_HINTS` 原先优先命中通用 `insufficient|balance|quota`，已同步补充上游渠道欠费专属提示，排在通用用户额度分支之前。
   - `omnimux-workflow` `GenerationStateContainer.tsx`：仅根据显式 `quota-exceeded` / `insufficient_user_quota` / `预扣费额度失败` 弹出充值引导，无泛匹配误伤。

## 回归验证

### 上游渠道余额不足误判为用户额度不足

- 输入范围：覆盖 5 类上游供应商错误类型（`apimart_error`、`upstream_error`、`shell_api_error`、`kling_error`、`provider_error`）、3 类上游欠费/余额耗尽文案（含 `[token_id=12345] insufficient balance`、`upstream provider insufficient credits`、`AccountOverdueError`）、8 组 HTTP 状态（`undefined`、`400`、`402`、`403`、`429`、`500`、`502`、`503`）与 4 种包裹形态（原始 JSON 字符串、对象、`ADAPTER_FAILED` 带内嵌 JSON、`cause` 链），以及 401 鉴权优先级、显式用户额度标识（`insufficient_user_quota` / `预扣费额度失败` / `new_api_error` + `402`）、无余额信号供应商校验错误、`prompt` 字段隔离与循环引用、媒体单组拒单及跨组故障转移（`economy` -> `standard`）和 `describeTaskFailure` 兄弟路径。
- 性质：非显式用户额度且未发生 401 鉴权失败时，只要错误信封具备上游供应商来源信号和余额/欠费信号，`hasQuotaEvidence` 必须返回 `false`，`classifyQuotaFailure` 与 `classifyChannelFailure` 必须返回脱敏且可故障转移的 `CHANNEL_UNAVAILABLE`（`该模型当前不可用，请换一个试试`），不得泄露供应商诊断字段且支持跨分组自动切换；无余额信号的供应商错误保持 `other`，显式用户额度错误保持 `quota-exceeded`。
- 属性用例：`plugins/plugins/omnimux/src/errors/quota-classifier.test.js`
- 撤回后失败：在工作树保留全部测试仅撤回 `channel-classifier.js`、`quota-classifier.js` 与 `vendors/omnimux.js` 后运行 `node --test plugins/plugins/omnimux/src/errors/quota-classifier.test.js plugins/plugins/omnimux/src/errors/channel-classifier.test.js plugins/plugins/omnimux/src/media/execute-fallback.test.js plugins/plugins/omnimux/src/media/protocols/task-failure-reason.test.js`（同时覆盖通道、执行回退与任务失败文案兄弟路径），共 60 条测试 56 通过 4 失败（退出码 1）：`quota-classifier.test.js` 断言 `expected hasQuotaEvidence=false for type=apimart_error status=undefined` 失败（`true !== false`）；`channel-classifier.test.js` 断言 `hasChannelEvidence(wrapped)` 失败（`false !== true`）；`execute-fallback.test.js` 断言 HTTP 402 返回错误码失败（`actual: 'quota-exceeded', expected: 'CHANNEL_UNAVAILABLE'`）；`task-failure-reason.test.js` 断言 `[token_id=12345] insufficient balance` 匹配 `当前模型上游渠道额度异常` 失败（实际返回 `账户额度不足`）。
- 恢复后通过：恢复 3 个核心文件后运行完全相同的 `node --test` 命令与输入，60/60 全部通过（0 失败，0 跳过，退出码 0）。
