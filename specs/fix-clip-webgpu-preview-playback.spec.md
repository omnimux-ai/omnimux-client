# 修复剪辑器 WebGPU 多图层预览覆盖、Renderer resize 死代码与多轨实时播放重解码

关联工单：`#1126`

## 假设

剪辑器（`omnimux-clip` 内嵌 OpenReel 预览管道）在实时多轨播放时出现主画面异常、分辨率滞留和播放卡顿，源自三处可定位的运行时缺陷及一处同类兄弟缺陷：

1. `WebGPURenderer` 在同一 `GPURenderPassEncoder` 内绘制多层时复用同一个 `transformUniformBuffer` / `borderRadiusUniformBuffer`，`queue.writeBuffer` 在 `queue.submit` 前覆盖前序图层矩阵与不透明度，导致所有层按最后一层变换绘制；`WebGPUEffectsProcessor.applyBlurPass` 对横纵两趟模糊 compute pass 复用同一个 `blurUniformBuffer`，存在相同覆盖缺陷。
2. `Preview.tsx` 的被动 `useEffect` 对比 `canvas.width !== previewRes.width` 决定是否调用 `rendererRef.current.resize()`，由于 React commit 和 `useLayoutEffect` 已先更新 DOM canvas 尺寸，该判断恒为 `false`，且异步初始化完成时未按最新 `previewRes` 校准。
3. `Preview.tsx` 的 `startMultiTrackPlayback`（以及单轨回退 `startPlaybackForClip`）每帧调用 `CanvasSink.getCanvas(sourceTime)`，底层每次都会新建 `VideoDecoder` 并从前一关键帧重解码至目标时间，在长 GOP 或单关键帧素材上导致严重耗时膨胀与卡顿。

## 证伪方式

- 在模拟 WebGPU 延后提交语义的 `GPUDevice` 下，若修复后仍出现任意一层在 `queue.submit()` 时读到其他层的变换矩阵、不透明度或模糊方向，或销毁时存在未释放的 uniform buffer，则假设 1 不成立。
- 在 DOM canvas 已先更新至目标竖屏尺寸、而 renderer 仍处于横屏尺寸（含异步初始化竞态）的场景下，若修复后 `syncRendererDimensions` 未触发 `renderer.resize()`，或 `WebGPURenderer.resize()` 在尺寸未变化时仍销毁重建 framebuffer，则假设 2 不成立。
- 在变帧率单关键帧序列正向播放（含 `0.9x` 变速重复查询）时，若 `PlaybackFrameCursor` 与 `sink.getCanvas()` 返回帧时间戳不一致、打开超过 1 个前向迭代器，或反向跳转/销毁时未关闭迭代器，则假设 3 不成立。

## 免调研声明

本次属于既有多轨预览管道（OpenReel WebGPU 与 MediaBunny）内的确定性缺陷修复，不新增外部依赖、不改变公共工具契约、不修改持久化 Schema。顺序前向游标设计直接复用仓内既有 `ExportFrameDecoder`（`mediabunny-engine.ts`）的单帧前瞻不变量，独立 uniform buffer 池与尺寸跟踪亦遵循标准 WebGPU 命令行提交契约，故豁免外部开源对标调研。

## 兄弟路径排查

- `WebGPURenderer.renderLayerWithTransform` 与 `renderLayerWithBorderRadius`：均存在同 pass 单 buffer 覆写问题，已一并改为按层复用独立 buffer 池（`transformUniformBuffers` / `borderRadiusUniformBuffers`），并在 `destroy()` 与重建时全量释放。
- `WebGPUEffectsProcessor.applyBlurPass`：同一 `commandEncoder` 中横向 `(1, 0)` 与纵向 `(0, 1)` 模糊 pass 共用同一个 `blurUniformBuffer`，已一并拆分为 `blurUniformBuffers: [GPUBuffer, GPUBuffer]`。
- `MotionGpuCompositor.addLayer` / `finish`：逐层独立 `encoder` 并立即 `device.queue.submit()`，不存在同提交内 buffer 覆盖问题，保持不变。
- `WebGPURenderer.renderFrameBufferToScreen`：每帧仅一次 present pass 绘制，不存在多层覆盖。
- `Preview.tsx` 的 `startPlaybackForClip` 通过 `PlaybackFrameCursor` 包装 `rawSink`（`NativeCanvasSink` 无 `canvases()` 方法，自动直通保留桌面原生解码语义）；`initClipResources` 对原生路径直接返回 `NativeCanvasSink`，仅对 MediaBunny `CanvasSink` 分支包裹 `PlaybackFrameCursor`（`poolSize: 4`），并在 `input[Symbol.dispose]` 中先调用 `sink.dispose()`。
- 导出引擎 `VideoEngine.composeFrameOnce` 使用 Canvas2D 合成且 `ExportFrameDecoder` 已使用顺序前向游标，不受上述三类问题影响。

## 回归验证

### WebGPU 多图层合成共享 Uniform Buffer 覆盖（含 Blur 兄弟路径）

