# 修复「创作画布 → AI应用」请求已下线内置接口报错与卡片封面丢失

- Issue: #801
- 分支：`fix/fix-ai-apps-dead-builtin-endpoint`
- 基线：`origin/main`

## 背景与根因

1. `ProjectLibraryPage.jsx`（`reloadApps`）在切换到「AI应用」标签页时调用 `builtinApps.js` 的 `fetchBuiltinApps()` 发起 `GET /omnimux-apps/api/apps`，`AppTab.jsx` 在本地缓存未命中时调用 `fetchAppManifest(appId)` 发起 `GET /omnimux-apps/api/apps/:appId`。
2. 当前 `omnimux-client` 仓与安装包均不包含也不发布 `omnimux-apps` 插件（见 `app/config/plugin-tiers.json`、`omnimux-market` 幽灵插件校验清单及 PR #537），全仓无任何后端路由接管 `/omnimux-apps/api/apps*`。因此每次打开「AI应用」页都会稳定返回 404，顶部显示红色报错「官方内置应用暂时读取失败，请刷新后重试。」；此前相关单测和 E2E 对 `fetch` 打了假桩，掩盖了该必现故障。
3. 探索模板打开官方精选应用时，`ExploreTemplatesSection.jsx` 将 `featured-apps-data.js` 中的 manifest 写入 `localStorage['omnimux_apps_manifests']`。该 manifest 的封面图放在 `showcase.items[0].posterUrl`（而用户在画布发布向导 `PublishWizardModalV2.tsx` 发布的图片应用封面在 `showcase.items[0].mediaUrl` 且 `mediaType === 'image'`），但 `appLibrary.js` 中的 `toPublishedAppEntry()` 仅读取 `metadata.coverUrl`，导致这类应用在列表中全部退化为灰底占位图标。

## 研究依据

- `app/config/plugin-tiers.json`：确认 `omnimux-apps` 不在活跃或发布档位中。
- `plugins/plugins/omnimux-market/src/tests/builtin-plugins-alignment.test.ts`：已将 `omnimux-apps` 列入禁止出现的幽灵插件清单。
- PR #537（`specs/remove-dead-apps-more-entry.spec.md`）：已确认 `omnimux-apps` 不在本仓发布，并移除了侧栏死入口。
- `plugins/plugins/omnimux-inspiration/src/explore/templates/ExploreTemplatesSection.jsx` 与 `plugins/plugins/omnimux/src/templates/featured-apps-data.js`：核实写入 `localStorage['omnimux_apps_manifests']` 的 manifest 封面位于 `showcase.items[0].posterUrl`。
- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/publish/PublishWizardModalV2.tsx`：核实用户发布应用时将产物写入 `showcase.items`，其中图片类为 `mediaType: 'image'` + `mediaUrl`，视频/音频类无 `posterUrl` 时不得将音视频 URL 塞入 `<img src>`。
- `ui-demo/fix-ai-apps-dead-builtin-endpoint-demo.html`：修改前后交互对比高保真演示（覆盖亮/暗主题、窄屏视口、卡片菜单打开态与空态）。

## 修复范围（方案 A）

1. **`plugins/plugins/omnimux-workflow/src/client/projects/appLibrary.js`**：
   - 清理文件头中关于 `omnimux-apps` / `GET /omnimux-apps/api/apps` 的过期注释。
   - 新增安全封面解析函数 `resolveAppCoverUrl(manifest)` 并在 `toPublishedAppEntry()` 中复用：
     - 校验 URL 安全性：允许单斜杠相对路径（拒绝 `//` 协议相对 URL）、合法 `http:` / `https:` URL、常见栅格位图 `data:image/(png|jpe?g|gif|webp|avif|bmp);base64,...`；拒绝 `javascript:`、`data:image/svg+xml`、换行注入等不安全值。
     - 优先级：① `metadata.coverUrl`；② `showcase.items` 中首个安全 `posterUrl`；③ `showcase.items` 中首个 `mediaType === 'image'` 的安全 `mediaUrl`；④ 均无安全图片地址时返回空串（保持组件占位图标，不将视频或音频地址传入 `<img>`）。
2. **`plugins/plugins/omnimux-workflow/src/client/projects/ProjectLibraryPage.jsx`**：
   - 移除 `fetchBuiltinApps` 与 `mergeAppEntries` 依赖，去掉 `publishedApps` / `builtinApps` 拆分状态。
   - `reloadApps` 同步读取 `defaultAppStorage()` 与 `listPublishedApps()`，不再发起任何网络请求，也不再触发 `projects.appBuiltinUnavailable` 错误提示。
