# Spec: P0-3 计费安全与防御加固

## 1. 背景与目标

基于 `PopostAI/popost` 工程实践与 [AGENTS.md](../AGENTS.md) 安全边界，对 `omnimux`、`omnimux-workflow` 与 `omnimux-clip` 补齐四项生产级计费安全与防御加固：

1. **线级幂等键与歧义提交防护（`omnimux`）**：媒体 POST 透传确定性 `Idempotency-Key`，区分确定未送达错误（`isDefiniteNonDeliveryError`）与扣费状态未知的歧义错误（`isAmbiguousSubmitError`）；歧义态写入账本 `status: 'ambiguous'`，禁止自动切换候选线路或复用 `requestKey` 二次重投。
2. **生前 `dry_run` 与 `max_points` 预算封顶（`omnimux` + `omnimux-workflow`）**：为 `omnimux_{image,video,audio}_submit` 与 `workflow_run` 新增可选 `dry_run`、`max_points`、`allow_unknown_cost`，复用网关实时定价推导单次或子图预算，在触网与写账本前返回结构化报价或阻断超限调用。
3. **客户端协议版本头与结构化升级门禁（`omnimux`）**：官方请求发送 `X-OmniMux-Client` 与 `X-OmniMux-Client-Version`（BYOK 外站不发），并将 `426` / `CLIENT_VERSION_TOO_OLD` 映射为不可重试 `client-version-too-old`。
4. **四项确定性运行时加固**：媒体下载接入有界流读（`readBoundedBody`）防 OOM；设备登录 `createPendingStore` 支持异步 `0600` 原子持久化恢复；FFmpeg 并发预算纳入 cgroup v1/v2 与环境变量上限；`clip_recipe_batch` 使用真实媒体探针与 CJK/Latin 视觉宽度裁剪。

## 2. 不变量与兼容性约束

- 确定性渠道不可用（`CHANNEL_UNAVAILABLE`、403 分组拒访或显式缺渠道 503）仍保持合法候选线路故障转移，不被误判为歧义错误。
- 定价估算仅消费真实快照 `pricing` / `billingQuote` / `channelGroups` 契约，不自造价格或虚构报价；`dry_run` 不读凭据、不触网、不落盘媒体任务账本。
- Host HTTP 路由禁止新增同步文件 I/O，`pending.js` 落盘完全走串行化异步原子重命名，不传递 `filePath` 时维持纯内存语义。

## 3. 验收命令

```bash
corepack pnpm --dir plugins run build:all
corepack pnpm --dir plugins --filter omnimux test
corepack pnpm --dir plugins --filter omnimux-workflow typecheck
corepack pnpm --dir plugins --filter omnimux-workflow test
corepack pnpm --dir plugins --filter omnimux-clip test
node plugins/scripts/verify-plugin-agent-tools.mjs
node plugins/scripts/verify-product-baseline.mjs
node plugins/scripts/verify-silent-catch.mjs --diff --base origin/main --head HEAD
node plugins/scripts/doc-lint.mjs --base origin/main --head HEAD
corepack pnpm --dir plugins run lint:i18n
corepack pnpm --dir plugins run verify:skills
node scripts/workspace-check.mjs --check
```

## 旧标准变更

- `plugins/plugins/omnimux/src/media/request-key-ledger.test.js` :: `提交未接单时保留 failed、错误文案与分类，未写产物`
  - 原断言：注入 `ETIMEDOUT` 模拟提交未接单并断言账本落盘 `stored.status === 'failed'` 与 `stored.errorCode === 'ETIMEDOUT'`。
  - 必须改的理由：P0-3 将提交阶段在途超时（`ETIMEDOUT`）归类为计费状态未知的歧义错误（`isAmbiguousSubmitError`），写入 `status: 'ambiguous'` 以阻断自动重投双扣费；仅确定未送达错误（如 `ECONNREFUSED`）才安全落盘 `failed`。
  - 新期望证据：该用例改为注入确定未送达错误 `ECONNREFUSED` 覆盖 `failed` 路径，并在同文件新增用例覆盖 `ETIMEDOUT` 落盘 `ambiguous` 且拦截同 `requestKey` 重复提交。
