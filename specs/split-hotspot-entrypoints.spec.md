# 拆分高频冲突总入口文件与支持否定扩展名排除

## 假设

1. 将 `omnimux-workflow` 与 `omnimux-bots` 中多个并发会话最常同时修改的总入口文件（双语大词典、工具注册表、总路由与 `omnimux-bots/package.json` 的 73 条手工测试排除清单）按业务域拆分为独立模块并保留薄聚合入口，可在不改变任何对外导出、路由匹配顺序、鉴权边界、文案键值与运行时行为的前提下降低并发合并冲突率。
2. 同步升级 `plugins/scripts/i18n-lint.mjs` 递归扫描被相对静态 `import` / `export ... from` 引用的子词典文件（用 `Set` 去重），可确保拆分后的子文件继续受禁词、UI 中点禁用与双语键对齐门禁约束，且不会因双语入口同时引用同一域模块而重复报错。
3. 在 `app/dsh-desktop-next/scripts/prepare-payload.ts` 与 `scripts/verify-packaged-plugins.mjs` 中为 `!dir/**/*.ext`（否定嵌套扩展名 glob）提供严格受限支持后，`omnimux-bots/package.json` 可用单行 `"!src/**/*.test.js"` 替代 73 条手工路径排除，避免新增或移动测试文件时反复修改 `package.json` 触发冲突。

## 证伪方式

1. 若拆分后的 `omnimux-workflow` `dict.{zh,en}.ts` 或 `omnimux-bots` `src/client/locales.js` 与基线存在任何键集合或文案值差异，或 `i18n-lint.mjs` 漏扫子文件禁用词/中点或重复上报错误，则拆分方案被证伪。
2. 若 `IMAGE_TOOL_REGISTRY` / `VIDEO_TOOL_REGISTRY` / `canvasRoutes.ts` / `index-http.js` 的导出面、数组顺序、路由匹配顺序、`assertLocalWrite` 或原始字节路由在 `readJsonBody` 之前的顺序发生变化，或任意插件单测/加载/解包冒烟失败，则零行为变化前提被证伪。
3. 若 `npm pack --dry-run --json`、`prepare-payload.ts` 或 `verify-packaged-plugins.mjs` 漏排任意 `.test.js` / `fixtures/` 文件，或放行不支持的未知 glob，则打包排除方案被证伪。

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：architecture, workflow
- 决策边界：拆分高频冲突入口并扩展桌面打包器对 `!dir/**/*.ext` 排除模式的支持；不可改动约束包括保留既有公共导出与顺序、保留 `omnimux-bots` 排除全部测试与 `fixtures/` 的打包边界、对未知 glob 继续 fail-closed、以及保证 `i18n-lint` 覆盖拆分后的全部子文件。

### 对标 1：npm `package.json` `files` 否定匹配语义

- 来源：https://docs.npmjs.com/cli/v11/configuring-npm/package-json#files
- 固定版本：npm v11 Docs（2026-12-28 核验）
- 证据引用：https://docs.npmjs.com/cli/v11/configuring-npm/package-json#files
- 证据等级：official-doc
- 许可证核验：仅参考官方规范文档，未复制第三方代码。
- 借鉴点：npm 原生支持 `!dir/**/*.ext` 排除目录下任意层级的指定扩展名文件；打包器仅精确放行这一种受控形态（同时校验目录不含 `.`/`..`/glob 字符且扩展名合法），既消除 73 条手工排除列表，又避免引入完整泛化 glob 解析器带来的打包范围漂移风险。
- 不采用及原因：不引入第三方通配符库，因为本仓打包边界要求严格可审计且对未知模式 fail-closed，单条受控正则即可覆盖真实需求。
- 反面样本或已知限制：诸如 `!src/*.test.js` 或多级通配符仍会被拒绝，避免静默误排运行时源码。

### 对标 2：TypeScript/ESM 桶文件（Barrel）按域拆分与静态检查递归解析

