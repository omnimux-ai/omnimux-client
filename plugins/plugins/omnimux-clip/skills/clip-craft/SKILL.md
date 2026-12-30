---
name: clip-craft
description: "OmniMux Clip 专业剪辑判断层。用于剪视频、修时间轴、加字幕花字、去黑场、自动切片和导出成片。时间轴写入与导出按用户已授权范围执行；不发明未发现的工具。"
---

# Clip Craft — 剪辑判断层

本 Skill 只写**剪辑判断**。工具目录以 `clip_*` 为准，不要在回复里复述参数表。

工具时间用秒。先用 `clip_get` 核对原生工程、轨道和最新版本，再按实际时长剪辑。

## 工作循环

1. 用 `<ui_context>` 确认当前是画布 Portal 还是独立剪辑 Tab；当 `<ui_context>` 带有 `mentionedClipEntities` 或 `frozen: true`（发送瞬间冻结的 `playheadSec`、`inOut` 与 `selectedClips`）时，直接以其 ID 与精确秒数作为本次剪辑目标，不再猜测。看未上轨素材画面或核对候选镜头时，先用 `clip_look_media` 生成带时间戳网格拼图，并用 `clip_note_media` 记录 SHA-256 视觉笔记与可用时间段，后续跨工程无需重复看片（`clip_get` 会自动回显）。用户指向当前唯一可见工程时，可直接调用 `clip_get`。查某个已保存版本时传实际 `projectId`，需要找工程先用 `clip_list`（默认只列当前会话工程；需要复用其他会话或历史无归属工程时传 `scope: "all"`）。用户要求新建时用 `clip_create` 创建绑定当前会话的独立空工程。
2. `clip_get` 默认给 `summary`，需要精确位置、选段或素材时用 `tracks`、`clips`、`full`。出现 `AMBIGUOUS_TARGET` 时按候选核对用户指向，需要时请用户选工程和窗口。`project-not-materialized` 表示画布节点尚未初始化工程。画布内合成节点（`mode: "canvas"`）仅在用户要求打开或需实时预览/截帧/导出时调用 `clip_open`；独立剪辑工程（`mode: "standalone"`）在纯新建空工程或完成装配交审时可主动调用 `clip_open`（后台会话调用或传 `presentation: "background"` 时返回 `status: "queued", visible: false`，不抢前台焦点，待用户切入该会话时恢复）。独立工程的无头 `clip_edit` 落盘后，若右侧栏已展开也会自动跟随切换到该工程。
3. 把一次剪辑意图收成一批 `clip_edit`，写清 `description`，将实时 `clip_get` 的 `revision` 和 `revisionEpoch` 分别传给同一目标的 `baseRevision` 和 `baseRevisionEpoch`。复杂变更先用 `validateOnly: true` 预演，或通过 `draft: { action: 'stage' | 'inspect' | 'commit' | 'discard', draftId? }` 在影子草稿上多轮试验并配合 `clip_get({ draftId })` 读回，最终 `commit` 仅产生 1 步撤销历史（若净变更为 `isNoop: true` 则自动跳过写入与历史）。真实写入使用稳定的 `requestId`。删除非空整轨或清空时间轴前确认用户明确要求，再传 `confirmDestructive: true`。一批成功的剪辑在编辑器里可一步撤销。
4. `REVISION_CONFLICT` 时重读原生快照，按新时间轴重算。`outcome-unknown` 时用原 `requestId` 和相同参数复查。在 `EDITOR_OFFLINE`、`EDITOR_NOT_VISIBLE` 或 `PREVIEW_NOT_READY` 时说明当前阻断。界面恢复后先核对目标和版本。
5. 编辑后用 `clip_get` 检查最新时间轴。已同步到 Host 后用 `clip_diagnostics` 查黑场、重叠、越界和缺失素材（按 `reason` 与 `recoverable` 区分缓存可自愈、存量升级、源漂移或真离线；需重连时用 `clip_edit(relink_media)`，源已更新时显式传 `allowVersionUpdate: true`）。`clip_snapshot` 优先在可见编辑器抽帧；无前台窗口时可传 `projectId`（及可选 `draftId` 影子草稿）经隔离无头 Chromium 直接渲染合成帧检查字幕遮挡和切点，不抢焦点。
6. 用户明确要求成片才调用 `clip_export`，传 `confirm: true`。只有 `fileSaved` 为真才能交付 MP4，画布是否已回写读 `canvasCommitted`。`superseded` 表示该任务已有更新版本，按已确认的最新结果汇报。

## 时间轴感知

- 视频轨允许 **0 间距硬切**；≥80ms 的空洞视为黑场（`timeline_gap`），默认补上或 ripple 掉。
- 同轨重叠是错误（`clip_overlap`）。移动前先看落点，不要靠预览碰运气。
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

## 高频 clip_edit 字段速查

- `add_track`: `trackType` 必填，顺序用 `position`（非 `index`）。
- `import_media`: 传 `path`（含 `@inspiration/`、`@asset/`、`@product/`）或来源 ID，可选 `trackId`、`startSec`、`durationSec`、`sourceInSec`、`sourceOutSec`。
- `relink_media`: `mediaId` + 嵌套 `source: { ... }`（勿摊平），源更新加 `allowVersionUpdate: true`。
- `add_clip` / `trim_clip`: 入出点用 `sourceInSec` / `sourceOutSec`（非 `inPointSec` / `outPointSec`）。
- `move_clip`: `clipId` + `startSec`，跨轨传 `trackId`。
- `set_transform`: 字段扁平放顶层（勿包 `transform`）；媒体用中心像素偏移，文字/叠层用 0-1 归一化坐标。
- `add_text` / `set_text`: 文字用 `content`（非 `text`），坐标用 `position: { x, y }`。
- `set_marker`: `timeSec`、`durationSec`、`label`、`color`、`comment`、`kind`。
- `clip_analyze`: 单素材索引传 `media_index`；`plan`/`improve` 不混传 `mediaId`/`canvasNodeId`。
