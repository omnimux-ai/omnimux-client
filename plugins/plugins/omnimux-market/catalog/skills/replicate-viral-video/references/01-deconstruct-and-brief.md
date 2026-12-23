# 阶段一：参考视频解构、真源核对与方案对齐

本指南指导复刻开工前的事实采集与创意对齐，确保后续生成与剪辑完全建立在可核查的媒体测量与商品真源之上。开工前先对照 [kernel-methodology.md](kernel-methodology.md) 锁定参考证据等级（`raw-video` 至 `url-only`）、A/B/C/D 适配度分级与原创合规边界。

## 1. 读取参考视频与灵感条目

- **已有灵感条目**：调用 `inspiration_get` 读取 5D 结构化拆解、封面与关联媒体。
- **本地视频或附件**：先调 `video_process` 执行 `media_metadata`（获取真实分辨率、帧率、总时长与音频轨信息）和 `video_scene_detect`（开启 `extractFrames` 提取真实转场切点与代表帧）；若需宏观视听节奏和镜头描述，再调用 `video_analyze`。
- **提取口播逐字稿与节奏**：调用 `omnimux_speech_to_text` 并显式传 `response_format: "verbose_json"`，拿到词级时间戳与句间停顿；若需要先抽离音轨或裁剪超长参考片段，先使用 `video_process` 的 `audio_extract` 或 `video_trim`。
- **观察未上轨素材**：优先使用 `clip_look_media` 生成带时间戳网格拼图，并用 `clip_note_media` 记下 SHA-256 视觉笔记与可用窗口，避免反复拉取原始大图。

## 2. 确定商品与品牌真源

- 调用 `products_get` 与 `products_read_media` 读取目标商品外观、实拍图、确认卖点与禁用宣称边界；调用 `assets_list` / `assets_search` / `assets_get` 检查可复用的角色、场景与风格资产。
- 将所有事实明确区分为三类：
  1. **直接可见或实测**：参考片时长、切点秒数、实拍商品颜色/轮廓/包装文字；
  2. **用户确认**：目标受众、改编口播语言、产品成分/尺寸/售价、允许替换的角色或场景；
  3. **未知禁止臆造**：原爆款中的第三方品牌销量、虚构功效认证、未拍到的内部构造或未确认赠品，一律记入 `forbiddenClaims` 并在后续预检中拦截。

## 3. 输出三份核心设计决策

在写入 `<work_dir>/video-replication-plan.json` 前收拢以下结论：

- **Brief（商业目标）**：发布平台、画幅比例、目标人群、核心转化动作与必须保留的产品事实。
- **Analysis（参考拆解表）**：逐镜列明原片起止秒数、镜头类型（口播出镜 / 实拍演示 / 空镜 / 数据动效）、黄金前 3 秒钩子机制、字词与画面切换的因果关系。
- **Treatment（复刻改编方案）**：每个镜头保留什么节奏/构图、替换什么用户内容、选定哪条生成/制作路由，以及需要用户拍板的费用或方向取舍。
