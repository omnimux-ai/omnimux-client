# 统一画布工具栏派生节点创建与任务卡片状态契约

关联工单：#1248

## 假设

画布 7 个派生下游节点的工具栏操作（文本「提取素材」、音频「语音识别」、视频「提取音频」「深度视频」「内容拆解」「分镜表」「片段截图」）目前存在 4 套不一致的交互行为：部分把进行中/失败状态挤在按钮文案或禁用态上，部分覆盖源节点播放器，部分在重复点击时复用旧下游表格，部分缺少刷新自愈与音频失败重试按钮。统一收敛为「按钮只做纯触发器 + 每次点击新建独立下游任务卡 + 无参立即执行 / 有参待配置后提交 + 卡片内就地重试 + 统一活跃登记与刷新自愈 + 跨工作区隔离」后，用户在任何节点工具栏执行任意操作都会获得一致、可并发、可重试且不会污染源节点的交互体验。

## 证伪方式

1. 构造自动化契约与纯函数单测覆盖全部 7 个工具栏操作：连续点击同一按钮两次必须生成 2 个不同 `id` 的下游节点且互不重叠、源节点 `executionStatus`/`status`/`executionError` 保持不变、按钮配置不含 `disabled` 或进行中标签。
2. 后端 `videoDeconstruct` / `videoStoryboard` 传入各自 `targetNodeId` 时必须分别写入对应表格节点，若仍匹配旧的 `origin + sourceVideoNodeId` 覆盖前一张表则直接失败。
3. 模拟轮播展开结算时，若删除了同源其它提取节点则直接失败。
4. 模拟刷新自愈时，若任一派生来源停留在 `running`/`generating` 且无活跃登记却未收敛为可重试错误态，则直接失败。
5. 模拟音频提取失败卡片渲染时，若缺少重试按钮则直接失败。
6. 在真实浏览器中验证暗色、亮色与 390px 窄屏下的高保真演示与构建产物交互。

## 开源对标与方案决策

- 决策级别：L2-Light
- 决策类型：ux-paradigm
- 决策边界：统一 `plugins/plugins/omnimux-workflow` 内全部 7 个节点工具栏派生操作的客户端规划、活跃登记、卡片状态展示、失败重试与服务端 `targetNodeId` 多表隔离；不改动普通生成节点 `ConfigPanel` 协议、不引入新运行时依赖、不改变公开工具签名。

### 对标 1：仓内基准实现（视频节点片段截图）

- 来源：`plugins/plugins/omnimux-workflow/src/canvas/editor/utils/planVideoFrameCaptureDownstream.ts` 与 `plugins/plugins/omnimux-workflow/src/canvas/editor/utils/frameCaptureActivity.ts`
- 固定版本：`de9bee9cf6bc40ce8c9845f7e906f6b2f2c6a2e2`
- 证据引用：`plugins/plugins/omnimux-workflow/src/canvas/editor/utils/planVideoFrameCaptureDownstream.ts`（每次新建独立 `origin === 'video_frame_capture'` 节点、源视频右侧无重叠纵向堆叠、支持父分组扩展与进度文案）及 `frameCaptureActivity.ts`（跨组件活跃登记与失联自愈）
- 证据等级：`source-read`
- 借鉴点：复用「点击即建新节点 + 非重叠空位计算 + 独立活跃登记 + 失联收敛可重试错误 + 源节点零侵入」这一完整模式作为 7 个工具栏操作的统一基准。
- 不采用及原因：原实现仅服务 `video_frame_capture` 单一来源且坐标计算内联在文件内，若直接复制 6 份会导致空位冲突规则与自愈逻辑漂移，故抽离共享 `derivedTaskActivity.ts` 与 `toolbarDerivedTaskContract.ts`。
- 反面样本或已知限制：片段截图本身无参数配置阶段；未来新增带参数的工具栏工具需额外的 `configure-before-run` 执行模式约定。

### 对标 2：glanderness/BeefTV

