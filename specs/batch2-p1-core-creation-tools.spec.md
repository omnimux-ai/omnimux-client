# Batch 2 — P1 核心创作工具异步任务统一与素材持久化

关联工单：#1306
级别：L2-Light

## 目标与范围

收口跨插件排查中定位的 P1 核心创作工具异步交互、自愈与持久化问题（严格限定在 `omnimux-clip`、`omnimux-tiktok-selection`、`omnimux-assets`、`omnimux-products`、`omnimux` 的 `ProductCreateLinkModal` 及 `omnimux-workflow` 导演台范围内，不改动桌面壳 `app/` 打包链路，不破坏既有公共 Agent 工具 schema）：

1. **剪辑插件导出队列、后台任务与抠像持久化（`omnimux-clip`）**
   - **画布模式导出队列与取消/重试**：放开画布模式下的 `onAddToQueue` 与队列入口（将 `ExportQueueButton` 移入右侧工具栏区，保留 `canvas-toolbar-mode.test.js` 的左/中隐藏契约）；扩展 `ExportJob` 支持 `delivery: "canvas"` 与绑定元数据，`uploadToken` 严格仅存内存 Map 禁止写入 IDB；在 `export-queue-runner.ts` 支持隔离渲染到临时 `BrowserOutputSink` 后带 `AbortController` 上传，取消时同步中止编码与调用宿主取消路由（妥善处理 `fileSaved === true` 竞态）；重试时重新向宿主申请 `reserveCanvasExport`，并补充可选 `POST /omnimux-clip/api/exports/:exportJobId/retry-canvas` 路由以复用已落盘文件仅重试画布提交；在 `syncDirectExport`、`ExportProgressOverlay` 与 `EditorExportControl` 补齐取消与失败重试入口。
   - **抠像非阻塞与自定义背景图持久化**：移除 `BackgroundRemovalSection.tsx` 对阻塞全屏 `useProcessingStore` 遮罩及假 `setTimeout` 的依赖，改接 `backgroundTasks.track` 与真实进度回调并显式暴露初始化错误；将 `backgroundRemoval` 设置（含 `backgroundImageMediaId` / 同源 `backgroundImageUrl`）持久化到 `clip.metadata.backgroundRemoval`，通过 `PUT /omnimux-clip/api/projects/:id/media/:mediaId/bytes` 写入受管媒体库并在 `project.mediaLibrary.items` 登记以防 GC 误删；背景图上传严格执行魔数光栅 MIME 校验（拒绝 SVG/HTML 返回 `415`）与更严体积上限（`413`）；`GET /projects/:id/media/:mediaId/bytes` 补齐 `Content-Security-Policy: sandbox; default-src 'none'` 与 `Cross-Origin-Resource-Policy: same-origin`；`BackgroundRemovalEngine` 改为按 clip 独立缓存并在更换时释放旧 `ImageBitmap`。
   - **检查器/配方/混音长任务接入与切换保护**：将 `AudioMixer` 分轨导出、`LoudnessPanel`、`BusStrip`、`AutoEditPanel`、`WorkspaceRecipesPanel`、`ClipExportRecipeDialog`、`StabilizationSection`、`AutoCutSilenceSection`、`AutoReframeSection`、`PlanarTrackingSection`、`AudioTextSyncPanel`、`AudioDuckingSection`、`PrimaryAudioProperties`、`EssentialSoundSection`、`RepairSection`、`NoiseReductionSection`、`HighlightExtractorPanel`、`BehindSubjectSection`、`MultiCameraPanel`、`CaptionTranslateSection` 接入 `backgroundTasks` / `exportQueue`；统一复用 `{ projectId, actionExecutor, mounted }` 守护，避免卸载或切换工程后回写污染其他工程。
   - **重链弹窗按行锁**：`CanvasRelinkDialog.tsx` 由单一标量 `busyKey` 改为按行 `Set` 并发锁（同步 `busyKeysRef` 防双击），拆分 `reportAbortRef` 与 `opsAbortRef` 以防单行刷新中止另一行恢复任务，刷新时保留未解决行的错误提示，并保持 `reconcile.test.js` 校验的 4 个 wire action 字面量不变。

