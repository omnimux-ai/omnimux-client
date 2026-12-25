# 画布节点工具栏「保存」与右键菜单「打开文件位置」（Issue #1187）

## 假设

1. 将资源型画布节点（`video` / `image` / `audio` / `document` / `text` / `video_composition` / `table`）的本地保存操作收敛至统一纯图标按钮（`FloatingTopPill` 次区 `section: 'secondary'`，分割线右侧与「添加到会话」并排，`title` / `aria-label` 为「保存」/ `Save`），并经由 `nodeFileActions.ts` 分流桌面端 `window.dshDesktop.fileActions.save({ mode: 'saveAs' })`（同源先转 `Blob` + `ObjectURL`）与浏览器 `<a download>`，可以解决 Electron `dsh-app://` 下裸 `<a download>` 403 问题，且不挤占 350px 标准视频节点主操作区。
2. 在单节点右键菜单（`ContextMenu.tsx`）的「粘贴」与「删除」之间增加「打开文件位置」（仅对 `material` / `video_composition` / `table` 展示；无本地文件、离线或生成中置灰禁用），并通过新增受控端点 `POST /omnimux-workflow/api/workspaces/:id/node-file-reveal`（同步兼容 `/dsh-workflow` 前缀）执行跨平台文件管理器定位，路径解析与验证全部采用 `node:fs/promises`（不调用同步 `assetsStore.resolveProjectFile`；`store.get(workspaceId)` 沿用既有 `WorkspaceStore` 契约），在满足 `plugin-security-boundaries.md` 的前提下支持项目文件、工作流媒体目录、已持久化节点本地导入媒体及 `.htable` 表格文件定位（拒绝请求体直传 `localPath`）。

## 证伪方式

1. **工具栏布局证伪**：在 `DEFAULT_PILL_MAX_WIDTH = 424`、`PILL_NODE_OVERHANG = 40` 下，若 350px 视频节点 `4 主胶囊 + 分割线 + 保存图标 + 添加到会话图标` 任一项折进「更多」菜单，或 200px 窄节点溢出折叠失败、出现视觉裁切，则假设 1 布局部分失败。
2. **保存链路证伪**：若在桌面端（`dshDesktop.fileActions.save` 可用）点击同源资源保存仍直接传入 `dsh-app://` 协议被拒、取消对话框仍弹成功 Toast、未释放 `blob:` URL，或在浏览器端导出表格 CSV 缺少 UTF-8 BOM 导致中文乱码，则假设 1 保存部分失败。
3. **安全与定位证伪**：若 `node-file-reveal` 在未鉴权/跨源/路径穿越（`..`）/符号链接逃逸/TOCTOU 替换/敏感路径（`.ssh`/`.env`/`/etc`）/非媒体扩展名（`.sh`/`.exe`）下仍调用系统命令，或在源码中出现同步文件 I/O（`realpathSync`、`openSync`、`statSync` 等），则假设 2 失败。
4. **运行态证伪**：在工作树真实浏览器亮/暗双主题中检查悬浮胶囊与打开态右键菜单，若出现透底、错位、文案缺失或禁用项误触发请求，则需修复复验。

## 开源对标与方案决策

- 决策级别：L2-Light
- 决策类型：ux-paradigm
- 决策边界：仅在 `omnimux-workflow` 插件内统一画布资源型节点的工具栏「保存」纯图标动作与单节点右键菜单「打开文件位置」功能，不修改 `app/` 桌面壳代码与官方 DSH 子模块；要求桌面端弹出系统「另存为」对话框、浏览器端触发下载、跨平台受控定位本地文件并满足安全边界与亮/暗双主题无溢出验收。

### 对标 1：本仓 `omnimux-assets` 文件定位路由