- 来源：`glanderness/BeefTV`
- 固定版本：`e13263c948fbbada3724442fc2c9ee6aaea6cfa2`
- 证据引用：`https://github.com/glanderness/BeefTV/blob/e13263c948fbbada3724442fc2c9ee6aaea6cfa2/AGENTS.md`（参考 `docs/benchmarks.yaml` 固定基准：页面、请求与错误处理分层隔离，避免重复抽象）
- 证据等级：`source-read`
- 许可证核验：MIT License（仅借鉴分层与错误边界组织原则，未复制代码或视觉资产）
- 借鉴点：将工具栏 UI 触发、下游节点规划纯函数、活跃状态登记和 API 结算隔离在不同层，确保失败归因与重试只作用于所属下游卡片。
- 不采用及原因：不引入外部状态管理或任务队列框架，保持与本仓既有 `useCanvasStore`、`applyCanvasInputMutation`、`GenerationStateContainer` 完全同源。
- 反面样本或已知限制：外部项目不直接覆盖 React Flow 画布上的多分组包围盒与 `targetNodeId` 双写隔离问题，需结合本仓画布契约处理。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（基于现状最小改动：只改文本提取素材按钮） | 改动面最小，快速解决用户截图中的单个痛点 | 其余 6 个工具栏操作仍各自为战；语音识别仍遮盖源播放器；拆解表与分镜表重复点击覆盖旧表；音频失败卡仍无重试按钮 | 用户切到音频或视频工具栏立刻复现同类不一致与重试缺失 | 放弃 |
| 方案 B（推荐：统一 7 个工具栏派生契约 + 每次点击新建节点 + 后端 targetNodeId 隔离 + 统一自愈） | 全部 7 个工具栏操作交互完全一致，同时预留 `configure-before-run` 模式；彻底修复音频重试缺失、轮播误删兄弟节点与多表互相覆盖 | 涉及 6 个规划器、2 个后端服务与关联旧单测契约更新 | 若后端在传了 `targetNodeId` 时仍按 `origin + sourceVideoNodeId` 匹配旧表，会导致并发多表相互覆盖（本方案已同步收口） | 采用 |

### 证伪条件与最小验证

- 推翻条件：若在真实画布中出现任何工具栏派生操作点击后未立即新建节点、修改了源节点状态、按钮变为禁用/进行中、并发新建互相覆盖、或刷新后长期停留在加载态无法重试，即说明当前实现未达标。
- 最小实验：先通过高保真 HTML 演示核对暗/亮/窄屏交互与文案，再以单测 + 源码契约测试 + 后端隔离测试覆盖全部 7 个来源和并发场景。
- 原创与许可证声明：本方案及代码均为本仓原创实现，复用仓内既有组件与语义 Token，未复制第三方代码或视觉资产。

## 旧标准变更

以下既有测试文件中针对旧交互（按钮显示进行中文案/禁用、重复点击工具栏复用旧下游节点、普通音频隐藏重试连带影响 `audio_extract` 派生卡、旧单来源自愈命名）的断言，经用户确认统一改为「纯触发按钮 + 每次点击新建独立下游节点 + 卡片内就地重试 + 统一活跃登记与自愈」契约：

- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/MaterialNode/extractAudioIsolatedNode.test.mjs` :: `MaterialNode 工具栏提取音频按钮防抖与禁用契约`
  - 原断言要求工具栏按钮禁用且显示进行中态；理由：按钮只做纯触发器；新期望：不禁用、不展示运行中文案，每次点击新建音频节点。
- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/MaterialNode/extractAudioIsolatedNode.test.mjs` :: `MaterialNode 提取音频先建节点契约：调用 planAudioExtractProvisioning 且源视频节点绝不写 running/error`
  - 原断言匹配旧局部锁与旧调用形态；理由：改用统一活跃登记 `registerDerivedTask` 与纯触发流程；新期望：先建下游音频节点并登记活跃，源视频零写入。
- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/MaterialNode/extractAudioIsolatedNode.test.mjs` :: `MaterialNode 音频节点独立重试闭环契约：在音频节点内部触发 handleRetryAudioExtract`
  - 原断言匹配旧 `isExtractingAudio` 锁；理由：改用 `isDerivedTaskActive` 按节点防重；新期望：音频卡内部重试就地更新原节点。
- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/MaterialNode/extractVideoPill.test.mjs` :: `MaterialNode 提取素材不污染源文本节点错误遮罩并支持替换/分组清理`
  - 原断言依赖旧一步式流程与 `extractingMediaRef`；理由：改用两阶段占位与结算；新期望：源文本零污染且轮播只替换目标占位卡。
- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/MaterialNode/extractVideoPill.test.mjs` :: `MaterialNode 提取视频胶囊契约：主区 primary + Film 图标 + i18n 文案`
  - 原断言要求 `pill.extractingMedia` 动态切换；理由：纯触发按钮不切换文案；新期望：固定使用 `pill.extractVideo` 且无禁用态。
- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/MaterialNode/extractVideoPill.test.mjs` :: `MaterialNode 提取视频触发逻辑：执行中枢请求 + planVideoExtractionDownstream + 自动选中`
  - 原断言绑定旧一步式规划器；理由：点击即建占位卡并异步结算；新期望：调用 `planVideoExtractionProvisioning` + `planVideoExtractionSettlement` + `handleRetryVideoExtraction`。
- `plugins/plugins/omnimux-workflow/src/canvas/editor/utils/planAudioExtractDownstream.test.mjs` :: `planAudioExtractDownstream: 再次提取时就地更新已有音频节点（update 模式）`
  - 原断言要求未传 `existingNodeId` 时复用旧节点；理由：工具栏每次点击新建节点；新期望：新建第二个独立音频节点。
- `plugins/plugins/omnimux-workflow/src/canvas/editor/utils/planAudioExtractDownstream.test.mjs` :: `planAudioExtractDownstream: 当右侧同水平位置已被占用时，智能避让下移 +360`
  - 原步长 `+360`；理由：统一采用音频紧凑行高 `rowStep: 220` 与 `overlapY: 160`；新期望：避让下移 `+220`。
- `plugins/plugins/omnimux-workflow/src/canvas/editor/utils/planAudioExtractDownstream.test.mjs` :: `planAudioExtractProvisioning: 下游音频节点已处于 running 态时返回 noop 防抖`
  - 原用例未传 `existingNodeId`；理由：防抖仅适用于同卡重试；新期望：传入 `existingNodeId` 时返回 `noop`，工具栏未传时新建节点。
- `plugins/plugins/omnimux-workflow/src/canvas/editor/utils/planAudioExtractDownstream.test.mjs` :: `planAudioExtractProvisioning: 已有下游音频节点时就地置为 running 态`
  - 原用例未传 `existingNodeId`；理由：工具栏新建与卡片重试解耦；新期望：传入 `existingNodeId` 时就地置为 `running`。
- `plugins/plugins/omnimux-workflow/src/canvas/editor/utils/planSpeechToTextDownstream.test.mjs` :: `已有连线 speech_to_text 节点：仅就地更新 content，不产生新节点`
  - 原用例仅覆盖一步式兼容规划器；理由：补充两阶段进度字段清空与新建/重试契约；新期望：兼顾兼容路径并新增 `planSpeechToTextProvisioning` / `planSpeechToTextSettlement` 验证。
- `plugins/plugins/omnimux-workflow/src/canvas/editor/utils/planSpeechToTextDownstream.test.mjs` :: `无下游节点：右侧创建 import 文本节点并连线（硬性数据约束全量断言）`
  - 原断言未涵盖新增两阶段函数；理由：补充两阶段契约；新期望：保留原有一步式结构并验证两阶段立即建卡与就地重试。
