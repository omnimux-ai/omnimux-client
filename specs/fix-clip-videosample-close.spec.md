# 修复 omnimux-clip 异常路径未关闭 VideoSample 触发 GC 告警

## 背景与根因

正式版（`v2.0.46`，指纹 `64803e4100f77d86`）渲染进程出现 4 次 `console` 错误日志：
`A VideoSample was garbage collected without first being closed. For proper resource management, make sure to call close() on all your VideoSamples as soon as you're done using them.`

经全仓检索与调用链排查，该问题不属于工具契约、参数校验、窗口连接或静默吞错问题：

1. 该告警文本仅存在于 `mediabunny` 的 `FinalizationRegistry` 回调（`src/sample.ts`），当 `VideoSample` 被垃圾回收前未调用 `close()` 时通过 `Logging._error(...)` 输出，因异步 GC 无调用栈，宿主侧归类为 `desktop-shell / renderer`。
2. 全仓仅 `omnimux-clip` 使用 `mediabunny` 的 `VideoSample` / `VideoSampleSink` / `CanvasSink` / `VideoSampleSource`（中心插件 `omnimux/lib/video-inspect.js` 仅解析容器元数据，不解码视频帧）。
3. 对 `omnimux-clip` 全部 5 处 `VideoSample` 使用点逐一核查发现两处未受 `finally` 保护的确定性泄漏路径（外加 `decodeFrame` 的防御性收口与 `export-worker.ts` 取消后入队帧泄漏）：
   - `plugins/plugins/omnimux-clip/src/client/openreel/core/video/video-engine.ts`：`preloadFrames` 与 `preloadFramesRange` 在 `for await (const sample of sink.samplesAtTimestamps(timestamps))` 内直接调用 `sampleToUprightBitmap(sample)` 与 `this.cacheFrame(...)`，仅在正常分支与返回 `null` 分支调用 `sample.close()`；一旦两者任一抛错，当前已产出的 `VideoSample` 会跳过 `close()` 并泄漏至 GC。
   - `plugins/plugins/omnimux-clip/src/client/openreel/core/export/export-worker.ts`：`processFrame` 创建 `new VideoSample(item.frame, ...)` 后仅在 `await videoSource.add(videoSample)` 成功返回后调用 `videoSample.close()`，`catch` 仅关闭 `item.frame`，编码器抛错时 `VideoSample` 必定泄漏；同文件 `queueFrame` 在 `cancelled` 为 `true` 后仍将帧压入 `frameQueue`，而 `processFrameQueue` 因 `!cancelled` 跳过循环，导致取消后到达的 `ImageBitmap` 无人关闭。

## 修复方案

- `plugins/plugins/omnimux-clip/src/client/openreel/core/video/video-engine.ts`：
  - `preloadFrames` 与 `preloadFramesRange` 将 `sampleToUprightBitmap(sample)` 与 `this.cacheFrame(...)` 统一包入 `try { ... } finally { sample.close(); }`，确保返回 `null`、位图解码抛错与缓存写入抛错时均立即释放 `VideoSample`。
  - `decodeFrame` 将 `sample` 消费逻辑包入 `try { ... } finally { sample.close(); }`，保持原有返回 `null` 行为并消除后续改动引入泄漏的可能。
- `plugins/plugins/omnimux-clip/src/client/openreel/core/export/export-worker.ts`：
  - `processFrame` 在 `await videoSource.add(videoSample)` 后立即关闭 `videoSample` 与 `item.frame`（先于 `postMessage({ type: "frameProcessed" })`），并在 `finally` 中兜底关闭未释放的 `videoSample` 与 `item.frame`，保证异常路径不泄漏且正常路径不重复关闭。
  - `queueFrame` 在 `cancelled` 已置位时直接关闭 `frame` 并返回，避免取消后入队帧滞留。

## 兄弟路径排查

