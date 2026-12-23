# Spec: 视频复刻运行时工具强化（Phase 2，#1141）

## 问题与范围

Phase 1（#1139 / #1140）已将换主体动作适配、原帧重绘与去字门禁、11 类制作方式路由、多镜生成单元解耦与模型方言 Prompt Lint 落入技能规范和零依赖预检脚本。实际复刻流水线仍缺少 4 项延后至 Phase 2 的本地运行时能力：

1. **多镜合批缺少像素硬切回切**：`video_split` 仅按人工给出的固定秒数切片，但视频模型单次多镜生成后的真实切点常偏移或夹带瞬态闪帧，直接按计划秒数硬切会把相邻镜头切串。
2. **缺少复刻重定时、接缝裁帧与本地静图推拉**：`video_trim` 不支持非首尾帧超 `1.35` 倍时长的 `1.0x` 自然裁切、尾帧接首帧接力接缝头尾裁帧、帧精确 `smooth` 混帧/运动曲线 `warp`（DTW）重定时，以及免视频模型调用的本地静图 Ken Burns 推拉。
3. **缺少原片与复刻片并排对比视频**：双帧静态截图难以检查动作节奏、口型同步和转场错位，缺少一键导出左右/上下对比 QA 视频的本地能力。
4. **`video_scene_detect` 误报与漏检明显**：现有 FFmpeg `select='gt(scene,TH)'` 近似检测器对等亮度纯色换色（扁平卡片/MG 切换）、固定机位跳剪、黑/白场淡入淡出和叠化支持较弱，且会把 1 至 2 帧闪光误判为新镜头。

**Phase 2 边界**：在现有 `omnimux-video` 插件的 `video_process` 工具内以**纯 Node.js + FFmpeg rawvideo 管道**新增 3 项子能力（`video_unit_split`、`video_retime`、`video_compare`）并升级 `video_scene_detect`（默认向后兼容，保留 `detector: "ffmpeg"` 回退）；不新增顶层 Agent 工具（注册工具总数与上下文预算基线保持受控），不引入 Python、OpenCV、NumPy 或任何新增 npm 运行时依赖，不将参考原片自动混入最终成片。同时顺手收敛 Phase 1 第二轮评审记录的 4 项非阻塞小点（英文 `image 1080p`/`4K`/`video 2x` 放行、动词前缀 `参考图片N` 识别及 `overlayAnchors` 合法 `kind` 正例测试）。

## 假设

1. 基于 `spawnFfmpegBuffer`（带 128 MiB 输出硬上限与 `-protocol_whitelist file,pipe`）和 `spawnFfmpegRawPipe`（单帧复用缓冲 O(1) 内存流式重排）搭建纯 JS `frame-analysis.js` 模块后，无需任何 Python 或原生视觉依赖即可在 macOS/Linux 上稳定执行等亮度纯色切点、跳剪、淡入淡出、叠化检测、1 至 2 帧闪光过滤、多镜像素切分 DP 归组与运动曲线 DTW 帧重排。
2. `video_unit_split` 使用确定性输出文件名 `shot-001.mp4`（不把调用方 `shot.id` 拼入路径），`video_retime` 在 `bookend: false` 且源片时长超目标 `1.35` 倍时以 `1.0x` 原速裁切，`video_compare` 在缺失 `drawtext` 时自动降级重试并标 `degraded: ['drawtext-missing']`，且全部 4 项能力在调用 `ffprobe`/`ffmpeg` 前先经 `resolveInputPath` 拦截非公网/非法协议输入。
3. 复用 `video_process` 挂载 3 项新子能力并更新技能映射与 `plugin-agent-tools-inventory.md` 后，不增加顶层工具数（保持 235 个），`omnimux-video` 工具定义总字符仍低于 Layer 5 基线 1.1 倍阈值（`7859 * 1.1 = 8644.9`）。

## 证伪方式

