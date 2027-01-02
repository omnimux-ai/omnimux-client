# 按会话隔离原生标签覆盖层存储（#1881）

## 假设

DSH `ui-sidebar-right` 按会话从 `0` 递增铸造 `tab.id`（`tab1`、`tab2`……），且切走会话时不中止后台会话标签的 `AbortSignal`。OmniMux 的 `nativeTabOverlayStore` 此前为跨会话全局单例且仅以裸 `tabId` 为键，导致旧会话打开「项目」（`omnimux-workflow:library`，`tab1`，`revision: 1`）后，新建项目会话打开「创作画布」（`omnimux-workflow:canvas`，同样分配 `tab1`，`revision: 1`）时被静默丢弃 `syncFromNavigation`，并从全局覆盖层继承「项目」标题（及潜在的 `meta` 泄漏与信号中止误删）；随后新会话再打开「项目」（`tab2`）即在顶栏并排显示两个同名「项目」页签。

将 `createNativeTabOverlayStore` 的存储键、元数据版本号与信号绑定改为 `s:${JSON.stringify([sessionId, tabId])}`（无 `sessionId` 时退回 `g:${tabId}`），由 `NavSyncSentinel`、`NativeTabBodyBridge` 与 `NativeTabTitleBridge` 透传宿主 `scope: 'session'` 提供的 `props.sessionId`，并在 `window.__omnimuxWorkbench` 包装层缺省回落到 `currentSessionId()`、在 `omnimux` 与 `omnimux-workflow` 调用点显式传入 `sessionId`，即可在不改动宿主与既有页签命名的前提下根除跨会话串标与串写。

## 证伪方式

1. 在 `createNativeTabOverlayStore` 与真实 `registerNativeWorkbenchTab` 桥组件中同时注册 `sess-1` 的 `tab1`（「项目」，`revision: 1`）与 `sess-2` 的 `tab1`（「创作画布」，`revision: 1`），校验标题、版本号、`meta` 及 `AbortSignal` 回收互不干扰。
2. 在 `window.__omnimuxWorkbench` 包装层与 `getUiContext()` 中校验显式与缺省 `sessionId` 均严格限定于各自会话桶。
3. 使用 `ego-browser` 独立任务空间渲染真实 `registerNativeWorkbenchTab` + `omnimux-workflow` 词典，复现 S1/S2 同编号 `tab1` 与 S1 中止场景并核查亮暗双主题与 `390px` 窄屏。

## 回归验证

### 跨会话同编号标签覆盖层隔离

- 输入范围：`sess-1` 与 `sess-2` 均持有 `tab1`（初始 `navigation.revision = 1`，标题分别为「项目」与「创作画布」，含不同 `meta`），覆盖前台与 `visible: false` 后台页签、`meta` 局部更新、以及中止 `sess-1` `tab1` 的 `AbortSignal`。
- 性质：两会话同编号 `tab1` 的标题、导航版本号、`meta`、`metaRevision` 与中止态完全隔离；`sess-2` 同步 `revision: 1` 不被 `sess-1` 丢弃；中止 `sess-1` `tab1` 仅清除并拉黑 `sess-1`，不得删除或阻断 `sess-2`。
- 属性用例：`plugins/packages/client-shared/test/native-tab-registry.test.mjs`
- 撤回后失败：在内存暂存后临时将 `plugins/packages/client-shared/src/workbench/native-tab-registry.js` 的 `overlayKey` 改回 `return \`g:${tabId}\``，运行 `node --test plugins/packages/client-shared/test/native-tab-registry.test.mjs`，退出码 `1`，`Issue #1881: overlay store isolates identical tabIds across sessions for title, revision, meta, and abort` 断言 `syncFromNavigation('tab1', ..., 'sess-2')` 实际返回 `false` 而预期 `true`。
- 恢复后通过：恢复源码后重跑同一命令，退出码 `0`（`tests 8 / pass 8 / fail 0`）。

### 工作台包装层会话作用域与缺省回落

- 输入范围：通过 `window.__omnimuxWorkbench` 在 `s-1` 与 `s-2` 同时挂载 `tab1`（及 `s-2` 的 `tab2`），切到 `s-2` 后调用未传 `sessionId` 的 `updateTab('tab1', { meta: { activeOnly: true } })`，再读取 `getUiContext()` 并中止 `s-1` `tab1`。
- 性质：缺省 `sessionId` 仅作用于 `currentSessionId()`（`s-2`）而不污染 `s-1`；`getUiContext()` 返回 `['创作画布', '项目']`；中止 `s-1` `tab1` 后 `s-2` `tab1` 标题仍为「创作画布」。
- 属性用例：`plugins/plugins/omnimux/src/client/workbench/native-dual-stack.test.js`
- 撤回后失败：在内存暂存后临时将 `plugins/plugins/omnimux/src/client/workbench.js` 的 `resolveOverlaySession` 改回 `return ''`，运行 `node --test plugins/plugins/omnimux/src/client/workbench/native-dual-stack.test.js`，退出码 `1`，`Issue #1881: scopes __omnimuxWorkbench overlay APIs by sessionId and defaults omitted sessionId to currentSessionId` 断言实际 `false` 而预期 `true`。
- 恢复后通过：恢复源码后重跑同一命令，退出码 `0`（`tests 12 / pass 12 / fail 0`）。
