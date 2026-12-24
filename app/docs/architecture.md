# DSH Desktop 架构

## 总览

DSH Desktop 是一个薄的 Electron 宿主。它在 Electron main 进程中启动官方 DSH Host，Host 再通过 HTTP/WebSocket Web carrier 提供普通 Web UI；carrier 默认只监听回环地址，也可在用户明确确认风险后向局域网开放。Desktop 没有另造一条 renderer IPC 插件系统，也不把 Electron API 暴露给页面。

普通退出时，桌面在五秒上限内为 Host 留出 4.5 秒。先等待配置重载和插件清理 3.9 秒，必要时依次发送 SIGTERM 和 SIGKILL，各等待 300 毫秒。更新交接保持独立的十秒清理期限，必须收到清理确认且进程成功退出。

项目草稿仍由 DSH 按会话写入 localStorage。产品主页面的 preload 每 1.5 秒最多合并发送一次可信输入通知，空闲时不轮询。主进程核对主窗口、顶层页面和当前文档标识后，请求 Electron 提前写入该会话分区的待存数据。通知不含输入内容。写盘是异步的，刚输入就强制终止进程时，最后一次修改仍可能丢失。

```mermaid
flowchart LR
  User[用户] --> Native[Electron main / tray / window]
  Native --> Launcher[Profile launcher]
  Launcher --> Host[Host Cordis generation]
  Host --> Carrier[HTTP + WebSocket Web carrier]
  Carrier --> Renderer[Sandboxed Web renderer]
  Host --> Upstream[Upstream DSH services]
  Host --> Desktop[Desktop-owned plugins]
  Host --> ThirdParty[Third-party plugins]
  Launcher --> Services[desktopProfiles + desktopPnpm]
  Services --> ThirdParty
```

## 启动顺序

1. Electron 获取单实例锁，并读取 Desktop 私有的 profile/mode 状态。
2. Launcher 准备激活 profile，但不会为了列举 profile 而改写用户 profile。
3. Launcher 提供当前 generation 的 native runtime、`desktopProfiles` bootstrap 和内置 pnpm 环境。
4. Host Cordis root 启动 Loader entries。Desktop service 在第三方插件可读取前注册。
5. 官方 `dsh-base`、`dsh-web-app` 和 profile 中的第三方 bundle 组成 Web carrier。
6. Host 默认绑定 loopback，也可按已确认的设置绑定所有网络接口；Electron 创建 BrowserWindow 并从 loopback 地址加载同源页面。
7. Web surface 成功加载后才创建托盘并提交 profile 的 last-known-good 状态。

任何 profile 或模式切换都会 dispose 当前 generation，再启动新的 generation。Service reference、窗口对象和 subprocess handle 都不能跨 generation 缓存。

## Host、Client 和 native runtime

- **Upstream Host**：agent、model、tool、session、settings、webServer 和 subprocess 等官方能力。
- **Desktop Host**：窗口、托盘、profile、终端、更新，以及对第三方开放的两个 service。
- **Web Client**：官方 Web UI 和第三方浏览器界面。它通过共享 Web carrier 工作，不直接调用 Electron。
- **Native runtime**：Electron BrowserWindow、系统托盘、文件/网络/安装器适配。`desktopRuntime` 只供 Desktop 自有 row 使用。

兼容模式的 Client face 会校验环境，并且只通过 overlay slot 加入一条独立的 36 像素 Desktop frame；官方 layout、root、sidebar 与 conversation 作为完全无关的内容 viewport 从它下方开始。扩展窗口会禁用官方 root layout，安装自己独立注册的 Desktop layout/sidebar surface，并在倒 L 材质 frame 中继续承载官方 sidebar、conversation 与 details occupant。增强模式保留独立 root registration 与最初的紧凑内部 caption 几何。macOS 与 Windows 会按系统能力使用原生材质，同时不改变上游 occupant slot 的所有权。

