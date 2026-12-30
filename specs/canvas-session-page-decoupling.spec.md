# 创作页与项目文件夹解耦及会话级独立控制

- **Issue**: #1509
- **Scope**: 将「项目 ↔ 文件夹」与「会话 ↔ 创作页」彻底解耦。宿主侧新增 `$DSH_HOME/omnimux/workflow/session-pages.json`（`SessionPageStore`）作为会话创作页绑定唯一真源，项目 `project.json` 的 `activePageId` 退化为未绑定会话的初始默认页；移除跨会话强制弹开画布的 `canvas-presence.js`；修复 `workflow_*`、`workbench_get_active_view`、`workbench_open_tab`、`surface-follow` 与 `events-client` 的跨会话串扰；新增 `workflow_page` 工具（`list` / `current` / `switch` / `create` / `rename`），暴露软占用信息（`otherSessionIds` / `otherSessionCount`）并沿用 `WorkspaceStore` 乐观锁。
- **Out of Scope**: 不修改 `<projectRoot>/.omnimux/project.json` 目录结构或写入会话 ID；不新增跨会话强制独占写锁；不把单会话 `omnimux-workflow:canvas` 改为多 Tab 并存；不拆解画布岛单活 Zustand 渲染引擎为多实例常驻。

## 假设

1. 现有 `project.json`（`schemaVersion: 2`）中的 `activePageId` 只在读取未绑定会话的默认页时使用，保持向后兼容即可，无需迁移或破坏既有项目文件。
2. `omnimux-workflow:canvas` 保持单会话单 Tab，仅在 `visible === true` 时挂载 `<CanvasBridge>`（避免 `keepMounted: true` 后台会话销毁画布岛单活根节点）；切回会话时通过宿主 `SessionPageStore` + 客户端 `workspaceContext` 恢复该会话自己的创作页。
3. DSH 原生 `ui-sidebar-right` 的 `openTab` 始终作用于当前前台会话，后台会话的开画布请求经 `window.__omnimuxWorkbench.queueBackgroundOpen` 排队并在用户切回目标会话时由既有 `flushPendingNativeOpens` 补开，不抢占前台焦点。
4. 跨会话并发编辑同一创作页依靠软占用提示（`otherSessionIds` / `otherSessionCount`）配合 `WorkspaceStore` 既有的乐观版本锁（`version_conflict`）防覆盖，不会引入僵死独占锁。

## 证伪方式

1. 同项目文件夹下两个会话（A 与 B）：会话 A 停在创作页 1，会话 B 切换到创作页 2 或新建创作页 3 后，`project.json` 的 `activePageId` 不得被覆盖为页面 2/3，且切回会话 A 仍显示创作页 1；重启 `SessionPageStore` 后两会话仍各自恢复到页面 1 与页面 2/3。
2. 前台停在会话 A 时，会话 B 在后台通过 `workflow_page`（`switch` / `create`）或 `workbench_open_tab` 操作创作页：不得触发前台会话跳转或把会话 A 的 `<ui_context>` 切换为会话 B 的画布；紧接着会话 B 在视口心跳尚未更新的情况下调用 `workflow_node_add`，必须落到会话 B 新绑定的创作页而非滞后的旧视口或会话 A 的画布。
3. 若 `session-pages.json` 中某会话绑定的页面已被删除，或 Agent 显式传入其他项目的 `workspace_id`，必须拦截越界读写（`outside-project-boundary`）或安全回退至当前项目有效默认页。
4. 若 `createCanvasPresence` 仍在同文件夹的新会话中自动弹开画布，或 `CanvasTab` 在 `visible === false` 时仍然挂载 `<CanvasBridge>`，即证伪隔离设计。

## 验收清单

