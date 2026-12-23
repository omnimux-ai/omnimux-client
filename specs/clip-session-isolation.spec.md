# Clip 会话级隔离、画布态归属与后台静默打开

- **Issue**: #1128
- **Scope**: Phase 1（独立 Studio 与画布联动按会话隔离、同会话多工程 Tab、工程归属 `ownerSessionId`、`EDITOR_LEASE_ACTIVE` 冲突保护）+ Phase 2（后台会话 `clip_open` 静默排队与重连补偿）。
- **Out of Scope**: Phase 3 后台无头 `clip_snapshot`/`clip_export` 渲染池（涉及仓内 OpenReel 厂商契约审查，另案推进）。

## 问题与对标研究依据

用户反馈在多个会话之间切换时，「视频剪辑」面板始终显示同一个项目，无法支撑多 Agent 同时处理多项目。

源码核查定位到四层原因：
1. **画布联动模式共享全局单例**：`stage-store.js` 使用全局唯一 `activeSession`，`ClipStage.jsx` 仅按 `workspaceId` 查找 `[data-omnimux-canvas-tab]`；同一工作区下多个会话共享同一 `workspaceId`，会话 A 打开节点剪辑器后切到会话 B 会把同一剪辑器 Portal 到会话 B。
2. **独立 Studio 会话透传断层与单 Tab 限制**：宿主 `dsh-better-sidebar` 通过 `scope.sessionId` 传入会话，但 `OpenReelStudioTab.jsx` 读取顶层 `sessionId`（恒为 `undefined`）；注册 `omnimux-clip:studio` 时设了 `single: true`；独立工程无 `ownerSessionId`；受管模式仍启用了 OpenReel 全局 `openreel-autosave` 恢复弹窗。
3. **后台 `clip_open` 无法静默挂载**：`command-broker.open` 在目标会话不在前台时直接报 `EDITOR_OFFLINE`，且前端 `wb.open({ sessionId })` 会切换用户当前会话、抢占焦点。
4. **跨会话并发写缺乏显式租约冲突码**：其他会话持有活 Lease 时，无头写入路径无法向调用方明确报告 `EDITOR_LEASE_ACTIVE`。

对标依据：
- **`nexu-io/openmotion`**（`docs/project-workspace.md`、`docs/session-architecture.md`、`docs/shared-editor.md`）：会话为父级，视频工程为下属产物（1:N）；每个会话维护独立 Tab 列表并拒绝挂载他会话产物；后台 MCP 连接按 `projectId` 各自绑定且不抢前台焦点；跨会话预览排队等待切回。
- **MCP Apps (SEP-1865)**：`inline` / `aux_pane`（按会话隔离）/ `global` 三层分离，业务实体数据按 ID 存服务端。
- **DSH `ui-sidebar-right`**（`app/deepseek-harness/docs/subsystems/sidebar-right.zh.md`）：右侧停靠面天然按会话隔离，支持 `multiple: true` 与 `dedupeKey` 多 Tab，以及 `dsh-better-sidebar` 的离屏会话队列重放。

## 目标契约与架构

1. **后端工程归属与列表作用域**
   - 独立工程 JSON Envelope 新增可选字段 `ownerSessionId?: string`（与画布 `binding` 互斥，长度 1..160，不得为 `'default'`）；历史工程无此字段保持可读可开，不在读取时强制迁移。
   - `clip_create` 自动将可信 `sessionId` 记为 `ownerSessionId`；HTTP `PUT /projects/:id` 首次写入独立工程时校验或默认绑定当前鉴权窗口的 `viewport.sessionId`。
   - `clip_list` 新增可选参数 `scope: 'session' | 'all'`（有可信 `sessionId` 时默认 `'session'`，无 `sessionId` 时默认 `'all'`），返回 `{ count, scope, otherProjectsCount, projects, unavailableProjects, unavailableCount }`；每行包含可选 `ownerSessionId` 与 `ownedByCurrentSession`。`GET /projects` 支持 `?scope=session|all&limit=N`（缺省 `'all'` 兼容现有调用方）。
   - `clip_edit` 在选路阶段检查 `broker.getLiveLeaseSession(projectId)`：若其他会话持有活 Lease，抛出 `EDITOR_LEASE_ACTIVE`（HTTP 409，附 `{ heldByOtherSession: true }`）。