Desktop 级确认、警告、错误与结果不会进入 Web Client 组件树。`DesktopDialogWindow` 会创建独立、沙箱化的模态 `BrowserWindow`，应用共享的空白 utility frame，并在可能时以当前 generation 窗口为 parent，只接受一次有界本地结果。恢复模式与新增 Profile 是使用同一套无标题 frame 的独立 Desktop-owned 窗口。恢复页面本身使用 shadcn，先展示原因，再提供四个工作流 Tab；破坏性恢复操作会把确认交回 `DesktopDialogWindow`。

### 原生 Shell generation 与平台 adapter

`ElectronRuntime` 负责协调 Host 与原生桌面环境，但不直接拥有窗口和托盘的细节。每次启动由一个 `ElectronShellGeneration` module 完整拥有 `BrowserWindow`、`Tray`、相关 Electron listener、导航限制、外链处理和缩放快捷键。释放 generation 必须通过其幂等 `release()` interface 完成，调用方不能跨 generation 缓存或单独销毁这些资源。

平台差异集中在启动时选择一次的 `ElectronPlatformStrategy` seam。Windows、macOS 与 Linux adapter 声明目录选择、Shell 模式切换和更新下载能力，并负责各自的菜单、Dock 图标与原生材质操作。新的平台分支应进入对应 adapter；generation 与 runtime 中只保留各平台共享的生命周期流程。

### 插件的原生文件选择

Next 产品主页面可通过 `dshDesktop.filePicker.open` 请求选择文件或目录。可信顶层页面的用户操作沿 preload 进入桌面主进程，选择窗附到该产品窗口。每个窗口只接受一个进行中的插件选择，返回的路径交给原有插件导入流程。取消返回空路径列表，失败返回错误码。

桌面把选择结果和可信文件拖放通过内部 IPC 交给当次启动的 Host。资产库导入时，Host 仅为桌面渲染器核对并消费这些选择，随后按文件身份校验和复制。每次选择最多保留 256 个路径，15 分钟后失效。Web 选择由 Host 单独记录，按连接和会话隔离。画布已登记的媒体由 Workflow 核对项目和资产记录。

纯 Web 入口继续由 Host 处理；旧版 `dsh-plugin-desktop` 壳已退役移除。桌面壳与插件版本需配套验证，缺少原生桥接时，相关路径选择提示更新客户端。

## Profile 与服务边界

profile 的名字和绝对目录由 `desktopProfiles.current` 提供，不能从 argv、settings 或 URL 猜测。多 profile 的管理与切换由 Next 原生 Profile 管理器在重启生命周期内协调完成。

`desktopPnpm.run()` 直接跑内置 pnpm；`runPlugin()` 通过打包的 DSH CLI 维持 profile 初始化、相对 source 和 bundle reconcile。两者都属于当前 generation，并由 subprocess service 管理完整进程树。

Launcher 私有的 `desktopRuntime`、`desktopPnpmBootstrap`、`desktopPermissions`、`desktopActions`、Electron executable、Node helper 和 ABI 环境不是第三方 API。当前桌面端由 `dsh-desktop-next` 承载并向同进程 Host 插件提供 `desktopProfiles` 与 `desktopPnpm` 服务契约。

## 打包与运行时闭包

发布包使用 Electron Builder 和 `app.asar`，但需要物理 unpack 的依赖（例如 pnpm、node-pty、Windows ACL/native 文件）会放在 `app.asar.unpacked`。Packaged runtime gate 会检查 ASAR 入口和物理运行时入口，profile fallback 不能把符号链接指向无法被 Node 解析的虚拟 ASAR 路径。

Windows 的电脑操作助手使用固定的 DSH 子模块源码，由 .NET 10 SDK 按目标 CPU 编译并锁定 NuGet 依赖。助手的目标运行时为 Windows 的 .NET Framework 4.8。完整发布目录放在 `app.asar.unpacked`，打包校验核对目标 CPU、启动所需程序集和归档内容，并在 Windows 上实际启动助手检查其参数校验。

