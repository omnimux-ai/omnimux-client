# OmniMux 用户指南

## 安装与首次启动

从官方 CDN 下载入口获取 macOS 或 Windows 安装包：

- Windows：[`https://dl.omnimux.ai/releases/latest/OmniMux-Setup.exe`](https://dl.omnimux.ai/releases/latest/OmniMux-Setup.exe)
- macOS（Apple Silicon）：[`https://dl.omnimux.ai/releases/latest/OmniMux-arm64.dmg`](https://dl.omnimux.ai/releases/latest/OmniMux-arm64.dmg)
- macOS（Intel）：[`https://dl.omnimux.ai/releases/latest/OmniMux-x64.dmg`](https://dl.omnimux.ai/releases/latest/OmniMux-x64.dmg)

若 Windows 出现 SmartScreen / 未知发布者提示，按「更多信息 → 仍要运行」继续。安装后的应用自带运行所需的 Electron、Node 和 DSH 依赖，普通用户不需要另行安装 Node.js 或 pnpm。

首次启动时，应用会准备默认 profile，并在本机启动官方 DSH Web surface。关闭窗口通常只会隐藏窗口；可以从托盘重新打开，选择 **退出** 才会结束应用和 Host 进程。

## 本机 CLI 对话

在设置的「本机 CLI」中选择已登录的 Codex、Claude Code、Kimi CLI 或 Qwen Code。接入后，设置页和对话框使用同一份可用模型清单。模型未能加载时，请确认 CLI 已登录，再重新扫描。

已有连接可通过「使用本机登录」明确接入 CLI，之后重新扫描会同步该 CLI 的模型。应用内 OAuth 使用其授权线路的目录。

Qwen Code 使用 CLI 当前的认证配置执行纯文本对话。

## 3 分钟制作第一支商品带货视频

按以下 4 步即可在 OmniMux 内完成「商品网址输入 -> 成片竖屏 MP4 导出」全流程（如需先接入自定义模型密钥，可先查看 [BYOK 配置说明](faq.md)）：

1. **商品库（`omnimux-products`）**：打开 **资产库 -> 产品库**，输入商品落地页 URL 创建商品条目，核对或微调系统提取的核心卖点、适用人群与商品主图。
2. **资产中心（`omnimux-assets`）**：进入 **资产库**，挑选内置数字人形象、拍摄场景或前 3 秒钩子模板（也可导入本地素材）；在对话输入区使用 `@` 引用关联商品与素材（对应 `@Product` / `@Asset` 上下文引用，运行时在输入框中显示为 `@产品/<名称>`、`@角色/<名称>` 等句柄），确保后续分镜一致复用商品事实。
3. **工作流画布（`omnimux-workflow`）**：从侧边栏进入 **项目** 并打开 **创作画布**，在画布运行生图与生视频节点（Hub Agent 对话侧则由 `omnimux_image_submit` / `omnimux_video_submit` 等工具驱动生成），必要时替换关键参考帧并实时查看节点运行进度。

   ![OmniMux 工作流画布](../../docs/readme/ui/omnimux-workflow-canvas.jpg)

4. **视频剪辑工坊（`omnimux-clip`）**：点开生成的 `video_composition` 节点进入时间轴剪辑界面，使用 **AI 剪辑** 或直接拖拽时间轴裁剪节奏、校对字幕，完成后在本地导出竖屏 MP4 成片。

## Profile

Profile 是一组 DSH bundle、依赖和 patch 的组合。托盘中的 **Profile** 菜单会列出现有 profile，以及 **新建 Profile…** 和 **全部 Profile…**。全新安装默认使用 `desktop` Profile（包含 OmniMux 产品 bundle）；若本机已存在旧版 `omnimux` Profile 目录，则自动沿用。

选择 profile 后应用会有序重启。新 profile 在 Host、窗口和浏览器客户端都成功启动后才会被记录为最近一次可用 profile；启动失败会回到上一次可用选择。官方 profile 默认使用同一个数据目录（`~/.omnimux`），所以 sessions、settings 和 storage 通常不需要迁移。自定义配置（patch）如果主动改写持久化路径，则以该 profile 自己的设置为准。

切换 profile 不会把旧 profile 的插件偷偷复制到新 profile。要管理目标 profile，请在终端中显式写出 profile，或者在切换后使用终端里的默认命令。

## 窗口与材质

`dsh-desktop-next` 在原生桌面壳中直接承载上游 DSH Web 界面（不再提供旧版兼容/扩展/增强三种窗口模式切换）。macOS 可在 **设置 → 桌面设置 → 通用** 中开启或关闭窗口透明材质并立即生效，无需重启；Windows 与 Linux 使用不透明窗口。

## 本地 Web 端口

OmniMux 默认使用固定端口 `44120`（Dev 构建为 `45120`）；若端口被占用，会自动向后顺延最多 32 个端口。如需自定义固定端口，可在 **设置 → 桌面设置 → Web 访问** 中修改（`0` 到 `65535` 之间的整数，`0` 表示由系统分配），保存后写入 `desktop-preferences.json`。服务默认只监听 `127.0.0.1`；主动开启局域网访问后，局域网设备通过本地安装 CA（`omnimux-ca.crt`）签发的 HTTPS/WSS 入口和登录链接访问。

## 插件管理

插件是给 DSH 添加能力的扩展包，例如模型、工具、界面和工作流。OmniMux 使用的就是官方 Harness 的插件体系，官方插件可以直接安装使用；多个插件遵循统一的约定，可以一起安装、一起工作。

普通 DSH 插件仍使用官方 CLI 语义：

```sh
dsh plugin --profile desktop add <plugin>
dsh plugin --profile desktop remove <plugin>
dsh plugin --profile desktop update
```

在 OmniMux 托盘打开的终端中，裸 `dsh` 和不带 `--profile` 的 plugin 命令默认使用当前激活 profile：

```sh
dsh plugin add <plugin>
dsh plugin remove <plugin>
dsh plugin update
```

显式 `--profile <name>` 始终优先。插件变更后需要重启 OmniMux，才能让新的 bundle 进入 Loader 组合。

## 打开终端

可以从托盘、Desktop 设置或顶栏选择 **Open DSH Terminal**；设置中的旁边提供重启下拉菜单，可以普通重启或 **重启到恢复模式**，两种操作都必须确认。macOS 会打开 Terminal，Windows 会优先使用 Windows Terminal，找不到时回退到 PowerShell 或命令提示符。

欢迎信息会显示：应用版本、当前 profile、profile 目录和 DSH home。Desktop 会在自己的 user-data 目录生成 `dsh`、`pnpm` 和 `node` 私有 shim，只对这个终端进程设置 PATH，不会修改系统 PATH 或用户 shell 配置。

## 更新

打包后的应用会在启动约 30 秒后、此后约每 6 小时（带 ±20% 抖动）检查带 Ed25519 签名的 `https://dl.omnimux.ai/api/desktop/v2/<channel>.json` 与 `.sig`。后台检查不阻塞启动；网络错误、签名校验失败或服务端版本不新时不会打扰正常使用。发现新版本时，应用会更新托盘与设置页提示，并在下载前检查活跃任务与磁盘空间。

确认更新后，应用会在内部私有暂存目录下载安装包（支持 Range 分片与 SHA-256 强制校验），无需手动另存 DMG。点击 **安装并重启** 后：macOS 会校验签名与身份并原子替换 `.app` 包后自动重启；Windows 会以可见进度模式启动 NSIS 安装器（`--updated --force-run`）并在完成后自动重启与清理暂存文件。打包后的 Linux 构建仅提示新版本，暂不执行自动安装。下载和安装失败不会破坏当前版本，托盘仍可重试。

## 排查

桌面级确认与警告使用原生系统对话框。恢复助手运行于独立窗口（可通过设置菜单 **重启到恢复模式** 或启动参数 `--next-recovery` 进入），先展示进入原因，再提供 **快速恢复**、**插件**、**回滚**、**Profile**、**数据目录** 与 **诊断** 六个 Tab。

- **导出诊断报告**：右键托盘图标选择 **导出诊断信息…**，或在恢复助手的 **诊断** Tab 中导出。应用会在本地生成 `omnimux-diagnostics-<timestamp>.json`（不自动上传）。
- **诊断报告内容**：包含脱敏后的应用、运行时与渲染进程状态、近期日志、待处理操作及 Crashpad minidump 元数据清单（不嵌入原始 `.dmp` 文件）。可识别的认证凭据会自动脱敏，但本地路径或工作区/会话 ID 仍可能存在，对外分享前请先检查。
- **窗口消失了**：先检查系统托盘，关闭窗口不是退出。
- **插件没有出现**：确认命令作用于目标 profile，并重启应用。
- **终端命令找不到**：从托盘重新打开 Desktop 终端；系统 shell 的全局 PATH 不会被 Desktop 修改。
- **更新没有提示**：后台错误会静默；使用托盘手动检查查看结果。

更底层的生命周期、打包和平台限制属于开发者文档，见[文档索引](README.md)。
