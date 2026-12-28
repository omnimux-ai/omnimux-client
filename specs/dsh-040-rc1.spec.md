# Desktop Next with DeepSeek Harness 0.4.0-rc.1

## 假设

RC.1 can replace Alpha.2 directly. The new transcript styling and message extension declarations should work without changing saved sessions, selected models, computer access or approval policy.

## 验收标准

- Check all bundled runtime packages, the upstream revision and the desktop and plugin dependency trees. Keep the existing desktop version and release channels.
- Check the three message sources against the current type map. Verify the chat column, Bot bubbles and brand in the desktop. Exercise long history, text input, changing the sidebar width, and a completed file read.
- Verify the same-model summary request retains the supported reasoning effort. Keep private conversations, child sessions and unattributed copied messages out of project search. Exercise a new branch message as a positive control.
- Check Computer Use opt-in and opt-out, individual tool approvals, private directories, local file access, group retries and Host shutdown. Check first launch and restart with synthetic data.
- Merge only after acceptance. Before replacing Dev, verify a full recovery archive. Compare prior choices and session membership after reopening. No public release.

## 证伪方式

Reject a mismatched package, lost workspace association, stale permission choice, exposed private result, duplicate delivery, unacknowledged shutdown, or missing recovery data.

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：dependency
- 决策边界：从 Alpha.2 直接升级到 RC.1，沿用既有授权与私密会话边界。只更新开发版。

### 对标 1：DeepSeek Harness

- 来源：deepseek-ai/deepseek-harness
- 固定版本：a27af8b2726eccfcbdbffc1c79b5100248bb81bc
- 证据引用：[消息来源](https://github.com/deepseek-ai/deepseek-harness/blob/a27af8b2726eccfcbdbffc1c79b5100248bb81bc/docs/upgrade-guide/v0.4.0-alpha.3/llm-type-map-declarations/guide.zh.md) 和 [正文宽度](https://github.com/deepseek-ai/deepseek-harness/blob/a27af8b2726eccfcbdbffc1c79b5100248bb81bc/docs/upgrade-guide/v0.4.0-alpha.2/transcript-width-variables/guide.zh.md)
- 证据等级：source-read
- 许可证核验：MIT，沿用 NOTICE 和桌面第三方声明。
- 借鉴点：消息扩展使用官方类型入口。只在聊天正文内跟随消息列宽，输入区和独立视图各自保留宿主定义。
- 不采用及原因：将所有控件宽度改为正文宽度会影响独立视图和输入区。
- 反面样本或已知限制：旧声明与新声明混用可能受加载顺序影响，单个插件构建通过不足以证明三种消息一起可用。

### 对标 2：Yarn Berry

- 来源：yarnpkg/berry
- 固定版本：@yarnpkg/cli/4.18.0
- 证据引用：[PatchFetcher](https://github.com/yarnpkg/berry/blob/%40yarnpkg/cli/4.18.0/packages/plugin-patch/sources/PatchFetcher.ts#L68-L124)
- 证据等级：source-read
- 许可证核验：BSD-2-Clause，仅核对解析和失败行为，无源码引入。
- 借鉴点：在构建时针对同版包重放补丁，对安装后的文件和行为做独立检查。
- 不采用及原因：可选补丁在目标变化时允许继续，不能用于权限与退出约束。
- 反面样本或已知限制：只替换版本号不能处理压缩后的类名和模块拆分，安装成功也不能证明插件在宿主内可用。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 停在 Alpha.3 | 得到长会话改进 | 仍需适配消息来源 | 与当前候选版的共享依赖不同 | 不采用 |
| 直升 RC.1 | 一次验证同一套包和插件 | 需重放桌面补丁和复查布局 | 缺少同版依赖或丢失保护时停止升级 | 采用 |

### 证伪条件与最小验证

- 推翻条件：新版本保留了重复宿主服务、授权范围发生变化或升级后无法恢复原配置。
- 最小实验：在隔离桌面重启，核对项目搜索、会话历史、界面和工具调用，再验证已安装的开发版。
- 原创与许可证声明：保留官方包的许可和来源，客户端在已有接口和补丁上做兼容调整。
