---
name: talking-head-video
description: "面向 AI 口播知识科普、软件实操教程、实拍 Vlog 与混合媒介创意口播的一站式制作与剪辑技能，串联四类画面分流、口播粗剪留白与反向剪辑、无序实拍建库检索、跨光调色与修音边界、模块化代码动效与 1:1 界面演示、AI 素材混合编排、时间戳审片台批量改稿及情绪配乐终检交付。"
---

# AI 口播短视频（Talking-Head Video）

本技能将一份口播文案或实拍粗剪素材转化为可审查、可热替换的口播短视频工程，适配 `tech-explainer`（知识科普）、`product-tutorial`（软件教程）、`creator-vlog`（实拍 Vlog）与 `hybrid-creative`（混合媒介创意口播）四类场景。全部模型能力与价格均以 `omnimux_models_list` 实时目录为准，不硬编码第三方模型名或外部工具依赖。

## 1. 适用边界与同族分工

动手前先确认创作重心，与同族内置技能保持正交分工：

| 技能 | 核心定位 | 典型输入与触发场景 |
| --- | --- | --- |
| `talking-head-video`（本技能） | **AI 口播短视频全流程** | 知识科普、产品实操教程、实拍 Vlog、AI 素材与代码动效混合口播 |
| `create-selling-video` | 常规实物卖点带货 | 强绑定商品参数真源与转化钩子的单人带货短视频 |
| `app-social-video` | App 社媒增长矩阵 | 竞品投流审计、付费墙承诺对齐与 1 核多钩社媒推广 |
| `short-drama-selling` | 冲突反转带货短剧 | 多角色剧情反转、后置商品植入广告 |
| `narrative-film-director` | 原创剧情影视导演 | 剧情短片、剧集单集、观察式纪录片与 3D 导演台调度 |
| `stickman-video-director` | 极简火柴人解说 | 六幕线条动画科普，不涉及真人口播与实拍佐证 |
| `ugc-ad-replicate` | 爆款口播逐镜复刻 | 已有对标参考片，按切点与词级对齐逐镜复刻 |
| `clip-craft` / `clip-motion-code` | 剪辑与代码动效底座 | 阶段 2 至 5 的时间轴操作、动效渲染与热替换规约以两底座为准 |

## 2. 随附资产（按阶段按需读取）

进入对应阶段时按需读取，不在回复里背诵全文：

| 文件 | 何时读取 |
| --- | --- |
| [references/01-script-and-four-class-routing.md](references/01-script-and-four-class-routing.md) | 阶段 1：四类口播场景、四类画面分流、实拍佐证铁律与反向剪辑 |
| [references/02-rough-cut-footage-color-audio.md](references/02-rough-cut-footage-color-audio.md) | 阶段 2：粗剪留白节奏、无序实拍建库检索、跨光调色与修音边界 |
| [references/03-ai-broll-and-hybrid-assets.md](references/03-ai-broll-and-hybrid-assets.md) | 阶段 3：AI 空镜与概念小故事、实时目录分层选型、AI 素材与代码混合编排 |
| [references/04-code-motion-ui-and-styles.md](references/04-code-motion-ui-and-styles.md) | 阶段 3：模块化代码动效预算、反模板审美红线、1:1 界面演示与六类风格原型 |
| [references/05-review-workbench-bgm-and-delivery.md](references/05-review-workbench-bgm-and-delivery.md) | 阶段 4 与 5：时间戳审片台批量改稿、情绪曲线配乐、词级字幕与客观终检导出 |
| `schemas/talking-head-video-plan.schema.json` | 编写 `<workDir>/talking-head-video-plan.json` 的结构契约 |
| `scripts/validate_talking_head_plan.mjs` | 发起付费生成或批量动效渲染前必跑的零依赖 10 门禁预检脚本 |

## 3. OmniMux 已注册工具映射

全部执行严格使用当前工作区已注册工具，严禁臆造工具名或跨出以下工具域：

