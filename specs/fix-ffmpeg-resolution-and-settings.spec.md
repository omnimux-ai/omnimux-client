# Fix(#848): Unified Cross-Platform FFmpeg Resolution, Settings UI, and Transport Error Mapping

## 问题定义

1. **Windows 路径探测与环境变量碎片化**：
   - `omnimux-video`（`src/engine/ffmpeg.js`）仅扫描 Unix 固定目录（`/opt/homebrew/bin`、`/usr/local/bin`、`/usr/bin`），目录拼接未兼容 `.exe`，也不识别 `dir/bin` 嵌套目录及 WinGet / Scoop / Chocolatey / `C:\ffmpeg\bin` 等 Windows 常见安装路径。
   - 跨插件环境变量命名不统一：`omnimux-video` 读取 `OMNIMUX_VIDEO_FFMPEG_PATH` / `DSH_VIDEO_FFMPEG_PATH`，`omnimux-clip` 与 `omnimux-inspiration` 读取 `OMNIMUX_FFMPEG_PATH`，各插件均未读取通用的 `FFMPEG_PATH`；`omnimux-workflow` 与 `omnimux-inspiration` 封面提取路径仍硬编码 `ffmpeg` / `ffprobe` 与 Unix 目录。
2. **缺少桌面设置入口与热更新机制**：
   - 用户无法在设置页查看本机 FFmpeg 检测结果或选择自定义路径，只能手动修改环境变量并重启应用。
   - `omnimux-video` 在 `apply()` 后将 `bin.missing` 状态缓存在闭包内，设置变更无法热生效。
3. **无头分析错误归因失真与安装提示锁定 macOS**：
   - `omnimux/src/headless/transport.js` 将 `videoProcess` 抛出的 `ffmpeg-missing` 错误归类为 `headless-skill-transport-exceeded`（「完整视频准备失败或超出分析容量」），遮蔽真实原因。
   - 多个插件的 `ffmpeg-missing` 报错硬编码 `brew install ffmpeg`，Windows 用户无法获得有效安装指引。

## 先例与设计决策

- **设置存储与路由先例**：沿用 `omnimux/src/settings/schema.js` + `src/reference-storage/http.js` 契约，在 `omnimux` 设置命名空间新增 `ffmpegPath` 字段，并暴露鉴权私有端点 `GET/PUT /omnimux/ffmpeg/config`、`POST /omnimux/ffmpeg/detect` 与 `POST /omnimux/ffmpeg/pick`（支持乐观锁 `expectedRevision` 与 `requestRejection` 校验）。
- **原生文件选择先例**：客户端 `FfmpegSettingsSection.jsx` 复用 `dsh-ui-kit/native-file-picker`（`requestFilePicker`）接入桌面 `filePicker`，Web/无桌面承载时走 Hub `nativeFilePicker` 缝（`POST /omnimux/ffmpeg/pick`）。
- **统一解析链路与 Fail-Closed**：
  - 优先级：`显式参数 > settings.ffmpegPath > 环境变量链 (OMNIMUX_FFMPEG_PATH > OMNIMUX_VIDEO_FFMPEG_PATH > DSH_VIDEO_FFMPEG_PATH > FFMPEG_PATH) > 预留托管目录 ($DSH_HOME/omnimux/tools/ffmpeg/bin) > PATH > 平台兜底目录`。
  - 当用户显式配置了参数、设置项或环境变量路径但路径无效时，必须保持 `missing: true`（Fail-Closed，不得静默回退到系统 `PATH`）。
  - 所有异步探测使用 `fs/promises` + 异步 `spawn`（WinGet `Packages` 仅做有界两层浅扫，禁止全盘递归扫描），避免阻塞 Host 主线程。
  - 通过 `ctx.provide('ffmpegResolver', ...)` 对外提供统一解析与热失效能力，修改配置后立即清理缓存并在下次调用重新探测生效。

## 验收标准

1. 设置页在 OmniMux 与相关媒体插件详情页提供 `FFmpeg 路径` 卡片，支持就绪/缺失/自定义有效/报错/检测中状态展示、文件选取、重新检测、恢复自动检测与保存热生效，且亮暗双主题与窄屏均符合视觉与文案规范（无中点分隔符）。
2. Hub `ffmpegResolver` 与各子插件（`omnimux-video`、`omnimux-clip`、`omnimux-inspiration`、`omnimux-workflow`）均支持 4 个环境变量、引号/目录/`bin` 归一化、Windows `.exe` 与 WinGet/Scoop/Choco 兜底探测，以及 `$DSH_HOME/omnimux/tools/ffmpeg/bin` 预留托管目录。
3. 无头分析 `transport.js` 遇到 `ffmpeg-missing` 时抛出 `headless-skill-transport-unavailable` 并提示安装或前往设置配置 FFmpeg 路径；缺少 FFmpeg 错误按当前系统平台返回 `winget` / `brew` / `apt` 安装指引。

