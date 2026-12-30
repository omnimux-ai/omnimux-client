# 规格：限流冷却倒计时与官方充值获焦自动续跑增强

## 背景与目标

仓内并行工作树 `feat/in-place-failure-recovery`（PR #1459，合入提交 `a0bd972d3`）已交付原位故障修复卡（`TurnFailureRecoveryCard`）、发送失败恢复条（`FailedSendRecoveryBar`）、`shell.quota-notice` 接管与 `GET /omnimux/session-failure`。本工作树 `feat/p0-quota-recovery-dock` 已基于最新 `main` 叠加 P0-4 的两项增量自动续跑能力：
1. **限流冷却倒计时自动续跑**：服务端 `session/failure-context.js` 提取可选 `retryAfterMs`（支持结构化字段、`Retry-After` 秒数与 HTTP 日期及明确等待文案，钳制在 1 秒至 10 分钟，无值返回 `null` 不伪造）；客户端在 `RATE_LIMIT` / HTTP 429 场景的恢复卡内显示可暂停/恢复的冷却进度条与倒计时（有 `retryAfterMs` 显示上游冷却时长，无返回值时仅对显式限流采用 15 秒保守提示），倒计时归零自动发起一次重试；切换模型、手动操作、取消或卸载时立即清理定时器，严禁重复并发请求。
2. **官方充值获焦与手动复检反馈**：在 `ACCOUNT_QUOTA` / `QUOTA` 场景点击「去充值」后进入等待复检态；切回窗口（`visibilitychange` / `focus`）或点击「复检并重试」时先单飞调用既有 `ensureQuota({ userInitiated: true })`，确认余额恢复后自动续跑当前回合，余额仍不足或复检失败时保留恢复卡并展示简洁状态提示，绝不进入无限自动重试循环。

全部改动限定在 `plugins/plugins/omnimux/` 内，零修改只读底座 `app/deepseek-harness/`。

## 接口与行为契约

1. 复用既有 `TurnFailureRecoveryCard` 与 `quota-gate.js`，不创建第二套并行的故障恢复卡或额度弹窗。
2. 冷却倒计时状态与 `sessionId`、`turn`、`failureSeq` 绑定，使用代际取消令牌防止过期定时器误触发重试；用户点击「暂停自动续跑」或手动切换模型后立即终止自动续跑。
3. 官方充值获焦复检仅在存在明确「等待充值」标志时执行，避免普通切窗触发高频接口查询；复检确认额度不足时保留恢复卡并展示简洁状态，不进入自动循环重试。

## 假设

假设 `feat/in-place-failure-recovery` 合入 `main` 后会提供 `TurnFailureRecoveryCard`、`failure-context` 元数据（含可选 `retryAfterMs` 或错误码）与 `shell.quota-notice` 认领机制，且既有 `quota-gate.js` 的 `openWallet()` 与 `recheckQuota()` 在桌面与浏览器宿主下均可安全调用。

## 证伪方式

如果出现以下任一结果即证伪上述假设：1) 限流倒计时结束后同时触发多次重试请求或切换模型后旧定时器仍触发重试；2) 普通切回窗口在未点击「去充值」的情况下误发额度复检请求；3) 余额仍不足时进入无限自动续跑循环；4) 出现第二套重复的故障恢复卡或 `shell.quota-notice` 重复弹窗。待合入变基编码后，可通过状态机单测、`omnimux` 套件回归与 `corepack pnpm --dir plugins run verify:slots` 验证。

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：ux-paradigm
- 决策边界：在原位故障修复卡基础上引入限流自动冷却续跑与充值获焦自动复检续跑，涉及跨回合代际取消与自动重试安全边界（防风暴、防重复扣费），零修改 `app/deepseek-harness/`。

### 对标 1：stablyai/orca

- 来源：stablyai/orca
- 固定版本：42cdd4c72（另核对 GitHub 主干 3ae3ba04cf2a4c9b06638d701617ebb68f1a9f56）
- 证据引用：原生会话故障恢复模块（`native-chat/native-chat-recovery/`）
- 证据等级：source-read
- 许可证核验：MIT 许可证，仅吸收原位恢复与冷却自动续跑交互，未复制代码或资产
- 借鉴点：限流时给出明确可暂停倒计时并允许随时切往备选模型或立即重试，降低等待焦虑。
- 不采用及原因：不采用全局无上限自动重试循环，避免在账号余额不足或持续限流时造成请求风暴。
- 反面样本或已知限制：若倒计时与会话回合代际未绑定，用户切去其他会话或改用备选模型后，旧定时器可能误发过期重试。

### 对标 2：omnimux-client 现有额度门控基线

- 来源：omnimux-client（`plugins/plugins/omnimux/src/client/quota-gate.js` 与 `QuotaGate.jsx`）
- 固定版本：c37aeb01f
- 证据引用：`plugins/plugins/omnimux/src/client/quota-gate.js`、`plugins/plugins/omnimux/src/client/QuotaGate.jsx`
- 证据等级：source-read
- 许可证核验：本仓自有 MIT 代码
- 借鉴点：直接复用现有 `openWallet()` 与窗口获焦 `recheckQuota()`，避免重造充值与额度检查流程。
- 不采用及原因：不再在对话流内仅靠全局模态弹窗阻断上下文阅读，且避免与并行工作树 `feat/in-place-failure-recovery` 产生重复实现。
- 反面样本或已知限制：若不设明确的 `topupAwaitingFocus` 标志，用户每次切回窗口都会触发额外额度检查请求。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（基于现状最小改动：保持手动点击重试与切窗手动刷新） | 无需维护定时器与代际取消状态 | 频繁限流与充值场景操作割裂，恢复步骤多 | 充值完成后仍需人工再点一次重试，限流恢复后容易忘记继续 | 放弃 |
| 方案 B（推荐方案：独立工作树在 `in-place-failure-recovery` 合入后叠加代际绑定的冷却倒计时与获焦复检自动续跑） | 彻底避免并行冲突与重复卡片，同时保障自动续跑可暂停、不风暴 | 需等待前置工作树合入 `main` 后再执行变基编码 | 若前置工作树接口字段调整，变基时需按最新真实契约对齐 | 采用 |

### 证伪条件与最小验证

- 推翻条件：出现切换模型/卸载后定时器未取消、无 `topupAwaitingFocus` 时误触发复检，或余额不足时陷入自动循环重试。
- 最小实验：为冷却倒计时与充值获焦复检编写基于假时钟的确定性状态机单测，验证暂停、归零单次触发、切换取消与余额仍不足停止重试四条边界。
- 原创与许可证声明：全部设计与实现为本仓原创内容，未复制第三方源码或资产。
