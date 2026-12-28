# 清理 omnimux-workflow 退役工具栏控件、垫片、死样式与未引用词条（Issue #1345）

## 背景
PR #1190 移除画布头部全局执行控制及 PR #1249 / #1254 / #1257 迁移声明式节点工具栏后，`omnimux-workflow` 仍留有一批零生产引用的控制器方法、旧胶囊构造器、纯转发垫片、废弃接口、导演死模块、死样式与未引用词条。本任务基于最新 `origin/main`（PR #1343 合入后）逐项核查并仅清理零生产调用条目。

## 假设
- H1：`HeaderControls.tsx` 的 `SplitLayoutMode`/`onLayoutModeChange`/`layoutMenuItems`、`useExecutionController.ts` 的客户端 `pause`/`resume`/`cancel`/`reset`/`control`、`apiClient.ts` 与 `shared/api.ts` 的 `executionAction` 零 UI 调用（后端 `ExecutionManager` 与 `executionRoutes.ts` 保留）。
- H2：`nodeToolbarLogic.ts` 的 `PILL_NODE_GUTTER`、5 个死动作 ID 常量与 7 个 `build*PillActionSpec` 构造器零生产引用；4 份纯转发垫片（`frameCaptureActivity.ts`、`depthConversionActivity.ts`、`src/canvas/editor/utils/slotEngine.ts`、`src/canvas/bridge/clipEvents.ts`）零生产导入。
- H3：`src/client/api.js` 的 `fetchProjectLibrary`/`fetchSessionProjectBinding`/`browseProjectDirectory`、后端 `src/workflow/browseDirectory.ts` 及 `/api/browse-directory` 路由、`appLibrary.js` 的 `appTabIdFor`、`canonicalizeCatalogModelId.{ts,test.mjs}`、`director-preview.ts` 与 `director-templates.ts` 零生产引用。
- H4：`dict.{zh,en}.ts` 中 89 条 `prod=0, test=0` 词条（60 条 `transfer.*`、11 条 `toolbar.add.*`、7 条 `header.*`、7 条 `exec.*`、4 条 `app.autosave.*`）与 4 份 CSS 中经动态类名复核确认零引用的规则可安全移除（PR #1343 已清理的 `src/client/styles.js` 保持不动）。

## 证伪方式
- 运行 `git diff --check`、`corepack pnpm --filter omnimux-workflow test` 与 `corepack pnpm --dir plugins run build:all` 全部通过（0 失败）。
- 运行 `corepack pnpm prepush:check` 全部门禁通过。

## 免调研声明
L1 死代码清理，范围由 Issue #1345 与当前分支全仓引用复核确定，不涉及新选型、架构调整、持久化 Schema 或跨仓接口变更。

## 明确保留
- `src/canvas/App.tsx`、`src/canvas/index.tsx`、`src/client/CanvasBridge.jsx`、`src/client/projects/CanvasTab.jsx` 的 `onClose`：由 `src/canvas/index.lifecycle.test.mjs` 守卫的受保护关闭回调契约（阻止未确认导演台改动时宿主卸载画布），按切斯特顿栅栏保留。
- 后端 `ExecutionManager.{pause,resume,cancel}Execution` 与 `executionRoutes.ts`、`APP_TAB_ID_PREFIX`、`toolbar.add.import_asset`、`exec.status.*` 及 11 条仅测试引用的词条。
- 动态类名选择器：`.wf-version-card__tag--{revert,auto}`、`.wf-grid-row--{low,medium,tall,extraTall}`，以及测试断言引用的 `.wf-grid-cell-input`、`.wf-diff-modal__body .cm-mergeView`、`.wf-loomi-popover`、`.wf-loomi-col*`、`.wf-video-*` BEM 别名与 `.director-preview-{composer,control-dock}`。

## 旧标准变更
- `plugins/plugins/omnimux-workflow/tests/header-global-exec-controls-removed.e2e.test.mjs` :: `E2E: HeaderControls 在所有执行状态下均不渲染全局执行控制胶囊，且保留其余两段控件`
  - 原断言：传入已移除的空回调 `onLayoutModeChange: () => {}`。
  - 必须改的理由：`HeaderControls` 已移除从未接线的 `SplitLayoutMode` 与 `onLayoutModeChange`。
  - 新期望证据：保留其余两段控件与不渲染全局执行控制胶囊的全部断言并通过。
