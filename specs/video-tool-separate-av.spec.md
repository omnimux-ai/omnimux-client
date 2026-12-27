# 视频节点分离音视频工具（音视频分离 / 提取人声 / 提取伴奏）

- 关联工单：#1292
- 基准提交：`5d9d06aee`

## 背景与目标

为无限画布视频节点新增「分离音视频」工具（视频工具栏系列 PR 5/11），通过三级菜单提供三种操作：
1. **音视频分离**（`mode: 'av'`）：先复用 `omnimux-video` 的 `audio_extract` 探针检测音轨（无音轨直接返回 `422 no-audio-stream`），再复用 `video_trim`（`keepAudio: false`，优先 `-c copy -an` 无损流复制）生成无声视频，在右侧纵向堆叠新建两个独立节点（无声视频 + 音频轨）。
2. **提取人声**（`mode: 'vocals'`）：复用 `audio_stems` 本地人声/伴奏分离能力，仅保留 `vocals.wav` 生成单个音频节点，其余临时分轨文件在 `finally` 中清理。
3. **提取伴奏**（`mode: 'music'`）：复用 `audio_stems`，仅保留 `music.wav` 生成单个音频节点，其余临时分轨文件在 `finally` 中清理。

既有的默认置顶工具「提取音频」（`extract-audio`）与历史 `audio_extract` 重试路径保持完全不变。

## 假设

1. **复用既有 `omnimux-video` 能力**：直接调用 `audio_extract`、`video_trim`（`keepAudio: false`）与 `audio_stems`，不修改 `omnimux-video` 能力清单数量（仍为 22 项）。
2. **严格溯源类型**：因 `ACTIVE_VIDEO_LINEAGE_MATERIAL_TYPES` 每个 origin 仅映射单一素材类型，新增 `video_separate_video -> 'video'` 与 `video_separate_audio -> 'audio'`（覆盖 `av` 双节点及 `vocals`/`music` 单节点），并在 `derivedTaskActivity` 与 `toolbarDerivedTaskContract` 中同步登记。
3. **无静默降级**：无音轨返回 `422 no-audio-stream`；缺少 `numpy`/`onnxruntime` 运行时返回可操作的 `503 stems-deps-missing`；绝不伪造空文件或静默回退。
4. **安全与清理**：全程异步 `node:fs/promises` I/O、`WORKSPACE_ID_RE`、`assertLocalWrite`、异步 `resolveSafeVideoSource`、目录与输出/暂存路径 `resolveSafeProjectPath(..., { rejectSymlinks: true })`、`lstat` 非空校验、生成安全文件名、受管 `mediaDir` 虚拟 `previewUrl === mediaUrl`、出错或完成时清理临时文件与分轨目录。

## 证伪方式

1. 跨来源请求未返回 403、非法工作区未返回 400、软链目录未返回 500 `unsafe-dest`。
2. 无音轨视频在 `av` 或 `vocals`/`music` 模式下未返回 `422 no-audio-stream` 或遗留输出文件。
3. `audio_stems` 返回 `audio-stems-deps-missing` 时未返回 `503 stems-deps-missing`，或成功后 `stems_*` 暂存目录未被清理（泄露 `original.wav` 或另一分轨）。
4. 真实 FFmpeg 合成带音轨视频执行 `mode: 'av'` 后，输出视频仍含音轨或输出音频不可解码。
5. 连续点击或 `av` 双节点并发创建时发生节点重叠，或修改了源视频节点数据；重试/失败结算未清空旧产物元数据。

## 开源对标与方案决策

- 决策级别：L2-Light
- 决策类型：feature
- 决策边界：仅在 `omnimux-workflow` 新增 `separate-av` 路由、规划器、`useVideoSeparateAvAction` 与注册项；不修改 `omnimux-video`，不影响既有 `extract-audio`。

### 对标 1：仓内 `omnimux-video` `audio_extract` / `video_trim` / `audio_stems` 与 `omnimux-workflow` `videoCleanRegion`

- 来源：`plugins/plugins/omnimux-video/src/engine/capabilities/{audio,trim,audio-stems}.js` 与 `plugins/plugins/omnimux-workflow/src/workflow/videoCleanRegion/`
- 固定版本：`5d9d06aee`
- 证据等级：source-read
- 许可证核验：仓内自有代码，直接复用。
- 借鉴点：复用既有 `-c copy -an` 无损剥离与 `audio_stems` 契约，并沿用 `videoCleanRegion` 的全部路径安全与元数据清理不变量。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（先跑 `video_trim` 再跑 `audio_extract`） | 并行度高 | 无音轨视频会白跑一次视频拷贝 | 静音素材浪费 I/O 并需多删一个文件 | 放弃 |
| 方案 B（先跑 `audio_extract` 探针，有音轨再跑 `video_trim`） | 快速识别静音视频，零多余拷贝 | 仅在正常有音轨时多几毫秒探针耗时 | 若 `only: 'video'` 则直接跳过音频提取 | 采用 |

### 证伪条件与最小验证

- 推翻条件：真实 FFmpeg 执行 `mode: 'av'` 后 `ffprobe` 在输出视频检测到音轨，或 `stems_*` 暂存目录残留未使用分轨。
- 最小实验：单测覆盖无音轨 422、`stems-deps-missing` 503、暂存目录清理、软链拒绝、双节点非重叠堆叠及失败元数据清空；真实 FFmpeg E2E 校验 `av` 分离结果与静音 422。
- 原创与许可证声明：全部为仓内原创实现。

## 旧标准变更

- `plugins/plugins/omnimux-workflow/src/canvas/editor/utils/toolbarDerivedTaskContract.test.mjs` :: `TOOLBAR_DERIVED_ACTION_REGISTRY: 覆盖全部 7 个工具栏派生操作并满足统一契约`
  - 原断言：`TOOLBAR_DERIVED_ACTION_REGISTRY.length === 10` 且 `ids.size === 10`。
  - 变更原因：新增第 11、12 个工具栏派生操作契约 `separate-av-video`（`origin: 'video_separate_video'`）与 `separate-av-audio`（`origin: 'video_separate_audio'`），分别对应分离出的无声视频节点和音频/人声/伴奏节点，严格遵守既有 `always-create`、`buttonShowsTaskStatus: false`、`sourceNodeMutation: 'none'` 与 `immediate` 契约。
  - 新期望证据：更新期望数量为 `12`，并继续校验与 `DERIVED_TASK_ORIGINS` 完全一致及全部统一契约字段。
