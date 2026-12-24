# 阶段四至五：Clip 多轨装配、诊断清零与双帧验收

全部镜头与音频素材核验通过后，进入 `omnimux-clip` 原生工程装配、系统诊断与对照交付。详细时间轴操作参数遵守 `clip-craft` 与 `clip-recreate`。

## 1. 在 `omnimux-clip` 中原子装配

1. **获取工程与基线版本**：调用 `clip_list`、`clip_create`、`clip_get` 获取有效 `projectId`、`revision` 与 `revisionEpoch`。
2. **使用影子草稿或预演降低返工**：复杂装配前先对 `clip_edit` 传 `validateOnly: true`，或开启 `draft: { action: "stage" | "inspect" | "commit" | "discard" }` 在影子草稿多轮验证，通过后一次 `commit` 压缩为单步可撤销历史。
3. **分批装配核心轨道**：
   - 铺设主视频、实拍演示、静图推拉关键帧（`still-motion`）与 `motionClipId` 动效片段（`import_media`），必要时做 2 至 6 帧 J/L-cut；
   - **重定时与接力接缝控制**：需要帧精确适配目标时长时优先调用 `video_process`（`video_retime`）：非首尾帧锁定（`bookend: false`）且受模型最小时长填充导致实际时长超过目标镜长 `1.35` 倍的片段，自动以 `1.0x` 原速自然裁切，禁止强行快进鬼畜；首尾帧接力链上相邻两段传 `seamTrimTailFrames: 6` 与后段 `seamTrimHeadFrames: 1` 消除尾帧接首帧发糊跳帧；需要对齐原片动作峰值时选 `mode: "warp"` 传 `refVideoUrl`，无明显运动或失败会自动回退 `smooth`；
   - 铺设统一配音与背景音乐，调用 `clip_analyze(mode: "beats" | "highlights")` 识别真实节拍后用 `set_marker` + `sync_clips_to_beats` 卡点，并用 `set_audio_ducking` 设置人声闪避；
   - 通过 `import_subtitles` 导入带词级时间戳的字幕（来自 `omnimux_speech_to_text` 的 `verbose_json`），再调用 `set_caption_style` 统一字号、安全区与逐词动效；
   - **按台词锚定包装叠加层**：通过 `clip_templates` 查询真实可用图形模板（`GraphicTemplate`）与包装模板（`EditingTemplate`），使用 `add_graphic_instance` 与 `apply_editing_template` 添加标题、花字与进度条。改写文案后，依据 `overlayAnchors[].anchorLine` 把花字与贴纸对齐到新配音对应的词级时间戳，不要沿用原片旧秒数；`persistent: true` 的常驻角标或免责声明整片仅铺一次。

## 2. 系统诊断与双帧视觉对照

1. **清零技术阻断**：调用 `clip_diagnostics` 检查黑场空隙（≥ 80ms）、片段重叠、越界与缺失素材，修复所有阻塞项直到诊断通过。
2. **双帧对照验收**：挑选 3 至 6 个关键时间点（覆盖开场钩子、核心卖点/动作适配 `atSec`、字幕高亮、结尾 CTA）：
   - 用 `video_process(capability: "video_thumbnail_extract")` 抽取参考原片对应时刻帧；
   - 用 `clip_snapshot` 截取复刻工程同时间点合成帧（若工程未打开按需要设置或提示打开）；
   - 需要检查动态节奏、动作同步或转场错位时，额外调用 `video_process`（`video_compare`，支持 `side_by_side`、`top_bottom`、`scoreDiff` 逐帧/逐段量化评分、`worstFrameDest` 最差帧导出与 `mode: "reveal_slowmo"` 慢放揭秘，仅供内部审看，勿混入最终交付）；
   - 逐一对比文字可读性（避开平台底部 12% 至 18% 遮挡区）、人物头肩完整无裁切、商品外观保真、动作适配时刻是否穿帮与整体色调一致。
3. **诚实交付与导出**：
   - 汇报时明确列出已还原项、基于技术或素材原因调整的差异项与剩余可手调入口，提示用户可在右侧 OpenReel 时间轴直接修改图形模板参数与字幕；
   - 仅当用户明确要求导出成片时，调用 `clip_export` 并显式传入 `confirm: true`（按需要附带 `aspectShape` / `reframe` 多画幅裁切与 `loudnessTargetLufs` 响度标准化），确认回执中 `fileSaved: true` 后再交付路径。
