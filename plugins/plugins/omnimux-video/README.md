# omnimux-video

自包含的本地 ffmpeg 视频处理插件（OmniMux 插件套件成员）。通过 `video_process` 工具和一个 neutral seam `videoProcess` 暴露 22 项音视频后处理能力：剪辑、画面裁剪、合并、拆分、多镜像素回切、重定时/本地静图推拉、并排对比/差值评分/慢放揭秘、叠加层清除、动作驱动分段与严格拼接、音频提取/重编码/纯 JS 取证/可选 ONNX 人声伴奏分离、缩略图、压缩、自适应分镜与 11 类转场检测、确定性画面取证、自适应视觉调研与 `VIDEO.md` 分层拆片包、图文成片、字幕烧录导出、**黑白深度图视频**；另提供 `video_depth`、`video_analyze`（结构化五维拆解）与 `video_reverse_prompt`（参考视频反推提示词）工具，合计注册 4 个 Agent 工具。

无 Docker、无 Gxgen 引擎、无云端、无 HTTP 桥接——纯本地 `ffmpeg` / `ffprobe` / ONNX Runtime 子进程，装好即用。

## 前置

本机需要一个可用的 ffmpeg（含 ffprobe）。macOS 推荐：

```sh
brew install ffmpeg
```

深度图（`video_depth`）额外需要：

```sh
pip install onnxruntime opencv-python
```

首次运行会把 Depth Anything V2 Small ONNX 下载到 `$DSH_HOME/models/depth/`（或 `~/.dsh/models/depth/`）：`fast` 档用 int8 量化版（约 27MB），`quality` 档用 float32 版（约 99MB）。

### 性能档位（`mode`）

| 档位 | 模型 | 长边 | 实测（8.75s / 576×1024 / 210 帧） | 说明 |
|---|---|---|---|---|
| `fast`（默认） | int8 量化 | 384 | **约 10.5s**（20 fps） | 与 quality 相关性约 0.99，边缘略软 |
| `quality` | float32 | 518 | 约 31s（6.8 fps） | 原始画质 |

- 默认值可用 `Config.video.depthMode` 或环境变量 `OMNIMUX_VIDEO_DEPTH_MODE=quality` 覆盖；工具入参 `mode` 优先级最高。
- `auto` provider 顺序已改为 **CUDA → CPU → CoreML**：CoreML 在该模型上因分区回退实测只有 3.7 fps，不再优先。显式 `provider` 仍可强制。

每次 `video_depth` 执行前会按顺序挑选运行时：

1. 显式配置 `Config.video.pythonPath` / `OMNIMUX_VIDEO_PYTHON_PATH`：只认该解释器，失败不回退；
2. 系统 Python 候选链 `python3.16 → … → python3`（逐个探测 `numpy` / `cv2` / `onnxruntime`，选中首个可用的并缓存）；
3. **uv 托管运行时**（桌面 App 自带 uv，可免装 Python）：`OMNIMUX_UV_PATH` / `UV_PATH` 或 PATH 中的 `uv`，执行 `uv run --no-project --python 3.11 --with numpy --with opencv-python-headless==4.10.0.84 --with onnxruntime python depth_engine.py …`，首次运行由 uv 下载托管 Python 与 wheels 到自身缓存，之后复用；结果 `result.python` 标记 `uv (managed python 3.11)`。

三者都不可用时抛 `video-depth-deps-missing`（带已尝试解释器、安装与 `pythonPath` / `UV_PATH` 指引），不会把 Python traceback 直接抛给调用方。单个候选探测超时只会记为失败并继续下一个候选；只有调用方取消才立即中止。

ffmpeg 缺失不会阻止插件加载；工具/seam 调用时会抛 `ffmpeg-missing` 并给出安装指引。

## 22 个能力 slug