- 来源：`plugins/plugins/omnimux-assets/src/http-routes.js`
- 固定版本：`c68328fd0c16c5b10e0a93ef5c95937762a3dc2e`
- 证据引用：`plugins/plugins/omnimux-assets/src/http-routes.js#L669-L697`（`revealRoute`）与 `plugins/plugins/omnimux-assets/src/client/locales.js#L291-L292`（`browse.revealLocation`）
- 证据等级：source-read
- 借鉴点：复用「打开文件位置」/ `Show in Folder` 统一命名、同源写校验（`assertLocalWrite`）、`shell: false` 原生命令调用与路径包含校验语义，以及成功不弹多余 Toast、失败明确提示的反馈口径。
- 不采用及原因：不直接复用 `revealRoute` 本身，因为其强绑定全局资产库 `library.resolveEntryPath` 且仅实现 macOS（非 darwin 返回 501），无法直接定位工作流画布的项目文件、工作流媒体目录、本地导入媒体及 `.htable` 文件，也不覆盖 Windows/Linux 平台。

### 对标 2：官方 DSH `ui-file-actions` 客户端保存适配器

- 来源：`app/deepseek-harness/packages/client/ui-file-actions/src/client/files.ts`
- 固定版本：`c68328fd0c16c5b10e0a93ef5c95937762a3dc2e`
- 证据引用：`app/deepseek-harness/packages/client/ui-file-actions/src/client/files.ts#L37-L64`（`BrowserFileActions.save`）与 `app/dsh-desktop-next/src/upstream-family/file-actions.ts#L293-L300`（`saveRequest`）
- 证据等级：source-read
- 借鉴点：直接对齐桌面端 `window.dshDesktop.fileActions.save({ url, name, mediaType, mode: 'saveAs' })` 契约：外部 `http(s)` 链接直传主进程下载，同源或内存内容转为 `Blob` + `ObjectURL` 传入并在 `finally` 及时 `revokeObjectURL`，无桌面桥接时回退浏览器 `<a download>`。
- 不采用及原因：不修改 `app/` 桌面壳 `app-downloads.ts` 或扩展新 IPC 通道，因为已有 `dshDesktop.fileActions.save` 足以覆盖「另存为」选目录交互且保持改动收敛在 `omnimux-workflow` 插件内。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（基于现状最小改动） | 直接在各节点加 `<a download>` 按钮，右键菜单复用 `omnimux:reveal-in-finder` 事件仅复制路径 | 零新增后端路由 | Electron `dsh-app://` 下 `<a download>` 绕过 `webRequest` 报 403 且无法弹出「另存为」；右键无法真正打开系统文件管理器 | 放弃 |
| 方案 B（推荐方案） | 统一 `nodeFileActions.ts` 接通桌面端 `fileActions.save('saveAs')` 与浏览器下载；后端新增全异步受控 `node-file-reveal` 路由覆盖 4 类本地目标与 3 平台 | 需放宽 `DEFAULT_PILL_MAX_WIDTH` 至 `424` 并编写安全边界与双向证伪测试 | 同源超大视频转 `Blob` 占渲染内存（若实际压测 OOM 则回退扩展 `app-downloads.ts`）；非交互 Linux 环境无 `DISPLAY`/`WAYLAND_DISPLAY` 显式报 501 | 采用 |

### 证伪条件与最小验证

- 推翻条件：① 桌面壳内 `fileActions.save` 拒绝 `blob:` 或大文件触发 OOM；② `DEFAULT_PILL_MAX_WIDTH = 424` 在窄视口/窄节点造成裁剪或回归；③ `node-file-reveal` 任一安全边界测试放行非法路径。
- 最小实验：先在 `.workbuddy/evidence/canvas-node-save-reveal/demo.html` 验证亮/暗双主题与 350px/200px 节点工具栏及右键菜单，再运行 `revealNodeFile.test.mjs`、`nodeFileActions.test.mjs` 与 `canvas-node-save-reveal.e2e.test.mjs`。
- 原创与许可证声明：全部新增代码均为本仓原创实现，未复制第三方源码或视觉资产；桌面端接口仅消费仓内既有 `window.dshDesktop.fileActions.save` 契约，Windows `explorer.exe /select,` exit code 1 语义参照仓内 DSH `native-command` 说明。

