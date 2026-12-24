# Spec: 视频复刻叠加层清除、动作驱动分段拼接、纯 JS 音频取证与 ONNX 人声伴奏分离（Phase 3B，#1161）

## 问题与范围

Phase 3A（#1156 / #1159）已落地容器取证、确定性画面/节奏/叠加框/复用镜取证、11 类转场、自适应接触表与 `VIDEO.md` 分层 IR，以及 `video_compare` 量化差异评分与 `reveal_slowmo`。对照 `JuneYaooo/rea-video@80deb2b4`，运行时仍缺少以下 4 项核心能力与 1 项共享运行时抽取：

1. **Python / uv 运行时发现逻辑散落在 `depth.js`**：新增第二个可选 ONNX 引擎（`audio_stems`）时需复用同一套显式配置优先、系统解释器候选链探测、uv 托管回退与取消语义，避免复制维护两份探测代码。
2. **缺少叠加层（字幕条/角标/水印）清除能力**：动作驱动参考片与干净首帧制备需要先清除原片上的常驻或周期性叠加文字/角标（`video_clean_region`），支持 `auto`（复用 `video_forensics` 叠加框检测）与手动指定区域，按边界余量自动选择 `delogo` 或 `boxblur`。
3. **缺少动作驱动参考分段制备与严格拼接能力**：缺少按原片切点或节拍附近动作低谷切分驱动段并输出首帧/静音驱动视频/清单的 `video_drive_prep(mode="prepare")`，以及在生成完成后的 `video_drive_prep(mode="join")`（严格物化每一段并对齐时长拼接；任一段缺失/非法即报错中止，**严禁将原片片段作为占位混入最终成片**）。
4. **缺少零依赖纯 JS 音频取证与可选 ONNX 音轨分离**：缺少纯 JS 的 STFT/HPSS、人声/歌唱风格（`sustainedNoteRatio`/`chorusRepeatShare`）、BPM/拍点/卡点率/调性/段落变化、24 频段镜头底噪跳变（`perClipAudio`）、非拍点音效候选与概率化 `soundSources` 分析（`audio_analyze`），以及由 `uv` 按需托管、带 SHA-256 校验与原子下载的 `UVR-MDX-NET-Inst_HQ_3.onnx` 三轨分离（`audio_stems`）。
5. **顺带修复 Phase 3A 独立评审记录的 2 处非阻断小项**：`probe.js` 西语普通词 `"veo"`（如 `"veo el mar"`）误触发 `aigc_declared`；`forensics-math.js` `classifyTransitionSpan` 在亮度不等两镜间的 1 帧白闪因 `startFrame === b` 把闪白帧计入 `endLuma` 导致漏判 `flash`。

**Phase 3B 边界**：在现有 `omnimux-video` 的 `video_process` 内新增 4 个子能力（`video_clean_region`、`video_drive_prep`、`audio_analyze`、`audio_stems`），`SLUGS` 从 `17` 增至 `21`；不新增顶层 Agent 工具（维持 4 工具并控制总字符 `<= 8644.9` 基线上限），不引入新 npm 运行时依赖，不将 Python/OpenCV 设为必装基线（`audio_analyze` 零 Python；`audio_stems` 与 `video_depth` 一致仅走可选 `uv` 托管 `numpy + onnxruntime`，无音轨视频在探测 Python/uv 前直接返回 `no_audio_stream: true`），不将第三方模型权重打入仓库或安装包。

## 假设

1. 将 `depth.js` 中的候选链、uv 探测/缓存、模块导入检查与缺失模块提取抽离到 `src/engine/python-runtime.js` 后，`depth.js` 可保持全部既有导出名与签名兼容，同时 `audio-stems.js` 可用完全一致的显式配置优先、超时续探与取消即停语义。
2. 纯 JS 的 radix-2 FFT / STFT / HPSS 在 22050 Hz 单声道 `f32le` 解码与 `spawnFfmpegBuffer` 128 MiB 硬上限约束下，可在无 Python 环境完成人声、BGM、BPM、拍点、调性、段落变化、24 频段底噪跳变与音效候选的确定性分析；所有返回结果均满足 `isLosslessJson === true`。
3. `scripts/stems_engine.py` 使用 `numpy` + `onnxruntime`（无需 `cv2`），通过 `--ffmpeg` 传入宿主已探测的 FFmpeg 可执行路径，按需下载 `UVR-MDX-NET-Inst_HQ_3.onnx` 到用户缓存目录并校验 SHA-256（`317554b07fe1ea5279a77f2b1520a41ea4b93432560c4ffd08792c30fddf9adc`），经 PID 唯一 `.part` 文件原子替换写入。
4. `video_drive_prep(mode="join")` 在 spawn FFmpeg 前严格物化并校验每一段 `segments[i].videoUrl`，任一段缺失、非法或越界即 fail-loudly，绝不静默跳过或混用原片画面。

