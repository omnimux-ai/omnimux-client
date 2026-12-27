# Batch 1 — P0 工作流图片工具统一、直生媒体持久化与灵感库异步自愈

关联工单：#1284
级别：L2-Light

## 目标与范围

一次性收口跨插件排查中定位的三项最高风险 P0 问题（严格限定在 `omnimux-workflow`、`omnimux`、`omnimux-viewer`、`omnimux-inspiration` 四个插件范围内，不改动桌面壳 `app/` 或公共 Agent 工具 schema）：

1. **工作流图片工具对齐统一派生任务规范（`omnimux-workflow`）**
   - 将 `image_rotate`、`image_crop`、`image_grid_split`、`image_annotate` 全部纳入派生任务活跃登记表 `DERIVED_TASK_ORIGINS` 与重载失联自愈 `shouldSelfHealDerivedTaskNode`。
   - 宫格切分先按源节点尺寸占位创建全部下游任务卡片，再异步切片与并发上传，避免先阻塞编码再落节点。
   - 移除源节点工具栏上的并发互斥锁（`rotating` / `rotatingRef` / `splittingRef` / `croppingRef` / `annotatingRef`），源节点工具栏始终可再次触发。
   - 下游图片工具节点支持 `AbortController` 取消（切工作区/删节点时 fail-closed 不回写），并在失败或离线时通过 `handleMediaRetry` / `offlineRecovery` 就地重试（不重复新建节点、不误落入 AI 生成）。

2. **直生媒体与查看器持久化补洞（`omnimux` + `omnimux-viewer`）**
   - `direct-http.js` 默认输出目录从 `os.tmpdir()/omnimux-generations` 迁至 `hubHomeDir()/omnimux/generations`，由 `http-wiring.js` 显式传入。
   - 新增受鉴权保护的参考图持久化路由 `POST /omnimux/api/media/references`（严格光栅 MIME 白名单、15MB 上限、SHA-256 去重原子写盘，异步 `fs/promises`）和受控文件流路由 `GET /omnimux/api/media/file`（严格路径防穿越、逐段 `lstat` 拒软链、Range 支持、沙箱 CSP），并让 `gateway-upload.js` 支持解析 `/omnimux/api/media/file?name=...`。
   - `generation-runner.js` 的 `resultUrl` 优先消费持久化本地地址（`localUrl` → `dest` → `url`），避免上游临时 CDN 链接过期导致历史图失效，同时保留 `remoteUrl`/`localPath` 元信息。
   - `direct-submit.js` 将本地 `File`/`blob:`/同源参考图上传至 `/omnimux/api/media/references`，使 `request.references` 与 `lineage.references` 保持轻量的持久 URL，刷新后不被 `withoutInlineRequest` 剥离，仍可查看参考图与重试。
   - `FullscreenImagePreview.jsx` 挂载时执行 `resumePendingGenerations({ store })`；`SessionHighlightsGallery.jsx` 与 `MediaLineageDrawer.jsx` 展示真实失败原因并提供就地重试按钮。

3. **灵感库分享自愈、对标拆解并发轮询、卡片状态与探索页文件落盘（`omnimux-inspiration`）**
   - 宿主重启后通过 `sweepStaleShares(store)` 在 `handleList` 与 `handleGetItem` 中自动将失联的 `share_status: "running"` 条目收敛为可重试失败态；新增 `POST /omnimux/inspiration/local/:id/share/cancel` 及 `InspirationPreviewModal` / `InspirationDetailSidebar` 中的取消发布按钮；两侧弹窗/侧栏同步接入 `isImportingRow` 轮询，避免 202 导入中条目打开即冻结。
   - `RivalAccountsPanel` 的 `handleDeconstruct` 从单一标量锁改为按卡片 ID 的 `Set` 并发管理，向 `RivalTimeline` / `RivalTimelineRow` 下发 `deconstructBusy` 展示按钮 loading 且不吞掉其他卡片点击。
   - `InspirationCard` 与 `InspirationCoverCard` 展示 AI 拆解中状态徽章；失败的 URL 导入卡片在悬停动作与右键菜单提供一键「重试导入」。
   - 新增受鉴权保护的流式上传路由 `POST /omnimux/inspiration/local/explore-attachments`（严禁加入扩展桥白名单、50MB 流式上限、光栅图+视频 MIME 白名单、原子落盘到受管 `mediaDir/explore-uploads/`）；`RecreateViralAdsModal` 与 `BulkCreateAdsModal` 提交前真实落盘并经 `SessionGuide` 挂载为会话附件，同时在关闭/卸载时释放 `URL.createObjectURL`。
   - `rival-accounts-service.js` 按 `store.getConfig().media_download` 开关将头像与封面本地化到受管目录（复用已存在本地文件，下载失败非致命降级保留原地址）。

