---
name: narrative-film-director
description: 面向纯原创剧情短片、剧集单集、动画混合媒介与观察式纪录片的全流程影视总控导演技能，串联剧本五要素诊断、导演机制与视听圣经、成对资产与 3D 导演台站位、表演情绪分层提示词、生前预检、无限画布四列编排与 Clip 电影感精剪交付。
---

# 剧情影视导演（Narrative Film Director）

本技能面向纯原创、非带货类影视创作，覆盖 `narrative-short`（剧情短片）、`series-episode`（剧集与漫剧单集）、`animation-hybrid`（纯动画与混合媒介）和 `documentary-observational`（观察式纪录片）。所有模型能力、槽位与报价均以实时目录为准，不硬编码厂商私有模型名，也不搬运第三方平台依赖。

## 1. 适用边界与同族分工

动手前先确认创作重心，与同族内置技能保持正交分工：

| 技能 | 核心定位 | 典型输入与触发场景 |
| --- | --- | --- |
| `narrative-film-director`（本技能） | **纯原创剧情影视总控导演** | 剧情短片、剧集单集、动画混合媒介、观察式纪录片的剧本解析至 Clip 精剪全流程 |
| `short-drama-selling` | 多角色冲突反转短剧带货 | 强绑定商品事实真源、合规证据台账与真实商品原图叠层的带货短剧 |
| `create-selling-video` / `app-social-video` | 实物带货 / App 社媒短视频 | 单人讲解带货、竞品投流审计、真实界面演示与代码动效 |
| `character-scene-storyboard` | 纯前期美术设定板 | 仅输出角色三视图、场景氛围与静态分镜设定图，不做视频与剪辑 |
| `cinematic-motion-language` | 单镜头运镜与物理提示词 | 聚焦单条视频运镜语法，可在本技能需要深度运镜时协同 |
| `stickman-video-director` | 极简火柴人知识解说 | 六幕线条解说短片，不用于剧情角色表演与写实调度 |
| `talking-head-video` | AI 口播短视频全流程 | 知识科普、产品实操教程、实拍 Vlog 与代码动效混合口播 |
| `clip-craft` | 剪辑工作台通用判断层 | 阶段 5 时间轴操作、安全区、诊断与导出纪律以 `clip-craft` 为准 |

## 2. 随附资产（按阶段按需读取）

不要一次背诵全部细则，进入对应阶段时按需读取：

| 文件 | 何时读取 |
| --- | --- |
| [references/01-intake-and-script-engine.md](references/01-intake-and-script-engine.md) | 阶段 1：四类形态与媒介判定、五要素剧本诊断、全片主干支点与情绪曲线 |
| [references/02-director-vision-and-look-bible.md](references/02-director-vision-and-look-bible.md) | 阶段 2：导演机制声明、机位光学锚点、正向颜色宪法、媒介分权与声音圣经 |
| [references/03-assets-blocking-and-canvas-dag.md](references/03-assets-blocking-and-canvas-dag.md) | 阶段 3：成对资产不可变版本、3D 导演台站位、四列画布编排、报价与试生门控 |
| [references/04-acting-emotion-and-prompt-craft.md](references/04-acting-emotion-and-prompt-craft.md) | 阶段 4：表演与情绪前置编译、打斗闭环、提示词铁律、音画分流与单镜重跑 |
| [references/05-clip-assembly-sound-and-delivery.md](references/05-clip-assembly-sound-and-delivery.md) | 阶段 5：粗排精剪、四轨声音设计、统一调色、三项客观质检与双版本导出 |
| [references/06-director-presets-and-lighting-index.md](references/06-director-presets-and-lighting-index.md) | 阶段 2 与阶段 4 按需速查：12 组导演原型与反例冲突、16 套布光与四路调度反查 |
| `schemas/narrative-film-plan.schema.json` | 编写 `<workDir>/narrative-film-plan.json` 的机器可读结构契约 |
| `scripts/validate_narrative_film_plan.mjs` | 建批生片前必跑的零依赖 10 项确定性校验脚本 |

## 3. OmniMux 已注册工具映射

全部执行严格使用当前工作区已注册工具，严禁臆造工具名或跳过实时状态核查：

