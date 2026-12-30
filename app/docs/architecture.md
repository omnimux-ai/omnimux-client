# OmniMux Desktop 架构

## 总览

OmniMux Desktop（`app/dsh-desktop-next`）是一个薄的 Electron 宿主。它通过 `src/host-process.ts`（`DesktopHostProcess`）在独立 Electron Node 模式子进程中启动官方 DSH Host，再经回环 HTTP/WebSocket 与 `dsh-app://app`、`dsh-app://shell` 协议承载 Web 界面与原生恢复/引导页；Host 默认只监听回环地址，也可在用户明确开启后提供局域网 HTTPS/WSS 入口。Desktop 没有另造一条 renderer IPC 插件系统，也不把原始 Electron API 暴露给页面。

普通退出时，桌面在五秒上限内为 Host 留出 4.5 秒。先等待配置重载和插件清理 3.9 秒，必要时依次发送 SIGTERM 和 SIGKILL，各等待 300 毫秒。更新交接保持独立的十秒优雅清理期限（整体关停预算 22 秒），必须收到清理确认且进程成功退出。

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

`dsh-desktop-next` 在原生桌面壳之上直接承载上游 `@deepseek-ai/dsh-web-frontend` 基础界面，按系统能力提供 macOS 透明材质等原生增强（旧版 `dsh-plugin-desktop` 的兼容/扩展/增强三种窗口模式切换已下线，`windowModes: false`）。

Desktop 级确认、警告与错误使用原生系统对话框（`src/main/dialogs.ts`）。恢复助手运行于独立的 `dsh-app://shell/index.html` 窗口（`src/native-ui/recovery/App.tsx`），先展示进入原因，再提供 **快速恢复**、**插件**、**回滚**、**Profile**、**数据目录** 与 **诊断** 六个工作流 Tab。

### 运行时与主进程模块边界

`NextDesktopRuntime` 负责协调 Host 子进程、窗口生命周期、托盘、更新与关停状态，主进程职责拆分为 `src/main/{windows,dialogs,ipc-protocol,shutdown,commands,update-install}.ts`，与 Host 子进程的通信收敛在 `src/host-process.ts` 和 `src/desktop-contract.ts`。平台差异通过 `src/native-desktop.ts` 与相应系统能力检测收敛，不在业务插件中直接调用 Electron。

### 插件的原生文件选择

Next 产品主页面可通过 `dshDesktop.filePicker.open` 请求选择文件或目录。可信顶层页面的用户操作沿 preload 进入桌面主进程，选择窗附到该产品窗口。每个窗口只接受一个进行中的插件选择，返回的路径交给原有插件导入流程。取消返回空路径列表，失败返回错误码。请求支持 `kind: 'file-or-directory'`：在 macOS 主窗可在同一个系统选择窗同时选取多个文件与文件夹并返回 `entries`（标明每项是 `file` 还是 `directory`）；在非 macOS 平台（Windows / Linux）显式返回 `picker-unsupported`，由客户端拆分为「选择文件」与「选择文件夹」分别调用 `kind: 'file'` / `kind: 'directory'`，避免混合标志退化为纯目录窗。

桌面把选择结果和可信文件拖放通过内部 IPC 交给当次启动的 Host。资产库导入时，Host 仅为桌面渲染器核对并消费这些选择，随后按文件身份校验和复制。每次选择最多保留 256 个路径，15 分钟后失效。Web 选择由 Host 单独记录，按连接和会话隔离。画布已登记的媒体由 Workflow 核对项目和资产记录。

从桌面拖出会话文件时，必须能核实会话的本机来源。文件地址及解析结果必须使用本机绝对路径，拒绝远程电脑和直接指向网络共享的地址。沿用官方的本机文件定义，系统已经挂载的卷可以使用本机路径，仍须通过会话读取授权。若读取期间文件版本或大小发生变化，本次拖出失败。Host 实际读取文件并核对文件身份。如果图片原名含不适合导出的字符，桌面核对文件版本、大小和摘要后，才会用保留原扩展名的安全名称暂存副本。拒绝后，桌面不会再下载同一文件或把它作为字节副本重试。只有网址、缺少会话文件地址的图片不会被下载并作为文件拖出。主窗口还会阻止图片自带的默认文件拖动，普通链接和内部的非文件拖动保持原样。独立渲染的 Blob 仍可通过桌面文件接口拖出。

