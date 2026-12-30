# 视频剪辑多轨预览解码限额与播放流畅度 P0 优化规格

## 假设

1. 多轨分屏对照工程在播放及切点瞬间触发解码限额导致图层变黑隐藏，主因有三点：嵌入桌面宿主后未读取宿主机真实物理内存（默认按 8 GB 估算，且上限锁死在 3 GB），切点处先为新片段打开解码器再释放已离开旧片段的解码器造成新旧占用叠加，以及内存管家按原片像素面积统一估算解码占用而未区分实际降分辨输出缓冲。
2. 多轨播放卡顿与长时间预览黑屏，主因是上游 OpenReel 1.0 基线缺少以下能力：小图层半分辨率解码、逐层前向流式解码、并行打开解码器与切点预热、WebGPU 零回读呈现（当前逐帧 `mapAsync` 与行拷贝）、帧号去重与取消每帧 `lastGoodFrameRef` 整屏位图拷贝，以及 `mediabunny` 旧版 `BlobSource` 流读取器未释放问题。
3. 在不改动中心插件 `omnimux` 所固定 `mediabunny@1.55.3`（保障 `video-inspect.js` 可复现构建）的前提下，仅将 `omnimux-clip` 的 `mediabunny` 升级到 `^1.66.8`，同时保留既有 `#1127` 多层 uniform 隔离与 `#1144` 播完停靠终帧行为，即可在不破坏现有契约的前提下消除切点误拒与明显降低每帧开销。

## 证伪方式

1. 若在受限内存预算（仅可容纳 4 路图层、容不下 5 路）下模拟 4 轨同步切镜，先释放再打开仍触发 ≥ 1 次解码拒绝，则切点生命周期修正假设被证伪。
2. 若在 8 GB 基线与半分辨率 1080p 分屏估算下，`estimatePlaybackDecoderBytes` 仍使 4 路静态分屏超过预算或满分辨率 4K 估算值与原 `estimateDecoderBytes(3840, 2160)` 不一致，则分层估算公式假设被证伪。
3. 若升级 `omnimux-clip` 的 `mediabunny` 至 `1.66.8` 后，现有导出/抽轨/媒体恢复集成测试出现 API 不兼容失败，或 `BlobSource` 在多次跳转与释放后仍存在未取消的流读取器，则直接升级假设被证伪，需改回在 `1.55.3` 上应用最小补丁。
4. 若真实 Chromium 四分屏多轨工程在播过同步切点期间仍出现 `decoder-limit-notice`、任意一列黑屏/丢层、暂停后 `decoders` 未归零，或 `WebGPURenderer.endFrame()` 切换 `transferToImageBitmap()` 后出现空白帧，则对应优化假设被证伪并停止合入。

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：architecture
- 决策边界：解决 `omnimux-clip` 多轨分屏预览在播放与切点期间因解码限额误隐藏素材层及播放卡顿的问题；不改动中心插件 `omnimux` 固定依赖 `mediabunny@1.55.3`、不破坏 `#1127` 多层 WebGPU uniform 隔离与 `#1144` 播完停靠终帧行为、不引入新的私有地址或本地硬编码路径；验收指标为受限预算 4 轨同步切镜 0 拒绝、暂停后解码器归零、WebGPU `endFrame()` 零 `MAP_READ` 回读、以及真实 Chromium 4 分屏跨切点播放 4 列画面完整且无 `decoder-limit-notice`。

### 对标 1：OpenReel Video

- 来源：Augani/openreel-video
- 固定版本：ed150e89（涵盖 PR #137 b358fabb、PR #151 696f1e9b 与 12138efe、PR #193 ffae3464、提交 de65a07a）
- 证据引用：https://github.com/Augani/openreel-video/pull/193 ；https://github.com/Augani/openreel-video/commit/696f1e9b ；https://github.com/Augani/openreel-video/commit/de65a07a ；apps/web/src/components/editor/preview/playback-canvas-stream.ts ；apps/web/src/components/editor/preview/playback-lookahead.ts ；apps/web/src/components/editor/preview/playback-sink-size.ts ；apps/web/src/components/editor/preview/layer-frame.ts ；packages/core/src/video/webgpu-renderer-impl.ts
- 证据等级：source-read
- 许可证核验：MIT License，已随 `plugins/plugins/omnimux-clip/LICENSE.openreel.txt` 与 `THIRD_PARTY_NOTICES.md` 保留原始版权与许可说明。
- 借鉴点：吸收小图层 `MIN_LAYER_DECODE_ZOOM = 0.5` 与 `canDecodeBelowMonitorSize` 降分辨解码、逐层 `PlaybackCanvasStream` 前向流式解码与异常/内存高压回退、`createLookaheadPlanner` 切点预热与并行 `openClipResources`、`WebGPURenderer.endFrame()` 零回读 `transferToImageBitmap()` 与避免双重预乘透明混合、`renderAllLayersWithGPU` 修复透明度重复相乘、以及 `canHoldLayerFrame` 短时缺帧衔接与去掉每帧 `lastGoodFrameRef` 整屏位图拷贝。
- 不采用及原因：不照搬上游在 `processMultiTrackFrame` 中先开新解码器再清理离开片段的顺序（会导致多轨同步切镜瞬间占用叠加触发拒绝）；不照搬上游 `warmUpcomingClips` 硬编码按 `3840x2160` 预判的准入条件（会阻止 1080p 多轨正常预热）；不照搬上游在播放结束时把播放头重置到 `0` 的逻辑（保留本仓 `#1144` 停靠终帧契约）；不替换本仓 `#1127` 已验证的多层 uniform buffer 隔离设计。
- 反面样本或已知限制：上游主干截至 `ed150e89` 仍未调整 `memory-governor.ts`（自 1.0 起未变更），仍按原片全分辨率计费解码占用且在切点先开后关；存在文字/图形叠加层时上游仍退回 Canvas 2D 合成。

