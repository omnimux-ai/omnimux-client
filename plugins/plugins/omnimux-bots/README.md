# OmniMux Bots

启用内测插件后，首页左侧的 Bots 与项目并列。项目区域复用原生工作区树。点 Bot 名打开主对话，点任务名打开独立的 DSH 对话。在对话标题栏打开「Bot 详情」可以查看任务和分段，续开或结束空闲的任务。续开时使用新的 Session，已结束的分段仍可打开阅读。两段的聊天上下文分别由原生 Session 提供。

## 装载

[Alpha 内测插件](../../../app/config/plugin-tiers.json)不打入正式桌面安装包与市场索引，声明 `"private": true` 与 `"listedByDefault": false`，服务端在 `production` 渠道自动跳过装载。全新 Profile 与正式包默认不包含 Bots。本地研发可从合入后的主线在 `app/` 运行 `corepack yarn omnimux:sync omnimux omnimux-bots`，再运行 `corepack yarn omnimux:restart dev` 在 Dev 环境启用。启用后可在插件管理中关闭，已配置好的本地研发 Profile 会在手动触发按需同步时更新。

Bot Host 和侧栏组合要求当前捆绑的 DSH `0.3.0-alpha.1` 源提交 `741a7ae`。运行时的发布信息或工作区插槽结构不匹配时，侧栏使用原生工作区树。

## 会话与任务

重启后，群聊消息可能先于 DSH 会话目录恢复。群聊会先尝试连接已有会话。若会话尚未列出，会刷新目录，并在该会话出现后自动接入原生输入框。取得会话引用后，还会检查历史消息流是否打开。目录刷新后仍找不到会话、首次打开失败或连接中断时，保留群聊记录并提供「重试」。切换群聊或关闭视图会释放原会话和等待中的订阅。

[Host 领域服务](src/host/index.js)通过 StorageDomain 持久化 Bot、任务、分段和请求回执。新建 Bot 时选择已登记的目录。Host 按该目录创建独立 Session 并保存实际 Session ID，项目的新建会话仍按工作区成员查找可复用草稿。Hub 根据归属索引投影项目列表，并由有权限的桌面或浏览器窗口通过 [HTTP](../omnimux/src/host/bot-http.js) 读取变更。

任务的原生执行、模型选择、提问和审批由 DSH 提供。Bot 主会话的 Agent 可调用 `omnimux_bot_start_task` 委派任务。DSH 工具注册表按 Agent 当前的 Bot、任务或群组归属提供对应工具。项目会话和无 Agent 上下文的调用看不到这些工具。工具和新建任务界面调用同一个状态服务。Bot 身份、提示词和任务说明进入原生交互链路，任务输出留在对应会话中。

DS Bot v0.4.3 的 [线程源码](src/vendor/threads.js) 负责 `foreground:<botId>` 和 `task:<taskId>` 的解析与分段切换，按其 [Apache-2.0 许可](src/vendor/LICENSE) 和 [NOTICE](src/vendor/NOTICE) 分发。Host 的逻辑地址投递通过 `expectedSessionId` 固定原始收件方。对于回执中断的请求，使用同一请求 ID 检查原始 Session 的持久化记录。未确认时返回 `unknown-delivery`，避免再次唤醒或重定向到其他 Session。

插件启用时，已结束或续开的分段只读。任务运行中或原生收件箱仍有待处理消息时，Host 拒绝结束与续开。重启后尚未打开任务时，Host 通过 DSH 持久化投影核对收件箱。任务会话已加载时，Host 等原生日志落盘后再提交结束或续开。固定 DSH 版本会在写入会话日志前同步准备 `session/event` 回调。Host 在该时点拒绝旧分段的新入队，原生客户端保留发送失败的草稿。

任务创建的回执丢失时，在原标签页用相同内容重试会沿用请求 ID，标签页只保存输入摘要和待确认 ID。项目正文搜索由宿主先按 Session 归属限定范围，再用 DSH 全文索引排序。

从任务栏继续发送时，同一标签页重试同一份追问沿用请求 ID。HTTP 调用方也可传入 `requestId`，以原任务、正文及投递方式重试。回执中断时，Host 从原 Session 核对已保存的消息。无法确认时返回 `unknown-delivery`。结束与停止同时发生时，已提交的终态用于任务快照和协调工作结果。

