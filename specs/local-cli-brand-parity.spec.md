# 本机 CLI 品牌接入

## 验收

1. 从本机助手的设置和首次引导发现已安装的 Cursor Agent、Antigravity CLI 和 Grok Build。探测、授权和执行使用同一个已识别的可执行文件和配置目录。Grok Build 的 `agent` 别名不会被识别为 Cursor。
2. 由各 CLI 自己完成终端登录。授权未完成、目录为空、模型已被撤下或主聊天默认写入失败时，界面保留可恢复状态。目录就绪后，在主聊天选择该品牌的模型并发送首条消息，后端应使用所选的确切模型。
3. 本机文字工具独立保存。支持使用 CLI 默认模型或当前目录中的指定模型。断开一个主聊天线路只移除 OmniMux 对该线路的选择，不改变外部 CLI 登录和其他品牌的配置。
4. 在隔离桌面中用无凭据进程夹具验证三个品牌。亮色、暗色窄屏和打开的模型菜单均要检查。分别记录真实 CLI 协议探测、测试账号夹具和真实账号调用的证据范围。

## 研究和决定

- Open Design v0.27.3 的应用内第三方终端登录由 Antigravity 调用外部 CLI 完成。Cursor 有独立登录状态检查，Grok Build 的登录由其 CLI 管理。注册表还包含仅执行和 MCP 接入方式。本次覆盖设置中可发起或核验 CLI 账户登录的新增品牌，以及 Cursor 的 Grok Build 迁移入口。[终端登录路由](https://github.com/nexu-io/open-design/blob/2fadcd53cdd628e4e5f771f31a7298c15a288658/apps/daemon/src/routes/daemon.ts) [运行适配器](https://github.com/nexu-io/open-design/tree/2fadcd53cdd628e4e5f771f31a7298c15a288658/apps/daemon/src/runtimes/defs)
- Cursor、Antigravity、Grok Build 均提供 ACP stdio。实测 Grok Build 同时可由 `grok` 和 `agent` 启动。优先使用可识别的厂商程序名与版本，由各品牌配置启动方式。共用 ACP 会话、模型目录、文本流和取消，避免把品牌命令散落到 Host 与界面。[Cursor ACP](https://cursor.com/blog/jetbrains-acp) [Antigravity ACP](https://antigravity.google/docs/ide/extensions/acp/) [Grok Build ACP](https://docs.grok.com/build/cli/headless-scripting#acp)
- ACP 模型选项由当前 CLI 会话报告。测试未知选项 ID、无目录、登录失败、取消和模型切换拒绝。主聊天以实际 DSH 会话目录为准。第三方 CLI 继续保管自身授权，OmniMux 保存的是线路选择。[ACP 会话选项](https://agentclientprotocol.com/protocol/v1/session-config-options)

## 实现边界

- 本机程序使用 Hub 已有的启动路径和环境。登录状态、CLI 模型目录和主聊天目录各自提供可观察的状态。
- 新增品牌的设置沿用本机助手卡片、模型选择与重试。旧 Qwen 主聊天设置继续生效。现有 Codex、Claude Code 和 Kimi 的订阅导入沿用当前路径。
- 接入用途为纯文字。ACP 只声明文本所需能力，权限请求不获准，没有工作区文件、终端或 MCP 接口。会话在临时目录启动并有可取消的时限。
