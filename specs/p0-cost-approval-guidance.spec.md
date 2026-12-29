# 规格：高成本与高风险操作结构化确认卡

## 背景与目标

当前 `plugins/plugins/omnimux/src/tools/runtime-guard.js` 已通过 `tools/pre-execute` 拦截高成本媒体生成、未知报价通道与社媒公开发布，但返回 `{ kind: 'ask' }` 后会进入底座通用 `ApprovalPanel.tsx`，缺失费用明细、余额对比、拒绝时补充修改建议以及低风险会话记住选项。

本规格定义 P0-2 结构化确认卡，全部落在 `plugins/plugins/omnimux/` 内，零修改只读底座 `app/deepseek-harness/`：
1. 宿主侧新建 `src/tools/interactive-confirm.js` 审批队列，通过既有 `hubEvents` WebSocket 下发结构化待确认请求，并提供 `POST /omnimux/approvals/:id/resolve` 鉴权端点。
2. 客户端新建 `OmnimuxApprovalComposer.jsx` 注册到 `conversation.composer`（`priority: 0`，高于底座 `ui-approval` 的 `priority: 1`），展示模型/规格/数量/预估积分/当前余额与风险等级。
3. 支持「批准执行」「拒绝并提建议」（把用户修改要求以 `{ kind: 'deny', reason }` 同回合回传 LLM）「取消」，未知报价显式提示且禁止伪造 `0` 积分；破坏性删除与社媒公开发布强制关闭「本会话记住选择」。

## 接口与行为契约

1. `GET /omnimux/approvals/pending` 与 `POST /omnimux/approvals/:id/resolve`（`src/tools/interactive-confirm-http.js`，挂接 `src/host/http-wiring.js`，受 `auth: 'required'` 与 `requestRejection` 鉴权保护）：分别返回脱敏待决列表与一次性消费审批决策 `{ decision: 'allow' | 'deny' | 'cancel', guidance?: string, rememberInSession?: boolean }`。
2. 服务端强制校验 `allowRemember`：仅已报价/批量超阈值低风险媒体生成（`riskKind: 'media-cost'`）允许记住；未知报价、异常参数、破坏性删除与公开发布强制 `allowRemember: false`，即便客户端误传 `rememberInSession: true` 也不得写入 `sessionRememberGrants`。
3. 拒绝时返回 `{ kind: 'deny', reason: '用户拒绝本次执行并给出调整要求：' + guidance }`，使模型能在同一回合调整参数重提方案。
4. 当无活跃 UI 连接或无 `sessionId` 时，`runtime-guard.js` 原样回落 `{ kind: 'ask', reason, displayReason }` 保持底座 fail-closed 兼容；有活跃 UI 连接时经 `hubEvents` 推送并由客户端 `createInteractiveConfirmStore` 通过 `uiSession.registerPendingInteraction(() => 10)` 发布给 `conversation.composer`（`id: 'omnimux-approval-composer'`、`priority: 0`）。

## 假设

假设底座 `conversation.composer` 槽位按 `priority` 升序仲裁且 `priority: 0` 可在存在 OmniMux 待决确认请求时覆盖通用 `ui-approval`（`priority: 1`），同时 `runtime-guard.js` 在 `tools/pre-execute` 挂起异步 Promise 等待用户决策不会提前触发工具执行或跨会话串扰。

## 证伪方式

如果出现以下任一结果即证伪上述假设：1) `conversation.composer` 注册 `priority: 0` 后仍被 `ui-approval` 遮挡或导致正常输入框无法恢复；2) 社媒公开发布或破坏性删除被允许写入 `sessionRememberGrants`；3) 用户点击「拒绝并提建议」后原因未回传至模型上下文。可通过后续单测、审批状态机回归与 `corepack pnpm --dir plugins run verify:slots` 验证。

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：security
- 决策边界：涉及 `runtime-guard.js` 工具执行前拦截、鉴权 HTTP 解决端点与会话记住授权边界，严禁弱化破坏性操作与公开发布的确认守卫，零修改 `app/deepseek-harness/`。

### 对标 1：stablyai/orca

- 来源：stablyai/orca
- 固定版本：42cdd4c72（另核对 GitHub 主干 3ae3ba04cf2a4c9b06638d701617ebb68f1a9f56）
- 证据引用：原生审批交互模块（`native-chat/prompts/` 与 `native-chat/worker-approvals/`）
- 证据等级：source-read
- 许可证核验：MIT 许可证，仅借鉴拒绝附修改指导与结构化风险提示交互，未复制代码
- 借鉴点：在审批卡中内嵌拒绝修改输入框，避免用户拒绝后再单独发一条补充消息打断回合上下文；按风险分级控制记住选择能力。
- 不采用及原因：不采用跨项目全局免审批策略，媒体计费与社媒公开发布必须限定在会话级且高风险永不记住。
- 反面样本或已知限制：若审批按钮不带精确一次性令牌校验，窗口重连或并发重复点击可能导致误放行下一笔高成本任务。

### 对标 2：omnimux-client 现有工具安全守卫基线

- 来源：omnimux-client（`plugins/plugins/omnimux/src/tools/runtime-guard.js`）
- 固定版本：c37aeb01f
- 证据引用：`plugins/plugins/omnimux/src/tools/runtime-guard.js`
- 证据等级：source-read
- 许可证核验：本仓自有 MIT 代码
- 借鉴点：直接复用现有 `evaluateCatalogMediaCost` 成本阈值与未知报价检测结果，保持与工具侧规则单一真源。
- 不采用及原因：不再仅返回无明细的 `{ kind: 'ask' }` 依赖底座通用确认面板。
- 反面样本或已知限制：通用 `ApprovalPanel` 无扩展字段承载预估积分、当前余额与修改指导文本。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（基于现状最小改动：继续走底座通用 `ApprovalPanel`，仅拼装长字符串提示） | 改动面小 | 无法提供拒绝修改输入框、结构化余额对比与会话记住开关，体验割裂 | 用户需先点拒绝再手动重输修改要求，无法按风险禁止记住选择 | 放弃 |
| 方案 B（推荐方案：宿主 `interactive-confirm` 队列 + `hubEvents` + `conversation.composer` `priority: 0`） | 零改底座实现结构化报价、拒绝指导直传模型与分级记住授权 | 需维护会话销毁时的待决清理与重连补拉 | 若会话在等待确认期间关闭，必须自动按 `cancel` 结算并释放挂起 Promise | 采用 |

### 证伪条件与最小验证

- 推翻条件：高风险工具在任何路径下绕过二次确认，或拒绝时 `reason` 未进入模型工具错误反馈。
- 最小实验：为 `interactive-confirm.js` 与 `runtime-guard.js` 编写状态机与越权回归单测，覆盖批量高成本、未知报价、公开发布禁用记住、会话销毁自动取消与并发重复提交拦截。
- 原创与许可证声明：全部设计为本仓原创实现，未复制第三方源码或资产。

## 旧标准变更

- `plugins/plugins/omnimux/src/auth/http-routes.test.js` :: `apply mounts auth routes when webServer arrives through inject`
  - 原断言：`paths` 数组不包含 `/omnimux/approvals/pending` 与 `/omnimux/approvals/`。
  - 必须改的理由：本需求在 `http-wiring.js` 中挂载了带鉴权的审批交互接口 `GET /omnimux/approvals/pending` 与 `POST /omnimux/approvals/:id/resolve`。
  - 新期望证据：按实际挂载顺序补入 `exact:/omnimux/approvals/pending` 与 `prefix:/omnimux/approvals/`，`http-routes.test.js` 12/12 通过。