- [x] 宿主 `SessionPageStore` 完成异步原子落盘、LRU 上限、损坏容错告警与单测覆盖。
- [x] `ProjectStore.addPage` 默认不覆盖 `activePageId`；`routes.ts` / `workspaceRoutes.ts` 按 `sessionId` 隔离切页与新建页，并新增 `GET/PUT /omnimux-workflow/api/sessions/:sessionId/canvas-page`。
- [x] 移除 `canvas-presence.js` 及全仓调用点，同项目新会话不会被强行弹开画布。
- [x] 修复 `workbench_get_active_view`、`workbench_open_tab`、`events-client`、`sidebar-controller` 与 `surface-follow` 的跨会话串扰。
- [x] 新增 `workflow_page` 工具并同步 `agentTools.ts`、`dsh.manifest.json`、`plugins.registry.json`、`domains.js`、`expert-tool-domains.ts`、`plugin-agent-tools-inventory.md` 与预算基线。
- [x] `CanvasTab`、`workspace-context`、`CanvasPageHeader`、`project-navigation`、`ProjectLibraryPage` 与 `newProject` 完成按会话绑定与实时事件同步，且 `CanvasTab` 仅在 `visible === true` 时挂载 `<CanvasBridge>`，并防止陈旧 `tab.meta` / 队列载荷覆写宿主绑定。
- [x] 相关单测、工具契约与预算门禁、静态边界检查、`verify:decision-research`、`verify:silent-catch:diff`、`prepush:check` 及真实浏览器验收通过（亮色主题宿主开关实时截图未测，已由独立 Chromium E2E 与双主题 Token 单测覆盖）。

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：contract
- 决策边界：解决同一项目文件夹下多会话共享 `project.activePageId` 导致互相强制切换创作页，以及工作台/Agent 工具读取全局前台视口造成跨会话串扰的问题；约束为保持 `project.json` schemaVersion 2 不变、保持画布岛单活渲染与单会话单画布 Tab，并支持 Agent 自由列出、切换、新建、重命名创作页。

### 对标 1：OmniMux Clip 会话隔离实现

- 来源：本仓 `omnimux-clip` 与 `specs/clip-session-isolation.spec.md`
- 固定版本：c4f1f916d19b39679ffbc838abb87f87d49c51a1
- 证据引用：`specs/clip-session-isolation.spec.md`、`plugins/plugins/omnimux-clip/src/live/command-broker.js`、`plugins/plugins/omnimux-clip/src/client/live/live-channel.js`
- 证据等级：source-read
- 许可证核验：本仓自有代码（AGPL-3.0），仅复用设计模式与既有宿主公开事件通道，未复制第三方代码或资产
- 借鉴点：按会话隔离 UI 绑定状态，后台会话打开请求仅排队并发送事件、不调用抢焦点的前台导航，在用户切回目标会话时再恢复呈现。
- 不采用及原因：不采用 `omnimux-clip` 的强独占写租约（`EDITOR_LEASE_ACTIVE`）和同会话多工程 Tab（`multiple: true`）。用户已明确选择软占用提示配合乐观版本锁，以及单会话单画布标签页内自由切页，以避免多 Agent 协作时僵死阻塞或界面标签页膨胀。
- 反面样本或已知限制：`omnimux-clip` 的强租约虽然防止同工程并发写入，但在多 Agent 切换查看或协作编辑场景下会触发频繁冲突重试；此外多 Tab 独立 Studio 会增大单会话心智负担。

### 对标 2：DSH 原生 `ui-sidebar-right` 与 Hub `workbenchMailbox`

- 来源：本仓 `omnimux` 工作台中枢与 `@omnimux/client-shared`
- 固定版本：c4f1f916d19b39679ffbc838abb87f87d49c51a1
- 证据引用：`plugins/plugins/omnimux/src/workbench/mailbox.js`、`plugins/packages/client-shared/src/workbench/native-tab-registry.js`、`plugins/plugins/omnimux/src/client/workbench/host-adapter.js`
- 证据等级：source-read
- 许可证核验：本仓自有代码（AGPL-3.0），直接复用既有公开接口 `queueNativeBackgroundOpen` 与 `mailbox.getActiveView(sessionId)`
- 借鉴点：利用 `workbenchMailbox` 已支持的按 `sessionId` 分桶视口查询，以及 `host-adapter.js` 的 `queueNativeBackgroundOpen` / `flushPendingNativeOpens` 机制完成离屏排队与切回重放。
- 不采用及原因：不采用仅靠客户端 `localStorage` 或 `tab.meta` 存储会话当前创作页的做法，因为 Agent 在同一轮连续执行「切换创作页 → 立即添加节点」或后台会话执行工具时，客户端视口心跳尚未到达宿主，只有宿主持久化 `SessionPageStore` 才能消除时序竞态并跨重启保留绑定。
- 反面样本或已知限制：`native-tab-registry.js` 默认 `keepMounted: true`，且 `mailbox.getActiveView()` 省略 `sessionId` 时会返回全局最新视口；若不显式按 `sessionId` 读取并门控 `<CanvasBridge>` 的可见挂载，会导致后台标签页破坏单活画布根或读到前台会话的画布。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（基于现状最小改动，仅修前端 `tab.meta` 并保留 `project.activePageId`） | 改动范围小，不新增宿主存储 | 多会话写入与后台 Agent 仍相互覆盖，切页→加节点存在视口心跳竞态，重启后丢失归属 | 会话 B 在后台调用 `workflow_page switch` 后立刻调用 `workflow_node_add` 时，视口未刷新会误写入旧页或前台会话 A 的页面 | 放弃 |
| 方案 B（宿主 `SessionPageStore` 真源 + 工作台跨会话修复 + `workflow_page` 工具 + 移除 `canvas-presence`） | 彻底解耦文件夹与会话创作页；前台后台并发互不干扰；重启保留；符合用户软占用与单画布 Tab 要求 | 需联动修改 `omnimux-workflow`、`omnimux`、`omnimux-market` 与工具注册表/契约清单 | 若 `session-pages.json` 中绑定的页面被删或会话切到其他项目，须由边界守卫拦截并安全回退至项目默认页 | 采用 |
| 方案 C（单会话多画布 Tab + 跨会话强制独占写锁） | 单会话可并排对比多页，强锁杜绝并发 409 | 违背画布岛单活根约束，易发生锁残留阻塞协作，且与用户拍板选项不符 | 会话 A 异常挂起或未关闭画布时，会话 B 的 Agent 无法协助修改同一创作页 | 放弃 |

