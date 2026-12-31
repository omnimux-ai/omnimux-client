---
name: replicate-viral-video
description: 基于爆款参考视频或创作意图执行五维深度解构、11 类制作方式分流、换主体动作适配、切点与词级对齐、多模态素材生成或工作流画布编排，并在 OmniMux Clip 中装配为可微调与可套拍的成片工程（Viral Video Replication）。
---

# 爆款视频全链路复刻（Viral Video Replication）

本技能是 OmniMux 体系下「爆款视频复刻」的顶层编排入口：读取参考视频真实节奏、保留有效钩子与结构逻辑、替换为用户的产品或角色内容，并通过 `omnimux-clip` 交付可继续精修的多轨工程与可复用复刻配方。

## 1. 适用边界与同族分工

动手前先判断任务重心，按需协同同族专项技能：

| 技能 | 定位与分工 |
| --- | --- |
| `replicate-viral-video`（本技能） | 顶层爆款复刻总协调：拆解参考视频、判定 11 类制作方式、规划生成单元并交付 Clip 成片 |
| `ugc-ad-replicate` | 真人口播带货与数字人对口型专项：统一母带配音、角色三视图锁定与单镜上限重拍 |
| `clip-recreate` | `omnimux-clip` 底层时间轴重建、OpenReel 图形/包装模板与 `omnimux.replication-recipe/v0.1` 配方标准 |
| `clip-motion-code` | 数据图表、UI 交互演示与 Three.js 轻 3D 等代码级满屏动效镜头渲染与热替换 |

## 2. 随附资产（按阶段按需读取）

不要凭记忆复述细节，进入对应阶段再读取对应文件：

| 文件 | 何时读取 |
| --- | --- |
| [references/kernel-methodology.md](references/kernel-methodology.md) | 跨端共享内核：5 级参考证据等级、五维结构拆解、A/B/C/D 适配分级与原创合规矩阵 |
| [references/01-deconstruct-and-brief.md](references/01-deconstruct-and-brief.md) | 阶段一：五维解构、11 类制作方式判定、包装层台词锚点、换主体动作适配 `adapt` 与真源核对 |
| [references/02-route-and-asset-plan.md](references/02-route-and-asset-plan.md) | 阶段二至三：6 路由分流（含 `video_depth` 动作驱动与静图推拉）、首帧重绘、`generationUnits` 合批与生前确认 |
| [references/03-clip-assembly-and-qa.md](references/03-clip-assembly-and-qa.md) | 阶段四至五：Clip 多轨装配、1.0x 自然裁切与接力接缝控制、诊断清零与双帧对照导出 |
| [references/04-batch-and-recipes.md](references/04-batch-and-recipes.md) | 收尾复用：沉淀复刻配方、资产库入库与多商品批量套拍队列 |
| [references/05-model-prompt-lint.md](references/05-model-prompt-lint.md) | 阶段二预检：关键帧去字卫生、Seedance/Kling/MiniMax/Sora/Vidu/PixVerse/Wan/Veo/Runway 方言规则与离散蒙太奇防护 |
| [references/06-forensics-review-and-memory.md](references/06-forensics-review-and-memory.md) | 确定性取证、看图复核融合防幻觉、断点续跑状态机 `replication_state.mjs` 与用户纠偏记忆 `replication_memory.mjs` |
| `schemas/video-replication-plan.schema.json` | 编写 `<work_dir>/video-replication-plan.json` 时的字段结构契约 |
| `scripts/validate_video_replication_plan.mjs` | 生图/生视频前强制执行的零依赖 CLI 预检门禁 |
| `scripts/replication_state.mjs` | 零依赖异步断点续跑、复用镜关联与用户素材状态机（维护 `status.md`） |
| `scripts/replication_memory.mjs` | 仅用户确认可写的纠偏/偏好存储与评测集导出脚本 |

## 3. OmniMux 已注册工具映射

所有能力必须调用工作区已注册工具，严禁臆造工具名或旁路协议：