### 对标 2：Mediabunny

- 来源：Vanilagy/mediabunny
- 固定版本：v1.66.8
- 证据引用：https://github.com/Augani/openreel-video/commit/696f1e9b ；https://github.com/Augani/openreel-video/commit/12138efe ；https://www.npmjs.com/package/mediabunny/v/1.66.8
- 证据等级：source-read
- 许可证核验：MPL-2.0（文件级开源许可，与既有依赖一致，不改变本仓 AGPL-3.0 声明）。
- 借鉴点：在 `omnimux-clip` 内直接升级至 `^1.66.8` 以原生获得 `BlobSource` 在 worker 移除、中止与 `input.dispose()` 时的读取流取消修复，避免反复跳转/预览拖慢或耗尽共享内存文件描述符导致黑屏，并免维护易腐烂的 `pnpm` 手工补丁。
- 不采用及原因：不升级中心插件 `plugins/plugins/omnimux/package.json` 中的 `mediabunny: 1.55.3`，以保证 `omnimux/lib/video-inspect.js` 的可复现构建与第三方声明稳定不变。
- 反面样本或已知限制：升级后两个插件依赖树存在不同小版本 `mediabunny`，需确认 `omnimux-clip` 自有打包与全部集成测试均解析到预期版本且无 API 破坏。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（基于现状最小改动：仅调大限额常数） | 代码量极小，短期减少拒绝弹窗 | 无法解决切点新旧叠加、4 分屏全分辨率解码浪费、GPU 每帧回读、`lastGoodFrameRef` 整屏拷贝及 `BlobSource` 句柄泄漏，在低内存机器仍会崩或卡 | 8 GB 机器多轨 1080p/4K 连续切镜与长时间拖动仍会出现 OOM/黑屏与明显掉帧 | 放弃 |
| 方案 B（推荐方案：切点先释放再打开 + 宿主真实内存与分层解码估算 + 移植上游流式/预热/零回读 + 升级 `mediabunny`） | 同时根治误拒丢层与播放主路径开销，保持 8–16 GB 笔记本安全阈值并释放高内存桌面机额度，消除句柄泄漏 | 改动涉及宿主 `/health` 增量字段、内存管家、预览播放循环、WebGPU 呈现与依赖锁文件，需完整单测与真实浏览器四分屏回归 | 若浏览器 WebGPU `transferToImageBitmap()` 或 `mediabunny@1.66.8` 存在兼容性退化，则需按证伪条件回退相应子项 | 采用 |

### 证伪条件与最小验证

- 推翻条件：① 切点先释放再打开后，4 路预算下 4→4 切镜仍触发拒绝；② `mediabunny@1.66.8` 导致 `omnimux-clip` 现有媒体/导出集成测试失败或仍泄漏读取流；③ `transferToImageBitmap()` 在真实 Chromium 下导致画布空白或上下文丢失；④ 真实 Chromium 4 分屏跨切点播放出现 `decoder-limit-notice` 或任一分屏变黑。
- 最小实验：先通过 `preview-playback-p0.test.js` 验证 4→4 切点释放顺序（对比先开后关反向证伪）、8/16/32/64 GB 预算单调性、半分辨率估算、`PlaybackCanvasStream`、`createLookaheadPlanner`、`canHoldLayerFrame` 和 `BlobSource` 读取器归零；再通过 `webgpu-preview-playback.test.js` 验证零 `MAP_READ` 回读与多层 uniform 隔离；最后用真实 `ffmpeg` 生成的 4 路竖屏 MP4 在真实 Chromium 中播过同步切点并人工目视核验截图。
- 原创与许可证声明：切点先释放再打开生命周期、宿主 `/health` 真实内存回填、`computeGovernorLimit` 高内存阶梯与 `estimatePlaybackDecoderBytes` 分层折算均为本仓原创实现；移植自 `Augani/openreel-video` 的播放优化模块遵循其 MIT 许可并延续既有 `THIRD_PARTY_NOTICES.md` 与契约文档记录。

