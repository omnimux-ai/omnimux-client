# 资产库媒体文件新增视频/音频预览播放弹窗与一致性改造

- **所属包**：`plugins/plugins/omnimux-assets`
- **关联目标**：补齐资产库本地媒体文件（含单文件、多文件/目录钻取与 AI 生成产物）中视频与音频的弹窗预览播放能力，修复音频 MIME 与 HTTP Range（206）流式传输缺口，保持与现有 `AssetPreviewModal`、`AssetGrid`、`dsh-ui-kit` 一致的卡片交互、视觉 Token 与销毁停播语义。

## 问题与现状

1. **后端缺少音频 MIME 白名单**：`plugins/plugins/omnimux-assets/src/scanner.js` 的 `MIME_BY_EXT` 仅列出图片与视频后缀，未包含 `.mp3` / `.wav` / `.aac` / `.flac` / `.ogg` / `.opus` / `.m4a` / `.aiff`，`previewMimeOf('Doomer Girl.wav')` 返回 `null`，导致 `GET /omnimux/assets/library/preview` 返回 `400 path-unsupported`。
2. **预览路由未支持 HTTP Range（206）与 HEAD**：`http-routes.js` 的 `sendPreview()` 恒定返回 `200` 且未响应 `Accept-Ranges: bytes` / `Content-Range`，使原生 `<video>` / `<audio>` 拖拽进度条、首帧元数据探测及流式加载在桌面端受阻。
3. **前端媒体路由缺少音频判定**：`src/client/asset-routing.js` 的 `detectMediaKind()` 与 `src/client/add-to-chat.js` 未识别 `AUDIO_EXT` 及 `audio/*` MIME，本地音频文件（如 `Doomer Girl.wav`）被降级为 `kind: 'file'`，点击后在 `AssetPreviewModal` 中落入「当前文件格式不支持内嵌预览」。
4. **目录钻取视图（`AssetBrowse.jsx`）交互与图标不一致**：
   - 视频卡片在缩略图内直接挂载 `<video controls onClick={(e) => e.stopPropagation()} />`，拦截点击且无法弹窗放大播放，与 `AssetGrid.jsx` / `GenerationsView.jsx`「缩略图 + 居中 `PlayIcon` + 点击弹窗播放」的交互不一致。
   - 音频卡片渲染通用 `<FileIcon />` 与「文件」角标，缺少 `AudioIcon` 与「音频」角标语义。
5. **兄弟路径缺口**：
   - `AssetGrid.jsx` 本地单音频资产在网格下显示通用 `FileIcon`，列表视图空格快捷键 `handleQuickPreview` 仅覆盖 `image` 与 `video`、遗漏 `audio`。
   - `GenerationsView.jsx`（AI 生成页签）点击卡片传给 `onPreview` 的对象仅带 `type` 未携带 `kind` 与 `extension`，导致 `AssetPreviewModal` 判断为非媒体并提示不支持预览。
6. **弹窗切换与呈现细节**：`AssetPreviewModal.jsx` 的 `<video>` 缺少 `key={itemKey}` 重挂载隔离与切换重置 `added` 态，音频播放区缺少与主题一致的视觉图标托座。

## 确认范围与设计边界

1. **复用既有弹窗与组件体系**：
   - 统一复用 `AssetPreviewModal.jsx`（背景模糊遮罩、外部 36px 圆形关闭按钮、`Escape` 关闭、标题 + 扩展名角标、底部路径 + `加入对话`/`收藏到本地` 操作及销毁停播生命周期）与既有 `./icons.jsx`（`AudioIcon`、`VideoIcon`、`PlayIcon`）、`dsh-ui-kit`（`Button`、`IconButton`、`Badge`），不引入第二套平行播放器或弹窗外壳。
   - `AssetPreviewModal.jsx` 不新增 `dsh-ui-kit` 导出依赖，保持所有既有单测与生命周期 E2E 测试桩兼容。
   - `styles.js` 弹窗区块严格消费宿主 `--dsw-alias-*` 语义 Token，零硬编码十六进制色值与 `rgba()`。