纯 Web 入口继续由 Host 处理；旧版 `dsh-plugin-desktop` 壳已退役移除。桌面壳与插件版本需配套验证，缺少原生桥接时，相关路径选择提示更新客户端。

## Profile 与服务边界

profile 的名字和绝对目录由 `desktopProfiles.current` 提供，不能从 argv、settings 或 URL 猜测。多 profile 的管理与切换由 Next 原生 Profile 管理器在重启生命周期内协调完成。

`desktopPnpm.run()` 直接跑内置 pnpm；`runPlugin()` 通过打包的 DSH CLI 维持 profile 初始化、相对 source 和 bundle reconcile。两者都属于当前 generation，并由 subprocess service 管理完整进程树。

Launcher 私有的 `desktopRuntime`、`desktopActions`、Electron executable、Node helper 和 ABI 环境不是第三方 API。当前桌面端由 `dsh-desktop-next` 承载，向插件公开 `desktopProfiles`、`desktopPnpm` 与 `desktopPermissions`（`dsh-desktop-next/permissions`）三个服务契约。

### 工作区与定时任务升级

0.4.0-alpha.2 将工作区和定时任务存储升级到版本 3。原有工作区保留编号和会话归属，目录记录移到默认环境。旧任务只在目录唯一对应一个工作区时自动关联。侧栏使用新版默认的全文检索服务。由 Bots 管理项目列表时，项目搜索只匹配仍有效的用户和助手消息，排除已替换消息和私人 Bot 对话。排序前按会话来源排除助手、子代理、旁支会话及其可追溯的派生会话。普通分支可能没有记录来源。核对候选消息时排除这种分支复制的旧消息，保留分支自己的消息和可核实的普通回溯内容。返回摘要前再次核对会话归属。助手列表为空、加载中或显示失败时仍由宿主核对，无法核实时不返回正文摘要。翻页引用在闲置 15 分钟后失效，也可能因缓存清理提前失效。引用失效或归属变化时停止翻页，须重新发起搜索。

首次启动新版本前应在关闭应用后保存完整的旧数据。降级需要同时还原应用和原数据，升级后的新增记录不能由此保留。即使只还原两个存储文件，旧版仍可能无法打开包含环境变化事件的会话。[官方迁移说明](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.4.0-alpha.2/docs/upgrade-guide/v0.4.0-alpha.1/workspace-environment/guide.zh.md)

## 打包与运行时闭包

发布包使用 Electron Builder 和 `app.asar`，但需要物理 unpack 的依赖（例如 pnpm、node-pty、Windows ACL/native 文件）会放在 `app.asar.unpacked`。Packaged runtime gate 会检查 ASAR 入口和物理运行时入口，profile fallback 不能把符号链接指向无法被 Node 解析的虚拟 ASAR 路径。

Windows 的电脑操作助手使用固定的 DSH 子模块源码，由 .NET 10 SDK 按目标 CPU 编译并锁定 NuGet 依赖。助手的目标运行时为 Windows 的 .NET Framework 4.8。完整发布目录放在 `app.asar.unpacked`，打包校验核对目标 CPU、启动所需程序集和归档内容，并在 Windows 上实际启动助手检查其参数校验。

DSH 从 0.3.0-rc.2 起由 Web 应用提供内置的自动电脑操作。已有 Profile 会在首次启动时迁移原组合包的选中状态，保留显式关闭的配置。上游从 RC.3 起默认开启。OmniMux 通过 [DP-011](../../docs/desktop-patches.md) 保持新 Profile 默认关闭，沿用官方首次使用提示和审批逻辑。预览与系统输入偏好的 YAML 表达式保留至 Loader 求值校验，迁移时仅接受布尔型启用位。旧配置可以使用映射别名或空值。全局仅设置预览选项时，每个 Profile 可以独立保存开关选择。迁移和手动切换均不改写全局文件，显式关闭仍然有效。需要迁移的文件如为符号链接，桌面会中止迁移并保留原选择。「电脑操作」详情页提供命令与权限入口。桌面端没有 GPU 帧接收器，因此在合成全部配置层后，仅禁用内置运行组下的 App Cast。

