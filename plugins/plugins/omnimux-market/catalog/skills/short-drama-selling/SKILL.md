---
name: short-drama-selling
description: 策划并制作冲突反转驱动的短剧带货视频，支持模式 A（45-75s 后置植入反转短剧）与模式 B（15-30s 信息流错位反转广告），串联商品真源、四主体建档、生前脚本校验、无限画布 DAG 编排与 Clip 真实商品原图叠层双版本交付。
---

# 短剧带货创作（Short-Drama Selling Video）

本技能将商品事实真源转化为有冲突、有反转、合规可投的短剧带货视频，原生编排 OmniMux 无限画布（`.htable` 分镜控制表与四列 DAG）、资产库跨剧复用与 Clip 多轨真实商品原图叠层。所有模型能力与报价均以实时目录为准，不硬编码第三方厂商接口。

## 1. 适用边界与同族分工

动手前先确认需求重心，与同族内置技能保持互斥分工：

| 技能 | 核心定位 | 典型输入与触发场景 |
| --- | --- | --- |
| `short-drama-selling`（本技能） | **多角色冲突反转短剧带货** | 从零策划带剧情弧线与商品证据植入的带货短剧：模式 A `drama-long`（45-75s，10-14 镜，前 50% 禁硬广）或模式 B `feed-short`（15-30s，4-7 镜，快节奏错位反转） |
| `narrative-film-director` | 纯原创非带货剧情影视总控 | 剧情短片、剧集单集、动画混合媒介与观察式纪录片（无商品带货植入） |
| `create-selling-video` | 常规卖点带货短视频 | 单人讲解、产品功能展示、无多角色冲突弧线的带货视频 |
| `replicate-viral-video` / `ugc-ad-replicate` | 参考爆款视频逐镜复刻 | 已有对标爆款参考视频，需按原片节奏切点与词级对齐复刻或口播对口型 |
| `character-scene-storyboard` | 纯美术设定板 | 只需角色三视图、场景氛围与静态分镜设定图，不做带货与出片 |

## 2. 随附资产（按阶段按需读取）

不要凭记忆复述细则，进入对应阶段时直接读取以下文件：

| 文件 | 何时读取 |
| --- | --- |
| `references/01-brief-and-compliance.md` | 阶段 1：四级商品事实真源、证据台账、禁用词与未成年人/肖像合规边界 |
| `references/02-archetypes-and-pacing.md` | 阶段 2：模式 A/B 题材原型注册表、双时长节奏结构、四轴去广告味审稿与扩写规范 |
| `references/03-subjects-and-canvas-dag.md` | 阶段 3：四主体库建档、多人站位防漂移 12 项继承与可选导演台、画布四列 DAG 与 `.htable` 表结构 |
| `references/04-prompt-craft-and-audio-routing.md` | 阶段 4：短剧布光机位反查、任务驱动表演与双人对比、3 条音画路线分流、物理防穿帮与 T/M 雷点对策 |
| `references/05-clip-overlay-qa-and-variants.md` | 阶段 5：Clip 五轨装配、真实商品叠层、三项客观质检、双版本导出与配方沉淀 |
| `schemas/drama-selling-plan.schema.json` | 编写 `<work_dir>/drama-selling-plan.json` 时的机器可读契约 |
| `scripts/validate_drama_selling_plan.mjs` | 建画布与发起付费生片前必须执行的零依赖预检门禁脚本 |

## 3. OmniMux 已注册工具映射

全部动作必须调用当前工作区已注册工具，严禁臆造工具名或外置脚本通道：

