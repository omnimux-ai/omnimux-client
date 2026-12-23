# 阶段 2：竞品取证、真实拆解与疑似投流陷阱审计

写脚本前必须先看真实数据，严禁凭训练记忆臆造「某爆款 App 播放量很高、点赞率多少」。本阶段全部使用 OmniMux 已注册的社媒检索、灵感库、模板库与视频分析工具完成取证。

## 1. 按目标渠道检索 2 至 4 条真实样本

优先检索同品类或同交互骨架（输入->结果反馈路径相似）的高表现内容，不要只看同名竞品：

- **TikTok**：调用 `omnimux_tiktok_search`、`omnimux_tiktok_posts`、`omnimux_tiktok_user` 或单条 `omnimux_tiktok_video` 获取真实公开元数据、播放与互动数据。
- **Instagram Reels / 图文**：调用 `omnimux_instagram_search`、`omnimux_instagram_posts` 或 `omnimux_instagram_post` 读取近期高互动帖子与轮播页。
- **YouTube Shorts / X**：调用 `omnimux_youtube_search`、`omnimux_youtube_video` 或 `omnimux_x_search` 补足跨平台演示视角。
- **统一路由与沉淀**：跨平台对比或快速拉取时可结合 `omnimux_social_data`；已沉淀在灵感库或对标工作台的条目优先用 `inspiration_search`、`inspiration_get`、`inspiration_rival_accounts`、`inspiration_rival_posts` 与 `inspiration_rival_post` 读取，值得长期复用的新样本用 `inspiration_create` 或 `inspiration_rival_to_inspiration` 入库。
- **如需账号内只读采集**：仅在用户授权且需要更多受限页面样本时，调用 `omnimux_activate_tools` 按需启用 `social_ops` 域后再使用 `social_data_collect`。

## 2. 检索内置软件创意模板与钩子预设

在确定分镜节奏前，交叉查阅 OmniMux 自带的结构参考（属于结构借鉴，不充当外部播放量证据）：

- 调 `omnimux_creative_templates_search`（传 `category: "apps-software"`）筛出合适的实机演示或口播演示模板，选中后调 `omnimux_creative_template_get` 读完整提示词与节点链。
- 调 `omnimux_marketing_presets_search`（传 `dimension: "hook"` 或 `"format"`）补充视觉冲突与前 3 秒构图备选。

## 3. 逐秒拆解与事实提取

对选中的 2 至 4 条真实样本，按真实视频流而非标题猜内容：

1. 调用 `video_process`（`capability: "media_metadata"` 与 `"video_scene_detect"`）提取原片画幅、总时长与真实转场切点；如需复核关键画面，用 `video_process`（`capability: "video_thumbnail_extract"`）抽首、中、尾帧。
2. 调用 `video_analyze` 拆解前 3 秒开场画面、结果揭示秒数、文案节奏与收尾 CTA。
3. 有口播的对标片调用 `omnimux_speech_to_text` 获取真实口播句式与时长；需复用镜头运动方式时调 `video_reverse_prompt`。
4. 每条样本落入计划 JSON 的 `benchmarks[]`，记录真实可核查字段：`id`、`sourceUrl`（或灵感条目 ID）、`platform`、`plays`、`likeRatePct`、`boostSuspected`、`borrowedCraft` 与 `trapWarning`。

## 4. 疑似投流陷阱审计（Boost Trap Audit）

高播放量并不等于自然爆款，直接照搬付费助推内容往往在冷启动账号上彻底失效。执行以下规则并写入 `trapWarning`：

- **疑似投流判据**：当 `likeRatePct < 0.5`（每 1000 播放不到 5 个赞），或评论区出现明显无关/买量特征、来源标注为商业合作或信息流广告时，将 `boostSuspected` 设为 `true`。
- **必须写清的两栏判断**（校验脚本硬拦截 `boost-trap-unacknowledged`）：
  1. **可借鉴项（`borrowedCraft`）**：例如「0.8 秒先展示扫描完成界面再切手指操作」或「结尾单按钮聚焦」。
  2. **勿轻信项（`trapWarning`）**：明确提示该样本播放量可能受付费助推或老账号权重影响，不能把其总播放当成自然冷启动预期，也不照搬其高预算实拍成本。
- **样本不足豁免**：若当前环境无外网或目标垂直方向确实找不到 2 条可验证样本，严禁伪造 `benchmarks[]` 凑数；保留实际读到的样本，并填写 `benchmarkExemptionReason`（≥ 12 个非空白字符）如实说明原因与后续补采计划。

## 5. 合规与版权底线

- 只借鉴结构、转场节奏、文字层级与问题切入角度；绝不复制对标 App 的商标、界面像素、文案原句、背景版权音乐或真人肖像。
- 对标样本中若包含夸大功效或虚假倒计时，视为反面样本剔除，绝不迁移进本品脚本。