2. **TikTok 选品异步任务卡、页签保活、三道门自愈与封面本地化（`omnimux-tiktok-selection`）**
   - **持久化异步任务注册表与单槽位重试**：新增宿主 `jobs.json` 持久化任务台账，为批量/Studio 生成、`enrich_channel`、`sync_omnimux_products` 及定时任务「立即执行」提供 `awaitCompletion: false`（保留 Agent 工具默认 `true` 兼容），补充 `GET /jobs`、`GET /jobs/:id` 与单槽位重试路由；生成阶段预写入 `status: 'generating'` 占位槽位并原子逐槽更新，支持在原位替换重试失败槽位而不耗尽上限；Studio 快捷按钮显式传参不再误读弹窗残余状态；任务状态在 `TiktokSelectionStage.jsx` 顶层轮询并渲染非阻塞任务卡片，不再全局锁死工具栏。启动时对残留 `queued`/`running` 任务与占位槽位自动收敛为可重试失败态。
   - **内部 6 页签保活**：`TiktokSelectionStage.jsx` 改为按需首次挂载后 CSS 隐藏保活（`data-active="false"`），向子面板传 `active` 以关闭弹出菜单并避免未激活页签覆盖脏表单或空转轮询。
   - **三道门孤儿自愈与 `retry_incomplete` 防护**：启动及查询时调用 `reconcileOrphanTasks()` 将不在 `abortControllers` 中的活跃任务收敛为可重试终态，`dispose()` 同步落盘中止状态；在 `executeTask` 关键 await 后与 `catch` 中检查 `controller.signal.aborted` 防止覆盖 `'stopped'`；为 `retryIncomplete` 增加在途冲突拒重入、`awaitCompletion: false`、补齐 G2 通过但缺失 G3 记录的条目及零条目防误标完成保护，并在前端禁用活跃或无待重试项时的按钮。
   - **发现页批量添加 loading**：`DiscoveryPanel.jsx` 增加 `bulkIngesting` 布尔锁与单行 `ingestingIds` 集合，禁用重复点击并在被风控拦截或请求失败时展示可关闭详情提示（含拦截词与重试）。
   - **商品 `coverUrl` 本地化**：新增异步 SSRF 钉住防重定向绕过的封面本地化器（`resolvePublicHost` + `createPinnedLookup` + 逐跳校验 + 字节上限 + 光栅魔数嗅探），落盘至受管 `assetsDir` 并复用现有 `auth: 'required'`、`realpathSync`、`O_NOFOLLOW`、`dev/ino` 校验与沙箱响应头的 `GET /omnimux/tiktok-selection/assets/media/:itemId/cover` 路由，生成管线优先消费本地路径，前端带占位兜底。

