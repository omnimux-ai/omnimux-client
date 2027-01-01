# fix(video): 强化 `video_process` 顶层 `dest` 自愈报错、规范工具 Schema 与技能调用说明

## 假设

1. 历史运行时在 PR #1615（`4d2ff77cc`）之前对缺 `dest` 的多输出调用仅报 `dest is required for multi capabilities`，且 `video_scene_detect` 在 `extractFrames: false` 时仍强制要求 `dest`；PR #1615 已合入并包含于 `v2.0.45` 及后续版本，但当前主干仍遗留三项会导致调用方漏传 `dest` 或盲目重试的契约清晰度缺口：
   - `prepDest()` 报错未指明须传在顶层 `dest` 参数（与 `input` 区分），也未在 `video_scene_detect` 缺失目录时提示可改传 `input.extractFrames=false` 只读运行，且未显式拦截非字符串 `dest`；
   - `video_process.parameters.properties.dest.description` 仍使用缩写名称（`unit_split/scene_detect/survey/drive_prep`）且未以 `Required except` 醒目声明必填边界；
   - `omnimux-market` 中直接引导调用 `video_survey` / `video_scene_detect` 的技能文档将两者与只读分析项并列，未注明顶层 `dest` 目录与 `extractFrames: false` 契约。
2. 在不突破 `omnimux-video` 工具字符预算（`8596` 字符）且保持现有写入能力必填 `dest` 契约不变的前提下，补齐上述三处后，调用方可在单轮内自愈并避免无意义的重复失败。

## 证伪方式

1. 若撤回 `plugins/plugins/omnimux-video/src/engine/job.js`、`plugins/plugins/omnimux-video/src/engine/capabilities/scene.js` 与 `plugins/plugins/omnimux-video/src/index.js` 的改动，运行 `node --test plugins/plugins/omnimux-video/src/engine/video-process-dest-contract.test.js`，4 项业务断言（规范 slug 与 `Required except`、`video_survey` 顶层 `dest` 自愈提示、`video_scene_detect` `input.extractFrames=false` 提示、单输出 `video_trim` 顶层 `dest` 提示）全部失败。
2. 若 `dest.description` 超出 `omnimux-video` 字符预算基线（`8596` 字符），新用例及 `node plugins/scripts/test-agent-tools.mjs --all --budget` 必败。

## 免调研声明

本次改动为 PR #1615（`specs/fix-video-asar-audio-dest.spec.md`）的局部延续，仅强化既有 `video-invalid-input` 报错提示、规范 `dest` 非字符串校验、将工具 Schema 缩写补全为规范子能力名并同步技能文档说明，不改变公共接口形态、不放宽必填约束、不引入新依赖或安全边界调整，无需重新开展外部开源对标。

## 回归验证

### `video_process` 缺 `dest` 自愈报错与 Schema 规范性

- 输入范围：通过 `apply(ctx)` 注册的真实 `video_process` 工具；覆盖 `video_survey`（`overview`、`zoom`、`pack_ir` 三模式）与 `video_trim` 在 `dest` 为 `undefined`、`""`、空白串及非字符串（`42`、`{}`）下的调用，`video_scene_detect` 只读（`extractFrames: false`）与写帧（缺省、`extractFrames: true`、`extractShotFrames: true`），`media_metadata` 只读调用，以及 `dest.description` 规范名与 `8596` 字符预算。
- 性质：仅只读能力与无抽帧 `video_scene_detect` 允许省略 `dest`；其余缺 `dest`、空白串或非字符串 `dest` 均抛出 `VideoError('video-invalid-input')`，明确指出输出文件/输出目录与 `top-level "dest"`，`video_scene_detect` 写帧缺目录额外提示 `input.extractFrames=false`；工具 Schema 列出全部 6 个规范多输出 slug 且总字符数 `<= 8596`。
- 属性用例：`plugins/plugins/omnimux-video/src/engine/video-process-dest-contract.test.js`
- 撤回后失败：在隔离工作树暂存改动后回退 `job.js`、`scene.js`、`index.js` 至 `HEAD` 并运行 `node --test plugins/plugins/omnimux-video/src/engine/video-process-dest-contract.test.js`，`REVERT_EXIT=1`，4 项测试全部因缺少规范 slug、`top-level "dest"` 或 `input.extractFrames=false` 提示而失败。
- 恢复后通过：从内存写回原改动并重跑同一命令，`RESTORE_EXIT=0`（4/4 pass）；合并跑 `job.test.js` 与 `batch3-schema-errors.test.js` 共 16/16 pass。

## 兄弟路径排查

- `omnimux-video` 全部 6 个 `multi` 能力（`video_split`、`video_unit_split`、`video_scene_detect`、`video_survey`、`video_drive_prep`、`audio_stems`）均经过 `executeVideoProcess` → `prepDest`，统一获得 `top-level "dest"` 与输出目录报错指引；仅 `video_scene_detect` 提供 `resolveDestKind` 与 `missingDestHint`。
- `omnimux-video` 全部 `single` 能力（含 `video_trim`、`video_crop`、`video_merge`、`video_thumbnail_extract` 等）统一经过 `prepDest`，获得 `output file path` 与 `top-level "dest"` 指引，并拦截非字符串 `dest`。
- `omnimux-video` 全部只读能力（`media_metadata`、`audio_analyze`、`video_forensics`）保持 `destKind = 'none'`，无需 `dest`。
- `plugins/plugins/omnimux-market/catalog/skills/` 中全部引导调用 `video_survey` 或 `video_scene_detect` 的 6 处文档已同步补齐 `dest` / `extractFrames: false` 契约说明。