### 证伪条件与最小验证

- 推翻条件：同项目会话 B 切页/新建页后会话 A 画面被切走或 `project.json` 的 `activePageId` 变更；后台 Agent 切页触发前台导航跳转；或后台会话切页后紧接着 `workflow_node_add` 写错页面。
- 最小实验：先通过 `SessionPageStore.test.mjs`、`agentPageTools.test.mjs` 及 Hub 工作台单测验证多会话并发与陈旧视口下的双向断言，再在隔离工作树真实浏览器中打开同项目双会话验证切页、新建页与后台事件同步。
- 原创与许可证声明：全部改动为本仓原创实现，仅复用仓内既有 `host-kit`、`workbenchMailbox` 与 `host-adapter` 机制，未复制第三方源码或视觉资产。

## 旧标准变更

- `plugins/plugins/omnimux-workflow/src/projects/projects.test.mjs` :: `T01: ProjectStore 数据一致性与读时自愈机制 (repairProjectRecord)`
  - 原断言：`assert.equal(afterAdd.activePageId, newAddedPage.id, 'activePageId 设置为新页面')`
  - 变更理由：解耦后新增创作页默认不得覆写项目共享的 `activePageId`（以免把同文件夹下的其他会话强制切到新页），仅在显式传 `activate: true` 或原 `activePageId` 失效时才更新。
  - 新期望证据：默认 `addPage` 保持 `activePageId === 'page-3'`，显式 `{ activate: true }` 时更新为新页面 id。
- `plugins/plugins/omnimux-workflow/src/projects/workspaceProjectBinding.test.mjs` :: `A2：同目录第二个画布 → 第二个创作页且激活页跟随`
  - 原断言：`assert.equal(second.activePageId, second.pages[1].id)`
  - 变更理由：同上，自动补登记第二个画布页时不再覆写项目共享 `activePageId`。
  - 新期望证据：`second.activePageId === second.pages[0].id` 且两页均保留。
- `plugins/plugins/omnimux-workflow/src/workflow/agent-tools.test.mjs` :: `agent seats register the thirteen tools + workflow:ops prompt section`
  - 原断言：注册工具数为 13 且提示词断言包含旧 `ui_context` 描述。
  - 变更理由：新增 `workflow_page` 工具并更新 `workflow:ops` 提示词说明会话级创作页隔离。
  - 新期望证据：注册工具数为 14（含 `workflow_page`），与 `dsh.manifest.json` 完全一致。
- `plugins/plugins/omnimux-workflow/src/workflow/agent-tools.test.mjs` :: `pinned schemas: workflow_* tool names and parameter contracts remain equal`
  - 原断言：`workflow_*` 为 11 个且不含 `workflow_page`。
  - 变更理由：新增 `workflow_page` 工具以支持每会话独立列举、切换、创建与重命名创作页。
  - 新期望证据：`workflow_*` 为 12 个（含 `workflow_page`），所有既有参数契约保持不变。
