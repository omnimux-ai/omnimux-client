# 规格：历史步骤回退与工作流画布/剪辑工程可选回滚

## 背景与目标

创作者在多轮对话中调整创意方向时，若某一步生成的脚本、工作流画布节点或剪辑工程修改不符合预期，目前只能新建分支继续往后堆叠，缺乏类似 Orca 的原位「回退到此步」能力。本批次（Batch 5，P1-1）在完全不修改只读底座 `app/deepseek-harness/` 的前提下，基于 DSH 原生 `conversation.chat.user-actions` 插槽与 `sessionController.forkSession`（`origin: 'rewind'`）交付：
1. **历史步骤回退检查点台账（`omnimux` Hub）**：异步持久化（`node:fs/promises`，无主线程同步文件 I/O），按 `sessionId` 的 SHA-256 哈希分文件存储，有界 LRU + 单会话上限 30 条，并在多级回退时自动把 `seq < targetSeq` 的历史检查点继承到新子会话。
2. **可扩展产物回滚 Provider 契约**：Hub 通过 `ctx.provide('rewindCheckpoints', ...)` 暴露 `registerProvider`，`omnimux-workflow` 与 `omnimux-clip` 分别通过可选 `ctx.inject(['rewindCheckpoints'], ...)` 注册画布快照与剪辑工程修订 Provider。恢复时始终单调递增版本号/修订号并保留原有备份，不破坏历史记录。
3. **回退预览与执行接口**：提供带宿主鉴权的 `GET /omnimux/session-rewind/preview` 与 `POST /omnimux/session-rewind/execute`。执行时先创建回退子会话（第 2 轮起走 `forkSession` 切割 `message-before`，第 1 轮首条走空白新会话 `fresh-start`），再按用户勾选恢复关联产物、继承前序检查点，最后归档原会话（`stopActivity: true`），绝不物理删除原会话或原附件。
4. **客户端回退操作与确认弹窗**：在每条持久化用户消息动作行注册 `RewindActionButton`（`conversation.chat.user-actions`），点击打开懒加载的 `RewindConfirmDialog`（`shell.overlay`），实时展示受影响的画布/剪辑差异与开关；提交后自动切换至新会话并将原消息退回输入框供用户修改重发。

## 接口与行为契约

1. **只读底座零修改**：零修改 `app/deepseek-harness/`。
2. **安全与鉴权边界**：两个 HTTP 端点均启用 `auth: 'required'` 与 `requestRejection` 校验，限制请求体上限 64 KB，拒绝 `subagent` 与 `side` 来源会话回退；检查点文件名仅使用 `sha256(sessionId)` 防止路径穿越。
3. **失败原子性与可恢复性**：若创建子会话失败，严禁提前修改画布/剪辑产物或归档原会话；产物回滚逐项隔离，若部分产物恢复失败，显式返回 `failedArtifacts` 并在界面给出提示，绝不静默吞错。
4. **回退状态展示诚实性**：无工程快照或该步之后无画布/剪辑改动时，回滚开关置灰并给出明确文案原因，不伪造可回滚项；首轮运行中场景明示会先停止当前运行并将原会话移入归档。

## 假设

1. DSH 宿主 `sessionController.forkSession` 支持 `cut: { kind: 'message-before', messageId }` 与 `meta: { origin: 'rewind', parentSession }`，且 `workspaceRegistry.archiveSession(sessionId, { stopActivity: true })` 在工作区已绑定会话上可安全停止并归档原会话。
2. `omnimux-workflow` 的 `WorkspaceStore.save` 与 `omnimux-clip` 的 `projectStore.save` 在递增版本号/修订号后，已打开的客户端视图能通过现有版本轮询或 `hubEvents` 事件同步感知新状态。

## 证伪方式

若出现以下任一情况即证伪本设计：1) 创建子会话失败却提前改动了画布/剪辑产物或归档了原会话；2) 任一 `rewind-checkpoints.js` 文件读写使用了同步 `fs` 调用；3) 无快照或无改动时允许勾选产物回滚；4) `subagent` 或 `side` 会话被允许发起回退；5) `rewind` 检查点文件名直接拼接未校验 `sessionId` 造成路径穿越风险。

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：ux-paradigm
- 决策边界：在零修改 DSH 只读底座前提下，引入跨 Hub、工作流画布与剪辑工程的会话历史回退与可选产物同步回滚能力，涉及跨插件快照协议、异步持久化与多步骤失败隔离语义。