3. **`plugins/plugins/omnimux-workflow/src/client/projects/AppTab.jsx`（兄弟路径一并修复）**：
   - 移除 `fetchAppManifest` 导入与 `requestedAppIdRef` 异步竞态逻辑。
   - 在 `onAppOpen` 事件与 `useEffect([explicitManifest, appId])` 中，本地缓存未命中时同步清空旧 manifest 回退既有空态，不再请求 `/omnimux-apps/api/apps/:appId`。
4. **`plugins/plugins/omnimux-workflow/src/client/locales.js`**：
   - 成对移除 `zh` 与 `en` 中的 `projects.appBuiltinUnavailable`（保持 `projects.*` 双语键严格对齐）。
5. **移除退役死模块**：
   - 删除 `plugins/plugins/omnimux-workflow/src/client/projects/builtinApps.js` 与 `plugins/plugins/omnimux-workflow/src/client/projects/builtinApps.test.mjs`。

## 验收标准

1. 打开「创作画布 → AI应用」或切换打开 `AppTab`（含本地缓存缺失场景）时，发起 `0` 次 `/omnimux-apps/api/apps*` 请求，本地存储正常时绝不渲染 `[role="alert"]` 或「官方内置应用暂时读取失败」提示。
2. `localStorage['omnimux_apps_manifests']` 中仅在 `showcase.items[0].posterUrl` 携带封面的应用（如从探索模板打开的精选应用）与仅在 `showcase.items[0].mediaUrl` 携带图片的已发布图片应用，在卡片上均正常渲染 `<img>` 封面；音视频应用无 `posterUrl` 时保持占位图标，不安全的 URL 协议被安全过滤。
3. `omnimux-workflow` 的 typecheck、全量单测与 E2E、全仓插件构建、`bundle.lock.json`、`workspace-check`、静态门禁及工作树浏览器真实渲染验证全部通过。

## 假设

`omnimux-apps` 插件已不在 `omnimux-client` 仓内发布，当前「AI应用」列表的真实数据源唯一为浏览器 `localStorage['omnimux_apps_manifests']`（由画布发布向导和探索模板卡片写入）；移除死接口 `/omnimux-apps/api/apps*` 的客户端请求并在 `toPublishedAppEntry()` 中补齐 `showcase.items` 的安全封面回退后，不会影响其他插件或画布现有功能，且保留 `projects.appBuiltinBadge` 供已有的卡片组件属性契约继续工作。

## 证伪方式

1. 保留新增属性测试与浏览器验证用例，仅撤回 `ProjectLibraryPage.jsx` 与 `AppTab.jsx` 中移除 `fetchBuiltinApps` / `fetchAppManifest` 的修复并重新触发 `reloadApps` 与 `AppTab` 挂载，测试将因捕获到对 `/omnimux-apps/api/apps` 的网络请求或页面渲染出「官方内置应用暂时读取失败」而失败；恢复修复后全部通过。
2. 保留 `appLibrary.test.mjs` 与 `projectLibraryPage.apps.test.mjs` 中的封面回退断言，仅撤回 `appLibrary.js` 中 `resolveAppCoverUrl` 的 `showcase.items` 回退改回 `textOf(metadata.coverUrl)`，断言将因 `coverUrl === ''` 与卡片仍渲染占位图标而失败；恢复修复后全部通过。

## 回归验证

### 停止请求已下线的 omnimux-apps 内置应用接口

