# Wave 1: 社媒发布大视频可靠性、6 平台草稿箱、队列自愈与窗口/失效账号拦截

关联 Issue: `#932`

## 假设

1. 将 10 平台发布提交等待从硬编码的 `15–40s` 固定超时升级为进度感知双阈值等待器（停滞超时 120s 遇进度/字节/网络活跃即续期 + 可配置总时长上限默认 600s + 提交按钮三态区分与 `AbortSignal` 取消），即可在保留死锁保护的前提下消除大视频或慢代理下的误报超时失败，并精准定位是上传停滞、转码/版权审核禁用还是页面按钮缺失。
2. 为原生具备创作者草稿箱的 6 大平台（抖音、小红书、TikTok、微信视频号、B 站、快手）提供独立的 `publishAction: 'platform_draft'` 路径（采用严格 Fail-Closed 排除发布按钮的匹配逻辑），可让大号安全暂存平台草稿而不会触发误发布；当存在不支持草稿箱或当前为图文模式的账号时，在预检及 UI 草稿校验（`platform_draft_unsupported`）侧严格阻断提交并引导按账号切换为「直接发布」或移除，绝不静默降级为直接发布。
3. 在插件启动时执行孤儿任务自愈（`queued/preflight/inject -> failed`、`submitting -> uncertain`，统一归因 `interrupted_by_restart`）、支持按任务 `AbortController` 停止在途发布（提交阶段取消标记为 `uncertain` / `cancelled_during_submit` 而非乐观取消）及按状态范围清理记录、在预检与确认前拦截 `paused` / `expired` / 已实测确认的 `needs_login`（`lastProbedAt != null`）/ `suspended` 账号（不计入风控写失败）、并通过共享 `sessionPool.withProfileLock` 串行化容器且在启动窗口前探测并保护外部已运行手动窗口，能够根治重启死锁、误关手动窗以及失效号拖累风控评分问题。

## 证伪方式

1. **双阈值与三态诊断证伪**：编写 `src/publish/adapters/upload-wait.test.js`，构造以下对照输入：① 进度百分比持续推进跨越 150ms 短停滞阈值但总时长未超限（验证不会触发超时）；② 进度长期静止触发 `upload_stalled`；③ 按钮处于 `disabled` 且存在转码文案时返回 `transcoding_or_check_disabled` 而非按钮缺失；④ 触发 `AbortSignal` 立即返回 `cancelled`；⑤ 整个等待过程零调用 `Runtime.enable`。
2. **平台草稿 Fail-Closed 证伪**：编写 `src/publish/platform-draft-guard.test.js` 并在 `src/client/social-stage.e2e.test.js` 验证：① 构造同时存在「发布」按钮与缺失「存草稿」按钮的页面，验证 `platform_draft` 模式绝对不会点击「发布」按钮并明确失败；② 不支持平台返回 `platform_draft_unsupported`，UI 在混合选号场景下禁用提交按钮，需显式按账号切换为 `publish` 后方可执行；③ 对 6 个支持平台验证状态收敛为 `saved_to_platform_draft`。
3. **重启自愈、取消、作用域清理、失效拦截与手动窗保护证伪**：编写 `src/publish/orchestrator-recovery-cancel.test.js`，验证：① 预置磁盘孤儿任务启动恢复准确区分 `failed`（非提交态）与 `uncertain`（提交态）并记录 `interrupted_by_restart`；② `inject` 阶段取消转 `cancelled`，`submitting` 阶段取消转 `uncertain`（`cancelled_during_submit`）且不覆盖已确认的 `published`；③ 按范围清理跳过活跃与 `uncertain` 记录；④ `paused`/`expired`/已探活 `needs_login` 账号在预检及确认阶段均被拦截；⑤ 冷启动打开浏览器在 `autoClose: true` 时正常调用 `stopProfile`，而预检前已运行的外部手动窗口不会调用 `stopProfile`。
4. **UI 真实浏览器演示与门禁证伪**：产出 `ui-demo/social-wave1-publish-reliability-demo.html` 并在真实 Chromium 下验证亮/暗双主题、窄屏（`390px`）与打开态弹窗；产品实现后运行 `omnimux-social` 构建/单测、`scan-ui-gates.mjs`、`verify-dsw-tokens.mjs`、`verify:stages`、`verify:plugin-load`、`test:plugin-load`、`verify:tools`、`test:agent-tools`、`verify-anti-slop.test.mjs`、`verify-test-standard-declarations.mjs` 以及 `bundle-lock.mjs` / `workspace-check.mjs`。

