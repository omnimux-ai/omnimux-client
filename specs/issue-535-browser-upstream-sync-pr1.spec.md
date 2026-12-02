# Issue #535 — Browser Extension Upstream Sync (PR 1: Alpha.2 Fixes, Multi-Session Stream & Low-Risk Stability)

## 目标与范围

在完整保留 `omnimux-browser` 自研能力（一键配对与 CSRF/Host 鉴权、27 端口实例发现与无凭据 `loopbackFetch`、`#240` 动态工具与提示隐藏、Jev 自动模型与对话/文本双模型隔离、`media-hover/`、`capture/`、`tiktok-scene/`、`twitter-*`、`TurnRail`/`QueueDock`/`--omnimux-motion-*` 与防紫色双主题）的前提下，合入 `omdsh-dev/dsh-browser` 自 `v0.1.4` 以来零新增扩展权限的高价值更新并修复两处 DSH `0.2.3-alpha.2` P0 回归：

1. **DSH `0.2.3-alpha.2` `webserver/authorize` 扩展 Origin 403 修复**：通过 `src/extension-origin-auth.ts` 与 `{ prepend: true }` 拦截四条精确匿名路由（`/ext/bridge`、`/ext/bridge-config`、`/ext/pair/request`、`/ext/pair/status`），保留 `Sec-Fetch-Site !== 'cross-site'`、`Host` 与回环校验，同时收紧 `/ext/bridge-config` CORS。
2. **`session.attachment` P0 载荷契约修复**：面板 `MessageImages.tsx` 改为传 `{ sessionId, attachment }`（严格对齐 `@deepseek-ai/dsh-attachment` `ImageAttachmentRef` 字段集），匹配 `0.2.3-alpha.2` `commands.ts`。
3. **上游 PR `#142` 多会话并发流、被动状态与清理回滚**：`remote-host-api.ts` 引入按 `sessionId` 隔离的 `followers`、`session/events`、`session/observeProjections` + `session/observeState`、`activate: false`、`session.state` 与 `workspace.unarchiveSession`；`session-purge.ts` + `index.ts` 支持 `waitForArchiveCleanup` 与失败时归档回滚。
4. **本地与上游零权限稳定性修复**：`withSessionWorkspace` 保留显式非空 `cwd`、上游 `#86`/`#87`/`#111`/`#139`、PR `#90`/`#95`/`80ca4d3493`/`e2ff4cdccb`、`open-tab-binding.ts` 与背景连接生命周期修复，并保持 `TabAffinityBanner` 静默自动跟随。

## 旧标准变更

- `plugins/plugins/omnimux-browser/tests/session-workspace.spec.ts` :: `creates one cached workspace and injects its id into implicit Session creation`
  - 原断言传入 `{ cwd: '/ignored', sessionId: 'session-chosen' }` 并期望 `withSessionWorkspace` 删除 `cwd`。由于 DSH `session.create` 互斥接受 `workspaceId` 或 `cwd` 且面板 `selectedWorkspace.path` 需显式透传 `cwd`，新实现改为显式非空 `cwd` 直接透传、仅隐式空请求注入默认 `workspaceId`。
- `plugins/plugins/omnimux-browser/tests/session-workspace.spec.ts` :: `caches a workspace failure and preserves ungrouped Session creation`
  - 原用例以 `{ cwd: '/original' }` 作为隐式创建输入以触发 `workspace.create` 失败缓存分支；改为传 `{ sessionId: 'session-fallback' }` 触发默认工作区创建并验证失败缓存与原样透传（显式非空 `cwd` 现直接透传，由新增用例独立覆盖）。
- `plugins/plugins/omnimux-browser/tests/session-workspace.spec.ts` :: `catches a thrown workspace failure and preserves Session creation`
  - 原用例以 `{ cwd: '/original' }` 触发 `workspace.create` 抛错分支；改为传 `{ sessionId: 'session-fallback' }` 验证抛错捕获、告警日志与原样透传。
- `plugins/plugins/omnimux-browser/tests/session-deferral.spec.ts` :: `materializes on first prompt and replays the create payload`
  - 原用例用 `content: []` 作为首次 `session.prompt` 触发物化；随上游 `aff85fb6e2` 引入「空 `content: []` 续写草稿会话返回 `provisional-session` 拒绝，避免空续写误物化会话」契约后，首次真实提问须携带非空内容块（续写拒绝单独由新回归用例覆盖）。
- `plugins/plugins/omnimux-browser/tests/remote-host-api.spec.ts` :: `preserves V3 durable streams and orders reconnect baselines before transient frames without advancing the durable cursor`
  - 原用例底部断言分页翻页调用 `session/page` 与 `throughSeq: 8`；上游 PR `#142` 废弃 `session/page` 并统一改为无 `throughSeq` 的被动 `session/events`。
- `plugins/plugins/omnimux-browser/tests/remote-host-api.spec.ts` :: `uses a session/follow snapshot for history and keeps that iterator for live events`
  - 原断言未预期 `session/observeProjections` 与 `session/observeState` 流及 `activate: false`；上游 PR `#142` 改为被动打开 `session/follow`（`activate: false`）并并行订阅投影与运行态流。
