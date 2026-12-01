# Spec: L2 代码动效片段渲染器与剪辑热替换 (Phase 3a, #522)

## 问题与目标

Phase 1 与 Phase 2 已开放 `omnimux-clip`（OpenReel v1）内核的声明式图形模板、一键包装、关键帧、文字动效以及词级字幕/节拍分析。为维持安全边界（`motion-expression-denied`）并保持上游 `src/client/openreel/` 零改动，OpenReel 禁止执行自定义 JS 表达式，导致以下三类动态内容无法仅靠声明式模板实现：
1. **动态数据可视化**：数值动画驱动的柱状图、折线图、仪表盘与对比指标卡；
2. **高保真 UI / SaaS 交互演示**：界面聚焦放大、列表滚动、弹窗触发与光标操作；
3. **轻 3D 与复杂矢量动画**：Three.js / WebGL 镜头或自定义 SVG 路径动效。

Phase 3a 的目标是在**不新增第二套编辑器、零改动 `src/client/openreel/`** 的前提下，为 `omnimux-clip` 交付受控 **L2 代码动效片段渲染器**：
- 在四层断网与回环端口隔离的无头 Chromium 沙箱中，以确定性虚拟时钟 `window.__OMNIMUX_MOTION__` 逐帧驱动 HTML / CSS / Canvas / GSAP / Three.js 场景；
- 截得 PNG 字节流后经管道直喂 FFmpeg（强制 `-protocol_whitelist file,pipe`）编码为标准 `H.264 / yuv420p` MP4，并经 FFprobe 验流；
- 产物以 SHA-256 写入 `clip-vault`，账本与可编辑场景源码落盘 `$DSH_HOME/omnimux/clip/motion/`，同时通过第 16 个工具 `clip_motion_clip` 与同源 HTTP `/omnimux-clip/api/motion-clips*` 暴露版本化渲染与查询能力；
- 扩展 `authorizeToolMedia` 支持 `motionClipId`，通过已有 `clip_edit(import_media / relink_media)` 完成原地无损热替换、版本漂移拦截与单步 Undo 回退，并附随按需加载 Skill `clip-motion-code`。

## 对标研究与取舍

1. **宿主归属取舍（内建 `omnimux-clip/src/motion/` vs 独立插件 `omnimux-motion` vs 挂载 `omnimux-video`）**：
   - `omnimux-clip` 处于 `preview` 档位且原生拥有 `clip-vault`、`relink_media` 授权链与内置依赖 `gsap` / `three`；`omnimux-video` 处于 `beta` 档且面向直接路径输入；独立新插件则会增加额外包许可/档位/发布预演摩擦并割裂 `clip-vault` GC 生命周期。因此选择在 `omnimux-clip/src/motion/` 内建并自包含实现，零改动上游 `openreel/` 与兄弟插件。
2. **标准 `H.264 / yuv420p` MP4 满屏分镜 vs VP9 Alpha 透明前景**：
   - 前景标题与标注继续优先走 Phase 1 原生矢量 `GraphicTemplate`；本阶段代码动效定位为标准 `H.264 / yuv420p` 独立分镜，规避跨平台 WebCodecs 对 VP9 Alpha 解码与合流的兼容风险。
3. **四层断网沙箱与无磁盘中间帧**：
   - 启动无头 Chromium 时显式绑定仅放行当前单次渲染 `capabilityToken` 路径的回环守卫代理（阻断宿主机其他回环端口、公网出站与 `CONNECT` 隧道），叠加 `--host-resolver-rules`、CDP `Fetch.enable` + `Target.setAutoAttach` 与 `CSP: connect-src 'none'`；逐帧截屏直喂 FFmpeg `stdin` 管道，消除零散 PNG 磁盘写入及异步清理竞态，并在缺乏 Chromium 或 FFmpeg 时 fail-closed 返回 `motion-chrome-missing` / `motion-ffmpeg-missing`。

## 假设

1. 当四层断网沙箱同时在回环代理、Chromium 解析规则、CDP `Fetch.enable` 与 HTTP CSP 层封禁外网及宿主机其他回环端口，且 `sceneValidator` 拦截外链与 `<base>` 时：恶意场景代码在真实 Chromium 下无法向任何外部地址或宿主机端口（如桌面/Dev 端口）发出任何请求，同时合法本地 `gsap` / `three` 与 `mediaResolver` 授权资产仍可正常加载。
2. 当注入 `window.__OMNIMUX_MOTION__` 虚拟时钟接管时间推进并经 `image2pipe` 直连 FFmpeg `-protocol_whitelist file,pipe` 编码为 `H.264 / yuv420p` MP4，再存入 `clip-vault` 并接线至 `authorizeToolMedia` 时：Agent 与 HTTP 调用方可通过 `motionClipId` 完成首次上轨、局部改稿重渲染与 `relink_media(allowVersionUpdate: true)` 原地热更新，且单步 Undo 可精确恢复旧版本。

## 证伪方式

