# 修复画布添加到输入框素材无法预览（零新增实体）

- **所属包**：`plugins/plugins/omnimux`、`plugins/plugins/omnimux-workflow`、`plugins/plugins/omnimux-inspiration`
- **工作树分支**：`feat/fix-canvas-composer-preview`

## 问题定义与根因

画布节点添加到对话输入框（及发送后的消息气泡）时存在 4 处串联缺陷：

1. **缩略图元素与媒体流不匹配**：画布视频节点（生成视频、导入视频、剪辑成片、深度视频）写入的 `previewUrl` 是视频流地址，但 [AttachmentTray.tsx](../plugins/plugins/omnimux/src/client/attachments/AttachmentTray.tsx) 与 [NativeAttachmentCard.tsx](../plugins/plugins/omnimux/src/client/attachments/NativeAttachmentCard.tsx) 一律用 `<img>` 渲染缩略图；`<img>` 解码失败后回落到 16×16 占位图标，又被居中 16×16 `.omx-att-card__play-icon` 遮挡，退化成黑灰方块与中心小点。
2. **预览弹窗仅支持静态图，非媒体卡片无点击交互**：[AttachmentPreviewModal.tsx](../plugins/plugins/omnimux/src/client/attachments/AttachmentPreviewModal.tsx) 仅渲染 `<img>`；[AttachmentCard.tsx](../plugins/plugins/omnimux/src/client/attachments/AttachmentCard.tsx) 的文件分支未把 `onOpen` 绑定到 `onClick`，音频、JSON 文档及复合图文附件均无法完整预览。
3. **发送后用户气泡同源缺陷**：[userMessageAttachmentsEnhancer.ts](../plugins/plugins/omnimux/src/client/attachments/userMessageAttachmentsEnhancer.ts) 对视频附件仍用 `<img>` 渲染，且卡片虽设 `cursor: pointer` 却未绑定预览入口。
4. **画布侧 URL 前缀、元信息与容量不一致**：
   - `videoDepth`、`audioExtract`、`videoStoryboard` 服务在无 `mediaDir` 或生成 `previewUrl` 时拼出了无前缀 `/api/local-file?path=...`，而实际 HTTP 路由挂载在 `/omnimux-workflow/api/local-file`；
   - `MaterialNode` 与多选批量组装未优先读取 `relativePath`/`relPath`/`filePath`/`realPath` 且未透传 `duration`、`prompt`、`textPreview`；
   - `drawerMenuHandlers.ts` 的 `createConversationItem` 硬编码 `kind: 'asset'`，丢掉画布节点的媒体类型；
   - OmniMux 插件附件上限（8）与 DSH 核心原生上限（20）不一致。

## 方案边界（零新增实体）

- **不新增实体**：不新增后端持久化实体、不落盘生成封面缩略图、不拷贝画布文件至会话目录或资产库、不新增 `window.__omnimux*` 全局接缝、不新增平行预览弹窗或 Store。
- **统一容量上限**：将 OmniMux 会话附件上限与相关文案统一调整为 **20**，对齐 DSH 核心 `maxImagesPerMessage = 20`。
- **原位自适应预览**：
  - 缩略图：图片封面用 `<img>`，视频流用 `<video muted playsInline preload="metadata">` 取首帧（`#t=0.001` 与 `loadedmetadata` 兜底）；占位态不叠加居中播放标。
  - 弹窗：按附件内容自适应为纯媒体（图 / 视频 / 音频）、只读文本（画布纯文本节点正文与 JSON/文档按需拉取）或左右分栏复合预览（左媒体 + 可选音色试听，右展示 `metadata` 中的商品卖点、灵感钩子摘要、资产文件列表或画布提示词；窄屏自动上下堆叠）。
  - 隔离性：画布节点的 `prompt` 与 `textPreview` 写入 `metadata.prompt` / `metadata.textPreview`，不写 `metadata.summary`，避免污染或重复注入模型上下文。

## 验收项