| slug | destKind | 默认超时 | 输入要点 |
|---|---|---|---|
| `media_metadata` | none | 120s | `mediaUrl` / `videoUrl` / `audioUrl`，`mediaKind?`；含帧率、`nb_frames`、音频轨、`format_tags` 与 `forensic_tags`（平台转码/AIGC/设备标签） |
| `video_trim` | single | 600s | `videoUrl` + `startSeconds` / `durationSeconds` / `endSeconds` |
| `video_crop` | single | 600s | `videoUrl` + `x` / `y` / `width` / `height`（支持 `normalized: true` 与 `keepAudio?`） |
| `video_merge` | single | 900s | `videoUrls[]`（≥2） |
| `video_split` | multi | 900s | `videoUrl` + `segments[]` |
| `video_unit_split` | multi | 900s | `videoUrl` + `shots[]` / `shotCount`（像素硬切检测 + DP 归组 + 边缘毛刺裁剪，支持 `fallback`） |
| `video_retime` | single | 900s | `videoUrl` 或 `imageUrl` + `targetDurationSeconds` / `targetFrames`（`smooth` / `even` / `trim` / `warp` / `still_motion` + `seamTrimHeadFrames` / `seamTrimTailFrames`） |
| `video_compare` | single | 900s | `originalUrl` + `remakeUrl`（`side_by_side` / `top_bottom`、`scoreDiff?` / `worstFrameDest?`）；或 `mode: "reveal_slowmo"` 导出局部慢放揭秘短片 |
| `video_forensics` | none | 300s | `videoUrl` + `maxAnalysisSeconds?` / `rhythmStepSeconds?` / `detectOverlays?` / `classifyTransitions?`（去黑边、24→30 重复帧、空间/打光/调色、推拉估算、常驻叠加框、`sameClipAs`、11 类转场与启发式制作方式判定） |
| `video_survey` | multi | 300s | `videoUrl` + `mode?: overview\|zoom\|pack_ir` / `forensics?` / `analysisData?`（自适应总览接触表、区间放大接触表、`VIDEO.md` + `video/timeline.md` + `video/rhythm.md` + `video/forensics.json` 分层 IR） |
| `video_clean_region` | single | 600s | `videoUrl` 或 `imageUrl` + `regions?: auto\|[]` / `method?: auto\|delogo\|blur` / `padFraction?` / `timePadSeconds?` / `subtitleHoldSeconds?` / `previewDest?`（自动/手动字幕水印擦除） |
| `video_drive_prep` | multi | 900s | `mode?: prepare\|join`（`prepare` 擦除叠加框后按切点/拍点低谷切分并产 `drive-manifest.json`；`join` 严格物化并对齐拼接，任一段缺失报错且绝不混用原片） |
| `audio_extract` | single | 600s | `videoUrl` + `outputFormat mp3\|m4a` |
| `audio_prepare` | single | 300s | `audioUrl` + 重编码参数 |
| `audio_analyze` | none | 300s | `mediaUrl` / `videoUrl` / `audioUrl` + `cuts?` / `sampleRate?` / `maxSeconds?` / `aigcDeclared?` / `platformMusicTag?`（纯 JS STFT/HPSS、人声/唱说、BPM/拍点/调性/段落、24 频段底噪跳变、非拍点音效与 `soundSources`） |
| `audio_stems` | multi | 900s | `mediaUrl` / `videoUrl` / `audioUrl` + `modelPath?` / `threads?`（可选 `uv` 托管 `numpy+onnxruntime` 运行 `UVR-MDX-NET-Inst_HQ_3.onnx` 分离 `original.wav`/`vocals.wav`/`music.wav`；无音轨视频跳过 Python/uv 探测，模型源与缓存目录仅走 env/config） |
| `video_thumbnail_extract` | single | 180s | `videoUrl` + 时间/尺寸 |
| `video_inline_analysis_prepare` | single | 600s | `videoUrl` + 体积上限（crf+scale 递减逼近）；显式 `preserveTimeline: true, keepAudio: true` 保留完整时间轴及可选 AAC 音轨，核验前后时长，超预算失败；默认仍为旧前 100 秒无声预览 |
| `video_scene_detect` | multi | 300s | `videoUrl` + `threshold` / `detector?: auto\|adaptive\|ffmpeg` / `classifyTransitions?` / `extractShotFrames?`（自适应检测覆盖等亮度换色、跳剪、淡入淡出、叠化及闪光过滤；可选 11 类转场跨度与方向） |
| `slideshow_export` | single | 1200s | `imageUrls[]` + 转场/背景乐 |
| `video_export` | single | 1200s | `clips[]` + `subtitles` / 分辨率 / 画幅 |
| `video_depth` | single | 1800s | `videoUrl` + `mode? fast\|quality` / `maxEdge?` / `invert?` / `sideBySide?` / `keepAudio?` |

## 聊天例子

```
把 ~/Desktop/a.mp4 截 2-7 秒 → video_process(video_trim, videoUrl, dest)
把 a.mp4 和 b.mp4 合并 → video_process(video_merge, videoUrls, dest)
把这 4 张图做成 9:16 轮播配背景乐 → video_process(slideshow_export, ...)
给这条片烧中文字幕，导出 9:16 720p → video_process(video_export, clips[] + subtitles, dest)
把舞蹈视频转成黑白深度图 → video_depth(video, dest) 或 video_process(video_depth, ...)
要更高画质 → video_depth(video, dest, mode: 'quality')
```

工具的 `input` 字段值为本地绝对路径或 `http(s)` URL 皆可：
- **单输入**能力（trim / metadata / extract / thumb / split / inline / depth）可直接把 URL 交给 ffmpeg；
- **多输入**能力（merge / slideshow / export）需要 seekable 本地文件，URL 会自动物化到临时目录。

