---
name: ugc-ad-replicate
description: "UGC 广告逐镜复刻专家。打通「三轮确认门控 -> 统一母带配音与词级对齐 -> 角色三视图、去字重绘首帧与动作物理适配 -> 按出镜对口型、空镜与动作驱动分模型并发生片 -> 关键帧自动抽检重拍 -> Clip 多轨装配与双帧对照」完整闭环（UGC ad shot-by-shot replication with 3-gate workflow, unified voiceover, lip-sync vs B-roll vs depth-drive routing, visual QC retakes, and Clip assembly）。"
---

# UGC 广告逐镜复刻技能（UGC Ad Replication）

负责将一条爆款或参考 UGC 广告视频，以三轮可控门控、统一音色母带与人物/商品一致性锁定为前提，高质量逐镜复刻为可直接在 `omnimux-clip` 微调与导出的成片工程。跨宿主共享方法论见 [`references/kernel-methodology.md`](references/kernel-methodology.md)。

## 工具面与输入契约

- 视频理解与本地预处理优先使用 `omnimux-video`：`video_analyze`、`video_reverse_prompt`、`video_depth`、`video_process`（子能力含 `media_metadata`、`video_scene_detect`、`video_split`、`video_unit_split`、`video_retime`、`video_compare`、`video_thumbnail_extract`、`audio_extract`、`audio_prepare`、`video_trim`、`video_merge`、`video_export`）。
- 若输入为 `@inspiration/...` 或 `@asset/...` 虚拟引用，可直接作为 `video_analyze` / `video_reverse_prompt` 的 `video` 入参；若需读取商品卖点或灵感元信息，先调用 `products_get`、`inspiration_get`、`assets_list` / `assets_get`。
- 禁止使用任何中点符号或臆造不存在的工具名；真实语音、图像、视频与工作流工具统一走 Hub 已注册工具面（`omnimux_audio_voices`、`omnimux_audio_submit`、`omnimux_speech_to_text`、`omnimux_image_submit`、`omnimux_video_submit`、`workflow_create`、`workflow_node_add`、`workflow_connect`、`workflow_run`、`assets_create`）与 Clip 工具面（`clip_list`、`clip_create`、`clip_get`、`clip_edit`、`clip_snapshot`、`clip_diagnostics`、`clip_export`）。

---

## 第一轮门控：参考拆解与目标对齐

1. **提取视听结构与真实切点**：
   - 调用 `video_analyze` 获取五维拆解与结构化分镜列表；
   - 调用 `video_process`（`capability: "media_metadata"` 与 `"video_scene_detect"`）提取原片画幅、帧率、精确时长与真实转场切点；按需要用 `video_split` 切分单镜并使用 `audio_extract` 抽离原片音频；
   - 对含口播的视频调用 `omnimux_speech_to_text` 提取原片脚本、语速与停连结构。
2. **输出分镜、素材边界与动作适配表**：
   - 明确列出每镜时间码、底层制作方式、景别、类别（`Talking Head 出镜口播` / `Silent B-roll 产品空镜` / `动作驱动` / `静图推拉`）与卖点映射；
   - 分开列出必须由用户提供的**嵌入真实素材**（录屏、授权实拍、截图）与喂给模型的**参考图**，并将原片烧录字幕/花字与口播台词分开记录（后续按台词语义锚定重排，不硬套旧秒数）；
   - 标注目标商品（经 `products_get` 核对真实规格与卖点，禁止虚构宣传词）；替换商品或服装时逐镜核查原动作在新主体上是否物理成立（如拉链、口袋、开合方向与重量），不成立的动作写明改编方式。
3. **第一轮暂停确认（门控 #1）**：
   - 向用户呈现拆解结果、拟改编剧本与动作适配点、语种（如英文拟真配音 / 中文口播）、音色路线（自备音频克隆或网关在线 TTS）与人物替换需求；
   - 未获用户确认前，**禁止进入批量配音、生图或生视频阶段**。

---

## 第二轮门控：统一母带配音、词级对齐与视觉定妆

1. **生成全片统一母带配音**：
   - 先调用 `omnimux_audio_voices` 查询当前可用音色与克隆支持；
   - 通过 `omnimux_audio_submit` 一次性合成整条广告的完整旁白/口播母带（音色克隆场景按 `indextts-2` 与 `operation: "voice_clone"` 传入受管参考音频 `audioTrack`、`audio` 或 `references`，支持 `https://` URL 或在参考音频托管启用时传入本地路径；常规拟真配音按 `omnimux_audio_voices` 与当前网关目录实际可用的在线 TTS 模型及 `voice` 参数调用）；
   - **严禁按单句多次独立合成拼凑**，避免换镜后音色、混响或语速突兀跳跃。
2. **词级 ASR 对齐并反锁每镜时长**：
   - 对生成好的统一母带调用 `omnimux_speech_to_text`（开启词级时间戳输出，如 `verbose_json` 形态）提取逐词起止时间；
   - 据此反推并锁定每个出镜句段与 B-roll 镜头的精确时长配额，再用 `video_process`（`capability: "audio_extract"`，传 `videoUrl`、`startSeconds` 与 `durationSeconds`）按出镜镜时间窗裁出对应口播驱动音频切片。