1. 画布深度视频、剪辑成片、导入/生成视频添加到输入框后，44×44 缩略图可见首帧、播放标与时长角标；点击弹窗可直接播放，关闭或切走立即静音暂停。
2. 画布图片、音频、JSON 文档与纯文本节点添加到输入框后均可点击打开对应预览（音频可试听、JSON/纯文本可读展示）。
3. 图文/音图复合素材（商品、灵感/竞品帖、多文件/云端角色资产包、带提示词的画布节点）点击打开双栏自适应预览，窄屏无溢出。
4. 发送消息后，用户消息气泡上方的紧凑导轨对视频展示首帧并可点击复用同一弹窗回看。
5. 断链或失效地址显示清晰占位图标，无居中圆点遮挡；弹窗报错态可读可关闭。
6. 单会话最多可添加 20 个附件，超限给出统一 20 项上限提示。

## 回归验证

### 画布视频缩略图判定与弹窗解析

- 输入范围：包含工作流本地视频流 URL、无扩展名视频路由、独立 `/cover.jpg`、`which=cover`、音频/纯文本/JSON 文档及非法协议的附件描述。
- 性质：`resolveMediaThumbMode` 对纯视频流返回 `video`、对独立封面图返回 `image`；`resolveAttachmentPreviewTarget` 始终返回合法媒体形态或拦截不可预览对象。
- 属性用例：`plugins/plugins/omnimux/src/client/attachments/card-media.test.ts`
- 撤回后失败：仅撤回 `media-detector.ts` 中视频扩展名走 `video` 的分支后运行 `node --test plugins/plugins/omnimux/src/client/attachments/card-media.test.ts`，`resolveMediaThumbMode` 与 `resolveAttachmentPreviewTarget` 预期 `video` 均实际返回 `'image'` 并失败。
- 恢复后通过：恢复分支后运行同一命令，全部用例通过（退出码 0）。

### 深度视频服务工作流本地文件前缀

- 输入范围：传入本地源视频路径，分别在配置 `mediaDir` 与未配置 `mediaDir` 两种存储依赖下生成深度视频结果。
- 性质：返回结果中的 `previewUrl`（及兜底 `mediaUrl`）始终以 `/omnimux-workflow/api/local-file?path=` 开头，不再出现无插件前缀的 `/api/local-file`。
- 属性用例：`plugins/plugins/omnimux-workflow/src/workflow/videoDepth/videoDepth.test.mjs`
- 撤回后失败：仅撤回 `videoDepth/service.ts` 对 `localFileMediaUrl` 的调用为 `/api/local-file?path=...` 后运行 `node --test plugins/plugins/omnimux-workflow/src/workflow/videoDepth/videoDepth.test.mjs`，`result.previewUrl.startsWith('/omnimux-workflow/api/local-file?path=')` 断言为 `false` 失败。
- 恢复后通过：恢复修复后重跑同一命令，33/33 联合用例通过（退出码 0）。

### 原生视频首帧渲染与占位图标

- 输入范围：视频流 URL 缩略卡与缺省 `previewUrl` 视频卡。
- 性质：视频流卡渲染 `<video>` 并带 `#t=0.001` 与时长角标，断链占位态不叠加 `.omx-att-card__play-icon`。
- 属性用例：`plugins/plugins/omnimux/src/client/attachments/native-attachment-card.test.js`
- 撤回后失败：仅撤回 `media-detector.ts` 视频分支后运行该测试，报「video stream URL should render `<video>`, not `<img>`」断言失败。
- 恢复后通过：恢复实现后运行同一命令，全部断言通过（退出码 0）。

### 文件卡片点击入口与缩略图容错

