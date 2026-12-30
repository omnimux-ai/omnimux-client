# 单页模式：视频剪辑（Clip Studio）与 AI 应用（AI App）同页替换

- 跟踪 Issue: `#1576`（P0，依赖 `#1575` 会话级单实例复用）
- 影响包：`@omnimux/client-shared`、`omnimux-clip`、`omnimux-workflow`、`omnimux`

## 假设

1. 同一会话内，视频剪辑页（`omnimux-clip:studio`）与 AI 应用页（`omnimux-workflow:app`）按固定单页模式复用唯一标签页，并在原地替换当前工程或当前应用，可避免重复打开产生多份独立编辑器/表单实例与后台内存堆积。
2. 剪辑页在单页模式下切换工程（包括外部打开 A → 面板内切到 B → 外部再打开 A 且未带 `requestId`）时，通过覆盖层单调递增版本号（`updateRevision`）区分外部新请求与组件重渲染，既能阻止切回旧工程回弹，又能触发 `leaveEditor`/`syncBeforeRelease` 自动保存后再切换。
3. AI 应用页在单页模式下切换应用（A → B → A）时，运行中的提交/轮询回调按提交时捕获的 `targetAppId` 写回对应应用的持久化任务缓存，且仅在当前仍展示该应用且组件存活时更新界面状态，同时在内存中按 `appId` 保留标量表单草稿（不保留 `Blob` / `ObjectURL`），可防止跨应用状态污染与资源泄漏。

## 证伪方式

- 若单页化后仍能在同一会话打开两个 `omnimux-clip:studio` 或两个 `omnimux-workflow:app` 标签页，假设 1 证伪。
- 若外部打开工程 A → 手动切到工程 B 发生自动回弹到 A，或再从外部打开 A（无 `requestId`）未触发切回与离场自动保存，假设 2 证伪。
- 若在应用 A 提交任务后立即切到应用 B，应用 A 的异步完成回写覆盖了应用 B 的任务列表，或切回 A 时标量表单输入丢失、或切换后残留 `blob:` URL 未释放，假设 3 证伪。

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：contract
- 决策边界：在不修改只读上游子模块 `app/deepseek-harness/` 的前提下，将 `omnimux-clip:studio` 与 `omnimux-workflow:app` 收敛为会话内固定单页原地替换模式，同时向 `@omnimux/client-shared` `createNativeTabOverlayStore()` 增量提供向后兼容的 `getMetaRevision(tabId)`（不改变 `get(tabId)` 返回结构），验收指标为同会话单页副本数 ≤ 1、无 `requestId` 的重复外部切换可自动保存并切换、且跨应用异步任务零串写。

### 对标 1：DSH 上游 `ui-sidebar-right` 原生单页标签契约

- 来源：`app/deepseek-harness/packages/client/ui-sidebar-right`
- 固定版本：基准提交 `18b79d5bdec4`（submodule 现行 pin）
- 证据引用：`app/deepseek-harness/packages/client/ui-sidebar-right/src/client/stores.ts` 与 `service.ts`（`multiple !== true` 单页注册与 `focus(tabId, { reveal })` 复用契约）
- 证据等级：source-read
- 许可证核验：仓内已集成上游子模块，仅通过公开服务接口调用，未复制第三方源码或资产
- 借鉴点：将工具型工作台页签声明为 `single: true` 并通过 `focus` 与覆盖层参数更新完成内容切换，保留单实例生命周期边界。
- 不采用及原因：不修改 `app/deepseek-harness/` 让上游 `openTab` 强行覆写 `navigation.revision`，因为上游子模块保持只读且内置多开文档依赖既有行为。
- 反面样本或已知限制：上游对已打开单页再次 `openTab` 时不会递增 `navigation.revision`，所以插件侧必须靠 `nativeTabOverlayStore` 的单调版本信号区分「重复外部打开 A」与「组件内部重渲染」。

### 对标 2：本仓 `nativeTabOverlayStore` 元数据覆写模型

- 来源：`plugins/packages/client-shared/src/workbench/native-tab-registry.js` 与 `plugins/plugins/omnimux-workflow/src/client/projects/clipMediaReturn.js`
- 固定版本：基准提交 `18b79d5bdec4`
- 证据引用：`native-tab-registry.js` 的 `createNativeTabOverlayStore()`（`get`/`updateTab`/`syncFromNavigation`）与 `OpenReelStudioTab.jsx` 的 `studioRequest.key` 机制
- 证据等级：source-read
- 许可证核验：本仓自研模块（仓库根许可证），原创增量扩展
- 借鉴点：延续覆盖层与宿主不可变布局分离的设计，新增独立 `metaRevisions` 映射与 `getMetaRevision(tabId)`，仅在 `meta` 变更时递增。
- 不采用及原因：不直接往 `get(tabId)` 返回对象塞入新字段 `updateRevision`/`metaRevision`，因为既有单测与调用方对 `get(tabId)` 执行严格结构深比较；也不在标题变更时递增版本号，防止项目重命名触发剪辑器回弹。
- 反面样本或已知限制：若调用方绕过 `updateTab` 或直接修改 `meta` 引用对象，则不会触发 `metaRevision` 递增；本方案要求所有外部切换经过 `openWorkbench` / `updateTab` 或 `syncFromNavigation`。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（基于现状最小改动：仅把 `multiple` 改为 `false`） | 改动行数最少 | 外部重复打开工程 A 且未带 `requestId` 时被 `consumedRequestKey` 吞掉；`AppTab` 切换应用时运行中任务回调直接覆写新应用 `tasks`；纯重命名若混用标题版本会回弹 | 剪辑 A → 手动切 B → 外部再开 A 失败；应用 A 提交未完成切 B 后污染 B 列表 | 放弃 |
| 方案 B（`single: true` + 独立 `getMetaRevision` + `targetAppId` 异步隔离与有界标量草稿缓存） | 不改只读上游且保持 `getTabOverlay()` 兼容；覆盖重复外部打开自动保存、冲突阻塞、异步隔离与 `Blob`/ObjectURL 防泄漏 | 新增 `getMetaRevision` 可选接口与 1 处草稿缓存模块，需同步补单测与 E2E | 若将 `Blob`/`File`/`blob:` 放入草稿缓存仍会滞留内存，故显式过滤并离场立即 `revokeObjectURL` | 采用 |

