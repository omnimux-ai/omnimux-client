# 阶段二至三：镜头分流、画布编排与付费前确认

完成方案设计后，必须先过预检脚本与用户确认门控，再按镜头类型路由到最匹配的制作与并发链路。

## 1. 四类镜头制作路由

| 镜头路由 (`route`) | 适用画面 | 推荐执行通道 | 关键防错约束 |
| --- | --- | --- | --- |
| `talking-head` | 真人或虚拟角色出镜口播、对口型特写 | 协同 `ugc-ad-replicate`：先用 `omnimux_audio_voices` + `omnimux_audio_submit` 合成统一母带配音，再按词级时间窗切片驱动对口型模型 | 保持同一角色参考图与唯一音色母带；不得逐句独立合成导致音色跳变 |
| `b-roll` | 产品展示、使用动作、情绪氛围空镜 | 先用 `video_reverse_prompt` 逆向动作与运镜提示词；若以参考视频驱动，先用 `video_process` 确认时长并按模型 `totalMaxDurationSec` 走 `video_trim` 后调 `omnimux_video_submit(operation: "video_multi_ref")` | 无声空镜中有出镜人物时，提示词必须写明禁止张嘴说话或口型变化（`forbidMouthMovement: true`） |
| `motion-code` | 数据增长图表、SaaS/App UI 交互演示、轻 3D 镜头 | 协同 `clip-motion-code` 编写受虚拟时钟驱动的离线 HTML/GSAP/Three.js 场景，通过 `clip_motion_clip` 渲染后导入时间轴 | 参数外置至 `params` 方便局部热更新；不得依赖网络或实时定时器 |
| `product-real` | 用户已提供的真实产品图、实拍视频或屏幕录制 | 直接通过 `assets_get` / `products_read_media` 或 `clip_edit(import_media)` 上轨并加关键帧推拉 | 严禁把已有高质量商品实拍硬重绘成 AI 失真商品图 |

不确定当前在架型号、能力或线路分组时，先调用 `omnimux_models_list` 核查真实可用模型，不凭记忆硬写已下架模型名。

## 2. 落盘计划与生前确认门控

1. 按 `schemas/video-replication-plan.schema.json` 写出 `<work_dir>/video-replication-plan.json`。
2. 运行零依赖预检门禁，有报错则直接按返回 `fix` 字段修正并重跑至退出码 `0`：
   ```bash
   node <skill_dir>/scripts/validate_video_replication_plan.mjs --plan <work_dir>/video-replication-plan.json
   ```
3. 一次性向用户呈现核心确认项（避免反复多轮打断）：
   - 分镜结构与改编文案摘要、目标语种与画幅；
   - 待送审的商品图、角色定妆图与视频参考片段列表；
   - 涉及 `omnimux_image_submit` / `omnimux_video_submit` / `omnimux_audio_submit` 的数量与预计消耗范围。
   未获明确授权前，不提交付费生成任务。

## 3. 工作流画布并发编排与关键帧抽检

- 多镜头存在上下游参考依赖（如「人物定妆图 -> 多镜分流生片」）或需要可视化批量重跑时，使用 `workflow_create`、`workflow_node_add`、`workflow_node_update`、`workflow_connect` 建立 DAG 拓扑，再调 `workflow_run` 并发执行并用 `workflow_snapshot` 追踪状态。
- 每个生成镜头落盘后，立即调用 `video_process`（`media_metadata` 与 `video_thumbnail_extract`）抽取首、中、尾帧：核对人物一致性、商品标签/结构、手部与文字是否畸变；单镜最多有上限修正重拍 2 次，仍存轻微瑕疵需在汇报中如实标注并转由 Clip 裁剪处理。
