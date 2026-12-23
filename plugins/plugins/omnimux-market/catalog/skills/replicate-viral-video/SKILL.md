---
name: replicate-viral-video
description: 基于爆款参考视频或创作意图执行五维深度解构、切点与词级对齐、多模态素材生成或工作流画布编排，并在 OmniMux Clip 中装配为可微调与可套拍的成片工程（Viral Video Replication）。
---

# 爆款视频全链路复刻（Viral Video Replication）

本技能是 OmniMux 体系下「爆款视频复刻」的顶层编排入口：读取参考视频真实节奏、保留有效钩子与结构逻辑、替换为用户的产品或角色内容，并通过 `omnimux-clip` 交付可继续精修的多轨工程与可复用复刻配方。

## 1. 适用边界与同族分工

动手前先判断任务重心，按需协同同族专项技能：

| 技能 | 定位与分工 |
| --- | --- |
| `replicate-viral-video`（本技能） | 顶层爆款复刻总协调：拆解参考视频、制定分镜复刻计划、分流各镜头制作路线并交付 Clip 成片 |
| `ugc-ad-replicate` | 真人口播带货与数字人对口型专项：统一母带配音、角色三视图锁定与单镜上限重拍 |
| `clip-recreate` | `omnimux-clip` 底层时间轴重建、OpenReel 图形/包装模板与 `omnimux.replication-recipe/v0.1` 配方标准 |
| `clip-motion-code` | 数据图表、UI 交互演示与 Three.js 轻 3D 等代码级满屏动效镜头渲染与热替换 |

## 2. 随附资产（按阶段按需读取）

不要凭记忆复述细节，进入对应阶段再读取对应文件：

| 文件 | 何时读取 |
| --- | --- |
| [references/kernel-methodology.md](references/kernel-methodology.md) | 跨端共享内核：5 级参考证据等级、五维结构拆解、A/B/C/D 适配分级与原创合规矩阵 |
| `references/01-deconstruct-and-brief.md` | 阶段一：参考视频五维解构、真实切点与词级时间线提取、商品真源核对 |
| `references/02-route-and-asset-plan.md` | 阶段二至三：镜头分流（口播/空镜/代码动效/实拍）、Workflow 画布编排与生前确认 |
| `references/03-clip-assembly-and-qa.md` | 阶段四至五：Clip 多轨装配、诊断清零、双帧视觉对照与确认导出 |
| `references/04-batch-and-recipes.md` | 收尾复用：沉淀复刻配方、资产库入库与多商品批量套拍队列 |
| `schemas/video-replication-plan.schema.json` | 编写 `<work_dir>/video-replication-plan.json` 时的字段结构契约 |
| `scripts/validate_video_replication_plan.mjs` | 生图/生视频前强制执行的零依赖 CLI 预检门禁 |

## 3. OmniMux 已注册工具映射

所有能力必须调用工作区已注册工具，严禁臆造工具名或旁路协议：

| 阶段 | 已注册工具 | 核心用途与约束 |
| --- | --- | --- |
| 参考与真源读取 | `inspiration_get`, `inspiration_search`, `video_analyze`, `video_process`, `video_reverse_prompt`, `omnimux_speech_to_text`, `products_get`, `products_read_media`, `assets_list`, `assets_search`, `assets_get` | `video_process` 仅通过其子能力完成 `media_metadata`、`video_scene_detect`、`video_thumbnail_extract`、`video_trim` 与 `audio_extract`；口播词级时间戳传 `response_format: "verbose_json"` |
| 模型与素材生成 | `omnimux_models_list`, `omnimux_image_submit`, `omnimux_video_submit`, `omnimux_audio_voices`, `omnimux_audio_submit` | 视频参考生片须先核对模型 `totalMaxDurationSec`，超限先裁切再传 `operation: "video_multi_ref"` |
| 画布编排（可选） | `workflow_create`, `workflow_node_add`, `workflow_node_update`, `workflow_connect`, `workflow_run`, `workflow_snapshot` | 多镜头依赖拓扑与并发批次调度时在无限画布落地 |
| 剪辑、动效与配方 | `clip_list`, `clip_create`, `clip_get`, `clip_templates`, `clip_edit`, `clip_motion_clip`, `clip_look_media`, `clip_note_media`, `clip_analyze`, `clip_diagnostics`, `clip_snapshot`, `clip_export`, `clip_recipes`, `clip_recipe_save`, `clip_recipe_export`, `clip_recipe_batch` | `clip_export` 必须经诊断清零、双帧核验并传 `confirm: true`；成品入库用 `assets_create` |

## 4. 五阶段标准复刻闭环

1. **参考解构与真源建档**：读取 `references/01-deconstruct-and-brief.md`，提取参考片结构、真实切点与逐字脚本，向 `products_get` / `assets_get` 对齐目标商品与品牌事实，形成 Brief 与分镜映射。
2. **计划落盘与生前门禁**：按 `schemas/video-replication-plan.schema.json` 落盘 `<work_dir>/video-replication-plan.json`，执行预检脚本直至退出码为 `0`：
   ```bash
   node <skill_dir>/scripts/validate_video_replication_plan.mjs --plan <work_dir>/video-replication-plan.json
   ```
   随后按 `references/02-route-and-asset-plan.md` 向用户汇总呈现复刻结构、替换内容、参考图与费用范围，获确认后再生成付费素材。
3. **分路由生片与素材核验**：按镜头类型路由（`talking-head` / `b-roll` / `motion-code` / `product-real`）并发生成或经画布执行；素材落盘后抽关键帧校验外观与商品一致性。
4. **Clip 多轨原子装配**：读取 `references/03-clip-assembly-and-qa.md`，在 `omnimux-clip` 铺入镜头、统一音频、词级字幕与图形模板，按需要以影子草稿预演再原子提交。
5. **诊断清零、双帧对照与交付**：执行 `clip_diagnostics` 清零阻塞项，抽取 3–6 个关键时刻用 `video_process`（`video_thumbnail_extract`）与 `clip_snapshot` 并排对照；仅在用户明确要求导出时执行 `clip_export(confirm: true)`，并按 `references/04-batch-and-recipes.md` 沉淀配方与资产。

## 5. 硬红线

- 严禁未经 `validate_video_replication_plan.mjs` 返回 `0` 批量发起付费视频/图片生成。
- 严禁把参考视频原片直接混入最终工程冒充复刻成片，或保留未核实原案例品牌宣称。
- 严禁凭文字印象臆测切点秒数、BPM 或台词时长；必须以 `video_process`、`omnimux_speech_to_text` 与 `clip_analyze` 实测为准。
- 严禁在 `clip_diagnostics` 仍有 `error` 或未做 `clip_snapshot` 对照前宣称成片可交付。
