---
name: clip-motion-code
description: "OmniMux L2 代码动效片段创作与剪辑热替换编排层。用于需要动态数据可视化图表、高保真 UI/SaaS 交互演示、Three.js/WebGL 轻 3D 镜头时，编写受限单镜头 HTML/GSAP/Three.js 场景，通过 clip_motion_clip 在断网沙箱渲染为标准 MP4，并用 clip_edit 原地导入与版本化热替换。"
disable-model-invocation: true
---

# Clip Motion Code — L2 代码动效片段创作规范

本 Skill 仅用于**声明式图形模板无法胜任**的单镜头代码动效（2 至 15 秒满屏分镜）。常规标题卡、标注条、露脸框、下三分之一与逐词字幕优先使用 `clip_templates` 与 `clip_edit` 原生模板（天然透明叠加且可直接在右侧时间轴拖拽文字与配色）。

## 何时使用 vs 何时不该用

- **适用（走 `clip_motion_clip`）**：动态增长柱状图/折线图、仪表盘/对比指标卡、高保真界面滚动与光标交互演示、Three.js / WebGL 轻 3D 镜头。
- **不适用（走原生 `clip_templates` + `clip_edit`）**：实拍画面上方叠放标题/贴纸/下三分之一/进度条（原生矢量无损叠加）。首版 `clip_motion_clip` 固定输出标准不透明 `H.264 / yuv420p` MP4。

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
