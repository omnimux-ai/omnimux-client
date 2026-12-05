# 本机 CLI 模型清单

用户在本机 CLI 完成授权后，设置页和主对话框都应展示该线路实际可选的模型。模型退役、权限丢失和探测失败均不得通过安装包预设伪装成可用模型。

## 事实与方案

- 基线查验中，Codex CLI 输出的 8 个可见模型与安装包带的 9 个模型仅有 5 个重合。设置页的扫描结果会被已接通的宿主目录覆盖，主对话框读 DSH 的模型目录。
- 复用主对话框的宿主目录与模型变更事件。CLI 接入用 CLI 返回的模型替换该线路的内置目录，独立的应用内 OAuth 沿用其本身的模型目录。已选模型必须存在于对应线路的有效清单。 [DSH LLM 适配契约](https://deepseek-harness.github.io/deepseek-harness/develop/practice/llm-adapter)
- Codex CLI 提供可见的模型 slug。Claude Code 的 Agent SDK 初始化响应提供模型选择值，也可提供实际请求 ID。Kimi Code CLI 提供配置中的模型别名和请求 ID。Qwen Code 的 ACP 会话提供可用模型和原生选择标识。后者应由 Qwen CLI 自身分派，现有宿主无 Qwen CLI 授权适配器。 [Claude ModelInfo](https://code.claude.com/docs/en/agent-sdk/typescript#modelinfo) [Kimi provider list](https://github.com/MoonshotAI/kimi-code/blob/1c142a007c/apps/kimi-code/src/cli/sub/provider.ts#L128-L139) [Qwen ACP 模型标识](https://github.com/QwenLM/qwen-code/blob/v0.26.9/packages/cli/src/utils/acpModelUtils.ts#L52-L94)
- 在隔离 Electron 冷启动观察到 Codex CLI 成功退出并只返回随 CLI 发布的清单。对照 CLI 的 `--bundled` 输出区分该情况。若两个可见清单相同，只有同一 CLI 目录中最近获取的清单能佐证时才接入。 [Codex CLI 实现](https://github.com/openai/codex/blob/rust-v0.167.0/codex-rs/cli/src/main.rs)
- 宿主记录订阅接入来源。重扫只更新同账号的 CLI 接入，目录为空时保留授权并撤下宿主模型，下一次有效重扫可恢复。原有连接可以通过明确复用本机登录接入此流程。

## 验收

- AC-1 从桌面首启或设置的本机 CLI 入口接入 Codex，设置和主对话框都能选中 CLI 列出的 gpt-6.2-sol。发出一条只含普通文本的消息，助手完成可核对的回复。
- AC-2 核对 Codex、Claude Code、Kimi CLI 和 Qwen Code 的真实输入形态。成功时保留 CLI 给出的可用模型，明确处理未登录、空清单、刷新和旧连接。
- AC-3 两处菜单覆盖亮暗主题及窄屏。应用内直接授权、已有 API 渠道和其他已配置路线继续使用各自的模型来源。

## 既有用例调整

- 旧设置用例允许把已从目录消失的上次选择补为菜单项。现在保留设置值，但菜单只提供实际可选项，符合 AC-2。
- HTTP 测试夹具显式模拟无 LLM 服务的情况。原接口和鉴权断言保持，新增 Qwen 连接、目录和断开用例。

## 回归验证

### 订阅接入忽略 CLI 模型

- 输入范围：Codex、Claude Code、Kimi CLI 提供带新模型的有序清单，或 CLI 返回空清单。宿主预装目录故意与 CLI 清单不同。
- 性质：接入及再次选择后，设置与宿主只返回已注册的 CLI 模型。空清单时凭据与线路均保持原状。
- 属性用例：`plugins/plugins/omnimux/src/agents/http.test.js`
- 撤回后失败：在基线实现运行 CLI 目录专项用例，Codex 返回 `bundled-only`，空清单也返回成功。2 项失败。
- 恢复后通过：同样用例覆盖三种订阅，保留实际请求 ID 和顺序。空清单验证无凭据及路由写入。2 项通过。

### Qwen Code 模型选择确认

- 输入范围：ACP 模型选择返回请求的 ID，或返回不同的选中 ID。夹具也包含无权限、取消和空模型状态。
- 性质：模型选择返回不同 ID 时，终止该请求，CLI 未收到对话指令。
- 属性用例：`plugins/plugins/omnimux/src/agents/qwen-cli.test.js`
- 撤回后失败：在同一夹具中撤回已选择 ID 的等值检查，预期协议错误的用例报 `Missing expected rejection`。
- 恢复后通过：恢复等值检查后，`node --test plugins/plugins/omnimux/src/agents/qwen-cli.test.js` 的 6 项用例通过。

### Codex CLI 随包回退

- 输入范围：CLI 默认输出与 `--bundled` 的可见模型相同，CLI 缓存缺失、过期或为近期取得的同一清单。
- 性质：随包回退时返回空清单。近期缓存能确认模型来源时保留 CLI 实际返回的清单。
- 属性用例：`plugins/plugins/omnimux/src/agents/model-source.test.js`
- 撤回后失败：保持三种缓存输入，未区分随包回退时首个没有缓存的样本仍返回 `same-visible-id`。
- 恢复后通过：当前实现仅在近期缓存能佐证时保留相同清单，专项和接入用例共 38 项通过。

### 已连接线路目录为空

- 输入范围：凭据和线路依然存在，CLI 有模型，宿主未能提供该线路的模型。
- 性质：设置跟随宿主目录显示空清单，模型失效时无需清除已保存偏好。
- 属性用例：`plugins/plugins/omnimux/src/agents/http.test.js`
- 撤回后失败：同一已连接样本让设置页仍返回 `cli-only`，预期为空。
- 恢复后通过：按当前实现运行同一用例，已连接设置与宿主均返回空清单，来源为 `unavailable`。

### CLI 连接重扫与来源隔离

- 输入范围：同账号和不同账号的 CLI 授权，来自 CLI 或应用内 OAuth 的宿主连接，旧连接未记录来源，以及非空或空的模型探测结果。
- 性质：匹配的 CLI 接入重扫同步新增和撤下的模型，失败时保留已绑定账号供恢复。应用内 OAuth 与未知来源的旧线路需要显式选择本机登录才采用 CLI 清单。
- 属性用例：`plugins/plugins/omnimux/src/agents/http.test.js`
- 撤回后失败：在初次候选实现上，重扫返回退役模型，已连接的同账号 OAuth 路线被 CLI 模型覆盖。
- 恢复后通过：相同输入的重扫和重新选择用例均通过，连接恢复时保留原凭据和选择偏好。

### CLI 注册失败后的授权状态

- 输入范围：注册前已有订阅连接或全新连接，CLI 目录有效但宿主不能列出模型。
- 性质：失败导入恢复原有凭据和线路。全新连接只清理本次写入的凭据，后续授权保留。
- 属性用例：`plugins/plugins/omnimux/src/agents/http.test.js`
- 撤回后失败：原有实现返回 `cli-models-not-registered`，仍留下本次导入的凭据和线路。
- 恢复后通过：夹具按 DSH 契约保留回调返回 undefined 的记录。失败注册的两种初始状态均通过原值断言。

### Qwen Code 探测期间断开

- 输入范围：Qwen 选线的目录探测未完成，另一个请求已经断开该连接。
- 性质：晚到的选线返回版本冲突，保持已断开状态。
- 属性用例：`plugins/plugins/omnimux/src/agents/http.test.js`
- 撤回后失败：旧选线路径在断开后返回 HTTP 200，重新启用 Qwen 线路。
- 恢复后通过：受控并发用例返回 409，未保存模型或重连。

### Qwen Code 默认输出上限

- 输入范围：HTTP 文本入口、活动会话工具和设置中指定 Qwen 的请求。用户省略或显式传递 `maxTokens`。上游为本机模拟 ACP。
- 性质：普通文本请求使用 Qwen 的原生上限，显式不支持的上限有明确错误。使用其他提供方的 HTTP 请求保留既有默认上限。
- 属性用例：`plugins/plugins/omnimux/src/text/qwen-cli-execute.test.js`
- 撤回后失败：活动会话工具及 HTTP 请求分别得到 `UNSUPPORTED_OPTION` 与 HTTP 500，未抵达 ACP 模拟上游。
- 恢复后通过：包含真实适配器的四种调用用例成功，相关文本及 ACP 回归 43 项通过。

### Claude Code 和 Kimi CLI 探测入口

- 输入范围：按官方协议回复的可执行 CLI 夹具，覆盖 Claude 初始化与 Kimi 目录命令。
- 性质：从产品探测入口运行对应进程，得到实际回传的有效 ID。
- 属性用例：`plugins/plugins/omnimux/src/agents/model-source.test.js`
- 撤回后失败：保持子进程夹具，两条生产调用路径都错误返回空清单。
- 恢复后通过：真实调度及探测套件共 12 项通过。本机 Kimi CLI 2.5.2 隔离配置亦通过生产探测入口。

### CLI 账号切换与探测顺序

- 输入范围：账号 A 探测未返回期间切换到账号 B 并导入，以及在导入探测期间切换 CLI 账号。
- 性质：旧结果不得覆盖新账号的清单。导入探测两端的账号不同则报告冲突，不写凭据及路线。
- 属性用例：`plugins/plugins/omnimux/src/agents/http.test.js`
- 撤回后失败：迟到扫描将 B 路线改成 A 的模型，导入期间切换账号仍返回成功。
- 恢复后通过：同一 HTTP 并发夹具通过，新账号的目录及凭据保持对应。

### 显式刷新复用旧探测

- 输入范围：同一个 CLI 两次探测，第二次为显式刷新，覆盖两个请求的不同完成顺序。
- 性质：显式刷新实际启动新探测，迟到的旧探测无法覆盖刷新结果或清除新任务。
- 属性用例：`plugins/plugins/omnimux/src/agents/model-source.test.js`
- 撤回后失败：显式刷新与前一个探测合并，预期两次调用，实测只有一次。
- 恢复后通过：两种完成顺序均通过，只缓存显式刷新的结果。

### CLI 订阅目录撤下后的工具请求

- 输入范围：CLI 导入的订阅绑定，宿主目录为空或所选 ID 已撤下。对照已有未接入宿主的 CLI 与应用内 OAuth 路线。
- 性质：已接入 CLI 的文本工具请求使用该宿主线路的实际模型。目录为空或所选模型已撤下时返回明确错误。
- 属性用例：`plugins/plugins/omnimux/src/text/cli-subscription-execute.test.js`
- 撤回后失败：缺少宿主线路或模型已退役的用例报 `Missing expected rejection`。旧实现仍尝试调用本机 CLI。
- 恢复后通过：实际工具调度的回归套件和兼容路径均通过，失效线路没有启动 CLI 进程。