2. **后端预览流安全与兼容性**：
   - 仅放行安全媒体白名单后缀（既有图片/视频 + 常见音频后缀 `.mp3` / `.wav` / `.aac` / `.flac` / `.ogg` / `.opus` / `.m4a` / `.aiff`），保持 `library.resolvePreview` 的路径包含与符号链接逃逸拒绝语义，保持 `X-Content-Type-Options: nosniff`、`Cross-Origin-Resource-Policy: same-origin` 与 SVG 沙箱 CSP。
   - `sendPreview(res, status, stream, req)` 保持 3 参向后兼容（`req` 可选），支持 `HEAD` 与单段 `bytes=` Range（206 / 416），并在响应提前关闭时销毁读取流。
3. **卡片与弹窗一致交互**：
   - `AssetBrowse.jsx` 视频卡片复用 `AssetGrid.jsx` 的缩略图 + 居中 `.omnimux-assets-card-video-play` 徽标方案，点击整卡（含视频画面）统一打开 `AssetPreviewModal`；音频卡片显示 `AudioIcon` 与「音频」角标。
   - `AssetPreviewModal` 对音频渲染居中图标托座（`.omnimux-assets-modal-audio-stage` + `.omnimux-assets-modal-audio-artwork`）+ 原生 `<audio controls>`；视频按 `itemKey` key 化挂载原生 `<video controls>`。

## 假设

1. 为 `scanner.js` 补全音频 MIME 白名单并在 `http-routes.js` 的 `sendPreview` 实现 RFC 9110 单段 `bytes=` Range（206 / 416）响应，可使本地 `.wav`/`.mp3`/`.mp4` 等文件在浏览器 `<audio>` / `<video>` 元素中直接完成元数据读取、起播与进度拖拽，且不破坏现有 3 参 `sendPreview` 调用方与路径安全守卫。
2. 在 `asset-routing.js`、`add-to-chat.js`、`AssetBrowse.jsx`、`AssetGrid.jsx` 与 `GenerationsView.jsx` 统一接入 `audio` 媒体识别、清除 `AssetBrowse` 内联 `<video controls>` 点击拦截，并增强 `AssetPreviewModal.jsx` 的视频 key 化重挂载与音频托座展示，可在本地钻取、网格/列表及 AI 生成页签实现完全一致的弹窗预览体验。

## 证伪方式

1. **后端 MIME 与 Range 双向证伪**：在 `scanner.test.js`、`library.test.js` 与 `http-routes.test.js` 中对 `.wav`/`.mp3`/`.opus` 预览 MIME、`GET`/`HEAD` `/omnimux/assets/library/preview`、`206 Partial Content`、`416` 越界 Range 及 3 参 SVG CSP 兼容做断言；若移除 `scanner.js` 音频 MIME 或 `sendPreview` Range 分支，相关断言必须真实失败（`400 path-unsupported` 或返回 `200` 而非 `206`），恢复后全绿。
2. **前端路由、卡片一致性与弹窗 E2E 双向证伪**：在 `asset-routing.test.js`、`add-to-chat.test.js`、`AssetBrowse.test.js`、`GenerationsIntegration.test.js` 与新增 `media-preview-modal.e2e.test.js` 中验证本地音频、本地/钻取视频及 AI 生成音视频点击均可打开 `AssetPreviewModal` 并挂载 `<audio>`/`<video>`、关闭/切换立即停播并清零、失败降级为空态；回退任一关键修复（如 `detectMediaKind` 音频识别、`AssetBrowse` 去掉 `stopPropagation`、`GenerationsView` 补全 `kind`），对应端到端断言必须失败。
3. **构建、静态门禁与真实浏览器实测**：在任务工作树运行以下验证命令并在真实浏览器覆盖亮/暗主题与桌面/窄屏视口：
   ```bash
   corepack pnpm --dir plugins run build:all
   node scripts/bundle-lock.mjs
   node scripts/workspace-check.mjs --check
   corepack pnpm --filter omnimux-assets test
   corepack pnpm --filter omnimux-products test
   corepack pnpm --dir plugins run verify:stages
   corepack pnpm --dir plugins run verify:dsw-tokens
   corepack pnpm --dir plugins run guard:popover
   corepack pnpm --dir plugins run verify:silent-catch
   corepack pnpm --dir plugins run verify:product-baseline
   corepack pnpm --dir plugins run lint:i18n
   corepack pnpm --dir plugins run test:ui
   ```
