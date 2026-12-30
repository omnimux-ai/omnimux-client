---
name: clip-recreate
description: "OmniMux 剪辑侧参考视频拆解与配方复刻编排层。当用户已有实拍/录屏素材或现成复刻配方，需要拆解参考视频节奏并在 omnimux-clip 时间轴直接用原生图形/包装模板重建或批量套拍（无需绕道画布生成）时使用；从零全量换人换货的多镜 AI 生片协同 replicate-viral-video 与 ugc-ad-replicate。"
---

# Clip Recreate — 参考视频复刻编排层

本 Skill 负责「看参考 -> 拆节奏 -> 换内容 -> 装工程 -> 对照验收」。时间轴精度、安全区、诊断和导出的执行纪律遵守 `clip-craft`，这里不重复参数表；涉及三轮确认门控、统一母带配音、角色三视图锁定、出镜对口型/无声空镜分模型并发与关键帧自动抽检重拍的完整制片闭环，协同上游市场技能 `ugc-ad-replicate` 执行。

## 适用边界

- 适用：参考口播精剪、产品功能演示、教程标注、标题与数据卡片包装、社媒短片结构复刻，以及通过 `clip_motion_clip`（遵循 `clip-motion-code` Skill）渲染的数据可视化图表、UI 交互演示与 Three.js 轻 3D 独立镜头。
- 明确上限：常规前景叠加层（标题卡/标注/贴纸/下三分之一）优先基于 OpenReel 原生参数化图形模板（GraphicTemplate）、一键包装模板（EditingTemplate）、关键帧与 25 种文字动效构建；需要代码级数据动画、UI 演示或 WebGL 轻 3D 时，以独立满屏分镜调用 `clip_motion_clip` 在断网沙箱渲染为标准 MP4 后经 `motionClipId` 热插拔上轨。若参考片高度依赖超长复杂电影级特效，应在动手前明确告知差异并给出替代方案。

## 五步复刻闭环

### 1. 读取参考与品牌真源
- 已有 `omnimux-inspiration` 条目先调 `inspiration_get`；有本地参考视频先用 `omnimux-video` 调 `media_metadata`、`video_forensics`、`audio_analyze`、`video_scene_detect`（按需加调 `video_survey` 与 `audio_stems`），再传入 `video_analyze`（可融合 `forensics`/`audio_analysis` 防幻觉）。需逐词字幕时调 `omnimux_speech_to_text`（`verbose_json`），绝不臆测切点秒数。
- 查询用户指定的商品（`products_get`）与风格或素材资产（`assets_search` / `assets_get`），固定品牌色、字体、产品图与真实卖点；绝不沿用参考片的第三方品牌数据、口号或未核实宣称。

### 2. 输出精简 MotionSpec
动手装配前先给出一张简明分镜映射表：
- 每镜起止秒数、时长与底层制作方式（来自真实切点或 `clip_analyze(mode: "beats" | "highlights")` 分析出的真实重拍与高光点；静图推拉标为本地关键帧重建，免调视频模型）
- 保留项（钩子节奏、运镜方向、转场 `transitionIn` 与停留时长、复用镜 `sameClipAs` 免重复生成、字幕风格）
- 替换项与动作适配（用户的画面、录屏、文案、品牌色、配音与背景乐；换商品/换装后逐镜核查触碰主体的物理动作是否成立并写明改写）
- 包装层台词锚点（将原片花字、标题与贴纸对齐到语义台词，不死套原片秒数；常驻角标整片铺一次）
- 实现手段（实拍或生成素材 / 静图关键帧推拉 / GraphicTemplate / EditingTemplate / `import_subtitles` + `set_caption_style` / `sync_clips_to_beats` / `set_audio_ducking` / `set_keyframes` + `set_text_animation`）

### 3. 盘点模板并补齐缺口素材
- 调用 `clip_templates` 检索内置与受管资产库模板，只使用真实返回的 `templateId` 与参数 `id`。
- 配音与画面遵循协同制片规范：口播优先经 `omnimux_audio_submit` 一次生成统一母带音频，并用 `omnimux_speech_to_text` 提取词级时间戳反锁镜头时长；出镜对口型镜头路由 `minimax-h3-video` 等数字人模型（不确定现役型号或线路时先调 `omnimux_models_list` 核查，锁定人物参考图 + 对应时间窗音频切片），无声 B-roll 先用 `video_reverse_prompt` 逆向提示词并显式禁止人物张嘴口播后再调 `omnimux_video_submit` 生成。
- **严禁将含字幕/贴纸或旧主体的原片帧送入视频模型**：先用 `video_clean_region` 擦字并经 `omnimux_image_submit` 重绘首帧；大幅动作先走 `video_drive_prep` 切段/严格拼接（缺段报错不混原片），背景杂乱加用 `video_depth`（会丢微表情）。
- 需把参考视频片段送入支持视频参考的模型生成时，先用 `video_process`（`media_metadata`）确认时长，若超过目标模型 `totalMaxDurationSec` 上限先走 `video_trim` 裁切，再在 `omnimux_video_submit` 传 `operation: "video_multi_ref"` 与 `references: [{ type: "video", role: "reference", pathOrUrl }]`。
- 生成素材落盘后先经 `video_process`（`video_thumbnail_extract` / `media_metadata`）完成关键帧抽检与外观一致性质检（必要时有上限重拍），拿到有效句柄再进 Clip，不拿未完成任务 ID 占位。

