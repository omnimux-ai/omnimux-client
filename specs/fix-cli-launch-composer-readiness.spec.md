# CLI 启动配置与主聊天接入判定

## 验收

1. 启动隔离桌面 Dev，使用 GUI PATH 之外的测试 CLI。助手列表读到该程序的版本，登录调用执行同一绝对路径。主聊天连接前后，显式选择本机助手文字线路都可收到同一 CLI 进程返回的测试文本。
2. 在隔离桌面 Dev 完成测试 CLI 登录并复用授权。主聊天目录没有该订阅渠道的模型时，引导页保留重试入口。目录就绪后，主聊天可以打开模型菜单、选择该渠道的模型并发送首条消息，收到模拟响应。
3. 检查打开的模型菜单在亮色、暗色和窄视口下可操作。验证调用使用模拟 CLI 授权和模拟模型响应。

## 实现边界

- 安装探测、模型和授权探测、登录和文字执行共享可执行文件解析与扩展 PATH。macOS 的后台登录以参数向量调用 CLI，Terminal 回退沿用该路径、宿主 HOME 和登录 Profile。CLI-only 工具选择继续支持恢复 CLI 默认模型。
- 本机凭据导入、原生 OAuth、继续和重试都读取 DSH `session/modelCatalog` 中所选渠道的模型组。复用 CLI 授权先验证并注册对应账号的 CLI 模型，Qwen Code 使用 ACP 模型目录。已注册渠道的模型尚未在主聊天可选时，保留授权和重试入口。
- 调用 `POST /omnimux/agents/select` 可用 `requireComposer: true` 要求主聊天模型就绪后才报告连接成功。已安装的本机文字工具可以用 `requireComposer: false` 独立保存。显式空 `model` 恢复 CLI 默认值。
- 主聊天默认模型在本机助手设置保存后写入。遇到版本冲突或 OAuth 在模型检查期间取消时，保留此前的默认模型。默认模型写入开始后，OAuth 按写入结果完成接入。
- 常规设置读取本机 CLI 模型目录，可单独保存文字工具。显式使用本机线路时，执行遵循所保存的 CLI 和模型，设置页授权或重试主聊天保留这项选择。默认模型保存失败后，返回或重开引导仍可恢复连接。[本机 CLI 接入契约](../plugins/docs/contracts/local-agent-connection.md)

## 回归验证

### GUI 环境找到 CLI 后，登录或执行使用了另一套解析

- 输入范围：GUI PATH 含系统目录，CLI 装在用户 bin 或 nvm bin。测试路径包含空格和单引号，CLI 启动还需要从该目录找到其辅助命令。
- 性质：已发现的可执行文件和扩展 PATH 用于后续登录和文字执行。CLI 子进程返回的文字可经产品入口收到。
- 属性用例：`plugins/plugins/omnimux/src/agents/local.test.js`
- 撤回后失败：固定用例，进程内撤回登录参数向量和文字执行的启动配置。登录走了按命令名启动的 shell，文字执行使用了未解析的命令名。此前实际子进程复现返回 ENOENT。
- 恢复后通过：同一输入范围校验两个安装布局中版本探测和执行传给进程的绝对路径与 PATH。隔离 macOS Dev 的本机文字入口运行测试程序并收到回复。`plugins/plugins/omnimux/src/agents/auth.test.js` 验证后台和 Terminal 参数，并校验 Terminal 清除自己的 Profile 覆盖项。
- 实际 Codex 进程检查发现，管道标准输入未关闭时会等待输入，非 Git 工作目录也会阻断文字任务。执行用例检查标准输入关闭、非 Git 启动参数和临时目录清理。已安装的 Codex CLI 分别使用默认和指定模型，均收到本地隔离服务的模拟回复。

### 主聊天模型目录为空时仍报告授权接入成功