2. **独立 Studio 会话隔离与同会话多 Tab**
   - `OpenReelStudioTab.jsx` 读取 `scope?.sessionId ?? propSessionId`，传给 `useEditorSeat` 并在校验 `tab.meta.clip` 时阻断跨会话元数据。
   - `omnimux-clip:studio` 注册移除 `single: true`，改为 `multiple: true` + `dedupeKey`（按 `clip:<projectId>` 去重）+ `createTab`。
   - `persistence.js` 将 `(sessionId, tabInstanceId) -> projectId` 持久化到 `localStorage['omnimux-clip:studio-tabs:v1']`（LRU 最多 200 会话，兼容读取旧 `sessionStorage`）。
   - 受管模式（`managed === true`）禁用 OpenReel 全局 `openreel-autosave` 的 `useProjectRecovery`。
   - 顶栏提供非模态工程切换下拉（`本会话` / `全部` 范围切换 + 新建工程），欢迎/空态提供新建表单与已有工程快捷打开列表，遵循 `Show, Don't Tell` 与短文案契约（筛选首项固定为 `全部`，零中点分隔符）。

3. **画布节点剪辑器按会话隔离**
   - `CanvasTab.jsx` 根容器新增 `data-canvas-session-id={sessionId || ''}` 并把 `sessionId` 透传给 `CanvasBridge` -> `canvas/App.tsx` -> `openCanvasClipNode`。
   - `OMNIMUX_CLIP_OPEN` / `OMNIMUX_CLIP_CLOSE` 支持可选 `sessionId` 字段（保持旧夹具兼容）。
   - `findCanvasHost(root, workspaceId, sessionId)` 在提供 `sessionId` 且元素声明 `data-canvas-session-id` 时严格要求匹配。
   - `stage-store.js` 内部改用 `Map<sessionId, CanvasClipSession>` 分桶存储，保留无工作台/无 `sessionId` 测试的 `'__default__'` 兜底桶；导出回调 `pendingExports` 按会话作用域隔离。
   - `ClipStage.jsx` 订阅 `__omnimuxWorkbench` 实时 `currentSessionId`，所有可见性与动作判定（`open`、`visible`、`useEditorSeat`、`useCanvasIngestion`、`closeCanvas`）严格绑定当前 `activeSession` 与 `stage.getSnapshot(currentSessionId)`，仅保留 `lastSession` ref 用于维持已卸载/隐藏状态下的 Portal 引用（`display: none`、`data-visible="false"`）避免反复卸载 `OpenReelApp`，确保切到同工作区会话 B 时 B 回到干净画布态、切回 A 恢复节点剪辑器。
   - `videoComposition.tsx` 在显示 `editing` 状态徽章前核对当前会话的 `__omnimuxClipStageStore.getSessionSnapshot()`，避免共享图状态让会话 B 显示虚假的「编辑中」。

4. **后台会话静默 `clip_open`**
   - `clip_open` 新增可选 `presentation: 'foreground' | 'background'`（默认 `'foreground'`）。
   - 当目标会话当前无前台活跃窗口（但有其他在线窗口）或显式指定 `'background'` 时，`command-broker` 将请求登记到 `pendingOpens`（key 为 `${sessionId}:${projectId}`，TTL 30 分钟），广播 `omnimux:clip:open-queued`，并立即返回 `{ status: 'queued', visible: false, requestId, sessionId, projectId, mode, revision?, binding? }`。
   - 客户端收到 `omnimux:clip:open-queued` 后严禁调用抢焦点的 `wb.open`：独立模式写入 `localStorage` 映射并调用 `betterSidebar.openTab(..., { sessionId, reveal: false })`（`reveal: false` 避免抢占焦点）；画布模式写入 `stage-store` 对应会话桶（`queued: true`）。
   - 窗口注册 viewport 时通过 `POST /live/consume-pending-opens` 拉取并消费当前会话的待打开记录，防止刷新/重启丢失。

## 假设

