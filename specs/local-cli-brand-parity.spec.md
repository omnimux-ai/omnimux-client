# 本机 CLI 品牌接入

## 验收

1. 从本机助手的设置和首次引导发现已安装的 Cursor Agent、Antigravity CLI 和 Grok Build。探测、授权和执行使用同一个已识别的可执行文件和配置目录。Grok Build 的 `agent` 别名不会被识别为 Cursor。
2. 由各 CLI 自己完成终端登录。授权未完成、目录为空、模型已被撤下或主聊天默认写入失败时，界面保留可恢复状态。目录就绪后，在主聊天选择该品牌的模型并发送首条消息，后端应使用所选的确切模型。
3. 本机文字工具独立保存。支持使用 CLI 默认模型或当前目录中的指定模型。断开一个主聊天线路只移除 OmniMux 对该线路的选择，不改变外部 CLI 登录和其他品牌的配置。
4. 在隔离桌面中用无凭据进程夹具验证三个品牌。检查亮色、暗色窄屏、打开的模型菜单、首次引导时所选模型下架的反馈，以及厂商 CLI 登出后普通扫描的状态。分别记录真实 CLI 协议探测、测试账号夹具和真实账号调用的证据范围。

## 研究和决定

- Open Design v0.27.3 的应用内第三方终端登录由 Antigravity 调用外部 CLI 完成。Cursor 有独立登录状态检查，Grok Build 的登录由其 CLI 管理。注册表还包含仅执行和 MCP 接入方式。本次覆盖设置中可发起或核验 CLI 账户登录的新增品牌，以及 Cursor 的 Grok Build 迁移入口。[终端登录路由](https://github.com/nexu-io/open-design/blob/2fadcd53cdd628e4e5f771f31a7298c15a288658/apps/daemon/src/routes/daemon.ts) [运行适配器](https://github.com/nexu-io/open-design/tree/2fadcd53cdd628e4e5f771f31a7298c15a288658/apps/daemon/src/runtimes/defs)
- Cursor、Antigravity、Grok Build 均提供 ACP stdio。实测 Grok Build 同时可由 `grok` 和 `agent` 启动。优先使用可识别的厂商程序名与版本，由各品牌配置启动方式。共用 ACP 会话、模型目录、文本流和取消，避免把品牌命令散落到 Host 与界面。[Cursor ACP](https://cursor.com/blog/jetbrains-acp) [Antigravity ACP](https://antigravity.google/docs/ide/extensions/acp/) [Grok Build ACP](https://docs.grok.com/build/cli/headless-scripting#acp)
- ACP 模型选项由当前 CLI 会话报告。测试未知选项 ID、无目录、登录失败、取消和模型切换拒绝。主聊天以实际 DSH 会话目录为准。第三方 CLI 继续保管自身授权，OmniMux 保存的是线路选择。[ACP 会话选项](https://agentclientprotocol.com/protocol/v1/session-config-options)

## 实现边界

- 本机程序使用 Hub 已有的启动路径和环境。登录状态、CLI 模型目录和主聊天目录各自提供可观察的状态。
- 新增品牌的设置沿用本机助手卡片、模型选择与重试。旧 Qwen 主聊天设置继续生效。现有 Codex、Claude Code 和 Kimi 的订阅导入沿用当前路径。
- 接入用途为纯文字。ACP 只声明文本所需能力，权限请求不获准，没有工作区文件、终端或 MCP 接口。会话在临时目录启动并有可取消的时限。

## 回归验证

### 登录状态与聊天连接

- 输入范围：三家 CLI 已安装，曾返回模型目录，授权状态随后变为已登出。
- 性质：已知登出时，目录隐藏，直接发起接入也被拒绝，主聊天默认保持原样。单独核对了 Qwen 的存量设置和现有订阅入口。
- 属性用例：`plugins/plugins/omnimux/src/agents/http.test.js`
- 撤回后失败：三家夹具各出现一次连接状态断言失败，接口可能返回成功或目录超时，未按授权状态拒绝。
- 恢复后通过：相同的 Cursor、Antigravity 和 Grok 连接用例均通过，接口返回 409。

### 首次引导中模型下架

- 输入范围：在包含两个模型的目录中选中其一，连接前刷新目录并移除已选模型。
- 性质：控件保留明确选择并标记不可用，提交仍核验所选模型，主聊天保持原默认。核对了主聊天专用连接、独立文字设置和已有订阅首次引导的相邻提交入口。
- 属性用例：`plugins/plugins/omnimux/src/client/NativeRuntimeSetup.behavior.test.mjs`
- 撤回后失败：首次引导的控件回到空值，服务端允许用目录里的另一个模型继续连接。
- 恢复后通过：控件保留并禁用下架条目，提交精确模型标识，服务端返回 422，首次引导不通过。

### 外部登出与目录缓存

- 输入范围：CLI 程序和启动配置未变，授权状态从已登录变为已登出，模型目录先前已有结果。
- 性质：普通设置扫描重新核验 ACP 授权。已登出时隐藏设置和聊天模型。主聊天后台查询在五秒后重新核验，并发读取共用一次探测。
- 属性用例：`plugins/plugins/omnimux/src/agents/local.test.js`
- 撤回后失败：普通扫描与五秒后的后台读取复用已登录目录。三家 HTTP 夹具在已登出时仍返回旧的本机模型。
- 恢复后通过：相同的两个读取时序与三个 HTTP 用例均通过。普通扫描返回已登出及空模型，后台在到期后重新核验。

### 更新检查的启动次数

- 输入范围：普通和手动刷新更新状态，且已安装能报告 ACP 目录的 CLI。
- 性质：更新检查读取已安装版本。授权、模型和更新状态分别使用所需数据，单次手动扫描只查询一次 ACP 目录。
- 属性用例：`plugins/plugins/omnimux/src/agents/local.test.js`
- 撤回后失败：设置扫描随后执行更新检查，两个 ACP 夹具都多执行一次目录探测。
- 恢复后通过：同一用例读取两个正确的版本，版本检查没有增加 ACP 调用次数。HTTP 回归核对普通与手动更新检查共用此入口。

### 终端登录与程序身份一致

- 输入范围：CLI 只提供别名，路径及配置目录包含空格、引号或 shell 字符，程序也可被相同版本的新文件替换。
- 性质：探测、终端登录和模型目录使用已验证的程序和配置。相同程序并发探测共用结果，程序替换会更新身份和模型目录。
- 属性用例：`plugins/plugins/omnimux/src/agents/local.test.js`
- 撤回后失败：鉴别探测重复调用版本命令，相同版本替换仍返回旧目录，手动终端命令未找到别名夹具。
- 恢复后通过：三条断言通过，生成的 POSIX 登录命令实际执行了别名夹具并保留配置。PowerShell 命令用本机 PowerShell Core 验证了参数解析和环境恢复。

### 多品牌模型目录读取

- 输入范围：多个已接入品牌，DSH 枚举每家模型后分别解析详情，后续刷新可能撤下单个模型或清空目录。
- 性质：一次枚举共用该次目录结果，每个设置扫描读取一次聊天目录。重新枚举和发送消息按当前目录验证明确的模型选择。
- 属性用例：`plugins/plugins/omnimux/src/agents/acp-cli.test.js`
- 撤回后失败：设置扫描重复读取聊天目录，DSH 在每家 16 个模型、三个品牌的夹具下读取模型目录 51 次。
- 恢复后通过：同一 DSH 夹具读取 3 次，刷新后移除的模型与空目录均按当前结果处理。

### 并发提交聊天默认模型

- 输入范围：旧接入请求等待程序探测或聊天目录时，另一项接入确认当前默认或改用其他品牌。还覆盖主聊天直接切换默认、切回原值，以及把不同的会话模型切换到全局默认。
- 性质：发起接入时记录当前默认与写入版本。等待中的提交遇到另一项默认选择后返回 409，保留先完成的选择。
- 属性用例：`plugins/plugins/omnimux/src/agents/http.test.js`
- 撤回后失败：较早的 Cursor 请求等待目录时，Grok 已完成默认设置。Cursor 恢复后返回 200，默认被覆盖。
- 恢复后通过：五种交错时序均返回 409，保留主聊天最后保存的选择。DSH 设置版本覆盖切回原值的情况，会话选模事件覆盖全局配置未变的情况。

### 模型就绪按线路核验

- 输入范围：目标 CLI 已安装、授权并报告可选模型，同时另一家已启用的目录调用尚未返回。
- 性质：只使用主聊天共用的 DSH 模型服务查询并解析目标线路，其他线路的未完成查询不阻塞该线路接入。
- 属性用例：`plugins/plugins/omnimux/src/agents/http.test.js`
- 撤回后失败：等待全量目录导致 Grok 连接四秒后返回 503。独立复现用 DSH 会话目录实测另一线路延迟 4.5 秒时结果相同。
- 恢复后通过：夹具仅查询并解析 Grok 的确切模型，未查询另一条尚未就绪的线路，连接返回 200。

### 默认模型的排队写入

- 输入范围：CLI 接入还在读取目标目录，所请求模型已经是当前默认。主聊天随后选择另一个模型，并进入 DSH 配置写队列。
- 性质：在 DSH 的同一个配置写锁内核对期望选择并更新。较早的 CLI 请求若发现已提交值发生变化，返回 409。
- 属性用例：`plugins/plugins/omnimux/src/agents/http.test.js`
- 撤回后失败：锁外核对通过，旧 Cursor 写入排在更新的 Grok 写入之后并覆盖其结果，连接返回 200。
- 恢复后通过：已是默认的 Cursor 也进入写队列核对版本，等候 Grok 写入后返回 409。即便队列中的写入没有修改配置，排队期间收到的新会话选模仍使旧接入返回 409。

### 浏览器授权等待期间的默认模型

- 输入范围：浏览器授权已打开并等待用户，期间用户改用另一个主聊天默认模型，随后授权完成。
- 性质：授权尝试保留发起时的预期默认，授权完成后按同一写入冲突规则处理。
- 属性用例：`plugins/plugins/omnimux/src/agents/http.test.js`
- 撤回后失败：Codex 授权完成时重采默认模型，覆盖期间已保存的 Grok 选择。
- 恢复后通过：登录回传产生线路设置冲突，Grok 默认仍有效。

### 目录变化与后台刷新

- 输入范围：所选模型在 DSH 目录中仍可用，同线路另一个模型移出目录，同时全量工具目录尚未刷新完成。
- 性质：针对明确选择按目标 DSH 目录判断，聊天接入完成后工具目录独立刷新。
- 属性用例：`plugins/plugins/omnimux/src/agents/http.test.js`
- 撤回后失败：完整目录对比阻塞仍可用的 Grok 模型。补充探针确认即便目标已保存，未完成的全量快照也阻塞旧的成功响应。
- 恢复后通过：同一夹具在释放全量目录前返回 200，确切的 Grok 模型已保存。

## 旧标准变更

- `plugins/plugins/omnimux/src/client/NativeRuntimeSetup.behavior.test.mjs` :: `initial pending agent scan renders 4 skeleton cards instead of empty state and converges once resolved`
  - 原断言固定为四张骨架卡。扩充到七个已知品牌后，断言改为每个注册品牌保留一个骨架位，继续验证首次加载不会闪出空状态且能完成加载。
- `plugins/plugins/omnimux/src/client/NativeRuntimeSetup.behavior.test.mjs` :: `pending first scan reserves its loading state until the first response`
  - 原断言在首个响应之前固定保留四张骨架卡。新断言使用注册表数量，继续检查请求中的占位和响应后的状态转换。
- `plugins/plugins/omnimux/src/client/agent-live-view.test.js` :: `reserves 4 skeleton slots matching the known local CLI set`
  - 原断言固定为四个槽位。新断言核对骨架位与品牌表同源，新增品牌后与已注册数量一致。
- `plugins/plugins/omnimux/src/client/agent-scan-loading.e2e.test.js` :: `reserves 4 skeleton cards during initial scan without empty flash, matches dark/light geometry, and recovers from errors`
  - 原用例在加载、完成、重扫和错误重试中固定检查四张卡。浏览器用例改按品牌表构造数据及预期数量，保留亮暗几何、无空态闪烁和错误恢复断言。
- `plugins/plugins/omnimux/src/client/runtime-mode-obsolete-healing.test.js` :: `uses current host-discovered models without listing a removed choice`
  - 原断言把所有入口的下架模型都归为空值。普通文字设置继续显示 CLI 默认项，首次引导保留已选模型并标记不可用。React 行为测试和隔离桌面分别核对两个入口的选择与提交。
- `plugins/plugins/omnimux/src/client/runtime-mode-obsolete-healing.test.js` :: `stages a model choice locally and submits it through the Host on continue`
  - 原断言要求只提交目录仍包含的值。新断言要求按入口提交已暂存值，保留 Host 提交流程，并对下架的首次引导选择实测 422。
- `plugins/plugins/omnimux/src/agents/http-refresh.test.js` :: `does not let the update check read a stale scan`
  - 保留原有强制刷新断言，并核对更新检查使用仅版本路径，ACP 夹具覆盖不增加模型探测次数的结果。
- `plugins/plugins/omnimux/src/agents/local.test.js` :: `marks only the binaries that answer --version as installed`
  - 原断言列出四个已知 CLI。追加三个新增品牌的扫描行，仍只有回应版本命令的夹具被视为已安装。
- `plugins/plugins/omnimux/src/agents/http.test.js` :: `GET /omnimux/agents/updates forwards ?refresh=1 and only then`
  - 保留普通请求和手动刷新原断言，并核对两种更新请求都使用仅版本路径。
