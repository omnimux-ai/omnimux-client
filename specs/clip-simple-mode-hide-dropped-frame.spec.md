# OmniMux Clip 简易模式关闭丢帧指示器规格

## 假设

1. 节目监看覆盖层 `ProgramMonitorOverlays.tsx` 无条件挂载 `<DroppedFrameIndicator />`，既没有按 `useClipUiMode()` 判定模式，也未标注 `data-clip-pro-only="true"`；即便用户手动取消勾选「显示丢帧指示器」（`enabled: false`），右上角仍会残留空心触发圆点并保持对 `PlaybackController` / `sharedDroppedFrames` 的订阅。
2. 在 `ProgramMonitorOverlays.tsx` 内引入独立子组件 `ProOnlyDroppedFrameIndicator`，仅在 `useClipUiMode().mode === "pro"` 时以 `<div className="contents" data-clip-pro-only="true">` 挂载 `<DroppedFrameIndicator />`，在简易模式下直接返回 `null`，即可同时移除指示器圆点、已打开的 Radix 下拉菜单与播放计数订阅，且不会覆盖专业模式持久化的 `openreel-dropped-frame-indicator` 偏好，也不会因模式切换触发兄弟覆盖层重渲染。
3. `ProgramMonitorOverlays.tsx` 已是 `plugins/docs/contracts/openreel-vendor-contract.md` §3.1 登记的第 4 处声明式接缝，`DroppedFrameIndicator.tsx` 保持与上游一致；全仓无其他挂载点（`SourceMonitor` 不含丢帧指示器），独立工坊（`standalone`）与画布节点（`canvas`）共用同一入口。

## 证伪方式

以下任一可观测结果出现即证明上述假设不成立，必须修正实现或回退：

1. 默认简易模式（`data-clip-ui-mode="simple"`）下仍存在 `[data-testid="dropped-frame-indicator"]` DOM 节点，或丢帧源 `subscribeDroppedFrames` 活跃订阅数大于 `0`。
2. 切到专业模式（`data-clip-ui-mode="pro"`）后指示器未挂载、未处于 `data-clip-pro-only="true"` 容器内、活跃订阅数不为 `1`，或 `data-tone` / `dropped-frame-count` 与 `(enabled, droppedFrames)` 不一致。
3. 从专业模式切回简易模式（含跨标签页 `storage` 事件）后，指示器未卸载、订阅未归零，或 `useDroppedFrameIndicatorPrefs.getState().enabled` 被改写。
4. 真实 Chromium CSS 探针在 `standalone` / `canvas` × `dark` / `light` × `760px` / `390px` 任一组合下，`[data-clip-ui-mode="simple"]` 未隐藏 `[data-clip-pro-only="true"]` 包装节点，或 `[data-clip-ui-mode="pro"]` 下指示器不可见或越出预览区边界。

验证命令：

- `corepack pnpm --dir plugins --filter omnimux-clip run build`
- `node --test plugins/plugins/omnimux-clip/src/client/simple-mode-contract.test.js plugins/plugins/omnimux-clip/src/client/simple-mode.e2e.test.js plugins/plugins/omnimux-clip/src/client/dropped-frame-simple-mode.e2e.test.js`
- `corepack pnpm --dir plugins --filter omnimux-clip test`
- `corepack pnpm --dir plugins run verify:dsw-tokens`
- `corepack pnpm --dir plugins run verify:silent-catch:diff`
- `corepack pnpm --dir plugins run guard:popover`
- `corepack pnpm --dir plugins run verify:stages`
- `node --test plugins/scripts/verify-anti-slop.test.mjs`
- `node scripts/bundle-lock.mjs && node scripts/workspace-check.mjs --check`

## 回归验证

### 简易模式下丢帧指示器仍挂载并保持播放计数订阅

- 输入范围：独立与画布共用的 `ProOnlyDroppedFrameIndicator` 组件，配合真实 `DroppedFrameIndicator`、`dropped-frame-indicator-state`、`DroppedFrameCounter` 与 `uiModeStore`，遍历 `enabled ∈ [true, false]` × `droppedFrames ∈ [0, 1, 5, 42]` 全 8 组组合，以及跨标签页 `storage` 事件切回简易模式；真实 Chromium CSS 探针覆盖 `standalone` / `canvas` × `dark` / `light` × `760px` / `390px`。
- 性质：默认简易模式与切回简易模式（含跨标签页 `storage` 事件）下不挂载 `[data-testid="dropped-frame-indicator"]` 且 `subscribeDroppedFrames` 活跃订阅数为 `0`；专业模式下正常挂载、处于 `[data-clip-pro-only="true"]` 包装节点内、订阅数为 `1`，`data-tone` 与 `dropped-frame-count` 精确匹配 `(enabled, droppedFrames)`；来回切换不覆盖 `useDroppedFrameIndicatorPrefs.getState().enabled` 及 `localStorage["openreel-dropped-frame-indicator"]` 原始值；专业模式指示器几何边界落在预览容器四边内。
- 属性用例：`plugins/plugins/omnimux-clip/src/client/dropped-frame-simple-mode.e2e.test.js`
- 撤回后失败：临时撤回 `ProOnlyDroppedFrameIndicator` 的 `uiMode !== "pro"` 门控与 `[data-clip-pro-only="true"]` 包装后运行 `node --test plugins/plugins/omnimux-clip/src/client/dropped-frame-simple-mode.e2e.test.js`，退出码 1：`AssertionError [ERR_ASSERTION]: simple mode must not mount indicator (enabled=true, drops=0)`（`true !== false`，391ms）。
- 恢复后通过：恢复修复并重新执行 `corepack pnpm --dir plugins --filter omnimux-clip run build` 后运行 `node --test plugins/plugins/omnimux-clip/src/client/simple-mode-contract.test.js plugins/plugins/omnimux-clip/src/client/simple-mode.e2e.test.js plugins/plugins/omnimux-clip/src/client/dropped-frame-simple-mode.e2e.test.js`，退出码 0（10/10 通过，0 skip）。