3. **素材库、产品库与导演台对齐（`omnimux-assets`、`omnimux-products`、`omnimux`、`omnimux-workflow` Director）**
   - **`omnimux-assets`**：
     - `RecipeBatchModal` 本身无本地文件上传（无 `createObjectURL`），改为通过既有 `GET /omnimux-clip/api/recipe-batches?recipeAssetId=<id>` 在重新打开或刷新后恢复/查看最新批次队列（并记住草稿选择）。
     - `AssetHubPanel` 修复 `products` 页签主按钮误打开本地素材上传的问题，改为跳转产品创建流；为 `assets` 页签上传增加并发锁、路径去重、工具栏 loading 与乐观 pending 占位卡（拦截点击附加）。
     - 云端保存到本地增加每条目 `AbortController` 取消与字节进度传递（宿主挂载 `req/res` 中止信号并流式计字节）；云端「添加到对话」新增本地物化入口，下载校验后写入受管目录并返回持久本地路径与预览，不再把会过期的远端签名链接塞进对话。
     - `AssetDetail` 修复保存失败仍强行关闭弹窗的问题：`executeMutation` 返回 `Promise<boolean>`，仅成功时关闭弹窗，失败时保留弹窗并在正文显示 `role="alert"` 错误提示。
   - **`omnimux-products` 与 `omnimux` `ProductCreateLinkModal`**：
     - 在宿主层新增受管拷贝与暂存服务（复用 `media-fs.js` 原子排他写入、`O_RDONLY|O_NOFOLLOW` 源校验、魔数校验、体积上限与剩余空间检查，并补齐 `/pick` 选择凭证登记与 `takeSelectedFiles` 校验），选取/拖拽本地文件后立即拷贝进 `mediaDir` 并注册 `draft-media/:id` 以立刻显示缩略图；删除产品时仅清理 `mediaDir` 内受管副本。
     - 链接导入改为非阻塞后台任务：`library.js` 扩展 `status: 'active' | 'importing' | 'import_failed'` 与 `import_error`/`import_started_at`，新增 `POST /omnimux/products/import-jobs`（HTTP 202 立即建占位产品并由宿主 `activeImports` 驱动）与 `POST /omnimux/products/:id/retry-import`，并在读取时自愈失联 `'importing'` 条目；`ProductCreateLinkModal` 提交后立刻关闭并交回占位卡，选择器与列表展示导入中态与失败重试/删除入口。
   - **`omnimux-workflow` Director**：
     - 白膜视频导出、截图、全景 AI 生成与场景站位分析在触发时立即通过 `applyCanvasInputMutation` 在画布创建下游任务节点（`director_clay_video`、`director_screenshot`、`director_panorama`、`director_scene_layout`）并登记 `registerDerivedTask`，成功后原位结算为就绪节点，失败时保留可重试错误节点而不删除占位卡。
     - 修复 `props.assets` 陈旧与重开漏更新：`services.ts` 独立追踪 `lastAssets` 而非与原地变更的 `active.props` 比较；`DirectorPanel.tsx` 在重开、`recoverPanoramaTasks` 完成后及各资产写入适配后重新拉取资产与 `imageNodes`（纳入 3D 模型、同步更新 `props.revision`）并以新对象调用 `mount.current?.update(nextProps)`。

## 研究与对标依据

- **本仓基准 `canvas-spatial-interaction`（MiniMax Design `4.0.16`）与前序 PR #1249 / Batch 1**：派生创作动作立即落点展示执行态，不锁定源工具栏/主界面，失败原位重试。
- **本仓基准 `code-style-and-error-handling`（`glanderness/BeefTV`，commit `e13263c948fbbada3724442fc2c9ee6aaea6cfa2`）**：复用现有 Store、HTTP 分层、受管 Vault/media-fs 与 `backgroundTasks` 注册中心，不另起并行框架。
- **本仓基准 `testing-and-ci-checks`（`glanderness/BeefTV`，commit `ff18f0d0afaa225ea13b25c4f04880f7b7124cdd`）**：为新增异步状态流、取消/重试、切工程隔离、孤儿自愈与安全拒绝分支补充自动化回归。
- **安全契约 `plugins/docs/contracts/plugin-security-boundaries.md`**：鉴权 fail-closed、逐段 `lstat`/`O_NOFOLLOW` 拒软链、魔数嗅探拒 SVG/HTML、SSRF 逐跳钉住、沙箱 CSP/CORP 响应头与上传体积上限。

## 假设

1. `omnimux-clip` 的 `exportJobs` 账本与 `backgroundTasks` 注册中心可直接承载画布模式导出队列与后台检查器/配方/混音任务，无需变更 `clip_*` 工具 schema。
2. `omnimux-tiktok-selection` 既有 `assets/media/:itemId/:slotId` 安全流式管线可直接扩展支持 `cover` 槽位。
3. `omnimux-workflow` 的 `director -> material` 连线与 `DirectorPanel.tsx` 中的 `applyCanvasInputMutation` 已满足前置任务节点落点需求；若与并行工作冲突，仅最小化接触 `MaterialNode/index.tsx` 分发表或先在 `DirectorPanel.tsx` 承担失联自愈。
4. `omnimux-assets` 的云端条目若允许 `share` 但不允许 `save`，本地物化缓存需独立于用户收藏资产目录并保留 `voice-preview-only` 拒止规则。

