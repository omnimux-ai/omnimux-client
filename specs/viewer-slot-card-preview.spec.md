# 媒体素材卡片点击预览（图片 / 视频 / 音频，复用 FullscreenImagePreview）

- Issue: #1650
- 模块: `plugins/plugins/omnimux-viewer`

## 问题背景

图像/视频生成输入框中的已填素材卡片（`.omx-slot-card`）当前只是普通 `div`，没有点击、键盘激活或预览回调；用户点击图片、视频或音频参考卡完全无响应。同时，既有全屏预览组件 `FullscreenImagePreview` 尚不支持 `audio` 媒体渲染、混排缩略图栏中的视频与音频缩略图，以及在已打开的全屏编辑浮层底部再次点击参考卡时的安全嵌套预览。

## 设计方案

1. 复用 `omnimux-viewer` 自有的 `FullscreenImagePreview`，不跨插件引入 Hub 私有模块，不改动 `plugins/packages/client-shared`。
2. 在 `MediaViewerComposer`（主面板态）点击卡片时通过 `store.openFullscreenPreview({ items, activeId, source: 'composer-slot' })` 打开预览。
3. 当 `MediaViewerComposer` 挂在 `FullscreenImagePreview` 底部时，通过 `onPreviewSlotItems` 回调在更高层级渲染受控嵌套预览（`.omx-fp-overlay--nested`，`z-index: 2147482600`），避免循环依赖并保护外层标注、评论和草稿不被覆盖；嵌套预览打开期间外层跳过全局按键监听。
4. 新增纯函数模块 `slot-preview.js`：始终优先按 `slot.type`（兜底 MIME 前缀）归一化 `'image' | 'video' | 'audio'`，避免本地上传项 `item.type` 为原始 MIME 字符串导致误判；为重复 URL 或跨槽素材生成确定性无冲突预览 ID。
5. `FullscreenImagePreview` 在 `source === 'composer-slot'` 时进入纯预览态：
   - 图片：保留缩放/拖拽/双击还原，放大画布最大高度，隐藏底部编辑与输入条、隐藏「在图像生成面板打开」。
   - 视频：渲染带原生 `controls` 的 `<video>`，隐藏缩放与多帧批注条。
   - 音频（含通用 `type === 'audio'`）：渲染居中音频播放器卡片（圆形波形标识带 `corner-shape: round`、标题、可选 `mm:ss` 时长、原生 `<audio controls>`），隐藏缩放与底部栏；切换/关闭/卸载时主动暂停播放。
   - 混排缩略图条：音频显示图标块，视频显示 `posterUrl` 或 `<video muted playsInline preload="metadata">` 并叠加角标，图片沿用 `<img>`。
6. `.omx-slot-card` 在存在可用 URL 与预览回调时挂 `is-previewable`、`role="button"`、`tabIndex` 与键盘处理；点击或回车移除按钮绝不触发预览；满 3 张叠卡收起态首次点击/回车先展开叠卡，展开后点击任意卡片再打开预览。

## 假设

1. 根因是 `MediaSlotGroup.jsx` 中的 `.omx-slot-card` 缺少点击/键盘预览事件绑定，`MediaViewerComposer.jsx` 也未向卡槽透传预览回调；同时 `FullscreenImagePreview.jsx` 未实现 `audio` 播放界面、混排缩略图区分以及 `composer-slot` 纯预览/嵌套预览模式。
2. 复用现有 `store.openFullscreenPreview` 的 `source: 'composer-slot'` 字段及 `media-viewer-store.js` 已保留的 `type`、`durationSec`、`posterUrl`、`mime`、`localPath` 契约，无需修改共享包即可完成闭环。

## 证伪方式

