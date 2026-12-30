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

- **台本分析与气口精剪**：先用 `clip_analyze(mode: "transcript")` 读出分句、`pauses` 停顿与 `fillers` 口癖区间（或用 `query` 搜索关键词），再用 `cut_transcript_ranges`（`pauses` / `fillers` / `ranges`）连同画面、音频、Marker 与词级字幕整体一步涟漪裁切；无台本时的单纯轨间空隙用 `cut_silences`。
- **端侧素材索引与跨模态检索**：需要对单条或整项目未索引素材自动发现切点、曝光与运动强度，或用中英文关键词查找工程内特定镜头/字幕时，先调用 `clip_analyze(mode: "media_index")`（传 `projectId` 可整项目批量索引去重，导入/保存亦会后台异步补建 SHA-256 索引），再调用 `clip_analyze(mode: "search", projectId, query)`（支持中英视觉标签与同义词）联合检索字幕台本、视觉笔记（`clip_note_media`）与素材索引并定位时间轴片段。
- **确定性粗剪规划与时间轴自检优化**：面对多段可用素材需要快速搭建初始成片骨架时，先调 `clip_analyze(mode: "plan", projectId, style?, targetDurationSec?, aspectRatio?, beats?)` 生成可直接传入 `clip_edit` 的标准化装配清单；成片后调 `clip_analyze(mode: "improve", projectId, targetLufs?, maxStaticShotSec?, focus?)` 巡检黑场空隙、台本气口停顿与口癖、音乐闪避与首尾淡入淡出、响度偏离、曝光过暗过曝以及长静态镜头，并按「属性调整 → 从后向前删空隙 → 台本裁切」安全顺序一键修整。
- **节拍分析、高光与音乐卡点**：需卡点或抽高光时，先用 `clip_analyze(mode: "beats")` 读取真实 `bpm`、`beats[]` 与 `downbeats[]`，或 `clip_analyze(mode: "highlights")` 抽取高能量口播片段。拿到真实节拍点后，用 `set_marker` 标出关键卡点/章节，再通过 `sync_clips_to_beats`（推荐 `cut-to-beats` 截长对齐或 `preserve-duration` 重排起点）完成音画对齐。切勿猜测或编造 `bpm` 与节拍时间戳。
- **人声闪避、淡入淡出与轨道增益**：背景音乐与人声并存时，先用 `set_audio_ducking` 将人声标为 `dialogue`、音乐标为 `music` 并开启实时闪避；音频首尾与接点短淡用 `set_volume(fadeInSec, fadeOutSec)` 防爆音，口播降噪除杂开启 `voiceIsolation: true`，多轨对比排查和总线平衡使用 `set_track_state(solo, gainDb)`。
- **克制精剪、调色与多画幅交付**：
  - 默认用**硬切与 2–6 帧 J/L-cut** 建立节奏，不堆砌转场，只在章节/时空切换或用户明确要求时加短转场（≤0.4s）。
  - 调色与 Look 预设通过 `clip_templates(kind: "look")` 查出后经 `set_grade` 适度微调，同一工程最多选一种核心 Look，确保同一场景曝光、色温与肤色连贯，避免重度滤镜叠加过曝。
  - 仅在强调关键停顿、定格标题底版或画幅倒放转场时克制使用 `freeze_frame`、`reverse_clip` 与 `add_solid`，用完在可见编辑器抽帧检查遮挡。
  - 修改画布比例/帧率/背景用 `set_sequence`；设定试看/局部导出区间用 `set_in_out`；需不改动原工程横屏结构而派生竖屏/方屏交付时，在 `clip_export` 传 `aspectShape`（`9:16` / `1:1` / `4:5`）与归一化焦点 `reframe`（`{ x, y }`），导出指定片段传 `rangeOnly: true`（或 `fromSec` / `toSec`），并按场景配 `loudnessTargetLufs`（口播推荐 `-14`，播客推荐 `-16`）与 `truePeakLimitDbtp`。
- **变速、重构图、定格与拆分边界**：变速曲线用 `set_speed_ramp`；构图/裁剪/推镜用 `set_transform`；音画独立剪辑用 `detach_audio`；复制同款设置镜头或标题层用 `duplicate_clip`；切片用 `split_clip`（距两端 ≥0.08 秒），裁剪用 `trim_clip` / `remove_range`。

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