## 证伪方式

1. 运行 `audio-math-phase3b.test.js`：验证 radix-2 FFT 帕塞瓦尔能量/峰值频率、HPSS 谐波与打击分离、人声说话/持续音高歌唱/副歌重复检测、120 BPM 节拍脉冲跟踪与半/倍速候选、稳态单音 `steadyTone` 抑制、Krumhansl 调性匹配、24 频段底噪跳变重置、`±0.2s` 非拍点音效对齐与 `soundSources` 概率保留 `unconfirmed`（Suno vs 曲库器乐不可仅凭频谱确诊）。
2. 运行 `capabilities-phase3b.test.js`、`capabilities.test.js` 与 `job-security.test.js`：验证 `python-runtime.js` 工厂隔离、`video_clean_region` 边界余量分流（`delogo` vs `boxblur`）与 `previewDest` 安全清理、`video_drive_prep` `prepare` 运动曲线掩码与低谷切点选择、`join` 缺段必败不混原片、`audio_analyze` 与 `audio_stems` 无音轨直返与缺失依赖映射、`probe.js` `"veo el mar"` 不误报、`forensics-math.js` 不等亮度 1 帧白闪识别为 `flash`，以及全部 4 个新子能力在 spawn 前拦截 SSRF/非法协议。
3. 在真实 FFmpeg 环境下运行 `ffmpeg-phase3b.live.test.js`：实测 `video_clean_region`、`video_drive_prep(prepare + join)`、`audio_analyze`（含纯静音/120 BPM 脉冲/无音轨视频）、`audio_stems` 无音轨跳过路径与 Python 脚本 `--help`/语法校验。
4. 依次通过 `node --test plugins/plugins/omnimux-video/src/**/*.test.js`、`corepack pnpm --dir plugins run build:all`、`verify:no-cycles`、`verify:skills`、`verify:skill-kernel`、`verify:tools`、`verify:silent-catch:diff`、`verify:plugin-load`、`test:agent-tools`（含 `--budget` 核对 `omnimux-video <= 8644.9`）、`verify-decision-research.mjs`、`verify-test-standard-declarations.mjs`、`node scripts/bundle-lock.mjs --check` 与 `node scripts/workspace-check.mjs --check`。

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：architecture、contract、workflow
- 决策边界：抽取共享 `python-runtime.js`，在 `omnimux-video` 的 `video_process` 工具与既有安全边界内新增 `video_clean_region`、`video_drive_prep`、`audio_analyze`、`audio_stems` 四个子能力及配套脚本 `scripts/stems_engine.py`，并修复 Phase 3A 两处小项；不新增顶层工具、不捆绑模型权重。

### 对标 1：JuneYaooo/rea-video

