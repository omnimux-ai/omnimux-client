# Spec: 视频复刻确定性取证、11 类转场、视觉调研分层 IR 与对比评分（Phase 3A，#1156）

## 问题与范围

Phase 1（#1139 / #1140）与 Phase 2（#1141 / #1142）已建立爆款复刻规划门禁、纯 JS 自适应切镜、`video_unit_split`、`video_retime` 与 `video_compare`。对照 `JuneYaooo/rea-video@80deb2b4`，运行时仍缺少以下确定性取证与分层调研能力：

1. **`media_metadata` 缺少取证标签与帧率/音频细节**：当前 `probe.js` 仅返回宽高、时长、编码与码率，不读取 `r_frame_rate`、`avg_frame_rate`、`nb_frames`、`format_tags` 与 `stream_tags`，无法识别平台二次转码（如 `Tencent CAPD MTS` / `Wxmm_` / `vid:v...`）、GB 45438 AIGC / C2PA 隐式标识及拍摄设备标签。
2. **缺少确定性画面取证与 11 类转场分类**：`frame-analysis.js` 尚未提供去黑边内容框检测、`24→30` 周期重复帧检测、Immerkær 噪声与 8x8 平坦块/4-bit 调色板/轴对齐边缘测量、打光与调色倾向、`still_motion` 推拉参数估算、跨切镜常驻叠加框/循环贴纸检测、`sameClipAs` 复用镜头去重、0.25s 节奏变化曲线以及带方向与跨度的 11 类转场分类（`fade`、`flash`、`dissolve`、`wipe`、`slide`、`whip`、`zoom`、`spin`、`blur`、`glitch`、`shake`）。
3. **缺少自适应视觉调研接触表与分层拆片包（`VIDEO.md`）**：单次整片送入多模态分析 Token 成本高且难以复核模糊转场，缺少按视觉变化率采样的总览接触表、区间放大接触表与按需读取的 `VIDEO.md` + `video/timeline.md` + `video/rhythm.md` + `video/forensics.json` 分层 IR。
4. **`video_compare` 缺少量化像素差异打分与慢放揭秘短片**：双屏视频无法直接给出最低分问题区间与最差帧对比图，也缺少局部慢放揭秘模式（`reveal_slowmo`）。

**Phase 3A 边界**：在现有 `omnimux-video` 的 `video_process` 工具内新增 2 个子能力（`video_forensics`、`video_survey`），升级 `media_metadata`、`video_scene_detect`（新增可选 `classifyTransitions`）与 `video_compare`（新增可选 `scoreDiff`/`worstFrameDest` 与 `mode: "reveal_slowmo"`）。不新增顶层 Agent 工具（保持 4 个工具并压紧描述使字符总量低于 `8644` 基线上限），不引入 Python、OpenCV、NumPy 或新 npm 运行时依赖，不将原片混入最终成片。

## 假设

1. 复用 `spawnFfmpegBuffer`（128 MiB 输出硬上限与 `-protocol_whitelist file,pipe`）与纯 JS 数值模块 `forensics-math.js`，可在零新增运行时依赖前提下稳定完成容器取证、重复帧周期、空间/打光/调色特征、分块运动匹配推拉估算、常驻叠加框、复用镜去重、11 类转场分类与分段相似度评分。
2. `video_survey` 全部落盘文件使用确定性文件名（`sheet-001.jpg`、`zoom-001.jpg`、`survey-index.json`、`VIDEO.md`、`video/timeline.md`、`video/rhythm.md`、`video/forensics.json`），所有外部输入先经 `resolveInputPath` 拦截非公网/非法协议，且所有返回值均满足 `isLosslessJson === true`。
3. 精简 `video_process` 中冗余的 `SLUGS.join(', ')` 重复描述后，挂载 17 个子能力仍使 `omnimux-video` 顶层 4 工具定义总字符保持在 `<= 8644`（Layer 5 基线 `7859 * 1.1`）以内。

## 证伪方式

