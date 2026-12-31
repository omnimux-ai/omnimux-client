# EffectsBridge 初始化取消误报修复

## 背景与根因

测试开发版渲染进程出现 `console` 报错：`[EditorInterface] EffectsBridge initialization failed: Error: EffectsBridge was disposed during initialization`。该问题与工具契约、参数校验或窗口连接无关，也非静默吞错：桌面壳主进程 `app/dsh-desktop-next/src/main/windows.ts` 仅转发渲染进程 `console-message`，实际错误源位于 `omnimux-clip` 客户端初始化链路：

1. `plugins/plugins/omnimux-clip/src/client/openreel/web/bridges/effects-bridge.ts` 已定义 `EffectsBridgeDisposedError` 以区分“销毁导致的初始化取消”与真实初始化失败，但未导出该类型；同时 `initializeEngines()` 的 `catch` 分支在底层 `videoEffectsEngine.initialize()` 晚于 `dispose()` 拒绝时，会将其包装为普通 `EffectsBridge initialization failed` 错误，丢失取消语义。
2. `plugins/plugins/omnimux-clip/src/client/openreel/web/hooks/useEditorInitialization.ts` 在 `await initializeEffectsBridge(width, height)` 的 `catch` 分支中，既未先检查 `if (!isMounted) return;`，也未过滤 `EffectsBridgeDisposedError`。在开发态 StrictMode 双挂载、切换标签页、HMR 或外部销毁重建期间，旧副作用清理调用 `disposeEffectsBridge()` 取消在途初始化，却仍触发 `[EditorInterface] EffectsBridge initialization failed:` 错误日志。

## 修复方案

- `effects-bridge.ts`：导出 `EffectsBridgeDisposedError`；在 `initializeEngines()` 的 `catch` 分支中，只要 `error instanceof EffectsBridgeDisposedError || generation !== this.initializationGeneration`，统一抛出 `EffectsBridgeDisposedError`（并保留原有资源清理逻辑）。
- `useEditorInitialization.ts`：在 `initializeEffectsBridge` 的 `catch` 中先判断 `if (!isMounted) return;`，仅在错误不是 `EffectsBridgeDisposedError` 时继续打印 `console.error("[EditorInterface] EffectsBridge initialization failed:", effectsError)`；若组件仍挂载且遭遇外部取消，则跳过误报并继续后续初始化收口。
- `DesktopApp.tsx`（兄弟路径）：预热链路动态加载 `effects-bridge` 后，遇到 `bridge.EffectsBridgeDisposedError` 时直接返回，避免误打 `[desktop] editor warm-up failed` 告警，其余真实错误原样透传告警。

## 兄弟路径排查

- `getEffectsBridge()`（`effects-bridge.ts`）：已对 `EffectsBridgeDisposedError` 直接 return，仅记录真实后台初始化失败。
- `DesktopApp.tsx` 预热调用：原 `.catch` 会把 `EffectsBridgeDisposedError` 当成暖机失败告警，本次已同步过滤。
- `MediaBridge` / `PlaybackBridge` / `RenderBridge` / `TransitionBridge`：无代际取消与 `DisposedError` 机制；`TransitionBridge` 初始化为同步调用且位于 `if (!isMounted) return;` 之后。

## 回归验证

### EffectsBridge 初始化期间销毁被误报为失败

- 输入范围：通过 `esbuild` 打包真实 `useEditorInitialization`、`effects-bridge` 与 `lazy-engines` 模块，在 `jsdom` + `react` 环境中模拟五类初始化时序：① 挂载初始化期间卸载组件并延迟 resolve；② 挂载初始化期间卸载组件并在销毁后 reject；③ 直接对 `EffectsBridge.initialize()` 在 `dispose()` 后延迟 reject；④ 模拟 StrictMode 卸载后立即重挂且旧初始化先完成；⑤ 保持挂载时外部调用 `disposeEffectsBridge()`；⑥ 负向对照：未销毁且挂载状态下引擎真实 reject（`shader compile failed`）。
- 性质：由卸载或 `dispose()` 触发的初始化取消与销毁后迟到拒绝统一归类为 `EffectsBridgeDisposedError`（已导出且可 `instanceof` 校验），`useEditorInitialization` 不输出 `[EditorInterface] EffectsBridge initialization failed:` 错误日志，不干扰替换实例且在仍挂载时可正常到达 `initialized: true`；真实引擎初始化失败仍准确输出该错误日志。
- 属性用例：`plugins/plugins/omnimux-clip/src/client/effects-bridge-init-disposal.test.js`
- 撤回后失败：在 `plugins/plugins/omnimux-clip` 运行 `node --test src/client/effects-bridge-init-disposal.test.js`，6 项用例 5 项失败（仅真实失败对照通过）：①②④⑤ 均断言失败 `unexpected console.error: [EditorInterface] EffectsBridge initialization failed:`（`1 !== 0`）；③ 断言失败 `'EffectsBridge initialization failed: context lost during teardown' !== 'EffectsBridge was disposed during initialization'`。
- 恢复后通过：恢复本次修复后运行同一命令 `node --test src/client/effects-bridge-init-disposal.test.js`，全部 6/6 通过（退出码 0，耗时 2281ms）。
