# OmniMux Desktop 常见问题

[English](faq.en.md)

本页回答当前正式版本最常见的安装、平台、运行环境和插件问题。功能范围以[官方下载源](https://dl.omnimux.ai)、[最新 GitHub Release](https://github.com/omnimux-ai/omnimux-client/releases/latest)和[用户指南](user-guide.md)为准。

## OmniMux Desktop / DSH Desktop 是什么？

OmniMux Desktop 是面向内容电商卖家与创作者的原生桌面工作台（支持 Windows x64 和 macOS arm64 / x64），核心定位为**「属于你的内容电商团队 — 一套内容电商系统，让商品卖点贯穿每一次出片。用你熟悉的 Agent，一站式搞定广告、电商与种草视频」**。

在架构上，它基于开源的 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)、[DSH Desktop](https://github.com/anywhere-labs/deepseek-harness-desktop) 与 [Cordis](https://github.com/cordiverse/cordis) 插件系统构建，把官方 Harness 的本地 Web UI、Host 服务与 OmniMux 内容电商插件套件（商品与资产库、爆款灵感拆解、无限画布工作流、时间轴视频剪辑、多平台排期与发布中心）装进原生桌面应用，并提供窗口、系统托盘、终端、更新和 profile 管理。

## 这是 DeepSeek 官方产品吗？

不是。OmniMux Desktop 与上游 DSH Desktop 均是社区及独立团队维护的开源项目，不隶属于深度求索（DeepSeek），也未获得 DeepSeek 官方背书。文中提及“DeepSeek Harness”仅用于说明它与官方 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 的技术兼容性与上游关系。

## 支持哪些操作系统？

当前正式安装包支持 Windows x64 和 macOS arm64 / x64（Apple Silicon 与 Intel 分别单独打包，已不再提供 universal 合并包）。Linux 安装包当前未由 CI 构建，也尚未随已发布版本提供；Linux 暂不提供 arm64 产物。

## 需要安装 Node.js、pnpm 或 DSH 吗？

不需要。安装包已经包含 Electron、Node.js、pnpm 和固定版本的 DSH 依赖。普通用户下载安装后即可启动，Desktop 也不会修改系统全局 PATH 或用户的 shell 配置。

## 首次启动需要下载运行环境吗？

不需要另行下载 Node.js 或 Harness 核心。安装包较大，是因为运行时和固定版本依赖已经包含在内，以换取更确定的首次启动和版本组合。使用云端模型、检查更新或下载新版本时仍然需要网络。

## OmniMux Desktop 会修改官方 Harness 吗？

`app/deepseek-harness` 子模块保持固定上游提交，并在安装依赖时通过 `app/patches/` 应用已登记的桌面兼容补丁（见 [desktop-patches.md](../../docs/desktop-patches.md)）。`dsh-desktop-next` 通过 Cordis 插件与槽位组合运行上游默认 Web 客户端，不在业务分支直接修改子模块源码。

## 数据是否保存在本地？

Desktop Host、profile 和 DSH home 位于本机。是否向外部服务发送内容取决于用户配置的模型或工具提供商；使用云端模型时，相应请求仍会发送给该提供商。

## 可以安装 DSH 插件吗？

可以。OmniMux Desktop 使用官方 Harness 插件体系。可以从托盘打开 DSH Terminal，然后运行 `dsh plugin add`、`dsh plugin remove` 和 `dsh plugin update`；命令默认作用于当前激活的 profile，插件变更后需要重启 Desktop。

## Desktop profile 和已有 web profile 会自动同步吗？

不会自动复制插件。每个 profile 都有自己的 bundle 和依赖组合；切换 profile 后，终端中的默认插件命令会作用于当前 profile，也可以使用 `--profile <name>` 显式指定目标。

## 为什么当前桌面版（`dsh-desktop-next`）不包含内置 Office 技能与 LibreOffice 预览？

这是为控制安装包体积所作的有意取舍。上游 DSH 的 `@deepseek-ai/dsh-skill-office`（含 `office`、`office-docx`、`office-pptx`、`office-xlsx`、`office-export-pdf`、`office-render`、`office-recalculate` 7 项技能）与 Office 预览依赖 `@deepseek-ai/libreoffice-kit`，会带来约 305 MB 的双架构原生体积；因此活跃桌面壳 `dsh-desktop-next` 在 [`cordis.patch.yml`](../dsh-desktop-next/cordis.patch.yml) 与 [`runtime-file-policy.ts`](../dsh-desktop-next/scripts/runtime-file-policy.ts) 中默认禁用并排除了该模块（原保留该模块的旧壳 `dsh-plugin-desktop` 已随 `0.2.1-rc.3` 退役移除）。详见[架构说明](architecture.md#内置-office-技能分发边界)。如需处理表格或文档，可直接使用本机脚本能力或按需安装个人/社区技能。

## 应用如何更新？

打包后的应用会在后台检查带 Ed25519 签名的 `https://dl.omnimux.ai/api/desktop/v2/<channel>.json`（及 `.sig`），但不会静默安装。发现新版本后先征得用户确认，应用在内部私有暂存目录完成下载与 SHA-256 校验（无需手动另存 DMG）。点击 **安装并重启** 后，macOS 校验签名并原子替换 `.app` 后自动重启，Windows 以可见进度模式启动 NSIS 安装程序（`--updated --force-run`）并自动重启清理暂存文件。打包后的 Linux 构建仅提示新版本。网络或下载失败不会破坏当前安装。

## 如何配置自带密钥（BYOK）模型供应商？

OmniMux Desktop 支持 **自带密钥（BYOK）** 模式，可在设置中接入自定义的 OpenAI 兼容文本端点与多模态媒体供应商，配合或替代官方统一通道使用。

1. **在设置中配置 OpenAI 兼容文本端点**：
   - **Base URL**：填写以 `/v1` 结尾的接口根地址，例如 `https://api.example.com/v1`（不要保留末尾多余斜杠，也不要手动拼接 `/chat/completions`）。
   - **模型 ID**：填写目标供应商实际开放的模型标识（如 `gpt-4o-mini`、`deepseek-chat`）。
   - **API Key**：填入你自己的密钥（脱敏占位示例：`sk-your-key-here` 或 `sk-xxx`，切勿在仓库或公开文档中写入真实密钥）。
2. **多模态（图像 / 视频 / 语音）BYOK 与本地凭据隔离**：
   - 图像、视频和语音生成的自定义端点与密钥同样在桌面设置中维护，按模型能力分别配置。
   - 所有凭据仅保存在本机 `~/.omnimux` 目录中，绝不会写入工作流画布文件或 Clip Studio 剪辑工程文件。
3. **常见连接错误排查**：
   - **`401` 鉴权失败**：检查密钥首尾是否带入空格、密钥与当前 Base URL 是否属于同一供应商，并确认账号余额与模型调用权限有效。
   - **Base URL `/v1` 后缀不匹配**：OpenAI 兼容网关通常要求填入 `https://api.example.com/v1`；注意避免重复写成 `/v1/v1`、漏写 `/v1`，或误填完整的 `/chat/completions` 路径。
   - **请求超时与重试**：参考[应用会走我的系统代理吗](#应用会走我的系统代理吗)核对代理配置，确认当前网络可直连目标服务或已正确走代理后重新发起请求。

## 应用会走我的系统代理吗？

会。启动时应用会读取操作系统的代理配置——Windows 的 Internet 选项、macOS 的网络设置、Linux 的桌面设置，包含自动配置脚本（PAC/WPAD）——并把它应用到自己发出的全部请求上：模型对话、网页抓取、联网搜索、MCP 服务、插件安装，以及终端里由应用启动的命令。在 Clash、v2rayN 这类客户端里打开“系统代理”开关就够了，不需要在应用里另外填写。

几条需要知道的规则：

- **自己设的环境变量优先。** 启动前设置了 `HTTPS_PROXY`、`HTTP_PROXY` 或 `ALL_PROXY`，应用就用你设的那个，不再读系统代理。`NO_PROXY` 同样生效。
- **改完代理要重启应用。** 代理配置只在启动时读一次。在代理客户端里开关系统代理、或切换节点导致端口变化之后，请退出应用再打开。
- **纯 SOCKS 的配置用不了。** 应用的 HTTP 出口只认 `http://` 和 `https://` 的代理。如果系统代理只配了 SOCKS，请在代理客户端里打开 HTTP 端口或混合端口（Clash 的“混合端口”同时提供两者），再打开系统代理开关。此时应用窗口本身和更新检查仍然正常，只有上面列的那些功能会直连。
- **本机地址永远不走代理。** `localhost`、`127.0.0.1` 和本机的局域网地址会绕过代理，所以本地起的服务、局域网访问不会被代理拦住。
- **已知限制：macOS 和 Linux 上从 Dock 或访达启动时，只写在 `~/.zshrc`、`~/.bashrc` 里的代理变量不会被读取。** 这是刻意的——代理地址里可能带账号密码，应用不从 shell 配置里继承这类变量。请改用系统代理设置，或者从终端启动应用。
- **怎么确认生效了。** 应用每次启动都会在日志里写一行 `outbound proxy = ...`，例如 `outbound proxy = http://127.0.0.1:7890 (source: system, no_proxy: ...)`。`source` 是 `system` 表示用的是系统代理，`environment` 表示用的是你设的环境变量，`none` 表示直连。日志在应用数据目录的 `logs` 文件夹里，也可以用“导出诊断”把它打包出来。报告网络问题时请附上这一行。

## 在哪里下载和报告问题？

请从官方 CDN 下载：

- Windows：[`OmniMux-Setup.exe`](https://dl.omnimux.ai/releases/latest/OmniMux-Setup.exe)
- macOS（Apple Silicon）：[`OmniMux-arm64.dmg`](https://dl.omnimux.ai/releases/latest/OmniMux-arm64.dmg)
- macOS（Intel）：[`OmniMux-x64.dmg`](https://dl.omnimux.ai/releases/latest/OmniMux-x64.dmg)

GitHub Release 仅作次要镜像。遇到问题时先查看[用户指南的排查部分](user-guide.md#排查)，仍无法解决再提交 [GitHub Issue](https://github.com/omnimux-ai/omnimux-client/issues/new/choose)，并附上操作系统、应用版本、复现步骤和错误信息。
