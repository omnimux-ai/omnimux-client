---
name: clip-craft
description: "OmniMux Clip 专业剪辑判断层。用于剪视频、修时间轴、加字幕花字、去黑场、自动切片和导出成片。时间轴写入与导出按用户已授权范围执行；不发明未发现的工具。"
---

# Clip Craft — 剪辑判断层

本 Skill 只写**剪辑判断**。工具目录以 `clip_*` 为准，不要在回复里复述参数表。

工具时间用秒。先用 `clip_get` 核对原生工程、轨道和最新版本，再按实际时长剪辑。

## 工作循环

1. 用 `<ui_context>` 判画布 Portal 或独立 Tab；带 `mentionedClipEntities` 或 `frozen: true` 时直接用其 ID 与秒数。未上轨或候选镜头先用 `clip_look_media` 生成网格拼图，并用 `clip_note_media` 记 SHA-256 笔记与镜头段。指唯一可见工程直接 `clip_get`，查已保存版传 `projectId`，找工程用 `clip_list`（默认当前会话，跨会话/历史传 `scope: "all"`），新建用 `clip_create`。
2. `clip_get` 默认给 `summary`，需要位置或素材用 `tracks`、`clips`、`full`，查某时刻前到后叠加层用 `atSec` / `view: "layers"`（`index 0` 在最前、更高 `index` 在后，字幕总在所有轨上）。出现 `AMBIGUOUS_TARGET` 时按候选核对指向。`project-not-materialized` 表示画布节点未初始化。画布节点（`mode: "canvas"`）仅在用户要求或需预览/截帧/导出时 `clip_open`；独立工程（`mode: "standalone"`）新建或装配交审可 `clip_open`（后台会话或 `presentation: "background"` 返回 `status: "queued"` 不抢焦点）。独立工程无头 `clip_edit` 落盘后右侧栏展开时会自动跟随。
3. 一次剪辑意图收成一批 `clip_edit`，写清 `description`，将 `clip_get` 的 `revision`/`revisionEpoch` 传给 `baseRevision`/`baseRevisionEpoch`。复杂变更先 `validateOnly: true` 预演，或用 `draft: { action: 'stage'|'inspect'|'commit'|'discard', draftId? }` 在影子草稿多轮试验（Host 落盘 24h 跨重启，实时内存 2h）并配 `clip_get({ draftId })` 读回，最终 `commit` 仅产生 1 步撤销（`isNoop: true` 自动跳过）。真实写入用稳定 `requestId`。删非空整轨或清空时间轴须先确认用户要求并传 `confirmDestructive: true`。
4. `REVISION_CONFLICT` 时重读原生快照，按新时间轴重算。`outcome-unknown` 时用原 `requestId` 和相同参数复查。在 `EDITOR_OFFLINE`、`EDITOR_NOT_VISIBLE` 或 `PREVIEW_NOT_READY` 时说明当前阻断。界面恢复后先核对目标和版本。
5. 编辑后用 `clip_get` 检查最新时间轴。已同步到 Host 后用 `clip_diagnostics` 查黑场、重叠、越界和缺失素材（按 `relinkGuidance` 与 `relinkSummary` 区分可自愈、存量升级、源漂移或真离线；漂移需显式传 `allowVersionUpdate: true` 重连）。`clip_snapshot` 优先可见编辑器；无前台窗口时可传 `projectId`（及可选 `draftId`）经隔离无头 Chromium 渲染合成帧检查遮挡和切点，不抢焦点。
6. 用户明确要求成片才调用 `clip_export`，传 `confirm: true`。只有 `fileSaved` 为真才能交付 MP4，画布是否回写读 `canvasCommitted`，技术解码/寻址核验与人工视听复核分别读 `output.verification` 与 `remainingChecks`。`superseded` 表示已有更新版本。

## 时间轴感知

- 视频轨允许 **0 间距硬切**；≥80ms 的空洞视为黑场（`timeline_gap`），默认补上或 ripple 掉。
- 同轨重叠默认报错（`clip_overlap`）；需原位覆盖时显式传 `overwrite: true`（返回 `overwritten` 回执）。
- 音频可与画面错开 2–6 帧做 J/L-cut；不要为「对齐」把人声掐在词中。
- 片头钩子 ≤3s；信息段单镜 1.5–4s；口播句间呼吸可留 120–240ms，再长就 `cut_silences`。

## 花字与字幕

| 画幅 | 花字字号 | 字幕字号 | 安全区 |
|---|---|---|---|
| 1080p 横/竖 | **56px 合理**（标题可到 72） | 42px | 距画幅边 ≥8% |
| 720p | 约 40px | 32px | 同上 |
| 4k | 约 96–112px | 72px | 同上 |

- 花字预设走 caption：描边要够，浅底深描边 / 深底浅描边。不要纯白无描边扣在天空上。
- 竖屏 9:16 字幕放中下，避开平台原生胶囊与进度条（大约底边 12–18%）。
- 一句一条；单条时长跟口播，不要把整段旁白糊在一条 10s 字幕上。
- 语音转字幕优先调 `omnimux_speech_to_text` 并设 `response_format: "verbose_json"` 取词级 `words[]` 与 `segments[]`，再通过 `clip_edit` 的 `import_subtitles`（支持 `transcriptJson` / `srt` / `cues`）一次性导入原生词级字幕。
- 全局或指定轨/条字幕样式与动态逐词特效（`none` / `word-highlight` / `word-by-word` / `karaoke` / `bounce` / `typewriter`）统一走 `set_caption_style`，它会保留已有词级时间戳；单个 Title 或单条文字/位置调整继续用 `add_text` / `set_text` / `set_subtitle_style`。