1. 暂存（`git stash`）`src/motion/` 中的沙箱代理与静态检查逻辑、`service.js` 中的 `expectedVersion` 冲突检查以及 `authorizeToolMedia.js` 的 `motionClipId` 分支，仅保留新增回归测试运行：预期外链/跨端口穿透阻断、`409 motion-version-conflict`、`allowVersionUpdate: false` 漂移拦截与热替换断言全部失败。
2. 恢复完整实现并执行真实 Chromium + FFmpeg 集成渲染测试：在场景中故意植入向本机探针端口发起的 `fetch` 请求，验证探针端口收到 `0` 请求、首/中/末三帧像素真实演化、FFprobe 返回合法 `h264 / yuv420p / 60 frames`。
3. 在隔离工作树跑齐 `build:all`、单元测试、集成测试、全仓门禁与无改动 `openreel/` 检查，全部转绿后进入合并与隔离 Dev 验收。

## 验收标准

1. `AC-M3-01` **四层断网沙箱与场景校验**：`sceneValidator` 拦截尺寸/帧率/时长/总帧数/字节超限、原型污染、`http(s)/ws(s)/file/<base>`；`sandboxServer` 对伪造 token、路径穿越、`CONNECT`、公网与本机其他回环端口返回 `403` 并附严格 CSP。
2. `AC-M3-02` **确定性虚拟时钟**：`window.__OMNIMUX_MOTION__` 支持 `onFrame`、`bindGsap` 与原生 `document.getAnimations()` 同步步进，真实 Chrome 渲染结果在 `frame 0 / mid / end` 之间像素可辨，页面未捕获 JS 异常立即 fail-fast。
3. `AC-M3-03` **FFmpeg 管道编码与环境守卫**：所有 `-i` 输入显式附带 `-protocol_whitelist file,pipe`，输出标准 `H.264 / yuv420p` MP4 并经 FFprobe 校验证实；Host 侧零 `spawnSync`；缺失 Chromium 或 FFmpeg 时 fail-closed 返回 `motion-chrome-missing` / `motion-ffmpeg-missing`。
4. `AC-M3-04` **版本化持久账本与 GC 保护**：`clip_motion_clip` 支持 `render` / `list` / `get` / `delete` 与 `validateOnly`；更新已有 `motionClipId` 时强校验 `expectedVersion`（冲突抛 `409 motion-version-conflict`）；`clipVault.collectUnreferencedBlobs` 保护尚在账本中的 `clip-vault` blob 不被回收。
5. `AC-M3-05` **同源 HTTP 路由安全边界**：`/omnimux-clip/api/motion-clips*` 继承 `auth: 'required'` 与 `connection.requestRejection` 503 fail-closed 守卫，POST 请求强制 `512 KiB` 体上限（超限 413），静态 PNG 预览响应附带 `X-Content-Type-Options: nosniff`、`Content-Security-Policy: sandbox; default-src 'none'` 与 `Cross-Origin-Resource-Policy: same-origin`。
6. `AC-M3-06` **剪辑无损热替换**：`clip_edit(import_media)` 与 `clip_edit(relink_media)` 支持 `motionClipId`（与其余四类来源互斥），默认拒绝版本漂移（`media-version-mismatch`），传 `allowVersionUpdate: true` 完成原地更新并支持裁剪收敛与单步 Undo。
7. `AC-M3-07` **按需 Skill 与契约文档**：新增随包按需 Skill `clip-motion-code`（`disable-model-invocation: true`，不增加全局上下文预算），同步更新 `clip-recreate`、`dsh.manifest.json`、`plugin-agent-tools-inventory.md`、`clip-live-control.md` 与 `plugins.registry.json`。
8. `AC-M3-08` **全门禁与零侵入约束**：`src/client/openreel/` 零改动，`build:all`、全包测试、`test:motion:live`（真实 Chrome + FFmpeg）及全部静态/边界/许可门禁通过。

## 旧标准变更

因 Phase 3a 为 `omnimux-clip` 新增第 16 个注册工具 `clip_motion_clip` 与第 3 个随包按需技能 `clip-motion-code`，以下五项既有断言的预期工具数/技能数按新契约同步扩展，原有工具/技能的全部校验逻辑与安全守卫完整保留（未削弱），新增工具、断网沙箱与热替换行为由 `src/motion/*.test.js` 及 `clip-motion-relink.test.mjs` 独立覆盖：

- `plugins/plugins/omnimux-clip/src/tools.test.js` :: `registers the thirteen tool names including clip_templates and recipe tools`
- `plugins/plugins/omnimux-clip/src/tools.test.js` :: `registers tools, prompt and clipEditor seam`
- `plugins/plugins/omnimux-clip/src/tools.test.js` :: `registers the thirteen Clip tools and forwards the Cordis execution identity`
- `plugins/plugins/omnimux-clip/src/clip-skills.test.js` :: `loads clip-craft SKILL.md as core global model-invocable skill`
- `plugins/plugins/omnimux-clip/src/clip-skills.test.js` :: `registers via ctx.skills.registerProvider at BUNDLED_SKILL_RANK (600) and supports register() fallback`