## 验收范围与交付清单

- 共享等待底座：`src/publish/adapters/upload-wait.js`
- 10 平台发布适配器：`src/publish/adapters/*.js`（全量切换双阈值等待；6 平台 `saveDraftCdp`；TikTok 自定义视频封面上传；Facebook 简/繁/英选择器）
- 状态机、队列与自愈：`src/constants.js`、`src/engine/config-store.js`、`src/publish/records-store.js`、`src/publish/orchestrator.js`、`src/analytics/target-collector.js`、`src/dispatcher.js`、`src/http-routes.js`、`src/index.js`
- 客户端工作台 UI：`src/client/{api,publish-capabilities,publish-draft-state,PublishAccountPicker,PublishComposer,PublishHubTab,PublishRecordList,PublishAccountSelectorDrawer,locales,styles}.*`
- 契约与文档：`dsh.manifest.json`、`README.md`、`plugins/docs/contracts/plugin-agent-tools-inventory.md`

## 旧标准变更

Wave 1 为 TikTok 适配器新增了自定义视频封面上传支持，因此更新既有用例中原本使用 `tiktok` 作为“不支持封面账号”的测试夹具（改为仍不支持自定义封面的 `x` / `facebook`），原有封面覆盖与 UI 显隐契约本身未放宽：

- `plugins/plugins/omnimux-social/src/client/publish-media-cover.test.js` :: `tracks coverMode, autoCover/customCover overrides, reconciliation, dirty state, and submission payloads`
- `plugins/plugins/omnimux-social/src/client/publish-media-cover.test.js` :: `renders 添加素材 dropdown menu, keeps primary media input first, and toggles 封面 section by mode`

## 回归验证

### 提交阶段取消转 uncertain 并发竞态

- 输入范围：处于 `inject`（未提交）或 `submitting`（已入提交流程）状态的单账号发布任务，在异步适配器响应期间触发 `cancel_task`（含提交适配器在 abort 后仍返回 `cancelled` 或确认返回 `published` 两类时序）。
- 性质：`inject` 阶段取消收敛为 `cancelled`；一旦进入 `submitting` 后收到取消，必须原子持久化为 `uncertain`（`cancelled_during_submit`）且不被延迟到达的适配器 `cancelled` 回调覆写；已确认的 `published` 结果不受晚到 abort 信号覆写。
- 属性用例：`plugins/plugins/omnimux-social/src/publish/orchestrator-recovery-cancel.test.js`
- 撤回后失败：运行 `node --test src/publish/orchestrator-recovery-cancel.test.js`，当 `cancelTask` 先触发 `controller.abort()` 再持久化 `uncertain` 时，用例第 201 行失败：`actual: 'cancelled', expected: 'uncertain'`，退出码为 1。
- 恢复后通过：同一命令与固定用例 3/3 全部通过（退出码为 0），并在兄弟路径 `executeSingleConfirmTask` 同步采用统一 `resolveCancelledSubmitOutcome` 守卫。

### UI 异步确认队列执行前账号失效拦截

- 输入范围：通过 `confirmPublish({ async: true, caller: 'ui' })` 排入账号串行队列、但在前序任务执行期间被切换为 `paused` 或确认登录失效的待发布任务（对照 `caller: 'agent'` 兄弟路径）。
- 性质：确认执行阶段出队前统一按 `accountId` 实时重载最新账号状态，`paused` / confirmed `needs_login` 账号必须立即阻断且不触发 `submitDraft`，仅保留 `assertAccountAgentUsable` 按 `caller === 'agent'` 区分。
- 属性用例：`plugins/plugins/omnimux-social/src/publish/orchestrator-recovery-cancel.test.js`
- 撤回后失败：运行 `node --test src/publish/orchestrator-recovery-cancel.test.js`，`caller: 'ui'` 跳过重查沿用入队快照，第 448 行 `coldSubmitCalls` 断言失败：`1 !== 0`（实际调用了 1 次提交），退出码为 1。
- 恢复后通过：同一命令与固定用例 3/3 全部通过（退出码为 0）。
