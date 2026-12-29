# 规格：对话内视频多帧划框批注回传主对话（含静态图同步补齐）

## 背景与目标

用户在对话或媒体查看器中审看生成的短视频与图片时，需要指出特定时间码与画面区域的修改要求。当前全屏预览（`FullscreenImagePreview.jsx`）仅支持静态图片标注，且没有将带标注画面回传主对话输入框的统一通道；视频卡片在 `MediaViewerTab.jsx` 与聊天消息尾部也无法直接进入全屏多帧划框批注。

本规格定义 P0-1 的端到端能力，全部改动收敛于 `plugins/packages/client-shared`、`plugins/plugins/omnimux-viewer` 以及 `plugins/plugins/omnimux` 的极窄附件桥接层，零修改只读底座 `app/deepseek-harness/`：
1. 在 `MediaViewerStore` 新增 `videoFrameNotesById` 存储与 CRUD 操作，单视频上限 `12` 帧，超限显式返回错误。
2. 扩展 `FullscreenImagePreview.jsx` 支持 `type === 'video'` 全屏播放、逐帧步进（`±1s`、`±1 帧`）、划框/画笔/标点自动暂停、定格当前帧生成合成 PNG 缩略图与时间码书签条。
3. 为视频多帧批注与静态图标注统一提供「回传到对话」按钮，通过 `window.__omnimuxComposerFiles[sessionId]` 注入真实 PNG `File` 数组，并通过 `window.__omnimuxComposerActions.appendText(text)` 尾追加结构化修改指令（保留已有 `@` 引用与 `/skill` 芯片不被压平）。
4. 跨域外链视频无法导出像素时显式降级为时间码与归一化百分比坐标文本（`tainted: true` + `fallbackHint`），禁止静默返回空图或吞错。

## 接口与行为契约

1. **共享状态层（`plugins/packages/client-shared/src/media-viewer-store.js`）**：
   - 新增 `MAX_VIDEO_FRAME_NOTES = 12` 与状态字典 `videoFrameNotesById`。
   - 新增方法：`getVideoFrameNotes(mediaId)`、`addVideoFrameNote(mediaId, note)`（按 `timestampSec` 升序排列，超限返回 `{ ok: false, error }`）、`updateVideoFrameNote(mediaId, noteId, patch)`、`removeVideoFrameNote(mediaId, noteId)`、`clearVideoFrameNotes(mediaId)`。
   - `openFullscreenPreview` 保留视频项元数据（`type: 'video'`、`durationSec`、`posterUrl`、`mime`、`localPath`），不再强转为 `'image'`。
2. **主对话桥接层（`plugins/plugins/omnimux` 极窄范围）**：
   - `native-files-bridge.js` 与 `useNativeFilesBridge.js` 增量暴露 `remainingCapacity()`（宿主未提供上限时返回 `null`，不伪造默认值）与 `removeByNames(names)`（用于在草稿写入失败时回滚已注入 PNG）。
   - `AttachmentSubmitBridge.jsx` 在 `window.__omnimuxComposerActions` 新增 `appendText(text)`：通过 `live.current.insertText(prefix + text, { start: draft.length, end: draft.length, draftRev: input.draftRev })` 在草稿末尾追加文本，保留全部 `occurrences` 实体芯片，失败或冲突时显式返回 `{ ok: false, reason }`。
   - `assistant-media-tail.ts` 与 `AttachmentTray.tsx` 为视频卡片补充全屏批注预览入口。
   - 同步更新 `plugins/docs/contracts/client-window-seams.md`。
3. **画布合成、时间轴与回传（`plugins/plugins/omnimux-viewer`）**：
   - `annotation-canvas.js` 新增 `formatVideoTimecode`、`renderPinsToContext`、`compositeAnnotatedVideoFrame`（最长边 `≤ 1280px`，捕获 `SecurityError` 显式返回 `{ dataUrl: null, mime: null, tainted: true, fallbackHint }`）、`dataUrlToPngFile`、`formatMultiframeChatPrompt`（文案零中点）。
   - 新建 `send-notes-to-chat.js` 执行容量校验、PNG 注入、`appendText` 追加以及失败时 `removeByNames` 原子回滚。
   - 新建 `VideoFrameTimelineBar.jsx` 提供播放控制、逐帧步进、书签进度条、定格与缩略图跳转删除。
   - 放开 `MediaViewerTab.jsx` 对视频全屏预览的拦截，并在 `ViewerCard.tsx`（保持无 `dsh-ui-kit` 值导入）补充视频全屏批注按钮。

## 假设

假设同源 `/omnimux-viewer/asset` 路由支持 HTTP Range 请求并允许 `<canvas>.drawImage()` 读取像素，同时假设底座 `slash/input-insert-text` 在传入末尾区间与 `draftRev` 时能够保留已有 `@` 与 `/skill` 引用芯片而不清空 `occurrences`；对于外链跨域视频，前端可通过捕获 `SecurityError` 稳定识别并切换至纯文本时间码与坐标降级路径。

## 证伪方式

