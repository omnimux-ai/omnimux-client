# 修复 `quota-classifier.js` 将上游渠道供应商余额耗尽误判为用户额度不足

- **关联工单**：Issue #729
- **所属包**：`plugins/plugins/omnimux`

## 根因与兄弟路径排查

当网关后端上游供应商（例如 `apimart_error` / `upstream_error` / `[token_id=12345] insufficient balance`）因供应商侧渠道余额不足拒单（经 `[omnimux:ADAPTER_FAILED]` / `Adapter ... failed: {...}`、`[402] {...}`、`{...} (request id: ...)` 或轮询 `fail_reason` / `failure_reason` 返回）时：

1. [channel-classifier.js](../plugins/plugins/omnimux/src/errors/channel-classifier.js) 与 [quota-classifier.js](../plugins/plugins/omnimux/src/errors/quota-classifier.js) 原先未扫描前后缀包裹的内嵌 JSON，未对齐 `ERROR_FIELDS` 与 `hasQuotaEvidence` 的遍历边界（漏掉 `fail_reason` / `failure_reason` 且未对内部 `prompt` 字段隔离），也未区分「OmniMux 用户额度不足」与「上游渠道供应商余额不足」，从而把供应商侧欠费误归类为 `quota-exceeded`，不仅提示用户账号余额不足，还会阻断多分组故障转移。
2. 当 `openai-media.js` 已分类出 `CHANNEL_UNAVAILABLE` 并保留原始 HTTP `402` 重抛给 [execute.js](../plugins/plugins/omnimux/src/media/execute.js) 时，原链路在二次调用 `classifyQuotaFailure` 及兜底通道判断时未保留内层 `CHANNEL_UNAVAILABLE` 或 `classified.kind === 'channel-unavailable'` 的切换资格，导致被翻回 `quota-exceeded` 或未执行故障转移。
3. 兄弟路径排查：
   - [decisions/client.js](../plugins/plugins/omnimux/src/decisions/client.js)：原先仅处理 `quota-exceeded` 与 `needs-omnimux`，未拦截 `classification.kind === 'channel-unavailable'`，已补齐安全 `CHANNEL_UNAVAILABLE` 抛出，避免泄露原始 `[token_id=...]` 错误。
   - [media/vendors/omnimux.js](../plugins/plugins/omnimux/src/media/vendors/omnimux.js)：轮询失败提示 `FAILURE_HINTS` 原先先命中通用 `insufficient|balance|quota`，已同步补充含 `credits` / `arrearage` / `AccountOverdueError` 的上游渠道额度提示，排在通用用户额度分支之前。
   - [client/quota-failure.js](../plugins/plugins/omnimux/src/client/quota-failure.js) 与 [client/quota-gate.js](../plugins/plugins/omnimux/src/client/quota-gate.js)：直接复用 `hasQuotaEvidence` 与 `classifyQuotaFailure`，并在 `hasQuotaEvidence` 补齐 `prompt` 排除后消除误触发风险。
   - `omnimux-workflow` `GenerationStateContainer.tsx`：仅匹配显式 `quota-exceeded` / `insufficient_user_quota` / `预扣费额度失败`，无泛匹配误伤。

## 回归验证

### 上游渠道余额不足误判为用户额度不足

- 输入范围：覆盖 5 类上游供应商错误类型（`apimart_error`、`upstream_error`、`shell_api_error`、`kling_error`、`provider_error`）、3 类上游欠费/余额耗尽文案及无空格中文表达（`上游余额不足`、`渠道余额不足`、`上游供应商欠费`、`[token_id=12345] insufficient balance`、`upstream provider insufficient credits`、`AccountOverdueError`）、8 组 HTTP 状态（`undefined`、`400`、`402`、`403`、`429`、`500`、`502`、`503`）、前后缀包裹的 JSON（`[omnimux:ADAPTER_FAILED] ...: {...}`、`[402] {...}`、`{...} (request id: ...)`）与轮询 `fail_reason` / `failure_reason` 信封，以及 401 鉴权优先级、显式用户额度（`insufficient_user_quota` / `预扣费额度失败` / `new_api_error` + `402`）、非供应商 `*_error`（`user_balance_error` / `account_quota_error` / `insufficient_credits_error` / `wallet_error` / `omnimux_quota_error` / `file_download_error`）、`prompt` 与 `body.prompt` 隔离、循环引用、媒体单组拒单与跨组故障转移（`economy` -> `standard`，含 `402 + apimart_error + payment required`）、`decisions` 与 `describeTaskFailure` 兄弟路径。
- 性质：非显式用户额度且未发生 401 鉴权失败时，只要错误信封具备真实上游供应商来源信号与余额/欠费/402 信号，`hasQuotaEvidence` 返回 `false`，`classifyQuotaFailure`、`classifyChannelFailure` 与 `decisions` 客户端返回脱敏且可故障转移的 `CHANNEL_UNAVAILABLE`（`该模型当前不可用，请换一个试试`），不泄露供应商诊断字段并支持跨组切换；非供应商额度报错保持 `quota-exceeded` 或 `other`，`prompt` 字段不触发任何额度归类。
- 属性用例：`plugins/plugins/omnimux/src/errors/quota-classifier.test.js`
- 撤回后失败：在工作树保留全部测试仅将 `channel-classifier.js`、`quota-classifier.js`、`vendors/omnimux.js`、`execute.js` 与 `decisions/client.js` 撤回至 `origin/main` 后运行 `node --test plugins/plugins/omnimux/src/errors/quota-classifier.test.js plugins/plugins/omnimux/src/errors/channel-classifier.test.js plugins/plugins/omnimux/src/media/execute-fallback.test.js plugins/plugins/omnimux/src/media/protocols/task-failure-reason.test.js plugins/plugins/omnimux/src/decisions/execute.test.js`（同时覆盖通道、媒体回退、任务失败文案与决策客户端），共 70 条测试 65 通过 5 失败（退出码 1）：`quota-classifier.test.js` 断言 `expected hasQuotaEvidence=false for type=apimart_error status=undefined` 失败（`true !== false`）；`channel-classifier.test.js` 断言 `hasChannelEvidence(wrapped)` 失败（`false !== true`）；`execute-fallback.test.js` 断言 HTTP 402 返回错误码失败（`actual: 'quota-exceeded', expected: 'CHANNEL_UNAVAILABLE'`）；`task-failure-reason.test.js` 断言 `[token_id=12345] insufficient balance` 匹配 `当前模型上游渠道额度异常` 失败（实际返回 `账户额度不足`）；`decisions/execute.test.js` 断言 `executeJevDecision` 返回 `CHANNEL_UNAVAILABLE` 失败（实际抛出原始错误）。
- 恢复后通过：恢复 5 个核心文件后运行完全相同的 `node --test` 命令与输入，70/70 全部通过（0 失败，0 跳过，退出码 0）。
