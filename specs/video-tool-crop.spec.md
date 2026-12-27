# 视频节点画面裁切工具（Video Crop）

- 关联工单：#1271
- 基准提交：`91b22d0e1`

## 背景与目标

为无限画布视频节点新增内联「画面裁切」工具（视频工具栏系列 PR 3/11），并在 `omnimux-video` 引擎补齐本地 FFmpeg `video_crop` 能力。用户点击 `更多 -> 画面裁切`（或将其固定到顶部 5 槽）后，在视频画面上叠加裁切遮罩、三分线网格与 8 个拖动手柄，并在卡片下方显示比例预设（自由 / 16:9 / 9:16 / 1:1 / 4:3 / 3:4）、实时偶数像素尺寸读数与取消/确认操作。确认后在右侧新建独立视频节点（`origin: 'video_crop'`，非执行视觉溯源连线），源视频节点保持零侵入。

本期复用既有基础设施：
- `omnimux-video` `video_process` 接缝（新增 `video_crop` 子能力，复用 `probeVideoStream` 与 `resolveInputPath`）。
- PR 1/PR 2 共享的 `resolveSafeVideoSource.ts`、`resolveSafeProjectPath(..., { rejectSymlinks: true })`、`VideoNodeInlineToolHost.tsx`、`videoToolDownstreamPlanner.ts` 与 `VIDEO_TOOL_REGISTRY`。
- 统一的 `DERIVED_TASK_ORIGINS`、`TOOLBAR_DERIVED_ACTION_REGISTRY`、`registerDerivedTask` / `releaseDerivedTask`、`shouldSelfHealDerivedTaskNode` 与 `isDerivedTargetStillActive`。

## 假设

1. **偶数像素对齐保证全播放器兼容**：`yuv420p` 编码要求宽高均为偶数（>= 2），`computeCropRect` 将归一化或像素坐标与宽高对齐到偶数并限制在源画面范围内。
2. **默认 5 槽宽度预算不变**：`video-crop` 注册在 `VIDEO_TOOL_REGISTRY` 中且 `pinnable: true`，但不进入默认 5 个钉选槽位。
3. **非执行视觉溯源边**：`video_crop` 在 `ACTIVE_VIDEO_LINEAGE_MATERIAL_TYPES` 中映射为 `video`，连线仅表征视觉来源，不把源视频拉入下游执行闭包。
4. **严格输出路径安全**：工作流路由同时对输出目录与目标文件执行 `resolveSafeProjectPath(..., { rejectSymlinks: true })`；托管 `mediaDir` 返回虚拟 `previewUrl === mediaUrl`；空输出或持久化失败时删除暂存文件。

## 证伪方式

若出现以下任一现象即证明假设失效：

1. 320x240 合成视频按归一化 `[0.25, 0.25, 0.5, 0.5]` 裁切后，输出尺寸不等于 `160x120`，或奇数坐标/尺寸裁切后 FFmpeg 报错或产生奇数宽高。
2. 非法区域（负数、越界、宽/高过小、NaN）未返回 400，跨来源请求未返回 403，或软链输出目录未被拒绝。
3. 确认裁切后修改了源视频节点状态，或连续点击两次相互覆盖而非生成两个独立下游节点，或失败卡无法就地重试。
4. `VideoCropOverlay` 在亮/暗双主题或 `390px` 窄屏下出现手柄不可拖、比例预设越界、文字溢出或 Escape 直接取消节点选中。

可执行验证命令：
- `corepack pnpm --dir plugins run build:all`
- `corepack pnpm --filter omnimux-video test`
- `corepack pnpm --dir plugins run verify:tools && corepack pnpm --dir plugins run test:agent-tools`
- `node --import ./plugins/plugins/omnimux-workflow/test-setup.mjs --test plugins/plugins/omnimux-workflow/src/workflow/videoCrop/videoCrop.test.mjs plugins/plugins/omnimux-workflow/tests/e2e/video-crop.e2e.test.mjs plugins/plugins/omnimux-workflow/src/canvas/editor/utils/planVideoCropDownstream.test.mjs`
- `corepack pnpm prepush:check`

## 开源对标与方案决策

- 决策级别：L2-Light
- 决策类型：feature
- 决策边界：在 `omnimux-video` 新增 `video_crop` 子能力并更新工具清单（21 -> 22）；在 `omnimux-workflow` 新增 `crop-video` 路由、规划器、`VideoCropOverlay` 与 `useVideoCropAction`。

### 对标 1：仓内 `omnimux-video` `trim.js` 与 `omnimux-workflow` `videoTrim`

- 来源：`plugins/plugins/omnimux-video/src/engine/capabilities/trim.js` 与 `plugins/plugins/omnimux-workflow/src/workflow/videoTrim/`
- 固定版本：`91b22d0e1`
- 证据引用：`trim.js`、`frame-analysis.js`（`probeVideoStream`）、`videoTrim/{errors,schema,service}.ts`
- 证据等级：source-read
- 许可证核验：仓内自有代码，直接复用。
- 借鉴点：完全复用统一路由鉴权、异步路径解析、软链防逃逸、空文件清理与 `videoProcess` 接缝；不引入第三方裁切库，减少包体积。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（弹窗独立裁切编辑器） | 空间大 | 脱离画布上下文，增加弹窗切换 | 多节点并行预览不够直观 | 放弃 |
| 方案 B（视频卡片原位遮罩 + 8 手柄 + 下方精简预设条） | 与画布上下文一致，直观还原参考交互，卡片比例实时可见 | 需严格拦截指针事件防止误拖节点 | 极小视频缩放比下需保留预设按钮快速选比例 | 采用 |

### 证伪条件与最小验证

- 推翻条件：FFmpeg `crop` 对偶数对齐后尺寸异常或输出无法被 `ffprobe` 正常解析，或 8 手柄拖拽时误触发画布节点拖动。
- 最小实验：真实 FFmpeg 裁切 320x240 合成视频（4:3 含音轨 / 1:1 静音双用例）并用 `ffprobe` 验证精确宽高；隔离浏览器实测拖拽、比例预设、贴边手柄、亮/暗主题与 `390px` 窄屏。
- 原创与许可证声明：全部为仓内原创实现，复用 Lucide 图标与共享设计 Token。

## 旧标准变更

- `plugins/plugins/omnimux-workflow/src/canvas/editor/utils/toolbarDerivedTaskContract.test.mjs` :: `TOOLBAR_DERIVED_ACTION_REGISTRY: 覆盖全部 7 个工具栏派生操作并满足统一契约`
  - 原断言：`TOOLBAR_DERIVED_ACTION_REGISTRY.length === 8` 且 `ids.size === 8`。
  - 变更原因：新增第 9 个工具栏派生操作 `video-crop`（`origin: 'video_crop'`），严格遵守既有 `always-create`、`buttonShowsTaskStatus: false`、`sourceNodeMutation: 'none'` 与 `immediate` 契约。
  - 新期望证据：更新期望数量为 `9`，并继续校验与 `DERIVED_TASK_ORIGINS` 完全一致及全部统一契约字段。
- `plugins/plugins/omnimux-video/src/engine/capabilities.test.js` :: `registry: exactly 21 slugs`
  - 原断言：`SLUGS.length === 21`。
  - 变更原因：新增 `video_crop` 子能力用于视频画面裁切。
  - 新期望证据：更新用例名为 `registry: exactly 22 slugs`，断言 `SLUGS.length === 22` 且包含 `video_crop` 及全部原有 21 个 slug。
