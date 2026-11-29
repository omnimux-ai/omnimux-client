# 素材卡槽支持图像与视频多选导入并对接模型契约

关联 Issue：#476

## 背景与问题

生成区底部的参考素材选择器（`ReferencePickerPopover`）与素材卡槽（`MediaSlotGroup`、`MediaViewerComposer`）当前存在四项能力缺口：

1. 本地文件上传 `<input type="file">` 缺少 `multiple` 属性且 `accept` 仅声明粗粒度媒体大类，每次只处理首个文件，未对接当前模型槽位的 `max` 与 `allowedMimes`。
2. 资产库选项卡仅支持单击即关的单选操作，缺少多选勾选、序号标记与批量添加能力；无独立封面的视频资产在网格内仅渲染 `<img>`，无法正常预览。
3. 图像模式下当卡槽为空时，`MediaViewerComposer` 将自适应的 `text_to_image` 传入 `slotPlan`，退回硬编码引导槽（固定上限 `4`、空格式白名单），未反映真实模型能力（如 `gpt-image-2.5` 仅支持 1 张、`muse-image` 支持 10 张及 7 种格式、`nano-banana-2-lite` 支持 14 张与 7MB 限制）。
4. 桌面端本地选入的视频缺少磁盘路径直通 `/omnimux-workflow/api/local-file` 的映射，同时 10 至 30 张高上限叠卡悬停展开时卡槽行缺少横向滚动容错。

## 目标与契约对照

所有数量上限、MIME 白名单、体积限制、时长限制与组合规则锁均以 `/omnimux/model-catalog` 返回的各模型 `operations[].inputs[]` 为唯一真源：

| 类别 | 代表模型 | 操作 | 槽位与数量上限 | 格式与尺寸限制 |
| --- | --- | --- | --- | --- |
| 图像 | `gpt-image-2.5` | `multi_reference` | 参考图最多 1 | JPEG / PNG / WebP，单文件不超过 5MB |
| 图像 | `muse-image` | `image_to_image` | 参考图最多 10 | JPEG / PNG / GIF / WebP / HEIC / HEIF / AVIF，单文件不超过 40MB |
| 图像 | `nano-banana-2-lite` | `image_to_image` | 参考图最多 14 | PNG / JPEG / WebP / HEIC / HEIF，单文件不超过 7MB |
| 视频 | `seedance-2-5` | `video_multi_ref` | 图片 30 / 视频 10 / 音频 10 | 图 8 种格式 ≤30MB；视频 MP4 / MOV ≤200MB；音频 WAV / MP3 ≤15MB |
| 视频 | `seedance-2-5` | `video_edit` / `video_extend` | 源视频最多 1 | 视频 MP4 / MOV，单文件不超过 200MB |
| 视频 | `wan-3.0` | `video_multi_ref` | 图片 10 / 视频 5 / 音频 5 | 图 JPEG / PNG / BMP / WebP ≤20MB；视频 MP4 / MOV ≤100MB；音频 ≤15MB |
| 视频 | `seedance-2-0` | `video_multi_ref` | 图 9 / 视频 3 / 音频 3 | 音频受 `inputGroups` 组合锁约束 |
| 视频 | `muse-video` | `video_multi_ref` | 参考图最少 2 最多 10 | JPEG / PNG / WebP |
| 视频 | `minimax-h3-video` | `video_multi_ref` | 图 9 / 音频 3 | 音频与参考图按契约独立成槽 |

## 交互与架构方案

1. **契约直通与 MIME 扩展**：
   - `MediaViewerComposer` 在图像模式下用 `slotOperationId = undefined` 计算 `slots` 与 `slotOperation`，保留 `currentOperationId` 用于自适应标签回显与提交，同时让空槽与单图态始终消费模型真实参考槽上限与 `allowedMimes` / `maxSizeMb`。
   - `media-slot.js` 扩展 `inferMimeType`（补全 `.heic` / `.heif` / `.avif` / `.tif` / `.tiff` / `.mpeg` / `.mpg` / `.flac`），新增 `acceptForSlot(slot)`（将模型 `allowedMimes` 映射为完整 `accept` 列表与扩展名别名）及 `formatSlotFormatSummary(slot)`（紧凑契约摘要）。
