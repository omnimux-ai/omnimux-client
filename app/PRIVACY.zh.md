# OmniMux 桌面端隐私政策

[English](PRIVACY.md)

- **版本：** 2.1
- **生效及最近更新日期：** 2026 年 12 月 31 日

> OmniMux 全仓权威隐私政策（覆盖桌面壳、产品插件、内置云端资产、官方通道与 BYOK 端点）见根目录 [`../PRIVACY.md`](../PRIVACY.md)（[简体中文](../docs/PRIVACY.zh-CN.md)）。

本页汇总 `app/` 桌面端工作区相关的隐私边界。OmniMux 由 **OmniMux 项目团队**（`https://omnimux.ai`、[`omnimux-ai/omnimux-client`](https://github.com/omnimux-ai/omnimux-client)）独立维护，是独立开源项目，与 DeepSeek 及 Anywhere Labs 均不存在隶属、合作、授权或背书关系。

隐私咨询或权利请求请发送至 [hello@omnimux.ai](mailto:hello@omnimux.ai)。请勿在公开 GitHub Issue 中提交安装标识、日志、凭据或个人信息。

## 桌面壳数据边界摘要

- **默认本地优先：** Profile、设置、工作区、会话、日志和崩溃转储默认保存在本机 `~/.omnimux` 目录（Electron 用户数据位于 `~/.omnimux/electron-user-data`，系统应用数据目录仅保存数据目录指针），与本机已有的 `~/.dsh` 目录相互隔离。
- **官方版本检查：** 打包后的客户端会在启动约 30 秒后、此后约每 6 小时（带 ±20% 抖动）或手动点击 **检查更新…** 时请求带 Ed25519 签名的 `GET https://dl.omnimux.ai/api/desktop/v2/<channel>.json` 与 `.sig`。请求显式携带 `Accept: application/json`、`X-OmniMux-Installation-Id`（保存在 `~/.omnimux/electron-user-data/identity/installation-id` 下的本地随机 UUID v4）、`X-OmniMux-Version` 与 `X-OmniMux-Channel`（如 `stable` 或 `beta`）。打包后的 Linux 构建仅提示新版本（自动下载安装仅支持 macOS 与 Windows）。版本检查无需登录，不会主动附带提示词、文件、工作区路径、会话内容或 API Key。
- **安装包下载：** 从 `https://dl.omnimux.ai` 或 GitHub Releases 下载安装包不会附带 `X-OmniMux-Installation-Id`，但托管与 CDN 基础设施会收到常规网络元数据（IP 地址、请求时间、请求路径）。
- **诊断报告导出：** 诊断 JSON 报告（`omnimux-diagnostics-*.json`）仅在你主动选择 **导出诊断信息…**（或在恢复助手中导出）时于本地生成，绝不会自动上传；内容含脱敏状态、日志与 Crashpad minidump 元数据清单（不嵌入原始 `.dmp` 文件），对外分享前请自行检查。
- **桌面使用统计与脱敏漏斗计数：** 默认开启，可在 **设置 → 通用 → 隐私与统计** 一键关闭（立即停止云端发送并清空待发队列），或设置 `OMNIMUX_ANALYTICS_DISABLED=1`（或 `true`）强制关闭。仅在配置站点编号且开关开启时向 Umami 发送脱敏的启动、工作台标签页停留、工具元数据及自动化终态计数；本机另存轻量级 90 天按日整数汇总（`~/.omnimux/omnimux-analytics/daily-funnel-rollup.json`），绝不记录提示词、输出内容、错误信息原文、媒体、账号名或本地路径。
- **可选上游 DSH 遥测：** 上游会话遥测默认保持 `FEEDBACK_ONLY`（日常使用不上传，设置 `DSH_TELEMETRY_DISABLED=1` 可完全关闭）；上游桌面产品分析（`product-analytics` 与 `desktop-product-telemetry`）在启动时关闭；上游 DeepSeek API 会话日志上传（`session-log-deepseek` / `dsh_session_log`，对应 **设置 → 通用 →「在使用官方模型 API 时上传 Session Log」**）默认关闭，仅在你主动开启后上传。
- **第三方服务与局域网访问：** 模型提供商、插件源（`https://dl.omnimux.ai/plugins/dsh-index.json`、内置社区回退索引 `https://cdn.jsdelivr.net/gh/realguan/dsh-plugin-market@dist/dsh-index.json`、npm、GitHub 或你选择的第三方目录）及其他外部服务受各自条款约束。浏览器访问默认仅限 `127.0.0.1`；局域网访问仅应在完全可信网络中临时开启。

完整的在线服务说明、保留策略、安全边界与用户权利，请阅读权威版 [OmniMux 隐私政策](../docs/PRIVACY.zh-CN.md)。