## 台本、节拍与自动剪辑

- **台本气口精剪与反向剪辑**：`clip_analyze(mode: "transcript")` 读分句、`pauses`、`fillers` 后用 `cut_transcript_ranges` 一步涟漪裁切（保护情绪留白设 `keepPauseSec` 或显式 `ranges`）；无台本空隙用 `cut_silences`。动效铺满锁定音轨时支持**反向剪辑**：在观点/情绪高点用上层轨或 `overwrite: true` 切回真人口播。
- **无序实拍建库检索**：随机编号素材先跑 `clip_analyze(mode: "media_index")`（传 `projectId` 批量去重），配 `clip_look_media` 抽帧与 `clip_note_media` 记 `shots[]`，再调 `clip_analyze(mode: "search", projectId, query)` 联合检索台本、笔记与索引。
- **粗剪规划与自检优化**：多素材搭骨架用 `clip_analyze(mode: "plan", projectId, ...)`；成片后用 `clip_analyze(mode: "improve", projectId, ...)` 巡检空隙、口癖、闪避、响度、曝光与长静镜，按「属性 → 从后删空隙 → 台本裁切」修整。
- **节拍卡点与高光**：先 `clip_analyze(mode: "beats" | "highlights")` 取真实 `bpm`/`beats[]`/`downbeats[]`，用 `set_marker` 标点再 `sync_clips_to_beats` 对齐；禁编造节拍。
- **跨环境修音与闪避**：人声/音乐共存用 `set_audio_ducking`（`dialogue`/`music`）；差旅房间对棚录用 `set_volume(voiceIsolation: true, fadeInSec, fadeOutSec)`、`set_track_state(solo, gainDb)` 及按需 `video_process`（`audio_analyze`/`audio_prepare`/`audio_stems`），导出配 `loudnessTargetLufs: -14`（播客 `-16`）。重度混响/EQ 超出内置能力须诚实说明。
- **审片台批注改稿**：用 `clip_snapshot` / `clip_look_media` + `display_file` 复核帧，问题记入 `set_marker(kind: "comment")` 汇总后单批 `clip_edit` / `relink_media` 修完（自动精修最多 2 轮）。
- **克制精剪、跨光调色与多画幅交付**：
  - 默认硬切与 2–6 帧 J/L-cut；转场仅用于章节换场（≤0.4s）。
  - 跨光匹配先并排对比参考帧与偏色帧，用 `clip_templates(kind: "look")` 选**唯一**核心 Look，再把可复用 `set_grade` 参数批量套用于同光照组；诚实说明不支持导入 `.cube` LUT。
  - `freeze_frame`/`reverse_clip`/`add_solid` 克制使用并抽帧验遮挡。
  - 改规格用 `set_sequence`、试看区间用 `set_in_out`；派生画幅在 `clip_export` 传 `aspectShape`/`reframe`、局部导出传 `rangeOnly`（或 `fromSec`/`toSec`）、响度传 `loudnessTargetLufs`/`truePeakLimitDbtp`。
- **变速、重构图与拆分**：`set_speed_ramp` / `set_transform` / `detach_audio` / `duplicate_clip` / `split_clip`（距两端 ≥0.08s）/ `trim_clip` / `remove_range`。

## 禁止

- 在节奏清晰时强加花哨转场、无依据重度滤镜或过多同频文字遮挡主体。
- 一次 `clip_edit` 里塞互斥操作（先删再 trim 同一 clip、先 move 到重叠位再指望 diagnostics 救）。
- 用 `clip_view` 当查询；查询走 `clip_get`。
- 在 diagnostics 仍有 `media_missing` 时宣称「可以导出」。
- 把 FFmpeg / `omnimux-video` 当多轨合成引擎。成片由本插件 WebCodecs 导出（仅 Host 后处理做无损裁切与响度标准）。
- 发明工具名或秒/毫秒混用却不换算。

## 高频工具与字段速查

- `clip_look_media`: 传 `times[]`（1-12 精确秒）或 `fromSec`/`toSec`，回显笔记镜头与索引摘要。
- `clip_get`: `atSec` 默认返回 `layers`（前到后），`trackOrder: "index-0-top"`。
- `add_track`: `trackType` 必填，顺序用 `position`（非 `index`），返 `index`/`zIndex`。
- `import_media`: `path`（`@inspiration/`/`@asset/`/`@product/`）或来源 ID，可选 `trackId`/`startSec`/`durationSec`/`sourceInSec`/`sourceOutSec`/`overwrite`。
- `relink_media`: `mediaId` + 嵌套 `source: { ... }`，源更新加 `allowVersionUpdate: true`。
- `add_clip`/`trim_clip`: 入出点 `sourceInSec`/`sourceOutSec`，支持 `overwrite`。
- `move_clip`: `clipId`+`startSec`，跨轨 `trackId`，支持 `overwrite`。
- `set_transform`: 扁平字段（勿包 `transform`）；媒体中心像素偏移，文字/叠层 0-1。
- `add_text`/`set_text`: 文字 `content`（非 `text`），坐标 `position: { x, y }`（0-1）；`add_text`/`add_solid` 支持 `overwrite`。
- `set_marker`: `timeSec`/`durationSec`/`label`/`color`/`comment`/`kind`。
- `clip_analyze`: 单素材 `media_index`；`plan`/`improve` 勿混 `mediaId`/`canvasNodeId`。
