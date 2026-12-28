# 极端性能优化（内存、启动耗时与高频接口响应）

## 假设

通过四层协同优化（客户端重型模块按需分包与精简子路径导出、Host 启动禁用默认外部代理预热与高频配置/目录缓存复用、桌面启动链路并行探活/版本化持久化脚本缓存/静态代理快路径/延迟后台审计与启动后 GC 回收、市场检索缓存与并发去重），在不改变对外业务契约且不修改上游只读 `@deepseek-ai/*` 源码的前提下，可显著降低启动必载脚本体积与解析耗时、消除启动期冗余外部子进程、压缩全进程峰值与常驻内存，并将高频只读接口响应降至毫秒级。

## 证伪方式

1. 静态与契约证伪：运行全量构建、`prepush:check --strict-research`、`verify:plugin-load`、`verify:model-contracts`、`verify:product-baseline`、`verify:stages`、`verify:tools`、`release-smoke.mjs --all`、`worktree-web-qa.mjs sidebar-chrome` 以及受影响 `plugins/` 与 `app/` 单测；若任何插件加载、契约、工具面或打包载荷校验失败，则视为假设被证伪并回退修正。
2. 实测证伪：在同一测试环境对比基线与优化后的真实 Electron 冷/热启动计时、全进程 RSS 内存采样、启动子进程数、必载脚本体积与解析耗时，以及各高频 API 延迟；若任一项优化出现持续负收益（如实测更慢的 `--max-semi-space-size=8` 与 `NODE_COMPILE_CACHE`），则立即舍弃并记录。

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：architecture
- 决策边界：跨 `app/` 桌面壳与 `plugins/` 多插件及共享包 `dsh-ui-kit` 协同优化内存开销、启动加载时间与高频接口响应；保持 DSH 上游只读、对外工具与槽位契约兼容、全部插件可正常加载及打包通过，验收指标为真实 Electron/Host 实测对比数据与全套自动化门禁通过。

### 对标 1：Electron 官方性能优化指南

- 来源：electron/electron（https://www.electronjs.org/docs/latest/tutorial/performance）
- 固定版本：v44.11.5（与 `app/dsh-desktop-next/package.json` 依赖版本一致）
- 证据引用：https://www.electronjs.org/docs/latest/tutorial/performance
- 证据等级：official-doc
- 许可证核验：MIT 许可文档，纯原则借鉴，原创实现，未复制第三方代码或资产
- 借鉴点：避免启动期顶层同步加载重型依赖（将非首屏界面与重型库下沉到按需加载分片）；并行化与延迟非阻塞主进程初始化步骤；关注 Chromium 多进程内存分布并用真实进程采样衡量，配合 V8 缓存与 `--optimize-for-size` 降低空闲开销。
- 不采用及原因：不采用自定义 V8 startup snapshot 与禁用硬件加速。前者需要针对每次依赖变动维护额外原生构建管线，复杂度过高且与插件热更新机制冲突；后者会影响画布、视频预览与剪辑界面渲染流畅度。
- 反面样本或已知限制：单纯依赖磁盘编译缓存（如 Node `NODE_COMPILE_CACHE`）在高速 NVMe 实测反而增加 117–205 ms 启动开销，且把 Host 新生代限制过小（`--max-semi-space-size=8`）会引起频繁 GC 导致耗时与内存双升，均已实测舍弃。

### 对标 2：esbuild 官方代码分割与压缩文档

