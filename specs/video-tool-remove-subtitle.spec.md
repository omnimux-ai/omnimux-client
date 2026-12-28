# 视频节点去字幕工具（智能去字幕 / 框选去字幕）

- 关联工单：#1288
- 基准提交：`1ec6fee27`

## 背景与目标

为无限画布视频节点新增「去字幕」工具（视频工具栏系列 PR 4/11），复用 `omnimux-video` 既有的 `video_clean_region` 本地 FFmpeg 能力，提供两种模式：
1. **智能去字幕**（`mode: 'auto'`）：在节点下方显示简洁确认条，调用 `video_clean_region` 自动识别固定字幕带或叠加层；若未检测到目标区域，显式返回 `422` 错误并删除未改动副本，绝不伪造已擦除结果。
2. **框选去字幕**（`mode: 'box'`）：在视频画面上按 `computeContainedVideoBox` 贴合真实播放区域，支持拖拽新建多个归一化矩形框、移动选框、撤销、重做与清空；无选框时禁用提交按钮。

确认后在右侧新建独立视频节点（`origin: 'video_remove_subtitle'`，非执行视觉溯源连线），源视频节点保持零侵入。

## 假设

1. **复用既有 `video_clean_region` 能力**：不改动 `omnimux-video` 工具契约与数量（仍为 22 项），直接在 `omnimux-workflow` 新增 `remove-subtitle` 路由与前端内联工具。
2. **默认 5 槽宽度预算不变**：`remove-subtitle` 注册在 `VIDEO_TOOL_REGISTRY` 中且 `pinnable: true`，带 2 个子菜单项（智能去字幕、框选去字幕），不占默认 5 槽。
3. **非执行视觉溯源边**：`video_remove_subtitle` 映射到 `'video'`。
4. **安全与视觉规范沿用 PR 3 基线**：`resolveSafeProjectPath(..., { rejectSymlinks: true })`、`lstat`、生成安全 `.mp4` 存储文件名、`mediaDir` 虚拟 `previewUrl`、`--dsw-alias-label-on-color` 边框、分离遮罩与手柄层。

## 证伪方式

1. `box` 模式空 `regions` 或越界坐标未返回 400；跨来源未返回 403；软链输出目录未被拒绝。
2. `auto` 模式在 `regionCount === 0` / `no-overlays-detected` 时仍返回 200 或保留输出文件。
3. 合成带亮白底部字幕条的 320x240 MP4 经 `box` 模式擦除后，底部区域像素与源帧差异不足或音轨丢失。
4. `VideoSubtitleRemoveOverlay` 在黑边容器、亮/暗主题或 `390px` 窄屏下出现坐标偏移、手柄裁切或横向溢出。

## 开源对标与方案决策

- 决策级别：L2-Light
- 决策类型：feature
- 决策边界：仅在 `omnimux-workflow` 新增 `remove-subtitle` 路由、规划器、`VideoSubtitleRemoveOverlay`、`VideoSubtitleRemoveBar` 与 `useVideoCleanRegionAction`；不修改 `omnimux-video`。

### 对标 1：仓内 `omnimux-video` `clean-region.js` 与 `omnimux-workflow` `videoCrop`

- 来源：`plugins/plugins/omnimux-video/src/engine/capabilities/clean-region.js` 与 `plugins/plugins/omnimux-workflow/src/workflow/videoCrop/`
- 固定版本：`1ec6fee27`
- 证据等级：source-read
- 许可证核验：仓内自有代码，直接复用。
- 借鉴点：复用 `video_clean_region` 既有 `regions: 'auto' | [...]` 契约与 `videoCrop` 全套路径/清理/叠加层范式。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（仅提供框选模式） | 实现最简单 | 固定底部字幕场景仍需手动拉框 | 长视频固定字幕带操作繁琐 | 放弃 |
| 方案 B（智能自动检测 + 多框手动擦除） | 一键覆盖常见硬字幕带，复杂位置可用框选兜底 | 自动检测未命中时须显式报错引导用户切框选 | 无明显对比度或动态漂移字幕需切手动框选 | 采用 |

### 证伪条件与最小验证

- 推翻条件：真实 FFmpeg `video_clean_region` 擦除后字幕带像素无变化，或 `auto` 未命中时返回假成功。
- 最小实验：单测覆盖 `auto` 0 区域 422 与删除文件；真实 FFmpeg E2E 校验合成字幕条前后像素均值差与音轨保留；浏览器实测亮/暗主题、画框/撤销/重做与 `390px` 窄屏。
- 原创与许可证声明：全部为仓内原创实现。

## 旧标准变更

- `plugins/plugins/omnimux-workflow/src/canvas/editor/utils/toolbarDerivedTaskContract.test.mjs` :: `TOOLBAR_DERIVED_ACTION_REGISTRY: 覆盖全部 7 个工具栏派生操作并满足统一契约`
  - 原断言：`TOOLBAR_DERIVED_ACTION_REGISTRY.length === 9` 且 `ids.size === 9`。
  - 变更原因：新增第 10 个工具栏派生操作 `remove-subtitle`（`origin: 'video_remove_subtitle'`），严格遵守既有 `always-create`、`buttonShowsTaskStatus: false`、`sourceNodeMutation: 'none'` 与 `immediate` 契约。
  - 新期望证据：更新期望数量为 `10`，并继续校验与 `DERIVED_TASK_ORIGINS` 完全一致及全部统一契约字段。
