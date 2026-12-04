# Issue #647 PlaybackGate, StallGuard, Bounded FFmpeg Pool & Numerical Media Regression Spec (P3-C)

## 背景与目标

围绕高并发剪辑与高负载预览场景的三类稳定性风险进行体系化加固：
1. **后台编码/预渲染抢占前台解码**：实况播放、拖动播放头（Scrubbing）与导出期间，后台 `PreviewProxyCache` 与 `RenderCache` 若继续抢占单解码器或 CPU/磁盘 IO，会触发掉帧与音画失步。
2. **预览渲染卡死自旋**：多轨逐帧循环若遇损坏素材或 GPU 丢失上下文，只靠单一 `5000ms` 无恢复上限超时会导致较晚感知或陷入无限重建解码器死循环。
3. **Host FFmpeg 并发无上限与缺少数值回归**：并发抽帧拼图、响度测量、重构图后处理与 Motion 编码直接 `spawn`，高峰期会拖垮宿主线程与 disk IO；同时需要覆盖合成真实音视频的数值误差护栏。

## 交付内容

- **`PlaybackGate`（`core/playback/playback-gate.ts`）**
  - 统一协调 `"playback" | "scrub" | "export"` 占线原因，退出最后一个占线原因后保持可配置冷却防抖窗口（默认 `250ms`），避免连续起停或拖放抖动引发后台解码抖动。
  - 提供 `setReason`、`acquire`（幂等释放器）、`isGated`、`getState`、`subscribe`、`waitUntilClear(signal?)`（支持 `AbortSignal` 无泄漏清理）与 `dispose`。
  - 接入 `PlaybackBridge`、`ui-store.ts`（`exportState.isExporting`）、`preview-proxy-store.ts` 与 `render-cache-service.ts`。
- **`StallGuard`（`web/components/editor/preview/playback-watchdog.ts` + `Preview.tsx`）**
  - 保留原有导出兼容；升级卡顿门限为 `STALL_THRESHOLD_MS = 1800`，滑窗 `STALL_WINDOW_MS = 30000`，连续上限 `MAX_CONSECUTIVE_STALLS = 3`。
  - 同时识别 `frame-hang`（帧处理阻塞）与 `paint-freeze`（时钟推进但长时间未落画）；成功落画调用 `markFramePainted` 清零连续计数；窗口内连续 3 次卡顿触发 `onEscalate` 熔断暂停并释放解码器，阻止无限自愈死循环。
- **有界 FFmpeg/FFprobe 并发池（`motion/ffmpegPipe.js` + `motion/headlessRenderer.js`）**
  - 区分轻量 `probe` 通道（默认并发 `4`，用于 `ffprobe`、`-version`、`-filters`）与重型 `media` 通道（默认 `clamp(floor(cpus/2), 2, 4)`，支持环境变量 `OMNIMUX_CLIP_FFMPEG_CONCURRENCY` 覆盖，最大排队 `32`），防止探测任务被重转码饿死。
  - 接入 `runControlled`（自动识别或显式指定通道）与 `renderMotionClip` 编码阶段（严格 `finally` 释放，`AbortSignal` 排队取消不泄漏且不生成子进程）。
- **数值媒体回归测试集**
  - CI 确定性套件 `media/mediaRegression.test.js`：并发上限、`probe` 通道不饥饿、`AbortSignal` 排队取消、满队拒绝、异常释放恢复、`PlaybackGate` 冷却/取消、`StallGuard` 双模式检测与 3 次熔断、`computeReframeGeometry` 偶数尺寸与视口边界约束、响度/裁剪区间边界不变量。
  - 真实 FFmpeg 数值回归套件 `media/live/mediaRegression.live.test.js`：现场合成 4 秒 `1280x720` + `440Hz` 测试视频，实测 `9:16` 焦点重构图尺寸与时长误差、`-14 LUFS` 响度实测集成响度与真峰值不变量、JPEG 拼图解码校验及 4 并发突发池归零。

## 约束与不变量

- 工具预算：`omnimux-clip` 工具数维持 18 个不变。
- 安全边界：严禁 `spawnSync`，FFmpeg 保持 `-protocol_whitelist file,pipe`，零跨插件直接导入。
- 文本规范：零本机绝对路径，零中点字符（U+00B7）。
