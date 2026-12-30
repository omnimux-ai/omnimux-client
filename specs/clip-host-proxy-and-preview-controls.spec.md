# 剪辑宿主本地代理转码、中文限额提示与预览清晰度入口规格

## 假设

1. 当前剪辑预览代理链路把原生转码门控在独立桌面桥条件（`window.openreel?.platform === "desktop"`）下，导致在 OmniMux 宿主环境中生成代理时默认回退到浏览器端 `ffmpeg.wasm`（冷拉取约 27 MB 远端核心且缓存上限仅 256 MB）；通过接入宿主本地 FFmpeg 转码服务与有界磁盘 LRU 缓存，可在无远端下载的前提下生成可流式播放的 H.264 MP4 代理片，并按宿主已探测的物理内存放宽预览代理缓存上限（512 MB 至 2 GB）。
2. 当前预览限额横幅直接渲染未翻译英文文本且缺少可操作按钮，部分代理中文词条存在机器误译与禁止的中点分隔符，且简易模式隐藏了专业顶栏导致没有预览画质与代理入口；将限额提示改为简体中文并附快捷恢复按钮、清理错误译文、并在底部播放控制条新增简易模式专用的预览清晰度与代理浮层，可让用户在简易模式与专业模式下均能快速发现并恢复多轨预览流畅度，同时不与专业顶栏形成信息回声。
3. 当宿主本地 FFmpeg 缺失时，拒绝静默回退到远端 `ffmpeg.wasm` 下载（仅在浏览器原生编码器可用时尝试，否则给出明确的中文安装/配置提示），可避免卡在无响应的冷下载流程中；而在离线纯前端独立场景下仍保留原有回退兼容。

## 证伪方式

1. 若在本地 FFmpeg 可用时对 1080×1920 竖屏视频调用代理接口仍输出错误比例、非 `video/mp4`、未命中磁盘 LRU 缓存、并发取消导致共享子进程误杀或产生 `unhandledRejection`，或者拒绝符号链接与路径穿越检查失败，则宿主转码服务假设被证伪。
2. 若在 `ffmpeg-missing` 响应下客户端仍发起远端 `ffmpeg-core.wasm` 下载或未向用户展示中文可操作提示，则无冷下载降级假设被证伪。
3. 若限额提示、代理开关或新建浮层出现未翻译英文、禁用中点字符、多语言词典键冲突、透明透底浮层、390px 窄屏裁切溢出，或破坏既有 `simple-mode-contract` / `apple-hig-clip` / `clip-i18n` 契约断言，则界面与本地化假设被证伪。
4. 若在真实 Chromium 浏览器加真实宿主 FFmpeg 四分屏工程中，从简易模式触发代理生成未能看到首次转码（未缓存）与二次命中（已缓存）回执、未切换到代理源播放，或专业模式与简易模式出现重复控件，则端到端闭环假设被证伪。

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：architecture
- 决策边界：在 `omnimux-clip` 内打通宿主本地 FFmpeg 代理转码接口（含鉴权、内容摘要校验、方向自适应缩放、2 GiB/128 条磁盘 LRU 缓存、并发去重与独立取消）、修正限额提示与代理中文词条、并在播放控制条提供简易模式专用的预览清晰度与代理控制浮层；不修改中心插件 `omnimux` 内部代码与 `mediabunny` 固定版本、不修改官方 DSH 包、不改变 `.workspace-preview-header` 仅专业模式展示的契约，也不影响导出链路始终读取原始分辨率素材。验收指标：真实 FFmpeg 竖屏转码命中缓存且响应带完整安全头、未鉴权 401/403 与缺失 connection 503、全套 i18n 与浮层/Token 门禁通过、真实 Chromium 四分屏双主题与 390px 窄屏交互验证通过。

### 对标 1：OpenReel Video

