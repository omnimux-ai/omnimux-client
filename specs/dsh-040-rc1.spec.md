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

## 交付范围与演示

- 客户端、浏览器和查看器沿用已有的四种消息来源及数据格式。三个插件均使用 RC.1 的类型声明入口。
- 输入栏的标准模型入口在 RC.1 多了一层布局容器。演示对照旧版和新版结构，在同一工具栏切换普通会话、云端助手和本地 CLI 助手，覆盖亮色和 390 像素暗色布局。独立群聊消息区保留自己的宽度定义。
- 电脑操作继续默认关闭，沿用旧选择、逐项审批、系统输入选择和本机文件读取条件。项目搜索继续排除私密助手、子会话摘要和无来源的历史副本，保留分支新消息。
- 插件管理器、会话和模型设置三条扫描记录更新到新补丁路径。保留原指纹及匹配范围，模型设置的编译标识与新包一致，仍同时核对路径和完整内容。

## 回归验证

### 本地助手重复模型入口

- 输入范围：Alpha.2 直接相邻和 RC.1 单层容器两种宿主结构，普通会话、云端助手、本地 CLI 助手及切回普通会话。
- 性质：同一工具栏显示本地模型按钮时，只保留此按钮。切回普通模式时恢复默认模型入口。
- 属性用例：`plugins/plugins/omnimux-bots/src/client/bot-team-ui.e2e.test.js`
- 撤回后失败：旧样式下浏览器可见控件断言失败，RC.1 的本地助手多出一个 DeepSeek 入口。
- 恢复后通过：同一 DOM 与控件断言通过，助手界面套件 47 项通过。
- 兄弟路径：独立群聊渲染容器及其余工具栏未使用同一相邻结构。

### 消息来源声明对加载顺序敏感

- 输入范围：主插件、浏览器、查看器的六种加载顺序，四种有效来源、未注册来源和缺少分段的上下文。
- 性质：宿主消息工厂应接受所有既有来源，拒绝未注册或格式不完整的来源。
- 属性用例：`plugins/scripts/message-source-types.test.mjs`
- 撤回后失败：在相同的 RC.1 包下分别换回三个插件的旧声明，三轮均出现 TS2322，宿主拒绝对应来源。
- 恢复后通过：运行 `node --test plugins/scripts/message-source-types.test.mjs`，全部六种加载顺序通过，两个无效样本仍被拒绝。
- 兄弟路径：纳入会话模型、工作台、浏览器和查看器四个来源，原有会话格式读写测试保留。
