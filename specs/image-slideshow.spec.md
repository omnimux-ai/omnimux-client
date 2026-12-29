# 多图一键合成配乐视频（`image-slideshow`）规范

## 目标与边界

复用 `plugins/plugins/omnimux-video` 既有的 `slideshow_export` 能力，在无限画布支持多选图片一键合成为带可选循环背景音乐的视频节点。

- 零改动 `plugins/plugins/omnimux-video/` 与 `plugins/plugins/omnimux/`（保持底层工具面与上下文预算不变）。
- 全部代码改动收敛在 `plugins/plugins/omnimux-workflow/` 与本规范文件内。
- 入口：多选至少 2 张图片节点（且未混选视频）时，在多选浮动胶囊栏展示中性「多图合视频」按钮；若选区中同时包含已就绪的本地音频节点，打开弹窗时自动预选为背景乐。
- 弹窗功能：支持调整图片顺序与删除（至少保留 2 张）、每图停留时长预设（1s/2s/3s/5s）与自定义数值（0.5–30s，总时长上限 600s）、转场方式（无转场/淡入淡出/左滑/右滑/推进）、画幅比例（跟随首图/16:9/9:16/1:1/4:3/3:4）、清晰度（720p/1080p/1440p/4K）、可选画布本地背景乐及音量调节（10%–200%，仅选中背景乐时展示）。
- 后端路由 `POST /omnimux-workflow/api/workspaces/:id/image-slideshow`：复用 `resolveStrictLocalImagePath` 与 `resolveStrictAudioSource`（严禁远程音频），在调用 `videoProcess` 前校验全部输入路径，临时目录落在媒体目录 `.tmp` 并在 `finally` 清理，输出独立下游视频节点并建立非执行血缘连线（`image|audio -> image_slideshow(video)`），支持失败原位重试与重载失联自愈。

## 假设

1. 宿主运行环境提供 `videoProcess` seam，且已包含 `slideshow_export` 与 `media_metadata` 能力。
2. 当本机 FFmpeg 不支持 `xfade` 滤镜时，`slideshow_export` 自动降级为无转场拼接并返回 `degraded: ['xfade-missing']`。
3. 至少需要 2 张图片以确保 `xfade` 滤镜链合法；总预计时长上限 600 秒以控制单次本地 CPU 重编码开销。
4. 配乐音量下限设为 `0.1`（避免底层 `Number(audioVolume) || 1.0` 将 `0` 误还原为满音量）；静音需求直接不传背景乐。

## 证伪方式

- 在 `imageSlideshowContract.test.mjs` 中验证图片数量（2–30）、每图时长（0.5–30s）、总时长上限（600s）、转场时长公式与 `slideshow.js` 对齐、音量范围（0.1–2.0）与无中点标签生成。
- 在 `subgraph.test.mjs` 中验证 `image -> image_slideshow(video)` 与 `audio -> image_slideshow(video)` 均被识别为非执行血缘连线并排除出 `full`/`subset` 执行依赖。
- 在 `imageSlideshow.test.mjs` 中使用确定性 `videoProcess` 替身验证 403 跨来源、400 非法工作区标识（先于请求体解析）、404 缺失工作区、400 参数边界、503 空 `mediaDir` 与缺失 seam、499 预取消、403 远程图片/音频与越界路径（不触发 seam）、422 无音轨（按真实 `probe.js` 字段）、无配乐与有配乐透传、`degraded: ['xfade-missing']` 透传、503/504 错误映射与临时目录清理。
- 在 `planMultiSelectActions.test.mjs`、`planImageSlideshowDownstream.test.mjs`、`FloatingSelectionToolbar.test.mjs` 与 `ImageSlideshowModal.test.mjs` 中验证多选显示规则、自动预选音频、共同父分组继承、原位重试、远端源不回退、亮暗语义令牌合规及双语无中点文案。
- 在 `toolbarDerivedTaskContract.test.mjs` 中验证统一派生契约（28 -> 29）。

## 开源对标与方案决策

- 决策级别：L2-Light
- 决策类型：feature
- 决策边界：在不改动 `omnimux-video` 与 `omnimux` 的前提下，将既有 `slideshow_export` 能力接入无限画布多选工具栏与配置弹窗。
- 参考依据：
  1. 仓内真源 `plugins/plugins/omnimux-video/src/engine/capabilities/slideshow.js`（已支持 `scale`/`pad` 画布对齐、`xfade` 转场与降级、`concat` 拼接及 `-stream_loop -1 -shortest` 循环配乐）。
  2. 仓内兄弟能力 `videoMerge` / `videoCompare`（多选入口、下游规划器、原位重试、安全路径校验与弹窗样式规范）。
  3. 对标参考：剪映 / LibTV 图集转视频工作流。
- 取舍：不暴露底层 `frameRate` 手动输入（默认 30fps），不放行远程图片或远程音频，不改变既有视频拼接和双视频分屏逻辑。

## 旧标准变更

- `plugins/plugins/omnimux-workflow/src/canvas/editor/utils/toolbarDerivedTaskContract.test.mjs` :: `TOOLBAR_DERIVED_ACTION_REGISTRY: 覆盖全部 28 个工具栏派生操作并满足统一契约`
  - 原断言：要求 `TOOLBAR_DERIVED_ACTION_REGISTRY` 长度及唯一 id 数为 `28`。
  - 修改理由：本 PR 新增多图合成视频派生操作 `image-slideshow`（`origin: 'image_slideshow'`），注册表数量按设计从 `28` 增至 `29`。
  - 新期望证据：同名测试更新为 `TOOLBAR_DERIVED_ACTION_REGISTRY: 覆盖全部 29 个工具栏派生操作并满足统一契约`，并与 `DERIVED_TASK_ORIGINS` 全量对齐。
