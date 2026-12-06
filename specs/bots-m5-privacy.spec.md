# OmniMux Bots M5 隐私 Bot 单向隔离边界与归档保护（Issue #646）

本规格承接 [bots-full-ds-bot-parity.spec.md](./bots-full-ds-bot-parity.spec.md) 第 3.5 节，补充记录 M5 交付隐私隔离后端（`privacy.js`、`cross-boundary-guard.js`、`roster.js`、`privateArchives`、`TeamSettingsDialog.jsx` 及 `BotInspector` 隐私设置面板）时的既有测试标准变更与 `fix` 提交回归验证记录。

## 假设

1. **隔离屏障与宿主策略契约稳定**：`omnimux-bots` 以 `{ prepend: true }` 挂载 `tools/pre-execute` 与 `tools/execute`，并将隐私 Bot 审批策略收敛为 `'ask'`（避开 DSH `'never'` 短路），配合 `realBeyond` 目录非重叠校验、`strictShell` 闭合白名单、TOCTOU 二次路径复验与 `privateArchives` 会话索引屏蔽，即可在不改动 DSH 内核与保持 27 个团队工具契约不变的前提下达成单向隔离。
2. **双主题与打包门禁可验证**：在 Node 24 与隔离 Electron Runtime 环境下，`TeamSettingsDialog`、`GroupFormModal` 与 `BotInspector` 在中英文界面、亮暗双主题与 `390px` 窄屏下无横向溢出、无中点分隔符，且打包版本可通过 `AC-1` 至 `AC-9` 端到端验收。

## 证伪方式

1. 若 `node --test "src/**/*.test.js"`（`omnimux-bots`）、`npm test`（`omnimux`）、`verify:dsw-tokens`、`verify-test-standard-declarations.mjs`、`verify-fix-regression-test.mjs`、`bundle-lock.mjs --check`、`workspace-check.mjs --check` 或双语 Golden E2E / 打包验收任一失败，或实测发现隐私目录/Session/记忆泄漏、TOCTOU 放行漂移目标，即证伪当前实现达标。

## 旧标准变更

因 `specs/bots-full-ds-bot-parity.spec.md` 在 `origin/main` 已包含同一测试名在 M2 阶段的旧标准变更声明（`M2 阶段接入` 占位替换），根据 `plugins/scripts/verify-test-standard-declarations.mjs` 的单文件差集口径，在此独立记录 M5 对该用例 M5 占位的正式替换：

- `plugins/plugins/omnimux-bots/src/client/bot-team-ui.e2e.test.js` :: `5-tab BotInspector switches tabs, honors M4/M5/M6 placeholders, protects Main Bot deletion, and deletes via ConfirmModal`
  - 原断言：`assert.match(h.container.textContent, /M5 阶段接入/)`（M1 至 M4 阶段尚未交付 M5 隐私设置控件时的占位文案）。
  - 变更理由：M5 已在 `BotInspector` 的「设置」标签页正式交付隐私隔离控制（启用/关闭隐私模式、重置独立 `sessionId` 及进入团队设置管理 `privateArchives`），移除 `M5 阶段接入` 占位文案，并同步将用例标题更新为 `5-tab BotInspector switches tabs, renders M4/M5 live controls and M6 placeholder, protects Main Bot deletion, and deletes via ConfirmModal`。
  - 新期望证据：保留全部 5 个标签页导航、M2 活跃任务控制面板、M4 `MemoryPanel`、分段第 1/2 段视图、M6 占位断言（`/M6 阶段启用/`）及主 Bot 删除保护与 `ConfirmModal` 删除断言；「设置」标签页新增验证不包含 `'M5 阶段接入'` 且渲染 `/隐私隔离/` 与 `/团队设置/`。

## 回归验证

### strictShell 附着短选项路径提取长度限制与参数分离

