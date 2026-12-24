# 阶段二至三：镜头分流、生成单元规划与付费前确认

完成方案设计后，必须先过预检脚本与用户确认门控，再按镜头类型路由到最匹配的制作与并发链路。关键帧清理规则与模型方言检查细节见 [05-model-prompt-lint.md](05-model-prompt-lint.md)。

## 1. 六类镜头制作路由

| 镜头路由 (`route`) | 适用画面 | 推荐执行通道 | 关键防错约束 |
| --- | --- | --- | --- |
| `talking-head` | 真人或虚拟角色出镜口播、对口型特写 | 协同 `ugc-ad-replicate`：先用 `omnimux_audio_voices` + `omnimux_audio_submit` 合成统一母带配音，再按词级时间窗切片驱动对口型模型 | 保持同一角色参考图与唯一音色母带；不得逐句独立合成导致音色跳变 |
| `b-roll` | 产品展示、常规使用动作、情绪氛围空镜 | 先用 `video_reverse_prompt` 逆向动作与运镜提示词；若以参考视频驱动，先用 `video_process` 确认时长并按模型 `totalMaxDurationSec` 走 `video_trim` 后调 `omnimux_video_submit(operation: "video_multi_ref")` | 无声空镜含人物时必须写明禁止张嘴说话或口型变化（`forbidMouthMovement: true`）；有 `swaps` 时须先重绘首帧 |
| `motion-drive` | 舞蹈、打斗、健身、卡点手势等大幅度全身动作 | 先用 `video_clean_region` 清除字幕/水印，再用 `video_drive_prep(mode: "prepare")` 按 12fps 运动低谷/拍点切出驱动段（`sourceFrameClean: true`）；背景杂乱或场景差异极大时加用 `video_depth` 标 `usesDepthDrive: true`；生成后用 `video_drive_prep(mode: "join")` 严格物化拼接（缺段报错，绝不混入原片） | 深度图只保留空间与肢体动作，会丢失面部微表情；神态是看点时优先用干净原片直接参考 |
| `still-motion` | 静图推拉、商品图缩放平移、卡片定格 | 用 `omnimux_image_submit` 或真实商品图出单张高清图，可用 `video_process`（`video_retime` 传 `imageUrl` 与 `zoomPerSecond`）直接生成本地推拉片段，或在 Clip 中通过关键帧重建 | 无需消耗视频生成配额；允许 `prompt` 留空 |
| `motion-code` | 数据增长图表、SaaS/App UI 交互演示、轻 3D 镜头 | 协同 `clip-motion-code` 编写受虚拟时钟驱动的离线 HTML/GSAP/Three.js 场景，通过 `clip_motion_clip` 渲染后导入时间轴 | 参数外置至 `params` 方便局部热更新；不得依赖网络或实时定时器 |
| `product-real` | 用户已提供的真实产品图、实拍视频、授权影视或屏幕录制 | 直接通过 `assets_get` / `products_read_media` 或 `clip_edit(import_media)` 上轨并加关键帧推拉 | 严禁把已有高质量商品实拍、录屏或授权素材硬重绘成 AI 失真画面 |

不确定当前在架型号、能力、`totalMaxDurationSec` 或参考图槽位上限时，先调用 `omnimux_models_list` 核查真实可用模型，不凭记忆硬写已下架模型名或静态上限。

## 2. 换主体先重绘首帧与 `generationUnits` 合批规划

1. **换主体必先重绘（防中段变形）**：只要声明了 `swaps` 且镜头使用原片帧作参考（`usesSourceReference: true`），必须先用 `omnimux_image_submit` 把新主体画进干净无字幕的首帧（`redrawnFirstFrame`）；跨镜复现同一角色时，把首镜生成的定妆帧作为后续镜头基准参考图，禁止直接拿含原主体的源帧去生视频。
2. **剪辑镜头与生成单元解耦（`generationUnits`）**：
   - 将同场景、同角色且连续的 AI 镜头合并进同一个 `generationUnits` 条目一次生成，降低跨镜漂移与调用次数；单单元连续硬切建议控制在 8 至 10 秒以内（`maxHardcutSec`），且总时长不得超过根据 `omnimux_models_list` 返回的 `totalMaxDurationSec` 填入的 `maxRefVideoSec`。
   - 每个 `shotId` 只能归属一个生成单元并严格按时间顺序排列；包含 3 个以上无共享角色且跨场景跳切的离散蒙太奇镜头时，不要塞进无时间戳的 `keyframes` 多图池，改用逐镜 `frames` 锁首尾帧或 `edit`。
   - 有 `adapt[]` 动作改写条目时，确认其 `atSec` 唯一落入对应生成单元时间窗并写入该单元提示词。

## 3. 落盘计划与生前确认门控

1. 按 `schemas/video-replication-plan.schema.json` 写出 `<work_dir>/video-replication-plan.json`（含 `targetModel`、可选 `swaps`/`adapt`、6 路由 `shots[]`、可选 `generationUnits[]` 与至少 3 个 `qaCheckpointsSec`）。
2. 运行零依赖预检门禁，有报错则直接按返回 `fix` 字段修正并重跑至退出码 `0`：
   ```bash
   node <skill_dir>/scripts/validate_video_replication_plan.mjs --plan <work_dir>/video-replication-plan.json
   ```
3. 一次性向用户呈现核心确认项（避免反复多轮打断）：
   - 分镜结构、制作方式路由、换主体动作适配 `adapt` 与改编文案摘要；
   - 待送审的商品图、重绘首帧图、角色定妆图与干净无字幕参考视频列表；
   - `generationUnits` 预计调用次数、涉及 `omnimux_image_submit` / `omnimux_video_submit` / `omnimux_audio_submit` 的数量与预计消耗范围。
   未获明确授权前，不提交付费生成任务。

## 4. 工作流画布并发编排与关键帧抽检

- 多镜头存在上下游参考依赖（如「人物定妆图 -> 重绘首帧 -> 多镜分流生片」）或需要可视化批量重跑时，使用 `workflow_create`、`workflow_node_add`、`workflow_node_update`、`workflow_connect` 建立 DAG 拓扑，再调 `workflow_run` 并发执行并用 `workflow_snapshot` 追踪状态。
- 每个生成镜头落盘后（多镜合批单元先用 `video_process` 的 `video_unit_split` 传 `shots[]` 与可选 `refImageUrl` 按像素硬切回切，切点不足时留意返回的 `degraded` 标记），立即调用 `video_process`（`media_metadata` 与 `video_thumbnail_extract`）抽取首、中、尾帧核验，并用 `replication_state.mjs record-generated`（用户实拍/录屏/授权影视用 `record-user-clip`）更新 `state.json` 与 `status.md` 以便断点续跑；标记 `sameClipAs` 的复用镜直接沿用前序镜头结果，免重复计费。单镜最多有上限修正重拍 2 次，仍存轻微瑕疵需在汇报中如实标注并转由 Clip 裁剪处理。
