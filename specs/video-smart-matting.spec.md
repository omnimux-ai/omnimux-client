# 视频节点本地智能抠像（`smart-matting` / `video_matting`）

关联工单：#1383

## 假设

1. 无限画布视频节点新增「智能抠像」工具后，用户无需跳出画布进入剪辑台或依赖付费云端接口，即可通过本地计算引擎完成视频主体抠像。
2. 抠像引擎拆分为两条零云端成本路径：
   - **人像抠像（`portrait`）**：通过 `omnimux-video` 复用既有 `python-runtime.js`（用户配置解释器 → 本机已装依赖 Python → `uv` 托管 Python）运行 Apache-2.0 协议的 `Xenova/modnet` ONNX 模型生成灰度遮罩，并附加质心对齐的时序防抖，再交由宿主 FFmpeg 对原始视频帧做合成，避免 OpenCV 二次有损编码压低画质。
   - **绿幕抠像（`chroma`）**：纯 FFmpeg `chromakey` + 按主色相自动判定的 `despill`（去溢色），零 Python / `uv` 依赖。
3. 支持 5 种输出背景：`transparent`（WebM VP9 `yuva420p` + Opus 音轨）、`green`、`color`、`blur`、`mask`（MP4 H.264 `yuv420p` + AAC 音轨）。源视频无音轨时自动跳过音轨编码。
4. 每次执行遵循既定派生任务契约：源节点保持不变，在下游新建独立导入视频节点并建立视觉血缘连线；失败或中断支持在下游节点原位重试；工作流 Host 路由全程使用异步 `node:fs/promises` 与无符号链接路径收敛校验。

## 证伪方式

1. 若本地 `ffmpeg` 缺少 `chromakey`、`despill`、`alphamerge`、`maskedmerge`、`gblur`、`libvpx-vp9` 或 `libopus`，或真实 FFmpeg 烟雾测试产出的透明 WebM 不包含 `yuva420p` 像素格式或不可解码，则该输出方案被证伪。
2. 若 `chroma` 模式触发 Python 或 `uv` 探测，则零 Python 依赖假设被证伪。
3. 若 `Xenova/modnet` 模型下载校验 SHA-256 不匹配、未使用 `https` 重定向守卫，或推理脚本与 `preprocessor_config.json`（`shortest_edge: 512`、`divisibility: 32`、`mean/std: 0.5`）不一致，则模型管线被证伪。
4. 若 `video-matting` HTTP 路由接受跨来源请求、符号链接逃逸、非法十六进制颜色或同步阻塞主线程文件系统调用，则安全与运行时边界被证伪。
5. 若工作树浏览器实测在亮暗双主题、`390px` 窄屏存在裁切/重叠/透底，或提交绿幕抠像后下游节点无法渲染播放，则 UI 与端到端路径被证伪。

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：architecture
- 决策边界：在 `omnimux-video` 中新增 `video_matting` 能力与同名工具，在 `omnimux-workflow` 中新增视频节点「智能抠像」模态弹窗、异步 HTTP 路由与下游派生链路；严禁引入 (A)GPL 第三方模型或代码，严禁跨插件直接导入内部模块，严禁云端付费依赖。

### 对标 1：OpenReel / `omnimux-clip` 本地抠像模块

- 来源：本仓 `plugins/plugins/omnimux-clip/src/client/openreel/`
- 固定版本：基线 commit `6819e3729`（2026-12-28）
- 证据引用：`core/ai/background-removal-engine.ts`、`core/ai/temporal-person-mask.ts`（`stabilizePersonMask`）、`web/components/editor/inspector/UltraKeyControls.tsx`
- 证据等级：source-read
- 许可证核验：MIT；未复制外部代码，仅借鉴质心防抖算法思路与 5 类背景输出/色度键参数分组设计
- 借鉴点：采用前景质心位移对齐（阈值 18% 防止切镜拖影）与轻度边缘阻尼（`|diff| <= 0.04`）抑制帧间闪烁，并统一 `transparent` / `green` / `color` / `blur` / `mask` 五种背景输出语义
- 不采用及原因：不直接跨插件导入 `omnimux-clip` 内部模块（违反插件解耦红线）；不采用其浏览器 Worker 动态加载 `unpkg` / `storage.googleapis.com` MediaPipe CDN 权重方案（离线/弱网不稳定且无法直接由 FFmpeg 产出高画质透明 WebM 资产）
- 反面样本或已知限制：浏览器端逐帧分割在无硬件加速或后台标签页容易超时降质