## 研究与对标依据

- **本仓基准 `canvas-spatial-interaction`（MiniMax Design `4.0.16`）与前序已合入 PR #1249**：画布工具栏所有派生动作点击后立即创建下游任务节点并展示执行态，源节点不被锁定，失败卡在原位重试而不重复建点。
- **本仓基准 `code-style-and-error-handling`（`glanderness/BeefTV`，commit `e13263c948fbbada3724442fc2c9ee6aaea6cfa2`）**：复用现有 Store/Service 与 HTTP 错误分层（如 `sweepStaleImports`、`createImportPoller`、`resolveContainedMediaFile`、`isDerivedTargetStillActive`），不引入并行任务框架。
- **本仓基准 `testing-and-ci-checks`（`glanderness/BeefTV`，commit `ff18f0d0afaa225ea13b25c4f04880f7b7124cdd`）**：为新增请求与状态流覆盖成功、业务失败、取消、并发与重启自愈分支，并核对安全契约 `plugins/docs/contracts/plugin-security-boundaries.md`。

## 假设

1. 现有 `omnimux-workflow` 画布的 `applyCanvasInputMutation`、`registerDerivedTask` 与 `isDerivedTargetStillActive` 可直接复用承载 4 类图片工具派生任务。
2. 现有 `omnimux/src/media/direct-http.js` 与 `omnimux-inspiration/src/http-routes.js` 的受管媒体目录鉴权链可承接参考图与探索页上传，且 `/omnimux/api/media/file` 与 `/omnimux/inspiration/local/media/...` 可在桌面壳同源下直接以 `<img>`/`<video>` 读取。
3. `GenerationTasks.jsx` 的 `actionableTasks` 过滤契约（`remove-generating-card.e2e.test.js`）保持不变，本批不破坏该既有约束。

## 证伪方式

- **工作流图片工具**：若撤回 4 类 origin 注册或重试分支，重载自愈与失败重试回归测试必须失败（重试落入 AI 生成或宫格切分阻塞至 slicing 完成才建点）。
- **直生媒体与查看器**：若撤回 `resultUrl` 本地优先、`hubHomeDir` 默认目录、参考图持久化、或全屏/画廊/详情抽屉的恢复与重试，对应单测与 DOM 回归必须失败。
- **灵感库异步恢复与落盘**：若撤回 `sweepStaleShares`、`share/cancel`、`isImportingRow` 轮询、`deconstructBusyIds`、`explore-attachments` 上传挂载或对标媒体本地化，对应单测与组件测试必须失败。
- **安全边界**：路径穿越、符号链接、非法 MIME（如 `image/svg+xml`）、超限载荷与未鉴权请求必须在单测中被显式拒绝。

## 旧标准变更

- `plugins/plugins/omnimux-workflow/src/canvas/editor/utils/toolbarDerivedTaskContract.test.mjs` :: `TOOLBAR_DERIVED_ACTION_REGISTRY: 覆盖全部 7 个工具栏派生操作并满足统一契约`
  - 理由：本批将 4 类图片工具（`image_rotate`、`image_crop`、`image_grid_split`、`image_annotate`）纳入统一派生任务规范，注册表数量由 12 更新为 16 并保持与 `DERIVED_TASK_ORIGINS` 严格同步。
- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/ImageTools/imageToolbarFoundation.test.mjs` :: `useImageNodeTools guards rotate double-clicks with a ref and resets lightbox when previewUrl clears`
  - 理由：对齐统一规范后移除源节点工具栏互斥锁（`rotatingRef` / `croppingRef` / `splittingRef`），改为允许并发派生下游独立任务卡片，保留模式安全重置断言。
- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/ImageTools/imageToolbarFoundation.test.mjs` :: `compositeAnnotationsToBlob cleans up resources and useImageNodeTools guards annotate`
  - 理由：对齐统一规范后移除源节点 `annotatingRef` 互斥锁，保留 canvas 尺寸归零、objectURL 释放及模式重置断言。
