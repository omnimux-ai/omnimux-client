# Fix multi-track preview frame DOMException guards and error diagnostics

## 背景与根因

公开工单：[#1852](https://github.com/omnimux-ai/omnimux-client/issues/1852)

正式版渲染器日志上报 `[Preview] Multi-track frame error: [object DOMException]`（脱敏指纹 `71965dd25e114e66`）。核查 `plugins/plugins/omnimux-clip/src/client/openreel/web/components/editor/Preview.tsx` 的 `processMultiTrackFrame` 调用链及关联预览助手，确认不属于工具契约、参数校验或窗口连接问题，而是以下 5 处渲染与生命周期缺口：

1. **未固定（unpinned）的 `imageBitmapCacheRef` 会在帧绘制期间关闭 `ImageBitmap`**：与已使用 `isPinned` 的 `nativeImageBitmapCacheRef` 不同，`imageBitmapCacheRef` 在并发 `preCacheAllImageBitmaps()`（`await` 后未复查 `has(clip.id)`）、同帧后续图片触发 LRU 淘汰、或 `followBitmapBudget()` 收缩预算时，可能同步调用 `bitmap.close()` 关闭仍在 `imageClipFrames` 中待绘的位图，导致 `drawImage` 抛出 `DOMException: InvalidStateError`。
2. **WebGPU 分支的 `createImageBitmap(frame)` 缺少保护且缺乏 `finally` 释放**：当 `preparePreviewFrame` 捕获异常后回退原始画布（或 WebGPU 在异步等待期间完成初始化）时，`Preview.tsx` 在无 `try/catch` 处再次调用 `createImageBitmap(frame)`，且异常会跳过 `validFrames`、`tempBitmaps` 与 `subjectFrame` 的释放。
3. **启动多轨播放时未守卫 `0x0` 主画布**：`startMultiTrackPlayback` 直接执行 `new OffscreenCanvas(canvas.width, canvas.height)`，在面板折叠或未完成布局时可能创建 `0x0` 离屏画布，随后 `mainCtx.drawImage(offscreen, 0, 0)` 抛出 `DOMException: InvalidStateError`。
4. **`drawLaidOutFrame` 缺少零尺寸与空裁剪区域守卫**：已关闭 `ImageBitmap`（`width === 0, height === 0`）、`0x0` 画布及零宽高裁剪区域直接传入 `ctx.drawImage`。
5. **过期播放会话清理与错误日志不透明**：已停止（`!isActive`）的异步帧在 `catch` 仍会打印错误并调用 `cleanupSessionPlayback()`（清空可能属于新会话的共享缓存 refs）与 `pause()`；活跃态直接把 `DOMException` 传给 `console.error` 时会被捕获为 `[object DOMException]`，丢失阶段与错误名。

## 改动摘要

- 新增 `plugins/plugins/omnimux-clip/src/client/openreel/web/components/editor/preview/multitrack-frame-guard.ts`：
  - `ensureDrawableCanvasSize`：保障主画布与离屏画布尺寸为正，不可恢复时返回 `null`。
  - `hasDrawableDimensions`：统一拦截 `null`、`0x0` 画布、已关闭 `ImageBitmap` 与无帧尺寸视频元素。
  - `pinCacheKey` / `storeBitmapWithoutOverwrite`：帧期间固定 `imageBitmapCacheRef` 键并在释放后触发超预算裁剪，后台预热遇到已存在键时保留原位图并关闭副本。
  - `createGpuLayerBitmap`：安全创建 WebGPU 图层位图，跳过 `0x0`/已关闭源并在失败时记录脱敏告警而非崩溃。
  - `formatMultiTrackFrameError`：提取 `stage`、`name` 与脱敏消息（替换 `file:`/`blob:`/`http(s):`/`data:` 与磁盘路径为 `[redacted]`），避免输出 `[object DOMException]`。
- 修改 `plugins/plugins/omnimux-clip/src/client/openreel/web/components/editor/preview/canvas-renderers.ts`：`drawLaidOutFrame` 对非视频零尺寸源及空裁剪区域安全返回并平衡 `save/restore`。
- 修改 `plugins/plugins/omnimux-clip/src/client/openreel/web/components/editor/Preview.tsx`：接入上述全部守卫、`inFlightImagePinnedCountsRef`、超大静帧不入缓存避免全量驱逐、缓存帧不可绘时回退实时渲染、`finally` 全量释放、以及 `processMultiTrackFrame` 与兄弟路径 `startPlaybackForClip` 的 `!isActive` 守卫与脱敏日志。

## 回归验证

### 多轨预览帧 DOMException 守卫与脱敏日志

- 输入范围：零尺寸或已关闭的 `ImageBitmap` 与画布、零宽高裁剪矩形、`DOMException`（含跨 realm 对象与带路径/URL 消息）、并发图片预热覆盖与预算收缩场景，以及 `Preview.tsx` 的多轨与单轨帧循环源码接线。
- 性质：`drawFrameWithTransform` 与 `createGpuLayerBitmap` 对不可绘源安全跳过且不抛异常；`ensureDrawableCanvasSize` 仅返回正尺寸或 `null`；`pinCacheKey` 与 `storeBitmapWithoutOverwrite` 保护活跃位图不被预热覆盖或提前驱逐；`formatMultiTrackFrameError` 输出阶段与错误名并脱敏路径/URL，不产生 `[object DOMException]`；`Preview.tsx` 过期会话不误清理新会话缓存且在 `finally` 释放资源。
- 属性用例：`plugins/plugins/omnimux-clip/src/client/multitrack-frame-guard.test.js`
- 撤回后失败：在内存临时撤回 `canvas-renderers.ts` 零尺寸/空裁剪守卫、`multitrack-frame-guard.ts` 关键判断及 `Preview.tsx` 错误日志守卫后运行 `node --test src/client/multitrack-frame-guard.test.js`，退出码 1，`6` 项业务断言全部失败（`AssertionError` 含 `expected { width: 1280, height: 720 } actual { width: 0, height: 0 }`、`InvalidStateError: The image argument is a canvas element with a width or height of 0.`、`[object DOMException]`、`expected null actual { bitmap, owned: true }`、`expected 'kept-existing' actual 'stored'`、`must not log raw DOMException`）。
- 恢复后通过：恢复源码并合入独立评审修复（`startPlaybackForClip` `!isActive` 前释放 `input`、超大静帧 `applyEffectsToFrame` 抛错释放、`MAX_ERROR_MESSAGE_CHARS=240` 与扩展脱敏规则、未固定 `0x0` 缓存死条目清理与替换、`cache.set` 抛错回滚 pin 与关闭位图）后运行同一命令 `node --test src/client/multitrack-frame-guard.test.js`，6/6 通过，退出码 0。

## 兄弟路径排查

- `startPlaybackForClip`（`Preview.tsx`）：已同步补齐 `!isActive` 守卫与 `formatMultiTrackFrameError(error, "single-clip")`。
- `nativeImageBitmapCacheRef`（`Preview.tsx`）：此前已通过 `isPinned` 与 `NativeImageLeaseManager` 保护位图生命周期，本次对齐了 `imageBitmapCacheRef` 的缺口。
- `drawBlurredBackdrop`（`Preview.tsx`）：此前已有 `sourceWidth <= 0 || sourceHeight <= 0` 提前返回保护。
- `renderFrameDirectly` / `renderFrameToCanvas`（`Preview.tsx`）：此前已有 `canvas.width === 0 || canvas.height === 0` 恢复为 `previewRes` 的守卫。
- `renderAllLayersWithGPU`（`Preview.tsx`）：内部已用 `try/catch/finally` 捕获异常并释放纹理。
- `RenderCache.loadAndDecode`（`core/render-cache/render-cache-engine.ts`）：内部已捕获异常返回 `null`；消费端本次补齐了 `cachedBitmap` 非可绘时的回退保护。
