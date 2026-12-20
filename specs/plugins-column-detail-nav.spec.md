# plugins-column-detail-nav

关联工单：#1094

## 目标

在「技能与专家 → 插件专栏」（`omnimux-market` 的 `PluginsColumnTab`）中，点击任意插件卡片（含 `preview` 已内置、`beta` 内测版，以及 `omnimux` / `omnimux-market` 核心内置插件）后，调用 DSH 官方插件管理页提供的 `pluginNavigation.openBundle(packageName)`，直接跳转至 DSH 内置插件浏览详情页（`PackageDetail`）。同时在桌面壳补丁中放行 `plugins.bundle.hidden` 里的随安装包进入只读详情页，但不将其暴露回插件主列表。

## 假设

1. 全部 15 个第一方插件在 `plugins/plugins/omnimux-market/src/builtin-plugins-catalog.js` 中的 `id` 与各自 `package.json` 的 npm 包名 1:1 一致，可直接作为 `openBundle(packageName)` 参数使用。
2. `omnimux-market` 客户端在运行期可通过懒加载 `ctx.get('pluginNavigation')` 读取 `@deepseek-ai/dsh-client-ui-plugin-manager` 提供的跨插件导航服务，而无需把 `pluginNavigation` 写入顶层 `inject` 数组，从而保证受限 Peer 下插件仍正常激活。
3. 调用 `pluginNavigation.openBundle(pkg)` 会切出 `activePanelId = 'plugins'`、`tab = 'installed'` 与 `view = { kind: 'package', name: pkg }`；`ui-sidebar-right` 会自动隐藏右侧工作台并收起 rightbar，使 DSH 插件详情页完整可见。
4. 在 `app/dsh-desktop-next/scripts/upstream-family/client-seams.mjs` 中将 `available` 条件扩展为同时包含 `ledger.hiddenBundles.has(pkg.name)` 后，正式包下的 `omnimux` 核心包（`installed: false, availability: 'installation'`）可直达只读详情页（开关禁用、无卸载按钮），且因 `listed` 过滤规则不变，仍完全隐藏于插件主列表。

## 证伪方式

1. 静态与单测：若 `apply.js` 顶层 `inject` 包含 `pluginNavigation` 或直接访问 `ctx.pluginNavigation`，严格 Proxy 回归测试必须失败；若 `openHostPluginDetail` 在服务缺失或抛出异常时未返回 `{ ok: false }` 或未记录日志，单测必须失败。
2. 桌面壳补丁回归：若 `app/dsh-desktop-next/tests/plugin-detail-navigation.spec.ts` 在 fresh production install 快照（`omnimux` 为 `installed: false, availability: 'installation', readOnlyReason: 'management-required'`）下，主列表意外出现 `omnimux` 或 `setView({ kind: 'package', name: 'omnimux' })` 无法渲染只读 `PackageDetail`（或误显示卸载按钮 / 可用开关），测试必须失败。
3. 浏览器渲染与键盘探针：在真实 Chromium（`plugins-column-nav.e2e.test.js`）中，若任意可点击卡片（含 `.is-locked`）不是 `BUTTON`、计算样式 `cursor` 不是 `pointer`、箭头无正向几何尺寸、亮/暗主题对比度不足、真实 CDP `Enter`/`Space` 按键不触发回调，或在真实视口 `390px` / `720px` 下未切换单列或出现水平溢出，探针必须失败。

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：ux-paradigm
- 决策边界：在「技能与专家 → 插件专栏」实现点击任意插件卡片直达 DSH 内置插件浏览详情页（`PackageDetail`），覆盖已内置、内测版与核心内置（含正式包下 `installed: false` 的 `omnimux`），不修改官方 `deepseek-harness` 子模块源码，不新增第二套插件详情页，不让 `omnimux` 或 `dsh-better-sidebar` 出现在插件主列表。

### 对标 1：@deepseek-ai/dsh-client-ui-plugin-manager

- 来源：app/deepseek-harness/packages/client/ui-plugin-manager（官方 DSH 插件管理包）
- 固定版本：0.3.0-alpha.1
- 证据引用：app/deepseek-harness/packages/client/ui-plugin-manager/src/client/index.ts:52-62,167-174; app/deepseek-harness/packages/client/ui-plugin-manager/src/client/PluginManagerPage.tsx:1674-1691
- 证据等级：source-read
- 许可证核验：仓库固定官方运行时依赖包，仅消费其公开的 `pluginNavigation.openBundle` 服务契约，未复制任何代码或视觉资产。
- 借鉴点：复用官方 `pluginNavigation.openBundle(packageName)` 作为唯一跨插件跳详情入口，由官方 `PluginManagerPage` 统一承载详情文档、组件行、只读保护态与返回列表导航。
- 不采用及原因：不在 `omnimux-market` 中自建独立插件详情 Drawer 或镜像渲染 README/组件状态，避免与 DSH 官方插件管理页产生第二份真源与状态漂移；同时不将 `pluginNavigation` 写入顶层 `inject`，防止无 `pluginManager/listBundles` 权限的 Peer 卡死在 waiting for activation。
- 反面样本或已知限制：当当前 Peer 无 `pluginManager/listBundles` 权限时，`pluginNavigation` 不会被提供；且当目标包不在页面 `available` 集合内时，`openBundle` 会静默退回插件主列表而非抛出明确错误。

### 对标 2：omnimux 宿主导航与桌面补丁接缝

