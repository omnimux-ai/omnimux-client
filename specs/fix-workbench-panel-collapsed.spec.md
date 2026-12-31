# 修复 `workbench_open_tab` 误报 `panel-collapsed` 与缺少可行动提示

## 决策依据与豁免

- 决策级别：L1（局部缺陷修复，不改变公共接口、设置项或依赖）。
- 豁免原因：沿用既有工作台多窗口存活判定（`mailbox.hasOpenPanel`）、`no-workbench` 视口语义与 `tabSwitchQuotaNotice` 可读说明模板；完整保留真实右栏收起时的防打扰守卫。

## 假设

1. 隐藏或收起的兄弟窗口上报 `panelOpen: false` 会覆盖 `mailbox` 的单会话视口缓存，而 `workbench_open_tab` 此前仅在社媒增长复盘路径调用 `mailbox.hasOpenPanel`，导致 `omnimux-inspiration:library` 与 `omnimux-workflow:canvas` 等页签在仍有前台展开窗口时被立即误拒为 `panel-collapsed`。
2. `workbench_open_tab` 在宿主侧直接读取 `surface.panelOpen === false` 时未判断视口是否已过期（`stale`），也未区分「右栏已展开但尚无活动页签」（`context.js` 此前将 `expanded && !activeTab` 一律标为 `panel-collapsed`，使 `no-workbench` 分支不可达）。
3. 宿主或客户端返回 `panel-collapsed` / `window-hidden` 时缺少 `retryable: false` 与中文 `message`，模型无法按工作台提示词原样转述给用户并避免无效重试。

## 修复范围

- `plugins/plugins/omnimux/src/workbench/tools.js`：将 `hasOpenPanel` 扩展至全部页签；忽略 `stale` 与 `reason === 'no-workbench'` 的宿主侧早退拦截；为 `panel-collapsed` 与 `window-hidden` 补充 `retryable: false` 与可读中文 `message`（`panelCollapsedNotice` / `windowHiddenNotice`）。
- `plugins/plugins/omnimux/src/workbench/mailbox.js`：`hasOpenPanel` 同时识别 `reason === 'no-workbench'` 的已展开空右栏窗口；多窗口或显式 `preferForeground` 请求等待前台确认，避免隐藏/收起兄弟窗口的 `background: true` 回执抢先结束请求；发往客户端前剥离内部 `preferForeground` 字段，返回前剥离内部 `background` 字段；`clearPending` 同步取消 `preferForeground` 等待器。
- `plugins/plugins/omnimux/src/client/events-client.js`：非增长复盘的显式请求同样跳过隐藏窗口（`window-hidden`）与已收起窗口（`panel-collapsed`）并附 `background: true`，同时放行 `reason === 'no-workbench'` 的已展开空右栏；文档隐藏心跳将 `reason` 归一化为 `'panel-collapsed'`；异步等待期间动态读取 `document.visibilityState`。
- `plugins/plugins/omnimux/src/client/workbench/context.js`：保留无活动页签时 `panelOpen: false` 契约，但仅在 `!expanded` 时输出 `reason: 'panel-collapsed'`，`expanded && !activeTab` 输出 `reason: 'no-workbench'`。

## 回归验证

### 多窗口隐藏兄弟覆盖、过期视口与空展开右栏误拒

- 输入范围：同会话双窗口（隐藏窗口上报 `panelOpen: false` 覆盖缓存、可见窗口保持展开），依次调用 `omnimux-inspiration:library`（`view: { tab }`）与 `omnimux-workflow:canvas`（`view: { workspaceId }`、`highlightIds`）；关闭唯一展开窗口后再次调用；另覆盖 `reason: 'no-workbench'` 的已展开空右栏与 `capturedAt` 超过 3 秒的过期 `panelOpen: false` 视口。
- 性质：存在存活展开窗口、视口已过期或右栏已展开无页签时不得在宿主侧误拒为 `panel-collapsed`，且隐藏兄弟先到的 `window-hidden` 回执不得阻断可见窗口成功打开；唯一展开窗口关闭后保留防打扰守卫并返回 `retryable: false` 与中文说明。
- 属性用例：`plugins/plugins/omnimux/src/workbench/tools.test.js`
- 撤回后失败：运行 `node --test plugins/plugins/omnimux/src/workbench/tools.test.js`，首条 `omnimux-inspiration:library` 调用在宿主侧返回 `applied: false`（`false !== true`）。
- 恢复后通过：同一命令与输入全部通过（退出码为 0），双窗口成功返回 `opened`，关窗后返回 `panel-collapsed` 且含 `retryable: false` 与「创作画布」引导文案。

