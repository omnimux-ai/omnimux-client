# 视频节点多语种配音翻配（`multilingual-dub` / `video_audio_mix`）

关联工单：#1386

## 假设

1. 无限画布视频节点新增「多语种配音翻配」工具，复用现有本地音频分离（`audio_stems` / `audio_extract`）、语音转写（`speechToText`）、文本翻译（`textComplete`）与云端语音克隆/合成（`audioGenerate`），再由 `omnimux-video` 新增纯 FFmpeg 子能力 `video_audio_mix` 无损合流视频画面与新配音/可选背景音乐，形成独立下游视频节点。
2. 明确能力边界：仅替换音轨并可选保留背景音乐，不对视频画面进行口型重绘；界面内显式提示该边界。
3. 两步式确认流程避免盲目触发付费语音合成：第 1 步选语种（1 至 8 种，来自 18 个常用语种）、音色模式（克隆原声 / 标准音色，从实时目录动态读取模型，无硬编码模型 ID）、保留背景音乐开关与伴奏音量；第 2 步展示识别文本与各语种可编辑译文，确认后再批量创建下游独立视频节点并按语种执行。
4. 为守住 `omnimux-video` 顶层工具上下文预算（`8700 / 8827` 字符），`video_audio_mix` 仅作为 `video_process` 的子能力注册，不新增顶层工具，不改动 `dsh.manifest.json` 或工具域分类表。
5. 若网关目录未上架可用的声音克隆或语音合成模型，界面明确显示不可用原因并禁用提交，不伪造就绪态。若 `preserveBgm === true` 且本地分离依赖缺失，显式报 `stems-deps-missing` 并提示关闭背景音乐保留或安装依赖，不静默降级。

## 证伪方式

1. 若 `video_audio_mix` 在真实 FFmpeg 烟雾测试中无法保留 H.264 视频流直拷（`-c:v copy`）或混音产出无有效 AAC 音轨、时长异常、超出语速拟合边界 `[1.0, 1.45]`，则合流引擎被证伪。
2. 若新增 `video_audio_mix` 后 `omnimux-video` 顶层工具总字符数超过 `8827` 上限，则上下文预算假设被证伪。
3. 若动态目录解析器在缺可用模型时返回虚假模型或写死模型 ID，则零硬编码契约被证伪。
4. 若 `dub-video/prepare` 或 `dub-video/render` 路由存在同步文件 I/O、允许跨来源写入、允许符号链接逃逸、向响应泄露上游原始错误 `detail`、或在失败/中断时残留临时产物，则安全与稳定性边界被证伪。
5. 若在真实隔离浏览器中亮暗主题、`390px` 窄屏出现裁切/溢出/透底，或多语种下游节点无法完成合流播放，则端到端体验被证伪。

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：architecture
- 决策边界：在 `omnimux-video` 新增 `video_audio_mix` 子能力，在 `omnimux-workflow` 新增 `videoDubbingContract.ts`、异步准备/渲染路由与两步式 `VideoDubbingModal` 弹窗；严禁引入 (A)GPL 第三方代码/模型，严禁本地 GPU 口型重绘，严禁硬编码云端模型 ID。

### 对标 1：FFmpeg 官方音频滤镜管线

- 来源：FFmpeg 官方文档（`adelay`、`atempo`、`amix`、`apad`、`aresample`）
- 固定版本：系统宿主 FFmpeg（LGPL/GPL 外部二进制调用，仓库零捆绑）
- 证据引用：`amix=inputs=2:duration=first:dropout_transition=0:normalize=0`、`atempo` 区间 `[0.5, 2.0]`（本仓保守封顶 `[1.0, 1.45]` 保证自然听感）、`-map 0:v:0 -c:v copy` 保留原画质且大幅降低耗时
- 证据等级：official-doc
- 借鉴点：显式关闭 `amix` 默认归一化（`normalize=0`），避免伴奏混入时人声被自动衰减一半；通过 `aresample=async=1:first_pts=0` + `aformat=48000Hz stereo` + `apad` 统一两轨采样率与时长防止提前截断或漂移
- 不采用及原因：不对原视频重新编码（避免无谓画质损失与 CPU 压力），不强行做大幅变速（超过 `1.45x` 明显失真）
- 反面样本或已知限制：译文明显长于原视频时段时，`1.45x` 上限后尾部可能被 `-t <videoDuration>` 裁切，因此第 2 步开放译文编辑并提醒按时长精简口播