DSH 从 0.3.0-rc.2 起由 Web 应用提供内置的自动电脑操作。已有 Profile 会在首次启动时迁移原组合包的选中状态，保留显式关闭的配置。上游从 RC.3 起默认开启。OmniMux 在 RC.4 运行时中通过 [DP-011](../../docs/desktop-patches.md) 保持新 Profile 默认关闭，沿用官方首次使用提示和审批逻辑。预览与系统输入偏好的 YAML 表达式保留至 Loader 求值校验，迁移时仅接受布尔型启用位。旧配置可以使用映射别名或空值。全局仅设置预览选项时，每个 Profile 可以独立保存开关选择。迁移和手动切换均不改写全局文件，显式关闭仍然有效。需要迁移的文件如为符号链接，桌面会中止迁移并保留原选择。「电脑操作」详情页提供命令与权限入口。桌面端没有 GPU 帧接收器，因此在合成全部配置层后，仅禁用内置运行组下的 App Cast。

根 workspace 使用 Yarn；固定的 `deepseek-harness/` 子模块保持上游自己的 pnpm workspace。活跃桌面壳 `dsh-desktop-next` 绑定 DSH `0.3.0-rc.4`（由 `dsh-version.json` 与 `upstream.json` 的 `next` 通道锁定）；原旧壳 `dsh-plugin-desktop`（曾冻结在 DSH `0.2.1-rc.3` 的 `stable` 通道）已正式退役并物理移除。

物理运行时包含 `lib`、`node_modules`、包元数据和产品 preset；CLI 与 Worker 共用这套路径。Unsigned directory build 禁止签名和发布；最终产物校验检查 Electron Fuse，并执行包内 CLI 和诊断 Worker。

DSH 0.3 上游的远程 Office 预览、朗读、自动恢复会话、连接器设置和执行端界面这五个可选包暂不随桌面端分发。打包时从运行时闭包以及桌面端和内置 CLI 的安装清单中移除这五项，插件设置中不会出现无法启用的条目。[运行时文件策略](../dsh-desktop-next/scripts/runtime-file-policy.ts)

上游推荐卡片仍可安装官方连接器。如果安装失败后卡片提示前往「连接器」标签，可在原卡片重试，或从「插件 → Beta 插件 → 更多」进入对应连接器的安装页。

### 内置 Office 技能分发边界

活跃桌面壳 `dsh-desktop-next` 默认不随包分发上游 Office 技能与文档预览原生依赖（原曾保留上游默认挂载的旧壳 `dsh-plugin-desktop` 已随 `0.2.1-rc.3` 退役移除）：

| 桌面壳 | DSH 基线 | 上游 Office 技能（`@deepseek-ai/dsh-skill-office` 7 项：`office`、`office-docx`、`office-pptx`、`office-xlsx`、`office-export-pdf`、`office-render`、`office-recalculate`） | 原因与配置位置 |
|---|---|---|---|
| `app/dsh-desktop-next`（唯一活跃发布壳） | `0.3.0-rc.4` | **不随包分发**（默认禁用） | 出于安装包体积权衡：Office 预览依赖 `@deepseek-ai/libreoffice-kit-*`（双架构原生二进制约 305 MB）。在 [`cordis.patch.yml`](../dsh-desktop-next/cordis.patch.yml) 中显式禁用 `office-kit` 与 `skill-office`，并由 [`runtime-file-policy.ts`](../dsh-desktop-next/scripts/runtime-file-policy.ts) 在打包阶段排除 `@deepseek-ai/dsh-skill-office`、`@deepseek-ai/dsh-office-kit`、`@deepseek-ai/dsh-tool-office` 与 `@deepseek-ai/libreoffice-kit-*`（由 `dsh-desktop-next/tests/payload-exclusions.spec.ts` 锁定配对）。 |

所有产品插件严禁自行复制上述 7 个上游 Office 技能 slug（由 `plugins/scripts/verify-skill-hygiene.mjs` 强制拦截）。在 `dsh-desktop-next` 中如需处理 `.docx` / `.xlsx` / `.pptx`，用户可使用内置 Python/Node 依赖或通过 DSH Terminal 按需安装社区/个人技能。