## seam 例子

```js
const video = ctx.get('videoProcess')
const out = await video.execute({
  capability: 'video_merge',
  input: { videoUrls: ['/tmp/a.mp4', '/tmp/b.mp4'], keepAudio: true },
  dest: '/tmp/merged.mp4',
  signal, // AbortSignal，可选
})
// out => { mode: 'live', files: [{ path, kind: 'video', meta }], result? }

const depth = await video.execute({
  capability: 'video_depth',
  input: { videoUrl: '/tmp/dance.mp4', maxEdge: 518, keepAudio: true },
  dest: '/tmp/dance_depth.mp4',
})
```

## Config / env

Standard Schema `Config`（从 `src/config.js` re-export）：

```js
Config.video = {
  ffmpegPath: '',       // 空 = 走 PATH
  maxConcurrent: 2,     // 并发子进程上限，超出排队
  pythonPath: '',       // 空 = python3；深度估计引擎解释器
  modelsDir: '',        // 空 = $DSH_HOME/models/depth 或 ~/.dsh/models/depth
  depthMode: 'fast',    // 'fast' | 'quality'
}
Config.understand = {
  defaultModel: '',     // 空 = 交由 Hub 解析默认模型
  maxTokens: 8000,      // 正数上限
}
```

- 环境变量 `OMNIMUX_FFMPEG_PATH` / `OMNIMUX_VIDEO_FFMPEG_PATH`（兼容 `DSH_VIDEO_FFMPEG_PATH` / `FFMPEG_PATH`）非空则覆盖 `Config.video.ffmpegPath`。
- 环境变量 `OMNIMUX_VIDEO_DEPTH_MODE` 覆盖 `Config.video.depthMode`。
- 环境变量 `OMNIMUX_VIDEO_PYTHON_PATH` / `OMNIMUX_VIDEO_MODELS_DIR` 覆盖 python / 深度模型目录。
- 环境变量 `OMNIMUX_STEMS_MODELS_DIR` / `OMNIMUX_STEMS_MODEL_URL` 覆盖 `audio_stems` 的 ONNX 模型缓存目录与下载源（默认仅允许 `https://`，仍强制校验 SHA-256；权重不随包分发，详见下文）。
- `maxConcurrent` 必须是 `整数 >= 1`，否则 Config validate 报 issue。

## 可选运行期模型权重说明（不随包分发）

本插件不捆绑或重新分发任何第三方 ONNX 模型权重。仅在用户显式调用对应可选能力时，运行期按需下载至用户本地缓存目录：

1. **Depth Anything V2 Small (ONNX)** — 用于 `video_depth`
   - 来源：https://huggingface.co/onnx-community/depth-anything-v2-small
   - 许可：Apache-2.0（详见上游模型卡片）。
2. **UVR-MDX-NET-Inst_HQ_3.onnx** — 用于 `audio_stems`
   - 来源：https://github.com/TRvlvr/model_repo/releases/download/all_public_uvr_models/UVR-MDX-NET-Inst_HQ_3.onnx
   - SHA-256：`317554b07fe1ea5279a77f2b1520a41ea4b93432560c4ffd08792c30fddf9adc`
   - 说明：上游 `TRvlvr/model_repo` 未声明标准 SPDX LICENSE，`Anjok07/ultimatevocalremovergui` 标注为 `NOASSERTION`。运行期经 HTTPS 流式下载（带超时、字节上限与防降级重定向校验）并校验 SHA-256 后原子落盘；可通过 `--model`（本地文件）或环境变量 `OMNIMUX_STEMS_MODEL_URL` 覆盖源。

## 错误码