- 来源：https://nodejs.org/api/typescript.html
- 固定版本：Node.js v22/v24 官方文档（2026-12-28 核验）
- 证据引用：https://nodejs.org/api/typescript.html#modules-typescript
- 证据等级：official-doc
- 许可证核验：仅参考 Node.js 官方模块文档，所有拆分模块与检查逻辑均为本仓原创编写。
- 借鉴点：在 `omnimux-workflow` 新增的 `.ts` 模块间使用显式 `.ts` 扩展名导入，兼容 Node 类型剥离模式与 `esbuild` 构建；将大词典、工具注册表与总路由拆成按域独立文件并保留薄汇总入口，同时让 `i18n-lint.mjs` 递归收集静态相对依赖并去重扫描。
- 不采用及原因：不改变既有对外导入路径（如 `dict.zh.ts`、`dict.en.ts`、`locales.js`、`registry.ts`、`canvasRoutes.ts`、`index-http.js`），避免波及全仓大量消费方与外部测试。
- 反面样本或已知限制：若将来新增动态 `import()` 词典文件，静态 AST 扫描不会自动跟踪；当前所有词典聚合均使用静态导入，且 `i18n-lint.test.mjs` 对拆分结构有显式回归测试。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（保持单文件总入口 + 依赖人工解冲突） | 无需改动文件结构与打包器 | 多会话并发改词典、工具注册表、路由或增删测试时仍持续冲突 | 并发开发 `omnimux-workflow` / `omnimux-bots` 时频繁返工重排队列 | 放弃 |
| 方案 B（推荐方案：按域拆分薄聚合 + 受控 `!dir/**/*.ext` + 递归 `i18n-lint`） | 大幅降低同插件内跨功能改动的文件重叠，保持 100% 既有导出与运行时行为 | 需迁移读取旧单文件原文的测试，并触及 `prepare-payload.ts` 触发发布预演 | 若遗漏子文件扫描或打包排除，会被 `i18n-lint.test.mjs`、`prepare-payload.spec.ts` 与 `verify-packaged-plugins.mjs` 拦下 | 采用 |

### 证伪条件与最小验证

- 推翻条件：词典键值与基线不一致、`i18n-lint` 漏检或重复报错、`npm pack --dry-run` 或 `prepare-payload` 打包出测试/fixture 文件、任意受影响构建/测试/加载/解包冒烟失败。
- 最小实验：对 `dict.{zh,en}.ts` 与 `locales.js` 执行深度全等校验；运行 `plugins` 全量构建、`omnimux-workflow` 三端构建、`i18n-lint` 与其单测、`bundle-lock.test.mjs`、`omnimux-bots` `npm pack --dry-run --json`、`run-workspace-tests.mjs omnimux-workflow omnimux-bots`、`verify-plugin-load.mjs`、`release-smoke.mjs --all`、`app` 类型检查与 `prepare-payload.spec.ts`、`test:release-guards` 及 `prepush:check --strict-research`。
- 原创与许可证声明：全部拆分模块、检查脚本与测试均为本仓原创代码，未复制第三方代码或资产。

## 旧标准变更

- `app/dsh-desktop-next/tests/prepare-payload.spec.ts` :: `accepts the bundled Bots package files and omits its test sources`
  - 原断言：要求 `publishedTree(bots).excluded` 逐条列出全部 73 个 `.test.js` 文件路径与 `src/host/local-agents/fixtures`。
  - 变更理由：`omnimux-bots/package.json` 已将 73 条手工路径排除合并为单条 `"!src/**/*.test.js"`，由 `excludedExtensionFilters` 统一表达并在拷贝阶段过滤。
  - 新期望证据：断言 `excluded` 仅包含 `src/host/local-agents/fixtures`、`excludedExtensionFilters` 为 `[{ directory: 'src', extensions: ['.test.js'] }]`、且真实 `src/` 下全部 `.test.js` 文件均被匹配排除；新增端到端用例覆盖嵌套测试文件排除与不支持否定 glob 的 fail-closed 报错。