## 群聊发送与恢复

- 原生群聊以原 Session 和原生消息标识识别一次发送，支持正文和原生附件。发送失败时可在原群选择「重试发送」。Host 按 `POST /omnimux/bots/groups/:id/relay-retry` 中的 `id` 核对原始输入并沿用原标识。已有群账本回执时，只补缺失的原生会话记录。原会话已轮换、或输入和回执均无法核实时，重试不会改投到其他会话。
- HTTP 发送通过 `POST /omnimux/bots/groups/:id/post` 接收 `text`、`to`、`intent` 和可选 `requestId`。Agent 工具 `omnimux_bot_group_post` 使用可选 `request_id`。相同身份下用同一 ID 重试，已入账时返回原消息序号和 `replay: true`。同一 ID 改动内容会返回 `conflict`，主动再发相同文字时使用新的 ID。
- Host 先持久化群消息，再发布群聊更新并发起成员投递。群账本和群状态序号不一致时会对账，避免覆盖历史行。发送回执确认群消息已保存，成员执行结果由各自投递和工单状态反映。
- 冷启动保留有效的依赖等待。对于尝试过的群投递，Host 依据原 Session 及原投递标识核对。可证实完成的投递补回结果，运行中的投递续接原会话。唤醒空闲会话前检查待处理队列，只有原消息单独排队时才唤醒。还有其他输入时保留顺序并转待核验。只有新格式记录中尚未尝试的群投递意图会自动重试。旧记录缺少投递依据时保留历史，含潜在工具副作用或结果不明时转为待核验。群聊中的「核对投递」只检查原会话证据，仍无法确认时继续保留待核验状态。

宿主会在执行首步前出错或保留收件箱取消时，把已经认领的原消息放回队首。插件保留该投递供核验，避免自动重复执行。如果宿主后来处理了这条原消息，可以在原群核对并补回结果。崩溃后，只有宿主重新挂载原会话并实际恢复了待处理的原消息，才能按队列规则继续。

## 委派答复与结果

`omnimux_bot_answer_work` 先保存反问答复，再按实际状态说明工单是否正在执行、排队、待核验、失败或仍在等待。调度器根据原会话与投递记录继续处理新答复，并清除已经失效的等待关系。普通委派的父任务可以先接收已完成的子任务结果，同时保留暂停子任务的等待关系。群工单继续等待全部有效依赖，独立后台任务继续在各自的 DSH 会话中执行。

普通委派被宿主退回原队列时进入待核验，从其他工单继续整条委派链时会跳过该项。直接在该项选择「继续」时，若原会话已有确定结果就补记结果。若原消息独占空闲队列则只唤醒这个原项。其他输入尚未处理时保留原顺序。

群内委派先写入群账本，再一起登记子任务和必需等待。成员忙碌时，排队时间也计入 15 秒的工具等待上限。工具返回 `working` 表示委派仍待完成，接收方可能还在处理上一条消息。重启时能确定委派尚未投递的，父任务会收到中断失败结果。

## 本地 CLI 智能体与 MCP 审批桥

`omnimux-bots` 支持以本地 CLI（Claude Code、Codex CLI、22 个内置 ACP CLI 及自定义 `local-acp-<id>`）和隔离 Profile 运行 Bot。插件启动零子进程探测，运行期以 `cleanEnv()` 剥离宿主密钥与 `OMNIMUX_*`/`DSH_*` 环境变量，经回环 Streamable HTTP/stdio MCP（服务名 `omnimux_bots`）复用 `omnimux_bot_*` 工具并通过第 28 号工具 `omnimux_bot_approve_cli_action` 桥接权限审批；用户可经团队设置面板或插件详情页管理本地 CLI 与隔离 Profile。

## 验证

```sh
corepack pnpm --filter omnimux-bots build
corepack pnpm --filter omnimux-bots test
node ui-demo/bots-projects/build.mjs --verify-vendor
```

[实施规格与验收项](../../../specs/bots-projects-demo.spec.md) | [M6 本地 CLI 规格](../../../specs/bots-m6-local-cli.spec.md)