| 阶段 | 已注册工具 | 核心用途 |
| --- | --- | --- |
| 资产与沉淀 | `assets_list`, `assets_search`, `assets_get`, `assets_create`, `assets_update`, `assets_upload` | 检索复用人物、截图、音色与可复用动效资产，新定稿入库沉淀 |
| 目录与多模态 | `omnimux_models_list`, `omnimux_image_submit`, `omnimux_video_submit`, `omnimux_audio_voices`, `omnimux_audio_submit`, `omnimux_speech_to_text`, `video_process`, `video_matting`, `video_analyze` | 实时查能力与报价、生图生视频、生纯音乐、词级转写、人像抠像与音视频预处理 |
| 画布编排 | `workflow_list`, `workflow_create`, `workflow_snapshot`, `workflow_node_add`, `workflow_node_update`, `workflow_connect`, `workflow_disconnect`, `workflow_run`, `workflow_execution_control` | 并行编排 AI 空镜与混合媒介资产生成，`dry_run: true` 报价预检 |
| 剪辑与审片 | `clip_list`, `clip_create`, `clip_open`, `clip_get`, `clip_edit`, `clip_view`, `clip_templates`, `clip_motion_clip`, `clip_look_media`, `clip_note_media`, `clip_analyze`, `clip_diagnostics`, `clip_snapshot`, `clip_export`, `clip_recipe_save`, `display_file` | 粗剪与反向剪辑、素材建库检索、代码动效渲染热替换、审片批注、体检抽帧与确认导出 |

## 4. 五阶段口播制片闭环

1. **脚本拆解与四类画面分流（确认门 1）**：读取 [references/01-script-and-four-class-routing.md](references/01-script-and-four-class-routing.md)，锁定场景与画幅，将每段文案分派至真人口播、实拍佐证、AI 空镜或代码动效（含混合编排），标定事实佐证段与反向剪辑策略，经用户确认后推进。
2. **粗剪定节奏、素材建库、跨光调色与修音**：读取 [references/02-rough-cut-footage-color-audio.md](references/02-rough-cut-footage-color-audio.md)，先锁口播音轨节奏与情绪留白；对随机命名的实拍目录建索引与镜头笔记实现语义检索；对不同光线与场地素材完成参考帧调色匹配与人声降噪平衡，并如实标注能力边界。
3. **预检脚本与并行生产（校验与确认门 2）**：按段读取 [references/03-ai-broll-and-hybrid-assets.md](references/03-ai-broll-and-hybrid-assets.md) 与 [references/04-code-motion-ui-and-styles.md](references/04-code-motion-ui-and-styles.md)，写入 `<workDir>/talking-head-video-plan.json` 并运行：
   ```bash
   node <skillDir>/scripts/validate_talking_head_plan.mjs --plan <workDir>/talking-head-video-plan.json
   ```
   退出码非 `0` 须逐项修完重跑至通过。随后调 `workflow_run(dry_run: true)` 与 `clip_motion_clip(action: "render", validateOnly: true)` 完成报价与渲染环境核验，获确认后并行产出 AI 空镜与分段代码动效。
4. **时间戳审片台与批量热替换**：读取 [references/05-review-workbench-bgm-and-delivery.md](references/05-review-workbench-bgm-and-delivery.md)，通过 `clip_snapshot`、`clip_look_media` 与 `display_file` 逐段审片，将时间戳与区域问题统一记入 `set_marker(kind: "comment")` 清单，集中执行一轮重渲染与 `relink_media` 热替换（自动精修上限 2 轮）。
5. **情绪配乐、词级字幕、终检与确认导出（确认门 3）**：按情绪起伏生成纯音乐并人工选段裁切，完成节拍卡点、人声闪避、词级字幕与 `clip_analyze(mode: "improve")` 巡检。通过 `clip_diagnostics`（0 error）与 3 至 6 帧 `clip_snapshot` 后先交可编辑工程，用户明确批准才调用 `clip_export(confirm: true)`。

## 5. 硬红线

- 预检脚本未返回退出码 `0` 或未获报价确认前，严禁发起付费生成或批量动效渲染。
- 涉及真实产品外观、结构与实测表现的佐证段一律用实拍（或经核验的 1:1 界面演示），严禁交由 AI 空镜凭空生成。
- 长段讲解必须拆分为 0.5 至 15 秒（`<= 600` 帧）模块化代码动效；严禁 PPT 项目符号页、满屏大字报与裸贴参考截图。
- 严禁硬编码第三方模型名或本机路径；对当前工具不支持的 `.cube` LUT 导入或专业去混响必须诚实说明边界。
- `clip_diagnostics` 存在 `error` 时严禁宣称可导出；成片导出必须由用户明确批准并传 `confirm: true`。
