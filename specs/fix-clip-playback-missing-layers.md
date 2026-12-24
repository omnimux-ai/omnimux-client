# 修复原生视频播放时前景图片与叠加层缺失（Issue #1169）

- **关联 Issue**：`omnimux-ai/omnimux-client#1169`
- **影响范围**：`plugins/plugins/omnimux-clip`

## 问题与根因

1. **原生播放路径 Z 轴合成顺序倒置**：`canUseNativeVideoPlayback` 仅检查视频片段之间是否互不重叠，默认把所有图片片段视为视频下方的背景。`startNativeVideoPlayback` 先绘制全部激活图片，再把视频绘制在最顶层，导致位于视频轨道上方的所有前景图片轨道（`imageTrackIndex < videoTrackIndex`）在播放时被完全遮挡。转场播放分支还遗漏了图片与动效实例，且 `renderOverlayClipsInTrackOrder(..., "all", ...)` 固定在视频之后绘制，未按真实轨道顺序交错合成。
2. **启动期图片位图缓存 LRU 驱逐与缺命中跳过**：`nativeImageBitmapCache` 预算下限为 `192 MB`。当工程包含大量全分辨率 PNG 时，按轨道顺序预载会在第 1 帧绘制前把早期片段驱逐；`drawFrame` 命中缺失时直接跳过绘制并仅异步触发后台重解。
3. **播放与暂停渲染语义差异**：`startNativeVideoPlayback` 未对图片片段应用 `emphasisAnimation`；`canUseNativeVideoPlayback` 与 `processMultiTrackFrame` 未将包含 `adjustmentLayers` 的工程分流到 `renderFrameDirectly`，且原生与多轨播放循环均未绘制 `project.particleEffects`。

## 方案与边界

- 新增纯函数模块 `preview/native-layer-order.ts`：
  - `planNativeCompositingPass` 复用 `getVisibleTrackRenderOrder`，严格按轨道索引从大到小输出 `transition`、`video`、`image`、`shapes`、`motion`、`texts` 合成步骤，保证与暂停态预览一致。
  - `selectStartupImagePreloadOrder` 与 `shouldContinueStartupImagePreload` 按「当前时刻可见片段 > 即将出现片段 > 已过去片段」排序预载，可见片段必载，非可见片段仅在缓存占用低于 `maxBytes * 0.75` 时预载。
- 更新 `Preview.tsx`：
  - `startNativeVideoPlayback` 使用 `NativeImageLeaseManager` 与 `createBitmapCache(0.4, { isPinned })`（按 `(clipId, version)` 并发去重、插入前 pin 保护活动帧位图不被驱逐、超大位图绕过缓存并按引用计数共享释放、后台 `warmUpcoming` 单队列顺序预热且每次 `await` 前后复检 `75%` 预算线），避免缺命中丢元素、共享超大位图 use-after-close 与同帧活动位图被中途驱逐。
  - `drawFrame` 的转场、间隙与视频帧三条分支统一走 `paintNativeFrame`，支持图片 `emphasisAnimation`、精确轨道交错的 `shapes` / `motion` / `texts` / `behind-subject` 主体帧（每次重绘前先将 `subjectFrame` 置空再 `await captureSubjectFrame`）、`particleEffects` 与字幕，并在 `warmUpcomingNativeImages` 中按时间顺序预热未来 `1.5s` 内图片。
  - `frameGate` 实时扫描 `timelineTracksRef.current` 上的活动图片并检查 `project.particleEffects`。
  - `canUseNativeVideoPlayback`（含依赖项 `project.adjustmentLayers`）与 `processMultiTrackFrame` 将包含 `adjustmentLayers` 的工程交由 `renderFrameDirectly` 渲染，并在多轨播放正常与转场两个分支均补绘 `project.particleEffects`。
- 不新增任何提示条或 Toast（遵循 `Show, Don't Tell`）。

## 回归验证

### 缺陷 1：前景图片轨道与叠加层在播放时保持与暂停态一致的 Z 轴顺序

- 输入范围：包含隐藏顶轨、视频轨上方多条前景图片轨、视频轨下方背景图片轨以及交错图形/动效/文字轨的 10 轨与 3 轨夹心拓扑，覆盖多个播放时间戳与转场期（`transitionTrackIndex`）。
- 性质：隐藏轨道不得进入渲染步骤；步骤的 `trackIndex` 必须单调非递增；所有 `trackIndex < videoTrackIndex` 的前景图片必须严格排在 `video`（或 `transition`）步骤之后，所有 `trackIndex > videoTrackIndex` 的背景图片必须严格排在 `video`（或 `transition`）步骤之前；转场轨道本身不得重复输出原始 `video` / `image` 步骤。
- 属性用例：`plugins/plugins/omnimux-clip/src/client/native-playback-layers.test.js`
- 撤回后失败：原 `startNativeVideoPlayback` 将所有图片绘制在视频之前，模拟验证 `OLD_ZORDER_FG_AFTER_VIDEO=false`（前景图片轨 `4` 被置于视频轨 `9` 之前而被遮挡），且撤回 `Preview.tsx` 后运行 `node --test plugins/plugins/omnimux-clip/src/client/native-playback-layers.test.js` 退出码 `1`，接线用例报 `AssertionError`。
- 恢复后通过：恢复改动后运行 `node --test plugins/plugins/omnimux-clip/src/client/native-playback-layers.test.js` 退出码 `0`，两项层序与转场用例全部通过。

