# fix(video,audio): 解包打包态 Python 脚本、对齐 M4A/WAV 格式并放宽只读场景检测 dest

关联工单：#1601

## 假设

1. Electron 打包后将 `node_modules/omnimux-video/scripts/*.py` 归档进 `app.asar`，外部 `python3`/`uv` 子进程无法按路径打开归档内文件，导致 `video_depth`、`video_matting` 与 `audio_stems` 全部失败；将 `**/node_modules/omnimux-video/scripts/**/*` 加入 `build.asarUnpack` 与 `REQUIRED_UNPACKED`，并在运行态经 `resolveExecutableScriptPath()` 优先使用 `.asar.unpacked` 物理副本（缺失时兜底暂存至 `ctx.tmpDir`），即可消除该打包故障。
2. `omnimux` 的 `mediaFromAudioMagic` 读取本地音频时仅识别 WAV/ID3/MP3 帧同步，漏判 ISO BMFF `M4A `/`M4B ` 品牌与 WebM EBML 头；同时 `omnimux-video` 的 `audio_extract`/`audio_prepare` 拒绝 `wav`，导致音轨提取与多模态听音频链路互撞；补齐两插件格式对齐（不误放行普通视频 MP4，且保留 `assertReferenceMediaType(..., 'audio/mp4')` 兼容）即可打通闭环。
3. `video_scene_detect` 在 `extractFrames: false` 且未开启 `extractShotFrames` 时不落盘任何文件，却仍因静态 `destKind = 'multi'` 强制校验 `dest`；支持可选 `resolveDestKind(input)` 并在 `prepDest` 报错和工具 Schema 中明确区分输出文件路径、输出目录路径与只读省略条件，可消除无效重试。

## 证伪方式

1. 若 `build.asarUnpack` 与 `REQUIRED_UNPACKED` 漏配，新增 `bundled-skills-packaging.spec.ts` 用例在 `auditNextPayload` 对归档内 `node_modules/omnimux-video/scripts/depth_engine.py` 必败；若撤回 `resolveExecutableScriptPath`，`python-runtime.test.js` 在 `.asar` 路径与无 `.asar.unpacked` 暂存用例必败。
2. 若撤回 `plugins/plugins/omnimux/src/text/audio.js` 的 M4A/WebM 检测或 `plugins/plugins/omnimux-video/src/engine/capabilities/audio.js` 的 `wav` 支持，`audio.test.js` 与 `capabilities.test.js` 对应断言必败；若错误放行无 `M4A `/`M4B ` 品牌的普通视频 `ftypisom` MP4，负向断言必败。
3. 若撤回 `scene.js` 的 `resolveDestKind` 或 `job.js` 的分类提示，`job.test.js` 中无抽帧省略 `dest` 成功用例与文件/目录区分报错断言必败。

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：workflow
- 决策边界：修复打包态 `omnimux-video` 外部 Python 脚本不可读、`omnimux` 与 `omnimux-video` 音频格式断层及 `video_process` 只读 `video_scene_detect` 误拦 `dest` 三项问题；不修改公共安全边界（仍拒放行普通视频 MP4 与未声明依赖路径），不新增运行时依赖，不触碰 `budget-baseline.json`。

### 对标 1：@electron/asar

- 来源：electron/asar（仓库锁版本 `3.4.1`，见 `app/dsh-desktop-next/package.json`）
- 固定版本：`3.4.1`
- 证据引用：`app/dsh-desktop-next/package.json:299` 与 `app/dsh-desktop-next/scripts/packaged-payload.ts:76`
- 证据等级：source-read
- 许可证核验：MIT；仅遵循 Electron/ASAR 既定 `.asar.unpacked` 约定，未复制第三方代码
- 借鉴点：Electron 内置 `fs` 可读 `app.asar` 虚拟条目，但外部子进程（如 `python3` / `uv`）只能访问物理磁盘路径，因此必须依赖 `asarUnpack` 将脚本解包至同级 `app.asar.unpacked` 并在载荷审计阶段强校验。
- 不采用及原因：不整包禁用 ASAR（会破坏既有桌面启动与签名/审计策略，违背 `tests/package.spec.ts` 不变量）。
- 反面样本或已知限制：若仅在打包配置声明 `asarUnpack` 而不增加 `auditNextPayload` 守护，或遇定制解包遗漏时，运行态仍会直接把虚拟路径传给外部子进程。

### 对标 2：electron-builder / app-builder-lib