1. 运行 `frame-analysis-phase3a.test.js`：验证合成帧上的去黑边内容框、`24→30` 周期重复帧 vs 原生 30fps vs 静态镜头、平坦矢量图 vs 高噪实拍特征与打光/调色判定、合成推拉平移序列的 `estimateStillMotionParams`、跨硬切常驻底栏/角标检测、复用镜 `sameClipAs`、节奏曲线、11 类转场分类、`classifyProductionClassHeuristic`（转码视频噪声失效规则）与 `scoreFramePairsDiff`。
2. 运行 `capabilities-phase3a.test.js`、`capabilities.test.js` 与 `job-security.test.js`：验证容器取证标签识别、`scene` 向后兼容、`compare` 评分与 `reveal_slowmo` 参数校验、`forensics`/`survey` 三模式契约、无损 JSON 与全部新增入口在 spawn 前拦截 SSRF/非法协议。
3. 在真实 FFmpeg 环境下运行 `ffmpeg-phase3a.live.test.js`：实测容器标签（`Tencent CAPD MTS` / `aigc:seedance`）、多镜头带黑边/常驻字幕条/重复镜头合成 MP4 上的 `video_forensics`、`video_scene_detect(classifyTransitions: true)`、`video_survey(overview|zoom|pack_ir)` 以及 `video_compare(scoreDiff + worstFrameDest | reveal_slowmo)`。
4. 依次通过 `node --test plugins/plugins/omnimux-video/src/**/*.test.js`、`corepack pnpm --dir plugins run build:all`、`verify:skills`、`verify:skill-kernel`、`verify:tools`、`verify:silent-catch:diff`、`verify:plugin-load`、`test:agent-tools`（核对 `omnimux-video` <= 8644 字符）、`verify-decision-research.mjs`、`node scripts/bundle-lock.mjs --check` 与 `node scripts/workspace-check.mjs --check`。

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：architecture、contract、workflow
- 决策边界：在 `omnimux-video` 的 `video_process` 工具与安全边界内扩展 `media_metadata`、`video_scene_detect`、`video_compare` 并新增 `video_forensics` 与 `video_survey`，同步更新契约清单、技能卫生白名单、README 与测试，零新增顶层工具与运行时依赖。

### 对标 1：JuneYaooo/rea-video

- 来源：https://github.com/JuneYaooo/rea-video
- 固定版本：80deb2b46c09242aa3bf20fcd2ba65beb84c0345
- 证据引用：https://github.com/JuneYaooo/rea-video/blob/80deb2b46c09242aa3bf20fcd2ba65beb84c0345/rea_video/features.py 、https://github.com/JuneYaooo/rea-video/blob/80deb2b46c09242aa3bf20fcd2ba65beb84c0345/rea_video/transitions.py 、https://github.com/JuneYaooo/rea-video/blob/80deb2b46c09242aa3bf20fcd2ba65beb84c0345/rea_video/survey.py 、https://github.com/JuneYaooo/rea-video/blob/80deb2b46c09242aa3bf20fcd2ba65beb84c0345/rea_video/videomd.py 、https://github.com/JuneYaooo/rea-video/blob/80deb2b46c09242aa3bf20fcd2ba65beb84c0345/rea_video/aspects/lighting.py
- 证据等级：source-read
- 许可证核验：Apache-2.0；仅借鉴确定性取证特征定义、转场分类判据、自适应采样接触表与分层 `VIDEO.md` 结构设计，全部 JavaScript/Node.js 代码与 FFmpeg 命令管线均为 OmniMux 原创实现，未复制第三方源码。
- 借鉴点：Immerkær 噪声估计、8x8 平坦块明暗拆分、4-bit palette95、轴对齐边缘比例、24→30 周期重复帧检测、转码视频噪声失效规则、静态黑边裁剪框、11 类转场跨度与方向判定、50% 变化率加权采样总览图与区间放大图、`VIDEO.md` 索引卡加 `~` 推断标记与 Token 估算。
- 不采用及原因：不引入 Python/OpenCV/NumPy/Pillow/PaddleOCR 依赖（保持桌面端零 Python 门槛）；不在 `survey` 中直接调用外部模型 API（模型理解由上层工具通过 Hub `headlessSkill` 编排）；不把原片混入最终成片。
- 反面样本或已知限制：纯 JS `96px` 块匹配运动估计在大位移或低纹理镜头上可能内点不足，须以 `inlierRatio` 显式区分 `still_motion` 与 `handheld_or_moving`；超长视频全帧解码受 128 MiB 预算约束，须自动降采样帧率并在 `degraded` 中如实标记。

### 对标 2：OmniMux omnimux-video 运行时基线