- `plugins/plugins/omnimux-workflow/src/canvas/editor/utils/planVideoDeconstructDownstream.test.mjs` :: `planVideoDeconstructProvisioning: update 时缺连线补 out→in 连线`
  - 原用例未传 `existingNodeId`；理由：工具栏新建与重试分离；新期望：传入 `existingNodeId` 时补线并就地更新。
- `plugins/plugins/omnimux-workflow/src/canvas/editor/utils/planVideoDeconstructDownstream.test.mjs` :: `planVideoDeconstructProvisioning: 下游节点 running/generating 时返回 noop 防抖`
  - 同上，改为传入 `existingNodeId` 验证防抖。
- `plugins/plugins/omnimux-workflow/src/canvas/editor/utils/planVideoDeconstructDownstream.test.mjs` :: `planVideoDeconstructProvisioning: 仅 status=generating（executionStatus 未同步）也返回 noop`
  - 同上，改为传入 `existingNodeId` 验证防抖。
- `plugins/plugins/omnimux-workflow/src/canvas/editor/utils/planVideoDeconstructDownstream.test.mjs` :: `planVideoDeconstructProvisioning: 已连线的分镜表节点不被误匹配，创建拆解表并上移避让`
  - 原用例预期上移 `-320`；理由：统一采用正向纵向槽位避让 `findDerivedDownstreamPosition`；新期望：下移 `+320` 创建拆解表。
- `plugins/plugins/omnimux-workflow/src/canvas/editor/utils/planVideoDeconstructDownstream.test.mjs` :: `planVideoDeconstructProvisioning: 重复执行 update 复用同一节点 id 并保留既有表格结果字段`
  - 拆分为未传 `existingNodeId` 新建与传入 `existingNodeId` 就地重试两条用例。
- `plugins/plugins/omnimux-workflow/src/canvas/editor/utils/planVideoDeconstructDownstream.test.mjs` :: `planVideoDeconstructSettlement: 失败时落错误态，只 patch 目标节点且不伪造 tableId`
  - 新增清空 `executionProgress` 与 `executionProgressMessage` 断言。
- `plugins/plugins/omnimux-workflow/src/canvas/editor/utils/planVideoDeconstructDownstream.test.mjs` :: `planVideoDeconstructSettlement: 成功时只 patch 目标节点并回填表格产物`
  - 新增清空 `executionProgress` 与 `executionProgressMessage` 断言。
- `plugins/plugins/omnimux-workflow/src/canvas/editor/utils/planVideoDepthDownstream.test.mjs` :: `provisioning: running 但无活跃请求时重跑，不 noop（Issue #3586）`
  - 原用例未传 `existingNodeId`；理由：工具栏新建与同卡重试分离；新期望：传入 `existingNodeId` 且无活跃请求时就地重跑。
- `plugins/plugins/omnimux-workflow/src/canvas/editor/utils/planVideoDepthDownstream.test.mjs` :: `provisioning: 下游仍在运行时不重复触发 (noop)`
  - 同上，改为传入 `existingNodeId` 验证活跃防抖。
- `plugins/plugins/omnimux-workflow/src/canvas/editor/utils/planVideoDepthDownstream.test.mjs` :: `provisioning: 已有下游节点时复用并补线，不重复建节点`
  - 同上，拆分为未传 `existingNodeId` 新建与传入 `existingNodeId` 复用补线。
- `plugins/plugins/omnimux-workflow/src/canvas/editor/utils/planVideoStoryboardDownstream.test.mjs` :: `planVideoStoryboardProvisioning: update 时缺连线补 out→in 连线`
  - 改为传入 `existingNodeId` 验证补线与就地更新。
- `plugins/plugins/omnimux-workflow/src/canvas/editor/utils/planVideoStoryboardDownstream.test.mjs` :: `planVideoStoryboardProvisioning: 下游节点 running/generating 时返回 noop 防抖`
  - 改为传入 `existingNodeId` 验证活跃防抖。
- `plugins/plugins/omnimux-workflow/src/canvas/editor/utils/planVideoStoryboardDownstream.test.mjs` :: `planVideoStoryboardProvisioning: 只认 status=generating 时也 noop 防抖`
  - 改为传入 `existingNodeId` 验证防抖。