## 旧标准变更

- `plugins/plugins/omnimux-clip/src/client/webgpu-preview-playback.test.js` :: `defers resize while endFrame() is suspended at mapAsync and applies it once readback settles`
  - 原断言：在 `endFrame()` 挂起于 `GPUBuffer.mapAsync` 回读阶段时调用 `renderer.resize(1080, 1920)` 须延迟生效，直至 `mapAsync` 完成后再重建 `frameBuffers`。
  - 必须改的理由：`WebGPURenderer.endFrame()` 升级为零回读 `this.canvas.transferToImageBitmap()`，不再创建 `MAP_READ` staging buffer 或调用 `mapAsync`，因此原基于 `mapAsync` 的挂起钩子不再存在。
  - 新期望证据：在同一文件中重命名为 `defers resize while endFrame() is suspended at queue submit/transfer and applies it once settled`（在 `transferToImageBitmap()` 执行期间即 `frameInFlight === true` 时触发 `resize`），保留并验证 `initialBuffers` 在帧结束前未销毁且完成后重建为 `1080×1920`，同时新增 `presents via transferToImageBitmap with zero MAP_READ readback and keeps composite pass unblended` 断言零 `MAP_READ` buffer 与零 `copyTextureToBuffer`。

## 回归验证

### 多轨切点解码限额与播放主路径优化

- 输入范围：8 GB / 16 GB / 32 GB / 64 GB 内存档位、4 路 1080×1920 静态分屏在 `t = 2.0s` 同步切镜（含带转场与带 `emphasisAnimation` 边界）、`GET /health` 正常/异常/离线响应、以及 `mediabunny@1.66.8` `BlobSource` 多次随机跳转与释放。
- 性质：`computeGovernorLimit` 在 `<= 16 GB` 保持原上限并在高内存桌面单调放宽至 6 GB；`estimatePlaybackDecoderBytes` 满分辨率与原函数相等且半分辨率 4 路静态分屏可在 8 GB 内全部准入；切点先释放离开片段再打开新片段实现 0 拒绝；`PlaybackCanvasStream` 在反向、内存高压与流错误（含 `iterator.return()` 同步抛错）下均释放挂起样本并回退；`TransitionBridge.getTransitionWindow()` 驱动提前预热；`BlobSource` 读取流在反复跳转与释放后泄漏数为 0。
- 属性用例：`plugins/plugins/omnimux-clip/src/client/preview-playback-p0.test.js`
- 撤回后失败：运行 `node --test plugins/plugins/omnimux-clip/src/client/preview-playback-p0.test.js`，其中反向对照组验证旧版先开后关顺序在 4→4 同步切镜下触发 `refusedCount >= 1`；此外在 `c1c64e984` 之前的独立评审静态复核中发现 `this.engine` 错拼导致 `getTransitionWindow()` 恒返回 `null`、`errStream` 触发错误分支前未越过 `0.55` 帧。
- 恢复后通过：同一命令 `node --test plugins/plugins/omnimux-clip/src/client/preview-playback-p0.test.js plugins/plugins/omnimux-clip/src/client/multitrack-preview-playback.e2e.test.js` 全部 12/12 通过（退出码 0），`omnimux-clip` 全量测试通过且 `mediabunny` 未取消流读取器为 0。

### 宿主机物理内存接口与 WebGPU 零回读呈现

- 输入范围：Clip 宿主 `GET /omnimux-clip/api/health` 请求、`WebGPURenderer` 单层/多层混合管线与 `endFrame()` 呈现。
- 性质：`/health` 返回正安全整数 `systemMemoryBytes`；`WebGPURenderer.endFrame()` 不创建 `MAP_READ` buffer 且不调用 `copyTextureToBuffer`，`Composite Pipeline` 取消二次预乘混合而 `Transform Pipeline` 与 `Border Radius Pipeline` 保留正常透明混合，多层 uniform 隔离与 `frameInFlight` 延迟 resize 维持不变。
- 属性用例：`plugins/plugins/omnimux-clip/src/client/webgpu-preview-playback.test.js`
- 撤回后失败：旧版 `WebGPURenderer.endFrame()` 每帧分配 `GPUBufferUsage.MAP_READ` staging buffer 并调用 `copyTextureToBuffer`，`Composite Pipeline` 携带多余 `blend` 配置；若撤回本次改动，新增的零回读与去二次预乘断言失败。
- 恢复后通过：运行 `node --test plugins/plugins/omnimux-clip/src/client/webgpu-preview-playback.test.js plugins/plugins/omnimux-clip/src/http/batch2-media-and-export-security.test.js` 全部通过（退出码 0），且真实 Chromium 无文字层 WebGPU 跨切点 4 列渲染完整无空白。
