# 阶段 4 与 5：时间戳审片台、情绪曲线配乐与终检交付

AI 一轮产出的视频与代码动效很少直接达标：文字略小、元素未对齐、过渡慢了半拍、或某个节点多停了半秒都会拉低观感。与其逐条用散碎文字反复沟通修改，不如建立「集中审片清单 -> 单批原子热替换」闭环。

## 1. 阶段 4：时间戳审片台批量改稿闭环

1. **逐段抽帧检视**：对刚渲染的 `clip_motion_clip` 先看 `previewFrames`，上轨后用 `clip_snapshot`（无前台窗口时支持无头渲染已保存工程或影子草稿）或 `clip_look_media` 抽帧，结合 `display_file` 直观展示给用户与自我复查。
2. **六维审片量表**：每次审片围绕以下六项客观核查，不讲空泛感受：
   - **风格还原**：是否贴合既定风格原型与全片统一色板；
   - **信息焦点与钩子**：前 0.5 至 3 秒是否抓人，单屏是否只有一个清晰焦点；
   - **动效手感**：缓动、预备缓冲、连续过渡是否自然，有无卡顿或死板停留；
   - **排版与安全区**：字号清晰度、中文字体有无缺字、是否越界或被竖屏底部界面遮挡；
   - **画质与素材真实性**：有无撕裂锯齿、裸贴截图、产品外观错位或 AI 空镜意外张嘴；
   - **音画贴合**：关键视觉动作是否踩中口播词级重音或节拍点。
3. **集中打点记录（`set_marker`）**：看到问题不要立刻改一条重跑一次；先把发现的所有问题统一写入时间轴批注 `clip_edit(set_marker: { timeSec, durationSec, label, color, comment, kind: "comment" })`。`comment` 按固定格式记录：「画面区域/元素 + 现状问题 + 目标改法 + 具体数值或秒数」。
4. **单批汇总修改与重试上限**：完整审完一遍导出集中清单，再针对受影响的 `motionClipId` 一次调用 `clip_motion_clip(motionClipId, expectedVersion, params/html)` 重渲染，并通过单次 `clip_edit` 批次执行 `relink_media(allowVersionUpdate: true)` 原地热替换（不动配音、字幕与相邻镜头）。**自动精修最多 2 轮**；2 轮后仍存审美取舍或细微瑕疵时，诚实列出清单交由用户拍板，禁止无限循环烧额度。

## 2. 阶段 5A：按情绪曲线生成纯音乐与节奏对齐

1. **情绪起伏提示词设计**：不要只写「欢快背景音乐」；应先按口播结构写清情绪弧线（`emotionalArcCues[]`），包含开场抓耳节奏、信息铺陈时的收敛、关键反转前的骤降、观点爆发时的拉升以及曲风偏好（如 Funk、轻电子、原声爵士）。
2. **查实时目录与确认生成**：调 `omnimux_models_list` 确认当前可用的音乐生成模型后，经用户确认提交 `omnimux_audio_submit`（务必显式传 `instrumental: true` 与 `style`；注意纯音乐时长由模型决定，不可强行臆造参数）。
3. **人工挑选裁段**：AI 生成完整曲子后，由创作者/剪辑师听感试挑最契合开场与高潮的乐段（`humanSelectionRequired: true`），导入 `omnimux-clip` 音频轨并裁剪首尾。
4. **真实节拍对齐与人声闪避**：
   - 运行 `clip_analyze(mode: "beats")` 读取真实 `bpm`、`beats[]` 与 `downbeats[]`（置信度为 0 时不得把默认回退值当作真实节拍）；
   - 用 `set_marker` 标出章节与重拍切换点，再用 `sync_clips_to_beats` 对齐 B-roll 或动效切换；
   - 通过 `set_audio_ducking` 将口播轨设为 `dialogue`、背景音乐设为 `music` 并开启实时闪避，收尾接点加短淡入淡出防爆音。

## 3. 阶段 5B：词级字幕、客观终检与确认门 3

1. **词级字幕导入与美化**：对最终锁定音轨跑 `omnimux_speech_to_text(verbose_json)`，经 `import_subtitles` 一次写入词级字幕，再用 `set_caption_style` 统一字号、高对比描边与安全区位置（1080p 字幕约 42px，竖屏 `9:16` 避开底边 `12%` 至 `18%`），按需选择克制的 `word-highlight` 等动态逐词样式。
2. **全片自动巡检**：运行 `clip_analyze(mode: "improve", projectId, targetLufs: -14)` 检查黑场缝隙、遗漏口癖与长静态段，确认无破坏性误剪后再应用。
3. **交付前必跑客观终检**：
   - **`clip_diagnostics`**：`error` 项必须为 `0`（清零黑场缝隙、重叠、越界与缺失素材）；
   - **`clip_snapshot` + `display_file`**：至少抽取 3 至 6 帧关键节点（开场、UI/动效核心帧、反向切回真人帧、字幕密集帧、收尾）目视确认无遮挡、影调连贯、字迹清晰；
   - **台词核对**：对照最终音轨与字幕确认无吞字错词或截断。
4. **确认门 3（先交工程，批准再导出）**：
   - 先交付可编辑 Clip 工程供用户试看微调（同时按需提醒可将优秀多轨结构通过 `clip_recipe_save` 沉淀为复刻配方）；
   - 仅当用户明确批准导出成片后，才调用 `clip_export(confirm: true, loudnessTargetLufs: -14, truePeakLimitDbtp: -1)`（如需派生竖屏/方屏，传 `aspectShape` 与 `reframe` 而不破坏原工程）；
   - 仅 `fileSaved` 为真时才可宣称成片已导出交付，汇报须区分「可编辑工程就绪」「MP4 已导出」与「待人工视觉复核项」。
