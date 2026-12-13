# 第一条聊天回复与会话标题的分流

跟进 #845 的升级验收。Golden 02 在 Ubuntu 出现过正文只显示第一段、标题已含完整回复的超时。[记录](https://github.com/omnimux-ai/omnimux-client/actions/runs/48967192772)没有两个请求到达的完整时序，不能据此断定发生顺序。

[上游标题生成](https://github.com/deepseek-ai/deepseek-harness/blob/741a7ae1a55f760398cf93ae3fd9dbd97cb07e90/packages/session/session-title-first-prompt-llm/src/index.ts#L94)会把首条输入放进标题请求。[模拟网关](../app/dsh-desktop-next/e2e/support/scripted-gateway.ts)优先匹配自定义规则。按标记子串匹配会暂停两个请求，先释放的请求可能是标题。

[Golden 02](../app/dsh-desktop-next/e2e/golden/02-first-chat-and-persistence.spec.ts)改用规范化后的完整用户输入匹配，并通过独立键释放正文流，标题继续走已有模拟响应。恢复后分别断言用户和助手气泡可见，标题不参与正文判定。保留首段显示、末段未到、流式增长、非空、无重复、重启后无新请求和原有运行错误检查。未改变共享网关的匹配顺序、生产请求或桌面 UI。

## 回归验证

### 首条消息与自动标题同时命中暂停规则

- 输入范围：同一段用户输入和包含该输入的标题请求，穷举标题先到、正文先到两种次序，使用真实回环 HTTP 和 SSE。
- 性质：两种次序都只有正文匹配暂停规则，标题独立完成。放行正文后收到所有回复片段和结束标记。
- 属性用例：`app/dsh-desktop-next/tests/scripted-gateway.spec.ts`
- 撤回后失败：在 8f50f3ce 上保留相同的请求、键和测试，只把规则还原为按标记子串匹配，两种次序都得到 2 个命中而非预期的 1 个，3 项通过、2 项失败。
- 恢复后通过：恢复完整输入匹配后运行 corepack yarn vitest run tests/scripted-gateway.spec.ts，5 项全部通过。真实 Electron 的 Golden 02 通过，包含流式回复和重启后读取历史。
- 覆盖边界：使用本地模拟服务，未请求真实模型。其他使用独立键的 Bots 流程和单请求队列测试仍保留各自的匹配规则。
