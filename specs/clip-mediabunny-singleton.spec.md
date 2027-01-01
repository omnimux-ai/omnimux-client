# 修复 omnimux-clip 热重载触发 Mediabunny 重复加载告警

## 背景与根因

测试开发版（`v2.0.45`，指纹 `5dfd35228a476957`）渲染进程出现 84 次 `console` 错误日志：
`[WARNING] Mediabunny was loaded twice. This will likely cause Mediabunny not to work correctly. Check if multiple dependencies are importing different versions of Mediabunny, or if something is being bundled incorrectly.`

经真实调用链排查，该问题不属于工具契约、参数校验、窗口连接或静默吞错问题：

1. `plugins/plugins/omnimux-clip/lib/client.studio.js` 内部仅包含 1 份 `mediabunny@1.66.8`（`client.js` 为 0 份，其它插件客户端产物均为 0 份）；`omnimux-clip/src/client/` 内全部 20 处运行时引用均为动态 `await import("mediabunny")`。
2. 桌面壳 `app/dsh-desktop-next/src/main/windows.ts` 仅转发渲染进程 `console-message`。所有 84 次命中均来自 `dsh-app://app/plugins/omnimux-clip/client.studio.js?rev=<REV>:5675`（共 84 个不同 `rev`），且多次紧随 `EffectsBridge` 销毁事件出现。
3. 当 DSH 客户端模块系统通过 `ClientEntries.reload()` / `ClientModuleSystem.drop()` 在同一渲染窗口（共享 `globalThis`）内热替换 `omnimux-clip` 时，新的 `client.studio.js` 闭包拥有全新的 esbuild `__esm` 初始化函数，但上一代加载的 `globalThis[Symbol.for("mediabunny loaded")]` 仍为 `true`。新闭包首次执行 `init_src()` 时触发 Mediabunny `Logging._error(...)`（经 `console.error` 输出，即使关闭开发者日志也会被主进程采集为错误）。

## 修复方案

- 新增 `plugins/plugins/omnimux-clip/scripts/mediabunny-singleton.mjs`（并登记到 `plugins/plugins/omnimux-clip/package.json` 的 `files`）：提供 esbuild 插件 `createMediabunnySingletonPlugin()`，在构建期动态读取已解析 `mediabunny` 包的 `package.json` 版本号（无硬编码版本、无本机绝对路径），将 `client.studio.js` 内的 `mediabunny` 运行时导入统一收口到按版本号键控的 `globalThis[Symbol.for("omnimux-clip:mediabunny")]` 单例包装器。
- 在 `plugins/plugins/omnimux-clip/scripts/build-client.mjs` 中仅对 `client.studio.js` 接入 `createMediabunnySingletonPlugin()`，不修改 vendored `src/client/openreel/` 源码。
- 边界行为：同一版本在同一 `globalThis` 中热替换时直接复用既有模块实例（跳过二次 `init_src()`，消除告警并保持 `instanceof` 一致）；若存在不同版本号或未经过该注册表的外部 `mediabunny` 加载，仍正常执行初始化并保留 Mediabunny 原生冲突告警，不静默吞错。

## 兄弟路径排查

- `plugins/plugins/omnimux-clip/lib/client.js`：不含 `mediabunny`。
- `plugins/plugins/omnimux-clip/lib/openreel-headless-snapshot.js`：每次渲染在独立无头 Chromium 进程执行，不会在同一页面热替换。
- `plugins/plugins/omnimux-clip/src/client/openreel/core/video/decode-worker.ts`：内联字符串 Blob Worker 运行在独立 Worker `globalThis`，与主窗口 `globalThis` 隔离；其顶层模块引用已随 `client.studio.js` 自动接入单例包装器。
- 单独观察（不在本次修复范围）：Node Host 侧日志曾出现 1 次 `host.stderr` 同文告警，源于 `plugins/plugins/omnimux/lib/video-inspect.js`（固定 `mediabunny@1.55.3`）与 `plugins/plugins/omnimux-clip/lib/openreel-headless-edit.js`（`^1.66.8`）在宿主进程共存；按 `openreel-vendor-contract.md` 约定本次不改动中心插件 `1.55.3` 固定版本。

## 回归验证

### 热替换重载 client.studio.js 触发 Mediabunny 重复加载告警

- 输入范围：在 `omnimux-clip` 真实构建产物 `lib/client.studio.js` 与 `esbuild` + `node:vm` 共享 `globalThis` 沙箱中覆盖四类场景：① 校验 `lib/client.studio.js` 仅含 1 份 `Symbol.for("mediabunny loaded")`、包含 `Symbol.for("omnimux-clip:mediabunny")` 守卫且 `__esm` 初始化函数仅被单例包装器调用 1 次（且不含工作树绝对路径）；② 使用 `createMediabunnySingletonPlugin()` 连续加载两份独立 CJS 打包产物模拟 `ClientEntries.reload()`；③ 负向对照：不启用插件连续加载两份独立产物复现告警；④ 边界对照：预置不同版本注册项与未登记外部加载标记，验证原生冲突告警不被掩盖。
- 性质：同一版本在同一 `globalThis` 中多次加载仅初始化一次 `mediabunny`，`console.error` 计数为 0 且导出类与 `instanceof` 关系一致；未包装对照、版本失配与外部未登记加载均按预期触发 `Mediabunny was loaded twice` 告警。
- 属性用例：`plugins/plugins/omnimux-clip/src/client/mediabunny-singleton.test.js`
- 撤回后失败：在未接入 `createMediabunnySingletonPlugin()` 的 `build-client.mjs` 构建产物上运行 `node --test src/client/mediabunny-singleton.test.js`，4 项用例 1 项失败（退出码 1）：`AssertionError [ERR_ASSERTION]: Expected client.studio.js to guard Mediabunny with Symbol.for("omnimux-clip:mediabunny")`（其余 3 项沙箱与负向对照通过）。
- 恢复后通过：接入插件并重新运行 `node scripts/build-client.mjs` 后执行同一命令 `node --test src/client/mediabunny-singleton.test.js src/client/openreel-worker-bundle.test.js src/client/openreel-css-bundle.test.js`，全部 8/8 通过（退出码 0，耗时 380.68ms）。