## 稳定版更新与隔离恢复

OmniMux 使用 `ai.omnimux.desktop`，通过 `app/dsh-desktop-next/src/omnimux-updater/` 独立更新引擎轮询 `https://dl.omnimux.ai/api/desktop/v2/<channel>.json` 与同路径 `.sig` Ed25519 原始字节签名信封。客户端已在 `product-identity.ts` 内置生产验签公钥（`k1`），默认强制校验签名并禁用历史 `api/desktop/version-<channel>.json` 的无签名 404 回退。正式包默认锁定 `stable` 通道（也支持在 `desktop-preferences-extra.json` 中独立保存 `updateChannel`，避免旧版降级启动失败）。

更新公告只使用 OmniMux 官方仓库的 HTTPS 发布页。签名清单里的可选公告链接无效时，客户端仍检查更新，并使用对应版本的官方发布页。

版本检查根据 `minSupportedVersion`、确定性灰度分桶（按安装 UUID 哈希）和系统版本门槛判定可用更新，直接下载版本固化路径 `releases/v<ver>/...`（支持 Range 分片并发、空闲超时、退避重试与 SHA-256 强制校验），并在安装前检查 macOS App Translocation、安装目录写入权限、磁盘余量与 Host 活跃任务（`host/update-tasks.ts` 锁准入并优雅停止 Host）。打包生产环境中，捆绑的 OmniMux 产品插件不会被同版本或更旧的 Profile 本地副本覆盖；Dev 版、源码运行与显式设置 `OMNIMUX_ALLOW_LOCAL_PLUGIN_OVERRIDE=1` 保留本地开发同步行为。

支持 Range 的包在首段读取出现瞬时传输错误时也按分段策略重试。更新确认检查整个 Host 的已启用定时任务，安装准备后再次核对活跃任务与定时任务。出现此前尚未确认的类型时，继续前需要确认。安装与普通退出分别取得确认。HTTP 准入锁排空已进入的请求，Host 计时器仍可运行，更新确认会说明相应的中断风险。

Host 收到桌面关停请求时，在配置热重载队列里等待已提交的操作，然后在同一事务内执行 DSH 清理。若主进程在排队时断开，立即启动有时限的清理。更新仍要求进程正常退出并明确返回清理完成确认。

普通启动会 seed `omnimux` Profile。Dev 使用 `~/.omnimux-dev` 和端口 `45120`；正式环境使用 `~/.omnimux` 和端口 `44120`。Safe Mode 使用临时 Home 和桌面状态目录，跳过产品 seed。退出后恢复普通 Profile 选择；下一次普通启动清理临时环境。

新 Profile 沿用随包 `@deepseek-ai/dsh-base` 默认会话权限 `workspace-write`。[`profiles.ts`](../dsh-desktop-next/src/profiles.ts) 通过 [`profile-permission.ts`](../dsh-desktop-next/src/profile-permission.ts) 分别执行两项一次性迁移：`NextProfiles.ensure()` 调用 `migrateHomePermissionDefault()`（状态标记 `desktop-next-migrations.json` 的 `permissionDefault: 1`，写入前经 `NextRecovery.backupHomeFiles()` 备份），将 `home/cordis.patch.yml` 顶层非 `insert` 条目与未导入的 `settings.yaml` 中旧版 `danger-full-access` 迁回 `workspace-write`；`NextProfiles.ensure()` 与 `create()` 调用 `migratePermissionDefault(name)`（状态标记 Profile `package.json` 的 `desktopNextPermissionDefault: 1`，写入前经 `NextRecovery.backup()` 备份），仅迁移对应 Profile 的 `cordis.patch.yml`。自定义 `presets` 表缺少 `workspace-write` 时跳过迁移；对应标记置位后用户再次显式选择 `danger-full-access` 不会被覆盖。

## 维护者深入阅读

- [Desktop service contract](../dsh-desktop-next/docs/plugin-services.md)
- [Package README](../dsh-desktop-next/README.md)
