# 视频节点按镜头自动批量拆段（`video-scene-split`）规范

## 目标与边界

在无限画布视频节点工具栏「更多」菜单中接入可固定的「按镜头拆段」工具，复用现有本地 `omnimux-video` 的 `video_scene_detect`（自适应镜头切点检测）与 `video_split`（精准分段重编码切片）两项能力，实现自动识别镜头切点、灵敏度与最短镜头重检、勾选/合并相邻镜头、一键拆出多个独立视频节点。

- 不修改 `plugins/plugins/omnimux-video/` 下任何文件（工具描述与上下文预算零变动）。
- 仅处理工作区、项目绑定目录或插件媒体目录内的本地视频文件；拒绝远程协议、协议相对路径、目录穿越、虚拟媒体 `?path=` 走私与逃逸符号链接。
- 不修改源视频节点，始终新建多个不重叠的独立下游导入视频节点并连出非执行血缘连线；支持单段失败原位重试与刷新失联自愈。

## 假设

1. 宿主运行环境提供 `videoProcess` seam，且包含 `media_metadata`、`video_scene_detect` 与 `video_split` 能力。
2. `video_scene_detect` 在短于 300s 的常规视频上默认走自适应切点检测返回 `result.shots`，超出预算或指定 ffmpeg 检测器时返回 `result.scenes`（仅包含切点 `start`），工作流侧需同时兼容两种返回结构并钳制到 `[0, duration]`。
3. `video_split` 为每段输出 `segment-001.mp4` 至 `segment-NNN.mp4`（重编码保证切点帧级准确），并支持 `keepAudio` 开关。

## 证伪方式

- 在 `videoSceneSplitContract.test.mjs` 中验证自适应 `shots` 与传统 `scenes` 双格式归一化、零切点单镜头回退、相邻镜头合并重排索引以及 1 至 20 段与 600s 时长上限预检。
- 在 `videoSceneSplit.test.mjs` 中验证两条路由跨来源请求均返回 403、远程链接/协议相对路径/目录穿越/虚拟媒体 `?path=` 走私/逃逸符号链接均返回 400、超限阻断、`mediaKind: 'auto'` 真实 `has_audio` 探测、异常错误码净化与临时目录清理。
- 在 `tests/e2e/video-scene-split.e2e.test.mjs` 中使用真实 FFmpeg 合成 6s 三色三镜头有声视频，验证自动检测出 3 个镜头、批量拆分产出 3 个约 2s 的可播 MP4（均含视频与音频轨）以及 `keepAudio: false` 产出静音 MP4。
- 在 `VideoSceneSplitModal.test.mjs`、`planVideoSceneSplitDownstream.test.mjs` 与 `toolbarDerivedTaskContract.test.mjs` 中验证自动检测、取消旧请求、灵敏度重检、合并相邻镜头、勾选限制、英文无中文泄露、亮色对比度、工作区切换重置与多节点无重叠布局。

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：contract
- 决策边界：在不修改 `plugins/plugins/omnimux-video/` 的前提下，为无限画布视频节点新增 `split-video/detect` 与 `split-video/execute` 两个宿主路由及对应前端弹窗与多节点编排逻辑，支持 0.5s 至 600s 本地视频单次最多拆分 20 个独立下游视频节点。

### 对标 1：FFmpeg scene 滤镜检测与精准分段重编码

- 来源：FFmpeg 官方文档（`select` 滤镜与分段重编码 CLI）
- 固定版本：FFmpeg 6.x / 7.x 通用稳定参数契约（核查日期 2026-12-28）
- 证据引用：https://ffmpeg.org/ffmpeg-filters.html#select_002c-aselect 与 https://ffmpeg.org/ffmpeg.html（`select='gt(scene,t)'` 切点检测与分段重编码输出）
- 证据等级：local-run
- 许可证核验：系统外部 CLI 调用，不复制或随仓分发任何 FFmpeg 源码
- 借鉴点：先通过低成本检测产出候选切点，再经用户确认后执行帧精确重编码切片，避免盲切生成大量碎片或浪费算力
- 不采用及原因：不采用直接按固定秒数盲切或跳过预览确认直接落盘多节点的做法，容易在转场或快切视频里产生大量无用碎片段
- 反面样本或已知限制：纯流拷贝（`-c copy`）只能落在关键帧导致切点偏差数秒，因此复用 `video_split` 重编码路径确保起止帧准确