## 证伪方式

- **`omnimux-clip`**：画布模式导出队列必须能在不丢 `uploadToken` 隔离前提下入队、取消与重提；抠像不再渲染阻塞全屏遮罩且刷新后保留受管背景图；切工程/卸载后进行中的分析不得回写新工程；`CanvasRelinkDialog` 并发操作两行互不锁死也不互相取消。
- **`omnimux-tiktok-selection`**：批量生成/渠道补齐/同步产品库/立即执行返回后工具栏可用且刷新后孤儿任务自动收敛；切页签不丢失筛选与草稿；三道门中止不被误覆写为完成、`retry_incomplete` 拒并发重入；批量添加防双击且展示风控拦截详情；封面图走本地受管路由且拦截 SSRF/非光栅 MIME。
- **`omnimux-assets` / `omnimux-products` / Director**：`RecipeBatchModal` 重开可恢复进行中批次；`AssetHubPanel` 的 `products` 按钮进入产品创建且上传显示占位卡；`AssetDetail` 保存失败保持打开并展示错误；产品本地文件立即拷贝并出现缩略图、链接导入不阻塞弹窗关闭；导演台 4 类动作立即建点且重开后 `props.assets` 含最新资产与 3D 模型。

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：contract
- 决策边界：在零破坏既有 18 个剪辑工具、18 个 TikTok 选品工具与产品工具 schema 的前提下，扩展 `omnimux-workflow` 导演台 `DirectorAdapters` 契约并统一剪辑、选品、素材库、产品库与导演台 5 大模块的异步任务卡、取消/重试、切工程/页签保活与受管本地媒体持久化；安全边界严格满足 `plugins/docs/contracts/plugin-security-boundaries.md`。

### 对标 1：glanderness/BeefTV（分层职责与错误处理）

- 来源：glanderness/BeefTV
- 固定版本：e13263c948fbbada3724442fc2c9ee6aaea6cfa2
- 证据引用：https://github.com/glanderness/BeefTV/blob/e13263c948fbbada3724442fc2c9ee6aaea6cfa2/AGENTS.md
- 证据等级：source-read
- 许可证核验：仅参考公开工程规范中的分层与错误处理原则，未复制任何代码或资产
- 借鉴点：页面触发层、异步任务登记与持久化 Store 严格分层，新增 `project-task-guard.ts`、`async-jobs.js`、`cover-localizer.js`、`local-media-ingest.js` 与 `directorTaskActivity.ts` 复用既有相邻模块接口
- 不采用及原因：不另起一套全局跨插件任务中心或数据库迁移，避免引入冗余协议与存量数据迁移风险
- 反面样本或已知限制：单纯依赖文档约定无法自动阻断失联任务或切工程回写，须配合运行时守卫与重启对账自愈

### 对标 2：glanderness/BeefTV（请求异常与取消分支测试）

- 来源：glanderness/BeefTV
- 固定版本：ff18f0d0afaa225ea13b25c4f04880f7b7124cdd
- 证据引用：https://github.com/glanderness/BeefTV/blob/ff18f0d0afaa225ea13b25c4f04880f7b7124cdd/web/test/api-request.test.ts
- 证据等级：source-read
- 许可证核验：仅借鉴异步成功/失败/取消/并发分支的测试组织方式，未复制任何代码或资产
- 借鉴点：为取消竞态、失联自愈、重复点击、跨工程隔离与非法上传（`415`/`413`/软链/SSRF）逐项建立自动化断言与撤回验证
- 不采用及原因：不在本仓照搬单一前端请求测试框架，沿用仓内既有 `node --test` 与 JSDOM/esbuild 测试夹具
- 反面样本或已知限制：离线 mock 单测无法替代真实宿主与远端网关链路验收，最终交付仍须明确区分测试层级

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（基于现状最小改动） | 仅补单点 loading 文案与局部 try/catch | 仍存在全屏遮罩阻塞、刷新卡死、`uploadToken` 泄露风险、切页签丢草稿与外链过期 | 宿主重启、切工程、并发双击或 CDN 链接过期时依然失败或串写 | 放弃 |
| 方案 B（复用既有 Store/Registry 补齐异步契约与受管落盘） | 零破坏公共工具 schema，统一任务卡、取消/重试、自愈与受管本地持久化 | 跨 5 个插件协同改动面较广，需同步补齐安全校验、i18n 与回归测试 | 若 `director/contract.ts` 变更未同步 `DirectorPanel` 与 `services.ts`，重开会丢失资产刷新或产生孤儿节点 | 采用 |