- 输入范围：在 `fetch` 不可用、返回 404 或严格拦截任何 `/omnimux-apps/` 请求的环境中，打开「项目 → AI应用」页（0 条或 N 条本地应用）及在 `AppTab` 中打开或切换至未缓存 `appId`。
- 性质：列表加载与 `AppTab` 缓存缺失均发起 0 次 `/omnimux-apps/api/apps*` 请求，本地存储正常时不显示 `[role="alert"]` 或「官方内置应用暂时读取失败」，未缓存 `AppTab` 立即清空旧 manifest 回到 `.omx-apptab-empty`。
- 属性用例：`plugins/plugins/omnimux-workflow/src/client/projects/projectLibraryPage.apps.test.mjs`
- 撤回后失败：仅撤回 `ProjectLibraryPage.jsx`、`AppTab.jsx` 与 `builtinApps.js` 的改动并运行 `node --import ./test-setup.mjs --test src/client/projects/projectLibraryPage.apps.test.mjs src/client/projects/appTab.test.mjs tests/ai-app-library.e2e.test.mjs`，5 项业务断言失败（`projectLibraryPage.apps.test.mjs` 报错 `切换到「AI应用」不得请求已下线的 /omnimux-apps/api/apps: 1 !== 0`；`appTab.test.mjs` 报错源码仍含 `builtinApps`；`ai-app-library.e2e.test.mjs` 报错 `切换到 AI应用 不得发起任何网络请求: 1 !== 0` 及 `成功路径不得报错` / `空态不得冒充错误`）。
- 恢复后通过：恢复修复并移除 `builtinApps.js` 后同一命令全部 32 项测试通过，退出码为 0。

### 卡片封面按安全优先级回退 showcase.items

- 输入范围：包含 `metadata.coverUrl`、`showcase.items[0].posterUrl`、仅 `mediaType: 'image'` 的 `showcase.items[0].mediaUrl`、缺 `posterUrl` 的 `video`/`audio` 条目、相对路径、栅格位图 `data:image/*;base64,...` 以及不安全 URL（`javascript:`、`//`、`data:image/svg+xml`、`ftp:`、含换行符）。
- 性质：`resolveAppCoverUrl` 与 `toPublishedAppEntry` 仅接受安全图片地址，并严格按 `metadata.coverUrl > showcase.items[].posterUrl > image mediaUrl` 解析；音视频缺 `posterUrl` 时返回空串，UI 仅在解析出有效封面时渲染 `<img>`。
- 属性用例：`plugins/plugins/omnimux-workflow/src/client/projects/appLibrary.test.mjs`
- 撤回后失败：仅将 `appLibrary.js` 中 `toPublishedAppEntry` 的 `coverUrl` 撤回为 `textOf(metadata.coverUrl)` 并运行 `node --import ./test-setup.mjs --test src/client/projects/appLibrary.test.mjs src/client/projects/projectLibraryPage.apps.test.mjs`，3 项断言失败（`appLibrary.test.mjs` 期望 `'https://files.example.test/poster.webp'` 与 `'https://files.example.test/output.png'` 实际返回 `''`；`projectLibraryPage.apps.test.mjs` 期望卡片 `<img>` `src` 为 `'https://files.example.test/3d-cover.webp'` 实际为 `undefined`）。
- 恢复后通过：恢复 `coverUrl: resolveAppCoverUrl(row)` 后同一命令全部 51 项测试通过，退出码为 0。

## 旧标准变更

因本仓已不再包含也不发布 `omnimux-apps` 插件，按已确认方案 A 移除客户端对已下线接口 `GET /omnimux-apps/api/apps*` 的请求与退役模块 `builtinApps.js`，并在所有测试环境中改为严格禁止对 `/omnimux-apps/api/apps*` 发起请求。以下既有用例随退役模块或旧接口断言同步移除或改写：

- `plugins/plugins/omnimux-workflow/src/client/projects/builtinApps.test.mjs` :: `builtinCoverUrl：封面取值优先级`
  - 原断言：校验退役模块 `builtinApps.js` 中 `builtinCoverUrl` 封面取值优先级套件。
  - 必须改的理由：`builtinApps.js` 与测试随 `omnimux-apps` 死接口一并退役，封面优先级逻辑迁入 `appLibrary.js`。
  - 新期望与证据：由 `appLibrary.test.mjs` 的 `resolveAppCoverUrl 与 toPublishedAppEntry 封面解析` 覆盖并通过。
- `plugins/plugins/omnimux-workflow/src/client/projects/builtinApps.test.mjs` :: `mapBuiltinAppEntry：内置 manifest → 卡片条目`
  - 原断言：校验退役模块 `builtinApps.js` 中 `mapBuiltinAppEntry` 套件。
  - 必须改的理由：`builtinApps.js` 已退役删除。
  - 新期望与证据：由 `appLibrary.test.mjs` 中 `toPublishedAppEntry` 套件覆盖并通过。