- `dsh-better-sidebar` 的 `registerTab` 已支持 `multiple: true`、`dedupeKey`、`createTab`，以及 `openTab(seed, { sessionId })` 在目标会话未挂载时排队并在切回时重放（源码 `src/client/service.ts` 与 `src/client/native/surface.ts` 已核实）。
- 继续沿用 `editor-session.js` 的单活 OpenReel 引擎 + `freeze -> syncBeforeRelease -> release lease -> load` 安全交接模型，无需拆分多份 WebGPU 引擎即可实现会话级 UI 隔离与安全切换。
- `ownerSessionId` 与 `binding` 互斥，且存量无 `ownerSessionId` 工程可通过 `scope: 'all'` 或显式 `projectId` 继续读写。

## 证伪方式

- 若 `dsh-better-sidebar` 在实际运行时忽略 `multiple: true` 或跨会话重放队列时丢失 `meta.clip`，则 `localStorage` 的 `(sessionId, projectId)` 兜底与 `POST /live/consume-pending-opens` 必须被单测与真实浏览器 E2E 测出并触发重新设计。
- 构造同工作区会话 A / B 测试夹具：会话 A 打开画布节点 N 后切到会话 B，若 `stage.getSessionSnapshot('sess-b') !== null`、B 的 DOM 出现 ClipStage Portal、或节点 N 在 B 仍显示 `editing`，即证伪隔离逻辑。
- 构造无 `sessionId` 的旧工程与带 `ownerSessionId: 'sess-a'` 的新工程：若 `clip_list` 在 `sess-b` 默认返回 `sess-a` 的工程、或在 `scope: 'all'` 漏掉无归属历史工程、或 `clip_edit` 在 `sess-a` 持活 Lease 时未返回 `EDITOR_LEASE_ACTIVE`，即证伪后端契约。
- 构造后台 `clip_open` 夹具：前台停在 `sess-a` 时对 `sess-b` 调用 `clip_open`，若 `wb.open` 被调用、返回值不是 `{ status: 'queued', visible: false }`、或切到 `sess-b` 未能恢复目标工程，即证伪静默打开逻辑。
- 在真实 Chromium 浏览器 E2E 中覆盖亮/暗主题、打开态项目切换浮层与窄屏（`390px`），验证无透明浮层、无横向溢出、无控制台错误。

## 验收清单

- [x] #1128 隔离工作树内完成全部 Phase 1 + Phase 2 代码与文档同步
- [x] 前端高保真 HTML 演示在真实浏览器检查（亮/暗主题、打开态下拉、窄屏）
- [x] `omnimux-clip` 与 `omnimux-workflow` 单测、类型检查与 `build:all` 全绿
- [x] `session-isolation.e2e.test.js` 通过（构建产物与 CSS 契约校验；交互态另有 HTML 演示与 React/JSDOM 会话切换用例验证）
- [x] `test:agent-tools`、`verify:stages`、`verify-anti-slop`、`verify-dsw-tokens`、`verify-tracked-media`、`bundle-lock`、`workspace-check` 全绿
- [ ] 独立评审 PASS 留痕并完成合并与 Dev 同步复核

## 旧标准变更

- `plugins/plugins/omnimux-clip/src/live/headlessEdit.test.js` :: `never runs headlessly when an active live lease or retained canvas exists for the project`
  - 原断言：跨会话调用 `clip_edit`（`chat-a` 持有 `live-proj` 活 Lease 时由 `chat-b` 发起）期望抛出 `EDITOR_OFFLINE`。
  - 变更理由：Phase 1 为跨会话活 Lease 冲突新增了语义更明确的领域错误码 `EDITOR_LEASE_ACTIVE`（HTTP 409，附 `{ heldByOtherSession: true }`），避免调用方将「被其他会话占用」误判为「编辑器离线」。`retainedCanvas` 路径的 `EDITOR_OFFLINE` 断言保持不变（第 732 行已保留原断言）。
  - 新期望证据：`tools.js` 在 `canUseHeadless` 前检查 `broker.getLiveLeaseSession(projectId)` 并在 `leaseSession !== session.id` 时抛 `EDITOR_LEASE_ACTIVE`；`omnimux-clip` 全量单测 542/542 通过。

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：contract
- 决策边界：解决多会话并发操作 OmniMux Clip 时共享单例面板、无法按会话归属工程及后台 `clip_open` 抢占前台焦点的问题；约束为复用单活 OpenReel 引擎与既有租约交接机制（不引入 Phase 3 后台无头渲染池），并保持存量工程与旧调用方兼容。

