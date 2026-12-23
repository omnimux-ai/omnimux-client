# 修复剪辑器播放结束后点击播放无法重播（Issue #1143）

- **关联 Issue**：`omnimux-ai/omnimux-client#1143`
- **影响范围**：`plugins/plugins/omnimux-clip`

## 问题与根因

1. **`MasterTimelineClock` 与 `Preview.tsx` 的 rAF 结束竞态**：`MasterTimelineClock.startUpdateLoop()` 先于 `Preview.tsx` 的帧回调执行，在到达 `duration` 时直接调用 `stop()` 把 `pausedAt` 清零并置 `state = "stopped"`。同帧稍后运行的 `Preview.tsx` 看到 `currentPlayhead === 0` 且 `!masterClock.isPlaying`，跳过结尾分支并直接暂停，导致 `playheadPosition` 停留在最后一次节流更新的帧（严格小于 `actualEndTime`）；此外 `processMultiTrackFrame` 的缓存帧分支在 `!masterClock.isPlaying` 时直接 `return`，未调用 `pause()`。
2. **结尾判定缺少一帧容差**：`resolvePlaybackStart` 严格使用 `safePosition >= duration`（以及 `safePosition >= loop.end`），当游标停留在最后一可显示帧（`duration - 1 / fps`）或非整帧时长的滑块最大值时，点击播放无法回到 `0`（或 `loop.start`），启动后约一帧内再次停止。
3. **兄弟路径未对齐**：`Preview.tsx` 起播直接读取 `startPositionRef.current`，未在 paused 转 playing 时从 store 同步；`PlaybackController.play()` 同样缺少一帧容差且 `handleClockStateChange` 未发 `"ended"`；`PlaybackBridge.play()` 仅在 `loop` 为真时执行 `seek`，`PlaybackBridge.togglePlayback()` 绕过了 `this.play()` / `this.pause()`；`SourceMonitor.tsx` 在播至末尾停在 `duration` 后再次播放不会回到 `0`。

## 方案与边界

- 非循环播放自然结束时，将游标停靠在最后一可显示帧 `resolvePlaybackEndPosition(duration, frameRate) = max(0, duration - 1 / fps)`，避免 `[start, end)` 半开区间引起的黑帧，同时让时间轴滑块保持在末尾。
- `resolvePlaybackStart`、`MasterTimelineClock.play()` 与 `PlaybackController.play()` 统一采用 `min(frameStep, span) + 1e-6` 的帧容差（含循环区间与 `duration <= 2 * frameStep` 短时间轴），从末尾帧或结束态再次播放时回到 `0`（循环模式回到 `loop.start`）。
- `MasterTimelineClock.startUpdateLoop()` 自然到达 `duration > 0` 时保留 `pausedAt = duration` 并置 `ended = true`，先发出 `notifyTimeUpdate(this.duration)` 再发出 `notifyStateChange()`，供同帧后续回调与 `PlaybackController` 识别自然结束（`PlaybackController` 先发 `statechange` 再发 `ended`）；`setDuration()`、`pause()`、`stop()`、`seek()` 与 `dispose()` 均清除 `ended`。
- `Preview.tsx` 的原生、多轨、缓存帧及 `useEffect` cleanup 结束路径统一检查 `masterClock.ended`、同步 `settings.frameRate`、在 paused 转 playing 时读取 store 的 `playheadPosition`，并使用 `resolvePlaybackEndPosition` 收口（含 `startPlaybackForClip` 的 `currentMediaTime >= mediaEndTime` 分支）。
- `PlaybackBridge.play()` 在非循环模式下也按需 `seek(0)`，`case "ended"` 在非拖动状态下先将游标停靠至 `resolvePlaybackEndPosition(duration, frameRate)` 再暂停（覆盖 React 提前执行 cleanup 的异步解码竞态），`togglePlayback()` 统一委托 `this.play()` / `this.pause()`。
- `SourceMonitor.tsx` 在正向播放调用 `el.play()` 前通过 `resolvePlaybackStart` 回到开头；`native-view.ts` 的 `play` 动作透传 `project.settings.frameRate`。
- 遵循 `Show, Don't Tell` 契约，不新增任何重播回卷 Toast 或提示条。

## 回归验证

### 缺陷 1：`resolvePlaybackStart` 与 `resolvePlaybackEndPosition` 末帧回卷与短时长边界