### 证伪条件与最小验证

- 推翻条件：同会话出现第 2 个 `omnimux-clip:studio` 或 `omnimux-workflow:app`；`getTabOverlay()` 返回结构变化破坏兼容；标题更新误触发剪辑回弹；应用 A 异步完成写错到应用 B 视图；或草稿缓存保留 `blob:`/`Blob`。
- 最小实验：先跑 `native-tab-registry.test.mjs`、`session-isolation.test.js`、`singlePageAppTab.test.mjs` 验证双向约束，再跑 `single-page-studio.e2e.test.js`、`single-page-app.e2e.test.mjs` 与 `test:worktree-web -- workflow` 并留存脱敏证据。
- 原创与许可证声明：原创实现，仅使用仓内既有 `@omnimux/client-shared` 与 DSH 公开扩展点，未复制第三方代码或视觉资产。

## 旧标准变更

本改动按 `#1576` 将视频剪辑页与 AI 应用页从多标签模式调整为会话内固定单页替换模式，对应既有测试断言同步更新如下：

- `plugins/plugins/omnimux-clip/src/client/session-isolation.test.js` :: `Studio registration & OpenReel App source contracts enforce multi-tab isolation and cut global autosave`
  - 原断言：`omnimux-clip:studio` 注册为 `multiple: true` 且携带 `dedupeKey`，不含 `single: true`。
  - 变更理由：`#1576` 将剪辑页转为会话内固定单页替换模式，不再按工程派生多个标签页。
  - 新期望证据：用例名同步更新为 `Studio registration & OpenReel App source contracts enforce single-page studio registration and cut global autosave`，断言 `single: true` 且不含 `multiple: true` 与 `dedupeKey`；同文件新增 `editor-session: single-page A -> manual B -> external A` 用例验证单页切换自动保存与冲突阻塞。
- `plugins/plugins/omnimux-workflow/src/client/projects/appTab.test.mjs` :: `index.js: 源码契约向 native sidebarRightTabs 注册 APP_TAB_ID`
  - 原断言：`single: false`。
  - 变更理由：`#1576` 将 AI 应用页转为会话内固定单页替换模式。
  - 新期望证据：断言 `single: true` 且不含 `dedupeKey`。
- `plugins/plugins/omnimux-workflow/src/client/projects/appTab.test.mjs` :: `AppTab.jsx: 不请求已下线的 omnimux-apps 接口并在缓存缺失时清空旧 manifest（Issue #801）`
  - 原断言：正则匹配 `const cached = readCachedManifest(appId) ... if (cached)`。
  - 变更理由：单页复用后宿主 `params.extra.manifest` 仍可能保留首次建页的旧应用，`AppTab` 改用 `const resolved = readCachedManifest(appId) || readOpenAppManifest(appId)`。
  - 新期望证据：正则匹配 `resolved` 查表路径，并保留缓存缺失回退清空与 `detail?.manifest || readCachedManifest(nextId)` 断言；`singlePageAppTab.test.mjs` 真实挂载验证跨应用不回弹。
- `plugins/plugins/omnimux-workflow/src/client/projects/projectLibraryPage.apps.test.mjs` :: `点卡片打开应用标签页，使用 native APP_TAB_ID 与 meta.appId`
  - 原夹具：`mountPage` 默认预置了一个已打开的 `native-app-tab-1`（`omnimux-workflow:app`），在旧 `multiple: true` 模式下仍会触发 `openTab` 新建第 2 个标签。
  - 变更理由：`#1576` 单页模式下已有打开中的 `omnimux-workflow:app` 时应直接 `focus` 复用而非新建副本。
  - 新期望证据：首次打开用例显式传 `openTabs: []` 验证 `openTab` 调用参数不变，并追加默认已存在 `native-app-tab-1` 时仅触发 `focus('native-app-tab-1')` 的复用断言。
- `plugins/plugins/omnimux-workflow/src/client/better-sidebar-inject.test.mjs` :: `inject 回调注册的标签与全局绑定随注入生命周期释放，而不是等根插件卸载`
  - 原断言：`omnimux-workflow:app` 注册的 `multiple === true`。
  - 变更理由：`#1576` 将 AI 应用页转为会话内固定单页替换模式。
  - 新期望证据：断言 `t.kind === 'omnimux-workflow:app' && t.multiple === false`；新增 `singlePageAppTab.test.mjs` 与 `single-page-app.e2e.test.mjs` 验证跨应用复用、异步隔离与标量草稿缓存。
- `plugins/plugins/omnimux/src/client/workbench/native-dedupe-and-focus.test.js` :: `focuses existing multiple:true tab on matching dedupeKey and opens second tab on different projectId`
  - 原断言：使用真实单页类型名 `omnimux-clip:studio` 模拟通用 `multiple: true` + `dedupeKey` 行为。
  - 变更理由：保持通用 `multiple: true` 去重能力测试不变，避免样例名与真实 `omnimux-clip:studio` 单页语义冲突。
  - 新期望证据：仅将样例类型名改为 `omnimux-test:multi`，全部去重与聚焦断言保持原样并通过。
