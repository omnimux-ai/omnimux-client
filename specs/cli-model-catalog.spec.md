# 本机 CLI 模型清单

用户在本机 CLI 完成授权后，设置页和主对话框都应展示该线路实际可选的模型。模型退役、权限丢失和探测失败均不得通过安装包预设伪装成可用模型。

## 事实与方案

- 基线查验中，Codex CLI 输出的 8 个可见模型与安装包带的 9 个模型仅有 5 个重合。设置页的扫描结果会被已接通的宿主目录覆盖，主对话框读 DSH 的模型目录。
- 复用主对话框的宿主目录与模型变更事件。CLI 接入用 CLI 返回的模型替换该线路的内置目录，独立的应用内 OAuth 沿用其本身的模型目录。已选模型必须存在于对应线路的有效清单。 [DSH LLM 适配契约](https://deepseek-harness.github.io/deepseek-harness/develop/practice/llm-adapter)
- Codex CLI 提供可见的模型 slug。Claude Code 的 Agent SDK 初始化响应提供模型选择值，也可提供实际请求 ID。Kimi Code CLI 提供配置中的模型别名和请求 ID。Qwen Code 的 ACP 会话提供可用模型和原生选择标识。后者应由 Qwen CLI 自身分派，现有宿主无 Qwen CLI 授权适配器。 [Claude ModelInfo](https://code.claude.com/docs/en/agent-sdk/typescript#modelinfo) [Kimi provider list](https://github.com/MoonshotAI/kimi-code/blob/1c142a007c/apps/kimi-code/src/cli/sub/provider.ts#L128-L139) [Qwen ACP 模型标识](https://github.com/QwenLM/qwen-code/blob/v0.26.9/packages/cli/src/utils/acpModelUtils.ts#L52-L94)
- 在隔离 Electron 冷启动观察到 Codex CLI 成功退出并只返回随 CLI 发布的清单。若原始模型清单与 `--bundled` 输出一致，则显示为暂不可用。Codex CLI 自己按当前授权验证内部缓存，应用不再单独读取缓存判断。 [Codex CLI 实现](https://github.com/openai/codex/blob/rust-v0.167.0/codex-rs/cli/src/main.rs) [Codex 目录来源及缓存](https://github.com/openai/codex/blob/rust-v0.167.0/codex-rs/models-manager/src/manager.rs)
- 宿主记录订阅接入来源。重扫只更新同账号的 CLI 接入，目录为空时保留授权并撤下宿主模型，下一次有效重扫可恢复。原有连接可以通过明确复用本机登录接入此流程。
- Kimi 的受管目录与可导入授权使用同一 `KIMI_CODE_HOME`。只接入与宿主订阅对应的文件凭据，Claude 文件授权跟随 `CLAUDE_CONFIG_DIR`。 [Kimi 数据目录](https://github.com/MoonshotAI/kimi-code/blob/1c142a007c/docs/en/configuration/data-locations.md#data-root-directory) [Claude 配置目录](https://code.claude.com/docs/en/settings)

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

- 输入范围：CLI 默认输出与随包清单相同，旁观缓存来自旧账号。另有 ID 相同但模型元数据不同的 CLI 输出。
- 性质：无法区分来源的随包清单返回空。CLI 输出具备不同元数据时保留其目录，即使模型 ID 相同。
- 属性用例：`plugins/plugins/omnimux/src/agents/model-source.test.js`
- 撤回后失败：对照旧提交，上一账号近期缓存使同值随包目录返回 `same-visible-id`，元数据不同的真实 CLI 结果被误判为空。2 项失败。
- 恢复后通过：2 项均通过，产品只消费 CLI 的输出，不读旧缓存作佐证。

### 已连接线路目录为空

- 输入范围：凭据和线路依然存在，CLI 有模型，宿主未能提供该线路的模型。
- 性质：设置跟随宿主目录显示空清单，模型失效时无需清除已保存偏好。
- 属性用例：`plugins/plugins/omnimux/src/agents/http.test.js`
- 撤回后失败：同一已连接样本让设置页仍返回 `cli-only`，预期为空。
- 恢复后通过：按当前实现运行同一用例，已连接设置与宿主均返回空清单，来源为 `unavailable`。

### CLI 连接重扫与来源隔离

- 输入范围：同账号和不同账号的 CLI 授权，来自 CLI 或应用内 OAuth 的宿主连接，旧连接未记录来源，非空或空的模型探测结果，以及本机 CLI 已退出授权。
- 性质：匹配的 CLI 接入重扫同步新增和撤下的模型。退出本机授权后，打开设置或重扫均撤下目录，保留宿主凭据以便重新接入。应用内 OAuth 与未知来源的旧线路需要显式选择本机登录才采用 CLI 清单。
- 属性用例：`plugins/plugins/omnimux/src/agents/http.test.js`
- 撤回后失败：在初次候选实现上，重扫返回退役模型，已连接的同账号 OAuth 路线被 CLI 模型覆盖。退出本机登录后，重扫或打开设置仍返回 `live`。
- 恢复后通过：重扫和重新选择用例均通过。退出本机登录时两处清单均为空且保留宿主凭据。

### 宿主设置保留 CLI 来源

- 输入范围：宿主读取 Codex、Claude Code 和 Kimi 分别保存为 CLI 或应用内 OAuth 的来源。
- 性质：真实设置服务读取保存值和有效值时都保留来源，支持普通打开设置后的目录撤下。
- 属性用例：`plugins/plugins/omnimux/src/reference-storage/scenario-coexist.test.js`
- 撤回后失败：固定版本的 DSH 设置读取将已保存的来源投影为空对象。退出本机登录后，普通设置入口仍保留旧模型。
- 恢复后通过：配置字典回归通过，实跑固定版本的设置投影也保留了三个来源。

### CLI 注册失败后的授权状态

- 输入范围：已存在的或全新的订阅、宿主目录注册失败、凭据写入失败、已有文本 API 绑定，以及导入期间另一授权提交新凭据、保存无关设置或配置同模型 ID 的 API 渠道。API 渠道接管发生在目录注册、文本绑定或凭据持久化时。
- 性质：先验证目录，再持凭据锁核对原记录并提交授权。失败恢复线路及仍由本次导入持有的绑定字段，保留其他授权、无关的设置变更及新写入的显式 API 渠道。
- 属性用例：`plugins/plugins/omnimux/src/agents/http.test.js`
- 撤回后失败：先写凭据再删除的候选会删除并发提交的 OAuth 凭据。按整个设置版本或整个文本配置比较时，导入失败会留下 CLI 绑定。仅验证模型 ID 时，导入会误报已连接并发配置的 API 渠道。
- 恢复后通过：凭据变化或 API 渠道接管返回 409，并恢复原文本绑定。存在先前凭据时，只有当前凭据仍是本次写入才恢复先前凭据。首次导入已落盘的授权保留 CLI 来源，显式 API 渠道保持优先。未完成持久化的导入不留下新授权。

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

- 输入范围：账号 A 未返回期间切换到账号 B 并导入、导入探测期间切换账号，以及同账号的旧清单晚于新的空清单返回。
- 性质：旧结果不得覆盖新账号或覆盖发起时间较晚的重扫结果。导入探测两端的账号不同则报告冲突，不写凭据及路线。
- 属性用例：`plugins/plugins/omnimux/src/agents/http.test.js`
- 撤回后失败：迟到扫描将 B 的路线改成 A 的模型。导入期间切换账号仍返回成功。同账号的迟到扫描把已撤下的模型加回宿主。
- 恢复后通过：HTTP 并发夹具通过，新账号的目录和凭据保持对应，新扫描撤下模型后宿主目录保持为空。

### CLI 配置目录与授权来源

- 输入范围：默认配置和显式配置目录分别有不同的已登录账号，或同一 Kimi 目录有多个提供方的文件授权。
- 性质：Kimi 和 Claude 只读取 CLI 选中的配置目录。Kimi 目录只与受管 Kimi Code 的文件授权配对。
- 属性用例：`plugins/plugins/omnimux/src/agents/cli-credential-import.test.js`
- 撤回后失败：默认配置的夹具仍返回授权，虽然 CLI 配置已指向另一个目录。Kimi 按文件修改时间选择时可能读到其他提供方的授权。
- 恢复后通过：自定义目录无匹配凭据时报告缺失，有匹配凭据时只选择该目录的受管授权。

### Kimi 登录状态

- 输入范围：默认或 `KIMI_CODE_HOME` 指定的目录各自持有模拟授权。
- 性质：登录状态读取与模型发现相同的目录。
- 属性用例：`plugins/plugins/omnimux/src/agents/auth.test.js`
- 撤回后失败：只有默认目录有凭据时，选择了独立目录的 CLI 仍被标成已登录。
- 恢复后通过：默认目录的凭据不会改变所选目录的登录状态，所选目录有凭据时才显示已登录。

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

## 旧标准变更

扫描测试原先允许未安装的 CLI 使用预设或本地文件推断的目录。现在只有通过版本探测的 CLI 才会探测模型。扫描用例检查四种 CLI 的安装状态、探测调用和模型来源，未安装的行必须为空。

- `plugins/plugins/omnimux/src/agents/local.test.js` :: `marks only the binaries that answer --version as installed`
- `plugins/plugins/omnimux/src/agents/model-source.test.js` :: `scanLocalAgents model provenance`
- `plugins/plugins/omnimux/src/agents/model-source.test.js` :: `names live and preset sources per row`

原有 Codex 用例从文件读取模型，命令失效时仍预期缓存或预设 ID。现由 CLI 命令决定目录，成功结果仍过滤隐藏、未标记、重复及不安全的 ID。命令失败、输出无效或与随包目录完全一致时返回空列表。Kimi 改用实际 CLI 返回的受管目录，Claude 改用初始化协议报告的具体模型 ID。

- `plugins/plugins/omnimux/src/agents/local.test.js` :: `probeAgentModels isolated file coverage`
- `plugins/plugins/omnimux/src/agents/local.test.js` :: `correctly extracts visibility === "list" models and filters out "hide" models`
- `plugins/plugins/omnimux/src/agents/local.test.js` :: `correctly parses models from kimi toml [models."..."] sections`
- `plugins/plugins/omnimux/src/agents/local.test.js` :: `falls back to the codex cache when the live debug command fails`
- `plugins/plugins/omnimux/src/agents/local.test.js` :: `prefers the live codex debug models catalog over the cache`
- `plugins/plugins/omnimux/src/agents/local.test.js` :: `probeAgentModels returns dynamic models from local cache/config`
- `plugins/plugins/omnimux/src/agents/local.test.js` :: `smoothly falls back to known preset models when config file is missing or corrupted`
- `plugins/plugins/omnimux/src/agents/model-source.test.js` :: `marks Codex cache rows live and a missing cache as preset`
- `plugins/plugins/omnimux/src/agents/model-source.test.js` :: `never marks Claude as live because the CLI publishes no model list`

Qwen 的文件解析用例原先枚举本地供应商设置，缺少列表时显示单个配置值或预设 ID。现按 ACP 目录验证多个供应商的原样 ID、畸形条目、配置选项及认证失败时的空列表，由 CLI 子进程夹具和 ACP 适配器用例共同覆盖。

- `plugins/plugins/omnimux/src/agents/model-source.test.js` :: `probeAgentModelsDetailed`
- `plugins/plugins/omnimux/src/agents/model-source.test.js` :: `qwenProviderModels`
- `plugins/plugins/omnimux/src/agents/model-source.test.js` :: `reads every declared provider model and ignores malformed entries`
- `plugins/plugins/omnimux/src/agents/model-source.test.js` :: `falls back to the single configured model when no provider list exists`
- `plugins/plugins/omnimux/src/agents/model-source.test.js` :: `refuses unsafe identifiers and empty settings`
- `plugins/plugins/omnimux/src/agents/model-source.test.js` :: `marks Qwen provider models as live`
- `plugins/plugins/omnimux/src/agents/model-source.test.js` :: `marks Qwen without a provider list as preset`

解析器仍覆盖缓存命中、过期及显式刷新。夹具改成异步 CLI 探测，补查同目录请求复用、不同目录隔离和较早结果迟到的场景。

- `plugins/plugins/omnimux/src/agents/model-source.test.js` :: `createAgentModelResolver`
- `plugins/plugins/omnimux/src/agents/model-source.test.js` :: `serves a cached probe and bypasses it on an explicit refresh`

设置原先接受预设目录来源，并将已保存但目录已撤下的模型加回选择器。设置现在接受 `live` 与 `unavailable`，选择器只列出当前目录成员。测试仍核对读取设置时保留已保存偏好。

- `plugins/plugins/omnimux/src/client/agent-live-view.test.js` :: `maps only the two Host-declared provenances`
- `plugins/plugins/omnimux/src/client/runtime-mode-obsolete-healing.test.js` :: `uses current host-discovered models and keeps an unmatched stored choice visible`

Codex 导入用例原断言路由只含显示名和 SSE 设置。新断言保留这两项并要求注册 CLI 的模型顺序。Kimi 不再以文件修改时间选择授权，改为验证受管文件和 CLI 选中的目录。

- `plugins/plugins/omnimux/src/agents/http.test.js` :: `POST /omnimux/agents/import-auth imports Codex grant, sets transport=sse, binds default model, and never leaks tokens`
- `plugins/plugins/omnimux/src/agents/cli-credential-import.test.js` :: `picks the newest valid credential file in ~/.kimi-code/credentials`
