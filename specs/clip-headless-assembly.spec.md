# 规格说明：omnimux-clip 无头时间轴装配与显式自动打开（#559）

## 背景与目标

- 批产与 UGC 长闭环工作流往往先在无可见编辑器打开的情况下完成字幕、配音、素材与模板的时间轴装配，再打开预览抽检或导出成片。
- 本次变更基于 OpenReel 核心自有 `ActionExecutor` 与原生操作集，为已存盘工程提供严格互斥的无头 `clip_edit` 通道，并在 `clip_snapshot` / `clip_export` 提供默认关闭的显式 `autoOpen` 自动拉起选项。

## 核心设计

1. **同一套 OpenReel 核心执行器（禁双引擎）**
   - 新增 `plugins/plugins/omnimux-clip/src/live/openreel-headless-entry.ts` 并经 `scripts/build-client.mjs` 打包至 `lib/openreel-headless-edit.js`（Node ESM 产物，写入 `.gitignore` 并在 `package.json` `"files"` 声明随包分发）。
   - 直接复用 `@openreel/core` 的 `ActionExecutor`、`NativeDraft`、`reconcileMulticamAudio`、`reconcileGraphicInstances`、`calculateProjectDuration` 与全部 `native-*` 原子编辑函数，禁止平行实现独立时间轴Schema 引擎。
2. **租约严格互斥与并发串行**
   - `command-broker.js` 暴露 `hasLiveLease(projectId, { sessionId, includeRetained })`，同时检查全部活跃窗口租约与当前会话的 `retainedCanvas` hint。
   - 仅当传入 `projectId`、未指定 `windowInstanceId`、`!broker.hasLiveLease(...)` 且 `store.exists(projectId)` 为真时，才进入 `headlessEdit.runHeadlessEdit`；否则一律维持既有实时编辑器路径与错误语义（`AMBIGUOUS_TARGET` / `EDITOR_OFFLINE` / `EDITOR_NOT_VISIBLE`）。
   - 无头路径严格校验画布绑定会话归属、`baseRevision` / `baseRevisionEpoch: 0`、`requestId` 幂等与冲突、媒体权限（工作区路径转存 content-addressed `clip-vault`，句柄走 `mediaResolver`）、纯 JS 图像/WAV/ISO-BMFF 与可选 `ffprobe` 元数据探测、`validateOnly` 不写盘、`store.save` CAS 提交及画布 `saveDraft({ ...binding, revision })` 同步通知。
   - 不依赖前端音频解码的 `sync_clips_to_beats` 在无 `beats[]` 时显式拒绝并报 `EDITOR_NOT_VISIBLE`。
3. **显式可控 `autoOpen`（默认 `false`）**
   - `clip_snapshot` 与 `clip_export` 新增布尔参数 `autoOpen`（默认 `false`）。
   - 前置校验（如 `clip_export` 的 `confirm: true`、`clip_snapshot` 的时间范围校验）均在 `autoOpen` 之前执行；仅校验通过且 `autoOpen === true` 时先调用 `openProject` 获取可见租约再执行实时操作。

## 旧标准变更

- `plugins/scripts/agent-tools-suite/execution-guard.mjs`：既有用例将已存盘离线工程的 `clip_edit`（`validateOnly: true`）断言为 `EDITOR_OFFLINE`。接入无头装配通道后，无实时租约的已存盘工程应进入无头路径并校验返回 `executionMode: 'headless'`、`validateOnly: true`、`persisted: false`；同时在同一测试函数的 `clip_edit` 分支中保留未物化工程 `clip_node_offline_fixture` 仍拒绝并报 `EDITOR_OFFLINE`，并在 `plugins/plugins/omnimux-clip/src/live/headlessEdit.test.js` 覆盖实时租约与 `retainedCanvas` 占用时的失败关闭互斥。

## 验收与证伪

- 运行 `corepack pnpm --dir plugins --filter omnimux-clip test`、`corepack pnpm --dir plugins run verify:tools`、`corepack pnpm --dir plugins run test:agent-tools` 与 `node scripts/workspace-check.mjs --check`，确认新增 `src/live/headlessEdit.test.js` 及全套既有用例全部通过。
