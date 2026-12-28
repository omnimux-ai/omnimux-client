# 清理 omnimux-workflow 退役组件、死模块、遗留样式词条与损坏 dev.mjs 规格

关联工单：#975

## 假设

1. 经全仓引用核验，退役画布组件（`ExecutionBar.tsx`、`MarkdownPreview.tsx`、`safeMarkdown.ts`、`videoCompositionResult.tsx`）、零引用辅助模块（`sidebar-new-project.js`、`promptNewProjectName.js`、`ensureProjectBound.ts`、`evaluateModelCompatibility`）与孤儿文件（`src/http/index.ts`、`src/shared/events.ts`、`src/shared/types/tableNode.ts`、`assets/table-node-fullscreen-demo.html`）均无生产调用方，安全移除不会改变运行时画布行为、存储格式或历史兼容路由（`/dsh-workflow/*`、`src/shared/comfyui/`、`omnimux-app-open`）。
2. 同步清理对应死样式（`.wf-exec-bar*`、`.wf-vc-result*`、`.wf-transfer-*`、`.wf-markdown-preview-*` 及 `src/client/styles.js` 中确认零生产引用的规则）与 16 条死词条，同时保留跨插件测试引用的 `.omnimux-workflow-stage`、`.omnimux-workflow-action-row` 以及所有在用 `.omnimux-workflow-library-*` / `.omx-fork-input-group` 规则，可显著降低维护噪声而不引起回归。
3. 将 `scripts/dev.mjs` 的监控列表改为真实目录（`src` 与 `scripts`），补齐 `build-director.mjs`，并按归一化相对路径路由至对应构建脚本，可修复监听不存在目录 `src/host` 与误判相对文件名的故障。
4. `ConfigPanel/videoParams/*` 六个转发垫片与 `ConfigPanel/cfg/index.ts` 已在当前主干提前删除，本次无需重复处理。

## 证伪方式

1. `corepack pnpm --filter omnimux-workflow run typecheck` 与 `corepack pnpm --filter omnimux-workflow run build`：若存在任何漏删引用、类型导出断裂或构建失败，则说明待删符号仍有活跃调用方。
2. `corepack pnpm --filter omnimux-workflow test` 与 `node --import plugins/plugins/omnimux-workflow/test-setup.mjs --test plugins/plugins/omnimux-workflow/tests/e2e/canvas-workspace-sync.e2e.test.mjs plugins/plugins/omnimux-workflow/tests/e2e/remove-canvas-run-all.e2e.test.mjs`：若任何在用功能测试或更新后的端到端契约测试失败，则说明清理破坏了现行契约。
3. `corepack pnpm --dir plugins run verify:stages`、`verify:dsw-tokens`、`lint:i18n`、`verify:no-cycles` 与 `node --check plugins/plugins/omnimux-workflow/scripts/dev.mjs`：若阶段契约、令牌、文案、循环依赖或开发监视脚本语法任一失败，则须回查修正。
4. `node scripts/prepush-check.mjs` 与 `node plugins/scripts/verify-decision-research.mjs . origin/main`：验证公共边界、零静默异常、旧测试标准声明与 L2-Heavy 调研区块全部通过。

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：contract
- 决策边界：在保持 `canvas.json`、`workspace` 持久化结构、`/dsh-workflow/*` 历史路由、`src/shared/comfyui/`、`resolveModelInputCapability` 以及 `.omnimux-workflow-stage` / `.omnimux-workflow-action-row` 跨插件测试契约不变的前提下，一次性清除 `omnimux-workflow` 中确认零生产引用的退役代码、样式、词条与过期契约文档条目（`plugins/docs/contracts/client-window-seams.md`）。

### 对标 1：webpro-nl/knip