2. **本地多选上传与桌面视频直通**：
   - `<input type="file">` 绑定 `accept={acceptForSlot(targetSlot)}` 与 `multiple={remaining > 1}`。
   - `handleLocalUpload` 遍历全部选中文件并统一进入共享校验逻辑，逐项携带运行中 `existing` 上下文校验格式、单文件体积、单段与累计总时长及剩余配额；被拒绝或超限截断文件的 `blob:` URL 立即释放。
   - 桌面宿主环境通过 `window.__DSH_HOST_PATHS__?.pathFor` 读取本地视频真实路径并映射为 `/omnimux-workflow/api/local-file?path=...`，无需生成伪造 `blob:`，可在卡槽 `<video>` 预览并在提交时经网关流式上传。
3. **资产库多选与单点双模**：
   - 当 `remaining === 1` 时保持单点即入、不显示多选控件；当 `remaining > 1` 时，保留常规单击即入习惯（兼容既有 `#3278` 单击选取契约），同时支持通过卡片右上角勾选圆点或底栏「多选」按钮进入跨 Tab 多选态，显示序号角标与实时已选计数，点击「添加 N 项」原子批量入槽。
   - `picker-asset-mime.js` 与 `ReferenceAssetThumb` 保留资产大小与时长字段及 `hasImageCover` 标识，无独立图片封面的视频卡片改用 `<video preload="metadata" muted playsInline>` 预览与左下角视频角标。
4. **叠卡展开横向滚动容错**：
   - `MediaSlotGroup` ≥3 项收拢为扇形叠卡，悬停展开时卡面回正；`.omx-mv-prompt-row .omx-slot-row` 设置 `max-width` 与隐藏滚动条的横向滚动，防止 10 至 30 张展开时挤压输入区。

## 假设

当 `MediaViewerComposer` 在图像模式下把模型真实参考槽契约直接透传给 `MediaSlotGroup` 与 `ReferencePickerPopover`，并且两端共享同一份 `validateAssetForSlot` / `rejectionOf` 校验管线时：模型契约字段的变更将直接决定系统文件选择器的 `accept` 与 `multiple` 能力、资产库多选上限、单文件体积/时长拦截以及叠卡计数显示，不会出现“单选模型允许选多文件”或“高上限模型被旧默认上限 4 锁死”的状态分裂；同时仅通过勾选圆点或底栏「多选」激活多选模式，可完整保留既有单击资产卡片直接入槽并关闭弹层的回归契约。

## 证伪方式

回退以下两处核心改动之一：
1. 将 `MediaViewerComposer.jsx` 的 `slotOperationId` 恢复为直接把自适应 `text_to_image` 的 `currentOperationId` 传入 `slotPlan`，或把 `ReferencePickerPopover.jsx` 的 `<input type="file">` 恢复为无 `multiple` 且硬编码 `accept`。
2. 重新运行 `node --test plugins/plugins/omnimux-viewer/src/media-viewer/slot-multiselect-contract.test.js`：预期图像空槽模型上限断言（`gpt-image-2.5` `max === 1` 与 `muse-image` `max === 10`）、多文件本地导入叠卡计数断言（`4` 张同时入槽与 `.omx-slot-group.is-piled`）以及视频契约 `accept` / `multiple` 断言直接失败；恢复修改后全部测试用例通过，且所有历史单测与门禁全绿。

## 影响文件

- `plugins/plugins/omnimux-viewer/src/media-viewer/media-slot.js`
- `plugins/plugins/omnimux-viewer/src/media-viewer/picker-asset-mime.js`
- `plugins/plugins/omnimux-viewer/src/media-viewer/MediaSlotGroup.jsx`
- `plugins/plugins/omnimux-viewer/src/media-viewer/MediaViewerComposer.jsx`
- `plugins/plugins/omnimux-viewer/src/media-viewer/ReferencePickerPopover.jsx`
- `plugins/plugins/omnimux-viewer/src/media-viewer/MediaViewerTab.jsx`
- `plugins/plugins/omnimux/src/client/media-viewer/styles.js`
- `plugins/plugins/omnimux/src/media/gateway-upload.js`
- `plugins/plugins/omnimux-viewer/src/media-viewer/slot-multiselect-contract.test.js`
- `plugins/plugins/omnimux-viewer/src/media-viewer/slot-multiselect-contract.e2e.test.js`
- `plugins/plugins/omnimux-viewer/test-support/slot-multiselect-476/slot-multiselect-qa.mjs`
- `docs/evidence/feat-slot-multiselect-contract/`
