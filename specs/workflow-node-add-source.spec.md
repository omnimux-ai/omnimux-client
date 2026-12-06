# 规格：workflow_node_add 支持 source 媒体导入与非文本 content 报错 (#706)

## 背景与目标

`workflow_node_add` 当前只能创建空生成节点或手动编辑文本节点：
1. 缺少 `source` 参数，Agent 无法把本地媒体文件、公网/工作区 URL 或项目/全局资产库媒体直接导入画布节点，只能修改工程 JSON。
2. 传入 `tool: "import"` 但未填 `source` 时，节点仍遗留默认 `nodeKind: "generate"`，且缺乏显式导入态语义。
3. 对 `image` / `video` / `audio` 等非文本节点传入 `content` 时会静默忽略，给调用方制造「参数已生效」的假象。

本规格定义在共享主机侧媒体解析器基础上，为 `workflow_node_add` 补齐安全、可复用的 `source` 导入分支（本地路径 / URL / `assetId` / `fileId`）与严格参数校验，并保持与桌面导入（`buildImportedMediaData`）及执行/投影契约完全同源。

## 接口与行为契约

### 1. 参数与互斥规则
- 新增可选参数 `source`：支持对象 `{ path?, url?, assetId?, fileId? }`（运行期亦兼容单个字符串简写）。
- 当 `material_type !== 'text'` 且传入 `args.content !== undefined` 时，直接返回 `{ error: 'invalid-args', message: '...' }`，禁止静默忽略，且画布节点数与版本号不变。
- 当传入 `args.source !== undefined` 时：
  - 若 `material_type === 'text'` → 返回 `invalid-args`（文本节点使用 `content`）。
  - 若显式传入 `tool` 且 `tool !== 'import'` → 返回 `invalid-args`。
  - 若同时传入 `prompt` → 返回 `invalid-args`。
  - 缺省 `tool` 时自动解析为 `'import'`。
- 未传 `source` 但显式指定 `tool: 'import'` 且 `material_type !== 'text'` 时，写入 `nodeKind: 'import'`、`selectedTool: 'import'`、`status: 'empty'`；若同时传非空 `prompt` 则返回 `invalid-args`。

### 2. 共享媒体解析器 (`mediaSourceResolver.ts`)
- **本地路径 (`path`)**：异步 `realpath` + `stat` + `withRegularFile` + `detectMimeFromHandle` 魔数嗅探；拒绝相对路径、NUL、`blob:`、敏感路径（`.ssh`/`.aws`/`.gnupg`/`.env`/`/etc` 等）、SVG/HTML/脚本（`unsupported-media`）及跨模态文件（`invalid-args`）；复用 `buildImportedMediaData` 写入 `nodeKind: 'import'`、`selectedTool: 'import'`、`status: 'ready'`、`isMissing: false`、`mediaUrl`、`realPath`、`mimeType`、`sizeBytes`、`fileSize` 及含 `mimeType`/`sizeBytes` 的 `mediaAssets`。
- **URL (`url`)**：拒绝 `blob:`、`data:`、`javascript:`、`file:`、`vbscript:` 与内嵌凭据；支持同工作区 `/omnimux-workflow/api/workspaces/<ws>/file?rel=...`（校验工作区边界、文件存在性及模态匹配）与公网 `http(s)://`（复用 `isSafeHttpUrlLexical` 拒绝私网/环回/元数据主机，校验扩展名模态），写入 `nodeKind: 'import'`、`mediaUrl`、`mediaAssets`、`mimeType`、`sizeBytes`。
- **资产引用 (`assetId` / `fileId`)**：先查项目私有资产账本（`assetsStore.get` + `resolveProjectFile`），命中则写入 `relativePath`、`assetId`、`mediaUrl`、`mimeType`、`sizeBytes` 与 `mediaAssets`；未命中时回退查询全局资产库（`fetchLibraryDetail`），按 `fileId` 或模态筛选唯一文件后校验物理文件并附带 `assetId` / `fileId`（多文件缺 `fileId` 报 `ambiguous-asset`）。

### 3. 契约同步
- 同步更新 `plugins/plugins/omnimux-workflow/src/workflow/agent/agentTools.ts` 的 `WORKFLOW_PROMPT` 与 `plugins/docs/contracts/plugin-agent-tools-inventory.md` 中 `workflow_node_add` 描述，保证 `verify:tools` 与 `test:agent-tools -- --budget` 通过。

## 假设

假设通过异步 `mediaSourceResolver.ts` 复用 `buildImportedMediaData`、`isSafeHttpUrlLexical` 与 `detectMimeFromHandle` 为 `workflow_node_add` 写入标准的 `nodeKind: 'import'`、`mediaUrl`、`mediaAssets`、`mimeType` 与 `sizeBytes` 字段，能够让 Agent 创建的导入节点在画布展示、下游连线兼容性判定与 `importExecutor` 执行透传上与界面手动导入完全一致，同时在不阻塞宿主主线程的前提下拦截非文本 `content`、敏感路径、SSRF 主机、不安全 MIME 与跨模态文件。

## 证伪方式

以下任一可观测结果即证明上述假设不成立：
1. 调用 `workflow_node_add` 传入 `content` 到 `image`/`video`/`audio` 节点未返回 `invalid-args` 错误，或 `tool: 'import'` 仍留下 `nodeKind: 'generate'`。
2. 通过本地路径、公网 URL、项目 `assetId` 或资产库 `assetId+fileId` 导入媒体后，节点缺少 `nodeKind: 'import'`、`mediaUrl`、`mediaAssets`、`mimeType` 或 `sizeBytes`，或下游连线与 `workflow_run` 无法识别该节点产物。
3. 传入 `.env`/`.ssh`、`.svg`、`http://127.0.0.1/...`、`blob:` 或跨模态文件未被安全边界拒绝。
4. 可执行验证命令：`corepack pnpm --dir plugins --filter omnimux-workflow run build`、`corepack pnpm --dir plugins --filter omnimux-workflow run typecheck`、`corepack pnpm --dir plugins --filter omnimux-workflow test`、`corepack pnpm --dir plugins run verify:tools`、`corepack pnpm --dir plugins run test:agent-tools -- --budget`、`node scripts/workspace-check.mjs --check`。
