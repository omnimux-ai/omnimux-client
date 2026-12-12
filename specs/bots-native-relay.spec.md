# 原生群聊投递与回显恢复

DSH 原生输入框在宿主接收原消息后返回。OmniMux 再把输入转发到群账本并通知成员。账本写入、成员投递和原生回显分属不同阶段。发送状态必须以各阶段的持久记录为准。

## 依据与实现

- DS Bot 的 Web 私聊修复把发送 ID 与一次提交绑定。用户再次输入相同文字时使用新 ID。OmniMux 群中转使用原 Session 和宿主消息 ID，保留同一批输入的上下文与附件。 [DS Bot #3063](https://github.com/Fei-Craft/DS-Bot/pull/3063) [DS Bot #3342](https://github.com/Fei-Craft/DS-Bot/pull/3342)
- 上游旧群账本重复投递事故表明，冷启动不能从缺少投递凭据的历史推断待发送。OmniMux 仅按本次功能留下的原生投递记录恢复，旧历史继续只读。 [DS Bot #3760](https://github.com/Fei-Craft/DS-Bot/issues/3760) [DS Bot #3764](https://github.com/Fei-Craft/DS-Bot/pull/3764)
- 原生投递先确认原 Session 的保存屏障，再保存原消息 ID 与输入指纹。群账本提交后按消息 ID 补回显。重开时仅从原 Session 重建消息和附件引用。派生上下文只能从原会话记录恢复，缺失时显示待核验。已存在群账本回执时可仅补原生回显。
- 组内恢复项仅显示其 ID、所属群和错误码。授权用户从原群提交 `POST groups/:roomId/relay-retry`，重试使用原请求 ID。该接口不接收外部消息正文、会话身份或附件引用。切换工作目录导致 Session 更换时，旧记录不投递到新 Session。
- 兄弟路径核查了用户 HTTP 群发送、Agent 群发工具和 DSH 原生输入。普通群发送的 HTTP 字段仅为 `text`、`to`、`intent`、`requestId`。群账本与成员投递使用同一领域服务。

## 回归验证

### 相同的原生提交重复转发

- 输入范围：相同原生 ID 的重复提交、重新生成 ID 的辅助上下文、相同正文但新原生 ID 的主动发送，以及含附件的消息。
- 性质：一次原生提交仅入账、回显、唤醒一次。相同正文的下一次主动提交保留独立记录。
- 属性用例：`plugins/plugins/omnimux-bots/src/host/index.test.js`
- 撤回后失败：同一夹具在 `a5b6b88e` 通过 `node --test --test-name-pattern='relay|group POST accepts'` 运行时，重复投递后账本含两条用户消息，断言预期为一条。
- 恢复后通过：相同筛选条件下五项回归通过。同 ID 重放仅入账和回显一次，独立 ID 增加一条消息。

### 原生消息失败恢复与回显丢失

- 输入范围：群写入拒绝、账本成功后原生回显拒绝、冷启动时生成上下文不可重建，以及原群与非原群的重试。
- 性质：可查证的重试使用原消息身份，群已落账时仅补回显，凭据不足时返回待核验。调用方收到回执失败后重复重试仍返回原序号。
- 属性用例：`plugins/plugins/omnimux-bots/src/host/index.test.js`
- 撤回后失败：同一夹具在 `a5b6b88e` 运行时，群写入拒绝后恢复列表为空，原生回显拒绝后宿主仍返回 `enter`。
- 恢复后通过：原群重试恢复原消息及其回显，重复调用返回原序号。群已落账的恢复未调用群发送方法。派生上下文缺失时保留待核验项，原 Agent 未重新打开。

### 群发送 HTTP 信任边界

- 输入范围：携带合法发送字段和宿主中转身份、上下文、路由字段的 JSON 请求。
- 性质：仅声明的公共字段进入群领域服务，宿主中转身份和 Agent 授权信息只来自各自的可信入口。
- 属性用例：`plugins/plugins/omnimux-bots/src/host/index.test.js`
- 撤回后失败：同一夹具在 `a5b6b88e` 运行时，领域服务收到了 HTTP 提供的 `expectedRelaySessionId`、上下文和 `via`，公共字段断言失败。
- 恢复后通过：领域服务仅收到公共字段及宿主指定的用户来源。

### 旧中转会话的纯文本派发

- 输入范围：原生纯文本消息已写入群账本，成员登记失败。更改群工作目录轮换中转会话后，新会话提交一条通知触发对账。另覆盖账本仍标识原会话、工单已错误登记到新会话的输入。
- 性质：补登记沿用账本的原会话标识。恢复时依据账本核对原会话，原会话不再属于当前群时不唤醒成员。新会话主动发送相同正文可独立完成。
- 属性用例：`plugins/plugins/omnimux-bots/src/host/groups.test.js`
- 撤回后失败：在 `c6fbf2d5` 的收件人登记和恢复实现中，用 `node --test --test-name-pattern='unregistered native text post|ledger rejects native text recovery' plugins/plugins/omnimux-bots/src/host/groups.test.js` 复现两项失败。旧消息在两个场景都唤醒成员一次，预期为零。
- 恢复后通过：同一命令的两项回归均通过。旧消息保留原会话标识，错误绑定的工单保持待核验，新会话的新消息唤醒成员一次。

上述用例运行插件 Host 入口、隔离协调数据库和群账本。原生输入与原会话持久化由夹具提供。真实桌面和模型验证单独记录。