### 对标 2：仓库现有 Hub 接缝与分离能力（`audio_stems` / `speechToText` / `textComplete` / `audioGenerate`）

- 来源：本仓 `plugins/plugins/omnimux-video` 与 `plugins/plugins/omnimux`
- 固定版本：基线提交 `70b1849a5`（2026-12-28）
- 证据引用：`audio-stems.js`（CPU ONNX UVR 分离）、`workflow/speechToText/service.ts`（`verbose_json` 词/段时间戳）、`workflow/seam/omnimuxGateway.ts`（`textComplete` 与 `audioGenerate` 含 `voice_clone` / `text_to_speech`）
- 证据等级：source-read
- 借鉴点：全链路复用既有鉴权、计费、模型路由与路径收敛能力，零新增第三方 API 依赖
- 不采用及原因：不引入本地 Wav2Lip / MuseTalk 等口型重绘模型（重度 GPU 需求且部分权重协议受限），不在前端直接发起云端调用

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A：一键盲跑翻配（跳过译文确认） | 操作少一步 | 专有名词或过长译文无法修正，易浪费付费合成额度 | 译文超出原时长导致尾部被截断 | 放弃 |
| 方案 B：本地 Wav2Lip / MuseTalk 口型重绘 | 画面口型同步 | 依赖独立 GPU、模型体积大且部分协议受限 | 无 GPU 机器耗时极长或无法运行 | 放弃 |
| 方案 C：两步式译文校对 + 云端克隆/TTS + FFmpeg 无损合流 | 零新增 GPU 依赖、先校对再付费、保留原画质与可选背景音乐 | 不重绘画面口型，需如实提示用户 | 无音频流视频、未上架语音模型或译文超长 | 采用 |

### 证伪条件与最小验证

- 推翻条件：`video_audio_mix` 真实 FFmpeg 烟雾测试失败；或 `omnimux-video` 工具预算超限；或目录缺模型时出现伪造就绪态。
- 最小验证：`audio-mix.test.js` 单测与真实 FFmpeg 烟雾测试 + `videoDubbingContract.test.mjs` + `videoDubbing.test.mjs` + `planVideoDubbingDownstream.test.mjs` + 隔离浏览器亮/暗/390px 及真实 FFmpeg 混音成片播放验收。

## 旧标准变更

- `plugins/plugins/omnimux-video/src/engine/capabilities.test.js` :: `registry: exactly 23 slugs`
  - 原断言：校验 `SLUGS.length === 23`。
  - 必须改的理由：在 `video_process` 中新增纯 FFmpeg 子能力 `video_audio_mix`，能力注册表总数按真实实现增至 24。
  - 新期望证据：重命名为 `registry: exactly 24 slugs`，断言 `SLUGS.length === 24` 且包含 `'video_audio_mix'`（另有 `audio-mix.test.js` 覆盖参数校验与真实 FFmpeg 混音烟雾测试）。

- `plugins/plugins/omnimux-workflow/src/canvas/editor/utils/toolbarDerivedTaskContract.test.mjs` :: `TOOLBAR_DERIVED_ACTION_REGISTRY: 覆盖全部 19 个工具栏派生操作并满足统一契约`
  - 原断言：校验 `TOOLBAR_DERIVED_ACTION_REGISTRY.length === 19` 与 `ids.size === 19`。
  - 必须改的理由：视频节点工具栏新增派生操作 `multilingual-dub`（`origin: 'video_dubbing'`），派生操作总数按真实实现增至 20。
  - 新期望证据：重命名为 `TOOLBAR_DERIVED_ACTION_REGISTRY: 覆盖全部 20 个工具栏派生操作并满足统一契约`，断言长度与唯一 ID 数均为 20 且 `origins` 与 `DERIVED_TASK_ORIGINS` 完全一致。