| 阶段 | 已注册工具 | 核心用途 |
| --- | --- | --- |
| 资产与状态管理 | `assets_list`, `assets_search`, `assets_get`, `assets_create`, `assets_update`, `assets_upload` | 检索复用既有角色、场景、道具与声音资产，新定稿与新状态独立建档入库 |
| 目录与多模态 | `omnimux_models_list`, `omnimux_image_submit`, `omnimux_video_submit`, `omnimux_audio_voices`, `omnimux_audio_submit`, `omnimux_speech_to_text`, `video_process` | 读取实时能力与音色，提交生成任务，用 `video_process` 抽帧与核查元数据，STT 对账台词 |
| 画布与 3D 导演台 | `workflow_list`, `workflow_create`, `workflow_snapshot`, `workflow_node_add`, `workflow_node_update`, `workflow_connect`, `workflow_disconnect`, `workflow_run`, `workflow_execution_control`, `workflow_director`, `canvas_write_table_node`, `canvas_get_table_node` | 左侧双 `.htable` 控制表、3D 导演台站位导出、四列 DAG、`dry_run` 报价、三镜试生与分批执行 |
| 剪辑与审看 | `clip_list`, `clip_create`, `clip_get`, `clip_open`, `clip_edit`, `clip_view`, `clip_templates`, `clip_analyze`, `clip_diagnostics`, `clip_snapshot`, `clip_export`, `clip_recipe_save`, `display_file` | 四轨声音与统一调色、保留表演停顿精剪、客观体检、关键帧展示与双版本受控导出 |

## 4. 五阶段影视制片闭环

1. **立项定型与剧本诊断（确认门 1）**：读取 [references/01-intake-and-script-engine.md](references/01-intake-and-script-engine.md)，锁定形态与媒介（模糊时三问收敛）。无定稿剧本且用户仅给创意时先起草短片剧本待审；对定稿剧本只做五要素诊断、标定全片主干与高潮支点并给出情绪曲线，经用户确认后推进。
2. **导演视界与视听圣经（确认门 2）**：读取 [references/02-director-vision-and-look-bible.md](references/02-director-vision-and-look-bible.md) 与 [references/06-director-presets-and-lighting-index.md](references/06-director-presets-and-lighting-index.md)，把主观形容词转为可执行机位、焦段、光比、正向颜色宪法、固定风格前缀、媒介分权规则及角色声线档案，经用户确认后锁定。
3. **成对资产、3D 导演台与画布落盘（校验与确认门 3）**：读取 [references/03-assets-blocking-and-canvas-dag.md](references/03-assets-blocking-and-canvas-dag.md)，建立不可变状态资产并入库。多人或复杂空间镜先定站位基线，按需通过 `workflow_director` 建模并导出构图参考（桥接不可用时诚实退回站位表）。写入 `<workDir>/narrative-film-plan.json` 后执行：
   ```bash
   node <skillDir>/scripts/validate_narrative_film_plan.mjs --plan <workDir>/narrative-film-plan.json
   ```
   退出码非 `0` 必须逐项修完重跑至通过，再落地 `.htable` 与四列 DAG，经 `workflow_run`（`dry_run: true`）报价由用户确认。
4. **分层提示词编译与分批生片**：读取 [references/04-acting-emotion-and-prompt-craft.md](references/04-acting-emotion-and-prompt-craft.md)，按「表演段落 -> 情绪节拍 -> 站位与打斗约束 -> 模型无关提示词」逐镜编译。获批后先试生 3 个代表镜（开场定调、核心表演、全片支点），用 `video_process` 抽首中尾帧确认无重大缺陷后再分场并发生成（每镜重试上限 2 次）。
5. **Clip 精剪、客观质检与双版本交付（确认门 4）**：读取 [references/05-clip-assembly-sound-and-delivery.md](references/05-clip-assembly-sound-and-delivery.md)，先粗排全片骨架再精剪并保留表演停顿。装配对白、环境拟音、配乐与字幕四轨，统一单种 Look 调色，依次通过 `clip_diagnostics`（0 error）、`clip_snapshot`（3 至 6 帧）与有对白镜 `omnimux_speech_to_text` 对账。先交可编辑工程，用户明确批准后调 `clip_export`（`confirm: true`）导出带字幕成片版与无字幕净声版。

## 5. 硬红线

- 预检脚本未返回退出码 `0` 或未获报价确认前，严禁发起批量付费视频生成。
- 严禁擅自修改定稿剧本的剧情走向、人物关系或结局；发现结构冲突只诊断上报。
- 同一角色换装受伤或同一场景换光影昼夜一律新建状态资产，严禁覆写旧版资产。
- 严禁将互为反例的导演机制混入同一主视觉声明或同一镜头，严禁硬编码模型 ID。
- 严禁对剧情表演镜执行盲目静音裁切；严禁在 `clip_diagnostics` 仍有 `error` 时宣称成片可交付。