如果实际运行或单测中出现以下任一现象即证伪上述假设：1) `appendText` 追加文本后导致草稿内已有 `occurrences` 芯片丢失或被压平；2) 同源视频定格帧执行 `toDataURL('image/png')` 抛出 `SecurityError` 或输出全透明/黑帧；3) `appendText` 返回失败时已注入的 PNG 未被 `removeByNames` 回滚导致附件残留；4) 跨域受污染视频抛出未捕获异常或回传空图片。可执行 `corepack pnpm --dir plugins --filter @omnimux/client-shared test`、`corepack pnpm --dir plugins --filter omnimux-viewer test`、`corepack pnpm --dir plugins --filter omnimux test` 与 `corepack pnpm --dir plugins run verify:dsw-tokens` 验证。

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：contract
- 决策边界：跨 `client-shared`、`omnimux-viewer` 与 `omnimux` 三个工作区包扩展 `MediaViewerStore` 与 `window.__omnimuxComposer*` 公共桥接契约，零修改只读底座 `app/deepseek-harness/`，目标是在不破坏已有 `@` 芯片的前提下将多帧带框 PNG 与结构化修改指令可靠回传至主对话。

### 对标 1：stablyai/orca

- 来源：stablyai/orca
- 固定版本：42cdd4c72（另核对 GitHub 主干 3ae3ba04cf2a4c9b06638d701617ebb68f1a9f56）
- 证据引用：原生会话媒体批注模块（`native-chat/media/notes/` 与 `native-chat/media/notes/video/`）
- 证据等级：source-read
- 许可证核验：MIT 许可证，仅吸收多帧时间码定格与回传交互模型，全部代码原创实现，未复制第三方源码或资产
- 借鉴点：采用视频帧暂停后叠加矢量画框与标点、形成带时间码缩略图列表并统一回传对话的工作流，将视觉像素与结构化文字同时送入模型上下文。
- 不采用及原因：不照搬其自建聊天编辑器与独立草稿状态机，本仓须复用 DSH 原生附件接收口与 `slash/input-insert-text` 命令以兼容现有 `@` 引用和持久化。
- 反面样本或已知限制：若仅回传文字坐标而不注入合成帧 PNG，多模态模型在复杂镜头下容易误判目标区域；若直接覆盖整段草稿则会丢失已选商品与技能芯片。

### 对标 2：omnimux-client 现有静态图全屏预览基线

- 来源：omnimux-client（`plugins/plugins/omnimux-viewer/src/media-viewer/FullscreenImagePreview.jsx` 与 `plugins/plugins/omnimux/src/client/attachments/native-files-bridge.js`）
- 固定版本：c37aeb01f
- 证据引用：`plugins/plugins/omnimux-viewer/src/media-viewer/FullscreenImagePreview.jsx`、`plugins/plugins/omnimux/src/client/attachments/native-files-bridge.js`、`plugins/plugins/omnimux/src/client/composer-add/AttachmentSubmitBridge.jsx`
- 证据等级：source-read
- 许可证核验：本仓自有 MIT 代码，增量扩展现有契约
- 借鉴点：沿用 `FullscreenImagePreview` 顶层 Portal（`z-index: 2147482500`）统一承接聊天与工作台入口，并复用 `native-files-bridge` 的确认轮询语义确保附件真正进入原生输入框。
- 不采用及原因：不另起一套独立的视频预览模态层，避免与现有静态图批注、缩放与键盘快捷键逻辑分叉。
- 反面样本或已知限制：现有 `setDraft()` 在 `occurrences.length > 0` 时直接返回 `false`，且 `native-files-bridge` 缺少回滚接口，多帧批注若直接调用会造成芯片冲突或失败残留。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（基于现状最小改动：仅把时间戳与坐标拼成纯文本写入 `setDraft`） | 不扩展附件桥接与视频帧合成 | 模型无法看到实际画面，遇到多对象场景定位误差大；且 `setDraft` 在已有 `@` 芯片时直接失效 | 画面存在多个相似商品或草稿已带 `@商品` 芯片时完全失效 | 放弃 |
| 方案 B（推荐方案：统一全屏预览支持视频多帧合成 PNG + `native-files-bridge` 原子回滚 + `appendText` 保留芯片） | 兼顾视觉上下文精度与现有芯片兼容性，覆盖视频与静态图全部入口 | 需同步更新 `client-window-seams.md` 并处理跨域视频 `SecurityError` 降级 | 极少数外链视频禁 CORS 时降级为时间码与坐标文本；无宿主移除回调时需明确提示用户手动移除残留附件 | 采用 |

### 证伪条件与最小验证

- 推翻条件：实测或回归测试证明 `insertText` 尾部追加无法保留 `@` 引用芯片，或同源视频路由不支持 Range 寻帧导致合成帧错位/空白。
- 最小实验：先通过 `annotation-canvas.test.js`、`send-notes-to-chat.test.js` 与 `video-multiframe-notes.e2e.test.js` 校验两帧定格、跨域降级、芯片保留和失败回滚路径，并跑通全套静态与构建门禁。
- 原创与许可证声明：全部源码、测试与交互演示均为本仓原创实现，仅参考 `stablyai/orca` 公开交互设计原则，未复制第三方代码或视觉资产。

## 旧标准变更

- `plugins/plugins/omnimux/src/client/attachments/assistantMessageMediaEnhancer.test.ts` :: `image tail opens fullscreen preview when host is mounted while canvas pill and video stay split`：按本规格要求放开聊天助手尾部视频卡片直开全屏视频批注预览（右上角「画布」胶囊按钮仍保持打开右侧分栏）。
