# 单次请求网关快照透传与一致性修复（#1231）

## 假设

1. 文本请求执行入口 `executeOmnimuxText` 调用 `resolveRequestChannelIntent(input)` 时未传入当前网关快照，且 `executeOmnimuxText`、`executePinnedTextLane`、`resolveTextRoute`、`runOfficialSubmitGuard` 在单次调用内重复调用 `resolveCurrentSnapshot()`。这导致两类故障：新增且不在静态 `OFFICIAL_CHANNEL_ID_SET` 内的官方分组会被 `unknown-group` 拦截；以及请求中途（包括异步媒体探测期间）发生目录刷新或账户切换时，意图校验、契约投影、路由规划与提交守卫拿到不同快照。
2. 媒体请求执行入口 `executeOmnimuxMedia` 在入口读取一次 `plannedCatalog`，随后调用 `resolveExecutionPlan` 时未传入该快照；`mountMedia` 与 `direct-http` 调用 `resolveExecutionPlan` 后也未将捕获的快照视图传递给 `executeOmnimuxMedia`。两次读取之间若快照变化，规划与路由/提交守卫发生分裂并报错 `unknown-group`。
3. 在每个请求入口（文本与媒体）原子读取一次 `snapshot`（调用方显式传入时优先复用调用方快照），并向同一次调用内的所有下游函数透传该快照，同时保持 `isOfficialChannelId(id, undefined)` 的 fail-closed 契约以及 `assertEffectiveVideoRouteCurrent` 的提交前实时漂移校验不变，可在不放宽安全边界的前提下消除上述两类问题。

## 证伪方式

- 在隔离 `DSH_HOME` 临时目录中，基于随包快照构造包含动态新分组（`vip-text-2026`、`img-vip-2026`，不在静态 `OFFICIAL_CHANNEL_ID_SET` 内）的 `fresh` 快照，以及不含该分组或已下架目标模型的 `stale`/`delisted` 快照。
- 对照验证以下性质：① 不传 `input.snapshot` 时，动态新官方分组在文本（内联 `@group`、`group`、`allowedGroups`）、固定官方文本模型与媒体路径均应被接受并命中对应分组；② 显式传入 `snapshot` 时应覆盖过期全局解析器且全局读取次数为 0；③ 全局解析器在首次调用后立刻翻转为 `stale`/`delisted`（含文本异步附件探测回调内翻转）时，单次调用内全局读取次数应为 1 且全程一致通过；④ 真正未知分组、仅出现在 `groups.ratio` 但未在模型 `enableGroups` 启用的分组及官方与自备渠道混选仍应被拒绝。
- 只暂存撤回生产代码修复并保留新增测试，运行同一命令验证出现业务断言失败（`unknown-group`）；恢复修复后重跑同一命令验证全部通过（退出码 0）。若任一动态分组仍被误拒、单次调用仍触发多次全局快照读取，或未知/未授权分组被放行，则推翻本假设。

## 回归验证

### P0 文本执行与固定官方模型路径快照透传及单次读取一致性

- 输入范围：基于随包快照克隆并注入动态官方分组 `vip-text-2026` 与仅存在于倍率表的 `ratio-only-2026`；覆盖 `executeOmnimuxText`（内联 `@group`、`group`、`allowedGroups`、异步图片探测期间翻转、显式 `input.snapshot` 覆盖过期全局）、`toolModel` 固定官方文本路径（`omnimux:gemini-3.8-flash@vip-text-2026`），以及未知分组/未绑定倍率分组/混选官方与自备渠道拒绝样本。
- 性质：动态新官方分组在单次调用中仅读取 1 次全局快照即可通过意图校验、路由规划与提交守卫（显式传入快照时全局读取次数为 0）；非法或未授权分组继续 fail-closed。
- 属性用例：`plugins/plugins/omnimux/src/text/execute.test.js`
- 撤回后失败：在隔离 `DSH_HOME` 下运行 `node --test plugins/plugins/omnimux/src/text/catalog.test.js plugins/plugins/omnimux/src/text/execute.test.js plugins/plugins/omnimux/src/media/routing-boundary.test.js`，撤回修复后 `execute.test.js` 新增 4 条用例均报 `OmnimuxError`（`code: 'unknown-group'`）：无 `input.snapshot`、显式 `input.snapshot`、异步图片探测翻转均在 `execute.js:167` 报 `所选文字渠道不可用`；固定官方文本路径在 `pinned-lane.js:209` 报 `所选渠道分组不可用于 gemini-3.8-flash（vip-text-2026）`。
- 恢复后通过：恢复修复后以同一隔离 `DSH_HOME` 和同一命令重跑，`execute.test.js` 全部通过（整条命令 `70/70` 退出码 0），其中 `resolverCalls` 分别为 1（实时快照）、0（显式快照）、1（异步探测翻转）、1（固定官方文本路径）。

### P0 文本路由 `resolveTextRoute` 显式快照覆盖过期全局快照