- 来源：plugins/plugins/omnimux-video
- 固定版本：60098363076a071ae7c70d869930d6e65b5609d2
- 证据引用：plugins/plugins/omnimux-video/src/engine/capabilities/probe.js 、plugins/plugins/omnimux-video/src/engine/frame-analysis.js 、plugins/plugins/omnimux-video/src/engine/capabilities/scene.js 、plugins/plugins/omnimux-video/src/engine/capabilities/compare.js 、plugins/plugins/omnimux-video/src/engine/capabilities/registry.js
- 证据等级：source-read
- 许可证核验：仓内自有源码（AGPL-3.0）
- 借鉴点：复用 `CAPABILITIES` 注册机制、`executeVideoProcess` 并发/取消/清理编排、`resolveInputPath` SSRF/DNS 固定与 `-protocol_whitelist file,pipe` 防护以及 `drawtext` 缺失自动降级模式。
- 不采用及原因：仅维持 `media_metadata` 7 字段和 4 类转场边界无法识别转码/AIGC 元数据、无法给下游 `video_retime` 自动提供 `still_motion` 参数、也缺少分层 `VIDEO.md` 与量化对比评分。
- 反面样本或已知限制：`omnimux-video` 工具定义总字符已达 `8219`，逼近 Layer 5 基线 `8644.9`，必须收敛冗余描述文字以维持零预算回归。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（保持现状，仅靠单一 `video_analyze` 整片调用与基础 `media_metadata`） | 零代码变更 | 无法检测转码/AIGC/重复帧，Token 消耗高，无量化视觉误差评分与转场方向 | 微信/抖音二次压缩片易误判噪声线索；长片整段分析难以核查具体转场帧 | 放弃 |
| 方案 B（引入 Python + OpenCV/PIL/scipy 独立脚本复刻） | 数值与光流代码更短 | 破坏新用户免环境配置基线，增大打包体积与跨平台失败面 | 无 Python 桌面环境直接报缺依赖 | 放弃 |
| 方案 C（在 `omnimux-video` 内以纯 Node.js + FFmpeg rawvideo 管道实现取证、11 类转场、调研接触表/IR 与对比评分） | 零新依赖、零新顶层工具、复用全部安全与并发基线 | 需自行维护纯 JS 数值模块和预算降采样逻辑 | 极低纹理或超 180s 视频会触发 `degraded` 降级与低置信度标记 | 采用 |

### 证伪条件与最小验证

- 推翻条件：合成帧或真实 FFmpeg 夹具下 `video_forensics`/`video_survey`/`video_compare` 失败、任意返回值非无损 JSON、`omnimux-video` 超出 8644 字符预算，或任一入口未拦截 SSRF/非法协议。
- 最小实验：单测（`frame-analysis-phase3a.test.js`、`capabilities-phase3a.test.js`、`capabilities.test.js`、`job-security.test.js`）加真实 FFmpeg 端到端冒烟（`ffmpeg-phase3a.live.test.js`）与全套仓库静态/契约门禁。
- 原创与许可证声明：本任务新增与修改的源码、测试、契约文档均由 OmniMux 原创编写，仅参考 Apache-2.0 项目的算法思路与结构分层，未复制第三方代码或展示媒体。

## 涉及文件与验收清单

- `specs/video-replication-phase3a.spec.md`（新增）
- `plugins/plugins/omnimux-video/src/engine/capabilities/probe.js`
- `plugins/plugins/omnimux-video/src/engine/forensics-math.js`（新增）
- `plugins/plugins/omnimux-video/src/engine/frame-analysis.js`
- `plugins/plugins/omnimux-video/src/engine/capabilities/scene.js`
- `plugins/plugins/omnimux-video/src/engine/capabilities/compare.js`
- `plugins/plugins/omnimux-video/src/engine/capabilities/forensics.js`（新增）
- `plugins/plugins/omnimux-video/src/engine/capabilities/survey.js`（新增）
- `plugins/plugins/omnimux-video/src/engine/capabilities/registry.js`
- `plugins/plugins/omnimux-video/src/index.js`
- `plugins/plugins/omnimux-video/README.md`
- `plugins/scripts/verify-skill-hygiene.mjs`
- `plugins/docs/contracts/plugin-agent-tools-inventory.md`
- `plugins/plugins/omnimux-video/src/engine/capabilities.test.js`
- `plugins/plugins/omnimux-video/src/engine/job-security.test.js`
- `plugins/plugins/omnimux-video/src/engine/frame-analysis-phase3a.test.js`（新增）
- `plugins/plugins/omnimux-video/src/engine/capabilities-phase3a.test.js`（新增）
- `plugins/plugins/omnimux-video/src/ffmpeg-phase3a.live.test.js`（新增）
- `bundle.lock.json`

