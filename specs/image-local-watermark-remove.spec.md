# 图片本地去水印（`remove_watermark`）规范

## 目标与边界

在无限画布图片节点工具栏中接入已有的本地 `omnimux-video` `video_clean_region`（`imageUrl`）能力，支持多框选区域绘制、移动、删除、撤销/重做/清空，以及智能选择、邻域插值、柔和模糊三种修复方式。

- 仅改动 `plugins/plugins/omnimux-workflow`，不修改 `plugins/plugins/omnimux-video`（避免抬升视频插件上下文预算）。
- 仅允许工作区、项目绑定目录或插件媒体目录内的本地图片路径；显式拒绝 `http://`、`https://`、`file://` 等任意协议、路径穿越和符号链接逃逸。
- 不原地修改源图片节点，始终新建下游导入图片节点并保留血缘连线；支持失败就地重试和刷新后失联自愈。

## 假设

1. 宿主运行环境提供 `videoProcess` seam，且 `video_clean_region` 支持 `imageUrl`（与 `videoUrl` 互斥）及 `1..32` 个归一化选框 `regions`。
2. `imageUrl` 模式不支持 `'auto'` 整图检测，必须由用户框选至少 1 处归一化区域。
3. 源图片为 `.jpg`/`.jpeg` 时输出 JPEG，其余格式（PNG/WebP/GIF 等）统一输出无损 PNG。

## 证伪方式

- 在 `imageWatermarkContract.test.mjs` 中验证框选裁剪边界、不同宽高比下的 `object-fit: contain` 投影几何、1..32 数量限制、撤销/重做栈以及非法输入拒绝。
- 在 `imageCleanRegion.test.mjs` 中验证跨来源写请求返回 403、远程链接和目录穿越和逃逸符号链接被拒绝、`?rel=` / `?path=` / `/media/` 本地路径安全解析、精准透传 `imageUrl`/`regions`/`method`/`padFraction` 到 `video_clean_region`、以及失败时临时目录清理。
- 在 `tests/e2e/image-clean-region.e2e.test.mjs` 中挂载真实 `omnimux-video` 公开 `videoProcess` seam，对带高对比度水印矩形的真实 PNG 执行去水印并核验输出图片生成及水印区域像素变化。
- 在 `ImageWatermarkRemoveOverlay.test.mjs` 中验证未框选禁用提交、绘制/移动/删除/撤销/重做/清空、模式切换、Escape 关闭、CSS 不透明与 `box-sizing: border-box` 契约。
- 在真实浏览器 Dev 画布中导入带水印测试 PNG，框选水印后执行真实本地 FFmpeg 去水印，核验下游节点渲染清晰且水印被擦除。

## 开源对标与方案决策

- 现有云端抹除能力依赖图像编辑模型并按次计费，且涉及外网上传。
- 仓内已有的本地 `omnimux-video` `video_clean_region`（基于 FFmpeg `delogo` 与 `boxblur` 邻域插值）可直接处理单张本地图片，零云端成本、零 GPU 依赖、数据不出本机，且适合快速清除角落文字与水印标记。

## 旧标准变更

- `plugins/plugins/omnimux-workflow/src/canvas/editor/utils/toolbarDerivedTaskContract.test.mjs` :: `TOOLBAR_DERIVED_ACTION_REGISTRY: 覆盖全部 21 个工具栏派生操作并满足统一契约`
  - 原断言：要求 `TOOLBAR_DERIVED_ACTION_REGISTRY` 长度及唯一 id 数为 `21`。
  - 修改理由：本 PR 新增图片派生操作 `image-remove-watermark`（`origin: 'image_remove_watermark'`），注册表数量按设计从 `21` 增至 `22`。
  - 新期望证据：同名测试更新为 `TOOLBAR_DERIVED_ACTION_REGISTRY: 覆盖全部 22 个工具栏派生操作并满足统一契约`，并与 `DERIVED_TASK_ORIGINS` 全量对齐。
- `imageToolsDerivedTaskAlignment.test.mjs` 断言覆盖的本地派生图片任务来源由 4 类扩展至 5 类（新增 `IMAGE_REMOVE_WATERMARK_ORIGIN`）。