- `plugins/plugins/omnimux-workflow/src/client/projects/builtinApps.test.mjs` :: `mergeAppEntries：用户已发布 + 官方内置合并`
  - 原断言：校验退役模块 `builtinApps.js` 中 `mergeAppEntries` 合并套件。
  - 必须改的理由：方案 A 移除第二数据源合并逻辑。
  - 新期望与证据：`appLibrary.test.mjs` 覆盖单源已发布清单读取与去重语义。
- `plugins/plugins/omnimux-workflow/src/client/projects/builtinApps.test.mjs` :: `fetchBuiltinApps：读不到 ≠ 没有`
  - 原断言：校验退役模块 `builtinApps.js` 中 `fetchBuiltinApps` 请求套件。
  - 必须改的理由：`fetchBuiltinApps` 随死接口一并退役。
  - 新期望与证据：`projectLibraryPage.apps.test.mjs` 验证零网络请求且不报内置清单错误。
- `plugins/plugins/omnimux-workflow/src/client/projects/builtinApps.test.mjs` :: `fetchAppManifest：内置应用标签页的 manifest 解析`
  - 原断言：校验退役模块 `builtinApps.js` 中 `fetchAppManifest` 单项解析套件。
  - 必须改的理由：`AppTab.jsx` 不再请求已下线的 `/omnimux-apps/api/apps/:appId`。
  - 新期望与证据：`appTab.test.mjs` 与 `ai-app-library.e2e.test.mjs` 验证缓存缺失同步回退空态与零死接口请求。
- `plugins/plugins/omnimux-workflow/src/client/projects/builtinApps.test.mjs` :: `metadata.coverUrl 优先于 showcase 首条 posterUrl`
  - 原断言：校验退役模块 `builtinApps.js` 中 `builtinCoverUrl` 对 `metadata.coverUrl` 优先逻辑。
  - 必须改的理由：`builtinApps.js` 随 `omnimux-apps` 客户端请求一并退役；等效封面优先级逻辑已迁入并强化到 `appLibrary.js` 的 `resolveAppCoverUrl`。
  - 新期望与证据：由 `appLibrary.test.mjs` 中 `resolveAppCoverUrl` 与 `toPublishedAppEntry` 新增用例覆盖，测试通过。
- `plugins/plugins/omnimux-workflow/src/client/projects/builtinApps.test.mjs` :: `缺 metadata.coverUrl 时回落到 showcase 首条 posterUrl`
  - 原断言：校验 `builtinCoverUrl` 对 `showcase.items[0].posterUrl` 回落。
  - 必须改的理由：`builtinApps.js` 已退役删除。
  - 新期望与证据：由 `appLibrary.test.mjs` 中 `resolveAppCoverUrl` 覆盖，测试通过。
- `plugins/plugins/omnimux-workflow/src/client/projects/builtinApps.test.mjs` :: `两者都没有 / 非对象输入时给空串，不抛异常`
  - 原断言：校验 `builtinCoverUrl` 在缺字段/非对象输入下返回空串。
  - 必须改的理由：`builtinApps.js` 已退役删除。
  - 新期望与证据：由 `appLibrary.test.mjs` 中 `resolveAppCoverUrl` 覆盖，测试通过。
- `plugins/plugins/omnimux-workflow/src/client/projects/builtinApps.test.mjs` :: `输出与已发布条目同构，并标记 isBuiltin`
  - 原断言：校验 `mapBuiltinAppEntry` 输出卡片条目结构与 `isBuiltin: true`。
  - 必须改的理由：不再从 `/omnimux-apps/api/apps` 拉取内置条目。
  - 新期望与证据：`toPublishedAppEntry` 正常映射 `localStorage` manifest 并覆盖封面回退，`appLibrary.test.mjs` 通过。
- `plugins/plugins/omnimux-workflow/src/client/projects/builtinApps.test.mjs` :: `缺 appId 返回 null，不伪造条目`
  - 原断言：校验 `mapBuiltinAppEntry` 缺 `appId` 返回 `null`。
  - 必须改的理由：`builtinApps.js` 已退役删除。
  - 新期望与证据：`appLibrary.test.mjs` 已有 `toPublishedAppEntry({}, '') === null` 覆盖并继续通过。
- `plugins/plugins/omnimux-workflow/src/client/projects/builtinApps.test.mjs` :: `缺封面时用 showcase posterUrl 兜底，而不是留空丢图`
  - 原断言：校验 `mapBuiltinAppEntry` 使用 `posterUrl` 兜底。
  - 必须改的理由：`builtinApps.js` 已退役删除，封面兜底已并入 `toPublishedAppEntry`。
  - 新期望与证据：`appLibrary.test.mjs` 与 `projectLibraryPage.apps.test.mjs` 验证 `toPublishedAppEntry` 渲染封面图，测试通过。
