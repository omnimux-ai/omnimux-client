---
name: skill-finder
disable-model-invocation: true
user-invocable: true
version: 1.0.0
author: OmniMux Team
description: "按创作或营销运营目标，精准检索 OmniMux 已安装技能与官方垂直精品目录，比较适用边界与前置条件并指导安装启用。触发：找技能、推荐 Skill、有什么技能、find skill、skill finder。"
description_zh: "按创作与电商运营目标检索 OmniMux 已有及可装精品 Skill，对比适用场景并引导启用。"
description_en: "Discover installed and marketplace OmniMux skills matched to your content creation or e-commerce growth workflow."
---

# 智能发现技能（OmniMux Skill Finder）

本技能帮助用户在面对具体视频创作、爆款复刻、视觉制作、选品调研或增长运营需求时，从 OmniMux 官方垂直精品目录与本机已装技能中快速定位最合适的那一款或组合链路，避免盲目试错。

## 何时使用

- 用户不确定 OmniMux 是否已有现成技能可解决当前工作流问题；
- 用户描述了一个复合任务（如「先查竞品评论痛点，再写脚本并导剪辑草稿」），需要串联多款垂直 Skill；
- 需要排查本机已安装了哪些扩展技能，或将未安装技能推荐并引导一键安装。

## 检索与推荐流程

### 第 1 步：提炼任务意图、双通道分流与所属场景
若用户要做**宣传片、产品片、发布视频、功能演示、数据汇报片、TVC 或大屏循环片**，先按五条顺序判据做前置双通道分流（先给一句话倾向与代价，素材核验后再锁门，用户改口立即重判）：
- **AI 生成通道**（主角为真人/实景/实物材质/情绪氛围，或纯概念期尚无真实界面，或超 3 分钟长片）→ 推荐 `create-selling-video`、`short-drama-selling` 或 `narrative-film-director`；
- **代码动效通道**（主角为软件界面/数据图表/精确排版/Logo 演绎，要求像素与文字逐字精准，手头已有真实截图/录屏或核验数据，且需逐帧卡点或高频改参数，常见 15 至 90 秒）→ 推荐 `clip-motion-code`（纯动效分镜）或 `app-social-video`（含竞品取证与 1 核多钩矩阵）；无真实界面或缺失渲染环境时诚实退回生成路线；
- **混合接力与轻叠层**：人/物与屏/数据并重时按「真人实物走生成、屏幕数据走 `clip-motion-code`、透明字幕花字走 `clip-craft`」串联，先锁生成段基调再配代码动效同源色板并汇入同一剪辑时间线。若主题为 AI 口播科普、软件实操教程或实拍 Vlog，优先推荐 `talking-head-video`。

将用户诉求归纳到 6 大核心垂直场景之一或组合链路：
1. **视频创作**：`talking-head-video`、`create-selling-video`、`app-social-video`、`short-drama-selling`、`narrative-film-director`、`stickman-video-director`、`character-scene-storyboard`、`cinematic-motion-language`、`omnimux-ecom-video-script`
2. **爆款复刻**：`replicate-viral-video`、`ugc-ad-replicate`、`video-hook-analysis`、`reverse-video-prompt`、`replicate-carousel`、`viral-slideshow-replicate`、`omnimux-content-repurposing`、`omnimux-transcript-intelligence`
3. **商品视觉**：`shoppable-carousel`、`ecommerce-image`、`dynamic-poster`、`omnimux-ecom-visual-qa`、`omnimux-ecom-brand-curator`、`social-card`、`multi-angle-product-image`、`a-plus-content`、`image-recreation`、`infographic`
4. **市场洞察**：`omnimux-ecom-market-research`、`omnimux-product-demand`、`omnimux-ecom-review-voc`、`omnimux-trend-discovery`、`omnimux-outlier-post-finder`、`omnimux-creator-teardown`、`omnimux-competitor-research`、`omnimux-social-listening`
5. **营销增长**：`ad-creative`、`global-ad-localizer`、`omnimux-ecom-ads-diagnosis`、`omnimux-ecom-listing-copy`、`omnimux-ecom-pricing-strategy`、`content-strategy`、`social-caption`、`tiktok-growth`
6. **效率工具**：`clip-craft`、`clip-motion-code`、`clip-export`、`skill-creator`、`skill-finder`

### 第 2 步：查询真实库存与目录（严禁臆造技能）
按需调用已注册工具核实真实可用状态：
1. 先调用 `skillhub_list` 查看本机当前已安装与启用的技能列表；
2. 再调用 `skillhub_search`（传核心中英文关键词，必要时拆分多个短词检索）查询官方精品目录与可扩展仓库中的实时匹配项。

### 第 3 步：输出清晰对比建议与启用方式
- 按匹配度精选 **1–3 款**最贴合的技能（或明确串联顺序），绝不堆砌冗余列表；
- 明确列出每款技能的真实状态（已内置 / 本机已安装 / 需从市场安装）、适用原因、输入要求以及可直接执行的斜杠指令（如 `/replicate-viral-video`）；
- 若用户确认需要安装未就绪的技能，引导确认后调用 `skillhub_install` 执行安装；若现有目录无匹配能力，诚实告知边界，并建议直接使用 `/skill-creator` 沉淀专属自定义 Skill。