- 来源：webpro-nl/knip
- 固定版本：v6.58.0（核查日期 2026-12-28）
- 证据引用：https://github.com/webpro-nl/knip （本仓引用核查基线 commit `f42634b43`）
- 证据等级：official-doc
- 许可证核验：ISC / MIT 风格开源工具文档，仅借鉴其按入口图区分「零生产引用模块」与「仅测试引用死代码」的静态判定原则，未安装依赖或复制任何源码。
- 借鉴点：删除文件前逐项核对入口可达性、跨包引用与测试引用，保留仍被活跃逻辑引用的同文件导出（如 `resolveModelInputCapability`）。
- 不采用及原因：不把 `knip` 接入 CI 必需门禁，因为本仓存在插件动态 `window.__*` 接缝、Cordis `inject` 与字符串模板测试夹具，全自动误报成本高，本次采用定点 `rg` + 构建 + 单测核验。
- 反面样本或已知限制：纯静态引用扫描容易误删跨插件测试约定的样式钩子（如 `.omnimux-workflow-stage`），因此本方案显式列出保留清单并交由 `verify:stages` 兜底。

### 对标 2：FullHuman/purgecss

- 来源：FullHuman/purgecss
- 固定版本：v9.1.0（核查日期 2026-12-28）
- 证据引用：https://github.com/FullHuman/purgecss （本仓样式核查基线 `plugins/plugins/omnimux-workflow/src/client/styles.js`）
- 证据等级：official-doc
- 许可证核验：MIT 许可，仅参考按组件类名白名单清理死规则且拆分复合选择器保留活跃项的做法，未安装依赖或复制任何源码。
- 借鉴点：删除复合选择器中失效部分（如 `.omnimux-workflow-error, .omnimux-workflow-library-error`）时，只移除死选择器并完整保留在用选择器。
- 不采用及原因：不在构建流水线引入自动 CSS 摇树，避免运行时动态拼装的类名被误删或影响宿主样式注入顺序。
- 反面样本或已知限制：正则自动裁剪难以区分 `@media (prefers-reduced-motion: reduce)` 中的混合列表，因此本次逐行手工摘除失效选择器并保留相邻有效选择器。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（基于现状最小改动：仅删除 0 测试引用的孤儿文件） | 无需修改既有测试与契约文档 | `ExecutionBar`、`MarkdownPreview`、`videoCompositionResult`、死 CSS/词条和损坏的 `dev.mjs` 仍继续误导后续开发与评审 | 后续修改仍会误改退役组件或误判 `dev.mjs` 监听生效 | 放弃 |
| 方案 B（推荐方案：全量清理确认零生产引用的退役组件、模块、死 CSS/词条、过期契约条目并修复 `dev.mjs`） | 一次清零 #975 全部残留债务，保留所有历史兼容路由、跨插件钩子与在用导出 | 需同步更新受影响单测与契约文档并逐项登记 `## 旧标准变更` | 若漏看动态拼装类名或跨包导出可能导致单测/类型检查失败，由 `typecheck`、`build:all` 与 `verify:stages` 即时暴露 | 采用 |
| 方案 C（接入全自动死代码与 CSS 摇树工具批量裁剪） | 自动化覆盖全仓 | 易误删动态接缝、跨插件测试选择器与运行时拼接样式，且超出 #975 改动边界 | 动态挂载的 `.omnimux-workflow-stage` 或字符串拼接状态类被误裁 | 放弃 |

### 证伪条件与最小验证

- 推翻条件：若清理后 `omnimux-workflow` 的 `typecheck`、`build`、单测、E2E 测试或 `plugins` 的 `verify:stages` / `verify:gates` 出现任何因缺失文件、缺失导出、缺失样式或缺失词条引发的失败，则说明待删清单存在误判，必须恢复对应项。
- 最小实验：先执行全量删除与 `dev.mjs` 修复，再运行 `typecheck`、`build`、全套 `omnimux-workflow` 测试与 `prepush-check.mjs`。
- 原创与许可证声明：本任务全部改动为 OmniMux 原创实现，未复制第三方代码、图标或视觉资产。

## 旧标准变更

- `plugins/plugins/omnimux-workflow/src/canvas/components/text-stage/safeMarkdown.test.mjs` :: `MarkdownPreview security: blocks nested/split tag reconstruction and preserves multi-param URLs`
  - 原断言：校验已退役 `safeMarkdown.ts` / `MarkdownPreview.tsx` 的嵌套标签拦截与多参数 URL 保留。
  - 变更理由：Issue #975 移除零生产引用的 `MarkdownPreview.tsx` 与 `safeMarkdown.ts`，被测实现不复存在。
  - 新期望证据：相关文件已删除且全仓零生产引用，`omnimux-workflow` 构建、类型检查与 `textStageContract.test.mjs` 全部通过。