### 对标 1：OpenMotion

- 来源：nexu-io/openmotion
- 固定版本：2026-12-23（官方文档与公开仓库说明核查）
- 证据引用：docs/project-workspace.md、docs/session-architecture.md、docs/shared-editor.md
- 证据等级：official-doc
- 许可证核验：仅参考交互架构与会话归属设计，未复制源码或视觉资产
- 借鉴点：会话为父级、视频工程为下属产物（1:N）；每会话维护独立 Tab 列表并拒绝将他会话产物挂载到当前会话；后台连接按 `projectId` 绑定且不抢占前台焦点，离屏打开排队等待切回。
- 不采用及原因：不复制其云端多实例无头预览池（受限于本仓 OpenReel 单活桌面引擎契约与本地资源开销）。
- 反面样本或已知限制：多项目完全并行实时渲染会显著抬升 GPU/内存占用，因此本方案采用单活引擎 + 按会话 UI 状态隔离。

### 对标 2：DSH 右侧栏与 `dsh-better-sidebar`

- 来源：本仓上游宿主 `app/dsh-desktop-next` 与 `app/deepseek-harness`
- 固定版本：dsh-desktop-next 22a53e17f6b4（0.3.0-rc.4）
- 证据引用：`app/deepseek-harness/docs/subsystems/sidebar-right.zh.md`、`app/dsh-desktop-next/node_modules/dsh-better-sidebar/src/client/service.ts`、`src/client/native/surface.ts`
- 证据等级：source-read
- 许可证核验：直接复用本仓既有宿主公开 API，未拷贝宿主实现
- 借鉴点：直接消费 `registerTab` 的 `multiple: true`、`dedupeKey`、`createTab` 与 `openTab(seed, { sessionId })`（`reveal: false` 离屏排队），并修复 `OpenReelStudioTab.jsx` 读取 `scope.sessionId` 而非顶层 `sessionId`。
- 不采用及原因：不调用会切换前台会话的 `wb.open({ sessionId })` 处理后台 `omnimux:clip:open-queued`。
- 反面样本或已知限制：宿主若在冷启动或窗口重载前丢失内存队列，需叠加 `localStorage` 映射与 `POST /live/consume-pending-opens` 补偿。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（基于现状最小改动，维持全局单例仅加项目提示） | 改动极小 | 多会话仍互相覆盖、画布 B 会暴露会话 A 的剪辑器 | 双 Agent 并行编辑两个工程时必然撞车 | 放弃 |
| 方案 B（按会话隔离 UI 状态 + 工程归属 + 后台静默排队，保留单活引擎） | 兼容现有硬件预算与租约交接契约，完整支持多会话切换与不抢焦点排队 | 同屏仅能渲染当前前台会话的单一活引擎；后台 `clip_snapshot`/`clip_export` 留待后续里程碑 | 需跨会话同时渲染导出时无法直接无头并行（留待 Phase 3） | 采用 |
| 方案 C（每会话启动独立无头/多活 OpenReel 实例） | 真并行渲染 | 显存与内存倍增，且冲突于现有厂商契约 | 低配设备 OOM 或多实例竞态写同工程 | 放弃（留待 Phase 3 单独评估） |

### 证伪条件与最小验证

- 推翻条件：同工作区会话 A 打开画布节点后切到会话 B 时 B 仍可见 A 的剪辑器或 `editing` 徽章；后台 `clip_open` 仍触发 `wb.open` 抢焦点；或 `clip_list` 默认泄漏他会话工程。
- 最小实验：通过高保真 HTML 演示 + `session-isolation.test.js` + `composition-locale-qa.test.js`（真实 React/JSDOM 会话切换）+ `session-isolation.e2e.test.js`（构建产物与 CSS 契约校验）+ `test:agent-tools` 验证双向断言。
- 原创与许可证声明：全部为本仓原创实现，仅复用宿主既有 `dsh-better-sidebar` 公开接口，未复制第三方代码或视觉资产。