- 输入范围：携带 `onOpen` 与正文预览元信息的文档 `AttachmentCard`、视频流 URL `AttachmentCard` 与缺省 `previewUrl` `AttachmentCard`。
- 性质：文档/文本 `AttachmentCard` 具备 `omx-att-card--clickable` 类与 `tabIndex=0` 键盘可聚焦入口，视频流渲染 `<video>`，缺失地址占位不叠播放标。
- 属性用例：`plugins/plugins/omnimux/src/client/attachments/AttachmentCard.test.js`
- 撤回后失败：仅撤回 `AttachmentCard.tsx` 文件分支 `omx-att-card--clickable` 与点击监听后运行该测试，`card.classList.contains('omx-att-card--clickable')` 断言为 `false` 失败。
- 恢复后通过：恢复实现后运行 `node --test plugins/plugins/omnimux/src/client/attachments/AttachmentCard.test.js`，2/2 用例全部通过（退出码 0）。

### 自适应预览弹窗多形态与关闭清理

- 输入范围：纯图、带封面视频、纯音频、带音频与元数据的分栏资产、纯文本 `textPreview`、按需拉取 JSON 及超过 128 KB 文本或 404 失败响应。
- 性质：各形态渲染对应主视图与错误/截断态；切换或关闭弹窗时活动 `<video>`/`<audio>` 立即触发 `pause()` 且 `currentTime` 归 0。
- 属性用例：`plugins/plugins/omnimux/src/client/attachments/AttachmentPreviewModal.test.js`
- 撤回后失败：仅将 `AttachmentPreviewModal.tsx` 中的 `stopMediaElement` 置空后运行 `node --test plugins/plugins/omnimux/src/client/attachments/AttachmentPreviewModal.test.js`，`assert.ok(pausedCalls >= 1)` 断言为 `false` 失败。
- 恢复后通过：恢复媒体清理逻辑后运行同一命令，4 项弹窗测试全部通过（退出码 0）。

### 画布纯文本节点正文与提示词载荷透传

- 输入范围：视频生成节点（带 `relPath`/`realPath`/未前缀 `previewUrl`/`durationSeconds`/`prompt`）、纯文本生成节点（含 `generatedContent`、历史 `content` 与显式清空 `generatedContent: ''`）。
- 性质：`buildConversationPayloadFromMaterialNodeData` 正确归一化 URL 与时长，只将当前正文与提示词写入 `metadata.textPreview` / `metadata.prompt`，绝不污染 `metadata.summary`。
- 属性用例：`plugins/plugins/omnimux-workflow/src/canvas/editor/utils/nodeToolbarLogic.test.mjs`
- 撤回后失败：仅将 `nodeToolbarLogic.ts` 中 `textPreview` 赋值撤回为 `undefined` 后运行该测试，`assert.equal(textPayload?.metadata?.textPreview, '新生成正文内容')` 实际得 `undefined` 失败。
- 恢复后通过：恢复赋值逻辑后运行同一命令，42/42 联合用例通过（退出码 0）。

### 发送后用户气泡视频首帧与点击回看

- 输入范围：已发送用户消息挂载的画布视频流附件、图片附件、商品附件与纯音频胶囊，模拟 `click` 与 `Enter` 键盘事件。
- 性质：已发送视频流附件渲染 `<video>` 缩略图并派发携带 `source: 'submitted'` 与 `sessionId` 的 `omnimux:attachments:preview` 事件。
- 属性用例：`plugins/plugins/omnimux/src/client/attachments/userMessageAttachmentsEnhancer.test.ts`
- 撤回后失败：仅撤回 `userMessageAttachmentsEnhancer.ts` 视频分支及点击监听绑定后运行该测试，`submitted video stream must render <video>, not <img>` 断言失败。
- 恢复后通过：恢复实现后运行同一命令，9 项气泡测试全部通过（退出码 0）。

### 画布抽屉媒体类型保留