## 旧标准变更

- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/CanvasNodeShell.test.mjs` :: `VideoCompositionNode chat 胶囊是次区图标，下载为 primary 主按钮`
  - 原断言：断言 `VideoCompositionNode` 包含主区带文字按钮 `key: 'download_video'`（`section: 'primary'`、`label: t('pill.download')`）。
  - 变更理由：按 Issue #1187 已确认需求，所有资源型文件节点的保存按钮统一收口至顶部胶囊次区（分割线右侧与「添加到会话」并排）纯图标按钮 `key: 'save-file'`（无可见 `label`，悬停 `title` 为 `t('pill.save')`），并改为走 `saveUrlToLocal` 兼容 Electron `dsh-app://` 原生「另存为」。
  - 新期望证据：用例重命名为 `VideoCompositionNode 保存与 chat 胶囊均为次区纯图标按钮`，断言 `save-file` 为 `section: 'secondary'`、`icon: Download`、无 `label:`、调用 `saveUrlToLocal` 且 `chat` 仍为次区纯图标；工作树实测 `omnimux-workflow` 全量单测 4015/4015 通过，真实浏览器 `extraAudit.vc` 实测渲染 `保存` + `添加到会话` 两个纯图标按钮。

- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/MaterialNode/mediaNodeModeMutualExclusion.test.mjs` :: `TC-MEDIA-MUTUAL-06: 已导入媒体节点（视频/音频）必须完整保留核心下游工具（内容拆解/分镜表/语音识别）`
  - 原断言：硬匹配源码 `/actions\.push\(chat\)/`。
  - 变更理由：因 `MaterialNode` 视频与音频分支在 `chat` 前统一新增了次区纯图标保存按钮，代码改为 `actions.push(saveFileAction, chat)`。
  - 新期望证据：放宽为 `/actions\.push\((?:saveFileAction,\s*)?chat\)/`，保留对 `canRunVideoDeconstruct` 与 `canRunSpeechToText` 以及会话入口的完整校验；`omnimux-workflow` 全量单测 4015/4015 通过。

- `plugins/plugins/omnimux-workflow/src/canvas/editor/utils/nodeToolbarLogic.test.mjs` :: `partitionToolbarActions：350px 视频节点 4 主胶囊 + 聊天图标全部可见`
  - 原断言：校验 350px 视频节点在原 `DEFAULT_PILL_MAX_WIDTH = 380` 下容纳 `4 主胶囊 + chat`。
  - 变更理由：350px 视频节点新增次区纯图标 `save-file`（29px）后，需将预算放宽至 `DEFAULT_PILL_MAX_WIDTH = 424`（`PILL_NODE_OVERHANG = 40`）确保 6 个动作全部可见不误折进「更多」。
  - 新期望证据：用例重命名为 `partitionToolbarActions：350px 视频节点 4 主胶囊 + 保存图标 + 聊天图标全部可见` 并显式断言 `['deconstruct-video', 'storyboard-video', 'extract-audio', 'depth-video', 'save-file', 'chat']` 全部可见、`overflow` 为空；真实浏览器 `visibleAudit` 实测 `visibleGroupWidth: 391px <= 424px` 且无 `更多` 按钮。

## 回归验证

### 请求体直传 localPath 与离线/非文件节点回退绕过（B1）

- 输入范围：未传或传入未知 `nodeId` 附带 `localPath`，以及持久化节点为 `offline` / `group` / `executionStatus: 'running'` 但请求体附带 `relativePath` 的定位请求；另含持久化节点指向 Windows UNC、`.config/token.json`、`cert.pem` 的情形。
- 性质：HTTP 请求体不得直传任意 `localPath`，且已命中快照的离线/忙碌/非文件节点不得回退到请求体参数；敏感路径与 UNC 路径始终拒绝。
- 属性用例：`plugins/plugins/omnimux-workflow/src/workflow/revealNodeFile.test.mjs`
- 撤回后失败：在初版提交 `942254b06` 上，`extractCandidatesFromRequest` 接受 `body.localPath` 且 `persistedCandidates.length === 0` 时回退至 `requestCandidates`；同一 `B1` 用例会调用 `run`（`calls.length > 0`）或绕过 `404` 拒绝断言。
- 恢复后通过：在当前提交运行 `node --import ./test-setup.mjs --test src/workflow/revealNodeFile.test.mjs`，B1 与 UNC/敏感路径用例全部通过（exit 0，`calls.length === 0`）。

### 单飞并发锁在 TOCTOU 复检后置位竞态（B2）

- 输入范围：同一事件循环 tick 内同时发起的两个合法 `revealNodeFile` 并发请求（`Promise.allSettled([p1, p2])`）。
- 性质：同一时刻至多 1 个请求进入 TOCTOU 复检并调用原生命令，另一个立即以 `409 reveal-busy` 拒绝。
- 属性用例：`plugins/plugins/omnimux-workflow/src/workflow/revealNodeFile.test.mjs`
- 撤回后失败：在初版提交 `942254b06` 上，`revealing = true` 位于 `await resolveCandidate(...)` 之后，同 tick 发起的 `p1` 与 `p2` 会同时通过守卫并触发两次 `run`（`fulfilled.length === 2` 违背预期 `1`）。
- 恢复后通过：在当前提交运行同一命令，实测 `fulfilled.length === 1`、`rejected[0].reason.code === 'reveal-busy'`、`status === 409`、`calls.length === 1`。

### 自由画布分支同步 resolveProjectFile 与缺少内部符号链接校验（B3）

- 输入范围：`resolveProjectRoot(workspaceId)` 返回 `null` 的未绑定工作区，包含正常相对文件、缺失文件及指向工作区内部的符号链接。
- 性质：不调用同步 `assetsStore.resolveProjectFile`；正常文件定位成功，缺失文件返回 `404 not-found`，工作区内部符号链接返回 `400 path-denied`。
- 属性用例：`plugins/plugins/omnimux-workflow/src/workflow/revealNodeFile.test.mjs`
- 撤回后失败：在初版提交 `942254b06` 上，该分支直接调用 `assetsStore.resolveProjectFile`（夹具抛错或主线程执行同步 fs），且将缺失文件映射为 `400 path-denied` 而非 `404 not-found`，放行内部符号链接。
- 恢复后通过：在当前提交注入抛错的同步 `resolveProjectFile` 桩运行同一命令，全部 3 种场景按 `200` / `404` / `400` 准确通过（exit 0）。

### 合法 peer 经 registerWorkflowRoutes 放行与防双重 URL 解码

- 输入范围：经 `registerWorkflowRoutes` 挂载的 `POST /omnimux-workflow/api/workspaces/:id/node-file-reveal`，覆盖缺失 `connection`、未鉴权、`validPeer` 放行，以及含 `%25` 的工作区 ID。
- 性质：缺失 `connection` 返回 `503`，未鉴权返回 `401`，合法 `peer` 通过鉴权与同源守卫进入路由返回业务 `404 not-found`，畸形 `%25` ID 返回 `400 invalid-id`。
- 属性用例：`plugins/plugins/omnimux-workflow/tests/canvas-node-save-reveal.e2e.test.mjs`
- 撤回后失败：修复前 `nodeFileRevealRoutes.ts` 对已解码 `match[1]` 再次调用 `decodeURIComponent` 会在畸形 `%25` 路径上抛 `URIError` 返回 `500`；原测试夹具也未覆盖 `validPeer` 经过 `registerWorkflowRoutes` 的完整链路。
- 恢复后通过：在当前提交运行 `node --import ./test-setup.mjs --test tests/canvas-node-save-reveal.e2e.test.mjs`，全部 3 条 E2E 用例通过（exit 0）。
