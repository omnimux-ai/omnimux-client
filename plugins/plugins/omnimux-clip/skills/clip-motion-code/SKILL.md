---
name: clip-motion-code
description: "OmniMux L2 代码动效片段创作与剪辑热替换编排层。用于需要动态数据可视化图表、高保真 UI/SaaS 交互演示、Three.js/WebGL 轻 3D 镜头时，编写受限单镜头 HTML/GSAP/Three.js 场景，通过 clip_motion_clip 在断网沙箱渲染为标准 MP4，并用 clip_edit 原地导入与版本化热替换。"
disable-model-invocation: true
---

# Clip Motion Code — L2 代码动效片段创作规范

本 Skill 仅用于**声明式图形模板无法胜任**的单镜头代码动效（2 至 15 秒满屏分镜）。常规标题卡、标注条、露脸框、下三分之一与逐词字幕优先使用 `clip_templates` 与 `clip_edit` 原生模板（天然透明叠加且可直接在右侧时间轴拖拽文字与配色）。

## 双通道与原生模板决策门（AI 生成 vs 代码动效 vs 模板叠层）

动手编写动效代码前，先按五条顺序判据确认本镜头确实该走 `clip_motion_clip`，不要用重型代码渲染做轻叠层，也不要硬造真人实景：

1. **画面主角**：软件界面、数据图表、精准文字排版、几何图形与 Logo 演绎 → 代码动效；真人、实物材质、自然光影与情绪氛围 → 退回 AI 生成通道；人/物与屏/数据并重 → 混合接力。
2. **像素与文字精度**：必须分毫不差还原界面或逐字准确显示数字 → 代码动效；只求氛围与质感 → AI 生成。
3. **真实素材与运行时核验（一票否决）**：手头须有真实截图/录屏或核验数据，**且**先调 `clip_motion_clip`（`action: "render", validateOnly: true`）确认本机 Chromium 与 FFmpeg 就绪。无真实界面或缺失环境时**代码动效不成立**，诚实说明原因并退回 AI 生成或静态实拍素材叠加（严禁黑屏或静图冒充）。
4. **逐帧卡点与高频改版**：帧级同步入场、精准变速停顿、后续高频改数字/多语热替换 → 代码动效；有机运动与随机呼吸感 → AI 生成。
5. **时长与场景**：15 至 90 秒官网首屏、功能演示、数据汇报、大屏循环与信息流卡片 → 代码动效主场；超 3 分钟长片以 AI 生成为主，代码动效只做关键数据或头尾段。

- **三节点与原生叠层边界**：立项（节点 A）只报一句倾向；素材核验后（节点 B）正式锁门；中途若用户反馈「字老变形」「界面不准」「要换真人」「想降改版成本」（节点 C）立即重判并说明返工范围。已明确指定、纯剧情/纪实单通道或已过节点 B 且无异议时不反复打扰。常规实拍画面上方的透明标题、标注条、露脸框、下三分之一与逐词字幕优先走 **`clip_templates` + `clip_edit`**（天然透明无损叠加）；首版 `clip_motion_clip` 固定输出标准不透明 `H.264 / yuv420p` MP4（2 至 15 秒满屏分镜）。

### 混合接力视觉同源规则
当成片采用「AI 生成段（真人/实物/氛围）+ 代码动效段（界面/数据/排版）」混合接力时：
- **先对齐生成基调，再渲染代码段**：先读生成段已锁定的品牌主色、辅色、字重气质与情绪基调，再将同源配色与文案数值写入 `params`，避免两套皮肤硬拼。
- **同一时间线与节拍收口**：用 `clip_analyze`（`mode: "beats"`）提取真实节拍点统一卡点，经 `clip_edit` 装配进同一工程，并通过 `clip_diagnostics`（0 error）与 `clip_snapshot` 验收风格衔接与文字清晰度。

## 场景编写铁律（确定性虚拟时钟）

1. **禁止依赖墙钟推进动画**：不要用 `setInterval` 或基于 `Date.now()` 的真实流逝时长；时间进度严格由运行时注入的 `window.__OMNIMUX_MOTION__` 步进：
   - **纯 JS / Canvas / WebGL 回调**：`window.__OMNIMUX_MOTION__.onFrame((timeSec, { frame, totalFrames, progress, params }) => { ... })`
   - **GSAP 时间轴**：引入本地库 `<script src="/libs/gsap.min.js"></script>`，创建 `const tl = gsap.timeline()` 后调用 `window.__OMNIMUX_MOTION__.bindGsap(tl)`
   - **Three.js 3D**：传 `webgl: true`，使用 `<script type="module">import * as THREE from 'three'; ...` 并在 `onFrame` 里更新场景后显式 `renderer.render(scene, camera)`
2. **参数外置至 `params`**：文案标题、关键数值（如百分比、价格）、品牌主色与强调色务必从 `window.__OMNIMUX_MOTION__.params` 读取并提供默认值。后续改稿仅更新 `params` 与 `expectedVersion` 重渲染，无需重写 HTML。
3. **严格离线自包含**：
   - 严禁任何 `http://`、`https://`、`ws://`、`file://` 外链、CDN 字体、第三方图表外链或 `<base>` 标签。
   - 如需加载资产库图片或工程素材，通过工具 `assets` 参数以 `{ alias, libraryAssetId }` 或 `{ alias, projectAssetId, workspaceId }` 传入，在 HTML 中引用相对路径 `/assets/<alias>`。
4. **先预检再渲染**：复杂场景先调 `clip_motion_clip`（`action: "render", validateOnly: true`）校验语法、配额与本机 Chromium / FFmpeg 运行时就绪状态，通过后正式渲染。

## 上轨与无损热替换闭环

1. **首次入轨**：`clip_motion_clip(action: "render", ...)` 返回 `motionClipId` 与预览帧地址。先核对 `previewFrames` 确认为期望动画演进后再调用 `clip_edit`，通过 `import_media({ motionClipId, placeOnTimeline: true, trackId })` 装入 OpenReel 时间轴（存入内容寻址 clip-vault，零暴露本机路径）。
2. **局部改稿热替换**：收到「把第 2 根柱子从 32% 改成 48%」或「换深蓝配色」等反馈时：
   - 调用 `clip_motion_clip(action: "render", motionClipId, expectedVersion, params: { ... })` 生成新版本；
   - 在已打开工程上调用 `clip_edit(operations: [{ type: "relink_media", mediaId, source: { motionClipId }, allowVersionUpdate: true }])` 原地替换。时间轴上的配音、字幕、转场与相邻镜头均不受影响，且整步纳入单次 Undo 栈。
3. **版本冲突处理**：遇到 `motion-version-conflict` 时先调 `clip_motion_clip(action: "get", motionClipId)` 获取最新 `version` 再合入改动，禁止盲目覆盖。
4. **缺少环境时诚实报错**：遇到 `motion-chrome-missing` 或 `motion-ffmpeg-missing` 时如实向用户说明需安装本机 Chrome/Chromium 与 FFmpeg，禁止用黑屏或静图占位冒充动效视频。