- `plugins/plugins/omnimux-workflow/src/client/better-sidebar-inject.test.mjs` :: `inject 回调注册的标签与全局绑定随注入生命周期释放，而不是等根插件卸载`
  - 原断言：`injectionEffects.length === 5`（备注包含 `canvas presence`）。
  - 变更理由：移除跨会话强制打开画布的 `canvas-presence.js`，替换为 `mountSessionPageEventBridge`。
  - 新期望证据：`injectionEffects.length === 5`（绑定、会话页事件桥与三个标签页注册）。
- `plugins/plugins/omnimux-workflow/src/client/projects/canvasTab-session.test.mjs` :: `源码契约：无 targetWorkspaceId 不渲染 CanvasBridge`
  - 原断言：`assert.match(src, /targetWorkspaceId && !isLoading \?/)`（无 `visible` 门控）。
  - 变更理由：画布岛是单活根节点，`keepMounted: true` 后台会话 Tab 必须在 `visible === false` 时卸载 `<CanvasBridge>`，避免销毁前台根节点。
  - 新期望证据：`assert.match(src, /visible && targetWorkspaceId && !isLoading \?/)`。
- `plugins/plugins/omnimux-workflow/src/client/projects/canvasTabRouting.test.mjs` :: `AC-08: CanvasTab 目标由上下文项目 activePage/pageId 解析`
  - 原断言：`const activePage = project ? resolveWorkspaceContextPage(project, pageId) : null`。
  - 变更理由：`CanvasTab` 优先采用宿主 `SessionPageStore` 返回的会话绑定页，其次才参考本会话 `tab.meta` 与项目默认页。
  - 新期望证据：断言 `hostSessionBound ? contextForThisSession.activePage : null` 并保留 `resolveWorkspaceContextPage(project, pageId)` 与 `targetWorkspaceId` 检查。
- `plugins/plugins/omnimux-workflow/tests/e2e/canvas-session-isolation.e2e.test.mjs` :: `E2E 契约: CanvasTab 事件监听器严格按 sessionId 隔离防御`
  - 原断言：校验旧版 `omnimux:active-canvas-changed` 窗口广播与 `eventSessionId` 监听器。
  - 变更理由：全局 `omnimux:active-canvas-changed` 广播已废弃，改为宿主 `omnimux:workflow:session-page-changed` 事件桥与 `SessionPageStore` 真源。
  - 新期望证据：校验 `contextForThisSession`、`readMetaCanvasHint` 及 `visible && targetWorkspaceId && !isLoading` 门控。
- `plugins/plugins/omnimux-workflow/tests/e2e/canvas-session-isolation.e2e.test.mjs` :: `E2E 契约: ProjectLibraryPage 应用编辑/打开流程中拔除未就绪的提前广播`
  - 原断言：校验旧版 `canvasPresence` 广播移除逻辑。
  - 变更理由：跨会话 `canvas-presence.js` 文件已彻底删除，`ProjectLibraryPage` 不再依赖全局广播。
  - 新期望证据：断言 `ProjectLibraryPage.jsx` 零 `canvasPresence` 与零 `omnimux:active-canvas-changed` 残留。
- `plugins/plugins/omnimux-workflow/tests/e2e/canvas-session-isolation.e2e.test.mjs` :: `E2E 契约: projectCanvas 严格联动 scopedCanvasWorkspaceId 与 sessionId`
  - 原断言：校验旧版 `scopedCanvasWorkspaceId` 联动正则。
  - 变更理由：改为宿主 `SessionPageStore` 绑定与前后台隔离的 `queueBackgroundOpen` 事件桥。
  - 新期望证据：校验 `queueBackgroundOpen` 与 `omnimux:workflow:session-page-changed` 前后台隔离逻辑。
- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/CanvasPageHeader.test.mjs` :: `supports selecting and activating existing pages`
  - 原断言：`assert.match(source, /setActiveProjectPage\(workspaceId,\s*page\.id\)/)`。
  - 变更理由：切换创作页必须透传 `sessionId`，以仅更新当前会话绑定而不改动项目共享默认页。
  - 新期望证据：`assert.match(source, /setActiveProjectPage\(workspaceId,\s*page\.id,\s*sessionId\)/)`。
- `plugins/plugins/omnimux-workflow/src/client/projects/canvasTab-session.test.mjs` :: `源码契约：注册 Context Contributor 携带目标 canvas workspaceId`
  - 原断言：`assert.match(src, /extra:\s*\{\s*workspaceId:\s*targetWorkspaceId[,\s}]/)`。
  - 变更理由：`CanvasTab` 在 `mediaReturn.workspaceId` 存在时以 `liveWorkspaceId = mediaReturn.workspaceId || targetWorkspaceId` 上报当前可见画布工作区。
  - 新期望证据：断言 `const liveWorkspaceId = mediaReturn.workspaceId || targetWorkspaceId` 与 `extra:\s*\{\s*workspaceId:\s*liveWorkspaceId[,\s}]`。
- `plugins/plugins/omnimux-workflow/src/projects/projects.test.mjs` :: `T02: POST /pages 物理工作区自动创建与 session-binding 修正`
  - 原断言：`assert.equal(addPageRes.body.project.activePageId, addPageRes.body.page.id)`。
  - 变更理由：解耦后 `POST /projects/:id/pages` 默认不覆写项目级 `activePageId`；传入 `sessionId` 时仅写入 `SessionPageStore`。
  - 新期望证据：断言 `addPageRes.body.project.activePageId === createProjectRes.body.project.activePageId`，并补充带 `sessionId` 创建仅绑定目标会话的断言。
- `plugins/plugins/omnimux-workflow/src/client/projects/projectLibraryPage.apps.test.mjs` :: `API_STUB` 测试桩导出
  - 原断言：未导出 `findProjectByRoot` 与 `setSessionCanvasPage`。
  - 变更理由：`project-navigation.js` 切换创作页改为调用 `findProjectByRoot` 与 `setSessionCanvasPage`，不再通过全局 `updateProjectPage({ active: true })` 污染其他会话。
  - 新期望证据：`API_STUB` 补齐两项 stub 导出，既有「项目」页 AI 应用与导航 DOM 用例全部通过。

## 回归验证

### 陈旧标签页元数据与后台队列覆写宿主会话绑定

- 输入范围：后台会话依次触发 `openCanvas: true`（页 2）与 `openCanvas: false`（页 3）后切回该会话，以及已绑定会话在 `tab.navigation.revision` 未递增的情况下重挂载 `CanvasTab`。
- 性质：重挂载或延迟打开携带的旧 `tab.meta` 不得覆写宿主 `SessionPageStore` 中已有的会话绑定；后台已排队的开画布请求收到新的 `openCanvas: false` 切页事件时必须刷新排队载荷为最新页面。
- 原回归：`plugins/plugins/omnimux-workflow/tests/e2e/canvas-session-isolation.e2e.test.mjs`
- 覆盖边界：原回归校验 `CanvasTab` 的 `sessionPageSource === 'session' && !navAdvancedWhileMounted` 守卫与 `mountSessionPageEventBridge` 的 `queuedBackgroundSessions` 刷新逻辑；真实 `ui-sidebar-right` `flushPendingNativeOpens` 与重挂载时序依赖完整宿主生命周期，未在无头单测中直接重放，已另经隔离运行态双会话实测确认后台切页与前台事件桥隔离生效。

### 非法会话标识绑定与重命名跨界校验

- 输入范围：`workflow_page` 在 `sessionId = 'default'` 下调用 `switch` / `create`，以及在 `rename` 时同时传入本项目 `page_id` 与外部项目 `workspace_id`。
- 性质：非法 `sessionId` 的 `switch` 返回 `session-required` 且 `create` 不写入脏绑定；`rename` 检测到 `page_id` 与 `workspace_id` 不匹配时返回 `outside-project-boundary` 且不改动页面标题。
- 属性用例：`plugins/plugins/omnimux-workflow/src/workflow/agent/agentPageTools.test.mjs`
- 撤回后失败：撤回 `agentPageTools.ts` 中的 `isValidSessionBindingId` 与 `rename` 的 `workspaceIdArg` 交叉校验后运行 `node scripts/build-host.mjs && node --test src/workflow/agent/agentPageTools.test.mjs`，退出码为 1，`workflow_page create, rename, and workflow_create bind only the calling session and guard boundaries` 在 `agentPageTools.test.mjs:181` 断言失败（`renameMismatch.error` 实际 `undefined`，期望 `'outside-project-boundary'`）。
- 恢复后通过：恢复 `agentPageTools.ts` 并执行同一构建与测试命令，退出码为 0，3/3 用例全部通过；兄弟路径 `workflow_create` 已同步接入 `isValidSessionBindingId` 守卫。