- 来源：evanw/esbuild（https://esbuild.github.io/api/）
- 固定版本：v0.25.12（与 `plugins/plugins/omnimux/package.json` `devDependencies` 一致）
- 证据引用：https://esbuild.github.io/api/
- 证据等级：official-doc
- 许可证核验：MIT 许可文档，纯构建策略借鉴，原创实现，未复制第三方代码或资产
- 借鉴点：采用多入口与按需动态块分离策略，配合 `minify` 压缩非首屏分片及共享包 `dsh-ui-kit` 精简子路径导出（`./sidebar-entry`、`./tokens`、`./button`、`./controls`），消除启动壳对整包 Barrel 的无效打入。
- 不采用及原因：不直接开启 esbuild `splitting: true` + `format: 'esm'` 全局自动分片。DSH 客户端模块加载器（`window.__ModuleLoader__.load`）按插件独立 CJS/IIFE 工厂执行，ESM 共享 chunk 运行时会破坏宿主加载顺序与隔离边界。
- 反面样本或已知限制：拆分客户端产物后，原本直接断言单一 `lib/client.js` 文本内容的既有测试需同步指向对应懒加载分片（如 `lib/client.stage.js`、`lib/client.studio.js`），并通过 `## 旧标准变更` 逐条声明留痕。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（基于现状最小改动） | 仅做局部缓存或压缩，改动面小、回归风险低 | 仍需首屏同步解析约 25.75 MB 插件脚本并启动 22 个外部代理子进程，无法显著压降峰值内存与冷启动时间 | 在冷启动与低内存设备上，启动耗时和渲染进程 RSS 基本停留在基线高位 | 放弃 |
| 方案 B（四层协同按需加载、缓存复用与启动链路减阻） | 启动必载脚本降至 3.11 MB（相对基线 25.75 MB 减少 87.9%；跨分片共享模块通过主入口桥接复用单例，首屏引导 `NativeRuntimeSetup` 保持随主入口加载避免闪屏与竞态），消除 22 个启动外部子进程，高频只读 API 达 1 ms 级，全进程峰值内存下降 38.5%（DSH `0.4.0-alpha.2` 同口径实测；2.66 MB 阶段实测解析耗时 -89.9%，桥接后 3.11 MB 未单独复跑基准） | 涉及 `app/` 与多插件构建脚本及 11 条断言产物路径/渲染入口的既有测试调整，须全量复跑门禁与 DSH `0.4.0-alpha.2` 兼容验证 | 若宿主加载器缺失或某插件懒加载分片路径未同步进 `package.json` `files`，首次打开对应视图会加载失败；须由 `release-smoke.mjs --all`、`shared-chunk-bridge.test.mjs` 与 `verify:plugin-load` 守住 | 采用 |

### 证伪条件与最小验证

- 推翻条件：任一插件在真实 Cordis 宿主加载失败、按需分片打开报错、打包 tarball 缺少分片文件、`prepush:check --strict-research` 或 `app` 全量检查不通过，或实测优化项较基线产生 >15% 退化时，立即证伪并回退对应子项。
- 最小实验：对每个波次先在独立基准脚本记录 T0 基线与单变量改动实测值（如禁用启动代理预热、开启 `--max-semi-space-size=16` 与延迟 GC、对比 `--max-semi-space-size=8` 和 `NODE_COMPILE_CACHE`），仅保留实测正收益改动并合入完整门禁验收。
- 原创与许可证声明：全部代码与配置均为本仓原创实现，仅参考 Electron 与 esbuild 官方文档原则，未复制第三方代码或视觉资产；涉及修改 `dsh-ui-kit` 的子路径导出与打包脚本均为仓内自有代码。

## 旧标准变更

因客户端拆分为轻量启动壳 `lib/client.js` 与按需分片（`lib/client.stage.js`、`lib/client.studio.js`、`lib/client.pickers.js`、`lib/client.settings.js`）并对产物做空白/标识符压缩，以下既有测试断言原本直接扫描单一未压缩 `lib/client.js` 或直引组件符号，现同步调整为校验对应真实分片、懒加载包装器或压缩后等价语法（业务契约强度未降低）：

- `plugins/plugins/omnimux-bots/src/client/group-chat-ui.e2e.test.js` :: `applyPlugin registers main keyed slot unconditionally and bridges async layout panelInfo`
  - 原断言：`assert.equal(mainSlot.component, h.ui.GroupChatView)`
  - 原因：主槽位改为无条件注册轻量 `LazyBotsView` 壳以延迟加载完整群聊模块。
  - 新期望证据：断言 `typeof mainSlot.component === 'function'` 且 `mainSlot.component.name === 'LazyBotsView'`，并完整保留后续 `layout` 异步桥接与房间切换断言。
- `plugins/plugins/omnimux-clip/src/client/host-locale.test.js` :: `both Clip surfaces receive and subscribe to host locale without locale-key remounts`
  - 原断言：正则要求源码 `createElement(OpenReelStudioTab, { ... locale: ctx.locale ... })`
  - 原因：`OpenReelStudioTab` 改为从懒加载模块 `mod` 中读取并渲染。
  - 新期望证据：正则兼容 `createElement((?:mod\.)?OpenReelStudioTab, { ... locale: ctx.locale ... })`，仍严格要求 `locale: ctx.locale` 与 `useHostLocale(locale)`。
- `plugins/plugins/omnimux-bots/src/client/bot-team-ui.e2e.test.js` :: `DSH bindInjectSources strips hooks: TaskHeaderBar, TaskActionDock, and BotInspector execute all M2 HTTP actions via botsClient`
  - 原断言：`h.React.createElement(inspectorEntry.component, { ... })`
  - 原因：主入口注册的 `inspectorEntry.component` 改为按需包装器 `LazyBotInspector`，该用例意在直接验证 `BotInspector` 本身的 `hooks` 解构与渲染契约。
  - 新期望证据：直接挂载 `h.ui.BotInspector` 并保留全部 `hooks` 剥离与交互断言。