- `plugins/plugins/omnimux-workflow/src/canvas/components/text-stage/safeMarkdown.test.mjs` :: `MarkdownPreview security: preserves safe Markdown formatting, links, images, and fenced code`
  - 原断言：校验已退役 `safeMarkdown.ts` / `MarkdownPreview.tsx` 的安全 Markdown 格式保留。
  - 变更理由：Issue #975 移除零生产引用的 `MarkdownPreview.tsx` 与 `safeMarkdown.ts`，被测实现不复存在。
  - 新期望证据：相关文件已删除且全仓零生产引用，`omnimux-workflow` 构建、类型检查与 `textStageContract.test.mjs` 全部通过。
- `plugins/plugins/omnimux-workflow/src/canvas/components/text-stage/safeMarkdown.test.mjs` :: `MarkdownPreview security: sanitizeMarkdownHtml removes disallowed tags and attributes directly`
  - 原断言：校验已退役 `safeMarkdown.ts` 的直接 HTML 清洗函数。
  - 变更理由：Issue #975 移除零生产引用的 `MarkdownPreview.tsx` 与 `safeMarkdown.ts`，被测实现不复存在。
  - 新期望证据：相关文件已删除且全仓零生产引用，`omnimux-workflow` 构建、类型检查与 `textStageContract.test.mjs` 全部通过。
- `plugins/plugins/omnimux-workflow/src/canvas/components/text-stage/safeMarkdown.test.mjs` :: `MarkdownPreview security: strips raw HTML, scripts, iframes, SVGs, and event handlers`
  - 原断言：校验已退役 `safeMarkdown.ts` / `MarkdownPreview.tsx` 的危险标签与事件处理器剥离。
  - 变更理由：Issue #975 移除零生产引用的 `MarkdownPreview.tsx` 与 `safeMarkdown.ts`，被测实现不复存在。
  - 新期望证据：相关文件已删除且全仓零生产引用，`omnimux-workflow` 构建、类型检查与 `textStageContract.test.mjs` 全部通过。
- `plugins/plugins/omnimux-workflow/src/client/projects/promptNewProjectName.test.mjs` :: `promptNewProjectName`
  - 原断言：校验已退役 `promptNewProjectName.js` 弹窗测试套件。
  - 变更理由：Issue #975 移除零生产引用的 `sidebar-new-project.js` 与 `promptNewProjectName.js`，被测模块不复存在。
  - 新期望证据：新建项目统一走 `NewLocalProjectDialog.jsx`，`NewLocalProjectDialog.test.mjs` 与 `pickDirectory.test.mjs` 保持通过。
- `plugins/plugins/omnimux-workflow/src/client/projects/promptNewProjectName.test.mjs` :: `name-only submit omits projectRoot`
  - 原断言：校验已退役 `promptNewProjectName.js` 仅传名称时省略 `projectRoot`。
  - 变更理由：Issue #975 移除零生产引用的 `promptNewProjectName.js`。
  - 新期望证据：新建项目统一走 `NewLocalProjectDialog.jsx` 独立/工作区模式，`NewLocalProjectDialog.test.mjs` 通过。
- `plugins/plugins/omnimux-workflow/src/client/projects/promptNewProjectName.test.mjs` :: `native picker then submit includes projectRoot`
  - 原断言：校验已退役 `promptNewProjectName.js` 选择目录后传递 `projectRoot`。
  - 变更理由：Issue #975 移除零生产引用的 `promptNewProjectName.js`。
  - 新期望证据：新建项目统一走 `NewLocalProjectDialog.jsx` 与 `pickDirectory.js`，相关单测通过。
- `plugins/plugins/omnimux-workflow/src/client/projects/promptNewProjectName.test.mjs` :: `renders drop zone and SVG close, never a character ×`
  - 原断言：校验已退役 `promptNewProjectName.js` 弹窗渲染与关闭图标。
  - 变更理由：Issue #975 移除零生产引用的 `promptNewProjectName.js`。
  - 新期望证据：新建项目统一走 `NewLocalProjectDialog.jsx`（使用 `IconCloseOutline16` 与 `data-omnimux-new-project-drop`）。
