# Canvas Direct File Drag-and-Drop to Create Nodes

Related Issue: `#1152`

## 假设

假设一：将外部文件拖放监听收敛到 `<ReactFlow>` 区域（配合 `.wf-canvas-editor` 的捕获期守卫与 `CanvasNodeShell` 按回调存在性拦截），复用既有 `#703` 的魔数校验媒体上传路由 `POST /omnimux-workflow/api/workspaces/:id/assets/media-bytes`、`LocalFileDraft` 零拷贝通道、`tableRoutes` 原子落盘（`PUT /tables/:tableId`）及 `applyCanvasInputMutation(..., { undoStep: true })` 单步撤销事务，即可支持全部受支持格式文件（图片、视频、音频、文本/SRT 字幕、JSON 文档与 CSV/TSV/HTABLE 表格）直接拖入无限画布自动创建对应就绪节点，同时避免劫持分屏对话区、弹窗与可填充 `MaterialNode` 的原地导入。

## 证伪方式

如果在真实 Chromium 浏览器、JSDOM 端到端测试或纯逻辑单测中出现以下任一结果，则上述假设不成立：
1. 拖入任意支持格式（图片/视频/音频、`.txt`/`.md`/`.markdown`/`.srt`、`.json`、`.csv`/`.tsv`/`.htable`）后未能创建对应类型的就绪节点（`readNodeInputSource(node).availability !== 'ready'`，或表格落盘前生成了孤儿节点，或 `.tif`/`.tiff`/`.heif` 走本地流触发 415，或出现 `blob:` URL 持久化）；
2. `.svg`、文件夹、超限文件、损坏 `.htable` 或空文件未被拒绝/跳过，或未向用户给出明确告警；
3. 经过 `VideoCompositionNode` / `DirectorNode` / `ComfyPageNode` 时拖放事件被 `CanvasNodeShell` 静默吞掉，或经过可填充 `MaterialNode` / 弹窗时出现双层框线与事件劫持，或 `window` 被绑定了全局 `drop`/`dragover` 监听导致分屏对话区受影响；
4. 多文件批次拖入后出现节点重叠、单步 `Cmd/Ctrl+Z` 无法整批撤销、切工作区后迟到响应污染新画布，或现有内部资产 `application/json` 拖拽回归失败。

## 开源对标与方案决策

- 决策级别：L2-Light
- 决策类型：ux-paradigm
- 决策边界：仅在 `plugins/plugins/omnimux-workflow` 单插件内增加画布直接拖入外部文件创建节点能力，不新增 npm 运行时依赖，不修改宿主壳或网关公共协议。验收指标涵盖全部支持格式 100% 路由至正确节点类型、零 `blob:` URL、零 SVG 放行、多文件 3 列网格零重叠、单步撤销与亮暗/窄屏拖入反馈无遮挡无透底。

### 对标 1：仓内画布剪贴板粘贴管线（`#703`）

- 来源：plugins/plugins/omnimux-workflow/src/canvas/editor/hooks/useCanvasPaste.ts
- 固定版本：10f3f86727417183a952500d77adcad861a83f2e
- 证据引用：plugins/plugins/omnimux-workflow/src/canvas/editor/hooks/useCanvasPaste.ts、plugins/plugins/omnimux-workflow/src/canvas/editor/utils/canvasPastePolicy.ts、plugins/plugins/omnimux-workflow/src/workflow/ingest/MediaBytesIngest.ts
- 证据等级：source-read
- 借鉴点：复用同步 `DataTransfer` 快照（含 `webkitGetAsEntry()?.isDirectory` 过滤目录）、`__DSH_HOST_PATHS__.pathFor` 原生路径零拷贝优先、无路径媒体走 `importMediaBytes` 魔数校验落盘、禁止 `blob:` URL 持久化、`useAsyncInstanceGuard` 切工作区中止、以及成功静默呈现（Show, Don't Tell）。
- 不采用及原因：不照搬 `useCanvasPaste` 在 `window` 上挂全局监听的做法，因为桌面分屏对话区也需要接收操作系统文件拖放；同时把支持范围从粘贴的 4 类扩展至 `.srt` 字幕、`.json` 文档与 `.csv`/`.tsv`/`.htable` 表格，并采用基于松手坐标的单文件居中与多文件 3 列网格布局。
- 反面样本或已知限制：`localMedia.ts` 的 `IMAGE_EXT` 不含 `.tif`/`.tiff`/`.heif` 且含 `.svg`，若直接复用 `draftFromRealPath` 而不加扩展名核验，`.tif`/`.tiff`/`.heif` 会在 `/api/local-file` 触发 415，`.svg` 则存在主动内容风险。

### 对标 2：MiniMax Design