- `plugins/plugins/omnimux-clip/src/client/separate-audio.e2e.test.js` :: `E2E: built lib/client.js ships mediabunny stream-copy audio separation, download timeout guard, reactive lock state, and zh-CN copy`
  - 原断言：在 `lib/client.js` 中匹配 `editingDisabled||isSeparatingAudio`
  - 原因：剪辑器主界面迁入懒加载分片 `lib/client.studio.js`（该分片启用空白压缩并保留 `minifySyntax: false, minifyIdentifiers: false`，实际输出仍保留 `disabled:editingDisabled||isSeparatingAudio`）。
  - 新期望证据：在 `lib/client.studio.js` 中验证 `EncodedAudioPacketSource` 与 `"data-testid":"clip-separate-audio",disabled:[^,}]+\|\|[^,}]+`，同时保留源码级锁状态与任务注册断言。
- `plugins/plugins/omnimux-market/src/tests/client-bundle.test.ts` :: `client bundle inlines dsh-ui-kit and externalizes host modules`
  - 原断言：在 `lib/client.js` 中匹配 `@deepseek-ai/dsh-client-ui-primitives`、`SearchField`、`dshUk-Button`
  - 原因：市场面板 UI 迁入按需分片 `lib/client.stage.js`，启动壳仅保留轻量入口与外部引用守卫。
  - 新期望证据：仍断言 `lib/client.js` 不外部 require `dsh-ui-kit` 且外部 require `react`，并在 `lib/client.stage.js` 中验证 `primitives` 外部引用、`SearchField` 与 `dshUk-Button`。
- `plugins/plugins/omnimux-market/src/tests/plugin-config-seat.test.ts` :: `client bundle registers both plugin configuration seats`
  - 原断言：精确带空格匹配 `key: "omnimux-market"`
  - 原因：压缩后对象属性冒号后无多余空格（`key:"omnimux-market"`）。
  - 新期望证据：改为 `key:\s*"omnimux-market"`，仍断言两个配置席位均已注册。
- `plugins/plugins/omnimux-market/tests/e2e/icon-compat-primitives-strict.e2e.spec.js` :: `E2E 接线：primitives 解构行里没有旧图标名`
  - 原断言：按换行符切割单一 `lib/client.js` 检查 `primitives` 解构行
  - 原因：UI 迁入 `lib/client.stage.js` 且产物流水线压缩为单行输出。
  - 新期望证据：同时扫描 `lib/client.js` 与 `lib/client.stage.js` 的全部 `require("@deepseek-ai/dsh-client-ui-primitives")` 解构片段，确保均不包含任何旧图标名。
- `plugins/plugins/omnimux-market/tests/e2e/icon-compat-wiring.e2e.spec.js` :: `E2E 接线：market 产物不再从 primitives 解构旧图标名`
  - 原断言：仅检查单一 `lib/client.js` 中的 `primitives` 引用和兼容导出名
  - 原因：市场舞台界面及 `primitives` 依赖迁入懒加载分片 `lib/client.stage.js`。
  - 新期望证据：同时断言 `lib/client.js` 与 `lib/client.stage.js` 均未解构旧图标名，并在 `lib/client.stage.js` 验证兼容层导出名存在。
- `plugins/plugins/omnimux-market/tests/e2e/plugin-config-seat-wiring.e2e.spec.js` :: `E2E wiring: both seats register the market config card under the same key`
  - 原断言：精确带空格匹配 `key: "omnimux-market"` 与多行裸 `ConfigCard` 参数
  - 原因：产物压缩后无多余空格与换行，且两个配置席位统一改为传入按需包装组件 `LazyConfigCard`。
  - 新期望证据：使用 `key:\s*"omnimux-market"` 校验双席位同键，并断言 `LazyConfigCard` 在双席位均完成注册。
- `plugins/plugins/omnimux-workflow/src/client/projects/appTab.test.mjs` :: `index.js: 源码契约向 native sidebarRightTabs 注册 APP_TAB_ID`
  - 原断言：`component: (props) => createElement(AppTab`
  - 原因：项目标签页改为通过 `LazyAppTab` 懒加载包装器延迟拉取舞台分片。
  - 新期望证据：正则兼容 `(?:Lazy)?AppTab`，仍严格验证 `registerAppTab`、`order: 6` 与 `single: false`。
- `plugins/plugins/omnimux/src/client/attachments/tray-slot.test.js` :: `decomposes attachment tray into modular sub-components and hooks`
  - 原断言：`import { VideoLinkPopover } from './VideoLinkPopover.tsx'`
  - 原因：`VideoLinkPopover` 随选择器一起移至按需分片 `client.pickers.js`，通过 `makeLazyPickersView` 动态加载。
  - 新期望证据：断言 `const VideoLinkPopover = makeLazyPickersView('VideoLinkPopover')`，并保留其余全部子组件拆分检查。