### 证伪条件与最小验证

- 推翻条件：若扩展 `DirectorAdapters` 与各插件异步登记后仍出现旧工具 schema 破坏、导出令牌落盘 IDB、中止竞态覆写 `'stopped'` 或非法文件绕过魔数校验，则需回退对应模块设计并改为独立兼容适配器。
- 最小实验：按 `omnimux-clip`、`omnimux-tiktok-selection`、`omnimux-assets`/`omnimux-products`/Director 分模块执行构建、类型检查、单测与 3 组撤回→失败→恢复→通过回归证明，全部通过且 `prepush:check --strict-research` 19/19 绿灯。
- 原创与许可证声明：本批次全部代码均为原创实现，未复制第三方代码、图标或视觉资产。

## 旧标准变更

- `plugins/plugins/omnimux-assets/src/client/add-to-chat.test.js` :: `delivers a managed selection only when the Host authorizes the pinned variant for sharing`
  - 理由：云端「添加到对话」改为调用 `POST /omnimux/assets/cloud/share-local` 完成本地物化并投递持久本地 `previewUrl` 与 `metadata.files`，不再直接向对话透传会过期的远端签名链接。
- `plugins/plugins/omnimux-assets/src/client/add-to-chat.test.js` :: `does not deliver a share authorized after the caller has switched drafts`
  - 理由：同步将授权桩响应切换为 `share-local` 本地物化载荷格式，保持草稿切换防串投断言。
- `plugins/plugins/omnimux-assets/src/client/AssetPreviewModal-media-lifecycle.e2e.test.js` :: `AssetPreviewModal：点击「加入对话」投递一次并调用 onClose 自动关闭预览（Issue #4024）`
  - 理由：预览弹窗「加入对话」改走 `POST /omnimux/assets/cloud/share-local`，同步更新请求断言并新增 `metadata.files.length === 1` 本地文件断言。
- `plugins/plugins/omnimux-assets/src/client/recipe-batch-modal.test.js` :: `renders Step 1 product selection -> submits batch -> polls queue -> opens Clip Studio`
  - 理由：`RecipeBatchModal` 打开时主动查询 `GET /omnimux-clip/api/recipe-batches?recipeAssetId=<id>` 恢复未结束批次，测试桩补充返回 `{ batches: [] }`。
- `plugins/plugins/omnimux-assets/src/client/ux-overhaul-assets.test.js` :: `describe('UX overhaul regression: omnimux-assets')`（`omnimux-products/ui` 桩）
  - 理由：`ProductTab.jsx` 接入链接导入失败重试导出 `retryImportJob`，同步补充内存桩方法。
- `plugins/plugins/omnimux-products/src/tools.test.js` :: `beforeEach` `hero.png` 测试夹具
  - 理由：外部本地文件入库新增光栅魔数校验（伪造扩展名拒绝并返回 `415`），夹具由占位字符串 `'png'` 改为合法 PNG 文件头字节。
- `plugins/plugins/omnimux-products/src/http-routes.test.js` :: `creates, conflicts 409, 404s missing, and deletes via REST verbs`
  - 理由：HTTP `POST`/`PUT` 商品写接口对外部本地文件路径改为强制要求宿主文件选择器授权证明，测试请求补齐 `takeSelectedFiles` 授权桩。