- `plugins/plugins/omnimux-workflow/src/client/projects/builtinApps.test.mjs` :: `用户条目在前、内置在后，且顺序各自稳定`
  - 原断言：校验 `mergeAppEntries` 合并顺序。
  - 必须改的理由：方案 A 移除第二数据源合并逻辑，列表仅展示本地已发布清单。
  - 新期望与证据：`listPublishedApps` 按 `createdAt` 倒序稳定排列，`appLibrary.test.mjs` 通过。
- `plugins/plugins/omnimux-workflow/src/client/projects/builtinApps.test.mjs` :: `同一个 appId 只保留用户版本（覆盖发布的内置应用按用户应用管理）`
  - 原断言：校验 `mergeAppEntries` 同 `appId` 去重。
  - 必须改的理由：`localStorage` 映射天然按 `appId` 为键唯一存储，不再需要双源合并。
  - 新期望与证据：`appLibrary.test.mjs` 验证单源清单读写与删除，测试通过。
- `plugins/plugins/omnimux-workflow/src/client/projects/builtinApps.test.mjs` :: `非数组输入按空数组处理，不抛异常`
  - 原断言：校验 `mergeAppEntries` 容错。
  - 必须改的理由：`builtinApps.js` 已退役删除。
  - 新期望与证据：`appLibrary.test.mjs` 验证非法输入安全回落，测试通过。
- `plugins/plugins/omnimux-workflow/src/client/projects/builtinApps.test.mjs` :: `空 appId 的内置条目被跳过，不产生无主卡片`
  - 原断言：校验 `mergeAppEntries` 过滤空 `appId`。
  - 必须改的理由：`builtinApps.js` 已退役删除。
  - 新期望与证据：`appLibrary.test.mjs` 验证空 `appId` 被跳过，测试通过。
- `plugins/plugins/omnimux-workflow/src/client/projects/builtinApps.test.mjs` :: `成功响应按映射返回条目，error=false`
  - 原断言：校验 `fetchBuiltinApps` 请求 `/omnimux-apps/api/apps`。
  - 必须改的理由：客户端已彻底移除 `/omnimux-apps/api/apps` 请求。
  - 新期望与证据：`projectLibraryPage.apps.test.mjs` 验证打开「AI应用」时发出 0 次网络请求，测试通过。
- `plugins/plugins/omnimux-workflow/src/client/projects/builtinApps.test.mjs` :: `非 2xx 响应判为错误，不把失败伪装成空清单`
  - 原断言：校验 `fetchBuiltinApps` 在 HTTP 非 2xx 时返回 `error: true`。
  - 必须改的理由：`fetchBuiltinApps` 随死接口一并退役。
  - 新期望与证据：`projectLibraryPage.apps.test.mjs` 验证全局 `fetch` 不可用或抛错时不触发任何报错或网络请求，测试通过。
- `plugins/plugins/omnimux-workflow/src/client/projects/builtinApps.test.mjs` :: `网络异常 / 坏 JSON / 坏载荷都是错误，不抛异常`
  - 原断言：校验 `fetchBuiltinApps` 对网络与坏载荷的处理。
  - 必须改的理由：`fetchBuiltinApps` 已退役删除。
  - 新期望与证据：`appLibrary.test.mjs` 与 `projectLibraryPage.apps.test.mjs` 验证本地读取无异常，测试通过。
- `plugins/plugins/omnimux-workflow/src/client/projects/builtinApps.test.mjs` :: `没有 fetch 可用时也报错误而不是静默空`
  - 原断言：校验 `fetchBuiltinApps` 在无 `globalThis.fetch` 时返回 `error: true`。
  - 必须改的理由：`fetchBuiltinApps` 已退役删除。
  - 新期望与证据：`projectLibraryPage.apps.test.mjs` 验证列表加载完全不依赖 `fetch`，测试通过。
