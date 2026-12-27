# 工作流画布媒体项目持久化与离线恢复（阶段 1）

## 假设

画布中所有新进入或新产出的媒体文件（社媒链接提取的视频/封面/轮播图与音频、视频片段截图、提取音频、深度视频、分镜表抽帧配图，以及桌面端粘贴、拖拽、导入、替换和重新链接的本地文件）都应当原子写入当前项目目录（`assets/imported/` 或 `artifacts/`）并登记到 `.omnimux/assets.json`，节点统一保存项目相对路径、SHA-256 指纹、素材 ID 以及带 `rev=sha256:...` 的项目文件 URL。单文件流式上传上限提升至 500 MB（超时 300s），避免大视频在粘贴/拖拽/导入时被拒或只留外部路径引用。全局 `$DSH_HOME/omnimux/workflow/media` 仅作下载/转码临时中转，不得成为长期存储位置。同时，启动体检与预览加载失败需要接管旧缓存路径及加载异常，并以可操作的离线恢复卡片替代黑框或原生裂图。

## 证伪方式

1. 通过真实 `mountWorkflowHost` 绑定项目根后，依次调用 `extract-video`（单视频含封面与图文轮播）、`capture-frame`、`extract-audio`、`video-depth`、`storyboard-video` 五个服务端端点，随后物理删除整个临时 `mediaDir`：所有返回的文件 URL（含分镜表附件）必须仍可 HTTP 200 读取、文件实际存在于 `<ProjectRoot>/assets/imported/` 或 `<ProjectRoot>/artifacts/`、且已写入 `.omnimux/assets.json`。若任一端点仍依赖 `mediaDir` 或缺少 `relativePath`/`sha256`/`assetId` 则判定失败。
2. 对粘贴、画布拖拽、节点卡片拖拽、工具栏/侧栏导入、空节点/弹窗导入与离线重链入口运行单测与策略测试：带本机绝对路径的媒体文件必须全部走 `upload-media`（≤500 MB）或受控 `assets/ingest` 拷贝入项目目录，不得只写入裸 `realPath`。
3. 在浏览器渲染测试与 E2E 中模拟预览 URL 404/加载失败与旧 `/omnimux-workflow/media/` 缺失：节点必须自动切换为脱机恢复卡片，显示「重新提取 / 重新截取 / 重新生成」与「重新链接」，不露出原生裂图文字或死黑框；亮/暗主题均使用 `--dsw-alias-*` Token，不含裸色或中点分隔符。

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：architecture
- 决策边界：统一 `omnimux-workflow` 阶段 1（P0）全部媒体落盘、500 MB 流式上传与离线恢复契约；不改动 `app/deepseek-harness` 子模块，不削弱 `importSelection` 与符号链接/魔数安全边界，未绑定项目的裸测试夹具保持向后兼容（`resolveAssetsRoot` 返回 `null` 时 `persistProjectMedia` 返回 `null`）。

### 对标 1：仓内 AI 生成产物持久化（`persistGeneratedArtifact.ts`）

- 来源：`plugins/plugins/omnimux-workflow/src/workflow/execution/persistGeneratedArtifact.ts`
- 固定版本：`c1d964578f6ff50ad04d029e8e1414eaf4d67353`
- 证据引用：`persistGeneratedArtifact()` 与 `assetsStore.registerGenerated()` 已将 AI 生成媒体原子写入 `<ProjectRoot>/artifacts/`，计算 SHA-256，返回 `projectFileMediaUrl(workspaceId, relativePath, digest)` 并登记到 `.omnimux/assets.json`。
- 证据等级：source-read
- 许可证核验：本仓自有源码（AGPL-3.0），仅沿用仓内既有模式，未复制任何第三方代码或资产。
- 借鉴点：复用同一套项目桶划分（`assets/imported/` 与 `artifacts/`）、内容指纹 URL、无符号链接受管目录校验、`assetsStore.registerGenerated` 账本登记以及 `disk-space-insufficient` 余量守卫。
- 不采用及原因：不把所有外部导入/社媒提取素材混入 `artifacts/`，因为用户可感知的来源语义区分「导入素材」与「衍生/生成产出」；也不在 `persistProjectMedia` 中保留 `EXDEV` 外的静默吞错或跳过 SHA-256 去重。
- 反面样本或已知限制：`persistGeneratedArtifact` 仍使用同步 `mkdirSync`/`renameSync` 且按文件名去重，无 SHA-256 重复内容复用；新建 `persistProjectMedia.ts` 改为异步文件 I/O 并支持同桶 SHA-256 去重。

### 对标 2：仓内受控流式媒体写入（`MediaBytesIngest.ts`）