### 客户端返回收起或隐藏回执缺少可行动说明

- 输入范围：模拟客户端回执 `{ ok: true, applied: false, code: 'panel-collapsed' }` 与 `{ ok: true, applied: false, code: 'window-hidden' }`（均无 `message`）。
- 性质：`workbench_open_tab` 返回体必须附带 `retryable: false` 与包含目标页签中文名的可行动 `message`。
- 属性用例：`plugins/plugins/omnimux/src/workbench/tools.test.js`
- 撤回后失败：运行 `node --test plugins/plugins/omnimux/src/workbench/tools.test.js`，`collapsed.retryable` 为 `undefined`（`undefined !== false`）。
- 恢复后通过：同一命令与输入全部通过，两条回执均含 `retryable: false` 与对应中文提示。

### 多窗口非复盘显式请求被隐藏兄弟回执抢先结束

- 输入范围：双存活窗口连接同一 `HubEventBus`；先投递 `window-hidden`（`background: true`）再投递 `opened`；另覆盖仅收到 `background: true` 回执直至超时的回退路径。
- 性质：前台 `opened` 确认必须优先于早到的 `background: true` 回执并剥离内部 `background` 字段；超时无前台确认时保留回退结果且不泄漏 `background`。
- 属性用例：`plugins/plugins/omnimux/src/workbench/mailbox.test.js`
- 撤回后失败：运行 `node --test plugins/plugins/omnimux/src/workbench/mailbox.test.js`，`winner.applied` 为 `false`（`false !== true`）。
- 恢复后通过：同一命令与输入全部通过，胜出结果返回 `applied: true, code: 'opened'` 且不含 `background`。

### 客户端非复盘显式请求未跳过隐藏/收起窗口且隐藏心跳未归一化原因

- 输入范围：`document.visibilityState === 'hidden'` 收到 `omnimux-workflow:canvas` 显式 RPC；可见窗口 `panelOpen: false, reason: 'panel-collapsed'` 收到 `omnimux-inspiration:library` 显式 RPC；可见窗口 `panelOpen: false, reason: 'no-workbench'` 收到 `omnimux-workflow:canvas` 显式 RPC；隐藏态推送 `reason: 'no-workbench'` 心跳。
- 性质：隐藏与真实收起窗口不得调用 `wb.open()` 并返回带 `background: true` 的 `window-hidden` / `panel-collapsed`；已展开空右栏正常打开；隐藏心跳必须将 `reason` 归一化为 `'panel-collapsed'`。
- 属性用例：`plugins/plugins/omnimux/src/client/events-client.test.js`
- 撤回后失败：运行 `node --test plugins/plugins/omnimux/src/client/events-client.test.js`，隐藏窗口仍调用了 `wb.open()`（`opens.length` 为 `1 !== 0`）。
- 恢复后通过：同一命令与输入全部通过，退出码为 0。

### 已展开空右栏被误标为 `panel-collapsed`

- 输入范围：原生 `sidebarRight.isExpanded()` 返回 `true` 且 `active()` 返回 `null`。
- 性质：保持 `panelOpen: false`（无活动页签不注入视图）的同时，`reason` 必须报告 `'no-workbench'` 而非 `'panel-collapsed'`。
- 属性用例：`plugins/plugins/omnimux/src/client/workbench-context.test.js`
- 撤回后失败：运行 `node --test plugins/plugins/omnimux/src/client/workbench-context.test.js`，返回 `'panel-collapsed'`（期望 `'no-workbench'`）。
- 恢复后通过：同一命令与输入全部通过，退出码为 0。

## 边界说明与未变更契约

- 单窗口且用户真实收起右栏（`isExpanded() === false`、视口新鲜）时，保留既有防打扰守卫（`applied: false, code: 'panel-collapsed'`，与 `tools.test.js` 原用例及 `audit-p1-active-paths.spec.md` 一致）。
- 未修改 `tool-error-log.js` 与 `task-anchor.js` 的错误分类口径：若产品决定单窗口真实收起态的显式 `workbench_open_tab` 应改为自动展开右栏，或将预期防打扰拒绝排除出软异常统计，需单独拍板后再改。