除非用户明确允许，电脑操作不会申请使用系统键鼠。批准本机脚本只对本次执行有效。脚本调用的工具仍按会话策略逐项审批。远端脚本不能一次申请所有工具的权限。见 [DP-014](../../docs/desktop-patches.md)。

根 workspace 使用 Yarn；固定的 `deepseek-harness/` 子模块保持上游自己的 pnpm workspace。活跃桌面壳 `dsh-desktop-next` 绑定 DSH `0.4.0-rc.1`（由 `dsh-version.json` 与 `upstream.json` 的 `next` 通道锁定）；原旧壳 `dsh-plugin-desktop`（曾冻结在 DSH `0.2.1-rc.3` 的 `stable` 通道）已正式退役并物理移除。

物理运行时包含 `lib`、`node_modules`、包元数据和产品 preset；CLI 与 Worker 共用这套路径。Unsigned directory build 禁止签名和发布；最终产物校验检查 Electron Fuse，并执行包内 CLI 和诊断 Worker。

DSH 上游的远程 Office 预览、朗读、自动恢复会话、连接器设置和执行端界面这五个可选包暂不随桌面端分发。打包时从运行时闭包以及桌面端和内置 CLI 的安装清单中移除这五项，插件设置中不会出现无法启用的条目。[运行时文件策略](../dsh-desktop-next/scripts/runtime-file-policy.ts)

上游推荐卡片仍可安装官方连接器。如果安装失败后卡片提示前往「连接器」标签，可在原卡片重试，或从「插件 → Beta 插件 → 更多」进入对应连接器的安装页。

### 内置 Office 技能分发边界

活跃桌面壳 `dsh-desktop-next` 默认不随包分发上游 Office 技能与文档预览原生依赖（原曾保留上游默认挂载的旧壳 `dsh-plugin-desktop` 已随 `0.2.1-rc.3` 退役移除）：

| 桌面壳 | DSH 基线 | 上游 Office 技能（`@deepseek-ai/dsh-skill-office` 7 项：`office`、`office-docx`、`office-pptx`、`office-xlsx`、`office-export-pdf`、`office-render`、`office-recalculate`） | 原因与配置位置 |
|---|---|---|---|
| `app/dsh-desktop-next`（唯一活跃发布壳） | `0.4.0-rc.1` | **不随包分发**（默认禁用） | 出于安装包体积权衡：Office 预览依赖 `@deepseek-ai/libreoffice-kit-*`（双架构原生二进制约 305 MB）。在 [`cordis.patch.yml`](../dsh-desktop-next/cordis.patch.yml) 中显式禁用 `office-kit` 与 `skill-office`，并由 [`runtime-file-policy.ts`](../dsh-desktop-next/scripts/runtime-file-policy.ts) 在打包阶段排除 `@deepseek-ai/dsh-skill-office`、`@deepseek-ai/dsh-office-kit`、`@deepseek-ai/dsh-tool-office` 与 `@deepseek-ai/libreoffice-kit-*`（由 `dsh-desktop-next/tests/payload-exclusions.spec.ts` 锁定配对）。 |

所有产品插件严禁自行复制上述 7 个上游 Office 技能 slug（由 `plugins/scripts/verify-skill-hygiene.mjs` 强制拦截）。在 `dsh-desktop-next` 中如需处理 `.docx` / `.xlsx` / `.pptx`，用户可使用内置 Python/Node 依赖或通过 DSH Terminal 按需安装社区/个人技能。

## 稳定版更新与隔离恢复