- 来源：`plugins/plugins/omnimux-workflow/src/workflow/ingest/MediaBytesIngest.ts`
- 固定版本：`c1d964578f6ff50ad04d029e8e1414eaf4d67353`
- 证据引用：`ingestMediaBytes()` 通过异步 `open(O_CREAT|O_EXCL|O_NOFOLLOW)` 流式落盘、魔数嗅探拦截 SVG/HTML、SHA-256 校验与硬链接原子发布，写入 `<ProjectRoot>/assets/imported/`。
- 证据等级：source-read
- 许可证核验：本仓自有源码（AGPL-3.0），仅沿用仓内既有模式，未复制任何第三方代码或资产。
- 借鉴点：粘贴与拖拽（含 Electron 桌面端带本地路径的文件）统一复用 `importMediaBytes` → `POST /assets/media-bytes` 流式通道，避免在 HTTP 写接口直接暴露客户端任意路径，同时把上限统一提升到 500 MB / 300s。
- 不采用及原因：不放宽 `POST /assets/ingest` 的 `importSelection` 校验，也不将 `media-bytes` 改回同步整块读内存，以免绕过安全边界或在大视频时造成 OOM。
- 反面样本或已知限制：当前上限为 100 MB / 60s，且 `assertDiskSpace` 固定预检 64 MB；提升到 500 MB 后须结合有效 `Content-Length` 做预检并在 `timeoutMs` 内完成流式写入。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（基于现状最小改动：仅修 `videoExtraction` 和 `videoFrameCapture`） | 改动面小，可快速覆盖两张截图的报错 | 音频提取、深度视频、分镜抽帧与桌面端粘贴/拖拽/导入仍留隐患，后续换目录/清缓存照样失效 | 拖拽微信临时视频后原文件被清，或移动项目目录导致分镜缩略图全部裂图 | 放弃 |
| 方案 B（推荐方案：统一 `persistProjectMedia` + 5 类服务端落盘 + 6 类本地入项目 500 MB + 离线体检与恢复卡片） | 项目文件夹完全自包含，所有 P0 入口行为一致，并覆盖存量旧缓存失效的可见提示与一键重提/重截 | 项目文件夹体积增加，拷贝大视频需一定写入时间（由 SHA-256 同桶去重缓解） | 超 500 MB 的超长原片被流式上限拒绝并提示；已丢失的旧缓存须从上游重新提取 | 采用 |

### 证伪条件与最小验证

- 推翻条件：若在 Electron/WebServer 下 500 MB 流式上传触发硬超时或 `POST /api/pick` 经 `dshDesktop` 选中的文件无法通过 `importSelection` 完成 `POST /assets/ingest`，须暂停并重新设计受控通道；若任一 A 类测试删除 `mediaDir` 后无法读回 200 则回退修补。
- 最小实验：先落地 `persistProjectMedia.ts` 及对应单测，再接入 5 类服务端路线并跑 `projectMediaPersistence.test.mjs`（含删除 `mediaDir` 断言）。
- 原创与许可证声明：全部为本仓原创实现，仅复用仓内既有组件与工具，未复制任何第三方代码或视觉资产。

## 回归验证

### 统一项目落盘通道与 5 类服务端能力

- 输入范围：项目绑定工作区下通过 `extract-video`（单视频含封面、TikTok 图文轮播含 M4A 背景音频）、`capture-frame`、`extract-audio`、`video-depth`、`storyboard-video` 产生的全部媒体，并含 `persistProjectMedia.test.mjs` 覆盖的符号链接、路径穿越、同桶 SHA-256 去重、磁盘余量不足与 HTML/SVG/UTF-16 BOM 伪装样本。
- 性质：所有产物文件均物理落在项目目录（`assets/imported/` 或 `artifacts/`）并登记到 `.omnimux/assets.json`，节点与响应携带 `relativePath`/`relPath`/`sha256`/`assetId` 与项目文件 URL；物理删除全局 `mediaDir` 后仍可通过真实 HTTP 服务返回 200 及原始字节；非法路径/符号链接/伪装载荷全部拒绝。
- 属性用例：`plugins/plugins/omnimux-workflow/src/workflow/routes/projectMediaPersistence.test.mjs`
- 撤回后失败：在 `persistProjectMediaFile` 临时提前返回 `null` 后运行 `node --test src/workflow/routes/projectMediaPersistence.test.mjs`，2 个用例全部失败，均抛出 `AssertionError [ERR_ASSERTION]: The "string" argument must be of type string. Received type undefined (undefined)`（`actual: undefined`，`expected: /^artifacts\//` 与 `assets/imported/`），退出码 1。
- 恢复后通过：恢复 `persistProjectMediaFile` 后运行同一命令，2 个用例全部通过（`tests 2, pass 2, fail 0`），退出码为 0。