- `plugins/plugins/omnimux-workflow/src/workflow/routes/localFileRoutes.test.mjs` :: `POST /api/browse-directory lists one layer of folders and refuses files`
  - 原断言：测试已废弃路由 `/api/browse-directory`。
  - 必须改的理由：`browseProjectDirectory`、`browseDirectory.ts` 及 `/api/browse-directory` 路由零生产引用，已整体删除。
  - 新期望证据：`omnimux-workflow` 全量测试通过。
- `plugins/plugins/omnimux-workflow/src/workflow/routes/localFileRoutes.test.mjs` :: `local-file routes reject secFetchSite: same-site without Origin/Referer and cross-port Origin vs Host (issue #611)`
  - 原断言：请求矩阵中包含已删除的 `/omnimux-workflow/api/browse-directory`。
  - 必须改的理由：该路由已移除。
  - 新期望证据：保留 `/api/pick`、`/api/local-file/probe` 与 `/api/local-file` 三条活跃路由的同源/跨端口拒绝断言并通过。
- `plugins/plugins/omnimux-workflow/src/client/projects/appLibrary.test.mjs` :: `应用标签页 id 与 appId 双向换算，且与 openAppTab 约定一致`
  - 原断言：测试零生产调用的 `appTabIdFor`。
  - 必须改的理由：`appTabIdFor` 已移除，仅保留 `APP_TAB_ID_PREFIX` 与 `appIdFromTabId`。
  - 新期望证据：重命名为 `应用标签页 id 解析与 openAppTab 约定一致` 并保留全部解析断言通过。
- `plugins/plugins/omnimux-workflow/src/canvas/editor/utils/nodeToolbarLogic.test.mjs` :: `buildEmptyImagePillActionSpec：生成符合契约的【导入图片】主区 action spec`
  - 原断言：测试旧构造器 `buildEmptyImagePillActionSpec`。
  - 必须改的理由：工具栏已迁至声明式 `FloatingPillAction`，旧构造器零生产引用并已删除。
  - 新期望证据：`omnimux-workflow` 全量测试通过。
- `plugins/plugins/omnimux-workflow/src/canvas/editor/utils/nodeToolbarLogic.test.mjs` :: `isEmptyMediaGenerateNode / buildEmptyMediaPillActionSpec：图片、视频、音频空态判定与胶囊契约`
  - 原断言：调用已删除的 `buildEmptyMediaPillActionSpec`。
  - 必须改的理由：旧构造器零生产引用，已删除。
  - 新期望证据：重命名为 `isEmptyMediaGenerateNode：图片、视频、音频空态判定契约`，保留空态判定与 `EMPTY_*_PILL_ACTION_ID` 常量断言并通过。
- `plugins/plugins/omnimux-workflow/src/canvas/editor/utils/nodeToolbarLogic.test.mjs` :: `canExtractVideoFromTextNode：仅文本 + 包含社媒视频链接 + 非离线 + 非执行中`
  - 原断言：结尾附加调用已删除的 `buildExtractVideoPillActionSpec`。
  - 必须改的理由：旧构造器零生产引用，已删除。
  - 新期望证据：保留 `canExtractVideoFromTextNode` 全部资格判定断言并通过。
- `plugins/plugins/omnimux-workflow/src/canvas/editor/utils/nodeToolbarLogic.test.mjs` :: `canRunVideoDeconstruct：仅视频 + 有来源 + 非执行中`
  - 原断言：结尾附加调用已删除的 `buildDeconstructVideoPillActionSpec`。
  - 必须改的理由：旧构造器零生产引用，已删除。
  - 新期望证据：保留 `canRunVideoDeconstruct` 全部资格判定断言并通过。
- `plugins/plugins/omnimux-workflow/src/canvas/editor/utils/nodeToolbarLogic.test.mjs` :: `canRunVideoStoryboard / buildStoryboardVideoPillActionSpec：分镜表按钮契约`
  - 原断言：调用已删除的 `buildStoryboardVideoPillActionSpec`。
  - 必须改的理由：旧构造器零生产引用，已删除。
  - 新期望证据：重命名为 `canRunVideoStoryboard：分镜表按钮契约`，保留资格与路径解析断言并通过。
- `plugins/plugins/omnimux-workflow/src/canvas/editor/utils/nodeToolbarLogic.test.mjs` :: `canExtractAudioFromVideoNode / buildExtractAudioPillActionSpec：提取音频按钮契约`
  - 原断言：调用已删除的 `buildExtractAudioPillActionSpec`。
  - 必须改的理由：旧构造器零生产引用，已删除。
  - 新期望证据：重命名为 `canExtractAudioFromVideoNode：提取音频按钮契约`，保留资格与路径解析断言并通过。
- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/MaterialNode/mediaNodeModeMutualExclusion.test.mjs` :: `TC-MEDIA-MUTUAL-03: 多模态空态胶囊动作与判定规范（图/视/频均支持）`
  - 原断言：调用已删除的 `buildEmptyMediaPillActionSpec`。
  - 必须改的理由：旧构造器零生产引用，已删除。
  - 新期望证据：直接断言 `EMPTY_{IMAGE,VIDEO,AUDIO}_PILL_ACTION_ID` 与 `isEmptyMediaGenerateNode` 语义并通过。
- `plugins/plugins/omnimux-workflow/src/canvas/editor/utils/planVideoFrameCaptureDownstream.test.mjs` :: `frameCaptureActivity self-heals only orphaned running frame nodes`
  - 原断言：经由转发垫片 `frameCaptureActivity.ts` 调用活跃登记 helper。
  - 必须改的理由：`frameCaptureActivity.ts` 零生产导入，已删除。
  - 新期望证据：直接导入真源 `derivedTaskActivity.ts` 并保留同语义断言通过。
- `plugins/plugins/omnimux-workflow/src/canvas/editor/utils/depthConversionActivity.test.mjs` :: `活跃登记：register / release / isActive 成对生效`
  - 原断言：经由转发垫片 `depthConversionActivity.ts` 调用活跃登记 helper。
  - 必须改的理由：`depthConversionActivity.ts` 零生产导入，已删除。
  - 新期望证据：直接导入真源 `derivedTaskActivity.ts` 并保留同语义断言通过。
- `plugins/plugins/omnimux-workflow/src/canvas/editor/utils/depthConversionActivity.test.mjs` :: `自愈判定：只命中失联的深度派生 running 节点`
  - 原断言：经由转发垫片 `depthConversionActivity.ts` 调用自愈判定 helper。
  - 必须改的理由：`depthConversionActivity.ts` 零生产导入，已删除。
  - 新期望证据：直接导入真源 `derivedTaskActivity.ts` 并保留同语义断言通过。
- `plugins/plugins/omnimux-workflow/tests/e2e/depth-running-selfheal.e2e.test.mjs` :: `E2E 自愈：失联 running 节点可重试，真实进行中不误判`
  - 原断言：经由转发垫片 `depthConversionActivity.ts` 调用自愈判定 helper。
  - 必须改的理由：`depthConversionActivity.ts` 零生产导入，已删除。
  - 新期望证据：直接导入真源 `derivedTaskActivity.ts` 并保留同语义断言通过。
- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/MaterialNode/ConfigPanel/canonicalizeCatalogModelId.test.mjs` :: `canonicalizeCatalogModelId maps unversioned and dotted 1.5 onto live grok-imagine-video-1-5`
  - 原断言：测试零生产引用硬编码模型别名表 `canonicalizeCatalogModelId.ts`。
  - 必须改的理由：`canonicalizeCatalogModelId.ts` 已整体删除。
  - 新期望证据：`omnimux-workflow` 全量测试通过。
- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/MaterialNode/ConfigPanel/canonicalizeCatalogModelId.test.mjs` :: `resolveSavedModelForPicker: alias in catalog does not insert orphan`
  - 原断言：测试已删除模块的 `resolveSavedModelForPicker`。
  - 必须改的理由：`canonicalizeCatalogModelId.ts` 已整体删除。
  - 新期望证据：`omnimux-workflow` 全量测试通过。
- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/MaterialNode/ConfigPanel/canonicalizeCatalogModelId.test.mjs` :: `resolveSavedModelForPicker: unknown saved id still inserts orphan`
  - 原断言：测试已删除模块的 `resolveSavedModelForPicker`。
  - 必须改的理由：`canonicalizeCatalogModelId.ts` 已整体删除。
  - 新期望证据：`omnimux-workflow` 全量测试通过。
- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/MaterialNode/ConfigPanel/canonicalizeCatalogModelId.test.mjs` :: `canonicalizeCatalogModelId keeps saved minimax h3-max line ids on the live minimax-h3 row (#1751)`
  - 原断言：测试已删除模块的 `canonicalizeCatalogModelId`。
  - 必须改的理由：`canonicalizeCatalogModelId.ts` 已整体删除。
  - 新期望证据：`omnimux-workflow` 全量测试通过。
