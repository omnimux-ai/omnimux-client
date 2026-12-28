# 允许剪辑工具安全读取当前会话真实用户消息中明确点名的本地媒体文件

关联工单：#1403

## 假设

用户在对话中通过 `@绝对路径` 或直接粘贴绝对路径附带了工作区目录之外、且未入库到灵感库或资产库的本地媒体文件时，视频反推（`video_reverse_prompt`）与文件预览（`display_file`）可以读取该文件，而 `omnimux-clip` 的 `clip_look_media`、`clip_note_media`、`clip_analyze(media_index)` 与 `clip_edit(import_media / relink_media)` 仅接受工作区目录、`inspirationLibrary` 与 `assetLibrary` 来源，导致同一原片在剪辑工具上仍被 `[path-denied]` 拒绝。

## 证伪方式

- 若用户在真实用户消息（`role === 'user'` 且 `source.kind === 'user'`）中明确点名了工作区外本地媒体文件（含 `@/abs/path`、带空格/转义空格、中文标点包裹、以及会话压缩后仅留在 `session.readEvents()` 中的消息），`clip_look_media`、`clip_note_media`、`clip_analyze(media_index)` 或 `clip_edit(import_media / relink_media)` 仍抛出 `path-denied`，说明修复未生效。
- 若仅出现在 `tool`、`assistant`、`runtime-context`、`agent-instructions`、`omnimux-workbench` 或缺失 `source.kind` 消息中的路径被放行，或同目录未点名文件、前缀/后缀伪相似路径、非媒体文件、伪装 HTML/SVG 文件、叶节点软链接或 HTTP 原始 `path`/`sourceUrl` 请求未被拦截，说明破坏了安全边界。
- 可执行验证命令：`node --test plugins/plugins/omnimux-clip/src/tools.test.js plugins/plugins/omnimux-clip/src/tools-modules.test.js plugins/plugins/omnimux-clip/src/media/contactSheet.test.js`。

## 回归验证

### 当前会话真实用户消息显式点名的工作区外本地媒体安全放行

- 输入范围：当前会话真实用户消息（含 `deriveMessages()` 与压缩回退 `readEvents()`）中点名的绝对路径、`@/path`、带空格与转义空格路径、中文标点包裹路径；反向输入包括未点名同目录文件、前缀/后缀伪相似路径、URL 查询参数 `=`、非真实用户消息来源（`tool`、`model`、`runtime-context`、`agent-instructions`、`omnimux-workbench`、缺失 `source.kind`）、非媒体后缀（`.env`、`.txt`、`.svg`）、伪装成 `.png` 的 HTML/SVG/超过 2048B 注释填充 HTML/`<iframe>` 载荷、叶节点与父目录软链接、`file://` 与 `//host/share` 以及 HTTP `/media/contact-sheet`、`/media/index`、`/media/notes/resolve` 原始 `path`/`sourceUrl`。
- 性质：仅在当前会话真实用户消息中以合法词边界显式点名、且通过逐级祖先目录非软链 `lstat` 校验（macOS 仅允许 `/var`、`/tmp` 系统根软链）、`realpath`、媒体后缀校验与 `O_RDONLY | O_NOFOLLOW` 复用 `clipVault.sniffMime` 媒体魔数白名单校验的本地常规媒体文件允许读取；其余全部保持 `path-denied`（HTTP 保持 `403`）。
- 属性用例：`plugins/plugins/omnimux-clip/src/tools.test.js`
- 撤回后失败：仅撤回 `plugins/plugins/omnimux-clip/src/media/authorizeToolMedia.js` 修改并运行 `node --test --test-name-pattern="#1403" plugins/plugins/omnimux-clip/src/tools.test.js`，`clip_look_media({ path: outsideVideo, count: 2 })` 抛出 `ClipDomainError [path-denied]: Media is outside the workspace or unsupported. Use inspirationId, libraryAssetId, @inspiration/{id}, or @asset/{id}.`（退出码 1）。
- 恢复后通过：恢复修改后以同一命令复跑，1/1 通过，退出码 0。

兄弟路径同步覆盖：`clip_look_media`、`clip_note_media`、`clip_analyze(media_index)`、`clip_edit(import_media / relink_media)` 以及 HTTP `/media/contact-sheet`、`/media/index`、`/media/notes/resolve`（均在同一回归用例中验证）。