- `plugins/plugins/omnimux/src/auth/http-routes.test.js` :: `apply mounts auth routes when webServer arrives through inject`
  - 理由：`registerDirectMediaRoutes` 新增受鉴权保护的 `POST /omnimux/api/media/references` 与 `GET /omnimux/api/media/file` 两条路由，同步更新期望挂载路由列表。
- `plugins/plugins/omnimux-inspiration/src/explore/component.test.js` :: `recreate viral ads modal allows mode selection, handles file selection and submits prompt`
  - 理由：`RecreateViralAdsModal` 提交前先持久化上传目标视频和参考文件再回传真实附件列表，测试注入内存 `uploadAttachment` 桩并补充附件数量断言。
- `plugins/plugins/omnimux-inspiration/src/explore/component.test.js` :: `bulk create ads modal allows brief, references, ratio, duration, stepper and submits prompt`
  - 理由：`BulkCreateAdsModal` 提交前先持久化上传参考文件再回传真实附件列表，测试注入内存 `uploadAttachment` 桩并补充附件数量断言。

## 回归验证

### 工作流图片工具派生任务登记与重载自愈缺失

- 输入范围：`image_rotate`、`image_crop`、`image_grid_split`、`image_annotate` 四类派生图片节点，处于 `status: 'generating'` 且 `executionStatus: 'running'`，分别在未登记活跃任务和已登记活跃任务状态下执行检测。
- 性质：四类来源均须纳入 `DERIVED_TASK_ORIGINS`，未登记活跃任务时 `shouldSelfHealDerivedTaskNode` 返回对应来源以收敛为可重试失败态，已登记时返回 `null`，失败后原位重试不重复新建节点。
- 属性用例：`plugins/plugins/omnimux-workflow/src/canvas/editor/components/ImageTools/imageToolsDerivedTaskAlignment.test.mjs`
- 撤回后失败：运行 `node --test plugins/plugins/omnimux-workflow/src/canvas/editor/components/ImageTools/imageToolsDerivedTaskAlignment.test.mjs`，撤回 `derivedTaskActivity.ts` 中四个图片来源后失败（`AssertionError [ERR_ASSERTION]: image_rotate must be registered in DERIVED_TASK_ORIGINS`，退出码 1）。
- 恢复后通过：恢复代码后重跑同一命令，4/4 全部通过，退出码 0。

### 直生媒体查看器结果地址优先使用会过期的远端 CDN

- 输入范围：包含 `localUrl`、`dest`、`url` 三种组合的生成完成响应，以及带本地 `File` 参考图的提交请求。
- 性质：`resultUrl` 必须优先返回耐久本地地址（`localUrl`，其次 `dest`），仅在缺失本地地址时才回落远端 `url`。
- 属性用例：`plugins/plugins/omnimux-viewer/src/media-viewer/batch1-persistence-recovery.test.js`
- 撤回后失败：运行 `node --test plugins/plugins/omnimux-viewer/src/media-viewer/batch1-persistence-recovery.test.js`，将 `resultUrl` 改回远端 `url` 优先后断言失败（`AssertionError [ERR_ASSERTION]: Expected values to be strictly equal`，退出码 1）。
- 恢复后通过：恢复代码后重跑同一命令，4/4 全部通过，退出码 0。

### 灵感库重启后分享运行态永久卡死

- 输入范围：内存/持久库中存在 `share_status: 'running'` 的孤儿条目与 `activeShares` 活跃条目混合列表，经 `sweepStaleShares`、`handleList` 与 `handleGetItem` 读取。
- 性质：不在 `activeShares` 中的运行态条目必须收敛为 `share_status: 'failed'` 并附带 `SHARE_STALE_ERROR`，仍在 `activeShares` 中的活跃条目保持 `running`。
- 属性用例：`plugins/plugins/omnimux-inspiration/src/batch1-recovery-and-upload.test.js`
- 撤回后失败：运行 `node --test plugins/plugins/omnimux-inspiration/src/batch1-recovery-and-upload.test.js`，跳过 `sweepStaleShares` 清理分支后断言失败（`AssertionError [ERR_ASSERTION]: Expected values to be strictly equal`，退出码 1）。
- 恢复后通过：恢复代码后重跑同一命令，7/7 全部通过，退出码 0。