1. 运行 `frame-analysis.test.js`：验证合成 RGB 序列上硬切、等亮度纯色换色切点、1 帧白闪拒绝、黑场淡入淡出、线性叠化、跳剪、DP 归组、边缘毛刺裁剪与 DTW 曲线对齐全部命中预期；若等亮度换色漏检或 1 帧白闪误报即证伪算法假设。
2. 运行 `capabilities.test.js`、`capabilities-phase2.test.js` 与 `job-security.test.js`：验证参数校验、无损 JSON 序列化、向后兼容 `video_scene_detect`、SSRF/协议拦截（所有新输入字段含 `shots[].refImageUrl`、`imageUrl`、`refVideoUrl`、`originalUrl`、`remakeUrl` 均在 spawn 前拒绝）、`-protocol_whitelist file,pipe` 注入与 `maxStdoutBytes` 硬上限。
3. 在真实 FFmpeg 环境下运行 `ffmpeg-phase2.live.test.js`：实测自适应切点检测、不等长 3 镜 `video_unit_split` 切点精度与等比回退、`video_retime` 的 `smooth`/`trim`/`seamTrim`/`warp`/`still_motion` 以及 `video_compare` 的 `side_by_side`/`top_bottom` 产物尺寸和时长；任一实测失败或产物无效即证伪实现假设。
4. 依次通过 `corepack pnpm --dir plugins run build:all`、`corepack pnpm --dir plugins run verify:skills`、`corepack pnpm --dir plugins run verify:skill-kernel`、`corepack pnpm --dir plugins run verify:tools`、`corepack pnpm --dir plugins run test:agent-tools`、`corepack pnpm --dir plugins run test:agent-tools -- --budget`、`corepack pnpm --dir plugins run verify:plugin-load`、`node plugins/scripts/verify-decision-research.mjs . origin/main`、`node scripts/bundle-lock.mjs --check` 与 `node scripts/workspace-check.mjs --check`。

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：architecture、contract、workflow
- 决策边界：在 `omnimux-video` 现有 `video_process` 工具与安全边界内新增 `video_unit_split`、`video_retime`、`video_compare` 三项本地能力并升级 `video_scene_detect` 为纯 JS 自适应检测器，同步更新工具契约清单、技能卫生白名单、复刻技能文档及校验细节，零新增顶层工具与运行时依赖。

### 对标 1：JuneYaooo/rea-video

- 来源：https://github.com/JuneYaooo/rea-video
- 固定版本：80deb2b46c09242aa3bf20fcd2ba65beb84c0345
- 证据引用：https://github.com/JuneYaooo/rea-video/blob/80deb2b46c09242aa3bf20fcd2ba65beb84c0345/rea_video/unit_split.py 、https://github.com/JuneYaooo/rea-video/blob/80deb2b46c09242aa3bf20fcd2ba65beb84c0345/rea_video/remake.py 、https://github.com/JuneYaooo/rea-video/blob/80deb2b46c09242aa3bf20fcd2ba65beb84c0345/rea_video/shots.py
- 证据等级：source-read
- 许可证核验：Apache-2.0；仅借鉴像素切分、DP 片段归组、边缘毛刺剔除、运动曲线 DTW 重定时与自适应转场检测算法思路，全部源码均为 Node.js 与 FFmpeg 原创实现，未复制第三方代码
- 借鉴点：短边缩放后的 HSV 直方图 Bhattacharyya 距离与像素 MAD 融合切点、平坦帧改用 RGB 最大通道差捕捉等亮度换色、跳剪安静邻域与回退校验、1 至 2 帧闪光过滤、DP 顺序归组（时间中点 + 时长比 + 无色梯度布局向量）、边缘闪帧裁剪、`bookend: false` 超 `1.35x` 自然裁切、`12x8` 块级运动曲线边界限幅与 DTW 单调重排、并排对比视频缺失 `drawtext` 自动降级。
- 不采用及原因：不引入 Python/OpenCV/NumPy 子进程作为运行前置（违背新用户零 Python 环境基线）；不实现将原片作为占位画面混入成片 `remake.mp4` 的流程（违反本仓原片隔离红线）；不在输出文件名中拼接来自调用方 JSON 的 `shot.id`（改用确定性 `shot-001.mp4` 防路径穿越）。
- 反面样本或已知限制：`unit_split.py` 在单色低变化视频或模型未切镜时会找不到足够硬切，需显式支持 `fallback: "proportional" | "none"` 并在回退时标记 `degraded`；`remake.py` 的 DTW 在无明显运动曲线或超长片段上计算量剧增，因此需对 `n * m` 设 `2_500_000` 单元格上限并在无运动时安全回退 `smooth`；`shots.py` 全帧解码在超长视频上内存压力大，故本实现限制自适应分析最长时长 `maxAdaptiveDurationSeconds`（默认 300s）与最大帧数 `4500` 帧。