- 来源：https://github.com/JuneYaooo/rea-video
- 固定版本：80deb2b46c09242aa3bf20fcd2ba65beb84c0345
- 证据引用：https://github.com/JuneYaooo/rea-video/blob/80deb2b46c09242aa3bf20fcd2ba65beb84c0345/rea_video/drive.py 、https://github.com/JuneYaooo/rea-video/blob/80deb2b46c09242aa3bf20fcd2ba65beb84c0345/rea_video/stems.py 、https://github.com/JuneYaooo/rea-video/blob/80deb2b46c09242aa3bf20fcd2ba65beb84c0345/rea_video/audio.py 、https://github.com/JuneYaooo/rea-video/blob/80deb2b46c09242aa3bf20fcd2ba65beb84c0345/rea_video/sound_source.py
- 证据等级：source-read
- 许可证核验：Apache-2.0；仅借鉴叠加框掩码平滑运动曲线与低谷切点算法、UVR-MDX-NET 分块推理参数与 SHA-256 原子下载机制、HPSS/BPM/色度/24 频段底噪跳变与音轨来源概率框架。全部 JS/Python 实现均为 OmniMux 原创编写；`UVR-MDX-NET-Inst_HQ_3.onnx` 权重不在本仓分发，仅按需下载至用户缓存并写入 `README.md` 说明来源与哈希（`plugins/plugins/omnimux-video/NOTICE` 保持与 `plugins/NOTICE` 逐字节一致以符合仓内许可一致性门禁）。
- 借鉴点：掩码剔除常驻字幕区后计算 12fps 运动能量低谷与拍点对齐切分；`delogo` 边界内缩与越界 `boxblur` 回退；`UVR-MDX-NET-Inst_HQ_3.onnx` 参数（`N_FFT=6144, HOP=1024, DIM_F=3072, DIM_T=256, COMPENSATE=1.022, SR=44100`）；HPSS 谐波/打击分离、音节调制 3-8Hz 人声检测、`sustainedNoteRatio`/`chorusRepeatShare` 区分唱/说、`steadyTone` 单音抑噪、24 频段 p15 底噪跳变、`unconfirmed` 保留 Suno vs 曲库器乐不确定性。
- 不采用及原因：不把 `join` 缺失段落静默替换为原片画面（违反 OmniMux 复刻真实性红线）；不将 Python/OpenCV/librosa/scipy/WhisperX 设为基线必装依赖；不内置或随包分发上游 ONNX 权重文件。
- 反面样本或已知限制：纯 JS 音频取证在强混音（人声+BGM）中对轻音效召回有限，结果须标记低置信度并由上层 VLM 复核清单；`UVR-MDX-NET-Inst_HQ_3.onnx` 首次运行需约 67 MB 网络下载，无网络且无本地缓存时按可控错误码显式失败。

### 对标 2：OmniMux omnimux-video 运行时基线

- 来源：plugins/plugins/omnimux-video
- 固定版本：79aaf9ec929953bb7cf8f4781a457307fcd528f0
- 证据引用：plugins/plugins/omnimux-video/src/engine/capabilities/depth.js 、plugins/plugins/omnimux-video/src/engine/capabilities/forensics.js 、plugins/plugins/omnimux-video/src/engine/capabilities/retime.js 、plugins/plugins/omnimux-video/src/engine/capabilities/registry.js 、plugins/plugins/omnimux-video/src/engine/job.js
- 证据等级：source-read
- 许可证核验：仓内自有源码（AGPL-3.0）
- 借鉴点：复用 `depth.js` 的 Python/uv 探测与取消模型、`forensics.js` 的常驻叠加框检测、`retime.js` 的单段时长对齐执行器、`resolveInputPath`/`materializeInput` SSRF 防护与 `format=yuvj420p` MJPEG 输出规范。
- 不采用及原因：在 `depth.js` 内原地复制 uv 探测逻辑会导致双份实现漂移，故抽取 `python-runtime.js` 单一共享模块。
- 反面样本或已知限制：`omnimux-video` 顶层 4 工具描述字符基线为 `7256`，距上限 `8644.9` 仅余约 `1388` 字符，新增 4 个子能力的描述需保持紧凑。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 0（保持现状，最小改动：仅靠现有 `video_forensics` + `video_retime` 与模型盲猜音频） | 零新代码与维护成本 | 无法清除叠加文字/角标、无动作驱动低谷切分与严格拼接、无确定性 BPM/底噪跳变取证或音轨分离 | 舞蹈/动作参考片带着原片字幕驱动生成会导致伪影；无音频取证无法识别底噪跳变或稳态单音 | 放弃 |
| 方案 A（`audio_analyze` 也依赖 Python `librosa`/`scipy`） | 算法调用短 | 破坏新用户免环境配置基线，拉高安装包与故障率 | 无 Python 或 wheel 构建失败的桌面机无法做最基础节拍/底噪取证 | 放弃 |
| 方案 B（`video_drive_prep(join)` 缺段时回退拼接原片） | 流程不断裂 | 混入原片素材，破坏复刻交付真实性与版权隔离 | 用户误将含原片画面的拼片当成全量复刻成片交付 | 放弃 |
| 方案 C（纯 JS `audio_analyze` + 共享 `python-runtime.js` + 按需 `uv` ONNX `audio_stems` + 严格 `join`） | 零新 npm 依赖、基础取证免 Python、音轨分离按需启用、复刻真实性 fail-closed | 需维护纯 JS FFT/HPSS/节拍数值模块与 ONNX 脚本下载校验 | 离线且无缓存环境 `audio_stems` 显式报错（需提示本地 `--model`/缓存）；强混音轻音效置信度低 | 采用 |