- `plugins/plugins/omnimux-workflow/tests/media-persistence-recovery.e2e.test.mjs` :: `components.css recovery tokens avoid raw colors and new i18n strings omit middots`
  - 原断言：读取 `dict.zh.ts` 与 `dict.en.ts` 文件原文按行正则查找文案键。
  - 变更理由：词典已按业务域拆分为 `domains/*.ts`，总入口仅作聚合导出，不再包含各条文案字面量。
  - 新期望证据：改为直接 ES `import` `zhDict` / `enDict`，校验运行态实际导出对象包含全部所需键、值不含中点且匹配 `500 MB`。
- `plugins/plugins/omnimux-workflow/tests/toolbar-unified-task-cards.e2e.test.mjs` :: `E2E: 全部 7 个工具栏胶囊按钮均为纯触发器，无禁用态和运行中状态文案`
  - 原断言：读取 `src/shared/videoTools/registry.ts` 原文并用正则查找 `id: '<key>'`。
  - 变更理由：视频工具定义已拆分到 `src/shared/videoTools/tools/*.ts`，总入口仅保留聚合与查询函数。
  - 新期望证据：改为调用导出的 `getVideoToolDef(key)` 校验每个工具已真实注册。
- `plugins/plugins/omnimux-workflow/tests/toolbar-unified-task-cards.e2e.test.mjs` :: `E2E: 中英双语字典包含全部新增 running 与 interrupted 文案键`
  - 原断言：读取 `dict.zh.ts` / `dict.en.ts` 原文正则检查键名。
  - 变更理由：词典已拆分为域模块。
  - 新期望证据：改为直接检查导入的 `zhDict` / `enDict` 对象键存在。
- `plugins/plugins/omnimux-workflow/tests/e2e/add-node-flat-palette.e2e.test.mjs` :: `E2E: 菜单文案与画布节点名分离，节点名不被菜单文案覆盖`
  - 原断言：读取 `dict.zh.ts` / `dict.en.ts` 原文正则匹配键值。
  - 变更理由：词典已拆分为域模块。
  - 新期望证据：改为直接断言导入的 `zhDict` / `enDict` 键值严格相等。
- `plugins/plugins/omnimux-workflow/tests/e2e/video-depth-node.e2e.test.mjs` :: `E2E 接线：视频节点胶囊 → 深度视频请求 → 路由 → video_depth 能力`
  - 原断言：读取 `videoTools/registry.ts` 与 `canvasRoutes.ts` 原文匹配定义与 `createVideoDepthRoutes`。
  - 变更理由：工具定义与视频工具路由已分别拆至 `videoTools/tools/*.ts` 与 `routes/groups/videoToolRoutes.ts`。
  - 新期望证据：改为调用 `getVideoToolDef('depth-video')` 校验 `labelKey`，并验证 `canvasRoutes.ts` 挂载 `createVideoToolRouteGroup` 且 `videoToolRoutes.ts` 注册 `createVideoDepthRoutes`。
- `plugins/plugins/omnimux-workflow/tests/e2e/video-depth-node.e2e.test.mjs` :: `E2E 文案：中英字典均提供胶囊与错误/成功文案`
  - 原断言：读取 `dict.zh.ts` / `dict.en.ts` 原文正则匹配键值。
  - 变更理由：词典已拆分为域模块。
  - 新期望证据：改为断言导入对象包含全部键且 `zhDict['pill.depthVideo'] === '深度视频'`。
- `plugins/plugins/omnimux-workflow/tests/e2e/depth-running-selfheal.e2e.test.mjs` :: `E2E 接线：组件挂载统一自愈、请求登记/释放、文案齐备`
  - 原断言：读取 `dict.zh.ts` 原文正则匹配中断提示。
  - 变更理由：词典已拆分为域模块。
  - 新期望证据：改为断言 `zhDict['depthVideo.toast.interrupted']` 严格等于预期文案。
