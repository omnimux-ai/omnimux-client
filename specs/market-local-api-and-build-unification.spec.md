# 拆分 omnimux-market local-api.ts、统一客户端构建助手与清理历史一次性核验脚本规格

关联工单：#1064

## 假设

1. `plugins/plugins/omnimux-market/src/local-api.ts`（约 1432 行）承担了 HTTP 工具、运行时注册、首页排序、图标缓存、Workshop 代理、技能路由、插件管理路由和目录路由八类职责。将其拆分为 8 个无循环依赖的同级模块（`local-api-{http,runtime,home-order,icon,workshop,skills,plugins,catalog}.ts`），保留 194 行薄门面 `local-api.ts` 完整重导出既有符号，同时把 `handleApi`、`MUTATING_METHODS`、`method === 'config' && Boolean(body.save)` 及 `trustedRestartRequest(req)` 保留在 `local-api.ts` 内并在各写路由处理器内保留既有纵深校验，可在零行为变更的前提下大幅降低单文件复杂度且相对基线 `b5733ef28` 不引入 `dev-doctor.sh` check #9 回归（`trustedRestartRequest` 与 `method === 'config'` 保持通过，`method === 'pluginRestart'` 在基线已因 `API_ROUTE_TABLE` 改写失败）。
2. 7 个标准插件（`omnimux-analytics`、`omnimux-assets`、`omnimux-bots`、`omnimux-influencer`、`omnimux-inspiration`、`omnimux-social`、`omnimux-tiktok-selection`）及 `omnimux-workflow` 的 `scripts/build-client.mjs` 存在高度重复的 `esbuild` 与 `window.__ModuleLoader__.load(...)` 包装模板。抽离共享助手 `plugins/packages/host-kit/scripts/client-bundle.mjs` 并补齐单测，同时在各消费方脚本中显式保留 `writePluginHostKitBundle(root, { fallbackEsbuild: esbuild })` 调用，可复用构建模板而不弱化 `verify-host-kit-bundles.mjs` 门禁。定制程度高的 `omnimux` 与 `omnimux-clip` 维持原样以规避发布与跨平台打包风险。
3. `plugins/scripts/governance-manifest.json` 的 `manual` 列表中存在 44 个历史一次性 `verify-*.mjs` 脚本，经全仓 `rg -F` 核验无任何外部代码、测试、文档、CI 或 `package.json` 引用（仅 3 处为同批脚本互引）。将其移除并同步清理清单（完整保留全部 `*.test.mjs` 与剩余 15 个非测试 `manual` `verify-*.mjs` 脚本，其中 13 个存在外部引用），可降低脚本目录噪声。

## 证伪方式

1. `corepack pnpm --filter omnimux-market run typecheck && build && test`：若导出形状、路由分发或类型检查出现差异，说明拆分存在遗漏。
2. `node --test plugins/packages/host-kit/scripts/client-bundle.test.mjs`、`corepack pnpm --dir plugins run build:all`、`verify:no-cycles`、`verify:host-kit` 与 `node plugins/scripts/verify-dsh-declaration-range.mjs`：若存在循环依赖、host-kit 构建接线缺失或声明范围异常，门禁会立即失败。
3. `node --test plugins/scripts/verify-governance-registry.test.mjs plugins/scripts/sync-release-policy.test.mjs plugins/scripts/verify-host-kit-bundles.test.mjs plugins/scripts/windows-build-portability.test.mjs` 与 `plugins/scripts/dev-doctor.sh` 市场写闸检查：验证治理清单、隔离打包夹具与写闸契约全部通过。
4. `node scripts/prepush-check.mjs` 与 `node plugins/scripts/verify-decision-research.mjs . origin/main`：验证公共边界、零新增静默异常与 L2-Heavy 调研合规。

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：architecture
- 决策边界：在不改变 `omnimux-market` 对外 HTTP 接口、导出符号、安全写闸（`trustedRestartRequest`）、客户端产物体积与加载器包装语义，且不弱化 `verify-host-kit-bundles.mjs` / `governance-manifest.json` 门禁的前提下，完成 `local-api.ts` 模块化拆分、共享客户端构建助手抽离与 44 个零外部引用一次性历史脚本退役。

### 对标 1：Fastify Encapsulated Route Plugins