### 证伪条件与最小验证

- 推翻条件：任一新增能力返回值非无损 JSON、未拦截 SSRF/非法协议、`join` 在缺段时仍产片或混入原片、`depth.js` 既有导出或测试回归、`omnimux-video` 超出 `8644.9` 工具字符上限，或 `probe.js` `"veo el mar"` / 不等亮度 1 帧白闪仍误判。
- 最小实验：单测（`audio-math-phase3b.test.js`、`capabilities-phase3b.test.js`、`capabilities.test.js`、`job-security.test.js`）、真实 FFmpeg 端到端测试（`ffmpeg-phase3b.live.test.js`）以及全套仓库静态与契约门禁。
- 原创与许可证声明：本任务新增与修改的源码、测试与文档均为 OmniMux 原创实现，仅参考 Apache-2.0 项目公开的算法与参数设计；第三方运行期按需下载模型来源及未显式附带 LICENSE 的情况已在 `plugins/plugins/omnimux-video/README.md` 显式记录（`NOTICE` 与根 `plugins/NOTICE` 保持逐字节一致）。

## 涉及文件与验收清单

- `specs/video-replication-phase3b.spec.md`（新增）
- `plugins/plugins/omnimux-video/src/engine/python-runtime.js`（新增）
- `plugins/plugins/omnimux-video/src/engine/capabilities/depth.js`
- `plugins/plugins/omnimux-video/src/engine/capabilities/probe.js`
- `plugins/plugins/omnimux-video/src/engine/forensics-math.js`
- `plugins/plugins/omnimux-video/src/engine/capabilities/clean-region.js`（新增）
- `plugins/plugins/omnimux-video/src/engine/capabilities/drive-prep.js`（新增）
- `plugins/plugins/omnimux-video/src/engine/audio-math.js`（新增）
- `plugins/plugins/omnimux-video/src/engine/capabilities/audio-analyze.js`（新增）
- `plugins/plugins/omnimux-video/scripts/stems_engine.py`（新增）
- `plugins/plugins/omnimux-video/src/engine/capabilities/audio-stems.js`（新增）
- `plugins/plugins/omnimux-video/src/engine/capabilities/registry.js`
- `plugins/plugins/omnimux-video/src/index.js`
- `plugins/plugins/omnimux-video/README.md`
- `plugins/scripts/verify-skill-hygiene.mjs`
- `plugins/docs/contracts/plugin-agent-tools-inventory.md`
- `plugins/plugins/omnimux-video/src/engine/capabilities.test.js`
- `plugins/plugins/omnimux-video/src/engine/job-security.test.js`
- `plugins/plugins/omnimux-video/src/engine/audio-math-phase3b.test.js`（新增）
- `plugins/plugins/omnimux-video/src/engine/capabilities-phase3b.test.js`（新增）
- `plugins/plugins/omnimux-video/src/ffmpeg-phase3b.live.test.js`（新增）
- `bundle.lock.json`

## 旧标准变更

- `plugins/plugins/omnimux-video/src/engine/capabilities.test.js` :: `registry: exactly 17 slugs`
  - 原断言：校验 `SLUGS.length === 17` 及既有 17 个能力 slug。
  - 变更理由：Phase 3B（#1161）在 `video_process` 能力注册表新增 `video_clean_region`、`video_drive_prep`、`audio_analyze` 与 `audio_stems` 四个子能力。
  - 新期望证据：用例更名为 `registry: exactly 21 slugs`，断言 `SLUGS.length === 21` 且完整保留原 17 个 slug 并包含全部 4 个新增 slug。
