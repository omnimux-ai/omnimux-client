# 安全策略

[English](SECURITY.md)

## 信任模型

目录响应是不可信远程数据。被目录收录、provider 徽章、仓库链接或显示在**可安装**中，都不代表安全审核、维护者身份验证、推荐或兼容性保证。

插件及其依赖树安装后会以用户权限作为本地代码运行。Market 不声称能够检查其中是否存在恶意行为。

## Package 操作边界

- 只有用户明确确认后才开始安装。
- 确认框展示 Host 解析出的 npm package、npm `latest` 稳定版本和当前 Profile。
- 不接受目录数据提供的命令、脚本、HTML、header、凭据或 package-manager argv。
- 自动安装要求唯一合法的 npm package 身份，并要求 npm 官方 `latest` manifest 声明合法的 `dsh.bundle.patch`。
- 来源提供的版本和验证结论不构成安装权限。
- Market package 修改仅委托给官方上游 `pluginManager`（`installBundle`、`setBundleEnabled`、`removeBundle`、`listBundles`、`listVersions`、`updateBundle`），不执行任意 `desktopPnpm` 命令。
- Renderer 在安装时提交来源/条目身份，在启用、停用、更新或卸载时提交经 `pluginManager.listBundles()` 校验的 package name；执行时不能自行选择任意 package name。
- 已安装清单来自官方插件管理器的 bundle 列表（仅保留社区插件），因此其他市场或 DSH CLI 安装的插件同样可见，并支持启用、停用、更新和卸载。
- Market 不创建安装 receipt、安装专用快照、重试、清理或回滚。恢复由 Desktop 的健康启动 checkpoint 与管理器自身在安装/更新失败时的恢复逻辑负责。
- Host 运行 HMR 时变更实时生效；管理器报告 `restart-required` 时仅在完成提示中说明，不签发重启许可也不会自动重启。
- **打开 DSH 终端**使用空 body，只负责打开 Desktop 终端，不会粘贴或执行界面中的命令。

这些规则限制操作权限和 package 身份，但不能让第三方插件变得安全。

## 目录来源

添加或选择来源是明确的本地操作。远程 manifest 不能自行启用、决定优先级、提供 adapter 代码或提供凭据。

生产环境来源请求仅允许 HTTPS 且不携带凭据，并限制重定向、超时、并发、解码后响应大小、条目数、嵌套和字符串长度。每次重定向和 DNS 目标都会检查 loopback、私有网络、link-local 和云 metadata 地址。JSON 必须先通过公开 Schema 再进入标准化。

同一时间只选择一个来源浏览。来源故障不会静默选择兜底、修改当前 Profile 或阻止 DSH Desktop 启动。

## 报告安全问题

请通过 [GitHub Security Advisories](https://github.com/omnimux-ai/omnimux-client/security/advisories/new) 或发送邮件至 [hello@omnimux.ai](mailto:hello@omnimux.ai) 私下报告可能的安全问题（全仓安全策略见根目录 [`SECURITY.md`](../../SECURITY.md)），并提供受影响版本或 commit、操作系统、复现步骤、预期影响，以及可安全分享的最小 proof of concept。

不要发送 secret 或个人数据，也不要为未修复漏洞创建公开 issue。普通 bug、目录修正和功能建议可以使用公开 issue tracker。