- 来源：https://design.minimax.io/en
- 固定版本：4.0.16
- 证据引用：docs/benchmarks.yaml（`canvas-spatial-interaction` 域条目标注）与公开产品文档 https://design.minimax.io/en
- 证据等级：official-doc
- 借鉴点：拖入外部文件时在画布级提供轻量的落点反馈，松手即按光标坐标直接落成带类型与预览的素材节点，减少模态弹窗阻断。
- 不采用及原因：不引入闭源产品的多层装饰性拖拽引导卡片或常驻说明文案；反馈层严格遵循本仓 `DESIGN.md` 语义 Token、实底单行胶囊（避让底栏 Dock、禁用 `backdrop-filter` 与中点分隔符），成功后直接选中节点而不弹冗余成功 Toast。
- 反面样本或已知限制：若对每个未注册接收器的复合节点（如视频剪辑/导演台卡片）都启用 `stopPropagation()` 高亮，用户拖入到画布密集区域时会频繁落空。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（基于现状最小改动）：仅在 `CanvasEditor.handleDrop` 中读取 `e.dataTransfer.files` 并调用 `draftFromRealPath` | 代码量最小，约 20 行 | 浏览器无原生路径文件完全失效；缺少 `.csv`/`.tsv`/`.htable`/`.srt` 支持；`CanvasNodeShell` 仍吞掉剪辑/导演台卡片上的拖放；无悬停反馈 | 浏览器拖拽 PNG 无反应；拖入 CSV 失败；拖在 `DirectorNode` 上静默丢弃；拖入 `.tif` 命中 415 | 放弃 |
| 方案 B（推荐方案）：纯策略 `canvasDropPolicy` + 零依赖 `tableFileParser` + `useCanvasFileDrop` + `CanvasNodeShell` 按需拦截 + 纯 Token 反馈层 | 全支持格式双路径（原生零拷贝/字节上传）就绪；表格先落盘再入图并预填缓存；支持单/多文件网格布局与单步撤销；严格隔离弹窗、可填充节点与分屏 Chat | 新增 3 个源码模块与对应测试，需覆盖异步取消、目录过滤与 CSS Token 门禁 | 超过 2 MiB 或 5000 行的表格、`.xlsx`/`.pdf`/`.docx`、`.svg` 与文件夹会被显式拒收并告警 | 采用 |

### 证伪条件与最小验证

- 推翻条件：出现任意支持格式无法创建就绪节点、`.svg`/目录/超限文件被放行、产生 `blob:` URL、非接收节点吞掉拖放事件、可填充节点出现双层框线、分屏对话区被劫持，或 `omnimux-workflow` 既有单测/门禁回归失败。
- 最小实验：通过 `tableFileParser.test.mjs`、`canvasDropPolicy.test.mjs`、`tests/canvas-file-drop-nodes.e2e.test.mjs`（真实 `mediaBytesRoutes` + `tableRoutes` + `useCanvasStore` + JSDOM）与真实浏览器亮/暗双主题及 `390px` 窄屏拖拽演练验证全部边界。
- 原创与许可证声明：所有新增代码、RFC-4180 CSV/TSV 解析器、样式与测试均为原创实现，未复制任何第三方代码、图标或视觉资产。

## 目标用户旅程与验收标准

1. **AC-1（媒体双路径）**：图片（`.png/.jpg/.jpeg/.webp/.gif/.bmp/.avif/.heic/.heif/.tif/.tiff`）、视频（`.mp4/.webm/.mov/.mkv/.avi/.m4v`）、音频（`.mp3/.wav/.m4a/.aac/.flac/.ogg/.opus`）拖入画布自动创建 `nodeKind: 'import'`、`status: 'ready'` 的对应素材节点；有合法原生路径且属于 `localMedia.ts` 白名单（排除 `.svg`）走零拷贝 `LocalFileDraft`，否则（含无路径浏览器文件与 `.tif/.tiff/.heif`）走 `POST /assets/media-bytes`（≤ 100 MiB、魔数校验、`/file?rel=...&rev=sha256:...`、零 `blob:` URL）。
2. **AC-2（文本、字幕与 JSON 文档）**：`.txt/.md/.markdown/.srt`（≤ 256 KiB / 200,000 字符）创建 `status: 'ready'` 的 `text` 导入节点（`.srt` 带 `contentFormat: 'srt'`）；`.json` 创建 `document` 导入节点（有路径保留 `LocalFileDraft` 并在 ≤ 256 KiB 时预填 `documentText`，无路径在 ≤ 256 KiB 时直接以 `documentText` 创建就绪节点）。
3. **AC-3（表格原子落盘）**：`.htable/.csv/.tsv`（≤ 2 MiB、≤ 5,000 行、≤ 100 列）经解析校验后先 `PUT /omnimux-workflow/api/workspaces/:wsId/tables/:tableId` 成功落盘，再 `tableDocumentCache.seedSaved(...)` 并创建 `TableNode`（失败不建孤儿节点）。
4. **AC-4（布局、撤销与静默成功）**：单文件中心对齐松手坐标；多文件按最多 3 列网格无重叠排布；整批以 `undoStep: true` 原子提交并选中首节点，`Cmd/Ctrl+Z` 一次撤回；成功时不弹 `toast.success`。
5. **AC-5（节点协同、隔离与内部拖拽兼容）**：外部文件拖拽经过空白画布或非接收节点（`VideoCompositionNode`、`DirectorNode`、`ComfyPageNode`、`TableNode`、`GroupNode`）时显示画布虚线框与底部实底单行胶囊并在松手时新建节点；经过可填充 `MaterialNode` 或弹窗/侧栏时隐藏画布覆盖层让渡事件；绝不挂 `window` 级 `drop`/`dragover`；既有 `omnimux-asset` 与 `omnimux-canvas-node` 拖拽保持原行为。
6. **AC-6（拒收与取消）**：文件夹、`.svg`（`image/svg+xml`）、未知格式、空文本/空 CSV、损坏表格及超限文件被跳过/拒收并弹出清晰告警；混合批次跳过非法项仍提交合法项；切换 `workspaceId` 或卸载时中止在途请求，迟到回执不污染新画布。
7. **AC-7（视觉与双语门禁）**：新增 `.wf-canvas-drop-overlay` 100% 消费既有语义 Token（零裸 Hex/rgba、零 `backdrop-filter`、零 `transition: all`），覆盖亮/暗双主题、窄屏（`390px`/`640px`）与 `prefers-reduced-motion`，中英文 `drop.*` 文案无中点 `·`。