- 输入范围：保护区外受控 Shell 命令参数中超过 64 字符的连写短选项簇（例如超过 65 个连续标志后缀 `-f<path>`）以及组合短选项路径形式 `sort -fo/outside/out.txt docs/data.txt`。
- 性质：`extractAttachedOptionPathTails` 不得截断超长短选项簇尾部的路径操作数，且对携带路径参数的短选项标志（如 `-f` / `-o`）应准确提取后置路径并触发越界保护或 TOCTOU 审批。
- 属性用例：`plugins/plugins/omnimux-bots/src/host/privacy.test.js`
- 撤回后失败：暂时恢复 `limit = Math.min(stopIdx, 64)` 并绕过 `firstArgOptIdx` 分离分支后执行 `node --test plugins/plugins/omnimux-bots/src/host/privacy.test.js`，`SM2 iteration 17` 断言 `external attached root option must trigger TOCTOU approval: sort -fo/outside/out.txt docs/data.txt` 失败（实际 `0 !== 1`，位于 `privacy.test.js:4881:12`），`SM2 iteration 18` 抛出 `BotError(forbidden)` 失败（位于 `privacy.test.js:5056:18`）。
- 恢复后通过：恢复 `extractAttachedOptionPathTails` 修复后执行同一命令 `node --test plugins/plugins/omnimux-bots/src/host/privacy.test.js`，全部 `34/34` 用例通过（退出码 0）。

### 团队设置弹窗 privateArchives 实时同步与双击竞态锁

- 输入范围：打开状态的 `TeamSettingsDialog` 组件在外部 props 持续更新 `privateArchives`（含过期拉取响应乱序返回与 `archiving` 归档完成后状态对账），以及确认解除归档按钮在同一渲染帧内连续触发两次点击。
- 性质：外部 props 变更应使过期 `readPrivateArchives` 异步结果失效并同步更新确认态；同步 `inFlightRef` 应在 React 重渲染完成前阻断同一渲染帧内的重复 `releasePrivateArchive` 请求。
- 属性用例：`plugins/plugins/omnimux-bots/src/client/bot-team-ui.e2e.test.js`
- 撤回后失败：暂时撤回 `TeamSettingsDialog.jsx` 的同步签名刷新、序号防护与 `inFlightRef`（`git apply -R` 对提交 `4f067a74`）后执行 `node --test plugins/plugins/omnimux-bots/src/client/bot-team-ui.e2e.test.js`，`M5 TeamSettingsDialog syncs live privateArchives updates while open, ignores stale fetch, and reconciles confirmArchive` 在 `bot-team-ui.e2e.test.js:3298:3` 超时失败（`waitFor timed out after 2000ms`），且 `M5 TeamSettingsDialog synchronous inFlightRef blocks same-frame double click on confirm release` 断言 `2 !== 1` 失败（位于 `bot-team-ui.e2e.test.js:3367:10`）。
- 恢复后通过：恢复 `TeamSettingsDialog.jsx` 修复后执行同一命令 `node --test plugins/plugins/omnimux-bots/src/client/bot-team-ui.e2e.test.js`，全部 `33/33` 用例通过（退出码 0）。

### 隐私切换轮换会话时客户端 navigate 对归档卸载态的误拦截

- 输入范围：Bot 开启隐私模式或编辑轮换 `sessionId` 触发服务端先行归档旧会话 `from`，导致 `sidebar.mounted.getSnapshot()` 暂落为 `undefined` 后再收到新会话 `sessionId` 跳转请求；对比用户主动切换到另一会话 `otherSid` 的非预期抢焦点场景。
- 性质：`mounted` 处于 `undefined`/`null`/空串（旧会话被归档卸载、当前无其他挂载会话）时，`navigate(nextSid, { details: true, from })` 应继续打开 `nextSid`，且不在 `sidebar.mounted.subscribe` 过早消费 `pendingDetails`，待会话及 DockKit 表面挂载完成后由 `BotDetailsAction` 调用 `revealPendingDetails(nextSid)` 并经 `ownSession` 校验后展开 `BotInspector`；仅当 `mounted` 非空且不等于 `from` 时阻止跳转。
- 属性用例：`plugins/plugins/omnimux-bots/src/client/bot-team-ui.e2e.test.js`
- 撤回后失败：暂时撤回 `plugins/plugins/omnimux-bots/src/client/index.js` 的 `navigate`、`revealPendingDetails` 与 `sidebar.mounted.subscribe` 修复后执行 `node --test plugins/plugins/omnimux-bots/src/client/bot-team-ui.e2e.test.js`，新增用例 `M5 navigate preserves session rotation and BotInspector reveal when archiveSession unmounts from -> undefined, while blocking hijack of another mounted session` 断言 `[]` 与 `['s-new']` 严格相等失败（位于 `bot-team-ui.e2e.test.js:3755:10`）。
- 恢复后通过：恢复 `plugins/plugins/omnimux-bots/src/client/index.js` 修复后执行同一命令 `node --test plugins/plugins/omnimux-bots/src/client/bot-team-ui.e2e.test.js`，全部 `34/34` 用例通过（退出码 0）。
