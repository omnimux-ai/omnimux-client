# 视频节点片段截取工具（Clip Trim）

- 关联工单：#1268
- 基准提交：`2a25b0d03`

## 背景与目标

为无限画布视频节点新增内联「片段截取」工具（视频工具栏系列 PR 2/11）。用户点击 `更多 -> 片段截取`（或将其固定到顶部 5 槽）后，在视频卡片下方展开互斥内联控制条，通过可复用的双端时间区间滑块（`VideoRangeScrubber`）或精确秒数输入选择 `[startSeconds, endSeconds]` 与音轨保留/静音开关，确认后在右侧新建独立视频节点（`origin: 'video_trim'`，非执行视觉溯源连线），源视频节点保持零侵入。

本期复用既有基础设施：
- `omnimux-video` `video_trim` 能力（支持 `startSeconds`、`endSeconds`、`keepAudio`、`precise`）。
- PR 1 共享的 `resolveSafeVideoSource.ts`（异步路径解析与防穿越）、`VideoNodeInlineToolHost.tsx`、`videoToolDownstreamPlanner.ts` 与 `VIDEO_TOOL_REGISTRY`。
- #1249 统一的 `DERIVED_TASK_ORIGINS`、`TOOLBAR_DERIVED_ACTION_REGISTRY`、`registerDerivedTask` / `releaseDerivedTask`、`shouldSelfHealDerivedTaskNode` 与 `isDerivedTargetStillActive`。

## 假设

1. **默认 5 槽宽度预算不变**：`clip-trim` 注册在 `VIDEO_TOOL_REGISTRY` 中且 `pinnable: true`，但默认 5 个钉选槽位保持不变，保证 350px 标准视频节点顶栏零退化；用户可从 `更多` 菜单直接打开或经 `自定义工具栏` 固定到顶栏。
2. **复用 `video_trim` 精确截取避免关键帧漂移**：用户拖选短片段（最小 `0.1s`）时默认传 `precise: true`，走重编码路径保证起止时长与画面帧精准匹配（同时兼容 `keepAudio: true/false`）。
3. **非执行视觉溯源边**：`video_trim` 与 `video_frame_capture` 一样在 `ACTIVE_VIDEO_LINEAGE_MATERIAL_TYPES` 登记 `video_trim -> 'video'`，连线只表示视觉来源，不把源视频拉入下游执行闭包。
4. **`VideoRangeScrubber` 可直接复用**：以纯受控 props（`duration`、`start`、`end`、`minSpan`、`onChange`、`onSeekPreview`）封装，后续 PR 8（片段重拍）与 PR 9（智能续写）直接复用。

## 证伪方式

若出现以下任一可观测现象即证明设计假设失效：

1. 3 秒合成视频（红/绿/蓝各 1 秒 + 440Hz 音轨）截取 `[1.0s, 2.5s]` 后，输出时长明显偏离 `1.5s`（允许编码误差 `±0.25s`），或中点帧不是绿色，`keepAudio: false` 时仍含音轨。
2. 非法区间（`startSeconds >= endSeconds`、`endSeconds - startSeconds < 0.1`、负数或 NaN）未返回 400，或跨来源请求未返回 403，或 `workspaceId` 路径穿越未被拒绝。
3. 点击截取时源视频节点被写入 `running`/`error` 状态，或连续点击多次互相覆盖而非创建独立节点，或失败后无法在下游节点就地重试。
4. `VideoTrimBar` / `VideoRangeScrubber` 在亮/暗双主题、`390px` 窄屏或打开态存在对比度不足、横向溢出或 Escape 直接取消节点选中。

可执行验证命令：
- `corepack pnpm --filter omnimux-workflow build && corepack pnpm --filter omnimux-workflow typecheck`
- `node --import ./plugins/plugins/omnimux-workflow/test-setup.mjs --test plugins/plugins/omnimux-workflow/src/workflow/videoTrim/videoTrim.test.mjs plugins/plugins/omnimux-workflow/src/canvas/editor/utils/planVideoTrimDownstream.test.mjs`
- `corepack pnpm prepush:check`

## 开源对标与方案决策

- 决策级别：L2-Light
- 决策类型：feature
- 决策边界：在 `omnimux-workflow` 新增 `trim-video` 路由、纯逻辑规划器、`VideoRangeScrubber` 与 `VideoTrimBar`，并注册 `clip-trim` 工具与 `video_trim` 溯源类型；不改动 `omnimux-video` 既有 `video_trim` 能力协议。

### 对标 1：仓内既有 `videoDepth` / `videoFrameCapture` 与 `omnimux-video` `video_trim`

- 来源：`plugins/plugins/omnimux-workflow/src/workflow/videoFrameCapture/` 与 `plugins/plugins/omnimux-video/src/engine/capabilities/trim.js`
- 固定版本：`2a25b0d03`
- 证据引用：`videoFrameCapture/{schema,errors,service}.ts`、`videoFrameCaptureRoutes.ts`、`trim.js`（`buildTrimReencodeArgs`）
- 证据等级：source-read
- 许可证核验：仓内自有代码，直接复用。
- 借鉴点：复用统一路由鉴权（`assertLocalWrite`）、`resolveSafeVideoSource` 异步安全解析、`persistProjectMedia` 项目落盘及 `video_trim` 重编码路径。
- 不采用及原因：不在 `omnimux-workflow` 自写 FFmpeg spawn 逻辑，避免绕过 `videoProcess` 接缝和超时取消治理。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（弹窗独立播放器截取） | 与画布节点解耦 | 增加一次全屏跳出，不如直接在节点下拖动直观 | 用户需来回对比节点上下文 | 放弃 |
| 方案 B（节点下方内联控制条 + 可复用双端滑块） | 上下文连续，实时联动源视频预览，`VideoRangeScrubber` 可直接复用给 PR 8/9 | 需注意 Escape 层级与窄屏布局 | 极窄节点下需允许精确数字输入兜底 | 采用 |

### 证伪条件与最小验证

- 推翻条件：真实 FFmpeg 截取输出时长或音轨状态不符合输入参数，或内联滑块在 `MaterialNode` 触发拖拽节点误移动。
- 最小实验：先跑真实 FFmpeg 3 秒三色合成视频 `[1.0s, 2.5s]`（含音轨/静音双用例）路由测试，再在隔离浏览器中实测亮/暗主题与 `390px` 窄屏滑块交互。
- 原创与许可证声明：全部为仓内原创实现，复用 Lucide 图标与共享设计 Token。

## 旧标准变更

- `plugins/plugins/omnimux-workflow/src/canvas/editor/utils/toolbarDerivedTaskContract.test.mjs` :: `TOOLBAR_DERIVED_ACTION_REGISTRY: 覆盖全部 7 个工具栏派生操作并满足统一契约`
  - 原断言：`TOOLBAR_DERIVED_ACTION_REGISTRY.length === 7` 且 `ids.size === 7`。
  - 变更原因：新增第 8 个工具栏派生操作 `clip-trim`（`origin: 'video_trim'`），严格遵守既有 `always-create`、`buttonShowsTaskStatus: false`、`sourceNodeMutation: 'none'` 与 `immediate` 契约。
  - 新期望证据：更新期望数量为 `8`，并继续校验与 `DERIVED_TASK_ORIGINS` 完全一致及全部统一契约字段。