### 对标 2：OmniMux omnimux-video 运行时基线

- 来源：plugins/plugins/omnimux-video
- 固定版本：32360dca45b8a337cf170807f7e5d89e7e0287ee
- 证据引用：plugins/plugins/omnimux-video/src/engine/capabilities/scene.js 、plugins/plugins/omnimux-video/src/engine/capabilities/split.js 、plugins/plugins/omnimux-video/src/engine/capabilities/trim.js 、plugins/plugins/omnimux-video/src/engine/ffmpeg.js
- 证据等级：source-read
- 许可证核验：仓内自有源码（AGPL-3.0）
- 借鉴点：复用既有 `CAPABILITIES` 注册机制、`executeVideoProcess` 并发信号量/超时/取消/半成品清理编排、`resolveInputPath` SSRF 与 DNS IP 固定防护以及 `applyInputProtocolWhitelist` 的 `-protocol_whitelist file,pipe` 强制注入。
- 不采用及原因：仅保留既有 FFmpeg `select='gt(scene,TH)'` 与固定秒数 `video_split`，无法解决等亮度换色漏检、多镜生成切点偏移、非首尾帧强行快进、接力接缝劣化与缺少动态对比 QA 视频的问题。
- 反面样本或已知限制：既有 `runControlled` 将 stdout 强制转为 UTF-8 字符串，不能直接承载 rawvideo 二进制帧流；`video_scene_detect` 既有单测仅注入文本 stderr Mock，故升级必须保留无 `runFfmpegRaw` 或 `detector: "ffmpeg"` 时的旧路径兼容。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（基于现状最小改动：仅靠 video_split 与 ffmpeg scene 阈值配合 Clip 手调） | 零代码变更、零维护成本 | 多镜合批偏移、等亮度换色漏检、闪光误报、接缝裁帧与对比 QA 全靠人工试错 | 高动态或含闪光参考片会频繁产生废切点；1.2s 目标镜被 4s 生成片强行快进破坏观感 | 放弃 |
| 方案 B（引入 Python + OpenCV/NumPy 子进程复刻 rea-video 算法） | 直接使用现成矩阵运算库，数值代码更短 | 破坏新用户开箱即用基线，需管理 Python 版本、轮子体积、跨平台打包与子进程崩溃面 | 未安装 Python 或 wheel 源受限的桌面机器上全部新能力直接不可用 | 放弃 |
| 方案 C（在 omnimux-video 的 video_process 内以纯 Node.js + FFmpeg rawvideo 管道实现 3 项新能力并升级 video_scene_detect） | 复用既有 FFmpeg 依赖、SSRF/协议白名单与零新工具预算；O(1) 内存流式重排可控且跨平台一致 | 需自行维护纯 JS 直方图、梯度布局向量与自适应检测测试集，并受限于帧数/字节硬上限 | 超过 300s 或 4500 帧的超长视频自适应分析将回退 FFmpeg `scene` 路径并标 `degraded` | 采用 |

### 证伪条件与最小验证

