# 双视频分屏与慢放对比生成（`video-compare`）规范

## 目标与边界

复用 `plugins/plugins/omnimux-video` 既有的 `video_compare` 能力（支持 `compare` 与 `reveal_slowmo` 两种模式），在无限画布接入双视频分屏对比与单视频慢放对比生成能力。

- 零改动 `plugins/plugins/omnimux-video/` 与 `plugins/plugins/omnimux/`（保持底层工具面与上下文预算不变）。
- 全部代码改动收敛在 `plugins/plugins/omnimux-workflow/` 与本规范文件内。
- 入口一（双视频分屏对比）：多选恰好 2 个已就绪的本地视频节点时，在多选浮动胶囊工具栏展示中性「分屏对比」按钮，弹出不透明配置弹窗支持交换 A/B、左右/上下分屏、对齐较短/定格对齐较长、原视频声/对比视频声/静音以及角标开关与文案（上限 32 字）。
- 入口二（单视频慢放对比）：在视频节点工具栏「更多 -> 慢放对比」（可固定到顶部 5 槽位，默认不固定），弹出不透明配置弹窗支持高光起始/结束秒（跨度 ≤ 10s）、前后正常速度缓冲、逐帧慢放停留、峰值定格与局部放大倍数。
- 后端共用单一路由 `POST /omnimux-workflow/api/workspaces/:id/compare-video`，复用 `resolveStrictLocalVideoPath` 校验本地视频路径并阻断远程链接、目录穿越、虚拟媒体 `?path=` 走私与逃逸符号链接；始终新建独立下游视频节点并连线源节点，支持失败原位重试与重载失联自愈。

## 假设

1. 宿主运行环境提供 `videoProcess` seam，且已包含 `media_metadata` 与 `video_compare` 能力。
2. 当本机 FFmpeg 缺少 `libfreetype`/`drawtext` 时，`video_compare` 自动降级为无角标输出并在结果中返回 `degraded: ['drawtext-missing']`。
3. 慢放揭示对比输出为静音视频（`-an`），高光片段跨度限制在 10 秒以内，单段输入时长上限 600 秒，避免单次本地 CPU 重编码失控。

## 证伪方式

- 在 `videoCompareContract.test.mjs` 中验证两种模式的默认值、角标净化与 32 字截断、600s 输入时长限制、10s 高光跨度校验、区间边界及预计时长估算。
- 在 `videoCompare.test.mjs` 中使用确定性 `videoProcess` 替身验证跨来源 403、非法工作区标识 400、缺失工作区 404、远程与越界路径拒收、空 `mediaDir` 与缺 seam 返回 503、双视频与慢放两种模式透传参数、输出 `media_metadata` 探测、`degraded` 透传、422/503/504 错误映射与临时目录清理。
- 在 `planMultiSelectActions.test.mjs` 与 `planVideoCompareDownstream.test.mjs` 中验证仅选中 2 个视频时展示入口、共同父分组继承、非重叠槽位规划、双源/单源血缘连线与原位重试。
- 在 `FloatingSelectionToolbar.test.mjs` 与 `VideoCompareModal.test.mjs` 中验证中性胶囊按钮、双模态弹窗交互、A/B 交换、区间校验、Escape 与防误关、焦点恢复、亮暗语义令牌合规及双语无中点文案。
- 在 `toolbarDerivedTaskContract.test.mjs` 与 `videoToolsFoundation.test.mjs` 中验证统一派生契约与血缘来源覆盖。

## 开源对标与方案决策

- 决策级别：L2-Light
- 决策类型：feature
- 决策边界：在不改动 `omnimux-video` 与 `omnimux` 的前提下，将既有 `video_compare` 能力接入无限画布多选工具栏与单视频更多菜单，覆盖分屏对比和慢放揭示对比两个工作流场景。
- 参考依据：
  1. 仓内真源 `plugins/plugins/omnimux-video/src/engine/capabilities/compare.js`（已实现 `hstack`/`vstack` 分屏、`tpad` 定格补齐、`drawtext` 降级以及 `1x -> slowed zoomed reveal -> freeze -> 1x` 慢放序列），直接复用避免重复封装 FFmpeg。
  2. 仓内兄弟能力 `videoMerge`（多选入口、双源血缘规划、弹窗交互）与 `videoRetime`（`resolveStrictLocalVideoPath` 安全路径校验、语义令牌规范），保持交互与安全边界一致。
  3. 对标参考：LibTV / DaVinci Resolve / 剪映的对比预览工作流，采用双入口拆分为独立弹窗组件，避免单文件膨胀。
- 取舍：暂不暴露底层 `scoreDiff` 与 `worstFrameDest` 差异评分图导出，保持本 PR 界面简洁聚焦；双视频分屏与慢放对比各自独立弹窗文件并共用后端契约。

## 旧标准变更

- `plugins/plugins/omnimux-workflow/src/canvas/editor/utils/toolbarDerivedTaskContract.test.mjs` :: `TOOLBAR_DERIVED_ACTION_REGISTRY: 覆盖全部 27 个工具栏派生操作并满足统一契约`
  - 原断言：要求 `TOOLBAR_DERIVED_ACTION_REGISTRY` 长度及唯一 id 数为 `27`。
  - 修改理由：本 PR 新增视频对比派生操作 `video-compare`（`origin: 'video_compare'`），注册表数量按设计从 `27` 增至 `28`。
  - 新期望证据：同名测试更新为 `TOOLBAR_DERIVED_ACTION_REGISTRY: 覆盖全部 28 个工具栏派生操作并满足统一契约`，并与 `DERIVED_TASK_ORIGINS` 全量对齐。
- `VIDEO_LINEAGE_ORIGINS` 与 `ACTIVE_VIDEO_LINEAGE_MATERIAL_TYPES` 新增 `'video_compare': 'video'`。