- 输入范围：基于随包快照构造含动态官方分组 `vip-text-2026` 的 `fresh` 快照与不含该分组的 `stale` 快照；分别通过第 6 参数 `snapshot` 与 `request.snapshot` 调用 `resolveTextRoute`，并对无显式快照调用验证回退到全局解析器后拒绝未知分组。
- 性质：显式传入快照时优先使用该快照解析动态官方分组且全局解析器调用次数为 0；未传入快照时仍按全局解析器 fail-closed。
- 属性用例：`plugins/plugins/omnimux/src/text/catalog.test.js`
- 撤回后失败：同一撤回修复测试运行中，`catalog.test.js` 新增用例在 `catalog.js:148` 抛出 `OmnimuxError: 所选渠道分组不可用于 gemini-3.8-flash（vip-text-2026）`（`code: 'unknown-group'`）。
- 恢复后通过：恢复修复后以同一隔离 `DSH_HOME` 和同一命令重跑，`catalog.test.js` `17/17` 全部通过（整条命令 `70/70` 退出码 0），显式快照两条分支 `resolverCalls` 为 0，无快照负例正确抛 `unknown-group`。

### P1 媒体请求入口、执行规划、裸模型查询与正式提交单次快照一致性

- 输入范围：基于随包快照克隆并注入动态官方媒体分组 `img-vip-2026` 到 `gpt-image-2.5`；覆盖 `executeOmnimuxMedia('image', ...)`（`dryRun` 与非 `dryRun` 正式提交穿过 `dispatchMediaCandidates`）、裸模型（无 `@group`、无 `provider`）经 `findMediaModel` 解析、`mountMedia` `api.execute`、`registerDirectMediaRoutes`（`direct-http` 透传与忽略客户端伪造 `body.snapshot`）、`snapshot: null`（含 `source: 'none'`）、显式 `snapshot` 覆盖过期全局与 `resolveExecutionPlan` 返回契约检查（不向 `finalReq` 注入额外键），以及未知分组 `totally-unknown-media-group` 拒绝样本。
- 性质：同一请求在 `resolveExecutionPlan`、`findMediaModel`、`executeOmnimuxMedia` 与 `dispatchMediaCandidates` 之间共享同一快照视图（全局解析器在第 2 次调用起翻转为旧快照时仍只读取 1 次并成功返回）；`snapshot: null` 安全回退而非抛 `TypeError`；显式传入 `snapshot` 时全局读取为 0；`direct-http` 忽略客户端 `body.snapshot` 并以 `400 unknown-group` 拒绝未授权分组；未知分组仍返回 `unknown-group`。
- 属性用例：`plugins/plugins/omnimux/src/media/routing-boundary.test.js`
- 撤回后失败：在隔离 `DSH_HOME` 下将媒体生产文件（`execution-plan.js`、`catalog.js`、`candidate-dispatch.js`、`execute.js`、`mount.js`、`direct-http.js`）暂回 `origin/main` 并运行 `node --test plugins/plugins/omnimux/src/media/routing-boundary.test.js`，新增用例在 `execution-plan.js:60` 抛出 `OmnimuxError: 所选媒体渠道不可用`（`code: 'unknown-group'`），且其 `details` 因外层 `enrichFailure` 使用第一次快照仍显示 `groupLabel: 'Dynamic Image VIP'`、`groupRatio: 1.3`，直接复现单次调用内两份快照分裂。
- 恢复后通过：恢复修复后以同一隔离 `DSH_HOME` 和同一命令重跑，`routing-boundary.test.js` `6/6` 全部通过（退出码 0），`executeOmnimuxMedia`（`dryRun`、裸模型与非 `dryRun` 提交）、`mountMedia` 与 `direct-http` 的 `resolverCalls` 均为 1，显式快照分支为 0，`snapshot: null` 无 `TypeError`，客户端伪造 `body.snapshot` 返回 `400 unknown-group`。

## 兄弟路径排查

- `plugins/plugins/omnimux/src/catalog/serving/channel-groups.js`：保持 `isOfficialChannelId(id, undefined)` fail-closed 纯契约不变，避免无快照调用放行未知分组。
- `plugins/plugins/omnimux/src/media/catalog.js`：`findMediaModel` → `mediaModels` → `gatewayMediaModels` 补齐可选 `snapshot` 透传，避免裸模型请求在 `resolveExecutionPlan` 中重复读取全局解析器。
- `plugins/plugins/omnimux/src/media/candidate-dispatch.js`：`dispatchMediaCandidates` 内 `getModelChannelGroups` 与两处 `assertGuardSubmit` 补齐透传已接收的 `snapshot`，消除正式提交循环内的二次快照读取。
- `plugins/plugins/omnimux/src/media/collect.js`：`assertEffectiveVideoRouteCurrent` 在提交受管视频前刻意重新读取实时快照以拦截账号/能力/价格漂移，保留不变。
- `plugins/plugins/omnimux/src/media/direct-http.js`：不从客户端 HTTP 请求体接受 `body.snapshot`，仅向下游 `executor` 传递服务端 `resolveExecutionPlan` 捕获的 `catalogView`/`snapshot`。
- `plugins/plugins/omnimux/src/text/mount.js`：在 `omnimux_text_complete` 工具入口补齐可选 `exec?.snapshot` 透传。