- 推翻条件：在真实 FFmpeg 冒烟测试中任一新能力无法稳定产出合规可解码 MP4、自适应检测器无法区分等亮度纯色换色与 1 帧白闪，或在 `test:agent-tools -- --budget` 中超出 `omnimux-video` 字符预算上限。
- 最小实验：先跑 `frame-analysis.test.js`、`capabilities.test.js`、`job-security.test.js` 与 `ffmpeg.live.test.js` 验证算法、安全边界与真实 FFmpeg 产物；再跑 `verify:skills`、`verify:skill-kernel`、`verify:tools`、`test:agent-tools`（含 `--budget`）、`verify:plugin-load`、`verify-decision-research.mjs` 与 `workspace-check.mjs --check`。
- 原创与许可证声明：本任务新增与修改的 Node.js 引擎代码、能力模块、测试用例、契约文档与技能文本均为 OmniMux 原创编写，仅借鉴 Apache-2.0 项目的算法思路与工程分层，未复制第三方源码、文案或视觉资产。

## 涉及文件与验收清单

- `specs/video-replication-phase2.spec.md`（新增）
- `plugins/plugins/omnimux-video/src/engine/ffmpeg.js`
- `plugins/plugins/omnimux-video/src/engine/job.js`
- `plugins/plugins/omnimux-video/src/engine/frame-analysis.js`（新增）
- `plugins/plugins/omnimux-video/src/engine/capabilities/unit-split.js`（新增）
- `plugins/plugins/omnimux-video/src/engine/capabilities/retime.js`（新增）
- `plugins/plugins/omnimux-video/src/engine/capabilities/compare.js`（新增）
- `plugins/plugins/omnimux-video/src/engine/capabilities/scene.js`
- `plugins/plugins/omnimux-video/src/engine/capabilities/registry.js`
- `plugins/plugins/omnimux-video/src/index.js`
- `plugins/plugins/omnimux-video/README.md`
- `plugins/plugins/omnimux-video/src/engine/frame-analysis.test.js`（新增）
- `plugins/plugins/omnimux-video/src/engine/capabilities-phase2.test.js`（新增）
- `plugins/plugins/omnimux-video/src/engine/capabilities.test.js`
- `plugins/plugins/omnimux-video/src/engine/job-security.test.js`
- `plugins/plugins/omnimux-video/src/ffmpeg-phase2.live.test.js`（新增）
- `plugins/scripts/verify-skill-hygiene.mjs`
- `plugins/docs/contracts/plugin-agent-tools-inventory.md`
- `plugins/plugins/omnimux-market/catalog/skills/replicate-viral-video/SKILL.md`
- `plugins/plugins/omnimux-market/catalog/skills/replicate-viral-video/references/01-deconstruct-and-brief.md`
- `plugins/plugins/omnimux-market/catalog/skills/replicate-viral-video/references/02-route-and-asset-plan.md`
- `plugins/plugins/omnimux-market/catalog/skills/replicate-viral-video/references/03-clip-assembly-and-qa.md`
- `plugins/plugins/omnimux-market/catalog/skills/replicate-viral-video/scripts/validate_video_replication_plan.mjs`
- `plugins/plugins/omnimux-market/catalog/skills/ugc-ad-replicate/SKILL.md`
- `plugins/plugins/omnimux-clip/skills/clip-recreate/SKILL.md`
- `plugins/plugins/omnimux-market/catalog/kernel-checksums.json`
- `plugins/plugins/omnimux-market/src/tests/skill-plan-validators.test.ts`
- `bundle.lock.json`

## 旧标准变更

- `plugins/plugins/omnimux-video/src/engine/capabilities.test.js` :: `registry: exactly 12 slugs`
  - 原断言：校验 `SLUGS.length === 12` 及原 12 个能力 slug 列表。
  - 变更理由：Phase 2（#1141）在 `video_process` 能力注册表新增 `video_unit_split`、`video_retime`、`video_compare` 三个本地 FFmpeg 子能力，既有注册表精确数量断言必须同步更新。
  - 新期望证据：用例更名为 `registry: exactly 15 slugs`，断言 `SLUGS.length === 15` 且原 12 个 slug 全部保留并包含 3 个新增 slug，同时新增独立测试文件 `capabilities-phase2.test.js` 与 `ffmpeg-phase2.live.test.js` 覆盖新增能力。