- `plugins/plugins/omnimux-workflow/src/canvas/editor/utils/planVideoStoryboardDownstream.test.mjs` :: `planVideoStoryboardProvisioning: 重复执行 update 复用同一节点并保留既有表格结果字段`
  - 拆分为未传 `existingNodeId` 新建与传入 `existingNodeId` 就地重试两条用例。
- `plugins/plugins/omnimux-workflow/src/canvas/editor/utils/planVideoStoryboardDownstream.test.mjs` :: `planVideoStoryboardSettlement: 失败时落错误态，只 patch 目标节点且不伪造 tableId`
  - 新增清空 `executionProgress` 与 `executionProgressMessage` 断言。
- `plugins/plugins/omnimux-workflow/src/canvas/editor/utils/planVideoStoryboardDownstream.test.mjs` :: `planVideoStoryboardSettlement: 成功时只 patch 目标节点并回填分镜表产物`
  - 新增清空 `executionProgress` 与 `executionProgressMessage` 断言。
- `plugins/plugins/omnimux-workflow/src/workflow/routes/videoDeconstructRoutes.test.mjs` :: `videoDeconstruct: 已有同源下游 tableId 优先于 targetNodeId，避免产生第二个节点`
  - 原断言要求旧表覆盖新 `targetNodeId`；理由：支持工具栏并发新建多张拆解表；新期望：显式传不同 `targetNodeId` 时隔离创建第二张表且首张表不被覆写。
- `plugins/plugins/omnimux-workflow/src/workflow/routes/videoStoryboardRoutes.test.mjs` :: `videoStoryboard: 已有同源下游 tableId 优先于 targetNodeId，避免产生第二个节点`
  - 同上，显式传不同 `targetNodeId` 时隔离创建第二张分镜表且首张表不被覆写。
- `plugins/plugins/omnimux-workflow/tests/e2e/depth-running-selfheal.e2e.test.mjs` :: `E2E 接线：组件挂载自愈、请求登记/释放、文案齐备`
  - 原断言匹配旧的单来源函数名；理由：统一收敛至 `derivedTaskActivity.ts`；新期望：匹配 `shouldSelfHealDerivedTaskNode` / `registerDerivedTask` / `releaseDerivedTask` / `isDerivedTaskActive`。
- `plugins/plugins/omnimux-workflow/tests/e2e/depth-running-selfheal.e2e.test.mjs` :: `E2E 重跑：running 且失联 → update（清旧媒体），running 且活跃 → noop`
  - 改为传入 `existingNodeId` 验证卡片内失联重跑与活跃防抖。
- `plugins/plugins/omnimux-workflow/tests/e2e/remove-audio-retry.e2e.test.mjs` :: `E2E: 彻底移除音频节点重试旋转图标契约 (Issue #3087)`
  - 原断言无条件对所有 `audio` 隐藏 `onRetry`；理由：派生提取音频卡无右侧模型面板，失败后必须可卡片内重试；新期望：普通生成音频仍隐藏 `onRetry`，`AUDIO_EXTRACT_ORIGIN` 或 `audioExtractActive === true` 派生卡保留重试入口。
- `plugins/plugins/omnimux-workflow/tests/e2e/video-depth-node.e2e.test.mjs` :: `E2E 失败路径：缺依赖错误只落下游节点，可再次点击复用并重试`
  - 拆分为卡片内传 `existingNodeId` 就地重试，以及工具栏未传 `existingNodeId` 新建独立节点。
- `plugins/plugins/omnimux-workflow/tests/e2e/video-frame-capture.e2e.test.mjs` :: `E2E 接线：片段截图胶囊、Portal 菜单保活、隐藏测量副本隔离与路由注册`
  - 原断言匹配 `shouldSelfHealFrameCaptureNode`；理由：统一收敛至 `shouldSelfHealDerivedTaskNode`；新期望：匹配统一自愈入口。