### 对标 2：仓内既有 `omnimux-video` `scene.js`/`split.js` 与 `planVideoSeparateAvDownstream.ts`

- 来源：`plugins/plugins/omnimux-video/src/engine/capabilities/scene.js`、`split.js` 与 `plugins/plugins/omnimux-workflow/src/canvas/editor/utils/planVideoSeparateAvDownstream.ts`
- 固定版本：基准提交 `6bc7a6d37`
- 证据引用：`plugins/plugins/omnimux-video/src/engine/capabilities/scene.js`、`plugins/plugins/omnimux-video/src/engine/capabilities/split.js`、`plugins/plugins/omnimux-workflow/src/canvas/editor/utils/planVideoSeparateAvDownstream.ts` 与 Issue #1406
- 证据等级：source-read
- 许可证核验：仓内自有代码复用
- 借鉴点：复用既有自适应镜头检测、精准切片、`resolveStrictLocalVideoPath`（`rejectSymlinks: true`）、多下游节点 `occupiedExtra` 非重叠槽位规划与 `VIDEO_LINEAGE_ORIGINS` 非执行血缘边
- 不采用及原因：不复用 `video_unit_split`（其输入面向已规划的参考分镜数量/图生视频切分，且缺少面向单条视频自由勾选/合并的检测接口）
- 反面样本或已知限制：`video_scene_detect` 的自适应模式有 300s 预算并可能退回 legacy `scenes` 格式，因此工作流契约层显式兼容双格式输出

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（基于现状最小改动，仅支持手动逐段使用 `clip-trim`） | 零新代码、无弹窗 | 多镜头视频需要用户手动拖胶片条重复截段数十次，效率极低 | 超过 3 个镜头的实拍或混剪视频无法快速拆分 | 放弃 |
| 方案 B（两步弹窗：本地自动镜头检测 + 勾选/合并微调 + `video_split` 批量生成多节点） | 零云端成本、切点可人工纠偏、帧精确输出、每段可独立重试 | 重编码长视频耗时较高（已加 600s 源时长与 20 段上限守卫） | 极端渐变或全程一镜到底仅检测出 1 段（已提供切到更高灵敏度的提示） | 采用 |

### 证伪条件与最小验证

- 推翻条件：真实 FFmpeg 6s 三色三镜头视频无法检测出 3 个镜头，或 `video_split` 拆出的片段时长偏差超过 ±0.3s 或丢失音频轨。
- 最小实验：通过 `tests/e2e/video-scene-split.e2e.test.mjs` 与真实浏览器 QA 运行自动检测与 3 段拆分，并用 `ffprobe` 校验每段分辨率、时长与音视频轨。
- 原创与许可证声明：全部新增代码均为仓内原创实现，未复制任何第三方代码或视觉资产。

## 旧标准变更

- `plugins/plugins/omnimux-workflow/src/canvas/editor/utils/toolbarDerivedTaskContract.test.mjs` :: `TOOLBAR_DERIVED_ACTION_REGISTRY: 覆盖全部 23 个工具栏派生操作并满足统一契约`
  - 原断言：要求 `TOOLBAR_DERIVED_ACTION_REGISTRY` 长度及唯一 id 数为 `23`。
  - 修改理由：本 PR 新增视频派生操作 `video-scene-split`（`origin: 'video_scene_split'`），注册表数量按设计从 `23` 增至 `24`。
  - 新期望证据：同名测试更新为 `TOOLBAR_DERIVED_ACTION_REGISTRY: 覆盖全部 24 个工具栏派生操作并满足统一契约`，并与 `DERIVED_TASK_ORIGINS` 全量对齐。
- `VIDEO_LINEAGE_ORIGINS` 与 `ACTIVE_VIDEO_LINEAGE_MATERIAL_TYPES` 新增 `'video_scene_split': 'video'`。