### 4. 在 omnimux-clip 原子装配
- 先用 `clip_list`、`clip_create`、`clip_get` 获取有效 `projectId`、`revision` 与 `revisionEpoch`。
- 将同阶段意图收成清晰批次（大改前先 `validateOnly: true` 预演，通过后再落盘为单个可读 Undo 步）：
  1. `import_media` 铺主视频、录屏、配音与背景音轨；需帧精确变速、自然裁切或接力接缝裁剪时先走 `video_process`（`video_retime`，支持 `bookend: false`、`seamTrimHeadFrames`/`seamTrimTailFrames` 与 `smooth`/`warp`，静图推拉可传 `imageUrl`）；
  2. 导入用户音频与字幕：对配音用 `import_subtitles` 导入词级 `transcriptJson` 或 `srt`，用 `clip_analyze(mode: "transcript")` 检查停顿与口癖并用 `cut_transcript_ranges` 做口播精剪；
  3. 节拍分析与音画对齐：对实时打开工程中的 BGM 跑 `clip_analyze(mode: "beats")`（或 `highlights`），用 `set_marker` 标出重拍切换点，再用 `sync_clips_to_beats` 对齐 B-roll / 分镜片段，并用 `set_audio_ducking` 配置人声与背景乐实时闪避；
  4. `add_graphic_instance` 落开场标题、标注卡、下三分之一与结尾 CTA，绑定品牌色与文案参数，花字与贴纸按新配音词级时间戳对齐而非照搬旧秒数；
  5. `apply_editing_template` 套用进度条、露脸框或质感滤镜包装，`set_caption_style` 套用逐词高亮/卡拉OK等动态字幕风格，再配合克制的 `set_keyframes` 推拉与 `set_text_animation` 做关键词强调；
  6. 修改已建图形实例的参数或时长时走 `update_graphic_params`，不直接篡改其展开后的成员图层。

### 5. 双帧对照与诚实交付
- 必跑 `clip_diagnostics`，清零时间轴黑场缝隙、片段重叠、片段越界与缺失素材问题。
- 选 3 至 6 个关键点用 `video_thumbnail_extract` 与 `clip_snapshot` 核对；需定量检查节奏与差异时加调 `video_compare`（`scoreDiff` / `reveal_slowmo`）。
- 仅在用户明确要求成片时执行 `clip_export`（传 `confirm: true`）。汇报时分开列出已还原项与剩余差异，并提示用户可直接在右侧 OpenReel 时间轴微调图形模板参数。

## 复刻配方（可复用的 MotionSpec）

第 2 步的分镜映射表可以存成「复刻配方」，下次直接套用，不必每次重新拆解。配方存在资产库，类型为知识包，标签 `复刻配方`，文件 `recipe.json`，格式为 `omnimux.replication-recipe/v0.1`。

- **找与读**：用户提到 `@配方/名称` 或问有没有现成配方时，先 `clip_recipes`（`action: "list"`），再用 `action: "get"` 读 `recipe` 与 `etag`。
- **存**：把第 2 步的结果写成配方 JSON，先 `clip_recipe_save` 加 `validateOnly: true` 检查，通过后再保存。更新已有配方必须带上 `get` 返回的 `expectedEtag`，名称保持不变。遇到 `recipe-conflict` 先重读再合并，不要重试覆盖。在工程时间轴完成后，也可用 `clip_recipe_export`（或顶栏「存为配方」）直接从时间轴结构反向抽取并保存配方，加 `dryRun: true` 可先预览结构与警告。
- **批量套拍**：需要将同一复刻配方连续套用到多件商品（最多 20 个）时，使用 `clip_recipe_batch`（`action: "create"`，或通过资产库卡片菜单「批量套拍」）创建顺序队列，逐个读取商品卖点与实拍素材生成独立剪辑工程，支持 `cancel` 取消剩余排队项与 `retry` 重试失败项；无实拍图片或视频的商品会带明确警告生成可继续微调的工程脚手架。
- **套用**：按配方的 `segments` 顺序与 `durationSec` 搭时间轴，按 `slots` 逐个找素材。商品与配方品类不同、某个必填槽位找不到素材时，用该槽位的 `fallback`（没有就用商品图加标题卡），并在汇报里逐条列出替代项，不要假装满足了原意。
- **自检**：对 `checks[].atSec` 逐点 `clip_snapshot`，对照 `expect` 核对，再 `clip_diagnostics`。`keep` 里的约束一条也不能丢。
- **字幕对齐**：云端语音识别可能只返回片段级时间戳，没有词级 `words`。`captions.style` 是 `word-highlight` 而缺词级时间戳时，改用片段级字幕，并如实说明。
- **配方里的数值**：`bpmHint` 来自切点间隔与音轨测量，`clip_analyze(mode: "beats")` 置信度为 0 时返回的 120 BPM 是默认回退值，不能当真实节奏写进配方。
- **版权**：`source.rights` 为 `reference-only` 的配方只借结构，不搬参考片的画面、配乐与品牌物料。

## 硬禁止
- 严禁把参考视频原片整段塞进工程充当复刻结果。
- 严禁臆造 `clip_templates` 未返回的模板 ID、参数名或文字动效名。
- 严禁在未运行 `clip_diagnostics` 与 `clip_snapshot` 前宣称画面还原完成。
- 严禁传入自定义 JS 表达式、脚本或审批字段。
- 严禁绕过 `expectedEtag` 覆盖他人改过的配方。