- 输入范围：画布视频/文本候选条与资产中心字符资产包（分别包含未前缀 `previewUrl`、数值时长、提示词与文本正文）。
- 性质：`createConversationItem` 保留真实的 `video`/`document` 类型、自动补齐扩展名与 `/omnimux-workflow` 前缀，并透传 `metadata`。
- 属性用例：`plugins/plugins/omnimux-workflow/src/canvas/editor/components/assets/drawer/drawerMenuHandlers.test.mjs`
- 撤回后失败：仅将 `drawerMenuHandlers.ts` 的 `kind` 撤回为硬编码 `'asset'` 后运行该测试，`assert.equal(videoItem.kind, 'video')` 实际得 `'asset'` 失败。
- 恢复后通过：恢复类型推断逻辑后运行同一命令，测试通过（退出码 0）。

### 单会话附件上限统一至 20

- 输入范围：单会话依次写入 1..21 条不同指纹的附件载荷，以及从待认领池向接近满额目标会话迁移附件。
- 性质：单会话容积上限严格等于 `MAX_ATTACHMENTS_PER_SESSION = 20`，第 21 条写入被拒绝并返回 `quota_exceeded`。
- 属性用例：`plugins/plugins/omnimux/src/client/attachments/store.test.ts`
- 撤回后失败：仅将 `store.ts` 的 `MAX_ATTACHMENTS_PER_SESSION` 撤回为 `8` 后运行该测试，`assert.equal(..., 20)` 实际得 `8` 失败。
- 恢复后通过：恢复上限 `20` 后重跑 `store.test.ts`，19/19 联合用例通过（退出码 0）。

## 旧标准变更

- `plugins/plugins/omnimux/src/client/composer-add/kind.test.js` :: `keeps the composer-domain attachment cap`
  - 原断言：`assert.equal(MAX_ATTACHMENTS, 8)`；原因：按本次统一单会话附件上限决定，与 DSH 核心 `maxImagesPerMessage = 20` 对齐；新期望：`assert.equal(MAX_ATTACHMENTS, 20)`（实测通过）。
- `plugins/plugins/omnimux-workflow/src/canvas/hooks/useAddToConversation.test.mjs` :: `配额已满：仍然先展开会话栏，并给可执行的警告文案`
  - 原断言：提示文案包含 `最多 8 个`；原因：统一上限 20 后用户提示文案随之更新为 20；新期望：提示文案包含 `最多 20 个`（实测通过）。
- `plugins/plugins/omnimux-workflow/tests/attach-to-conversation-reveal.e2e.test.mjs` :: `C1：附件已达 8 个上限时给可执行的警告，不报成功也不做视线引导`
  - 原断言：灌入 8 条即触发上限拦截且文案匹配 `最多 8 个`；原因：实际产品单会话上限已提升至 20；新期望：灌入 20 条触发上限拦截并校验 `20` 提示（实测通过）。
- `plugins/plugins/omnimux-inspiration/src/explore/trending/replicate-attachment.test.js` :: `addReplicateAttachment：附件栏满额时返回 null，不顶掉已有附件`
  - 原断言：循环写入 8 条即视为满额并断言长度为 8；原因：底层共享 `AttachmentStore` 容量上限已提升为 `MAX_ATTACHMENTS_PER_SESSION = 20`；新期望：循环写入 `MAX_ATTACHMENTS_PER_SESSION`（20）条满额后再添加返回 `null` 且保持 20 条（实测通过）。
- `plugins/plugins/omnimux-inspiration/src/explore/trending/replicate-flow.test.js` :: `复刻联动：附件挂载失败时不假装接管成功（卡片不标 active）`
  - 原断言：写入 8 条视为满额并断言拦截后仍为 8；原因：共享附件上限提升至 20；新期望：写入 20 条占满配额后拦截第 21 条且保持 20 条（实测通过）。
- `plugins/plugins/omnimux-inspiration/src/explore/trending/replicate-flow.test.js` :: `复刻联动：附件栏已满时，换片靠替换名额完成（不因为满额卡死）`
  - 原断言：复刻占 1 条后再塞入 7 条视为 8 条满额；原因：会话上限提升至 20 后 8 条仍余 12 个名额；新期望：再塞入 19 条凑满 20 条，换片后保留唯一复刻对象且总数维持 20（实测通过）。