### 对标 2：ZHKKKe/MODNet (`Xenova/modnet` ONNX)

- 来源：`https://huggingface.co/Xenova/modnet`（镜像 `hf-mirror.com`）
- 固定版本：2026-12-28 核查 `main/onnx/` 与 `preprocessor_config.json`
- 证据引用：`onnx/model_quantized.onnx`（6,632,188 B，SHA-256 `92e49898c3e05a6d7a944fc67a8cb87c4aad754ffb6ebd949528c7d1105fee3a`）、`onnx/model.onnx`（25,888,640 B，SHA-256 `07c308cf0fc7e6e8b2065a12ed7fc07e1de8febb7dc7839d7b7f15dd66584df9`）、`preprocessor_config.json`（`size_divisibility: 32`、`image_mean/std: [0.5, 0.5, 0.5]`、`shortest_edge: 512`；本仓预设在此基础上对长边封顶以控内存/耗时：`fast` 为 `short_edge: 384, max_edge: 512`，`quality` 为 `short_edge: 512, max_edge: 768`）
- 证据等级：official-doc
- 许可证核验：Apache-2.0，符合本仓无第三方 (A)GPL 与可商用约束
- 借鉴点：模型体量小（量化版约 6.3 MB），按需惰性下载并强制校验固定 SHA-256 与 HTTPS 重定向，复用 `omnimux-video` 既有 `python-runtime.js` 自动发现链
- 不采用及原因：放弃 `RobustVideoMatting`（GPL-3.0 违反仓库许可证边界）与 `RMBG-1.4`（非商用协议）；不由 Python/OpenCV 直接导出最终合成视频，改为 Python 仅产灰度遮罩、宿主 FFmpeg 合成原画面像素与音轨
- 反面样本或已知限制：MODNet 偏人像/人物前景，对无人物纯物体场景精度有限，且首次使用需联网拉取模型权重；界面须明示该范围并同时提供无权重纯 FFmpeg 绿幕抠像

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A：仅在画布中跳转到剪辑台 `BackgroundRemovalSection` | 改动最小 | 强耦合剪辑台、依赖浏览器 CDN 权重、打断画布节点工作流且无法直接生成下游透明视频节点 | 弱网无法拉取 CDN 或用户仅想在画布串联节点时失效 | 放弃 |
| 方案 B：在 `omnimux-video` 新增 `video_matting`（MODNet ONNX + FFmpeg 绿幕/合成），画布挂载 `VideoMattingModal` | 零云端成本、双引擎覆盖人像与绿幕、复用既有深度图与去字幕架构、产出独立下游视频节点 | 首次运行人像模式需拉取 6.3 MB / 24.7 MB 模型并依赖本地 Python 或 `uv` | 无人物复杂物品抠像效果弱于专用大模型；极老浏览器解码 VP9 alpha 有限 | 采用 |

### 证伪条件与最小验证

- 推翻条件：本地 FFmpeg 合成透明 WebM 失败或缺少 `yuva420p`；或 `chroma` 模式误触发 Python 探测；或 MODNet SHA-256 / 预处理与官方配置不符。
- 最小验证：`matting.test.js` 全套单测 + 真实 FFmpeg 绿幕合成 `.webm`/`mp4` 烟雾测试 + `python3 -m py_compile` + `videoMatting.test.mjs` 路由/安全/异步测试 + 工作树真实浏览器亮/暗/390px 与端到端节点渲染验收。

