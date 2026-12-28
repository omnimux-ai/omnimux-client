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
| 保留 Alpha.2（基于现状最小改动） | 无需重建桌面依赖 | 无法获得长会话布局和同模型摘要修正 | 含大量历史消息的会话仍走原有布局计算 | 不采用 |
| 停在 Alpha.3 | 得到长会话改进 | 仍需适配消息来源 | 与当前候选版的共享依赖不同 | 不采用 |
| 直升 RC.1 | 一次验证同一套包和插件 | 需重放桌面补丁和复查布局 | 缺少同版依赖或丢失保护时停止升级 | 采用 |

### 证伪条件与最小验证

- 推翻条件：新版本保留了重复宿主服务、授权范围发生变化或升级后无法恢复原配置。
- 最小实验：在隔离桌面重启，核对项目搜索、会话历史、界面和工具调用，再验证已安装的开发版。
- 原创与许可证声明：保留官方包的许可和来源，客户端在已有接口和补丁上做兼容调整。

## 交付范围与演示

- 客户端、浏览器和查看器沿用已有的四种消息来源及数据格式。三个插件均在 `/types` 扩展消息来源。上下文类型从包根导入，兼容仍受支持的 Alpha.2。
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
- 属性用例：`plugins/plugins/omnimux/src/session/message-source-types.test.mjs`，由主插件测试套件自动收集，随每次合并检查执行。
- 撤回后失败：在相同的 RC.1 包下分别换回三个插件的旧声明，三轮均出现 TS2322，宿主拒绝对应来源。
- 恢复后通过：运行 `node --test plugins/plugins/omnimux/src/session/message-source-types.test.mjs`，全部六种加载顺序通过，两个无效样本仍被拒绝。另用 Alpha.2 和 RC.1 的官方运行包分别执行同一用例。将上下文类型改从 `/types` 导入时，Alpha.2 的两个生产方报 TS2305。改回包根后两版各六种顺序均通过。仓内日常检查只使用当前锁定版本。
- 兄弟路径：纳入会话模型、工作台、浏览器和查看器四个来源，原有会话格式读写测试保留。

### 桌面重启后自动恢复工作区

- 输入范围：已有编辑器、手动选择默认工作区、选择按钮或菜单项在点击前被恢复的编辑器替代、选择后没有编辑器。
- 性质：已有会话不改选工作区。恢复和手动选择都必须出现编辑器，否则测试失败。
- 属性用例：`app/dsh-desktop-next/tests/choose-workspace.spec.ts`
- 撤回后失败：Linux 桌面重启后，画面已显示默认工作区和编辑器，原用例仍等待选择按钮。固定替换时序后，旧实现的两个恢复用例都找不到原控件。
- 恢复后通过：四项测试通过。另在 Chromium 实测已有编辑器、手动选择、两处点击前恢复四种情况，草稿保留，恢复时未改选工作区。
- 兄弟路径：首次聊天与四组助手桌面用例共用同一工作区选择逻辑，保留 25 秒等待上限和编辑器可见断言。

## 旧标准变更

- `plugins/plugins/omnimux-bots/src/client/bot-team-ui.e2e.test.js` :: `BotComposerModelPill registers in conversation.input.right, displays local CLI Bot engine labels cleanly, and opens Bot details on click`

保留原插槽注册、模型名与点击详情断言，名称补充单一模型入口的要求。RC.1 新增容器后，旧样式会同时显示本地和云端入口。上面的浏览器用例同时检查两种宿主结构。

- `plugins/plugins/omnimux-bots/src/host/index.test.js` :: `the Host entry rejects a same-version DSH build with a different Session append implementation`

同版本但提交不同的宿主仍须在打开存储或注册派送前拒绝。版本提示由 Alpha.2 的 22f5e5b 改为 RC.1 的 a27af8b，保留错误提交、拒绝、未打开存储和未注册派送断言。

- `plugins/plugins/omnimux-bots/src/host/privacy.test.js` :: `DSH 0.4.0-alpha.2 non-never approval policy guard rejects never presets and forces ask on real ApprovalService`

用例名和宿主版本改为 RC.1，仍在实际审批服务上拒绝免审批设置，验证强制询问。

- `scripts/verify-docs-dsh-version.test.mjs` :: `passes against the current repository active public documentation`
- `scripts/verify-docs-dsh-version.test.mjs` :: `fails when any active public document drifts to a stale DSH version`

当前声明必须与 RC.1 一致，历史文档继续保留历史版本。逐份替换成过期值时仍要求报告文件、旧值和当前值。有效样本和逐份改旧的失败样本均通过。