## 旧标准变更

- `plugins/plugins/omnimux-video/src/engine/capabilities.test.js` :: `probe: mediaKind selects the stream`
  - 原断言：校验 `buildProbeArgs` 的 `-show_entries` 为旧字符串 `'stream=width,height,duration,codec_type,codec_name:format=duration,size,bit_rate'`。
  - 变更理由：Phase 3A（#1156）扩展 `media_metadata` 读取帧率（`r_frame_rate`/`avg_frame_rate`/`nb_frames`）、音频流字段及 `stream_tags`/`format_tags` 以支撑转码/AIGC/设备取证。
  - 新期望证据：更新该断言匹配扩展后的 `-show_entries` 字符串，同时保留 `probe: execute parses numeric duration` 校验旧 7 字段全部兼容，并新增 `capabilities-phase3a.test.js` 验证新增取证字段。

- `plugins/plugins/omnimux-video/src/engine/capabilities.test.js` :: `registry: exactly 15 slugs`
  - 原断言：校验 `SLUGS.length === 15` 及原 15 个能力 slug。
  - 变更理由：Phase 3A（#1156）在 `video_process` 能力注册表新增 `video_forensics` 与 `video_survey` 两个本地子能力。
  - 新期望证据：用例更名为 `registry: exactly 17 slugs`，断言 `SLUGS.length === 17` 且保留全部原 15 个 slug 并包含 2 个新增 slug。

## 回归验证

### 交叉色相叠化与等亮度 1 帧色闪防误报（评审 P1 #1）

- 输入范围：30fps 带纹理等亮度蓝色到红色 6 帧交叉叠化序列（`std = 12`），以及 1 帧等亮度色闪（`blue -> red -> blue`）。
- 性质：`detectAdaptiveCuts` 仅在孤立直方图突变且通过 RGB `rgbFrameReturns` 回退校验时升级到 RGB 通道差分支，平滑交叉色相叠化不得产生伪硬切，1 帧等亮度色闪必须被抑制。
- 属性用例：`plugins/plugins/omnimux-video/src/engine/frame-analysis-phase3a.test.js`
- 撤回后失败：将 `plugins/plugins/omnimux-video/src/engine/frame-analysis.js` 临时恢复为 `99ca90879` 版本并运行 `node --test plugins/plugins/omnimux-video/src/engine/frame-analysis-phase3a.test.js`，退出码 1，报 `AssertionError [ERR_ASSERTION]: expected zero false hard cuts in cross-hue dissolve, got [{"frame":15,"time":0.5,"kind":"cut","score":1}]`（`fail 1`）。
- 恢复后通过：恢复当前 `frame-analysis.js` 后运行同一命令，退出码 0（`pass 11, fail 0`）。

### 接触表 16:9 网格尺寸与 `worstFrameDest` 安全边界（评审 P1 #2/#3）

- 输入范围：`chooseSheetGrid(48, 1280, 720)`、`chooseSheetGrid(12, 720, 1280)`；以及 `compare.validate` 传入 `file://`、`-bad.jpg`、相对路径、与 `dest` 冲突的 `worstFrameDest`。
- 性质：总宽高 `cols * tileW <= 1568` 且 `rows * tileH <= 1568`（16:9 48 格单格宽度 `>= 240`）；非法或与 `dest` 冲突的 `worstFrameDest` 必须在 spawn 前被拒止，提取失败时主动清理且不与 `diffScore` 混报 `'diff-score-failed'`。
- 属性用例：`plugins/plugins/omnimux-video/src/engine/capabilities-phase3a.test.js`
- 撤回后失败：将 `plugins/plugins/omnimux-video/src/engine/capabilities/survey.js` 中的 `rows / Math.max(0.25, aspect)` 临时改回 `rows * Math.max(0.25, aspect)` 并运行 `node --test plugins/plugins/omnimux-video/src/engine/capabilities-phase3a.test.js`，退出码 1，报 `AssertionError [ERR_ASSERTION]: expected 16:9 48-tile width >= 240, got 96`（`fail 1`）。
- 恢复后通过：恢复当前 `survey.js` 后运行同一命令，退出码 0（`pass 16, fail 0`）。