## 回归验证

### AssetsDrawer 阻塞选择器

- 输入范围：外部文件拖过已打开的 `AssetsDrawer` 根节点 `.wf-assets-drawer-root`、空白画布 `.react-flow__pane` 及弹窗等阻塞容器。
- 性质：`isDropTargetBlocked` 必须拦截 `.wf-assets-drawer-root` 防止画布拖入反馈层叠压在抽屉上方，且不匹配不存在的 `.wf-assets-drawer`。
- 属性用例：`plugins/plugins/omnimux-workflow/src/canvas/editor/utils/canvasDropPolicy.test.mjs`
- 撤回后失败：将 `BLOCKING_DROP_SELECTOR` 撤回为 `.wf-assets-drawer` 后运行 `node --import ./test-setup.mjs --test src/canvas/editor/utils/canvasDropPolicy.test.mjs`，`isDropTargetBlocked` 断言失败（`AssertionError: Expected values to be strictly equal: false !== true`，退出码 1）。
- 恢复后通过：恢复为 `.wf-assets-drawer-root` 后重跑同一命令，全部用例通过（退出码 0）。

### 写表请求取消与延迟注缓存

- 输入范围：在 `PUT /omnimux-workflow/api/workspaces/:wsId/tables/:tableId` 尚未返回时切换 `workspaceId` 或卸载画布。
- 性质：`saveWorkspaceTable` 必须透传 `AbortSignal` 使在途写表请求收到中止信号，且新工作区不新增节点、不提前写入 `tableDocumentCache`。
- 属性用例：`plugins/plugins/omnimux-workflow/tests/canvas-file-drop-nodes.e2e.test.mjs`
- 撤回后失败：撤回 `apiClient.ts` 中 `...(signal ? { signal } : {})` 透传后运行 `node --import ./test-setup.mjs --test tests/canvas-file-drop-nodes.e2e.test.mjs`，断言失败（`AssertionError: saveWorkspaceTable must receive AbortSignal`，退出码 1）。
- 恢复后通过：恢复透传并延迟 `seedSaved` 至 `applyCanvasInputMutation` 成功后重跑同一命令，断言 `abortedTableSignal.aborted === true` 且节点数不变，全部通过（退出码 0）。

### 非法 `.htable` JSON 拒收

- 输入范围：重命名为 `.htable` 的 `{}`、`{"hello":"world"}`、`columns: []` 以及非数组 `rows` 的 JSON 文本。
- 性质：`parseTableFileContent` 必须要求 `version === 1`、非空 `columns` 数组与合法 `rows` 类型，否则返回 `{ ok: false, reason: 'invalid' }`。
- 属性用例：`plugins/plugins/omnimux-workflow/src/canvas/editor/utils/tableFileParser.test.mjs`
- 撤回后失败：撤回 `parseHtableJson` 中 `version` 与 `columns`/`rows` 校验后运行 `node --import ./test-setup.mjs --test src/canvas/editor/utils/tableFileParser.test.mjs`，`{}` 被错误接受为 1 列空表（`actual: { ok: true, document: { title: 'empty-obj', ... } }`，退出码 1）。
- 恢复后通过：恢复严格校验后重跑同一命令（连同 `canvasDropPolicy.test.mjs` 与 `canvas-file-drop-nodes.e2e.test.mjs` 共 11/11 通过，退出码 0）。