- `plugins/plugins/omnimux-workflow/src/client/projects/promptNewProjectName.test.mjs` :: `second submit after existing project carries confirmedExisting`
  - 原断言：校验已退役 `promptNewProjectName.js` 二次提交携带 `confirmedExisting`。
  - 变更理由：Issue #975 移除零生产引用的 `promptNewProjectName.js`，现行主流程已由 `preflightProject` 预检动作表替代。
  - 新期望证据：`NewLocalProjectDialog.test.mjs` 与更新后的 `canvas-workspace-sync.e2e.test.mjs` 通过。
- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/HeaderControls.test.mjs` :: `ExecutionBar 移除全画布一键运行按钮`
  - 原断言：读取 `ExecutionBar.tsx` 源码断言不含 `exec.runAll` / `exec.runAllTitle`。
  - 变更理由：Issue #975 删除已退役的 `ExecutionBar.tsx` 与 `.wf-exec-bar*` 样式。
  - 新期望证据：改为断言 `ExecutionBar.tsx` 文件不存在且 `components.css` 不包含 `.wf-exec-bar`。
- `plugins/plugins/omnimux-workflow/tests/e2e/remove-canvas-run-all.e2e.test.mjs` :: `E2E: 执行条组件 ExecutionBar 源码已移除 runAll 按钮`
  - 原断言：读取 `ExecutionBar.tsx` 源码断言不含 `exec.runAll` / `exec.runAllTitle`。
  - 变更理由：Issue #975 删除已退役的 `ExecutionBar.tsx` 与 `.wf-exec-bar*` 样式。
  - 新期望证据：改为断言 `ExecutionBar.tsx` 文件不存在且 `components.css` 不包含 `.wf-exec-bar`。
- `plugins/plugins/omnimux-workflow/tests/canvas-concurrent-execution.e2e.test.mjs` :: `E2E: 执行控制条展示并发执行条数 (#2255)`
  - 原断言：读取已退役 `ExecutionBar.tsx` 源码断言展示 `activeRunCount` 与 `wf-exec-active-count`。
  - 变更理由：Issue #975 删除零生产引用的 `ExecutionBar.tsx`，并发状态存储、事件归属、重载恢复、节点忙碌态与调度器契约均完整保留。
  - 新期望证据：移除已退役 `ExecutionBar` 源码断言，其余 6 条并发执行端到端契约测试全部通过。
- `plugins/plugins/omnimux-workflow/src/canvas/components/text-stage/textStageContract.test.mjs` :: `TextStage 文件完整性与契约检查`
  - 原断言：文件清单包含已退役 `src/canvas/components/text-stage/MarkdownPreview.tsx`。
  - 变更理由：Issue #975 移除零生产引用的 `MarkdownPreview.tsx` 与 `safeMarkdown.ts`。
  - 新期望证据：移除已删除文件项，其余 9 个活跃 TextStage 文件与契约检查全部通过。
- `plugins/plugins/omnimux-workflow/src/canvas/components/text-stage/textStageContract.test.mjs` :: `TextStage i18n 字典对称性与覆盖率`
  - 原断言：校验包含 6 个已退役视图切换词条 `textStage.{viewSplit,split,viewEdit,editOnly,viewPreview,previewOnly}`。
  - 变更理由：Issue #975 同步清理随 `MarkdownPreview.tsx` 退役的 6 个零引用词条。
  - 新期望证据：其余全部活跃 `textStage.*` 词条中英文对称校验通过。
- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/CanvasNodeShell.test.mjs` :: `VideoCompositionResult 契约：Props 驱动纯展示、内联播放切换、无裸色`
  - 原断言：读取已退役 `videoCompositionResult.tsx` 校验 Props 与类名。
  - 变更理由：Issue #975 删除零生产引用的 `videoCompositionResult.tsx`。
  - 新期望证据：删除退役组件测试，保留活跃 `CanvasNodeShell` 与 launcher 样式检查。
- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/CanvasNodeShell.test.mjs` :: `components.css 契约：wf-clip-launcher 私有族彻底删除，补齐 launcher/vc-result 标准类`
  - 原断言：同时断言 `.wf-node-launcher-state*` 与已退役 `.wf-vc-result*` 存在。
  - 变更理由：Issue #975 删除 `.wf-vc-result*` 死样式块。
  - 新期望证据：保留 `.wf-clip-launcher` / `.wf-clip-status` 不存在与 `.wf-node-launcher-state*` 存在断言，新增 `.wf-vc-result` 不存在断言。
- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/CanvasNodeShell.test.mjs` :: `components.css 契约：wf-vc-result 新块 100% DSW Token 消费，0 裸色、0 私有变量`
  - 原断言：校验已退役 `.wf-vc-result` 样式块 token 消费。
  - 变更理由：Issue #975 删除 `.wf-vc-result*` 死样式块。
  - 新期望证据：由上一用例的 `.wf-vc-result` 不存在断言替代。
- `plugins/plugins/omnimux-workflow/tests/e2e/canvas-workspace-sync.e2e.test.mjs` :: `E2E: 创作画布与工作区同频流转契约 (#2224)`
  - 原断言：包含已过期的 `data-omnimux-new-project-browse` 内联浏览断言、旧 `useState(initialPath` 状态写法、`librarySrc` 直调 `createProjectSession`、旧 `sessionBinding` 未建项判断以及旧 `registerCanvas(sidebar)` 签名。
  - 变更理由：Issue #975 要求清理该过期断言，同时主干已演进为系统文件夹选择、`selection.path` 状态、`navigation.openProject` 统一导航、`useWorkspaceContext` 会话隔离与 `registerCanvas(sidebarRightTabs, slots)`。
  - 新期望证据：对齐现行生产源码契约并保留弹窗、项目库、画布引导及 `workspaces` 注入全部活跃断言，`canvas-workspace-sync.e2e.test.mjs` 通过。
- `plugins/plugins/omnimux-workflow/tests/e2e/canvas-workspace-sync.e2e.test.mjs` :: `E2E: 确认创建按路径加页或先问再加页 (#2519)`
  - 原断言：读取已退役 `src/client/projects/promptNewProjectName.js` 断言 `confirmedExisting`，并检查已被 B2 预检流程替代的 `createCanvasProjectPage` / `needsConfirm` / `existing: true`。
  - 变更理由：Issue #975 删除零生产引用的 `promptNewProjectName.js`，且现行 `newProject.js` 与 `NewLocalProjectDialog.jsx` 已切换为 `createProject` + `PREFLIGHT_ACTIONS` + `preflightProject` 预检契约。
  - 新期望证据：移除对已删文件及旧流程正则的断言，保留 `createProject`、`createProjectSession`、`PREFLIGHT_ACTIONS`、`preflightProject`、`appLibrary.js`、项目库与画布全部活跃断言，`canvas-workspace-sync.e2e.test.mjs` 通过。
- `plugins/plugins/omnimux-workflow/src/workflow/routes/projectAssetsBinding.test.mjs` :: `*`
  - 原断言：导入并传递已退役的 `ensureProjectBound.ts`（`canvasRoutes.ts` 生产代码未使用该注入）。
  - 变更理由：Issue #975 删除零生产引用的 `src/projects/ensureProjectBound.ts`。
  - 新期望证据：移除无效导入与属性，保留全部 `instantiate` / `ingest` 资产绑定测试且全部通过。
- `plugins/plugins/omnimux-workflow/src/client/projects/project-locales.test.mjs` :: `uses creative-canvas library titles and Create Project button copy`
  - 原断言：断言已退役词条 `zh['stage.title']` 与 `en['stage.title']`。
  - 变更理由：Issue #975 清理 16 条零生产引用词条（含 `stage.title`）。
  - 新期望证据：移除 `stage.title` 断言，其余 `projects.*` 标题与双语对齐断言全部通过。
- `plugins/plugins/omnimux-workflow/src/shared/validation/modelCompatibilityEvaluator.test.mjs` :: `MIME 不允许 → disabled + mime_unsupported`
  - 原断言：校验零生产引用的 `evaluateModelCompatibility` MIME 拒绝分支。
  - 变更理由：Issue #975 移除 `evaluateModelCompatibility` 及其专属类型。
  - 新期望证据：保留全部 3 条 `resolveModelInputCapability` 契约测试并通过。
- `plugins/plugins/omnimux-workflow/src/shared/validation/modelCompatibilityEvaluator.test.mjs` :: `max === 0 且存在非 text 上游 → disabled（不支持参考素材）`
  - 原断言：校验零生产引用的 `evaluateModelCompatibility` max=0 分支。
  - 变更理由：Issue #975 移除 `evaluateModelCompatibility` 及其专属类型。
  - 新期望证据：保留全部 3 条 `resolveModelInputCapability` 契约测试并通过。
- `plugins/plugins/omnimux-workflow/src/shared/validation/modelCompatibilityEvaluator.test.mjs` :: `单图模型(max1) + 2张图 → disabled`
  - 原断言：校验零生产引用的 `evaluateModelCompatibility` 单图上限分支。
  - 变更理由：Issue #975 移除 `evaluateModelCompatibility` 及其专属类型。
  - 新期望证据：保留全部 3 条 `resolveModelInputCapability` 契约测试并通过。
- `plugins/plugins/omnimux-workflow/src/shared/validation/modelCompatibilityEvaluator.test.mjs` :: `多图模型(max4) + 2张图 → available`
  - 原断言：校验零生产引用的 `evaluateModelCompatibility` 多图通过分支。
  - 变更理由：Issue #975 移除 `evaluateModelCompatibility` 及其专属类型。
  - 新期望证据：保留全部 3 条 `resolveModelInputCapability` 契约测试并通过。
- `plugins/plugins/omnimux-workflow/src/shared/validation/modelCompatibilityEvaluator.test.mjs` :: `推荐配额 (min, max] 且 min > 0 → degraded`
  - 原断言：校验零生产引用的 `evaluateModelCompatibility` 推荐配额降级分支。
  - 变更理由：Issue #975 移除 `evaluateModelCompatibility` 及其专属类型。
  - 新期望证据：保留全部 3 条 `resolveModelInputCapability` 契约测试并通过。
- `plugins/plugins/omnimux-workflow/src/shared/validation/modelCompatibilityEvaluator.test.mjs` :: `未知模型 / 无 inputCapability → disabled + contract_missing（fail closed，绞杀宽松回退）`
  - 原断言：校验零生产引用的 `evaluateModelCompatibility` 未知模型分支。
  - 变更理由：Issue #975 移除 `evaluateModelCompatibility` 及其专属类型。
  - 新期望证据：保留全部 3 条 `resolveModelInputCapability` 契约测试并通过。
- `plugins/plugins/omnimux-workflow/src/shared/validation/modelCompatibilityEvaluator.test.mjs` :: `视频参考容量校验：超出 max -> disabled`
  - 原断言：校验零生产引用的 `evaluateModelCompatibility` 视频参考上限分支。
  - 变更理由：Issue #975 移除 `evaluateModelCompatibility` 及其专属类型。
  - 新期望证据：保留全部 3 条 `resolveModelInputCapability` 契约测试并通过。
- `plugins/plugins/omnimux-workflow/src/shared/validation/modelCompatibilityEvaluator.test.mjs` :: `超限量(max8) + 9张图 → disabled`
  - 原断言：校验零生产引用的 `evaluateModelCompatibility` 超限量分支。
  - 变更理由：Issue #975 移除 `evaluateModelCompatibility` 及其专属类型。
  - 新期望证据：保留全部 3 条 `resolveModelInputCapability` 契约测试并通过。
- `plugins/plugins/omnimux-workflow/src/shared/validation/modelCompatibilityEvaluator.test.mjs` :: `音频参考容量校验：超出 max -> disabled`
  - 原断言：校验零生产引用的 `evaluateModelCompatibility` 音频参考上限分支。
  - 变更理由：Issue #975 移除 `evaluateModelCompatibility` 及其专属类型。
  - 新期望证据：保留全部 3 条 `resolveModelInputCapability` 契约测试并通过。