- 来源：Augani/openreel-video
- 固定版本：ed150e89
- 证据引用：https://github.com/Augani/openreel-video/blob/ed150e89/apps/web/src/stores/preview-proxy-store.ts ；https://github.com/Augani/openreel-video/blob/ed150e89/apps/web/src/components/editor/preview/decoder-refusals.ts ；https://github.com/Augani/openreel-video/blob/ed150e89/apps/web/src/components/editor/preview/ProxyToggleButton.tsx ；https://github.com/Augani/openreel-video/blob/ed150e89/apps/web/src/components/editor/ProxyIngestPanel.tsx
- 证据等级：source-read
- 许可证核验：MIT License，已在 `plugins/plugins/omnimux-clip/LICENSE.openreel.txt` 与 `THIRD_PARTY_NOTICES.md` 保留原始版权与许可声明，未新增第三方复制文件。
- 借鉴点：复用既有 `PreviewProxyCache` 状态机与 `revision` 驱动机制、`DecoderRefusals` 与 `syncProxyOutcomes` 限额解除语义、`PROXY_PRESETS` 档位命名以及 `sharedPlaybackGate` 避让导出和拖动。
- 不采用及原因：不沿用仅限 `window.openreel?.platform === "desktop"` 的原生桥判断（在 OmniMux 宿主中恒为假）；不沿用在本地 FFmpeg 缺失时无条件冷拉取 `unpkg.com` 远端 `ffmpeg-core.wasm` 的回退策略；不沿用仅按横屏上限缩放导致竖屏画面被过度压缩的尺寸计算；不保留未走翻译与带中点的原生 `title` 提示。
- 反面样本或已知限制：上游截至 `ed150e89` 的限额提示硬编码英文且未提供一键降画质/开代理动作，在纯 Web 宿主场景下没有服务端转码接口，长时间拖放与多轨高码率素材容易触发限额或反复拉取 wasm。

### 对标 2：FFmpeg 本地受控转码管道（结合仓内既有安全边界）

- 来源：FFmpeg 7.1.5 及仓内 `plugins/plugins/omnimux-clip/src/motion/ffmpegPipe.js`、`src/media/contactSheet.js`
- 固定版本：FFmpeg 7.1.5（与本机实测一致）；仓内基线提交 `d23639948`
- 证据引用：https://ffmpeg.org/ffmpeg-formats.html#faststart ；`plugins/plugins/omnimux-clip/src/motion/ffmpegPipe.js` ；`plugins/plugins/omnimux-clip/src/media/contactSheet.js` ；`plugins/docs/contracts/plugin-security-boundaries.md`
- 证据等级：local-run
- 许可证核验：未向仓库嵌入或分发 FFmpeg 二进制，仅通过进程调用本机或用户配置的 FFmpeg 可执行文件，遵循既有一致边界。
- 借鉴点：复用 `-protocol_whitelist file,pipe` 输入协议白名单、`defaultFfmpegPool` 分车道并发控制、`runControlled` 进程终止升级、`libx264 -movflags +faststart` 低延迟可拖动 MP4 输出，以及全异步 `node:fs/promises` + 流式读写避免阻塞宿主主线程。
- 不采用及原因：不对代理转码接受客户端传入的本地文件路径或外部 URL，一律经受控媒体句柄或原始字节上传暂存后校验视频魔数与路径边界；不将磁盘缓存设为无上限增长，也不让单一客户端取消请求直接中止其他仍在等待同摘要任务的调用方。
- 反面样本或已知限制：`libx264` 软编在高并发长 4K 源片上存在 CPU 与磁盘占用峰值；通过 `defaultFfmpegPool` 并发限制、180s 单任务超时、同摘要合并去重、2 GiB / 128 条 LRU 淘汰以及播放期避让导出/拖动缓解。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（基于现状最小改动：仅翻译提示并暴露前端入口，不接宿主转码） | 改动面小，无需新增 HTTP 路由与磁盘缓存 | 用户点击生成代理后仍会回退下载约 27 MB 远端 `ffmpeg-core.wasm`，在离线或弱网环境卡死，高码率或 HEVC/ProRes 多轨体验无改善 | 弱网/离线或无 wasm 加速环境下 4K/多轨代理构建超时或直接失败，限额提示仍无法有效闭环 | 放弃 |
| 方案 B（推荐方案：宿主本地 FFmpeg 转码 + 方向自适应与磁盘 LRU 缓存 + 中文可操作限额提示 + 简易模式控制浮层） | 免远端 wasm 冷下载、支持竖屏不畸变缩放、磁盘缓存跨刷新复用、中文错误引导明确且简易/专业双模式无重复控件 | 需新增 3 个受鉴权宿主路由、前后端代理桥接与两处外部适配器组件，需覆盖安全边界、并发取消与真实浏览器实测 | 若宿主机未安装 FFmpeg 且浏览器不支持原生 WebCodecs 转码，则显式提示用户配置 FFmpeg 而不假装可用 | 采用 |

