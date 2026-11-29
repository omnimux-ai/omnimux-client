# 修复长视频音频分离卡死与 `Audio separation is already in progress.` 误报 (#481)

## 背景

在 OmniMux Clip（含独立剪辑工坊与工作流画布、简易与专业模式）中对长视频（例如 72:47 1280x720 MP4）点击右键「分离音频」时，功能常静默无反应，再次点击立即弹出未汉化错误 `无法分离音频 / Audio separation is already in progress.`。经源码排查存在四层叠加根因：

1. `separate-audio.ts` 在 `(media.metadata.audioTrackCount ?? 1) <= 1` 且无桌面独立 sidecar 时无条件调用 `ffmpeg.wasm` `probeAudioStreams`，触发 `unpkg.com` `26.9 MB` WASM 无超时冷下载并将整部原片写入 WASM 内存。
2. `extractAudioWav` 再次将整部 MP4 拷贝至 WASM 内存并解码为 `pcm_f32le` 48 kHz 立体声 WAV（72 分钟约 1.68 GB），极易超时、卡死或引发内存溢出。
3. `separate-audio.ts` 导入音轨文件时传入 `generateWaveform = true`，导致同步等待全长波形计算完成（72 分钟约 43.67 万个采样点）后才挂载音轨。
4. `clip-slice.ts` 的 `separatingClips` 为非响应式内存 `Set`，`ClipContextMenu.tsx` 未在分离中禁用菜单项或提示状态，未接入后台任务注册表，且错误提示缺少简体中文词条。

## 假设

假设在 `omnimux-clip` 中改为通过 `mediabunny` 对容器切片流式探测音轨数量并按源编码无损重封装抽轨（兼容 `edts` 负起始时间戳归一化）、在 `MediaBunnyEngine` 与 `clipVault.js` 支持 `audio/mp4` 音频媒体识别、导入分离音频时复用原片波形或交由后台异步生成、为 `ffmpeg-fallback.ts` 核心下载增加超时保护、在同源音频解码兄弟路径 `audio-engine.ts` 与 `load-audio-buffer.ts` 优先走 `decodeAudioBufferStreaming`，同时暴露响应式 `separatingClipIds` 状态与中文文案后：长视频（包括含负起始 priming 时间戳的标准快启 AAC MP4）能够在本地秒级完成音频分离，完全不触发冷拉取远端 `ffmpeg-core.wasm`、不滞留未响应锁并向用户展示正确可理解的中文状态与报错。

## 证伪方式

以下任一条件成立即推翻上述假设，必须停下修复并重新验证：

1. 对含标准 `edts` priming 负时间戳或双音轨的真实 H.264 + AAC MP4 触发 `extractAudioTracks` 或编辑器右键「分离音频」时，仍发起任何 `unpkg.com` 请求、`mediabunny` 抛出时间戳负数异常、生成空音频轨道或无法被 Web Audio / `mediabunny` 正常解码。
2. 点击「分离音频」后 `separatingClipIds` 在进行中未反映忙碌状态、菜单未禁用或文案未本地化，或在任务完成、失败与取消任一退出路径后未释放 `separatingClipIds` 导致片段永久锁死。
3. 回退核心修复（移除 `extractAudioTrackStreamCopy`、`audio/mp4` 识别、`normalizeAudioPacketForMux` 或下载超时保护）后，新增回归测试未稳定报错证伪，或兄弟路径 `audio-engine.ts` / `load-audio-buffer.ts` / `clipVault.js` 在相同输入下仍退回无保护的 `ffmpeg.wasm` 全量下载。

## 设计与改动清单

1. **流式抽轨 (`core/media/extract-audio-stream.ts` 与 `core/media/index.ts`)**：导出 `probeAudioTracksFast`、`extractAudioTrackStreamCopy`、`selectAudioStreamContainer`、`normalizeAudioPacketForMux`，通过 `BlobSource` + `EncodedPacketSink` 流式抽取兼容音轨封装为 `.m4a`/`.webm`/`.mp3`/`.flac`/`.wav`，仅在编码或容器不受浏览器支持时优雅回退 `extractAudioWav`。
2. **容器与宿主识别 (`core/media/mediabunny-engine.ts` 与 `src/media/clipVault.js`)**：支持 `audio/mp4` 与 `audio/x-m4a`，`clipVault` 保留 SVG/HTML 与恶意后缀拦截不变，对 `.m4a` 或声明 `audio/mp4` 的 ISO BMFF 音频切片正确归类为 `audio/mp4`。
3. **非阻塞分离流程 (`web/services/separate-audio.ts`)**：跳过无必要的远端 WASM 二次探测，优先流式重封装抽轨，使用 `generateWaveform = false` 与 `untracked: true` 导入并在单音轨场景复用已有波形，支持 `AbortSignal` 取消。
4. **超时保护与兄弟路径 (`core/media/ffmpeg-fallback.ts`、`core/audio/audio-engine.ts`、`web/utils/load-audio-buffer.ts`、`live/native-analyze.ts`)**：为 `fetchCoreFile` 增加 20s 单次请求超时与取消传播；音频引擎、分析加载器与原生分析解码器优先使用 `decodeAudioBufferStreaming`。
5. **状态锁、后台任务与本地化 (`clip-slice.ts`、`project-store.ts`、`ClipContextMenu.tsx`、`i18n/zh/v1Editing.js`)**：维护响应式 `separatingClipIds`，通过 `backgroundTasks.track` 注册可取消任务，通用按扩展名清理轨道名，在菜单禁用并显示「正在分离音频…」，补齐简体中文文案并同步更新 `openreel-vendor-contract.md`。

## 验证计划

- 编写独立回归测试 `plugins/plugins/omnimux-clip/src/client/separate-audio.test.js`（真实 `mediabunny` 二进制夹具 + `unpkg.com` 网络陷阱 + 双向证伪）与 `clipVault.test.js` 音频识别扩展用例。
- 在隔离工作树执行全量插件构建、单测、`verify:dsw-tokens`、`guard:popover`、`bundle-lock.mjs` 与 `workspace-check.mjs --check`。
- 使用 `ego-browser` 在独立任务空间对工作树构建产物运行真实 H.264 + AAC MP4（含 `edts` 负时间戳）浏览器端右键「分离音频」验证并保存证据，合入后同步 Dev 并复核。