- `plugins/plugins/omnimux-workflow/tests/video-frame-capture-title-sanitize.e2e.test.mjs` :: `E2E 接线：MaterialNode 重试入口使用 sanitizeCaptureFrameLabel 清洗标题`
  - 原切片锚点为旧 `shouldSelfHealFrameCaptureNode`；理由：统一自愈入口重命名；新期望：切片锚点更新为 `shouldSelfHealDerivedTaskNode`。
- `plugins/plugins/omnimux-workflow/tests/video-frame-capture-title-sanitize.e2e.test.mjs` :: `E2E 接线：片段截图原子连线、处理态文案、自适应骨架与运行态连线流光`
  - 原断言匹配内联清理字面量；理由：重试错误与异常分支已统一委托 `planVideoFrameCaptureSettlement`；新期望：校验两次委托调用及错误结算清空进度字段。
- `plugins/plugins/omnimux-workflow/tests/video-toolbar-isolated-nodes.e2e.test.mjs` :: `E2E A3/A5: 已有下游节点复用且执行中重复点击只防抖`
  - 改为覆盖工具栏重复点击新建第二个独立表节点，以及显式传 `existingNodeId` 重试时复用并防抖。

## 回归验证

### 派生表格后端落盘运行态残留

- 输入范围：工作区已自动保存 `status: 'generating'`、`executionStatus: 'running'`、带 `executionProgressMessage` 与旧 `executionError` 的视频内容拆解或分镜表占位节点，后端完成写回。
- 性质：写回后持久化节点必须同步变为 `status: 'ready'`、`executionStatus: 'completed'`，清空进度与错误字段，且 `shouldSelfHealDerivedTaskNode` 返回 `null`（刷新后不会误判为中断失败）。
- 属性用例：`plugins/plugins/omnimux-workflow/src/workflow/routes/videoDeconstructRoutes.test.mjs`
- 撤回后失败：撤回 `videoDeconstruct/service.ts` 中的 `executionStatus: 'completed'` 与字段清空后运行 `node --import ./test-setup.mjs --test src/workflow/routes/videoDeconstructRoutes.test.mjs`，退出码为 1，业务断言报错 `actual: 'running', expected: 'completed'`。
- 恢复后通过：恢复修复后同命令与 `videoStoryboardRoutes.test.mjs` 对应回归用例全部通过，退出码为 0。

### 卸载、切换工作区及删占位卡后的结算守卫

- 输入范围：异步派生任务返回时，`currentWorkspaceId` 为匹配工作区、`null`（组件已卸载）或其他工作区 ID，或目标节点已从 `currentNodes` 删除、或 `__workspaceId` 不匹配。
- 性质：仅当原工作区匹配、目标节点仍存在且归属工作区一致时允许结算、提示与选中；其余场景一律返回 `false`（fail-closed）。
- 属性用例：`plugins/plugins/omnimux-workflow/src/canvas/editor/utils/toolbarDerivedTaskContract.test.mjs`
- 撤回后失败：将 `isDerivedTargetStillActive` 改回 `liveWs !== null` 放行后运行 `node --import ./test-setup.mjs --test src/canvas/editor/utils/toolbarDerivedTaskContract.test.mjs`，退出码为 1，断言报错 `组件卸载或 live workspace 为 null 时必须 fail-closed`（`true !== false`）。
- 恢复后通过：恢复修复后同命令全部通过（连同路由回归共 29 条用例，退出码为 0）。

## 回归验证记录