| 码 | 含义 |
|---|---|
| `ffmpeg-missing` | 未找到 ffmpeg / ffprobe（含 brew 指引） |
| `unknown-capability` | slug 不在 22 项清单内，message 附清单 |
| `video-unit-split-failed` | `video_unit_split` 在 `fallback: "none"` 且切点不足，或解码帧数少于目标镜数 |
| `video-drive-segment-missing` | `video_drive_prep(join)` 存在缺失、空文件或无有效视频流的驱动段（fail-closed，绝不混入原片） |
| `video-invalid-input` | 主输入字段缺失 / 非法 |
| `video-ffmpeg-failed` | ffmpeg / ffprobe 非零退出，附截断 stderr 尾部 |
| `video-depth-failed` | 深度估计 Python/ONNX 推理失败 |
| `video-depth-deps-missing` | 系统 Python 候选与 uv 托管运行时都不可用（显式配置时只试配置值、不回退）；message 列出已尝试解释器，hint 给出 `pip install onnxruntime opencv-python`、`OMNIMUX_VIDEO_PYTHON_PATH`、`OMNIMUX_UV_PATH` / `UV_PATH` 三条处理路径 |
| `video-analyze-failed` | `video_analyze` 执行失败、无实时结构化输出或渲染结果为空 |
| `video-reverse-failed` | `video_reverse_prompt` 执行失败、无实时结构化输出或结果为空 |
| `video-understand-unsupported` | 上游 Hub 报告当前模型或渠道不支持视频理解 |
| `needs-provider` | 缺少 Hub `headlessSkill` 接缝或模型渠道（透传 Hub 原始前置错误码） |
| `audio-stems-failed` | `audio_stems` Python/ONNX 推理失败或输出缺失 |
| `audio-stems-deps-missing` | `audio_stems` 找不到可用 `numpy + onnxruntime` 运行时（含 `uv` 回退失败） |
| `video-incompatible-streams` | merge 各路视频流编码/尺寸/pix_fmt 不一致（fail-fast，提示先统一转码） |
| `video-canceled` | 调用方 signal abort，进程已杀、半成品清理 |
| `video-timeout` | 超过能力默认超时，已杀进程、半成品清理 |
| `video-<capability>-failed` | 能力级失败（如 merge 兼容性检查内部失败） |

## 非目标（v1）

- 不做 Docker、Gxgen 引擎、云端/HTTP 客户端、token。
- `video_export` 高级项 **不实现**：`chromaKey` 绿幕、`textOverlays` 文字层、`dedupe` 去重（传入的会被静默忽略）。
- 不做聊天 chrome、登录、模型路由、任务 UI、`ctx.jobs` 后台化。
- `video_export` 当前输出不混音轨（`-an`）——合并轨道音频是 v1.1 事项。

## scene_detect 说明

`video_scene_detect` 默认（`detector: "auto"`）使用纯 Node.js 自适应检测器（基于 FFmpeg rawvideo 缩略帧流），支持等亮度纯色换色切点、固定机位跳剪、黑/白场淡入淡出、线性叠化与 1 至 2 帧闪光误报过滤，并返回 `shots[]`、`cuts[]` 与向后兼容的 `scenes[]`。传入 `detector: "ffmpeg"` 或视频超过 `maxAdaptiveDurationSeconds`（默认 300s）时自动走既有 FFmpeg `select='gt(scene,TH)'` 近似检测器并在 `degraded` 中标记。`returnBase64` 参数仍被忽略。

## 视频理解工具（`video_analyze` / `video_reverse_prompt`）

除 `video_process` 与 `video_depth` 外，本插件还注册两个 AI 视频理解工具，均通过 Hub `headlessSkill` 执行随包技能并强制 JSON Schema 输出（契约见 [无头技能执行契约](../../docs/contracts/headless-skill-execution.md) 与 [工具契约清单](../../docs/contracts/plugin-agent-tools-inventory.md)）：

- **`video_analyze`**：调用内置 `video-analyze` 技能，接受本地绝对路径、`data:video` URI 或虚拟引用（如 `@inspiration/insp_xxxx.mp4`、`@asset/xxxx`），产出结构化五维拆解（`goal` / `hook` / `impact` / `narrative` / `visual` / `replication` 及 `shots` 分镜数组）；支持可选传入 `forensics`（`video_forensics` JSON）与 `audio_analysis`（`audio_analyze` JSON）做确定性取证融合（`#1166`，写入 `forensics_fusion`），可选 `dest` 同步写出 Markdown 报告。
- **`video_reverse_prompt`**：调用内置 `video-reverse-prompt` 技能，接受本地绝对路径、`data:video` URI 或虚拟引用（如 `@inspiration/insp_xxxx.mp4`、`@asset/xxxx`），将参考视频反推为静默/无口播 I2V 生成提示词（`prompt`、`appendix`、`beats`、`counts`、`assumptions`）。`identityMode` 支持 `A`（锁参考图）、`B`（匿名）、`C`（仅复刻结构）；可选 `dest` 与 `appendix_dest` 写出纯文本产物，不直接调用 `videoGenerate`。

## 开发

```sh
cd plugins/plugins/omnimux-video
node --test                 # L1 单测（纯 mock 参数构造 + 真 ffmpeg 冒烟）
OMNIMUX_VIDEO_SKIP_FFMPEG=1 node --test   # 跳过需要真二进制/网络的冒烟
```

本插件只提供工具与服务端 seam，没有客户端产物：`package.json` 不声明 `dsh.client`，也没有 `./client` 导出，因此不需要构建步骤。

- `node --test` 结果 0 = 全绿。冒烟在没有 ffmpeg 时会自跳过（不红）。
- 单测禁止依赖本机 ffmpeg（spawn 已做成可注入 mock），冒烟除外。