### 桌面端粘贴/拖拽/上传全量拷贝入项目与 500 MB 上限

- 输入范围：带本机绝对路径与不带本机路径的图片/视频/音频文件，以及边界体积（`500 MB`、`500 MB + 1 byte`）、有效 `Content-Length` 磁盘余量预检与 SVG/目录/超限文本样本；策略路由由 `canvasPastePolicy.test.mjs` 与 `canvasDropPolicy.test.mjs` 同步覆盖。
- 性质：所有受支持媒体文件均经 `upload-media`（`importMediaBytes`）或受控 `assets/ingest` 写入项目 `assets/imported/`，不再仅保留裸外部 `realPath`；单文件流式上限为 `500 * 1024 * 1024` 字节（超时 `300_000 ms`），`declaredLength` 在流式写入前触发 `disk-space-insufficient` 预检。
- 属性用例：`plugins/plugins/omnimux-workflow/src/workflow/mediaBytes.test.mjs`
- 撤回后失败：将 `MEDIA_BYTES_SAVE_LIMITS.bytes` 临时回退为 `100 * 1024 * 1024` 后运行 `node --test src/workflow/mediaBytes.test.mjs`，触发 `AssertionError [ERR_ASSERTION]: Expected values to be strictly equal`（`actual: 104857600`，`expected: 524288000`），退出码 1（1 项失败、6 项通过）。
- 恢复后通过：恢复为 `500 * 1024 * 1024` 后运行同一命令，全部通过（`tests 7, pass 7, fail 0`），退出码为 0。

### 旧缓存启动体检、预览报错兜底与离线恢复交互

- 输入范围：携带缺失旧 `/omnimux-workflow/media/` URL、失效 `previewUrl` 或 `video_extraction`/`video_frame_capture`/`audio_extract`/`video_depth` 来源标记的画布节点。
- 性质：启动体检识别缺失旧缓存并标记脱机；`MediaPreview` 的 `<img>`/`<video>` `onError` 自动切换到 `OfflineCardBody`；衍生节点展示「重新提取 / 重新截取 / 重新生成」与「重新链接」，普通脱机节点仅展示「重新链接」，新增样式仅使用白名单 `--dsw-alias-*` Token 且不含中点分隔符。
- 属性用例：`plugins/plugins/omnimux-workflow/tests/media-persistence-recovery.e2e.test.mjs`
- 撤回后失败：临时移除 `MediaPreview.tsx` 中 `<img>` 的 `onError={() => onMediaError?.()}` 后运行 `node --test tests/media-persistence-recovery.e2e.test.mjs`，触发 `AssertionError [ERR_ASSERTION]: broken img must disappear after error`（`actual: true`，`expected: false`），退出码 1（1 项失败、3 项通过）。
- 恢复后通过：恢复 `onError` 后运行同一命令，4 个用例全部通过（`tests 4, pass 4, fail 0`），退出码为 0。

## 旧标准变更

以下既有测试原先断言「本地路径零拷贝直存 `realPath`」「旧依赖数组字面量」或旧回调命名，与用户已拍板的「本地文件全部拷贝进项目目录、单文件上限 500 MB」及预览失败降级契约冲突，现同步更新断言为新契约：

- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/MaterialNode/materialNodeReplaceState.test.mjs` :: `MaterialNode 契约：顶部操作栏（pillActions）在生成状态下不提供 replace-media`
  原断言匹配 `useMemo` 依赖数组中的 `isOffline`；因预览加载失败也需自动切换到脱机态，依赖项收拢为 `effectiveOffline`，更新正则同时兼容 `effectiveOffline` 与 `isOffline`，保留 `isGenerating` 防重入约束。
- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/ResourcePickerModal/ResourcePickerModal.test.mjs` :: `本地导入走系统选择器 + 带 path 的拖拽，不写 blob`
  原断言检查 `LocalUploadPane.tsx` 含 `nativePathOf`；现所有本地选择器与拖拽统一走 `ingestPickedPathsToProjectDrafts` / `uploadFileToProjectDraft` 拷贝进项目目录，故改断言新持久化入口并继续禁止 `createObjectURL` / `objectUrl`。
- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/ResourcePickerModal/ResourcePickerModal.test.mjs` :: `源码契约：MaterialNode / LocalUploadPane 不得把 createObjectURL 写入节点`
  原断言检查 `MaterialNode/index.tsx` 含 `nativePathOf` 与 `const handleImportFile`；现改为异步批量上传入口 `handleImportFiles` 并调用 `uploadFileToProjectDraft`，继续禁止 `createObjectURL` 与裸 `mediaUrl: url`。
- `plugins/plugins/omnimux-workflow/src/canvas/editor/utils/canvasDropPolicy.test.mjs` :: `classifyDroppedFiles: routes all supported formats, rejects SVG/unknown/oversized, falls back tif/tiff/heif to upload`
  原断言预期带 `nativePath` 的 `hero.png` 返回 `local-media` 且 `params.json` 返回 `local`；现所有拖入媒体统一经 `upload-media` 拷贝进项目，`json` 统一走内联文档文本，SVG/目录/超限拒收断言保持不变。
- `plugins/plugins/omnimux-workflow/src/canvas/editor/utils/canvasPastePolicy.test.mjs` :: `extractClipboardSnapshot & classifyClipboardSnapshot: respects priority, skips Finder filename text, handles batches and limits`
  原断言预期带 `nativePath` 的 `demo-reel.mp4` 返回 `local-media` 及外部 `realPath`；现统一返回 `upload-media`（`materialType: 'video'`，`displayLabel: 'demo-reel'`），画布令牌优先与忽略 Finder 伴随文件名断言保持不变。
- `plugins/plugins/omnimux-workflow/tests/canvas-file-drop-nodes.e2e.test.mjs` :: `覆盖原生零拷贝/字节上传/文本字幕/JSON/表格落盘/混合撤销/切工作区取消/内部拖拽兼容`
  原断言要求原生路径零上传（`getUploadCount() === 0`）；现要求所有拖入媒体拷贝进项目 `assets/imported/`（原生图片计入 1 次上传、总上传数 6，且清空 `realPath`），其余格式与撤销/切工作区/内部拖拽兼容断言全部保留。
- `plugins/plugins/omnimux-workflow/tests/canvas-paste-nodes.e2e.test.mjs` :: `覆盖文本/文件/.md/无路径媒体字节上传/本地文件/守卫/画布优先/单步撤回与持久化往返`
  原断言要求带宿主机路径的图片跳过上传并保留 `realPath`；现改用独立字节验证该路径也写入 `assets/imported/` 且不留 `realPath`（账本与目录各 4 项），忽略 Finder 文件名、单步撤销与安全负例断言全部保留。
- `plugins/plugins/omnimux-workflow/src/canvas/editor/hooks/asyncImports.runtime.test.mjs` :: `native fill uses current gateway and native path; cancellation and network error stay distinct`
  原用例断言填充导入节点写入裸 `realPath`；现改断言经 `ingestWorkspaceAssets` 拷贝入 `assets/imported/B.png` 且清空 `realPath`，保留取消与网络错误区分。
- `plugins/plugins/omnimux-workflow/src/canvas/editor/hooks/asyncImports.runtime.test.mjs` :: `node import and replacement write only one file to the existing node`
  原用例断言替换写入 `realPath`；现改断言写入 `relativePath: 'assets/imported/...'` 且不留 `realPath`，单文件限制断言保持不变。
- `plugins/plugins/omnimux-workflow/src/canvas/editor/hooks/asyncImports.runtime.test.mjs` :: `native canvas import keeps a Windows network path for the node and media URL`
  原用例断言保留 Windows UNC `realPath` 与 `path=` 查询参数；现改断言拷贝进 `assets/imported/` 并返回 `rel=` 项目文件 URL。
- `plugins/plugins/omnimux-workflow/src/canvas/editor/hooks/asyncImports.runtime.test.mjs` :: `local pane ignores selection after closing, while a new selection still adds native paths`
  原用例断言新增草稿带 `realPath`；现改断言通过项目入库返回 `relativePath: 'assets/imported/new.png'`，关闭后忽略迟到选择断言不变。
- `plugins/plugins/omnimux-workflow/src/canvas/editor/hooks/asyncImports.runtime.test.mjs` :: `named slot opens the desktop file input with its extensions and available count`
  原用例断言无原生路径时 toast `picker.needPath`；现支持直接走 `importMediaBytes` 上传拷贝进 `assets/imported/track.mp3`，扩展名与数量限制断言不变。
- `plugins/plugins/omnimux-workflow/src/canvas/editor/hooks/asyncImports.runtime.test.mjs` :: `named slot uses the shared picker with its extensions, count and metadata probe`
  原用例断言客户端再次调 `probeLocalFiles` 并带 `realPath`；现由服务端入库/流式接口直接完成魔数校验，断言 `relativePath`、`size` 及扩展名过滤保持不变。
- `plugins/plugins/omnimux-workflow/src/canvas/editor/hooks/asyncImports.runtime.test.mjs` :: `drawer native canvas import drops A response and inserts only B selection`
  原用例断言插入条目带 `real_path: '/B.png'`；现改断言插入条目带 `relative_path: 'assets/imported/B.png'` 与 `workspaceId: 'B'` 且无 `real_path`，跨工作区丢弃旧响应断言不变。