- `plugins/plugins/omnimux-clip/src/client/openreel/web/components/editor/preview/playback-canvas-stream.ts` 与 `Preview.tsx`：`selected` 在 `finally` 关闭、`this.next` 在 `reset()` / `dispose()` 关闭，在 `dispose()` 后晚到的帧也会即时关闭。已在真实 Chromium（`ego-browser` 隔离任务空间）挂载 `mediabunny@1.66.8` 与 `fixture-video.mp4`，覆盖前向跳帧、大跨度重寻、`delta < 0` 回退、内存压力切换、并发预热中 `dispose()`、直接 `input.dispose()`、`CanvasSink.getCanvas()` 竞态以及 30 轮 `samples().return()` 竞态，配合多轮 `HeapProfiler.collectGarbage` 均录得 0 次 `VideoSample` GC 告警；隔离对照实验仅在 `samplesAtTimestamps` 循环体内抛错且缺少 `finally` 时稳定复现同文告警。
- `plugins/plugins/omnimux-clip/src/client/openreel/core/export/webcodecs-backend.ts`：`addVideoFrame` 已在 `finally` 中执行幂等 `release()` 并在 `abort()` 遍历 `pendingFrameReleases`，无泄漏。
- `plugins/plugins/omnimux-clip/src/client/openreel/core/media/decode-audio-streaming.ts`、`audio-priming.ts` 与 `aac-surround-order.ts`：均为 `AudioSampleSink`，已使用 `try { ... } finally { sample.close(); }`。
- 单独观察（非 `VideoSample`，不在本次最小修复范围）：`export-worker.ts` 的 `addAudio` 与 `mediabunny-engine.ts` 波形抽样 `AudioSampleSink.samplesAtTimestamps` 同样缺少 `try ... finally { sample.close(); }`，可在后续音频资源收口任务中处理。
- 归因边界：因 `FinalizationRegistry` 异步触发且无 JS 调用栈，线上 4 条日志无法反推单一调用帧；本次已收口全部未受保护的 `VideoSample` 路径并完成真实 Chromium 预览流排查，合入发布后需通过体验哨兵复核指纹 `64803e4100f77d86` 归零。

## 回归验证

### VideoEngine 帧预加载与单帧解码在异常路径泄漏 VideoSample

- 输入范围：通过 `esbuild` 打包真实 `VideoEngine` 与 `sampleToUprightBitmap`，使用追踪 `close()` 计数与 `Input[Symbol.dispose]` 计数的假桩覆盖 `preloadFrames`（含 `null` 样本、0° 未旋转 `toVideoFrame()` 路径抛错、90° 旋转 `OffscreenCanvas` 路径抛错、`cacheFrame` 抛错、位图返回 `null`）、`preloadFramesRange`（位图抛错、`cacheFrame` 抛错、正常缓存）及 `decodeFrame`（成功、位图抛错）。
- 性质：无论解码成功、返回 `null` 或任一步骤抛错，每个非空 `VideoSample`（及未旋转路径创建的 `VideoFrame`）的 `close()` 必须恰好调用 1 次，且 `Input[Symbol.dispose]` 恰好调用 1 次。
- 属性用例：`plugins/plugins/omnimux-clip/src/client/video-engine-videosample-close.test.js`
- 撤回后失败：修复前执行 `node --test plugins/plugins/omnimux-clip/src/client/video-engine-videosample-close.test.js`，4 项用例 3 项失败（退出码 1）：`preloadFrames` 与 `preloadFramesRange` 在 `sampleToUprightBitmap` 或 `cacheFrame` 抛错时 `sampleCloseCount` 为 `0 !== 1`（`decodeFrame` 通过）。
- 恢复后通过：应用 `finally` 保护后执行同一命令，4/4 全部通过（退出码 0）。

### export-worker 编码异常与取消后入队帧泄漏 VideoSample 和 ImageBitmap

- 输入范围：通过 `esbuild` 打包真实 `export-worker.ts` 并在隔离沙箱注入 `self` / `postMessage` 与可追踪 `close()` 的 `mediabunny` 桩，覆盖 `videoSource.add` 正常返回、`videoSource.add` 抛错以及 `cancel` 后再发送 `addFrame` 三种路径。
- 性质：成功路径须在发送 `frameProcessed` 之前将 `VideoSample` 与 `ImageBitmap` 各关闭 1 次；`videoSource.add` 抛错路径须上报错误并将 `VideoSample` 与 `ImageBitmap` 各关闭 1 次；`cancel` 后到达的 `addFrame` 不得创建 `VideoSample` 且须立即关闭 `ImageBitmap`。
- 属性用例：`plugins/plugins/omnimux-clip/src/client/export-worker-videosample-close.test.js`
- 撤回后失败：修复前执行 `node --test plugins/plugins/omnimux-clip/src/client/export-worker-videosample-close.test.js`，3 项用例 2 项失败（退出码 1）：`videoSource.add` 抛错时 `VideoSample.closeCount` 为 `0 !== 1`；`cancel` 后 `addFrame` 等待 `frame.close()` 超时（`ImageBitmap` 滞留队列未关闭）。
- 恢复后通过：应用 `finally` 保护与 `queueFrame` 取消拦截后执行同一命令，3/3 全部通过（退出码 0）。