- 输入范围：2、3、5 层混合堆栈（含普通 transform 层、圆角 `borderRadius > 0` 层与全屏透明覆盖层，模拟竖屏模板实景坐标与缩放），以及双趟分离高斯模糊 compute pass，使用延后至 `queue.submit()` 才读取 buffer 内容的假 `GPUDevice`。
- 性质：同一提交内每一层 draw 调用在 `queue.submit()` 时均读取各自独立的变换矩阵与不透明度，横向模糊 pass 读取 `(1, 0)`、纵向模糊 pass 读取 `(0, 1)`，且 `destroy()` / `dispose()` 释放全部已分配 uniform buffer。
- 属性用例：`plugins/plugins/omnimux-clip/src/client/webgpu-preview-playback.test.js`
- 撤回后失败：撤回 `webgpu-renderer-impl.ts` 与 `webgpu-effects-processor.ts` 修复后运行 `node --test plugins/plugins/omnimux-clip/src/client/webgpu-preview-playback.test.js`，断言失败：`layer 0 matrix[0] expected 1, got 0.20200000703334808`，且模糊兄弟用例失败：`horizontal and vertical blur passes must not share one uniform buffer`。
- 恢复后通过：恢复修复后运行同一命令，9/9 用例通过（0 失败，退出码 0）。在真实 Chromium Metal WebGPU 下复测竖屏 4 层模板，修复后输出与 Canvas2D 参考帧 `meanAbs = 0.132`（`>16` 像素占比 `0.129%`）。

### 预览画布尺寸变更时 WebGPU Renderer resize 死代码

- 输入范围：DOM `<canvas>` 已先更新至目标尺寸 `1080×1920` 但 renderer 记录尺寸仍为 `1920×1080`、重复传入相同尺寸、异步初始化或设备重建后 `currentSize` 未知（`null`）、无效零尺寸以及 `WebGPURenderer.resize()` 同尺寸/异尺寸调用。
- 性质：`syncRendererDimensions` 按 renderer 自身跟踪尺寸与目标尺寸比对，仅在尺寸真实变化或未知时调用 `renderer.resize()`；`WebGPURenderer.resize()` 在尺寸未变化时不销毁重建 framebuffer，在尺寸变化时销毁旧缓冲并按新尺寸重建。
- 属性用例：`plugins/plugins/omnimux-clip/src/client/webgpu-preview-playback.test.js`
- 撤回后失败：撤回 `webgpu-renderer-impl.ts`（`resize` 同尺寸保护）后运行 `node --test plugins/plugins/omnimux-clip/src/client/webgpu-preview-playback.test.js`，断言 `renderer.frameBuffers[0]` 应复用原实例失败（旧缓冲 `id: 1` 被销毁并重建为 `id: 3`）；`syncRendererDimensions` 对照旧逻辑 `canvas.width !== targetWidth` 在 DOM 先更新场景下永不触发 `resize`。
- 恢复后通过：恢复修复后运行同一命令，9/9 用例通过（0 失败，退出码 0）；Chromium 中从 `1920×1080` 初始化再经 `syncRendererDimensions` 切换至 `1080×1920` 后，与直接 `1080×1920` 初始化像素误差完全一致（`meanAbs = 0.132`）。补充覆盖 `endFrame()` 异步 `mapAsync` 挂起期间调用 `resize()` 延迟生效、不破坏读回缓冲的回归用例。

### 多轨实时播放逐帧回溯关键帧重解码

- 输入范围：模拟 24fps 封装于 60fps 时基的 VFR 帧时间戳序列（`0.05s / 0.0333s` 交替间隔），覆盖 `0.9x` 变速 30fps 正向播放（含重复命中同一源帧）、超过 `forwardWindowSec = 2.0` 的前向跳转、反向跳帧、首帧之前查询、无 `canvases()` 的原生 sink 以及迭代器抛错恢复。
- 性质：正向播放时与参考 `sink.getCanvas(t)` 返回完全一致的帧时间戳且仅打开 1 个前向迭代器（`getCanvas` 调用 0 次）；前向大跳、反向跳帧、抛错及 `dispose()` 均能正确关闭旧迭代器并维持结果一致。
- 属性用例：`plugins/plugins/omnimux-clip/src/client/webgpu-preview-playback.test.js`
- 撤回后失败：该缺陷为 `Preview.tsx` 直接调用 `CanvasSink.getCanvas()` 引发的重解码放大，已由独立模块 `PlaybackFrameCursor` 的单迭代器契约锁定（`canvasesCalls === 1 && getCanvasCalls === 0`）；在真实 Chromium MediaBunny 对单关键帧 5.017s 竖屏视频（101 帧，0.9x）基准对照中，直接 `getCanvas()` 耗时 `2853.4 ms`，`PlaybackFrameCursor` 耗时 `199.3 ms`（提速 `14.32x`，0 null，0 时间戳差异），双关键帧小窗视频（81 帧）从 `1238.0 ms` 降至 `57.5 ms`（提速 `21.53x`，0 null，0 时间戳差异）。
- 恢复后通过：运行 `node --test plugins/plugins/omnimux-clip/src/client/webgpu-preview-playback.test.js`，9/9 用例通过（0 失败，退出码 0）。补充覆盖首帧前重复查询复用 `canvases(0)`、帧内反向回退不调 `getCanvas()`、越界反向回退先关迭代器再调 `getCanvas()` 及 `dispose()` 竞态返回 `null` 的回归用例。