## 旧标准变更

- `plugins/plugins/omnimux-video/src/engine/capabilities.test.js` :: `registry: exactly 22 slugs`
  - 原断言：校验 `SLUGS.length === 22`。
  - 必须改的理由：新增本地人像与绿幕智能抠像子能力 `video_matting`，能力注册表总数按真实实现增至 23。
  - 新期望证据：重命名为 `registry: exactly 23 slugs`，断言 `SLUGS.length === 23` 且包含 `'video_matting'`（另有 `matting.test.js` 覆盖参数校验、零 Python 依赖绿幕模式与真实 FFmpeg WebM/MP4 烟雾测试）。

- `plugins/plugins/omnimux-workflow/src/canvas/editor/utils/toolbarDerivedTaskContract.test.mjs` :: `TOOLBAR_DERIVED_ACTION_REGISTRY: 覆盖全部 16 个工具栏派生操作并满足统一契约`
  - 原断言：校验 `TOOLBAR_DERIVED_ACTION_REGISTRY.length === 18` 与 `ids.size === 18`。
  - 必须改的理由：视频节点工具栏新增派生操作 `smart-matting`（`origin: 'video_matting'`），派生操作总数按真实实现增至 19。
  - 新期望证据：重命名为 `TOOLBAR_DERIVED_ACTION_REGISTRY: 覆盖全部 19 个工具栏派生操作并满足统一契约`，断言长度与唯一 ID 数均为 19 且 `origins` 与 `DERIVED_TASK_ORIGINS` 完全一致。

## 回归验证

### 数值参数隐式类型强转绕过

- 输入范围：`video_matting` 的 `maxEdge`、`fps`、`startSeconds`、`durationSeconds` 等数值字段，覆盖布尔值、空字符串、纯空白字符串、非有限值及正常边界值。
- 性质：非严格数值输入必须被 `parseStrictNumber` 拒绝并抛出 `video-invalid-input`，不得通过 `Number("") === 0` 或 `Number(true) === 1` 静默放行。
- 属性用例：`plugins/plugins/omnimux-video/src/engine/capabilities/matting.test.js`
- 撤回后失败：在本地隔离运行中临时将 `matting.js` 的 `parseStrictNumber` 布尔/空串守卫置为 `if (false)` 后执行 `node --test plugins/plugins/omnimux-video/src/engine/capabilities/matting.test.js`，用例 `video_matting validate accepts valid portrait/chroma inputs and rejects invalid bounds` 触发 `AssertionError [ERR_ASSERTION]: Missing expected exception.`，退出码为 1。
- 恢复后通过：恢复 `parseStrictNumber` 守卫后同一命令 8/8 全部通过，退出码为 0。

### 上游异常原始明细泄露至 HTTP 响应

- 输入范围：`mapVideoMattingExecutionError` 接收含内部路径或主机文本的上游错误对象（如 `video-matting-deps-missing` 与未知错误）。
- 性质：HTTP 响应 `upstream` 仅允许返回受控 `{ code }`，严禁包含 `detail` 或原始 `error.message` 文本。
- 属性用例：`plugins/plugins/omnimux-workflow/src/workflow/videoMatting/videoMatting.test.mjs`
- 撤回后失败：在本地隔离运行中临时在 `service.ts` 的 `mapVideoMattingExecutionError` 中将 `detail: error.message` 挂回 `upstream` 后执行 `node --test plugins/plugins/omnimux-workflow/src/workflow/videoMatting/videoMatting.test.mjs`，用例 `mapVideoMattingExecutionError maps upstream codes safely without leaking raw details` 断言 `'detail' in (deps.upstream ?? {})` 为 `false` 失败（实际为 `true`），退出码为 1。
- 恢复后通过：恢复脱敏映射后同一命令 4/4 全部通过，退出码为 0。