- `plugins/plugins/omnimux-workflow/tests/e2e/video-frame-capture.e2e.test.mjs` :: `E2E 接线：片段截图胶囊、Portal 菜单保活、隐藏测量副本隔离与路由注册`
  - 原断言：读取 `videoTools/registry.ts` 与 `canvasRoutes.ts` 原文匹配定义与 `createVideoFrameCaptureRoutes`。
  - 变更理由：工具定义与视频工具路由已拆分到域模块。
  - 新期望证据：改为调用 `getVideoToolDef('capture-frame')` 校验全部 3 个子项 ID，并验证 `canvasRoutes.ts` 挂载 `createVideoToolRouteGroup` 且 `videoToolRoutes.ts` 注册 `createVideoFrameCaptureRoutes`。
- `plugins/plugins/omnimux-workflow/tests/e2e/video-frame-capture.e2e.test.mjs` :: `E2E 文案：中英词典键齐备且无中点分隔符`
  - 原断言：读取 `dict.zh.ts` / `dict.en.ts` 原文正则匹配键与值。
  - 变更理由：词典已拆分为域模块。
  - 新期望证据：改为直接断言导入的 `zhDict` / `enDict` 键值存在、不含中点且匹配预期中文文案。
- `plugins/plugins/omnimux-workflow/src/shared/videoTools/videoToolsFoundation.test.mjs` :: `FloatingTopPill cascading submenu, videoTools.css tokens, and i18n parity contract`
  - 原断言：读取 `dict.zh.ts` / `dict.en.ts` 原文正则匹配键与值。
  - 变更理由：词典已拆分为域模块。
  - 新期望证据：改为直接断言导入的 `zhDict` / `enDict` 键存在且不含中点。
- `plugins/plugins/omnimux-workflow/src/canvas/editor/ux-overhaul-workflow.test.mjs` :: `MaterialNode omits the output picker, modelVisuals drops Yearly promo, dicts drop stub copy, and middots are eliminated`
  - 原断言：读取 `dict.zh.ts` / `dict.en.ts` 原文做正则否定断言。
  - 变更理由：词典已拆分为域模块。
  - 新期望证据：改为遍历已导入的 `zh` / `en` 对象全部值做否定断言。
- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/MaterialNode/configPanelExpand.test.mjs` :: `展开 / 收起文案入典`
  - 原断言：读取 `dict.zh.ts` / `dict.en.ts` 原文正则匹配展开/收起文案。
  - 变更理由：词典已拆分为域模块。
  - 新期望证据：改为断言导入的 `zhDict` / `enDict` 键值严格相等。
- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/MaterialNode/ConfigPanel/modelMenuCopy.test.mjs` :: `#4113 F2 菜单徽标/title 走 i18n（接线到纯函数，无硬编码中文）`
  - 原断言：读取 `dict.zh.ts` / `dict.en.ts` 原文正则检查键名。
  - 变更理由：词典已拆分为域模块。
  - 新期望证据：改为断言导入的 `zhDict` / `enDict` 包含全部 `modelMenu.*` 键。
- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/MaterialNode/ConfigPanel/operationUi.dom.test.mjs` :: `#4103 AC7 目录行置灰使用「暂不支持」而不是「不可执行」`
  - 原断言：读取 `dict.zh.ts` 原文正则匹配两项文案。
  - 变更理由：词典已拆分为域模块。
  - 新期望证据：改为断言导入的 `zhDict` 键值严格相等。
- `plugins/plugins/omnimux-workflow/src/client/canvasLoadingState.test.mjs` :: `文案：岛内中文说明与宿主一致`
  - 原断言：读取 `dict.zh.ts` 原文正则匹配 `app.loading` 并排除旧文案。
  - 变更理由：词典已拆分为域模块。
  - 新期望证据：改为断言导入的 `islandZhDict['app.loading']` 严格相等且所有值不含旧文案。
- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/MaterialNode/extractAudioIsolatedNode.test.mjs` :: `MaterialNode 工具栏提取音频按钮纯触发契约：不禁用、不切换进行中提示`
  - 原断言：按字符串切片读取 `src/shared/videoTools/registry.ts` 原文查找 `extract-audio`。
  - 变更理由：视频工具定义已拆分到域模块。
  - 新期望证据：改为调用 `getVideoToolDef('extract-audio')` 断言 `labelKey` 与 `iconKey`。
- `plugins/plugins/omnimux-bots/src/client/bots-ui-inspector.e2e.test.js` :: `PR 1: styles.css container queries and locales stay compliant with DESIGN.md v3.0`
  - 原断言：读取 `locales.js` 原文检查不含中点及正则计数键出现两次。
  - 变更理由：`locales.js` 已拆分为 `src/client/locales/*.js` 并由入口聚合导出 `{ zh, en }`。
  - 新期望证据：改为检查已打包导入的 `zh` / `en` 全量值不含中点，且全部必需键同时存在于 `zh` 与 `en`。
- `plugins/plugins/omnimux-bots/src/client/apple-hig-wave1.e2e.test.js` :: `Wave 1: styles.css and locales enforce DESIGN.md v3.0 material, corner-shape, hit areas, focus rings, and zero middots`
  - 原断言：读取 `locales.js` 原文检查不含中点。
  - 变更理由：`locales.js` 已拆分为域模块。
  - 新期望证据：改为检查已打包导入的 `zh` / `en` 全量值不含中点。
- `plugins/plugins/omnimux-bots/src/client/bots-ui-wave-a.e2e.test.js` :: `Wave A: styles.css fixes tonal error, z-index, L2 popover radii, 12px floor, warn contrast, single hairline, and reduced-motion`
  - 原断言：读取 `locales.js` 原文检查不含中点及正则计数键。
  - 变更理由：`locales.js` 已拆分为域模块。
  - 新期望证据：改为检查已打包导入的 `zh` / `en` 全量值不含中点及必需键存在。
- `plugins/plugins/omnimux-bots/src/client/bots-ui-wave-b.e2e.test.js` :: `Wave B: styles.css and locales.js invariants`
  - 原断言：读取 `locales.js` 原文检查不含中点及正则计数键。
  - 变更理由：`locales.js` 已拆分为域模块。
  - 新期望证据：改为检查已打包导入的 `zh` / `en` 全量值不含中点及必需键存在。
- `plugins/plugins/omnimux-bots/src/client/bots-ui-chat-interaction.e2e.test.js` :: `PR 2: popovers, styles.css, SPDX, and paired locales stay compliant with DESIGN.md v3.0`
  - 原断言：读取 `locales.js` 原文检查不含中点及正则计数键。
  - 变更理由：`locales.js` 已拆分为域模块。
  - 新期望证据：改为检查已打包导入的 `zh` / `en` 全量值不含中点及必需键存在。
- `plugins/plugins/omnimux-bots/src/client/apple-hig-wave2.e2e.test.js` :: `Wave 2: styles.css and locales.js invariants (no bare colors, no transition: all, no middot, paired keys)`
  - 原断言：读取 `locales.js` 原文检查不含中点及正则计数键。
  - 变更理由：`locales.js` 已拆分为域模块。
  - 新期望证据：改为检查已打包导入的 `zh` / `en` 全量值不含中点及必需键存在。
- `plugins/plugins/omnimux-bots/src/vendor/m4-vendor.test.js` :: `M4 vendor modules maintain zero host coupling, de-branding, and license/SHA-256 parity`
  - 原断言：`pkg.files.includes('!src/vendor/m4-vendor.test.js')`。
  - 变更理由：`omnimux-bots/package.json` 已将 73 条手工路径排除合并为单条 `"!src/**/*.test.js"`，同时覆盖 `src/vendor/m4-vendor.test.js`。
  - 新期望证据：断言更新为 `pkg.files.includes('!src/**/*.test.js')`，并由 `npm pack --dry-run --json`、`prepare-payload.spec.ts` 与 `verify-packaged-plugins.mjs` 实测确认零 `.test.js` 文件被打包。