## 回归验证

### 非 `indextts-2` 声音克隆漏传本地参考音 `audio_url` 与 `references[].audio_url`

- 输入范围：包含本地绝对路径 `audio_url` 与 `references: [{ audio_url }]` 以及公网 `https://` 参考音 URL 的语音克隆/合成载荷。
- 性质：`hostLocalAssetsIfNeeded` 必须将本地 `audio_url` 与 `references[].audio_url` 托管上传为公网下载链接，同时保持已有公网 `https://` URL 原样不变。
- 属性用例：`plugins/plugins/omnimux/src/media/gateway-upload.test.js`
- 撤回后失败：在本地隔离运行中临时将 `gateway-upload.js` 的 `cloned.audio_url` 托管分支置为 `if (false)` 后执行 `node --test plugins/plugins/omnimux/src/media/gateway-upload.test.js`，用例 `hosts local audio_url and references[].audio_url for speech/voice_clone payloads while keeping remote URLs intact` 触发 `AssertionError [ERR_ASSERTION]`（未匹配公网下载链接正则），退出码为 1。
- 恢复后通过：恢复分支后与 `voice-clone.test.js` 联跑 25/25 全部通过，退出码为 0。

### `video_audio_mix` 数值参数允许数组与空白字符串强转

- 输入范围：`video_audio_mix` 的 `audioVolume`、`bgmVolume`、`offsetSec`，覆盖 `""`、`"   "`、`" 1.2 "`、`true`、`false`、`[]`、`[1]`、`NaN`、`Infinity` 及正常数值。
- 性质：`parseStrictNumber` 必须拒绝数组、布尔值、带前后空白的字符串及非有限数值，抛出 `video-invalid-input`。
- 属性用例：`plugins/plugins/omnimux-video/src/engine/capabilities/audio-mix.test.js`
- 撤回后失败：在本地隔离运行中临时移除 `STRICT_NUMBER_RE.test(raw)` 守卫后执行 `node --test plugins/plugins/omnimux-video/src/engine/capabilities/audio-mix.test.js`，用例 `video_audio_mix validate accepts valid inputs and rejects coercion/bounds` 触发 `AssertionError [ERR_ASSERTION]: Missing expected exception.`，退出码为 1。
- 恢复后通过：恢复守卫后同一命令 6/6 全部通过（含真实 FFmpeg 混音烟雾测试），退出码为 0。

### 配音渲染写入目录缺少符号链接收敛校验

- 输入范围：`mediaDir/dubbed-videos/<workspaceId>` 为指向容器外部目录的符号链接。
- 性质：`createVideoDubRenderService` 在 `mkdir` 与 `videoProcess.execute` 前必须通过 `resolveSafeProjectPath(..., { rejectSymlinks: true })` 拒绝符号链接输出目录。
- 属性用例：`plugins/plugins/omnimux-workflow/src/workflow/videoDubbing/videoDubbing.test.mjs`
- 撤回后失败：在本地隔离运行中临时将 `outDir` 退回裸 `join(deps.mediaDir, 'dubbed-videos', workspaceId)` 后执行 `node --test plugins/plugins/omnimux-workflow/src/workflow/videoDubbing/videoDubbing.test.mjs`，用例 `prepare and render enforce duration range, deps-missing 503, AbortSignal forwarding, symlink denial, and cleanup` 触发 `AssertionError [ERR_ASSERTION]`（错误不匹配符号链接拒绝正则），退出码为 1。
- 恢复后通过：恢复 `resolveSafeProjectPath(..., { rejectSymlinks: true })` 后同一命令 6/6 全部通过，退出码为 0。
