# 阶段 4：三档制作路线、画布 DAG 编排与 60fps UI 动效

本阶段将通过预检的计划转化为可复用、可单镜重跑的 OmniMux 工作流画布与高质量画面资产，核心原则是「真实 UI 保真优先、最小代价试生、去 AI 味质感」。

## 1. 三档制作路线（`productionTier`）

| `productionTier` | 画面构成 | 核心工具链路 | 适用约束 |
| --- | --- | --- | --- |
| `faceless`（无露脸） | 真实 App 录屏、截图 + 60fps 参数化代码动效 + 简洁旁白或字幕 | `clip_motion_clip` + `clip_edit`（按需辅以 `omnimux_audio_submit`） | 制作成本最低、迭代最快，适合矩阵测钩子与功能演示 |
| `light-pov`（轻实拍） | 手持手机、桌面俯拍或过肩镜头 B-roll + 叠加真实界面层 | `workflow_*` DAG + `omnimux_image_submit` / `omnimux_video_submit` + `clip_edit` 真实 UI 合成 | 涉及无脸 AI 空镜时必须显式禁止张嘴说话与口播口型 |
| `talking`（口播出镜） | 创始人实拍或虚拟出镜人 + 统一母带配音 + 演示切镜 | 可按需 `omnimux_activate_tools` 启用 `influencer` 域 + `omnimux_audio_voices` / `omnimux_audio_submit` + `omnimux_speech_to_text`（词级 `verbose_json`）+ 分镜路由 `omnimux_video_submit` | 整条母带配音一次合成，严禁按单句拼凑导致音色跳变 |

## 2. 真实 UI 像素保真铁律（禁止 AI 瞎画界面）

1. 任何展示高密度 App 文字、导航栏、数字报表或付费墙条款的镜头（`showsDenseAppUi: true`），`uiFidelity` 只能取以下三值之一：
   - `real-screen-recording`：直接裁剪真实设备录屏；
   - `real-screenshot-overlay`：将真实高清 PNG 截图置入手机边框或前景叠加层；
   - `motion-code-ui`：用 `clip_motion_clip` 渲染离线 HTML/GSAP/Three.js 动效，并通过 `assets` 参数以 `/assets/<alias>` 嵌入真实截图。
2. **硬禁止**：`showsDenseAppUi: true` 严禁设为 `ai-generated-ui`。图生视频模型只适合生成手部环境、光影氛围、痛点场景等非文本画面；界面内容本身必须保持真实像素。
3. **禁止视频模型烧录字幕**：`videoPrompt` 不得要求模型生成内嵌文字或字幕（如 `burn subtitles`、`render text on screen`），所有动态字幕与角标统一留到 Clip 时间轴挂载。

## 3. 使用 `clip_motion_clip` 制作高质感 60fps UI 动效

当单纯静态截图缺乏视觉节奏时，协同 `clip-motion-code` 规范编写单镜头 HTML/GSAP/Three.js 场景（2 至 15 秒）：

- **适合做的镜头**：真实截图上的平滑放大推镜（Focus Zoom）、点击涟漪与触控轨迹高亮、等宽数字滚动计数（`font-variant-numeric: tabular-nums`）、对比指标卡动态展开、3D 手机外壳轻度倾斜转场。
- **反 AI 味视觉底线**：
  - 严禁默认紫蓝装饰渐变背景、卡片套卡片、炫彩霓虹玻璃堆砌；
  - 从 App 本身真实配色与字体气质派生 `params`，并把标题、数字、主色全部外置至 `window.__OMNIMUX_MOTION__.params` 以便后续单改参数热替换；
  - 禁止依赖 `setInterval` 或墙钟计时，严格通过 `window.__OMNIMUX_MOTION__` 确定性步进；
  - 严禁任何外部 CDN 字体、脚本或图片 URL，真实截图通过 `assets: [{ alias, libraryAssetId }]` 注入并在页面引用 `/assets/<alias>`。
- **先预检再渲染**：先调 `clip_motion_clip`（`action: "render", validateOnly: true`）验证语法与本机 Chromium/FFmpeg 环境；正式渲染返回 `motionClipId` 后先检查 `previewFrames`，再进 `clip_edit` 通过 `import_media` 入轨。

## 4. 无限画布 DAG 编排与成本闸门

需要生成多张起始帧、多条钩子视频或统一管理变体时，优先使用画布编排而非散乱调用：

1. 调用 `workflow_list` 检查当前项目是否已有同名画布；没有则调 `workflow_create` 新建并记录工作区 ID。
2. 用 `canvas_write_table_node` 在左侧落盘分镜与钩子矩阵控制表（`.htable`），并用 `canvas_get_table_node` 校验表结构与每镜时长。
3. 通过 `workflow_node_add`、`workflow_node_update` 与 `workflow_connect`（需调整连线时用 `workflow_disconnect`）搭好清晰拓扑：
   - 第 1 列：真实截图/录屏资产节点与锚定帧导入；
   - 第 2 列：核心演示节点（`coreDemoShots[]`，只建一份）；
   - 第 3 列：3 至 5 个可替换开场钩子节点（`hooks[]`）；
   - 第 4 列：配音母带与辅助 B-roll 节点。
4. **报价确认与最小试生**：
   - 先调 `omnimux_models_list` 与 `workflow_snapshot` 确认当前真实可用模型、参考槽位与渠道组；
   - 必须先执行 `workflow_run`（传 `dry_run: true` 与 `max_points` 预算上限），将估算消耗呈报用户确认；
   - 获批后**先试生「核心演示 + 1 号钩子」**，遇脸崩、手部畸变或画面撕裂只单节点局部重跑（**每镜最多 2 次**），确认质感通过后再批量运行 2 至 5 号钩子；必要时通过 `workflow_execution_control` 暂停或取消。
