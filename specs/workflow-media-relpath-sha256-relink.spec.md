# 规格：导入媒体节点落盘保留 relPath / sha256 与自愈重定位

## 目标

解决工作流画布保存时 `persistSanitize.ts` 剥离绝对路径 `realPath` 后、仅留 `mediaUrl` 而缺少持久 `relPath` 与内容哈希 `sha256` 导致源文件在项目内移动/重命名后永久断链的问题（Issue #711）；同时在画布与宿主层补齐异步 `sha256` 采集、有界按内容哈希自愈重定位服务、受鉴权保护的重定位路由与启动探测自动恢复链路。

## 范围与契约

1. **共享持久字段与纯辅助函数（`shared/localMedia.ts`、`shared/graph/materialNode.ts`、`shared/graph/nodeInputSource.ts`、`workflow/execution/executionMediaSource.ts`）**：
   - 规范化辅助：`normalizeSha256`（仅接受 64 位十六进制并统一小写）、`normalizeSafeRelPath`（拒绝绝对路径、Windows 驱动器、UNC、`..`/`.`/空段、`blob:` 与 NUL，返回项目相对 POSIX 路径）、`projectRelativePathFromUrl`、`extractProjectFileRevisionDigest`。
   - `buildImportedMediaData` 与 `MaterialNodeData` / `InputMediaAsset` 支持并同步写入 `relativePath`、`relPath`（同值镜像，向后兼容现有 `relativePath` 消费方）与 `sha256`（节点顶层与 `mediaAssets[0]` 同源）；当 `rel && workspaceId` 同时具备时 `mediaUrl` 派生带 `?rev=sha256:...` 的工作区文件 URL。
   - `collectRealPaths` 对已剥除 `realPath` 的外部本地导入节点（无合法 `relPath`/`relativePath`）回退从 `mediaUrl`（`/api/local-file?path=...`）提取探测路径；`applyLocalMediaProbe` 默认仅在节点异常恢复/失联时更新状态（需显式开启 `backfillDigest: true` 才回填 `sha256`，避免打开旧工作区时静默标脏），仅在字段真实变化时分配新节点引用。
   - 新增 `collectRelinkableMediaTargets` 与 `applyWorkspaceMediaRelink`：纯状态机处理 `ok`、`relinked`、`missing`、`mismatch` 四态；`ok` 默认只恢复异常态（不自动回填旧快照元数据），`relinked` 保留生成节点原有 `nodeKind`/`selectedTool`/`content` 不被改写为 `import`，并清理陈旧 `realPath`/`real_path`、`isMissing`/`fileMissing`/`fileCorrupted`/`isOffline`/`probeStatus` 与同步更新 `relativePath`、`relPath`、`sha256`、`mediaUrl` 与 `mediaAssets[]`。
2. **持久化消毒与快照契约（`canvas/bridge/persistSanitize.ts`、`workflow/workspace/snapshotSchema.ts`）**：
   - `persistSanitize.ts` 保持剥离 `realPath`、`real_path`、`blob:` 及 `mediaAssets[].path` 绝对路径。
   - 当存在合法相对路径（取自 `relativePath ?? relPath`）时，同步落盘 `relativePath` 与 `relPath` 以及有效 `sha256`（优先显式 `sha256`，其次同工作区同文件已验证 `mediaUrl` 的 `rev` 摘要）至节点与 `mediaAssets[]`；若不存在 `relPath` 但存在外部导入测得的合法 `sha256`，同样保留 `sha256` 不丢弃。对非法 `relPath`/`relativePath` 或畸形 `sha256` 予以剥离。
   - `snapshotSchema.ts` 校验非空 `relativePath`/`relPath`（禁止路径穿越与绝对路径）、校验冲突（双字段同在时必须规范化一致）、校验非空 `sha256` 为 64 位 hex 并统一小写、并把单侧 `relativePath`/`relPath` 自动镜像为双字段（兼顾老快照与测试直写 `realPath` 夹具的向后兼容）。
3. **导入 / 入库 / 探测异步采集 `sha256`**：
   - `workflow/agent/mediaSourceResolver.ts` 在解析本地绝对路径与工作区项目文件时通过 `readMediaContentDigest` 异步计算 `sha256`；当 `resolveProjectRoot(workspaceId)` 可用且本地文件严格位于项目物理根内部（拒绝符号链接逃逸）时，直接生成 `relativePath`、`relPath`、`sha256` 与 `projectFileMediaUrl`，不写 `realPath`；外部路径保留 `realPath` 同时写入 `sha256`。
   - `workflow/agent/agentWriteTools.ts` 接入 `resolveProjectRoot: deps.resolveAssetsRoot` 并在 `CLEARED_MEDIA_NODE_DATA` / `isRelinkEligible` 中补齐 `relPath` 与 `sha256`。
   - `workflow/execution/persistGeneratedArtifact.ts` 在返回 DTO 中补齐 `relPath` 与 `sha256`。
   - `POST /omnimux-workflow/api/local-file/probe` 支持 `includeDigest?: boolean`（单文件字节上限 `MAX_PROBE_DIGEST_BYTES = 256 MiB`），由 `readMediaContentDigest` 异步计算 `sha256`；画布端 `probePickerDrafts.ts` 与 `resourcePickerPolicy.ts` 在主动选择导入文件时开启 `includeDigest: true` 将 `sha256` 与 `relPath` 写入导入节点与 `mediaAssets[]`；并在替换/重连/重新生成覆盖写回时显式清除陈旧 `relPath`、`sha256` 与旧状态字段。