3. **生成角色三视图、去字重绘首帧与商品锚定素材**：
   - 根据改编定妆方案调用 `omnimux_image_submit` 生成角色正面/侧面/半身三视图，并**在换主体前先把新商品/新角色重绘进干净无烧录字幕的首帧图**（禁止直接拿带原字幕或原旧主体的源帧送入 I2V）；
   - 调用 `assets_create` 将确认后的角色定妆照、重绘首帧、场景风格参考与统一母带存入资产库以便跨镜与后续批次复用。
4. **第二轮暂停确认（门控 #2）**：
   - 向用户汇报母带音频路径、实测词级总时长、每镜时间预算与角色三视图/重绘首帧预览；
   - 确认配音质感与人物商品外观一致后，方可消耗视频生成配额。

---

## 第三轮执行：分模型并发生片、视觉抽检重拍与双帧对照装配

### 1. 按镜头类型路由生片（可结合画布并发编排）

- 镜头数多且存在依赖或批次重跑需求时，可用 `workflow_create`、`workflow_node_add`、`workflow_connect` 与 `workflow_run` 在无限画布组织并行生图/生视频拓扑；也可按独立镜头并发提交 `omnimux_video_submit`（不确定当前在架型号或可用线路时先调 `omnimux_models_list` 核查）。
- **出镜口型镜头（Talking Head / A-roll）**：
  - 路由至数字人对口型通道（如 `minimax-h3-video`），同时传入本镜锁定的人物定妆参考图与第二轮切出的本镜驱动音频切片。
- **产品演示与无声空镜（B-roll / 动作驱动 / 静图推拉）**：
  - 静图推拉镜头直接用高清商品图进 Clip 做关键帧推拉，无需调视频模型；
  - 涉及大幅度全身动作且原背景杂乱、新旧场景差异大时，先调用 `video_depth` 生成深度图驱动（提示注意深度驱动不保留微表情）；
  - 常规参考视频驱动先用 `video_reverse_prompt` 逆向 I2V 运镜与动作提示词（按需传 `identity_mode` 与 `duration`）；送入 `omnimux_video_submit` 传 `operation: "video_multi_ref"` 与 `references: [{ type: "video", role: "reference", pathOrUrl }]` 前，先确认单段与累计时长不超过模型 `totalMaxDurationSec`（超限先用 `video_process` 的 `video_trim` 裁切），且参考片段已无烧录字幕干扰；
  - 纯参考图/文生 B-roll 时，提示词**必须显式禁止张嘴说话、禁止口型变化及任何口播旁白**，避免后期配音出现无效口型穿帮；首帧模式下只写运动与运镜，不重复描写图中已有外貌。

### 2. 自动视觉抽检与有上限重拍（Visual QC）

- 每个镜头生成完成后（多镜合批生成视频先用 `video_process` 的 `video_unit_split` 切回单镜），立即调用 `video_process`（`capability: "media_metadata"` 与 `"video_thumbnail_extract"`）核查实际时长、分辨率与画幅，并抽取首、中、尾关键帧。
- 对照定妆锚定图与原片分镜表执行视觉抽检：
  - 核对人物面容/服装/发色是否漂移；
  - 核对商品外观、文字标签、包装比例及动作适配点是否穿帮或畸变；
  - 核对手部姿态、画面撕裂、多余字幕水印及空镜是否意外张嘴。
- 发现明显缺陷时，针对性修正提示词或更换更清晰的定妆参考图重拍；**单个镜头最多自动重拍 2 次**。两次重拍仍存在轻微瑕疵时，诚实标注风险帧并在下一步交由 Clip 裁剪窗口或用户人工裁夺，严禁死循环重试。

### 3. Clip 多轨装配、双帧对照与诚实交付

- 快速预览拼接时可先用 `video_process`（`capability: "video_merge"`）产出无字幕粗剪样片供检查；标准交付遵守 `clip-craft` 与 `clip-recreate` 规范：
  1. 调用 `clip_list`、`clip_create`、`clip_get` 创建或读取 Clip 工程；
  2. 通过 `clip_edit` 将全部达标镜头视频按锁定时间码依次上主轨：需精确匹配时长或去接力接缝时先调 `video_process`（`video_retime`，非首尾帧超 `1.35` 倍长自动 `1.0x` 原速裁切，接力链设 `seamTrimTailFrames: 6` 与后段 `seamTrimHeadFrames: 1`）；在音频轨铺入**完整统一的母带配音**（严禁混入 B-roll 杂音），同时按 `omnimux_speech_to_text` 返回的词级时间戳导入动态字幕并对齐花字；
  3. 必跑 `clip_diagnostics` 检查黑场缝隙、轨道重叠、素材越界与缺失引用，直至清零阻断项。
- **双帧与动态对比验收（第三轮门控 #3）**：
  - 挑选开场钩子、核心卖点特写与结尾 CTA 等 3 至 6 个关键时间点，用 `video_process`（`video_thumbnail_extract`）抽取原片对应帧，再用 `clip_snapshot` 截取复刻工程同时间点画面帧做并排视觉对照；需核查节奏与口型动态时可加调 `video_process`（`video_compare`）产出并排对比审看视频；
  - 向用户展示对照结果、字幕同步检查与剩余微调点；仅当用户明确要求导出成片或已确认定稿时，执行 `clip_export`（显式传 `confirm: true`）输出最终成片。