OmniMux 使用 `ai.omnimux.desktop`，通过 `app/dsh-desktop-next/src/omnimux-updater/` 独立更新引擎轮询 `https://dl.omnimux.ai/api/desktop/v2/<channel>.json` 与同路径 `.sig` Ed25519 原始字节签名信封。客户端已在 `product-identity.ts` 内置生产验签公钥（`k1`），默认强制校验签名并禁用历史 `api/desktop/version-<channel>.json` 的无签名 404 回退。正式包默认锁定 `stable` 通道（也支持在 `desktop-preferences-extra.json` 中独立保存 `updateChannel`，避免旧版降级启动失败）。

更新公告只使用 OmniMux 官方仓库的 HTTPS 发布页。签名清单里的可选公告链接无效时，客户端仍检查更新，并使用对应版本的官方发布页。

版本检查根据 `minSupportedVersion`、确定性灰度分桶（按安装 UUID 哈希）和系统版本门槛判定可用更新，直接下载版本固化路径 `releases/v<ver>/...`（支持 Range 分片并发、空闲超时、退避重试与 SHA-256 强制校验），并在安装前检查 macOS App Translocation、安装目录写入权限、磁盘余量与 Host 活跃任务（`host/update-tasks.ts` 锁准入并优雅停止 Host）。打包生产环境中，捆绑的 OmniMux 产品插件不会被同版本或更旧的 Profile 本地副本覆盖；Dev 版、源码运行与显式设置 `OMNIMUX_ALLOW_LOCAL_PLUGIN_OVERRIDE=1` 保留本地开发同步行为。

支持 Range 的包在首段读取出现瞬时传输错误时也按分段策略重试。更新确认检查整个 Host 的已启用定时任务，安装准备后再次核对活跃任务与定时任务。出现此前尚未确认的类型时，继续前需要确认。安装与普通退出分别取得确认。HTTP 准入锁排空已进入的请求，Host 计时器仍可运行，更新确认会说明相应的中断风险。

Host 收到桌面关停请求时，在配置热重载队列里等待已提交的操作，然后在同一事务内执行 DSH 清理。若主进程在排队时断开，立即启动有时限的清理。更新仍要求进程正常退出并明确返回清理完成确认。

全新安装默认 seed `desktop` Profile（包含随包 OmniMux 产品 bundle）；若检测到历史 `<home>/profiles/omnimux/package.json`，则自动沿用并持久化为当前 Profile。Dev 使用 `~/.omnimux-dev` 和端口 `45120`；正式环境使用 `~/.omnimux` 和端口 `44120`。Safe Mode 使用临时 Home 和桌面状态目录，跳过产品 seed。退出后恢复普通 Profile 选择；下一次普通启动清理临时环境。

新 Profile 沿用随包 `@deepseek-ai/dsh-base` 默认会话权限 `workspace-write`。[`profiles.ts`](../dsh-desktop-next/src/profiles.ts) 通过 [`profile-permission.ts`](../dsh-desktop-next/src/profile-permission.ts) 分别执行两项一次性迁移：`NextProfiles.ensure()` 调用 `migrateHomePermissionDefault()`（状态标记 `desktop-next-migrations.json` 的 `permissionDefault: 1`，写入前经 `NextRecovery.backupHomeFiles()` 备份），将 `home/cordis.patch.yml` 顶层非 `insert` 条目与未导入的 `settings.yaml` 中旧版 `danger-full-access` 迁回 `workspace-write`；`NextProfiles.ensure()` 与 `create()` 调用 `migratePermissionDefault(name)`（状态标记 Profile `package.json` 的 `desktopNextPermissionDefault: 1`，写入前经 `NextRecovery.backup()` 备份），仅迁移对应 Profile 的 `cordis.patch.yml`。自定义 `presets` 表缺少 `workspace-write` 时跳过迁移；对应标记置位后用户再次显式选择 `danger-full-access` 不会被覆盖。

## 维护者深入阅读

- [Desktop service contract](../dsh-desktop-next/docs/plugin-services.zh.md)
- [Package README](../dsh-desktop-next/README.zh.md)