- `plugins/plugins/omnimux-browser/tests/remote-host-api.spec.ts` :: `forwards tail-page size through a one-shot session/follow snapshot`
  - 原断言未包含 `activate: false`；上游 PR `#142` 历史快照请求显式传 `activate: false`。
- `plugins/plugins/omnimux-browser/tests/remote-host-api.spec.ts` :: `pages older history with a Host-legal throughSeq, never MAX_SAFE_INTEGER`
  - 上游 PR `#142` 改用被动 `session/events`（免 `throughSeq`、`无需打开 follower`）替代 `session/page`。
- `plugins/plugins/omnimux-browser/tests/remote-host-api.spec.ts` :: `fails closed when session/page returns a malformed history page`
  - 上游 PR `#142` 将底层方法与错误文案从 `session/page` 切换为 `session/events`。
- `plugins/plugins/omnimux-browser/tests/remote-host-api.spec.ts` :: `fails closed when session/page records omit a usable event envelope`
  - 上游 PR `#142` 将翻页查询从 `session/page` 切换为 `session/events`。
- `plugins/plugins/omnimux-browser/tests/remote-host-api.spec.ts` :: `drops buffered events from a session follower after it is replaced`
  - 上游 PR `#142` 将单全局 follower 改为按 `sessionId` 隔离的 `followers` Map，同一 `sessionId` 的后继打开才会替换前一个 follower。
- `plugins/plugins/omnimux-browser/extension/tests/transient-events.spec.ts` :: `replays running turns and concurrent pending questions`
  - 上游 PR `#142` 改为缓存并回放 `session/state`（由 `session/observeState` 下发）而非以 `turn/start` 推断运行态。
- `plugins/plugins/omnimux-browser/extension/tests/transient-events.spec.ts` :: `drops a session turn and its questions at turn end`
  - 原用例以 `turn/start` 验证缓存删除；上游 PR `#142` 改由 `session/state` 替换最新完整运行态并仍于 `turn/end` 清理问题卡片（重命名为 `retains the latest complete state and clears settled questions`）。
- `plugins/plugins/omnimux-browser/extension/tests/sessions.spec.ts` :: `restores off-session running and concurrent question state`
  - 上游 `80ca4d3493` 将 `SessionRuntimeCache.startTurn` 重命名为 `setRunning(sessionId, running)`，由 `session/state`  authoritative 状态驱动而非猜测 `turn/start`。
- `plugins/plugins/omnimux-browser/extension/tests/sessions.spec.ts` :: `lets live status beat an older list baseline`
  - 上游 `80ca4d3493` 将 `finishTurn` 拆分为 `setRunning(sessionId, false)` 与 `clearQuestions(sessionId)`，测试调用同步迁移。
- `plugins/plugins/omnimux-browser/extension/tests/sessions.spec.ts` :: `resolves one question and clears transient state at turn end`
  - `turn/end` 现通过 `clearQuestions` + `setRunning(..., false)` 清理问题与运行态。
- `plugins/plugins/omnimux-browser/extension/tests/instance-discovery.spec.ts` :: `状态文案与字典逐字一致（zh / en）`
  - 遵循仓库界面规范移除文案分隔中点 `·`，`在线 · 42ms` / `Online · 42ms` 调整为 `在线 42ms` / `Online 42ms`。
- `plugins/plugins/omnimux-browser/extension/tests/dsh-instance-selector.spec.ts` :: `opens dropdown listing all known ports, Dev carries 推荐 badge, offline rows are disabled`
  - 同上，实例延迟文案移除中点 `·`，正则由 `/在线 · \d+ms/` 更新为 `/在线 \d+ms/`。
- `plugins/plugins/omnimux-browser/extension/tests/e2e/instance-presets.e2e.spec.ts` :: `OmniMux Dev 在线时出现于列表首位、带推荐徽章与实测延迟，可选中`
  - 同上，实例延迟文案移除中点 `·`，正则更新为 `/在线 \d+ms/`。
- `plugins/plugins/omnimux-browser/extension/tests/harness/fakeApi.ts` :: `*`
  - 随 DSH `0.2.3-alpha.2` `session.attachment` 契约修复，测试假服务端读取 `payload.attachment.attachmentId`（替代已废弃的顶层 `payload.attachmentId`）；原有断言逻辑保持不变。
- `plugins/plugins/omnimux-browser/extension/tests/message-images-user-chips.spec.ts` :: `*`
  - 同上，更新 `fakeApi` stub 读取 `payload.attachment.attachmentId`，既有全部 11 项用例断言未削弱。
- `plugins/plugins/omnimux-browser/extension/tests/message-media-gallery.spec.ts` :: `*`
  - 同上，更新 `fakeApi` stub 读取 `payload.attachment.attachmentId`，既有全部 20 项用例断言未削弱。
- `plugins/plugins/omnimux-browser/extension/tests/panel-session-transition.spec.ts` :: `*`
  - 扩展本地 `onStatus` 类型签名支持可选第 5 参数 `pairingOutcome`，原有 13 项用例断言未改动，并新增 5 项覆盖滚动、QuestionCard、续写、配对取消/过期及工作区优先级用例。