### 缺陷 2：启动预载不得因 `ByteBudgetCache` LRU 驱逐丢失当前播放帧图片

- 输入范围：40 张 `1080x1920` 全分辨率 PNG 片段（单张约 `8.29 MB`，总计约 `332 MB` > `192 MB` 缓存下限），分别从 `0s`、`0.45s`、`15s` 与 `28s` 起播并接入真实 `createBitmapCache(0.4)`。
- 性质：`startPosition` 时刻所有可见图片必须排在预载队列最前；预载结束后当前可见图片必须全部驻留在缓存中（0 驱逐）；缓存总字节数不得超过 `cache.maxBytes`。
- 属性用例：`plugins/plugins/omnimux-clip/src/client/native-playback-layers.test.js`
- 撤回后失败：旧实现按轨道顺序全量预载 40 张 PNG 到 `192 MB` 缓存，容量上限为 `24` 张，早期片段 `0..15` 被 LRU 驱逐（`OLD_PRELOAD_CACHE_CAPACITY=24 EVICTED_EARLY_CLIPS=0..15`）。
- 恢复后通过：采用 `selectStartupImagePreloadOrder` 与 `shouldContinueStartupImagePreload` 后，所有 4 个起播位置上可见片段均完整保留且未超预算，用例通过。

### 缺陷 3：`Preview.tsx` 图片强调动画、调整图层与粒子效果接线回归

- 输入范围：`Preview.tsx` 源码中 `canUseNativeVideoPlayback`、`startNativeVideoPlayback` 与 `processMultiTrackFrame` 三处播放路径。
- 性质：`Preview.tsx` 必须通过 `planNativeCompositingPass`、`NativeImageLeaseManager`、`nativeImagePinnedCountsRef`、`isPinned`、`selectStartupImagePreloadOrder`、`shouldContinueStartupImagePreload`、`acquireNativeImageLease` 与 `paintNativeFrame` 完成合成；在每次异步 `captureSubjectFrame` 前清空 `subjectFrame = null`；对图片片段应用 `emphasisAnimation`；在存在 `project.adjustmentLayers` 时回退 `renderFrameDirectly`；在原生、多轨正常与多轨转场三条播放路径均调用 `drawProjectParticles`。
- 属性用例：`plugins/plugins/omnimux-clip/src/client/native-playback-layers.test.js`
- 撤回后失败：撤回 `Preview.tsx` 至 `origin/main` 后运行 `node --test plugins/plugins/omnimux-clip/src/client/native-playback-layers.test.js` 退出码 `1`，报 `AssertionError: The input did not match the regular expression /from "\.\/preview\/native-layer-order"/`。
- 恢复后通过：恢复 `Preview.tsx` 后重跑同一命令退出码 `0`，8/8 用例全部通过。

### 缺陷 4：原生播放并发解码下的位图租约与驱逐生命周期回归

- 输入范围：接入真实 `createBitmapCache(0.4, { isPinned })`（下限 `192 MB`）与 `NativeImageLeaseManager`，覆盖：① 单个超大位图（`10000x6000`，`240 MB > 192 MB`）在 `warmUpcoming` 与 `acquire` 并发等待且 `warmUpcoming` 先完成时的释放时序与后续预热跳过；② 单帧 `Promise.all` 并发请求 25 张 `1080x1920` 活动位图（总计 `207 MB > 192 MB`）；③ 持有 12 个活动租约期间并发触发 20 个 `warmUpcoming` 候选；④ 同 `clipId` 下慢速 `v1` 解码晚于快速 `v2` 解码完成。
- 性质：共享超大位图仅在最后一个租约 `release()` 时关闭一次，重复 `release()` 幂等，已知超大 `(clipId, version)` 在后续 `warmUpcoming` 中跳过不重解；活动帧租约持有期间零驱逐、零提前关闭，全部释放后 `pinnedCounts` 归零且 `cache.byteLength <= cache.maxBytes`；`warmUpcoming` 严格串行（最大并发度 `1`）并在达到 `75%` 预算后停止；迟到 `v1` 不得覆盖已缓存 `v2` 且仅在自身租约释放时关闭。
- 属性用例：`plugins/plugins/omnimux-clip/src/client/native-playback-layers.test.js`
- 撤回后失败：移除 `addPin` 的计数写入并把 `transientRefCounts.set(bitmap, waiters)` 降级为固定计数 `1` 后运行 `node --test plugins/plugins/omnimux-clip/src/client/native-playback-layers.test.js`，退出码 `1`，`6` 通过 `2` 失败，分别报 `warmUpcoming completing first must not close the bitmap while frame holds a lease`（`1 !== 0`）与 `no active bitmap may be evicted or closed while frame leases are held`（`1 !== 0`）。
- 恢复后通过：恢复 `NativeImageLeaseManager` 完整实现后重跑同一命令退出码 `0`，8/8 用例全部通过。