- 来源：electron-userland/electron-builder（仓库锁版本 `26.15.7`，见 `app/package.json`）
- 固定版本：`26.15.7`
- 证据引用：`app/package.json:20`、`app/dsh-desktop-next/package.json:316` 与 `app/dsh-desktop-next/package.json:556`
- 证据等级：source-read
- 许可证核验：MIT；沿用既有 `build.asarUnpack` glob 模式（与 `**/node_modules/omnimux-*/skills/**/*` 同构），未复制外部代码
- 借鉴点：使用 `**/node_modules/omnimux-video/scripts/**/*` 与仓内既有 `omnimux-*/skills` 解包策略保持单一模式，并在 `auditNextPayload` 的 `REQUIRED_UNPACKED` 中同步登记正则校验，避免配置漂移。
- 不采用及原因：不把 `scripts/*.py` 拷贝到用户主目录持久化落盘（会引入升级版本漂移与孤儿副本）。
- 反面样本或已知限制：macOS universal 与增量构建场景下，解包规则若依赖平台专属路径可能漏配；`**/node_modules/...` 通配模式跨平台一致。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（基于现状最小改动） | 仅在 `build.asarUnpack` 加一行配置 | 若历史或异常构建漏解包，运行态仍把 `app.asar/.../*.py` 传给 Python 直接失败；不解决音视频互撞与 `dest` 误拦 | 漏解包载荷或无解包环境的测试夹具仍必炸 | 放弃 |
| 方案 B（推荐方案） | 同时补齐 `build.asarUnpack` + `auditNextPayload` 硬守卫 + `resolveExecutableScriptPath()` 临时目录暂存兜底，并同批对齐音频魔数/WAV 与条件 `dest` 校验 | 涉及跨 `app/` 与 `plugins/` 两端最小改动，需跑打包单测与工具契约预算门禁 | `ctx.tmpDir` 缺失且未解包时仍明确报 `video-script-unavailable`（fail-closed） | 采用 |

### 证伪条件与最小验证

- 推翻条件：若在补齐 `asarUnpack` 与 `auditNextPayload` 守护后，模拟打包产物仍将 `omnimux-video/scripts/*.py` 留置在归档内未解包，或 `python-runtime.test.js` 暂存路径不可被读回，或 `test-agent-tools.mjs --all --budget` 超出 `omnimux-video` 字符预算，则需重评估方案。
- 最小实验：先在 `bundled-skills-packaging.spec.ts` 用 `@electron/asar` 构建打包/解包两组最小夹具验证 `auditNextPayload`，并运行 `python-runtime.test.js`、`audio.test.js`、`capabilities.test.js` 与 `job.test.js`。
- 原创与许可证声明：全部实现与测试均为本仓原创代码，未复制第三方源码或视觉资产；不新增依赖，无需更新 `NOTICE`。

## 旧标准变更

- `plugins/plugins/omnimux-video/src/engine/capabilities.test.js` :: `audio_extract: validate`
  - 原断言：`audio.validateExtract({ videoUrl: '/a.mp4', outputFormat: 'wav' })` 抛出 `VideoError`。
  - 变更理由：`audio_extract` 与 `audio_prepare` 现已支持无损 `wav`（`pcm_s16le`）以对齐多模态音频解析链路，原拒绝样本不再代表非法格式。
  - 新期望证据：改为断言非法格式 `'ogg'` 抛出含 `mp3, m4a, or wav` 的 `VideoError`，并正向校验 `'wav'` 通过及省略 `-ab`。

## 回归验证

### 打包态 Python 脚本解包守卫

- 输入范围：含 `node_modules/omnimux-video/scripts/depth_engine.py` 的 `@electron/asar` 测试载荷（分别打在归档内与解包到 `app.asar.unpacked`）。
- 性质：`auditNextPayload` 必须拒绝归档内未解包的 `omnimux-video/scripts/*` 文件，并在解包后返回空问题列表。
- 属性用例：`app/dsh-desktop-next/tests/bundled-skills-packaging.spec.ts`
- 撤回后失败：撤回 `app/dsh-desktop-next/scripts/packaged-payload.ts` 后运行 `corepack yarn workspace dsh-desktop-next test tests/bundled-skills-packaging.spec.ts`，归档内用例断言失败（`PACKAGED_PAYLOAD_REVERT_EXIT=1`）。
- 恢复后通过：恢复同一文件后重跑同一命令，5/5 通过（`PACKAGED_PAYLOAD_RESTORE_EXIT=0`）。

### 运行态 Python 脚本路径解析与临时暂存

- 输入范围：普通磁盘路径、仓内全部 3 个脚本 URL（`depth_engine.py`、`matting_engine.py`、`stems_engine.py`）、POSIX 与 Windows `.asar` 路径（有/无 `.asar.unpacked` 副本及无暂存目录）。
- 性质：非归档路径原样返回；`.asar` 路径优先解析为 `.asar.unpacked`；无物理副本且提供 `tmpDir` 时按原字节暂存；无暂存目录时以 `video-script-unavailable` 显式报错。
- 属性用例：`plugins/plugins/omnimux-video/src/engine/python-runtime.test.js`
- 撤回后失败：撤回 `plugins/plugins/omnimux-video/src/engine/python-runtime.js` 后运行 `node --test plugins/plugins/omnimux-video/src/engine/python-runtime.test.js`，因缺少 `resolveExecutableScriptPath` 导出失败（`PY_RUNTIME_REVERT_EXIT=1`）。
- 恢复后通过：恢复同一文件后重跑同一命令，5/5 通过（`PY_RUNTIME_RESTORE_EXIT=0`）。