- `plugins/plugins/omnimux-workflow/src/client/projects/builtinApps.test.mjs` :: `按 appId 请求单项接口并返回 manifest`
  - 原断言：校验 `fetchAppManifest` 请求 `/omnimux-apps/api/apps/:appId`。
  - 必须改的理由：`AppTab.jsx` 不再请求已下线的 `/omnimux-apps/api/apps/:appId`。
  - 新期望与证据：`appTab.test.mjs` 与 `ai-app-library.e2e.test.mjs` 验证缓存未命中时立即回退空态且 0 网络请求，测试通过。
- `plugins/plugins/omnimux-workflow/src/client/projects/builtinApps.test.mjs` :: `404 / 载荷 appId 不一致 / 空 appId 都返回 null`
  - 原断言：校验 `fetchAppManifest` 失败分支返回 `null`。
  - 必须改的理由：`fetchAppManifest` 已退役删除。
  - 新期望与证据：`ai-app-library.e2e.test.mjs` 验证 `AppTab` 切到未缓存 `appId` 时 0 网络请求并回到空态，测试通过。
- `plugins/plugins/omnimux-workflow/src/client/projects/builtinApps.test.mjs` :: `接口异常返回 null，不抛异常`
  - 原断言：校验 `fetchAppManifest` 网络异常时返回 `null`。
  - 必须改的理由：`fetchAppManifest` 已退役删除。
  - 新期望与证据：`ai-app-library.e2e.test.mjs` 验证 `AppTab` 同步缓存解析无网络请求，测试通过。
- `plugins/plugins/omnimux-workflow/src/client/projects/projectLibraryPage.apps.test.mjs` :: `只有内置应用时不出空态：内置应用全部渲染成卡片`
  - 原断言：打桩 `/omnimux-apps/api/apps` 并断言必须发起内置接口请求且渲染内置卡片。
  - 必须改的理由：方案 A 移除死接口 `/omnimux-apps/api/apps` 请求，不再由客户端向不存在的接口拉取内置清单。
  - 新期望与证据：替换为不请求任何网络接口、无报错且仅由本地清单渲染（或显示真实空态）及 `showcase` 封面渲染的回归用例，测试通过。
- `plugins/plugins/omnimux-workflow/src/client/projects/projectLibraryPage.apps.test.mjs` :: `内置卡片带「官方」标识且没有「更多」菜单；点它仍能打开 app_<appId> 标签页`
  - 原断言：依赖 `/omnimux-apps/api/apps` 响应内置条目以测试「官方」标识卡片。
  - 必须改的理由：接口 `/omnimux-apps/api/apps` 已移除。
  - 新期望与证据：移除该过期打桩测试，已发布应用打开 `app_<appId>` 标签页与无死接口请求的契约由回归用例覆盖并通过。
- `plugins/plugins/omnimux-workflow/src/client/projects/projectLibraryPage.apps.test.mjs` :: `用户已发布应用与内置应用合并：用户在前、同 appId 只留用户版且仍可删除`
  - 原断言：依赖 `/omnimux-apps/api/apps` 与本地存储双源合并渲染。
  - 必须改的理由：方案 A 去除内置清单接口请求与双源合并。
  - 新期望与证据：由本地清单排序与删除用例继续覆盖并通过。
- `plugins/plugins/omnimux-workflow/src/client/projects/projectLibraryPage.apps.test.mjs` :: `内置清单接口失败：给出真实错误提示，用户已发布应用照常显示`
  - 原断言：打桩 `fetch` 抛出异常后断言页面必须出现 `官方内置应用暂时读取失败`。
  - 必须改的理由：这正是本次要根治的必现报错根源（不再请求已下线的 `omnimux-apps` 接口）。
  - 新期望与证据：新增回归断言全局 `fetch` 抛错/404 时发起 0 次请求且页面不得出现 `[role="alert"]` 或 `官方内置应用暂时读取失败`，测试通过。
- `plugins/plugins/omnimux-workflow/src/client/projects/projectLibraryPage.apps.test.mjs` :: `内置清单非 2xx 也是错误：不渲染任何内置卡片`
  - 原断言：打桩 `/omnimux-apps/api/apps` 返回 500 后断言显示 `官方内置应用暂时读取失败`。
  - 必须改的理由：同上，方案 A 已移除对 `/omnimux-apps/api/apps` 的请求及 `appBuiltinUnavailable` 错误提示。
  - 新期望与证据：替换为验证 0 网络请求、无报错横幅与本地空态渲染的回归用例，测试通过。