1. 构建与类型检查：`corepack pnpm --dir plugins run build:all` 全量构建 15 个插件通过（耗时约 4.10s）；`omnimux-workflow` `npm run typecheck` 通过（0 错误）。
2. 工作流全量测试：`omnimux-workflow` `npm test` 执行 4,129 条用例，4,129 通过、0 失败、0 跳过。
3. 相关端到端测试（`tests/e2e/depth-running-selfheal.e2e.test.mjs`、`video-depth-node.e2e.test.mjs`、`video-frame-capture.e2e.test.mjs`、`remove-audio-retry.e2e.test.mjs`、`pill-clip-clamp.e2e.test.mjs`、`pill-overflow.e2e.test.mjs`、`tableNode-header-border.e2e.test.mjs`）：21 通过、0 失败（含真实 FFmpeg 三色合成视频首帧/当前帧/尾帧/EOF 像素校验）。另 3 个非 CI 旧端到端文件（`asset-subject-import.e2e.test.mjs`、`depth-python-retry.e2e.test.mjs`、`canvas-group-capabilities.e2e.test.mjs`）存在与本次改动无关的历史环境或旧引擎断言问题，未纳入本次修改范围。
4. 实测证伪与回归修复证据：
   - 槽位避让 `overlapY` 下限缺陷：`findDerivedDownstreamPosition` 原默认值强制 `Math.max(estimatedHeight, 260)`，导致音频提取（`estimatedHeight: 160`、`rowStep: 220`）被 `planAudioExtractDownstream.test.mjs` 实测抓出 `640 !== 420` 失败；改为直接使用 `estimatedHeight` 并显式传入 `overlapY: 160` 后回归通过。
   - 后端多表并发覆盖风险：`videoDeconstructRoutes.test.mjs` 与 `videoStoryboardRoutes.test.mjs` 覆盖显式传入不同 `targetNodeId` 时保留两张独立表且首张表内容不被覆写；同时 `videoDeconstruct/service.ts` 写回阶段重读工作区快照并按 `targetNodeId` 匹配最新占位节点，避免画布自动保存并发冲突。
   - 轮播展开误删兄弟节点：`planVideoExtractionDownstream.test.mjs` 验证图文轮播结算仅移除目标占位卡及其连线，不删除同源兄弟提取节点。
   - 音频提取失败卡重试按钮缺失：`toolbar-unified-task-cards.e2e.test.mjs` 与 `remove-audio-retry.e2e.test.mjs` 验证仅普通生成音频隐藏 `onRetry`，`audio_extract` 派生失败卡保留重试入口。
   - 7 类工具栏派生纯触发与统一自愈：`toolbarDerivedTaskContract.test.mjs` 与 `toolbar-unified-task-cards.e2e.test.mjs` 验证全部 7 个工具连续点击均新建独立非重叠节点、源节点零写入、按钮无禁用/进行中文案、刷新失联可收敛至错误态且具备工作区切换守卫。
5. 真实浏览器演示核查：使用隔离浏览器任务空间核查高保真交互演示，覆盖暗色 1280px（文本提取素材连续点击新建 #3/#4 且按钮保持可用）、视频多工具并行与模拟刷新自愈（3 张派生卡全部收敛并显示重试按钮）、亮色 1280px（带参数工具先建待配置卡再提交执行）以及真实 390px 窄屏（单列布局，无横向溢出，`scrollWidth === innerWidth === 390`），四张截图已逐张人工检查且任务空间已关闭。
6. 独立代码评审修复闭环：
   - 后端表格落盘自愈竞态：`videoDeconstruct/service.ts` 与 `videoStoryboard/service.ts` 写回时显式写入 `executionStatus: 'completed'` 并清空 `executionError` / `executionUpstream` / `executionProgress` / `executionProgressMessage`，由两份路由测试新增自动保存占位表回归用例锁定。
   - 跨工作区卸载与删占位卡守卫：新增共享 `isDerivedTargetStillActive`（`null`/切工作区/节点已删/工作区不匹配均 fail-closed），`MaterialNode` 与 `TableNode` 卸载清理工作区 ref 并在轮播结算选中前检查 `settled.status === 'allowed'`；`planVideoExtractionSettlement` 单视频收敛时清空遗留的 `extractedRole` / `carouselIndex`。由 `toolbarDerivedTaskContract.test.mjs` 与 `toolbar-unified-task-cards.e2e.test.mjs` 新增回归断言锁定。
