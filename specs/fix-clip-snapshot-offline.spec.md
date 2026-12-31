# 修复 `clip_snapshot` 视口心跳陈旧误报离线与无头自愈提示缺失

## 假设

1. 桌面体验哨兵指纹 `3b829748cdc1ea4e` 的三份脱敏样本均报 `Error: [EDITOR_OFFLINE] No authenticated Clip window is connected to this conversation.`。对照提交历史，样本时间早于 `#1574`（`ded8234b4`）与 `#1580`（`89eb5842e`），但当前主干仍保留两处同源缺陷：
   - `command-broker.js` 的 `run()` 与 `open()` 仅读取带 5.5 秒 TTL 的缓存视口（`getWindows(sessionId)`），未像 `workbench_get_active_view` 那样在缓存为空时经 `hubEvents.refreshViewports(sessionId, signal)` 定向唤醒存活连接。右侧栏收起或渲染心跳短暂滞后时，带 `windowInstanceId` 的 `clip_snapshot` 会误报 `EDITOR_OFFLINE`，前台 `autoOpen: true` 会误判为后台会话并进入 `open-queued`。
   - `clip_snapshot` 在 `windowInstanceId` 失效、`autoOpen: true` 无连接或后台排队、以及缺省 `projectId` 离线时未告知可省略 `autoOpen` / `windowInstanceId` 改走无头渲染；同时 `CLIP_PROMPT` 仍单向引导在 `clip_snapshot` 传 `autoOpen=true`，诱发调用方转用外部 shell/ffmpeg 绕行。
2. 仅在 `scoped.length === 0` 且存在 `hubEvents.refreshViewports` 时异步刷新视口（热路径零额外微任务，不改变既有同步派发测试契约），并在 `clip_snapshot` 专属错误包装层补充 ≤160 字符的无头自愈提示（不改动错误码、`details` 或 `clip_export` 提示），可在保持既有契约与工具预算的前提下根治误报并阻断盲目绕行。

## 证伪方式

- 在 `plugins/plugins/omnimux-clip/src/live/headlessSnapshot.test.js` 覆盖：
  - 视口心跳超过 5500ms TTL 后，带 `windowInstanceId` 唤醒存活但折叠的窗口应返回 `EDITOR_NOT_VISIBLE` 而非 `EDITOR_OFFLINE`；前台 `autoOpen: true` 应唤醒并派发 `omnimux:clip:open` 而非误判 `open-queued`。
  - 刷新期间触发 `AbortSignal` 应直接以中止原因拒绝且不派发命令或排队打开。
  - `autoOpen: true` 离线/后台排队、缺省 `projectId` 离线（含他会话活跃）及过期 `windowInstanceId` 均保持原错误码、`details` 字段及既有正则匹配，并附带未截断的无头 `clip_snapshot` 自愈指引；`clip_export` 不附带无头截图文案；`autoOpen` 解析后窗口即刻断开的竞态亦输出自愈指引。

## 免调研声明

本次为 `omnimux-clip` 单插件内的 L1 定向缺陷修复，复用宿主既有 `hubEvents.refreshViewports` 唤醒原语与既有无头 `clip_snapshot` 能力，不新增依赖、不改变公共工具入参 Schema、也不修改线协议错误码或 `details` 结构。

## 回归验证

### 视口心跳陈旧导致误报 `EDITOR_OFFLINE` 或误入 `open-queued`

- 输入范围：存活认证窗口的视口距上次接收超过 5500ms TTL（如右侧栏收起），以及刷新等待期间触发 `AbortSignal`；入参涵盖 `windowInstanceId` 定向 `clip_snapshot` 与前台 `autoOpen: true` 的 `clip_snapshot`。
- 性质：仅在 `getWindows(sessionId)` 返回空时调用 `hubEvents.refreshViewports(sessionId, signal)` 唤醒存活窗口；面板收起时准确返回 `EDITOR_NOT_VISIBLE` 而非 `EDITOR_OFFLINE`，前台窗口存活时正常派发 `omnimux:clip:open` 而非误判 `open-queued`；刷新途中信号中止时立即拒绝且不派发命令；热路径缓存命中时零额外微任务开销。
- 属性用例：`plugins/plugins/omnimux-clip/src/live/headlessSnapshot.test.js`
- 撤回后失败：仅将 `plugins/plugins/omnimux-clip/src/live/command-broker.js` 临时恢复为 `main` 后运行 `node --test plugins/plugins/omnimux-clip/src/live/headlessSnapshot.test.js`，退出码 1（8 通过 / 2 失败：`refreshes stale heartbeats before classifying EDITOR_OFFLINE or queuing autoOpen` 与 `aborts cleanly if signal fires while refreshing a stale viewport`）。
- 恢复后通过：写回修复后重跑同一命令，退出码 0（10 通过 / 0 失败）。

### `clip_snapshot` 离线与排队报错缺少无头渲染自愈指引

- 输入范围：无在线窗口、他会话活跃、过期 `windowInstanceId`、缺省 `projectId`、面板折叠 `EDITOR_NOT_VISIBLE`、`autoOpen: true` 排队/离线、`autoOpen` 返回后窗口即刻断开的竞态，以及宿主停机 `The Clip Host stopped.`；另以 `clip_export` 对照验证不污染非截图工具提示。
- 性质：保留原 `ClipDomainError.code`（`EDITOR_OFFLINE` / `EDITOR_NOT_VISIBLE`）与 `details`（含 `open-queued`、`conversation-inactive`、`requestId` 与固定 `windowInstanceId` 下 `details.reason === undefined`），不改写宿主停机/缺失 broker 报错；所有 `clip_snapshot` 错误文案均 ≤160 字符且完整结尾未截断，明确引导省略 `autoOpen` 与 `windowInstanceId` 传 `projectId` 走无头渲染；`clip_export` 不出现无头截图指引。
- 属性用例：`plugins/plugins/omnimux-clip/src/live/headlessSnapshot.test.js`
- 撤回后失败：仅将 `plugins/plugins/omnimux-clip/src/tools.js` 临时恢复为 `main` 后运行 `node --test plugins/plugins/omnimux-clip/src/live/headlessSnapshot.test.js`，退出码 1（7 通过 / 3 失败：`refreshes stale heartbeats before classifying EDITOR_OFFLINE or queuing autoOpen`、`provides untruncated headless remediation on stale windowInstanceId, autoOpen offline/queued, and missing projectId` 与 `adds headless remediation if a window disconnects right after autoOpen resolves`）。
- 恢复后通过：写回修复后重跑同一命令，退出码 0（10 通过 / 0 失败）。