- 来源：plugins/plugins/omnimux/src/client 与 app/dsh-desktop-next/scripts/upstream-family
- 固定版本：ddd8edf6f
- 证据引用：plugins/plugins/omnimux/src/client/chrome.js:94-110; plugins/plugins/omnimux/src/client/nav-rail-host.js:261-272; app/dsh-desktop-next/scripts/upstream-family/client-seams.mjs:403-416; app/dsh-desktop-next/src/client/plugin-controls.tsx:31-36,96-99
- 证据等级：source-read
- 许可证核验：同仓自有代码（AGPL-3.0），遵循既有的懒服务查找与桌面补丁接缝规范。
- 借鉴点：沿用 `chrome.js` 的懒加载 `ctx.get('pluginNavigation')` + `ctx.effect` 绑定与清理模式，以及 `nav-rail-host.js` 先调 `openBundle(...)` 成功后才释放 `dshProductStage` 的顺序，保证从任意工作台或舞台态切入插件详情页均不遮挡，且 `openBundle` 异常时保留当前视图以承载错误提示。
- 不采用及原因：不把 `omnimux` 从 `plugins.bundle.hidden` 移入 `plugins.bundle.listed`，避免核心底座插件暴露在用户日常插件主列表中引发误解或误操作。
- 反面样本或已知限制：`client-seams.mjs` 当前只让 `listedBundles` 中的随安装包进入 `available` 集合，导致正式安装包首次安装时 `omnimux`（`installed: false, availability: 'installation'`）无法通过 `openBundle('omnimux')` 打开详情页；仅在 Dev `omnimux:sync` 覆盖（`installed: true`）下偶然可用。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（基于现状最小改动：仅改 `omnimux-market`，不改 `client-seams.mjs`） | 改动面仅限 `omnimux-market` 单插件，无需重生成桌面补丁与锁文件 | 正式包首次安装环境下 `omnimux` 不在 `available` 集合内，点击「核心执行中枢」会静默退回插件主列表，造成核心卡片跳转失效 | 正式安装包（`omnimux` 满足 `installed: false` 与 `availability: 'installation'`）点击核心执行中枢卡片时失效 | 放弃 |
| 方案 B（推荐方案：`omnimux-market` 懒调用 `pluginNavigation.openBundle` + `client-seams.mjs` 放行 `hiddenBundles` 详情直达） | 全部 15 个插件（含正式包下的 `omnimux`）统一进入官方 `PackageDetail`，同时 `omnimux` 与 `dsh-better-sidebar` 仍隐藏于主列表 | 需使用 `--only dsh-client-ui-plugin-manager` 重生成对应补丁并更新 `app/yarn.lock` 与 `upstream-sync-log.md`；桌面补丁需随下次桌面壳构建生效 | 无 `pluginManager/listBundles` 权限的受限 Peer 下 `pluginNavigation` 不可用，需通过现有错误 toast 显式提示 | 采用 |

### 证伪条件与最小验证

- 推翻条件：若真实桌面壳中 `omnimux-market` 无法经 `ctx.get('pluginNavigation')` 获取到 `ui-plugin-manager` 提供的导航服务，或 `client-seams.mjs --only dsh-client-ui-plugin-manager` 导致其他补丁或锁文件异常改动，或 `listed` 列表意外暴露 `omnimux` / `dsh-better-sidebar`，即推翻当前实现并重新设计桥接方案。
- 最小实验：先通过仓外高保真 HTML 演示在真实浏览器验证卡片点击、键盘激活、hover/focus 与详情页交互，再以 `client-seams.mjs --only dsh-client-ui-plugin-manager` 单独重生成补丁并运行 `plugin-detail-navigation.spec.ts`、`ux-overhaul-market.test.js`、`plugins-column-nav.test.js` 与 `plugins-column-nav.e2e.test.js`。
- 原创与许可证声明：全部新增代码与演示均为原创实现，复用本仓既有 DSH `pluginNavigation` 服务契约与 `dsh-ui-kit` / `--dsw-alias-*` 语义 Token，未复制第三方代码或视觉资产。

## 回归验证

### 跳转详情前提前释放产品舞台（提交 `8deb773829ad` 评审修复）

- 输入范围：`openHostPluginDetail(packageName, options)` 收到有效包名、`dataset.dshProductStage = 'omnimux-market'` 及成功或抛错的 `pluginNavigation.openBundle`；同时覆盖显式传入 `{ pluginNavigation: undefined }`。
- 性质：`openBundle` 必须在 `releaseActiveProductStage` 之前调用；`openBundle` 抛错时必须保留 `dshProductStage` 且不派发释放事件；显式 `{ pluginNavigation: undefined }` 不得回退读取全局 `marketRuntime.getPluginNavigation`。
- 属性用例：`plugins/plugins/omnimux-market/src/client/ux-overhaul-market.test.js`
- 撤回后失败：仅将 `openHostPluginDetail` 中 `nav.openBundle(pkg)` 与 `releaseActiveProductStage(...)` 对调回修复前顺序后运行 `node --test plugins/plugins/omnimux-market/src/client/ux-overhaul-market.test.js`，用例 `M-03` 在 `ux-overhaul-market.test.js:388` 抛出 `AssertionError [ERR_ASSERTION]`：`actual: ['release:omnimux-market', 'open:omnimux']`，`expected: ['open:omnimux', 'release:omnimux-market']`（tests 6, pass 5, fail 1）。
- 恢复后通过：恢复 `nav.openBundle(pkg)` 在前的顺序后，重跑同一命令 `node --test plugins/plugins/omnimux-market/src/client/ux-overhaul-market.test.js` 全部通过（tests 6, pass 6, fail 0，退出码 0）。