- `plugins/plugins/omnimux-products/src/http-routes.test.js` :: `returns 400 for invalid or unavailable media without creating or changing products`
  - 理由：相对路径仍直接拒绝并返回 `400 media-path-invalid`，不存在的外部路径用例补齐 `takeSelectedFiles` 授权桩以继续验证 `400 media-path-unavailable`。
- `plugins/plugins/omnimux-products/tests/e2e/secondary-page-flow.spec.js` :: `a save that the library refuses leaves the stored record untouched`
  - 理由：HTTP `PUT` 对外部不存在路径同样先执行宿主文件选择器授权校验，补齐 `takeSelectedFiles` 授权桩以继续验证 `400 media-path-unavailable` 且不修改既有商品。

## 回归验证

### 剪辑抠像切换/刷新时未释放其他 clip 缓存的自定义背景图 `ImageBitmap`

- 输入范围：包含多段 clip 的 `BackgroundRemovalEngine`，前一段 clip 已持有缓存的 `ImageBitmap`，调用 `hydrateFromClips` 切换工程或移除该 clip 的 `backgroundRemoval` 设置。
- 性质：`hydrateFromClips` 必须遍历 `settings` 与 `backgroundImages` 的键并集，彻底关闭不再被引用的旧 `ImageBitmap`，避免跨工程残留与显存泄漏。
- 属性用例：`plugins/plugins/omnimux-clip/src/client/batch2-clip-tasks-and-persistence.test.js`
- 撤回后失败：运行 `node --test plugins/plugins/omnimux-clip/src/client/batch2-clip-tasks-and-persistence.test.js`，将 `hydrateFromClips` 改回仅遍历 `[...this.settings.keys()]` 后断言失败（`AssertionError [ERR_ASSERTION]: Expected values to be strictly deep-equal: actual: [ 1, 2 ], expected: [ 1, 2, 3 ]`，退出码 1）。
- 恢复后通过：恢复代码后重跑 `batch2-clip-tasks-and-persistence.test.js` 与 `batch2-media-and-export-security.test.js`，7/7 全部通过，退出码 0。

### TikTok 选品三道门中止竞态把已停止任务覆写为已完成

- 输入范围：处于 `g3_running` 的三道门任务，在 `runG3ForProduct` 返回前收到用户中止信号（`stopTask` 写入 `'stopped'` 并触发 `controller.abort()`）。
- 性质：`executeTask` 在每次异步等待后、入库前及 `catch` 中均须检查 `controller.signal.aborted`，中止任务最终状态必须保持 `'stopped'` 而不得被覆写为 `'completed'` 或 `'failed'`。
- 属性用例：`plugins/plugins/omnimux-tiktok-selection/src/batch2-async-and-cover.test.js`
- 撤回后失败：运行 `node --test plugins/plugins/omnimux-tiktok-selection/src/batch2-async-and-cover.test.js`，移除 `src/three-gate.js` 中 3 处 `controller.signal.aborted` 防护后断言失败（`AssertionError [ERR_ASSERTION]: Expected values to be strictly equal: + 'completed' - 'stopped'`，退出码 1）。
- 恢复后通过：恢复代码后重跑全量 `omnimux-tiktok-selection` 测试，84/84 全部通过，退出码 0。

### 产品库宿主重启后链接导入中条目永久卡在 `importing`

- 输入范围：持久化产品库中存在 `status: 'importing'` 且不在宿主 `activeImports` 集合内的孤儿条目，通过 `GET /omnimux/products/state` 读取。
- 性质：`healOrphanImports` 必须将失联 `'importing'` 条目收敛为 `status: 'import_failed'` 并保留可重试入口。
- 属性用例：`plugins/plugins/omnimux-products/src/batch2-p1-regressions.test.js`
- 撤回后失败：运行 `node --test plugins/plugins/omnimux-products/src/batch2-p1-regressions.test.js`，将 `healOrphanImports` 改为直接返回 `false` 后断言失败（`AssertionError [ERR_ASSERTION]: Expected values to be strictly equal: actual 'importing' !== expected 'import_failed'`，退出码 1）。
- 恢复后通过：恢复代码后重跑该文件，3/3 全部通过，退出码 0。