- 输入范围：标准与非整数帧率 `[23.976, 24, 25, 29.97, 30, 50, 60]` 与时长 `[0.02, 2 / fps, 8.7, 8.71, 120.5]`，覆盖最后一可显示帧、时长终点、超终点、滑块最大步进、内部帧及循环区间 `[frame, duration - frame]`。
- 性质：对任意 `duration > 0`，`resolvePlaybackEndPosition` 满足 `0 <= endPos < duration`；从 `endPos`、`duration`、`duration + 1` 或末尾滑块步进起播恒返回 `0`（循环模式下从 `< start`、`end - frame`、`>= end` 起播恒返回 `loop.start`）；内部帧（`<= end - 2 / fps`）保持原位不回卷。
- 属性用例：`plugins/plugins/omnimux-clip/src/client/playback-replay.test.js`
- 撤回后失败：撤回 6 个源码改动后运行 `node --test plugins/plugins/omnimux-clip/src/client/playback-replay.test.js` 退出码 `1`，`property: sweeps standard and fractional frame rates and durations` 报 `AssertionError [ERR_ASSERTION]: actual: 8.666666666666666, expected: 0`。
- 恢复后通过：恢复修复（并把容差上界由 `duration / 2` 修正为 `duration` 以通过 `60fps`、`0.02s` 边界）后重跑退出码 `0`，该用例通过。

### 缺陷 2：`MasterTimelineClock` rAF 先结束竞态与再次播放归零

- 输入范围：假 `AudioContext` 与手动 `requestAnimationFrame` 队列模拟 `8.7s`、`30fps` 时间轴在 `Preview` 帧回调之前到达 `duration`，停靠在 `8.7 - 1 / 30` 位置再次调用 `play()`，以及 `setDuration()`、`pause()`、`stop()`、`seek()`、`dispose()`、无效 `setFrameRate(NaN / -10)` 与 `duration <= 0`。
- 性质：自然结束时 `clock.isPlaying === false`、`clock.currentTime === 8.7` 且 `clock.ended === true`（不得归零掩盖结束），先发 `time:8.7` 再发 `state:stopped`；随后调用 `await clock.play()` 必须将 `currentTime` 回卷至 `0`、清除 `ended` 并正常推进；状态变更方法均清除 `ended`，`duration <= 0` 停在 `0` 且 `ended === false`。
- 属性用例：`plugins/plugins/omnimux-clip/src/client/playback-replay.test.js`
- 撤回后失败：撤回改动至 `origin/main` 后运行同一测试命令，`stays parked at duration with ended=true when rAF fires first, then rewinds to 0 on play()` 报 `AssertionError [ERR_ASSERTION]: actual: 0, expected: 8.7`；`rewinds from the final displayable frame (duration - 1/fps) on play()` 报 `AssertionError [ERR_ASSERTION]: actual: 8.666666666666666, expected: 0`。
- 恢复后通过：恢复全部改动后重跑同一命令，三条 `MasterTimelineClock` 用例均通过。

### 缺陷 3：`PlaybackController`、`PlaybackBridge`、`Preview.tsx`、`SourceMonitor.tsx` 与 `native-view.ts` 兄弟路径

- 输入范围：非循环 `8.7s`、`30fps` 工程游标位于 `8.7 - 1 / 30` 时调用 `PlaybackController.play()`、`PlaybackBridge.play()` 与 `PlaybackBridge.togglePlayback()`，并通过 `PlaybackBridge.setupPlaybackEventSubscriptions()` 验证自然 `ended` 事件停靠末帧后再重播；同时核查 `Preview.tsx`、`SourceMonitor.tsx` 与 `native-view.ts` 源码接线。
- 性质：`PlaybackController.play()` 回到 `0` 且自然结束按 `statechange` -> `ended` 顺序发出事件；`PlaybackBridge.play()` 与 `togglePlayback()` 均执行 `seek(0)` 并同步 store，`ended` 事件将游标停靠至 `resolvePlaybackEndPosition(8.7, 30)` 后暂停；`Preview.tsx` 在原生、多轨、缓存帧、`startPlaybackForClip` 与 `useEffect` cleanup 路径检查 `masterClock.ended`、同步 `settings.frameRate`、在 paused 转 playing 同步 `startPositionRef` 并使用 `resolvePlaybackEndPosition`；`SourceMonitor.tsx` 在 `el.play()` 前通过 `resolvePlaybackStart` 回卷；`native-view.ts` 透传 `project.settings.frameRate`。
- 属性用例：`plugins/plugins/omnimux-clip/src/client/playback-replay.test.js`
- 撤回后失败：撤回改动至 `origin/main` 后运行同一命令，10/10 用例全部失败（含 `PlaybackController` 报 `actual: 8.666666666666666, expected: 0`、`PlaybackBridge` 报 `actual: undefined, expected: 0`、`ended` 停靠用例与 `Preview.tsx`/`SourceMonitor.tsx`/`native-view.ts` 接线断言失败）。
- 恢复后通过：恢复全部改动后重跑同一命令，10/10 全部通过。