- 输入范围：有效模拟授权，Host 路由已经注册 CLI 模型，主聊天的目标渠道目录先为空，另一个渠道可用。随后目标渠道出现一个可选模型。
- 性质：只有目标渠道的主聊天模型就绪才报告连接成功并绑定默认模型。已存授权可直接重试，模型选择引导保留到就绪。
- 属性用例：`plugins/plugins/omnimux/src/agents/http.test.js`
- 撤回后失败：固定 HTTP 用例，临时改用路由注册表判定主聊天是否可用。导入接口错误返回 HTTP 200，违反空主聊天目录应返回 503 的断言。
- 恢复后通过：同一 HTTP 用例通过。`plugins/plugins/omnimux/src/client/NativeRuntimeSetup.behavior.test.mjs` 确认列表为空时不保存引导结果，保留重试入口。
- 相邻路径：导入和 OAuth 的固定设置冲突用例在修复前收到接入成功，修复后保留授权和原默认模型。常规设置用例验证 `model: ""` 可独立保存，重试只设置主聊天。默认写入错误用例验证失败响应，并模拟设置稍早到达界面，确认引导保留错误状态。
- 评审补测：主聊天目录为空时，HTTP 同时保留本机 CLI 模型以供工具设置选用。导入耗尽设置重试后明确返回 409。OAuth 的并发用例暂停默认写入，确认迟到的取消保持进行中，最终以写入结果结算。
- 文字执行补测：订阅线路有模型或暂不可用时，显式保存本机 CLI 后的文字请求均选择本机进程。退役模型停止列出，设置保存提交界面显示的默认选项。
- 指定本机文字模型前核对 CLI 当前目录。无效或退役模型返回可恢复错误，保留之前的设置。
- 已授权主聊天且本机 CLI 显示已退出时，保存本机文字工具会先启动 CLI 登录，待登录后才保存。
- 浏览器授权只在同一入口使用相同参数时继续原尝试。回归覆盖首次引导与常规设置使用相同登录方式时仍各自应用所选操作。
- 常规设置连接主聊天时，保留仍可选的同渠道聊天默认模型。本机工具的模型选择继续独立保存。
- 对于仅账号授权的助手，「设为聊天默认」应用主聊天目录中的显式选择，选中模型撤下时保留原默认。自动选择时沿用仍可选的当前默认模型。
- Qwen 本机文字执行沿用 CLI 的输出控制。回归确认执行指定模型时即使收到宿主侧的输出上限，也能完成本机请求。

## 旧标准变更

- `plugins/plugins/omnimux/src/agents/auth.test.js` :: `runs the login in a background pseudo-terminal without opening Terminal`
  - 原用例要求 PTY 包装登录 shell。后者会按 PATH 二次查找 CLI。替换后的用例仍检查 PTY、参数、日志和进程分离，并核对直接启动解析后的 CLI。
- `plugins/plugins/omnimux/src/client/runtime-mode-obsolete-healing.test.js` :: `keeps model writes in the continue flow`
  - 原用例要求客户端二次写入 `runtimeAgentModel`。Host 已在 `/agents/select` 保存校验后的模型。替换断言核对设置界面提交模型，HTTP 和界面用例共同验证保存结果和空值语义。
- `plugins/plugins/omnimux/src/client/runtime-mode-obsolete-healing.test.js` :: `uses current host-discovered models without listing a removed choice`
  - 原用例检查选择器直接读取共享模型字段。当前按用途读取两个 Host 目录，保留退役模型不可选的断言，并补测主聊天目录为空时仍可选择本机模型。
- `plugins/plugins/omnimux/src/agents/llm-route-sync.test.js` :: `activates openai-codex with transport=sse, preserves providers.omnimux, and saves default model`
  - 原用例要求路由激活函数直接保存主聊天默认值，导致助手设置冲突时出现部分写入。激活用例改为验证返回的默认模型，HTTP 导入、OAuth 和重试覆盖保存顺序、成功结果和冲突拒绝。
- `plugins/plugins/omnimux/src/agents/http.test.js` :: `applies a refreshed CLI catalogue, withdraws an empty list, and rediscovers models`
  - 原用例要求撤下全部模型时仍报告已连接。现核对模型清空后回到待连接，保留授权，并在重新发现模型后恢复。
- `plugins/plugins/omnimux/src/agents/http.test.js` :: `connects Qwen using its opaque CLI model ID and releases only the host route on disconnect`
  - 初次开启 ACP 路由时增加一次目录更新事件，让主聊天开始读取模型。用例核对连接与重新扫描各发出一次更新，并保留原有模型 ID 和断开断言。
- `plugins/plugins/omnimux/src/agents/http.test.js` :: `restores settings and route when the prepared CLI grant cannot be stored`
  - 加入已经显式选择本机 CLI 的档案。保留失败后恢复整份原设置、路由和凭据的断言，同时覆盖新执行选择的回滚。
- `plugins/plugins/omnimux/src/agents/local.test.js` :: `returns one declarative command per CLI, with -- ending option parsing`
  - Codex 的精确参数增加允许非 Git 工作目录的选项。其他参数和提示词边界保持校验。
- `plugins/plugins/omnimux/src/agents/local.test.js` :: `safely validates model parameter and ignores injection risks or invalid names`
  - 同步 Codex 的非 Git 参数，继续断言未验证的模型不能变成参数。显式选择的无效模型在保存或执行前被拒绝。