## 回归验证

### 统一环境变量链、引号与目录归一及 Windows 多安装源探测

- 输入范围：显式 `ffmpegPath`、持久化设置 `settings.ffmpegPath`、`OMNIMUX_FFMPEG_PATH` / `OMNIMUX_VIDEO_FFMPEG_PATH` / `DSH_VIDEO_FFMPEG_PATH` / `FFMPEG_PATH`（含带首尾引号、无 `.exe` 后缀、目录、`bin` 子目录及指向 `ffprobe` 的路径）、`$DSH_HOME/omnimux/tools/ffmpeg/bin` 托管目录，以及 Windows `WinGet Links/Packages`、`Scoop`、`Chocolatey`、`C:\ffmpeg\bin`、`ProgramFiles` 模拟目录夹具与 Fail-Closed 无效路径样本。
- 性质：解析始终遵守 `显式参数 > settings > 四环境变量链 > 托管目录 > PATH > 平台兜底目录`；显式或配置路径无效时保持 `missing: true` 且不静默回退 `PATH`；Windows 自动探测返回 `.exe` 成对 `ffmpeg`/`ffprobe` 候选，macOS/Linux 返回对应 POSIX 路径且错误指引不含中点或他端命令。
- 属性用例：`plugins/plugins/omnimux/src/ffmpeg/resolver.test.js`
- 撤回后失败：运行 `node --test plugins/plugins/omnimux/src/ffmpeg/resolver.test.js`（撤回 `FFMPEG_ENV_KEYS` 新环境变量与 `collectAutoProbeCandidates` 的 `win32` 分支），断言 `FFMPEG_ENV_KEYS` 仅余旧键而失败，且 `paths.includes('WinGet Links\\ffmpeg.exe')` 返回 `false`（6 项中 2 项失败）。
- 恢复后通过：同一命令和输入下 `6/6` 用例全部通过，退出码为 0。
- 覆盖边界：Windows `WinGet`/`Scoop`/`Chocolatey` 与 `.exe` 路径由跨平台模拟文件系统与环境变量在 macOS 上测试验证，尚未在物理 Windows 宿主机实测。

### 无头视频分析缺少 FFmpeg 错误归因

- 输入范围：包含超过内联 `9 MB` 传输预算的本地 `.mp4` 引用，且 `videoProcess.execute` 抛出 `{ code: 'ffmpeg-missing' }` 错误。
- 性质：`prepareHeadlessTransport` 必须抛出 `OmnimuxError` 且错误码为 `headless-skill-transport-unavailable`，提示前往设置指定本机 FFmpeg 或安装后重试，不得误归类为 `headless-skill-transport-exceeded`。
- 属性用例：`plugins/plugins/omnimux/src/headless/transport.test.js`
- 撤回后失败：运行 `node --test plugins/plugins/omnimux/src/headless/transport.test.js`（撤回 `transport.js` 的 `ffmpeg-missing` 分支），实际抛出 `code === 'headless-skill-transport-exceeded'`，严格相等断言预期 `'headless-skill-transport-unavailable'` 失败。
- 恢复后通过：同一命令和输入下 `1/1` 用例通过，退出码为 0。

### 设置变更热生效与跨插件 Seam 共享

- 输入范围：经 Hub `ffmpegResolver` seam 与运行时设置注入的初始缺失状态、热失效切换至自定义 `ffmpeg` 路径，以及 `omnimux-video`/`omnimux-clip`/`omnimux-inspiration`/`omnimux-workflow` 在共享 seam、环境变量更新与 HTTP `PUT /omnimux/ffmpeg/config`（含乐观锁冲突与无效输入）下的执行路径。
- 性质：通过设置保存或 `invalidate()` 刷新解析器缓存后，下游执行入口在下一次调用即读取更新后的 `ffmpeg`/`ffprobe` 路径，无需重启宿主或重建插件；设置 UI 在就绪、缺失、自定义校验失败（内联 `role="alert"`）、重检、选文件与恢复自动各状态下无中点与翻译腔。
- 属性用例：`plugins/plugins/omnimux-video/src/engine/ffmpeg.test.js`
- 撤回后失败：运行 `node --test plugins/plugins/omnimux-video/src/engine/ffmpeg.test.js`（在 `omnimux-video/src/index.js` 中撤回 Hub `ffmpegResolver` seam 读取），`createVideoProcessApi` 跳过注入的 `ffmpegResolver` 直接读取宿主环境（期待抛出 `'ffmpeg-missing'` 时实际落入宿主机 `ffprobe` 报错），热更新与 seam 调用计数断言失败。
- 恢复后通过：同一命令和输入下 `20/20` 用例全部通过，退出码为 0。
- 兄弟路径排查：同步核查并修复 `plugins/plugins/omnimux/src/client/FfmpegSettingsSection.test.js`、`plugins/plugins/omnimux/src/ffmpeg/http.test.js`、`plugins/plugins/omnimux-clip/src/motion/ffmpegPipe.test.js`、`plugins/plugins/omnimux-inspiration/src/media-export.test.js` 与 `plugins/plugins/omnimux-workflow/src/workflow/ffmpegBin.test.mjs`。