### 对标 1：stablyai/orca

- 来源：stablyai/orca
- 固定版本：42cdd4c72（另核对 GitHub 主干 3ae3ba04cf2a4c9b06638d701617ebb68f1a9f56）
- 证据引用：https://github.com/stablyai/orca/commit/42cdd4c72（会话历史回退交互与消息级回滚确认模式）
- 证据等级：source-read
- 许可证核验：MIT 许可证，仅吸收回退交互模型与可选连带回滚语义，未复制代码或资产
- 借鉴点：在用户历史消息动作栏提供一键回退，并在确认弹窗中让用户明确选择「仅回退对话」或「同时回滚产物改动」，避免创意试错时不断堆叠垃圾分支。
- 不采用及原因：不照搬代码仓 Git 文件回滚语义，转为面向 AI 电商与短视频创作工作台的工作流画布与剪辑工程修订快照。
- 反面样本或已知限制：若只退对话不告知产物状态或强行自动回滚产物，创作者容易误丢手工微调过的画布节点或剪辑字幕。

### 对标 2：omnimux-client 现有底座分叉与产物修订基线

- 来源：omnimux-client（`app/deepseek-harness/packages/api/session-controller/src/fork-cut.ts`、`plugins/plugins/omnimux-workflow/src/workflow/workspace/WorkspaceStore.ts`、`plugins/plugins/omnimux-clip/src/store/projectStore.js`）
- 固定版本：2c302732a
- 证据引用：`app/deepseek-harness/packages/api/session-controller/src/fork-cut.ts`、`plugins/plugins/omnimux-workflow/src/workflow/workspace/WorkspaceStore.ts`、`plugins/plugins/omnimux-clip/src/store/projectStore.js`
- 证据等级：source-read
- 许可证核验：本仓自有 MIT 代码
- 借鉴点：直接复用 DSH 原生 `message-before` 切点与 `origin: 'rewind'` 展示语义，以及工作流与剪辑已有的乐观锁递增版本号与 `.backups/` 机制。
- 不采用及原因：不直接覆写旧版本快照文件或物理删除原会话，保障回退动作本身也可撤销且历史可追溯。
- 反面样本或已知限制：第 1 轮首条用户消息不存在 `message-before` 合法前序切点，必须显式走空白新会话创建（`fresh-start`）而不能强行调用 `forkSession`。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（基于现状最小改动：仅使用现有「分支对话」功能） | 零新代码改动 | 无法将原消息退回输入框重发，也无法连带回滚画布/剪辑工程，原会话与新分支并存混淆 | 创意方向微调后侧边栏堆满废分支，用户还要手工删节点 | 放弃 |
| 方案 B（推荐方案：Hub 异步检查点注册表 + 工作流/剪辑可选 Provider + DSH 原生 `origin: 'rewind'` 子会话） | 零底座补丁、产物回滚可扩展、版本单调递增可撤销、原会话归档不丢失 | 需维护跨插件检查点继承与部分失败提示 | 极少数历史老消息无快照时自动降级为仅回退对话并明示原因 | 采用 |

### 证伪条件与最小验证

- 推翻条件：fork 失败导致产物被误改或原会话被误归档、检查点路径存在穿越风险、使用同步 `fs` I/O、无快照仍可勾选产物回滚、或 `subagent`/`side` 可回退。
- 最小实验：为 `rewind-checkpoints`、`rewind-service`、`rewind-http`、工作流/剪辑 Provider 以及客户端弹窗编写确定性单测，并用真实浏览器端到端检查桌面亮暗主题与 390px 窄屏弹窗交互。
- 原创与许可证声明：全部设计与实现为本仓原创内容，未复制第三方源码或资产。

## 旧标准变更

- `plugins/plugins/omnimux/src/host/apply.test.js` :: `registers media, text, identity, attachments, and catalog seams in a stable order`
- `plugins/plugins/omnimux/src/host/apply.test.js` :: `registers all 56 tools and every provided seam by default`
- `plugins/plugins/omnimux/src/host/apply.test.js` :: `disables all gated capabilities when gate.enabled is false`
- `plugins/plugins/omnimux/src/host/apply.test.js` :: `fine-grained disables media, text models, and official tools via gate`
- `plugins/plugins/omnimux/src/auth/http-routes.test.js` :: `apply mounts auth routes when webServer arrives through inject`