- 来源：fastify/fastify
- 固定版本：v5.3.0（核查日期 2026-12-28）
- 证据引用：https://fastify.dev/docs/v5.3.x/Reference/Plugins/ （本仓核查对象 `plugins/plugins/omnimux-market/src/local-api.ts`）
- 证据等级：official-doc
- 许可证核验：Fastify 文档与框架遵循 MIT 许可，仅借鉴其按领域拆分路由处理器并在顶层入口统一注册鉴权/写闸与分发表的设计原则，未安装依赖或复制源码。
- 借鉴点：顶层门面保留统一写方法判定与 `trustedRestartRequest` 闸门，各子模块仅承担单一业务域（http / runtime / home-order / icon / workshop / skills / plugins / catalog）且依赖单向无环。
- 不采用及原因：不引入 Fastify 运行时依赖，因为插件宿主已通过 Node `http.IncomingMessage` / `ServerResponse` 直接驱动本地 API。
- 反面样本或已知限制：静态 grep 型巡检脚本（如 `dev-doctor.sh`）只在入口文件内扫描关键字，因此顶层门面必须保留 `handleApi`、`MUTATING_METHODS` 与 `trustedRestartRequest` 守卫。

### 对标 2：esbuild Shared Build Helper Pattern

- 来源：evanw/esbuild API 文档
- 固定版本：v0.25.0（核查日期 2026-12-28）
- 证据引用：https://esbuild.github.io/api/ （本仓核查对象 `plugins/packages/host-kit/scripts/bundle.mjs`）
- 证据等级：official-doc
- 许可证核验：esbuild 遵循 MIT 许可，仅基于本仓既有 `esbuild` 依赖提取统一客户端打包与 `window.__ModuleLoader__.load` 包装函数，未新增任何依赖或复制源码。
- 借鉴点：通过单一助手管理默认 `external` 列表、输出目录创建与加载器包装格式，允许各插件按需传入 `minify`、`loader`、`alias`、`nodePaths` 或自定义 `external`。
- 不采用及原因：不强行统一高度定制的 `omnimux`（含发行渠道 staging）与 `omnimux-clip`（含 OpenReel Tailwind/PostCSS），避免放大跨平台回归面。
- 反面样本或已知限制：既有门禁 `verify-host-kit-bundles.mjs` 会静态扫描各插件构建脚本中是否显式调用 `writePluginHostKitBundle`，因此共享助手不吞掉该调用，仍由各插件构建脚本显式触发。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（基于现状最小改动：不拆分 `local-api.ts`、保留重复 `build-client.mjs` 与 44 个历史脚本） | 零重构风险 | 1432 行单文件持续膨胀、8 份构建脚本漂移、44 个失效脚本误导排障 | 新增路由或调整公共 external 仍需多处同步修改 | 放弃 |
| 方案 B（推荐方案：无环拆分为 8 子模块 + 薄门面、抽离 `client-bundle.mjs` 助手并清理 44 个零外部引用历史脚本） | 职责边界清晰、构建模板单一真源、脚本库存显著收敛且保留全部门禁与写闸 | 需一次性核对导出兼容性、无环依赖、`host-kit` 门禁与 44 个脚本的零引用证据 | 若遗漏任一导出或引发循环依赖，`typecheck` 与 `verify:no-cycles` 会立即拦截 | 采用 |
| 方案 C（连同 `omnimux` 与 `omnimux-clip` 一并重写构建管线并删全部 `manual` 脚本） | 表面统一度更高 | 破坏定制打包与仍在使用的巡检脚本 | `windows-build-portability.test.mjs` 或活跃 QA 入口失效 | 放弃 |

### 证伪条件与最小验证

- 推翻条件：若 `omnimux-market` 类型检查/构建/测试、`build:all`、`verify:no-cycles`、`verify:host-kit`、`verify-dsh-declaration-range.mjs`、`verify-governance-registry.test.mjs`、`sync-release-policy.test.mjs` 或 `dev-doctor.sh` 写闸检查出现任一失败，则必须修复或撤回对应拆分。
- 最小实验：完成 A/B/C 三部分改动后，逐项运行上述构建、循环依赖、写闸与隔离夹具测试以及 `prepush-check.mjs`。
- 原创与许可证声明：本任务全部改动为 OmniMux 原创实现，未复制第三方代码、图标或视觉资产。