## 旧标准变更

- `plugins/plugins/omnimux/src/auth/http-routes.test.js` :: `apply mounts auth routes when webServer arrives through inject`
  - 原断言：`paths` 精确清单截止到 `'exact:/omnimux/reference-storage/config'` 后直接接 `'exact:/omnimux/agents'`。
  - 变更原因：本次在 `/omnimux/reference-storage/config` 与 `/omnimux/agents` 之间新增同源鉴权配置路由 `/omnimux/ffmpeg/config`、`/omnimux/ffmpeg/detect`、`/omnimux/ffmpeg/pick`。
  - 新期望与证据：在紧邻 `reference-storage/config` 之后补全三条新建 FFmpeg 路由，经 `node --test plugins/plugins/omnimux/src/auth/http-routes.test.js` 验证全通过。

- `plugins/plugins/omnimux/src/host/apply.test.js` :: `registers media, text, identity, attachments, and catalog seams in a stable order`
  - 原断言：`provided` seam 清单仅包含 `'workbenchMailbox'` 后直接接 `'composerAttachments'`。
  - 变更原因：Hub `apply` 新增 `ctx.provide('ffmpegResolver', ...)` 供多媒体插件共享同一解析与热失效 seam。
  - 新期望与证据：`provided` 在 `'workbenchMailbox'` 之后包含 `'ffmpegResolver'`，经隔离 `DSH_HOME` 运行 `apply.test.js` 验证全通过。

- `plugins/plugins/omnimux/src/host/apply.test.js` :: `registers all 56 tools and every provided seam by default`
  - 原断言：`provided` 默认全景清单未包含 `'ffmpegResolver'`。
  - 变更原因：同上，Hub 默认发布 `ffmpegResolver` seam。
  - 新期望与证据：`provided` 在 `'workbenchMailbox'` 与 `'composerAttachments'` 之间包含 `'ffmpegResolver'`，工具数量仍为 56。

- `plugins/plugins/omnimux/src/host/apply.test.js` :: `disables all gated capabilities when gate.enabled is false`
  - 原断言：`provided` 关闭门控能力后的本地基础 seam 清单未包含 `'ffmpegResolver'`。
  - 变更原因：`ffmpegResolver` 属于本地媒体基础设施 seam（不触发受控网关），在 `workbenchMailbox` 之后同步注册。
  - 新期望与证据：`provided` 包含 `'ffmpegResolver'`，经隔离 `DSH_HOME` 运行 `apply.test.js` 验证通过。

- `plugins/plugins/omnimux/src/host/apply.test.js` :: `fine-grained disables media, text models, and official tools via gate`
  - 原断言：细粒度关闭部分能力后的 `provided` 清单未包含 `'ffmpegResolver'`。
  - 变更原因：同上，Hub 持续提供共享 `ffmpegResolver` seam。
  - 新期望与证据：`provided` 包含 `'ffmpegResolver'`，其余受控工具与 seam 断言保持不变。

- `plugins/plugins/omnimux-video/src/engine/job.test.js` :: `executeVideoProcess: bin.missing throws ffmpeg-missing without spawning`
  - 原断言：硬编码校验报错包含 `/brew install ffmpeg/`。
  - 变更原因：本次修复将缺 FFmpeg 安装提示改为跨平台动态生成（Windows 为 `winget install Gyan.FFmpeg`，macOS 为 `brew install ffmpeg`，Linux 为 `apt install ffmpeg`），导致在 Linux CI 运行器下原 macOS 专属正则失败。
  - 新期望与证据：按当前 `process.platform` 匹配对应的安装命令提示，经 `omnimux-video` 测试套验证通过。