- `plugins/plugins/omnimux-workflow/src/client/projects/appTab.test.mjs` :: `AppTab.jsx: 本地缓存缺失时按 appId 走只读接口解析内置应用 manifest（Issue #3876）`
  - 原断言：正则断言 `AppTab.jsx` 必须导入 `builtinApps.js` 的 `fetchAppManifest` 并在缓存未命中时发起请求。
  - 必须改的理由：兄弟路径 `AppTab.jsx` 同样不得再请求已下线的 `/omnimux-apps/api/apps/:appId`。
  - 新期望与证据：改为断言 `AppTab.jsx` 不导入 `builtinApps.js`、不请求 `/omnimux-apps/api/apps`，并在缓存缺失时清空旧 manifest，测试通过。
- `plugins/plugins/omnimux-workflow/tests/ai-app-library.e2e.test.mjs` :: `旅程 1→7：一次会话走完分类切换、空态、网格、过滤、开标签页、菜单、删除与编辑`
  - 原断言：`createDomEnv` 默认 `fetch` 桩允许请求 `/omnimux-apps/api/apps`。
  - 必须改的理由：将 `createDomEnv` 默认 `fetch` 桩收紧为禁止任何未授权请求（遇到任何 `fetch` 直接 `assert.fail`），从而在全旅程端到端断言零死接口调用。
  - 新期望与证据：Journeys 1–7 在严格零网络请求守卫下全部通过。
- `plugins/plugins/omnimux-workflow/tests/ai-app-library.e2e.test.mjs` :: `旅程 2 负向：清单损坏时回落真实空态，存储不可用时才是真实错误`
  - 原断言：`createDomEnv` 默认 `fetch` 桩允许请求 `/omnimux-apps/api/apps`。
  - 必须改的理由：同上，收紧 `createDomEnv` 共享夹具为默认禁止任何 `fetch` 请求。
  - 新期望与证据：在零网络请求守卫下负向用例全部通过。
- `plugins/plugins/omnimux-workflow/tests/ai-app-library.e2e.test.mjs` :: `旅程 3b：原生 surface 下标签页按 tab.meta 认领应用，chip 自改名，删除后按宿主 id 关闭`
  - 原断言：`createDomEnv` 默认 `fetch` 桩允许请求 `/omnimux-apps/api/apps`。
  - 必须改的理由：同上，收紧 `createDomEnv` 共享夹具为默认禁止任何 `fetch` 请求。
  - 新期望与证据：在零网络请求守卫下 `AppTab` 旅程全部通过。
- `plugins/plugins/omnimux-workflow/tests/ai-app-library.e2e.test.mjs` :: `旅程 3c：标签页已挂载时，打开另一个应用会切过去；自有面板布局不被别的应用抢走`
  - 原断言：`createDomEnv` 默认 `fetch` 桩允许请求 `/omnimux-apps/api/apps`。
  - 必须改的理由：同上，收紧 `createDomEnv` 共享夹具为默认禁止任何 `fetch` 请求。
  - 新期望与证据：在零网络请求守卫下切换标签页用例全部通过。
- `plugins/plugins/omnimux-workflow/tests/ai-app-library.e2e.test.mjs` :: `旅程 8：内置应用与用户应用合并展示，内置卡片无删除入口且标签页按 appId 解析（Issue #3876）`
  - 原断言：打桩 `/omnimux-apps/api/apps` 与 `/omnimux-apps/api/apps/:appId` 验证双源合并与异步解析。
  - 必须改的理由：方案 A 移除死接口请求与双源合并。
  - 新期望与证据：替换为「旅程 8」回归用例，端到端验证 0 请求、无报错横幅、`showcase.items[0].posterUrl` 封面真实渲染进 `<img>` 以及 `AppTab` 缓存缺失回退空态，测试通过。
- `plugins/plugins/omnimux-workflow/tests/ai-app-library.e2e.test.mjs` :: `旅程 9：内置应用解析失败/慢响应时不得伪造内容，也不得被旧响应覆盖（Issue #3876）`
  - 原断言：通过打桩 `/omnimux-apps/api/apps/:appId` 慢响应测试异步竞争守卫。
  - 必须改的理由：`AppTab.jsx` 不再请求 `/omnimux-apps/api/apps/:appId`，缓存缺失时同步收敛到空态，不存在异步慢响应覆盖问题。
  - 新期望与证据：同步缓存缺失清空旧 manifest 行为已并入「旅程 8」并在严格 0 fetch 守卫下通过。
