# 阶段一：参考视频解构、真源核对与方案对齐

本指南指导复刻开工前的事实采集与创意对齐，确保后续生成与剪辑完全建立在可核查的媒体测量与商品真源之上。开工前先对照 [kernel-methodology.md](kernel-methodology.md) 锁定参考证据等级（`raw-video` 至 `url-only`）、A/B/C/D 适配度分级与原创合规边界。

## 1. 读取参考视频与灵感条目

- **已有灵感条目**：调用 `inspiration_get` 读取 5D 结构化拆解、封面与关联媒体。
- **本地视频或附件**：先调 `video_process` 执行 `media_metadata`、`video_forensics`（确定性容器/转码/AIGC/24→30 重复帧/11 类转场/叠加框/复用镜 `sameClipAs`/光线色板与制作方式启发式）、`audio_analyze`（纯 JS 人声/歌唱/BPM/调性/24 频段底噪跳变/音效候选与来源概率；混音人声可靠性低时按需调 `audio_stems` 分轨并传顶层 `dest` 目录）与 `video_scene_detect`（默认自适应检测器返回 `shots[]` 与 `cuts[]`；仅要数据时传 `extractFrames: false`，抽帧须传顶层 `dest` 目录）；长片或密剪片加调 `video_survey`（`overview`/`zoom`/`pack_ir`，须传顶层 `dest` 目录）；再将 `forensics` 与 `audio_analysis` 传入 `video_analyze` 做防幻觉融合（细则见 [06-forensics-review-and-memory.md](06-forensics-review-and-memory.md)）。
- **记忆预检**：动手前先调 `replication_memory.mjs lookup` 检查该原片哈希是否有用户历史纠偏、重复 `>= 2` 次的误判模式与长期偏好。
- **提取口播逐字稿与节奏**：调用 `omnimux_speech_to_text` 并显式传 `response_format: "verbose_json"`，拿到词级时间戳与句间停顿；若需要先抽离音轨或裁剪超长参考片段，先使用 `video_process` 的 `audio_extract` 或 `video_trim`。
- **观察未上轨素材**：优先使用 `clip_look_media` 生成带时间戳网格拼图，并用 `clip_note_media` 记下 SHA-256 视觉笔记与可用窗口，避免反复拉取原始大图。

## 2. 逐镜 11 类制作方式判定与素材边界

对每个镜头标注底层制作方式（对应计划中的 `productionClass`），避免把静图或录屏错丢给付费视频模型：

| 类别 (`productionClass`) | 典型特征 | 素材归属与后续处理 |
| --- | --- | --- |
| `live-action` | 实拍口播、桌拍、vlog、开箱 | 实拍视频素材；区分自拍与素材库空镜 |
| `ai-video` | 文生/图生视频、AI 短剧 | 参考其运镜与结构，生成时需准备新主体参考图 |
| `avatar` | 固定机位正脸音频驱动口播 | 走统一母带配音 + 数字人对口型路线 |
| `cg-3d` / `anim-2d` / `stop-motion` | 3D 渲染、2D 动画或定格材质 | 依据精度需求选视频模型近似、代码动效或实拍 |
| `film-footage` | 剪入的电影/电视剧/短剧片段 | 须由用户提供授权原片或改为自拍/原创生成，勿混为自拍 |
| `code-render` | 文字动效、图表、卡片模板 | 走 `motion-code` 或 OpenReel 原生图形模板 |
| `screen-capture` | 软件操作、网页录屏或界面截图 | 必须由用户提供真实录屏/截图（嵌入真实像素） |
| `still-motion` / `static-hold` | 静态图片缩放平移或定格停留 | 走 `still-motion`，用单张图 + Clip 关键帧推拉重建 |

必须严格区分两类素材：
1. **嵌入真实像素**：画面中直接引入的录屏、网页截图、实拍照片或授权片段，复刻时须由用户提供原文件，不得谎称可用 AI 替代；
2. **模型参考素材**：AI/3D 画面里出现的商品、角色或 Logo，复刻时作为参考图送入生图/生视频模型。

## 3. 包装叠加层与台词锚点提取

沿整条视频时间轴分离后期叠加包装层（`overlayAnchors`），不要把屏幕上的花字或字幕当成画面实物文字，也不要把原片秒数死套到改编文案上：

- 记录类型：`subtitle`（随口播更换的字幕）、`huazi`（强调花字）、`title`（顶部标题）、`sticker`（贴纸/画中画）、`badge`（角标/免责声明）。
- 若某一花字或贴纸随特定口播句触发，记录其 `anchorLine`（对应台词语义锚点），供 Clip 阶段对齐新配音的词级时间戳；跨切镜不变的常驻栏标记 `persistent: true`，在成片全段仅铺一次。

## 4. 确定商品真源与换主体动作物理核查（`swaps` + `adapt`）

- 调用 `products_get` 与 `products_read_media` 读取目标商品外观、实拍图、确认卖点与禁用宣称边界；调用 `assets_list` / `assets_search` / `assets_get` 检查可复用的角色、场景与风格资产。
- 将事实分为三类：**直接可见或实测**、**用户确认**、**未知禁止臆造**（原爆款销量、虚构功效认证、未拍到的内部构造等一律记入 `forbiddenClaims`）。
- **换主体动作物理核查**：只要计划包含 `swaps`（替换商品、服装、道具或人物），必须逐镜检查原片中所有触碰被换主体的动作，自问新主体：① 有没有对应部件（无口袋不能插兜）；② 当前物理状态允不允许（拉好拉链的棉服不能像开襟马甲一样扒开）；③ 重量与材质是否匹配（厚重器物不会轻盈甩动）。不成立的动作写入 `adapt[]`（含 `atSec`、`sourceAction`、`reason`、`adaptedAction`）；全部逐镜核查成立时显式写 `"adapt": []`。

## 5. 输出三份核心设计决策

在写入 `<work_dir>/video-replication-plan.json` 前收拢以下结论：

- **Brief（商业目标）**：发布平台、画幅比例、目标人群、核心转化动作、目标模型 `targetModel` 与必须保留的产品事实。
- **Analysis（参考拆解表）**：逐镜列明原片起止秒数、`productionClass`、黄金前 3 秒钩子机制、叠加层 `overlayAnchors` 与字词切换因果。
- **Treatment（复刻改编方案）**：每个镜头保留什么节奏/构图、替换项 `swaps`、动作物理改写 `adapt`、选定路由与 `generationUnits` 合批规划。