### 证伪条件与最小验证

- 推翻条件：① 本地 FFmpeg 无法输出可解码的 `720×1280` 竖屏 `faststart` MP4 或二次命中缓存失效；② 多调用方并发时取消单个请求误杀另一等待方或触发 `unhandledRejection`；③ 缺失 FFmpeg 时客户端仍发起 `unpkg.com` wasm 下载；④ 真实 Chromium 4 分屏简易/专业双模式出现未翻译英文、中点字符、透底浮层或窄屏溢出。
- 最小实验：先通过 `proxyTranscode.test.js` 用真实本地 FFmpeg 验证竖屏缩放、缓存命中、`cacheOnly`、LRU 淘汰、并发去重取消、路径/符号链接拦截与 HTTP 安全头；再通过 `host-proxy-and-preview-controls.test.js` 验证能力探测、降级路径、中文词典与接缝；最后在真实 Chromium + 真实宿主 FFmpeg 上跑通四分屏代理生成、缓存命中、中文限额提示按钮操作、深浅色与 390px 窄屏实看。
- 原创与许可证声明：宿主代理转码服务、LRU 磁盘缓存、前后端桥接、简易模式控制浮层与中文限额交互均为本仓原创实现；复用 OpenReel MIT 既有的预览代理缓存与限额状态机。

## 回归验证

### 宿主本地 FFmpeg 代理转码、安全边界与缓存去重

- 输入范围：横竖屏与奇数尺寸视频规格、`1080×1920` 真实 MP4、重复请求与 `cacheOnly`、小容量 LRU 边界、并发双请求单方取消、符号链接与路径/非视频载荷、未鉴权/缺失 `connection`/缺失 FFmpeg。
- 性质：方向自适应不放大且输出偶数宽高；首次转码返回 `video/mp4` 与完整安全响应头，二次命中返回已缓存；单方取消不影响另一等待方且无未捕获拒绝；非视频/SVG/本地路径字段/未鉴权请求严格 fail-closed。
- 属性用例：`plugins/plugins/omnimux-clip/src/media/proxyTranscode.test.js`
- 撤回后失败：实现初版验证期间，未对缓存目录先归一化真实路径时在符号链接临时目录下触发 `path-denied`，且 `inFlight` 清理路径使用裸 `promise.finally(...)` 在 `ffmpeg-missing` 分支产生未捕获拒绝；若撤回本次修复，对应 `proxyTranscode.test.js` 用例失败。
- 恢复后通过：运行 `node --test plugins/plugins/omnimux-clip/src/media/proxyTranscode.test.js` 全部 6/6 通过（退出码 0），实测 `1080×1920` 竖屏视频转码为 `720×1280` 与 `540×960`、磁盘 LRU 命中与淘汰、`cacheOnly`、并发去重单方取消及 HTTP 鉴权/MIME/安全头全部达标。

### 中文限额提示、代理译文清理与双模式预览入口