### 文本音频魔数与本地 M4A/WebM 识别

- 输入范围：WAV、ID3 MP3、WebM EBML、`M4A ` 主品牌、`isom`+`M4A ` 兼容品牌（含非零 `byteOffset` 切片）、`M4B ` 主品牌及普通视频 `ftypisom` MP4。
- 性质：识别并接受 WAV/MP3/WebM/M4A/M4B，拒绝无音频品牌的普通视频 MP4 并提示支持格式；同时保持 `assertReferenceMediaType(..., 'audio/mp4')` 兼容。
- 属性用例：`plugins/plugins/omnimux/src/text/audio.test.js`
- 撤回后失败：撤回 `plugins/plugins/omnimux/src/text/audio.js` 后运行 `node --test plugins/plugins/omnimux/src/text/audio.test.js`，M4A/WebM 检测与提示断言失败（`TEXT_AUDIO_REVERT_EXIT=1`）。
- 恢复后通过：恢复同一文件后重跑同一命令，3/3 通过（`TEXT_AUDIO_RESTORE_EXIT=0`）。

### 视频音频提取与重编码支持 WAV

- 输入范围：`audio_extract` 与 `audio_prepare` 的 `mp3`、`m4a`、`wav` 及非法格式 `ogg`。
- 性质：合法接受 `wav` 并使用 `pcm_s16le` 且省略 `-ab`；拒绝 `ogg` 并给出 `mp3, m4a, or wav` 提示。
- 属性用例：`plugins/plugins/omnimux-video/src/engine/capabilities.test.js`
- 撤回后失败：撤回 `plugins/plugins/omnimux-video/src/engine/capabilities/audio.js` 后运行 `node --test plugins/plugins/omnimux-video/src/engine/capabilities.test.js`，`wav` 正向校验与参数断言失败（`VIDEO_AUDIO_REVERT_EXIT=1`）。
- 恢复后通过：恢复同一文件后重跑同一命令，全部通过（`VIDEO_AUDIO_RESTORE_EXIT=0`）。

### 条件 `dest` 校验与文件/目录报错区分

- 输入范围：`media_metadata`、`video_scene_detect`（无抽帧 / 默认抽帧 / `extractShotFrames: true`）、`video_survey` 与 `video_trim` 省略 `dest`。
- 性质：仅只读能力与无抽帧 `video_scene_detect` 允许省略 `dest`；其余缺 `dest` 时按能力名明确提示输出文件路径或输出目录路径。
- 属性用例：`plugins/plugins/omnimux-video/src/engine/job.test.js`
- 撤回后失败：撤回 `plugins/plugins/omnimux-video/src/engine/job.js` 与 `plugins/plugins/omnimux-video/src/engine/capabilities/scene.js` 后运行 `node --test plugins/plugins/omnimux-video/src/engine/job.test.js`，无抽帧省略 `dest` 与分类报错断言失败（`JOB_SCENE_REVERT_EXIT=1`）。
- 恢复后通过：恢复两文件后重跑同一命令，10/10 通过（`JOB_SCENE_RESTORE_EXIT=0`）。

## 兄弟路径排查

- `omnimux-video` 全部 Python 脚本调用方（`depth.js`、`matting.js`、`audio-stems.js`）均已统一接入 `resolveExecutableScriptPath(..., { tmpDir: ctx.tmpDir })`。
- 音频魔数调用方：`plugins/plugins/omnimux/src/text/audio.js`（供 `probeTextAudio`/`loadTextAudio`）与 `plugins/plugins/omnimux/src/reference-storage/media-type.js`（保留 `audio/mp4` 兼容）已同步验证；普通视频 `ftypisom` MP4 仍被拒绝。
- `omnimux-video` 音频输出能力：`audio_extract` 与 `audio_prepare` 均已补齐 `wav` 且在无压缩 PCM 下省略 `-ab`。
- `omnimux-video` 全部 `multi` 能力（`video_split`、`video_unit_split`、`video_scene_detect`、`video_survey`、`video_drive_prep`、`audio_stems`）：仅 `video_scene_detect` 在 `extractFrames: false && extractShotFrames !== true` 时无文件写出，已通过 `resolveDestKind` 放宽，其余 5 项均仍必须传目录路径并收到明确提示。
