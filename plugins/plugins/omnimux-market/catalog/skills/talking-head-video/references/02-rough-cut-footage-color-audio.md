# 阶段 2：粗剪定节奏、无序实拍建库、跨光调色与修音边界

画面分流拍板后，先锁定口播听觉骨架，再处理实拍素材、光线差异与场地听感。顺序错误会导致后续铺画面与做动效反复对不上节奏。

## 1. 口播粗剪：去废话但保留情绪留白

1. **词级转写与台本分析**：对原始口播或锁定母带调用 `omnimux_speech_to_text`（设 `response_format: "verbose_json"`）获取词级 `words[]` 与 `segments[]`，通过 `clip_edit` 的 `import_subtitles` 导入原生工程，再运行 `clip_analyze(mode: "transcript")` 读出分句、`pauses` 停顿与 `fillers` 口癖区间。
2. **区分机械废音与情绪留白**：
   - 重复口误、无意义口水音、明显卡壳和超长死静音 → 优先清理，加快信息密度。
   - 转折前的停顿、抛出核心观点后的呼吸、情绪落点 → 必须保留。调用 `cut_transcript_ranges` 时不要一键无脑贴死，应合理设置 `keepPauseSec`（建议 `0.08` 至 `0.24` 秒）或显式传入待删 `ranges`，避免把整段口播剪得像赶火车。
3. **节奏定型检查**：粗剪完整个视频的基础时长、段落情绪起伏和可删废句就已经定型；若用户后续决定改用反向剪辑，先记下锁定后的 `lockedVoiceoverDurationSec` 再进入动效生产。

## 2. 无序实拍与 Vlog 素材建库检索

面对相机自动生成文件名的大批实拍素材（尤其探店、活动、差旅 Vlog），不要靠肉眼逐个翻文件夹：

1. **批量自动索引**：将候选素材导入工程后调用 `clip_analyze(mode: "media_index", projectId)`（支持整项目批量 SHA-256 去重索引，自动提取切点、曝光与运动强度）。
2. **视觉抽帧与镜头打标**：对重点或存疑片段调用 `clip_look_media`（支持 `times[]` 精确秒或 `fromSec` / `toSec` 区间）生成带时间戳网格拼图，检视后调用 `clip_note_media` 写入结构化 `shots[]`（`fromSec`、`toSec`、`label`、`quality: "good" | "ok" | "avoid"`）与检索标签。
3. **按口播语义找镜头**：铺画面时直接调用 `clip_analyze(mode: "search", projectId, query)`，联合检索台本字幕、视觉笔记与自动索引，快速定位对应口播的可用时间段，优先挑选标记为 `good` 的片段上轨。
4. **复用资产沉淀**：经筛选确认的高质量 B-roll 或可跨期使用的镜头，按需通过 `assets_create` / `assets_upload` 归档至资产库，方便后续视频检索。

## 3. 跨光线调色匹配（参考帧对齐）

同一期视频混用白天主拍与夜间偏黄补拍时，画面观感会出现明显割裂。OmniMux 内按以下闭环处理：

1. **先做参考帧对照**：用 `clip_look_media` 或 `clip_snapshot` 并排查看「基准参考帧」（如白天正常肤色）与「偏色目标帧」（如夜间暖黄灯光）。
2. **唯一主 Look 定调**：调用 `clip_templates(kind: "look")` 选定**唯一一种**符合全片气质的核心 Look，禁止在同一工程叠加多套冲突滤镜。
3. **可复用参数批量套用**：通过 `clip_edit` 的 `set_grade` 针对同光照组的偏色片段调整 `temperature`、`tint`、`exposure`、`contrast`、`highlights`、`shadows` 与 `saturation`，先把色温与曝光拉向基准帧，再把同一组参数复用到该照明条件下的其他补拍镜头，并再次 `clip_snapshot` 核查肤色自然度。
4. **诚实声明边界**：`clip_edit` 当前不支持直接生成或导入外部 `.cube` LUT 文件；若用户明确要求在外部调色软件间传递 LUT 文件，如实说明这一限制，并在工程内优先通过统一 Look 与 `set_grade` 参数组完成一致化。

## 4. 跨环境修音与响度拉齐

常遇场景是工作室主录声音厚实清晰，而差旅酒店补录听起来发闷、有距离感：

1. **听感诊断与隔离试听**：用 `set_track_state(solo: true, gainDb)` 单独试听异常片段与基准录音对比，按需用 `video_process`（`audio_analyze` / `audio_prepare` / `audio_stems`）做基础音频诊断、重编码或音轨分离。
2. **端内降噪与平滑接点**：对口播片段开启 `set_volume(voiceIsolation: true, fadeInSec, fadeOutSec)` 削弱底噪并防止剪切接点爆音，通过 `set_track_state(gainDb)` 拉齐与主录片段的体感音量。
3. **出口响度标准化**：终版导出时统一传 `loudnessTargetLufs: -14`（播客长对话推荐 `-16`）与 `truePeakLimitDbtp: -1`，由 Host 两遍 FFmpeg 后处理完成合规响度拉齐。
4. **诚实声明边界**：OmniMux 内置工具目前不包含参量 EQ 塑形与专业级房间重度去混响插件。若酒店回声或高频缺失严重到 `voiceIsolation` 仍发闷难救，必须如实提醒用户，建议补录近场干声或经外部专业音频工具处理后再导回工程。