- 输入范围：三种限额提示状态、全部修正后的代理与画质中文词条、宿主能力探测/回退逻辑、`PreviewPlaybackMenu` / `DecoderLimitNotice` / `ProxyToggleButton` 与 `simple-mode-contract` / `apple-hig-clip` / `clip-i18n` 契约。
- 性质：中文提示与按钮无英文回退、无禁用中点、词典零重复键、简易模式有清晰度与代理入口且专业模式不重复展示，浮层不透明且符合 DSW allowlist 令牌约束。
- 属性用例：`plugins/plugins/omnimux-clip/src/client/host-proxy-and-preview-controls.test.js`
- 撤回后失败：若撤回本次改造，`decoderLimitMessage(...)` 在中文环境下回退英文原文、`zh/v1Editing.js` 恢复错误译文（如 `完整 Res`/`离线`/`近处在`），且 `apple-hig.css` 若沿用半透明 `--dsw-specific-menu` 与暗色同值令牌则出现浮层透底与主按钮白底白字不可读。
- 恢复后通过：运行 `node --test plugins/plugins/omnimux-clip/src/client/host-proxy-and-preview-controls.test.js plugins/plugins/omnimux-clip/src/client/clip-i18n.test.js plugins/plugins/omnimux-clip/src/client/simple-mode-contract.test.js plugins/plugins/omnimux-clip/src/client/apple-hig-clip.test.js` 全部通过（退出码 0），`verify:stages`、`verify:dsw-tokens` 与 `guard:popover` 0 阻断项，且真实 Chromium 暗/浅双主题与 390px 窄屏实看确认浮层不透明（暗色 `rgb(44, 44, 46)`、浅色 `rgb(255, 255, 255)`）、按钮对比清晰、无重复控件与零报错。

### 评审加固：严格视频魔数、并发强制重编、活动流保护与错误脱敏

- 输入范围：无宿主源工程条目返回的真实 `400 media_missing`、`force: true` 并发覆盖与 `dispose()`、双等待方同时取消后恢复、LRU 命中刷新顺序与活动 `openRange` 读取保护、伪造 `.mp4`（`ffconcat`/HTML/SVG/PNG/WAV/`video/svg+xml`）、预暂存缺失 FFmpeg 与非法档位，以及含本机路径的 FFprobe/FFmpeg 错误输出。
- 性质：强制重编按摘要串行中止旧任务且无并发竞态；所有报错均脱敏不含本机或二进制路径；伪造非视频载荷严格返回 `415` 且不启动 FFmpeg；活动流读取不被淘汰中断；缺失 FFmpeg 与非法档位在暂存前被拒绝。
- 属性用例：`plugins/plugins/omnimux-clip/src/media/proxyTranscode.test.js`
- 撤回后失败：撤回对应修复后，`force: true` 会同时启动两个 FFmpeg 进程争抢同一缓存路径、伪造 `.mp4` 会绕过魔数检查、FFprobe/FFmpeg 错误正文会透出本机路径、活动流可能在淘汰中被删除。
- 恢复后通过：运行 `corepack pnpm --dir plugins --filter omnimux-clip test` 全部 634/634 通过（0 失败，0 跳过，退出码 0）。

### 评审加固：客户端 `media_missing` 回退、超时鉴权报错与无 wasm 冷下载

- 输入范围：`400 media_missing`、`401`/`403`/`504`/`TimeoutError`、`probeHostProxyCapabilities({ force: true })` 恢复缓存，以及 `resolveHostOrBrowserProxy` 在已知/返回 `ffmpeg-missing` 与 `offline` 下的分支。
- 性质：真实 `400 media_missing` 正常回退上传或返回 `not-cached`；`401`/`403`/`504`/`TimeoutError` 显式报错而不映射为 `offline`；`force: true` 探测更新缓存；`ffmpeg-missing` 时跳过上传且不触发远端 `ffmpeg-core.wasm` 回退。
- 属性用例：`plugins/plugins/omnimux-clip/src/client/host-proxy-and-preview-controls.test.js`
- 撤回后失败：撤回对应修复后，`media_missing` 无法回退上传，`401`/`403`/`504` 会错误映射为 `offline` 触发 wasm 回退，强制重探不会刷新缓存，`ffmpeg-missing` 仍可能发起上传。
- 恢复后通过：运行 `corepack pnpm --dir plugins --filter omnimux-clip test` 全部 634/634 通过（0 失败，0 跳过，退出码 0）。