## 回归验证

### compare drawtext 单引号与滤镜分隔符转义

- 输入范围：`video_compare` 的 `originalLabel` 与 `remakeLabel` 含单引号、冒号、分号、百分号与反斜杠等 FFmpeg filtergraph 元字符（夹具 `"a:b'c%d"`）。
- 性质：`escapeDrawtextText` 必须将单引号转义为 `'\\\''` 并配合 `:expansion=none`，避免破坏 `av_get_token` 单引号字面量解析或引发滤镜注入。
- 属性用例：`plugins/plugins/omnimux-video/src/engine/capabilities-phase2.test.js`
- 撤回后失败：在临时工作树仅将 `escapeDrawtextText` 的单引号替换改回 `\'` 后运行 `node --test plugins/plugins/omnimux-video/src/engine/capabilities-phase2.test.js`，退出码 1，`compare: validate, label sanitization, args, and drawtext-missing fallback` 触发 `AssertionError [ERR_ASSERTION]: The expression evaluated to a falsy value`（`actual: false, expected: true`）。
- 恢复后通过：恢复 `plugins/plugins/omnimux-video/src/engine/capabilities/compare.js` 后执行同一命令 `node --test plugins/plugins/omnimux-video/src/engine/capabilities-phase2.test.js`，退出码 0。

### 自适应场景检测解码前 128 MiB 预算上限

- 输入范围：`video_scene_detect` 默认 `detector: "auto"` 处理 9:16 竖屏长视频（夹具 `1080x1920`、`30fps`、`120s`，满足 `maxAdaptiveDurationSeconds: 300` 但估算 RGB24 原始帧超 128 MiB）。
- 性质：估算帧数超过 `maxBudgetFrames`（`DEFAULT_MAX_RAW_STDOUT_BYTES / frameBytes` 与 `DEFAULT_MAX_ADAPTIVE_FRAMES` 的较小值）时，必须在调用 `runFfmpegRaw` 前直接回退至 `detector: "ffmpeg"` 并标注 `degraded: ['adaptive-frame-budget-cap']`。
- 属性用例：`plugins/plugins/omnimux-video/src/engine/capabilities-phase2.test.js`
- 撤回后失败：在临时工作树仅将 `scene.js` 中 `if (estimatedFrames > maxBudgetFrames)` 改为 `if (false)` 后运行 `node --test plugins/plugins/omnimux-video/src/engine/capabilities-phase2.test.js`，退出码 1，用例触发 `Error: must not decode raw above 128 MiB budget`。
- 恢复后通过：恢复 `plugins/plugins/omnimux-video/src/engine/capabilities/scene.js` 后执行同一命令 `node --test plugins/plugins/omnimux-video/src/engine/capabilities-phase2.test.js`，退出码 0。

### detectFades 斜坡合并保留相邻硬切

- 输入范围：纯 JS 自适应切点检测输入帧序列，包含 `frame 12` 处的亮度突变硬切（220 跌至 100）紧接黑场淡出与新镜头（夹具 `cutBeforeFade`）。
- 性质：`detectFades` 向外扩展淡入淡出斜坡时仅吞并单帧亮度变化满足 `step > 2 && step <= 35` 的平滑单调渐变边界，不得吞并相邻硬切点。
- 属性用例：`plugins/plugins/omnimux-video/src/engine/frame-analysis.test.js`
- 撤回后失败：在临时工作树仅移除 `frame-analysis.js` 中两处 `step <= 35` 上界后运行 `node --test plugins/plugins/omnimux-video/src/engine/frame-analysis.test.js`，退出码 1，用例触发 `AssertionError [ERR_ASSERTION]: expected hard cut at 12 preserved, got [{"frame":19,"time":1.9,"kind":"fade","score":0.5}]`（`actual: false, expected: true`）。
- 恢复后通过：恢复 `plugins/plugins/omnimux-video/src/engine/frame-analysis.js` 后执行同一命令 `node --test plugins/plugins/omnimux-video/src/engine/frame-analysis.test.js`，退出码 0。