| 阶段 | 已注册工具 | 核心用途与约束 |
| --- | --- | --- |
| 参考与真源读取 | `inspiration_get`, `inspiration_search`, `video_analyze`, `video_process`, `video_depth`, `video_reverse_prompt`, `omnimux_speech_to_text`, `products_get`, `products_read_media`, `assets_list`, `assets_search`, `assets_get` | `video_process` 覆盖 21 项子能力（新增 `video_forensics`、`video_survey`、`video_clean_region`、`video_drive_prep`、`audio_analyze`、`audio_stems`）；`video_analyze` 可选融合 `forensics`/`audio_analysis`；大幅动作背景杂乱用 `video_depth` |
| 模型与素材生成 | `omnimux_models_list`, `omnimux_image_submit`, `omnimux_video_submit`, `omnimux_audio_voices`, `omnimux_audio_submit` | 模型上限以 `omnimux_models_list` 返回的 `totalMaxDurationSec` 为准；换主体先用 `omnimux_image_submit` 重绘无字幕首帧再送视频模型 |
| 画布编排（可选） | `workflow_create`, `workflow_node_add`, `workflow_node_update`, `workflow_connect`, `workflow_run`, `workflow_snapshot` | 多镜头依赖拓扑与并发批次调度时在无限画布落地 |
| 剪辑、动效与配方 | `clip_list`, `clip_create`, `clip_get`, `clip_templates`, `clip_edit`, `clip_motion_clip`, `clip_look_media`, `clip_note_media`, `clip_analyze`, `clip_diagnostics`, `clip_snapshot`, `clip_export`, `clip_recipes`, `clip_recipe_save`, `clip_recipe_export`, `clip_recipe_batch` | `clip_export` 必须经诊断清零、双帧核验并传 `confirm: true`；成品入库用 `assets_create` |

## 4. 五阶段标准复刻闭环

1. **参考解构与取证建档**：先调 `video_process`（`video_forensics` / `audio_analyze` / 按需 `video_survey` 与 `audio_stems`，后两者须传顶层 `dest` 输出目录）获取确定性取证，再结合 `video_analyze`（可传 `forensics` 与 `audio_analysis` 融合防幻觉）与 `references/01-deconstruct-and-brief.md`、`references/06-forensics-review-and-memory.md` 完成 11 类判定、复用镜 `sameClipAs`、`overlayAnchors` 与 `swaps`/`adapt` 核查；先查 `replication_memory.mjs lookup` 确认历史用户纠偏与偏好。
2. **计划落盘与生前门禁**：按 `schemas/video-replication-plan.schema.json` 落盘 `<work_dir>/video-replication-plan.json`（含 `targetModel`、可选 `forensicsRef`/`audioPlan`/`swaps`/`adapt`/`sameClipAs`/`imageReviewDecision`/`transitionIn`/`stillMotionParams` 与 `generationUnits`），执行预检脚本直至退出码为 `0`：
   ```bash
   node <skill_dir>/scripts/validate_video_replication_plan.mjs --plan <work_dir>/video-replication-plan.json
   ```
   随后运行 `replication_state.mjs init` 初始化 `state.json` 与 `status.md`，按 `references/02-route-and-asset-plan.md` 与 `references/05-model-prompt-lint.md` 汇总呈现结构、动作适配、参考素材与费用范围，获确认后再生成付费素材。
3. **分路由生片与断点登记**：生成前用 `video_clean_region` 清除字幕/水印，动作驱动用 `video_drive_prep(prepare)`（完成后 `join` 严格物化拼接）；按六路由并发生成，多镜合批先走 `video_unit_split` 回切，逐镜抽关键帧校验并调 `replication_state.mjs record-generated`（用户真实素材调 `record-user-clip`）。
4. **Clip 多轨原子装配**：读取 `references/03-clip-assembly-and-qa.md`，需帧精确变速、自然裁切或接力去接缝时先调 `video_retime`（`bookend: false`、`seamTrimHeadFrames`/`seamTrimTailFrames`、`smooth`/`warp`），再在 `omnimux-clip` 铺入镜头、统一音频、词级字幕与按台词锚定的图形模板。
5. **诊断清零、量化对照与记忆**：执行 `clip_diagnostics` 清零阻塞项，抽取 3 至 6 个关键时刻用 `video_thumbnail_extract` 与 `clip_snapshot` 双帧对照，并用 `video_compare`（支持 `scoreDiff` 与 `reveal_slowmo`）检查动态差异；仅用户明确要求导出时执行 `clip_export(confirm: true)`，仅在用户明确纠偏/表达偏好时带 `--confirmed-by-user` 调 `replication_memory.mjs`。

## 5. 硬红线

- 严禁未经 `validate_video_replication_plan.mjs` 返回 `0` 批量发起付费视频/图片生成，或将 `sameClipAs` 复用镜排入 `generationUnits` 重复计费。
- 严禁在无用户确认（`--confirmed-by-user`）时向 `replication_memory.mjs` 写入 Agent 猜测的纠偏或偏好。
- 严禁在声明 `swaps` 换主体时跳过 `adapt` 动作核查，或把未重绘原主体帧、带烧录字幕/贴纸的源帧直接送入视频模型。
- 严禁把参考视频原片直接混入最终工程冒充复刻成片，或保留未核实原案例品牌宣称。
- 严禁凭文字印象臆测切点秒数、BPM、台词时长或模型上限；必须以 `video_process`、`omnimux_speech_to_text`、`clip_analyze` 与 `omnimux_models_list` 实测为准。
- 严禁在 `clip_diagnostics` 仍有 `error` 或未做 `clip_snapshot` 对照前宣称成片可交付。