| 阶段 | 已注册工具 | 核心用途与约束 |
| --- | --- | --- |
| 真源与资产复用 | `products_list`, `products_search`, `products_get`, `products_read_media`, `assets_list`, `assets_search`, `assets_get`, `assets_create` | 读取真实商品参数与原图；复用既有角色/场景锚点，新定妆图验收后入库 |
| 目录与多模态生成 | `omnimux_models_list`, `omnimux_image_submit`, `omnimux_video_submit`, `omnimux_audio_voices`, `omnimux_audio_submit`, `omnimux_speech_to_text` | 按实时目录选择模型与参考槽位；STT 用于成片台词核对 |
| 无限画布编排 | `workflow_list`, `workflow_create`, `workflow_snapshot`, `workflow_node_add`, `workflow_node_update`, `workflow_connect`, `workflow_disconnect`, `workflow_run`, `workflow_execution_control`, `workflow_director`, `canvas_write_table_node`, `canvas_get_table_node` | 左侧落盘两张 `.htable` 控制表，右侧编排四列锚点/首帧/视频 DAG，按需接入 3D 导演台站位参考，支持 `dry_run` 与单镜重跑 |
| 抽帧、剪辑与交付 | `video_process`, `clip_list`, `clip_create`, `clip_get`, `clip_templates`, `clip_edit`, `clip_open`, `clip_diagnostics`, `clip_snapshot`, `clip_export`, `clip_recipe_save`, `display_file` | 抽帧核验一致性；在 Clip 叠放真实商品原图与字幕并导出双版本 |

## 4. 五阶段画布驱动闭环

1. **商品真源与合规收口**：读取 `references/01-brief-and-compliance.md`，用 `products_get` 与 `products_read_media` 锁定商品外观、真实卖点、证据编号与禁用宣称；缺关键原图或证据时先追问补齐。
2. **模式定型与剧本分镜**：读取 `references/02-archetypes-and-pacing.md`，确认模式 A（`drama-long`）或模式 B（`feed-short`）并给出 3 至 4 个已嵌入因果链的题材方案卡片供用户择优；定稿剧本须通过四轴去广告味审稿（模式 A 须通过「删产品台词后前 50% 仍完整成立」自检）。
3. **预检门禁与画布落盘**：按 `schemas/drama-selling-plan.schema.json` 写出 `<work_dir>/drama-selling-plan.json`，执行预检并修复至退出码 `0`：
   ```bash
   node <skill_dir>/scripts/validate_drama_selling_plan.mjs --plan <work_dir>/drama-selling-plan.json
   ```
   随后读取 `references/03-subjects-and-canvas-dag.md`，在画布创建 `.htable` 控制表与四主体锚点节点。若用户仅需剧本策划或实时目录暂无可用视频线路，显式交付「剧本 + 校验通过的 JSON + 画布分镜表」并说明停留在策划态。
4. **报价确认、三镜试生与分批生成**：读取 `references/04-prompt-craft-and-audio-routing.md`，用 `workflow_snapshot(node_id)` 读取真实线路报价后先执行 `workflow_run(dry_run: true, max_points: <预算>)` 供用户确认；获批后先对 `[Hook 镜, 核心反转镜, 产品登场镜]` 3 个节点执行 `workflow_run(node_ids: [...])` 试生验证，验收通过再按 `max_parallel: 4` 分批并发；遇重大缺陷（脸崩/多指/包装错/乱码）仅单节点局部重跑，每镜上限 2 次。
5. **Clip 叠层装配、客观质检与交付**：读取 `references/05-clip-overlay-qa-and-variants.md`，在 `omnimux-clip` 装配五轨时间轴与真实商品原图叠层，逐项完成 `clip_diagnostics`（0 error）、`clip_snapshot` 与 `omnimux_speech_to_text` 三项客观核验；经用户明确确认后调 `clip_export(confirm: true)` 输出带字幕与无字幕双版本，并可按需调用 `clip_recipe_save` 沉淀套拍配方与附 2 个备选 3 秒开场钩子变体方案。

## 5. 硬红线

- 未通过 `validate_drama_selling_plan.mjs`（退出码 `0`）前严禁建视频生成批次或发起付费调用。
- 模式 A（`drama-long`）前 50% 镜头严禁出现硬广推销、价格、促销词或提前 CTA；商品须作为破局证据登场。
- 露脸口型镜严禁使用 `real_overlay_full` 全屏虚化叠层（会毁掉口型），必须改用 `real_overlay_corner` 或将大特写改为无脸手部/静物镜配画外音。
- 严禁硬编码模型 ID、绕过用户报价确认自动批量扣费，或在 `clip_diagnostics` 仍有 `error` 时宣称成片可交付。
- 严禁生成或诱导虚拟人物伪造真实医疗功效、虚假检测报告、虚构价格折扣或成人化儿童角色台词。