4. **有界自愈重定位服务、受保护路由与启动恢复**：
   - 新增 `workflow/media/mediaRelinkService.ts`：服务端按 `resolveAssetsRoot(workspaceId)` 解析工作区项目根，依次执行：
     1. 阶段一：直接校验 `relPath`（经 `resolveProjectRelPath`、`hasBlockedPathSegment` + `resolveSafeProjectPath(..., { rejectSymlinks: true })` 与 `readMediaIntegrity` + 二进制魔数/UTF-8 BOM 与注释后置 HTML/XSS 拦截）；
     2. 阶段二：账本 `assetsStore` 快路径按 `sha256`/`assetId` 复核（同样过 `hasBlockedPathSegment`、`rejectSymlinks: true` 与内容摘要核验）；
     3. 阶段三：有界递归目录扫描（限制最大深度 `DEFAULT_RELINK_MAX_DEPTH = 8`、最大访问条目 `DEFAULT_RELINK_MAX_ENTRIES = 4000`、最大哈希候选文件 `DEFAULT_RELINK_MAX_HASH_CANDIDATES = 128`、最大单文件 `512 MiB`），跳过 `.git`/`.omnimux`/`node_modules`/`.env*` 与**所有符号链接（目录与文件）**，超深子树仅跳过该子树而不中止同层其他目录搜索，拦截 `.svg`/HTML/脚本与魔数不匹配文件，按文件名/目录优先级确定性择优，触顶标记 `truncated: true`。支持 `apply: true` + `expectedVersion` 乐观锁（严格校验期望版本且无实际节点变化时不空转递增版本号）原子写回工作区快照。
   - 新增 `POST /omnimux-workflow/api/workspaces/:id/media/relink`（`workflow/routes/mediaRelinkRoutes.ts`、`shared/api.ts`）：挂载于 `registerWorkflowRoutes`（`auth: 'required'` + `authorizeHostRequest`），并执行同源校验与严格字段白名单校验（拒绝客户端传入 `searchRoot` / `realPath` / `path` 等越权字段）。
   - `canvas/hooks/useCanvasBoot.ts` 在就绪后先只读探测外部本地路径（不开启 `includeDigest`、不回填旧快照），再调用工作区重定位接口按需恢复真实缺失或移位文件（`apply: false` 按需更新内存画布且健康旧节点保持原引用不标脏）。

## 假设

1. 将合法相对路径（`relPath` 与 `relativePath` 镜像）及 64 位小写 `sha256` 同时持久保存在导入媒体节点与 `mediaAssets[]`（而继续剥离 `realPath`），既不会破坏现有 `persistSanitize` 隐私/无脏签契约，又能为跨重开、跨目录迁移提供精确内容指纹。
2. 当项目源文件在项目根内被移动或重命名后，通过纯宿主侧 `mediaRelinkService`（结合 `assets.json` 快路径与有界、拒绝符号链接、魔数校验的按内容哈希扫描）与受鉴权保护的 `:workspaceId/media/relink` 路由，可以在严格遵守根目录包含与防逃逸边界的前提下自动重连媒体节点而不暴露任意磁盘路径或引入 DoS 风险。
3. 画布启动探测在无迁移/无缺失时保持对象引用不变，不会触发自动保存或 409 版本冲突。

## 证伪方式

以下任一情况即证伪上述假设：
1. 节点经 `sanitizeNodes` 或 `workspaceSnapshotSchema` 持久化往返后，仍残留 `realPath`/`real_path`，或丢失 `relPath` / `relativePath` / `sha256`，或放行路径穿越（`../`）、绝对路径与畸形 `sha256`。
2. 源文件移动到工作区项目根内其他子目录并重命名后，调用 `relinkWorkspaceMedia` 或启动恢复无法通过 `sha256` 定位并更新 `relPath`/`mediaUrl`/`mediaAssets[]` 为 `ready`，或内容已被篡改时未报 `mismatch` / 未标记损坏。
3. 项目内存在指向项目根外部的符号链接文件/目录（即便内容 `sha256` 相同）、伪装 `.svg`/HTML、越界深度/海量文件、请求体夹带 `searchRoot`/`realPath`、未鉴权/跨站请求时，路由或服务未能 fail-closed 拦截或越界访问。
4. `build:all`、`typecheck`、`omnimux-workflow` 全量测试、`test:agent-tools`、`verify-public-boundaries` 或 `verify-plugin-boundaries` 任一失败。
