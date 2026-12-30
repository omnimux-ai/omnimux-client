# 阶段 3A：AI 空镜与混合媒介资产编排

本参考覆盖并行生产中的两类任务：一是用于氛围渲染与概念小故事的 `ai-broll`；二是兼顾质感与精准控制的 `hybrid-code-ai`。

## 1. AI 空镜（`ai-broll`）分层选型与静音铁律

1. **实时目录选型（严禁写死厂商模型名）**：提交任何生成任务前，先调用 `omnimux_models_list` 读取当前工作区真实可用的视频/图像模型与渠道分组。
   - **高质感关键镜**：需要复杂运镜、光影细节或全片情绪记忆点时，从实时目录选用画质优先档。
   - **高性价比过渡镜**：纯氛围衬托、景深虚化空镜或一闪而过的概念插画，从实时目录选用成本优先档以控制预算。
2. **画布并发与报价预检**：镜头数量多且需留存依赖关系或重试版本时，使用 `workflow_list` / `workflow_create`、`workflow_node_add`、`workflow_connect` 建立并行拓扑。发起任何批量生成前，必须先跑 `workflow_run(dry_run: true)` 汇报估算开销，待用户确认后再执行。
3. **口播背景静音闭口铁律**：凡叠加在真人口播或旁白下方（`underVoiceover !== false`）的 `ai-broll`，提示词必须显式写入静音/闭口约束（例如「无口播，人物闭口不说话，无嘴型动作」或 `no talking, mouth closed, silent B-roll`），避免画面里的人物意外张嘴与主讲人声冲突。
4. **首尾帧抽检与重拍上限**：生成完成后用 `video_process`（`media_metadata`、`video_thumbnail_extract`）或 `clip_look_media` 抽查首中尾帧，核对畸变、多余水印与是否意外张嘴；单镜自动重拍上限 2 次，仍不理想时标注风险交由用户拍板。

## 2. AI 素材与代码精准编排（`hybrid-code-ai`）

当创意镜头同时要求「复杂有质感的角色/环境」和「严格的轨迹、分屏编排与事件顺序」（例如二维分屏倒下露出三维角色并伸手把其中角色移入另一房间）时，单靠视频模型极易翻车，单靠纯代码又缺乏质感。采用两段接力解决：

### 分工边界
- **AI 资产负责（`hybridSplit.aiAssetScope`）**：有质感的角色立绘/循环动作片段、富有材质感的道具与背景场景。
- **代码编排负责（`hybridSplit.codeControlScope`）**：分屏布局与切换时机、元素倒塌/缩放/位移的精确轨迹、遮挡层级（谁在前谁在后）、文字标注以及与口播时间戳的帧级对齐。

### 两种落地路径
1. **静图/抠图进 `clip_motion_clip`（适合精细轨迹与透视）**：
   - 调用 `omnimux_image_submit` 生成质感角色、道具或场景图；需要透明主体时调用 `video_matting` 或在资产准备阶段处理干净边界。
   - 在 `clip_motion_clip` 的 `assets[]` 挂载受管引用（`libraryAssetId`、`projectAssetId`、`canvasNodeId`、`productId`、`inspirationId` 或 `ref`，单镜头最多 8 项，单项 `<= 16 MiB`，总量 `<= 32 MiB`），在 HTML 中以 `/assets/<alias>` 读取，由确定性虚拟时钟 `window.__OMNIMUX_MOTION__` 驱动运动轨迹与遮挡层次。
   - 渲染完成后核对 `previewFrames`，再以 `import_media({ motionClipId, placeOnTimeline: true })` 上轨。
2. **多段 AI 视频进 `omnimux-clip` 多轨合成（适合带循环动作的复杂镜头）**：
   - 将 AI 生成的角色循环视频与背景视频分别导入独立轨道，配合 `set_transform`（`position` / `scale` / `crop` / `opacity` / `keyframes`）做精确分屏与入场出镜动画，必要时配合 `video_matting` 实现主体叠层穿插。
3. **视觉同源顺序**：先锁定 AI 资产的主色、质感与光影基调，再把同源色板写入代码动效 `params`，避免拼接时出现「两套皮肤」的割裂感。

## 3. 混合编排自检
- [ ] `ai-broll` 未用于承担真实产品外观/结构/实测佐证；
- [ ] 所有口播下方 `ai-broll` 均已写入闭口静音约束；
- [ ] 混合镜头明确写出 `aiAssetScope` 与 `codeControlScope`，且单镜挂载资产 `1` 至 `8` 项；
- [ ] 付费生片前已完成 `workflow_run(dry_run: true)` 报价并获得确认。