1. 若点击已填图片、视频或音频卡片后未出现 `.omx-fp-overlay[data-source="composer-slot"]`，或对应媒体元素未就绪（图片 `naturalWidth === 0`、视频 `controls !== true` / `readyState < 1`、音频 `.omx-fp-audio` `controls !== true` / `duration <= 0`），则实现失败。
2. 若 `source === 'composer-slot'` 预览中仍出现底部标注工具条、底部输入框或「在图像生成面板打开」按钮，或音频/槽位视频仍显示缩放菜单，则纯预览契约失败。
3. 若点击或键盘聚焦 `.omx-slot-remove` 按回车时打开了预览浮层，或叠卡收起态首次点击未展开反而直接打开预览，则事件隔离失败。
4. 若在外层全屏预览已打开时点击底部输入框参考卡覆盖了外层原图，或按一次 `Escape` 同时关闭了两层浮层，则嵌套预览隔离失败。
5. 若深色、浅色或 `390px` 窄屏下出现横向溢出、浮层 `backdrop-filter`、非正圆圆形图标、或破坏 `#1626` 移除按钮外角锚定回归，则验收失败。

## 免调研声明

本改动局限于 `plugins/plugins/omnimux-viewer` 单插件内部的卡片点击交互与既有 `FullscreenImagePreview` 增强，不新增第三方依赖，不修改 `plugins/packages/*` 公共包导出或跨插件协议，不涉及安全边界或桌面壳打包流程，属于 L1 局部交互复用与补全。

## 回归验证

### 素材卡槽点击无响应且缺少音频/混排/嵌套安全预览

- 输入范围：`MediaSlotGroup` 与 `FullscreenImagePreview` 渲染的图片（PNG）、视频（`MediaRecorder` WebM）、音频（2.0s PCM16 WAV）已填素材卡，本地上传原始 MIME `item.type`，跨槽重复 URL 与同槽重复 ID 非法 URL（`javascript:`），满 3 张叠卡收起与展开，移除按钮点击与键盘 `Enter` 激活，外层全屏预览内嵌套打开参考卡；覆盖深色、浅色与 `390×740` 窄屏。
- 性质：点击或键盘激活安全 URL 素材卡时打开纯预览态（`source === 'composer-slot'`），图片保留缩放且无塌缩（`640×440`），视频展示原生 `controls` 且帧就绪，音频展示正圆波形图标（`corner-shape: round`）、`00:02` 时长及原生播放控件并在切图/关闭/卸载时暂停捕获到的旧节点；混排缩略图栏区分图片、视频与音频；纯预览隐藏底部栏与「在图像生成面板打开」；移除按钮独立作为 `.omx-slot-card-media` 兄弟元素，点击或按 `Enter` 删除卡片且不打开预览；叠卡收起态首次点击先展开；嵌套预览层级高于外层且按一次 `Escape` 仅关内层、保留外层标题与草稿。
- 属性用例：`plugins/plugins/omnimux-viewer/src/media-viewer/slot-card-preview.e2e.test.js`
- 撤回后失败：在内存备份后将 `MediaSlotGroup.jsx` 中 `canPreview` 临时撤回为 `false` 并运行 `node --test plugins/plugins/omnimux-viewer/src/media-viewer/slot-card-preview.e2e.test.js`，返回退出码 `1`（0 pass / 1 fail：`Timed out waiting for: image preview loaded`）。
- 恢复后通过：写回恢复后执行同一命令返回退出码 `0`（1 pass / 0 fail）。

兄弟路径排查：已核查 `fullscreen-image-preview.test.js`（10/10 通过）、`video-multiframe-notes.e2e.test.js`（1/1 通过）、`slot-remove-anchor.e2e.test.js`（纳入 `omnimux-viewer` 测试并全部通过），非槽位预览的视频多帧批注及 `#1626` 移除按钮外角锚定均未受影响；既有 `fullscreen-image-preview.e2e.test.js` 因历史导入名 `mountFullscreenPreviewHost` 与 `fullscreen-host.js` 导出 `mountLazyFullscreenPreviewHost` 不一致而无法打包，属存量无关问题，本次未改动。
