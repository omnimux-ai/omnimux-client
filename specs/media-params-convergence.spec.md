# 全局媒体生成模型参数契约收敛、维度联动计费与双入口 CI 对齐门禁

关联工单：#1630

## 背景与目标

客户端目前存在「执行中枢（`omnimux`）— 无限画布（`omnimux-workflow`）— 独立媒体生成面板与全屏预览改图（`omnimux-viewer`）」三层参数处理分裂：

1. 独立媒体面板图像模式硬编码仅投影并透传 `aspectRatio`、`resolution`（及本地 `batch`），丢弃了中枢目录与直连 API 已支持的 `quality`、`background`、`outputFormat`。
2. 独立媒体面板视频模式包含硬编码比例/分辨率假兜底与初始 `720p` 值，未消费网关分组 `effectiveOperations`，单清晰度隐藏导致外层胶囊与浮层矛盾，`sound` 开关无视模型支持度常驻并在未声明时误传 `sound`。
3. 独立媒体面板 CSS 仅手写 6 种比例尺寸，导致 `2:3`、`3:2`、`自适应` 等比例线框塌缩为小点。
4. 独立媒体面板积分预估仅支持固定 `单价 × 张数`，未联动网关 `billing_quote`（阶梯、按秒、区间、词元/动态），且视频预估整体隐藏。
5. 跨插件模型对齐门禁仅校验执行中枢与无限画布，未覆盖独立媒体面板与新参数归类提醒。

本任务按**方案 A** 推进收敛：下沉无 UI、无画布拓扑依赖的纯参数投影内核到 `@omnimux/generation-capabilities`，收敛精选参数台账、档位中文化标签、动态比例矢量几何与 5 类结构化报价估算器到 `@omnimux/client-shared/model-contracts`，重构 `omnimux-viewer`（含全屏预览改图、直连提交与血缘抽屉）并让 `omnimux-workflow` 复用共享原语，同时升级跨插件 CI 门禁拦截未归类新参数。

## 假设

1. 执行中枢 `GET /omnimux/model-catalog`、`POST /omnimux/api/media/generate` 及 `submit-guard` 已经完整支持透传和校验 `aspectRatio`、`resolution`、`quality`、`background`、`outputFormat`、`duration` 与布尔 `sound`，以及结构化 `pricing`（含 `quoteKind`、`quoteUnit`、`tiers`、`pointsRange`、`effectiveUnitPriceUsd`、`pointsNote`、`tokenRates`）。本次无需改动网关协议或新增上游字段。
2. 将纯参数合并、线路约束收窄、分组视频变体匹配及离散/连续时长规范化抽入 `@omnimux/generation-capabilities/src/projection.js`，并将核心参数策略、比例几何、标签格式化与维度计价抽入 `@omnimux/client-shared/src/model-contracts/`，均可保持零外部运行时依赖，通过现有 `lib/generation-core.js` 与 `lib/model-contracts.js` 打包摘要门禁分发到 `omnimux`、`omnimux-workflow` 与 `omnimux-viewer`。
3. 仅在基础浮层暴露核心精选参数（图像：`aspectRatio`、`resolution`、`quality`、`background`、`outputFormat` 加本地 `batch`；视频：`aspectRatio`、`resolution`、`sound`、`duration`、`outputFormat`），并将工程级参数显式登记到延后台账配合 CI 阻断未归类新参数，既能根治双入口漂移，又不会引入自动渲染未知内部别名的风险。
4. 将单项固定 `resolution` / `quality` 统一改为只读高亮态（对齐无限画布 `#782` 行为）并让视频预估消耗接入结构化报价，能够消除外层触发胶囊与浮层内容不一致以及高档位/长时长报价失真问题。

## 证伪方式

1. 若出现以下任一可观测结果，即证伪上述假设并暂停回退重审：
   - 经 `omnimux-viewer` 直连提交 `quality`、`background`、`outputFormat` 或省略不支持的 `sound` 时，执行中枢 `submit-guard` 或适配器出现拒绝、静默丢弃或契约不匹配报错。
   - `buildGenerationCoreBundle` 或 `buildModelContractsBundle` 产出包含任何外部运行时 import，或 `omnimux-workflow` 引入共享原语后导致既有画布参数/连线/撤销语义回归失败。
   - 在旋转变异快照中向已上架 `image`/`video` 模型注入未登记参数 `camera_motion` 时，`verify-cross-plugin-model-alignment.mjs` 未报出 `cross_plugin_unclassified_media_parameter` 失败。
   - 在浏览器实测（亮/暗双主题、常规宽屏、窄屏与全屏预览编辑态）中，`2:3`、`3:2`、`自适应` 或任意合法 `W:H` 比例线框尺寸塌缩，或浮层内容溢屏不可滚动，或切换清晰度/质量/时长/张数时预估消耗未同步变化。
2. 核心验证命令：
   - `corepack pnpm --dir plugins run build:generation-core && corepack pnpm --dir plugins run build:model-contracts && corepack pnpm --dir plugins run build:all`
   - `corepack pnpm --dir plugins --filter @omnimux/generation-capabilities test && corepack pnpm --dir plugins --filter @omnimux/client-shared test && corepack pnpm --dir plugins --filter @omnimux/client-shared typecheck`
   - `corepack pnpm --dir plugins run verify:model-contracts && node plugins/scripts/verify-model-contract-bundles.mjs && node --test plugins/scripts/verify-cross-plugin-model-alignment.test.mjs plugins/scripts/verify-model-contract-bundles.test.mjs`
   - `corepack pnpm --dir plugins --filter omnimux-viewer test && corepack pnpm --dir plugins --filter omnimux-viewer test:e2e && corepack pnpm --dir plugins --filter omnimux-viewer typecheck && corepack pnpm --dir plugins --filter omnimux-viewer check`
   - `corepack pnpm --dir plugins --filter omnimux-workflow typecheck` 及画布参数与线路约束单测集合。

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：architecture
- 决策边界：解决客户端跨入口（无限画布、独立媒体面板与全屏预览改图）的模型参数配置双轨漂移、硬编码假兜底、比例几何塌缩与计费失真问题；不可改动约束为：不将画布 DAG 拓扑或撤销栈泄漏到共享包，不在基础浮层无审渲染上游未知参数，不向公共仓库写入敏感或本机信息，共享打包产物零外部运行时 import。验收指标：双入口对合成变异快照的参数域、默认值、只读态、三态声音与报价计算结果完全一致，未归类新参数 100% 在 CI 报红阻断。

### 对标 1：ComfyUI（动态节点 Schema 暴露模型）

- 来源：Comfy-Org/ComfyUI
- 固定版本：`b1236404b5548be324833da7504bf4152eface82`（2026-12-29）
- 证据引用：`https://raw.githubusercontent.com/comfyanonymous/ComfyUI/b1236404b5548be324833da7504bf4152eface82/server.py`（第 904–923 行 `/object_info` 与 `/object_info/{node_class}`）及 `https://docs.comfy.org/development/comfyui-server/comms_routes`
- 证据等级：source-read
- 许可证核验：GPL-3.0；仅借鉴接口契约思路，未复制任何代码或资产
- 借鉴点：由单一后端权威端点动态暴露节点输入域（选项集合、数值上下界、默认值），前端不手抄第二份模型默认值或假兜底数组。
- 不采用及原因：不采用其「把所有后端节点字段直接平铺生成通用表单」的做法，因为面向内容创作用户的媒体面板不能暴露内部传输别名或未打磨的工程参数，也不能在后端未接通传输映射时画出假控件。
- 反面样本或已知限制：全自动表单将复杂节点的全部底层参数原样暴露给前端，导致参数密度过高、语义命名割裂，且一旦上游字段仅做内部映射或缺少 UX 校验就容易误导用户。

### 对标 2：Replicate Cog（类型化输入约束元数据）

- 来源：replicate/cog
- 固定版本：`v0.23.1`（`https://github.com/replicate/cog/releases/tag/v0.23.1`）
- 证据引用：`https://raw.githubusercontent.com/replicate/cog/v0.23.1/python/cog/input.py`（`FieldInfo` 与 `Input()` 的 `default`、`ge`、`le`、`choices`、`deprecated`、`accept` 约束字段）
- 证据等级：source-read
- 许可证核验：Apache-2.0；仅借鉴契约字段建模原则，未复制代码或资产
- 借鉴点：把参数的合法域（离散 `choices`、连续边界 `ge`/`le`、默认值与废弃状态）定义为不可变纯数据结构，与具体界面渲染彻底解耦，让校验层、UI 层和提交层共享同一约束真源。
- 不采用及原因：不采用单一模型级扁平输入 schema，因为本仓多渠道网关存在「模型顶层 → 操作级覆盖 → 线路约束/分组变体」三层收窄以及多变体联合合法性问题，必须提供纯函数式多层投影与变体协调器。
- 反面样本或已知限制：扁平 OpenAPI/Cog 输入 schema 无法原生表达跨参数互斥或线路级子集（如某线路固定分辨率且禁用声音，另一线路允许切换），若强行靠前端各写补丁就会再次引发双轨漂移。

### 对标 3：fal-ai OpenAPI 平台契约与本仓无限画布模式

- 来源：fal-ai/fal
- 固定版本：`fal_v1.89.0`（`https://github.com/fal-ai/fal/releases/tag/fal_v1.89.0`）
- 证据引用：`https://api.fal.ai/v1/openapi.json`（HTTP 200，OpenAPI 平台接口规范）及 `https://raw.githubusercontent.com/fal-ai/fal/fal_v1.89.0/README.md`
- 证据等级：source-read
- 许可证核验：Apache-2.0；仅观察契约分发与分层原则，未复制代码或资产
- 借鉴点：将机器可读的模型输入输出规范作为平台唯一入口分发给客户端与服务端 SDK，保证参数命名、校验与文档同步演进。
- 不采用及原因：不引入运行时动态拉取远程 OpenAPI 生成前端表单的机制，因为离线测试与桌面端安全边界要求构建期可验证、打包产物零外部运行时依赖且由 CI 确定性对账。
- 反面样本或已知限制：不同上游供应商的计费模型与传输别名差异巨大，仅依赖裸 OpenAPI Schema 无法直接推导可向用户承诺的分档/按秒预估积分，必须叠加网关结构化 `billing_quote` 投影。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 B（基于现状最小改动：仅在媒体面板修补已知参数） | 改动行数最少，短期可补齐图像质量与截图中的白点/隐藏问题 | 双轨逻辑继续保留，下一次上游契约演进必然再次漂移；CI 仍覆盖不到媒体面板 | 新增 `outputFormat` 或视频分组变体规则变更时，媒体面板会再次漏接或提交非法参数组合 | 放弃 |
| 方案 C（全自动动态表单：上游任意参数直接渲染 UI） | 试图让前端零代码跟进未知参数 | 极易暴露内部传输别名（如曾出现的别名泄漏）、画布与面板视觉失控、以及前后端假打通与报价脱节 | 网关下发未在执行中枢适配器登记或属于内部传输别名的字段时，UI 自动露出却无法生效或报错 | 放弃 |
| 方案 A（推荐：下沉纯契约投影内核 + 分级暴露 + 维度计费 + 全入口 CI 门禁） | 根治画布与媒体面板双轨漂移，零假兜底，预估消耗随清晰度/质量/时长/张数实时联动，新参数由 CI 显式阻断提醒 | 需同时更新两个共享包并重建打包产物、协调全仓摘要门禁、补充双向证伪单测与双端浏览器验收 | 若将画布拓扑/撤销栈误抽入共享包，会造成反向耦合；若未同步更新打包校验夹具会导致 CI 红灯 | 采用 |

### 证伪条件与最小验证

- 推翻条件：若纯投影内核无法在不破坏无限画布既有行为的前提下同时服务 `omnimux-viewer` 与 `omnimux-workflow`，或出现共享产物外部依赖报错、直连接口拒收 `CORE_CURATED_MEDIA_PARAMS` 中任一已声明参数、或 CI 变异快照注入未归类参数后仍放行，则推翻当前设计并回退重审边界。
- 最小实验：先在 `@omnimux/generation-capabilities` 完成 `projection.js` 与纯单测，并在 `@omnimux/client-shared` 完成参数策略/几何/报价纯模块与单测，验证打包零外部 import 且全部边界用例通过，再接入 `omnimux-viewer`、`omnimux-workflow` 与 CI 门禁。
- 原创与许可证声明：全部代码均为本仓原创实现，未复制 ComfyUI（GPL-3.0）、Cog（Apache-2.0）或 fal（Apache-2.0）源码与视觉资产。

## 核心精选参数与交互契约

### 参数分级策略

- **图像模式核心精选**：`aspectRatio`、`resolution`、`quality`、`background`、`outputFormat`（及客户端本地 `batch` 任务数 1/2/4）。
- **视频模式核心精选**：`aspectRatio`、`resolution`、`sound`、`duration`、`outputFormat`。
- **显式延后参数台账**：图像侧 `prompt`、`seed`、`n`、`size`、`version`、`complexity`；视频侧 `prompt`、`seed`、`watermark`、`fps`、`bitrate`、`bitrateLevel`、`resolutionLimit`、`scene`、`enhanceStyle`、`returnLastFrame`、`webSearch`、`nsfwCheck`、`referenceTaskType`、`generationType`、`fileUrl`、`linkUrl`。
- **CI 门禁规则**：扫描内置与旋转变异快照中所有 `image` / `video` 模型的顶层、操作级与分组 `effectiveOperations` 参数键，未落入以上任一集合即报 `cross_plugin_unclassified_media_parameter` 错误。

### 关键交互变更（已确认）

1. **单项固定清晰度 / 质量改为只读高亮态**：模型或线路仅允许 1 个 `resolution` 或 `quality` 值时，浮层保留该项为选中且只读高亮胶囊（禁用交互并附提示），消除外层触发胶囊与浮层不一致。
2. **视频预估消耗接入结构化报价**：图像与视频统一消费共享维度计价器，随清晰度、质量、声音、张数与时长实时联动；按秒视频在自动时长时展示 5 秒参考费率或区间，动态/未报价线路诚实展示说明或隐藏，绝不编造数字。
3. **规范线值**：`aspectRatio` 的线值始终保持网关原始标识（`auto` / `adaptive`），中文「自适应」仅作为展示标签。
4. **前端演示自检发现的布局细化**：在窄屏（≤ 420px）下浮层宽度按视口自适应且不向左偏移越界；`背景`/`输出格式`/`张数` 行允许弹性换行；视频「自动」时长按钮保留清晰胶囊边界以免在亮/暗主题下误认为纯文本。

## 旧标准变更

本方案（方案 A）经确认调整了以下既有产品交互契约，对应旧断言已同步升级为新契约断言：

- 单项固定 `resolution` / `quality` 改为只读高亮胶囊（对齐无限画布 `#782`，消除外层触发胶囊与浮层矛盾）。
- 视频模式启用结构化报价估算（无定价线路仍不显示预估消耗）。
- 视频目录加载前不再编造假默认时长 `5`，保持 `undefined` 直至目录到达。
- `deriveAdaptiveOperation` 转发 `channelRef.current` 以支持分组视频 `effectiveOperations` 且不破坏依赖数组。
- 图像底栏参数摘要纳入已声明的 `quality` / `background` / `outputFormat` 核心精选字段。

- `plugins/plugins/omnimux-viewer/src/media-viewer/flow-alignment.dom.test.js` :: `图像模式显示成本预估，视频模式隐藏`
- `plugins/plugins/omnimux-viewer/src/media-viewer/flow-alignment.dom.test.js` :: `useMediaGenerationConfig 在视频目录异步到达后采用模型默认时长 20s，用户手动选择后保持选择`
- `plugins/plugins/omnimux-viewer/src/media-viewer/media-viewer-composer.test.js` :: `缺陷2回归: MediaViewerComposer.jsx deriveAdaptiveOperation 实施 mode 与 model 作用域隔离`
- `plugins/plugins/omnimux-viewer/src/media-viewer/media-viewer-composer.test.js` :: `项 4: MediaViewerComposer.jsx videoSlots 依赖数组移除未使用的 bucketKey`
- `plugins/plugins/omnimux-viewer/src/media-viewer/gpt-image-gateway-3071.e2e.test.js` :: `image channel switch retains ratio and narrows standard resolution/batch without widening`
- `plugins/plugins/omnimux-viewer/src/media-viewer/ux-overhaul-viewer.test.js` :: `MediaViewerComposer eliminates Show-Dont-Tell notices & fake @ mention text, rejects local A/V early, and keeps per-second video cost hidden`
- `plugins/plugins/omnimux-viewer/src/media-viewer/media-config-controls.e2e.test.js` :: `Step 5: MediaConfigControls.jsx 文案白名单与 DOM 结构契约`
- `plugins/plugins/omnimux/src/catalog/generation-core-package.test.js` :: `pure shared source and neutral/browser bundle have no runtime dependency or I/O escape`

## 回归验证

### 阶梯报价布尔 sound 维度清洗

- 输入范围：含布尔 `sound: false` / `sound: true` 维度条件的按秒视频阶梯 `pricing.tiers` 报价（10s 时长）。
- 性质：`sanitizeGenerationPricing` 保留布尔与有限数值维度键，后续 `estimateChannelMediaCost` 命中唯一分档并返回精确积分（12 与 8），不退化为区间。
- 属性用例：`plugins/packages/client-shared/test/model-contracts-params-pricing.test.mjs`
- 撤回后失败：内存撤回 `sanitizePricingTiers` 对 `boolean`/`number` 的保留分支后运行 `node --test plugins/packages/client-shared/test/model-contracts-params-pricing.test.mjs`，5 通过 1 失败（`preserves boolean and numeric tier dimensions in sanitizeGenerationPricing for sound-tiered video quotes` 失败）。
- 恢复后通过：恢复同一代码后执行同一命令，6/6 通过，退出码为 0。

### 分组视频多变体切换回弹与未声明字段泄漏

- 输入范围：同一 `video_multi_ref` 操作下变体 A 声明 `720p`、`sound: { supported: true, defaultValue: true }` 与 `outputFormat: ['mp4']`，变体 B 仅声明 `1080p` 与 `duration: 4..10`（不含 `sound` 与 `outputFormat`）。
- 性质：从变体 A 切换至 `1080p` 后状态保持在变体 B，不得重新注入 `hasSound` 或 `outputFormat`，也不得因 `videoOperationId` 与 `videoOptions.operationId` 不一致而回弹至 `720p`。
- 属性用例：`plugins/plugins/omnimux-viewer/src/media-viewer/media-params-convergence.test.js`
- 撤回后失败：修改 `updateVideoParam` 为未归一的 `videoOperationId` 并从并集域回填时，运行 `omnimux-viewer` 单测报 `AssertionError [ERR_ASSERTION]: 切换至无 sound/outputFormat 的 1080p 变体后不得回弹至 720p ('720p' !== '1080p')`。
- 恢复后通过：恢复 `videoOptions.operationId ?? videoOperationId` 与 `effectiveVariant.parameters` 作用域守卫后重跑 `omnimux-viewer` 全部单测，384 通过 0 失败（2 项因未装 LibreOffice 跳过）。

### 分组视频固定静音匹配顺序依赖与失效时长合并

- 输入范围：同一操作下包含固定静音 `{ supported: false, fixed: false }` 与 `duration: { supported: false }` 的变体 A，以及 `caseInsensitive: true` 且 `duration.options: [5, 10]` 的变体 B，分别按 `[A, B]` 与 `[B, A]` 传入。
- 性质：变体匹配结果与传入顺序无关，合并后的 `outputFormat` 按大小写不敏感去重且不继承 `supported: false` 污染有效时长域，`computeDurationDomain({ supported: false, options: [5] })` 返回 `declared: false`。
- 属性用例：`plugins/packages/generation-capabilities/test/projection.test.mjs`
- 撤回后失败：修复前 `valueFitsDefinition` 对 `{ supported: false, fixed: false }` 返回 `false`，导致 `[A, B]` 与 `[B, A]` 顺序匹配结果不一致，`mergeDurationDefinitions` 保留 `supported: false`，且 `MP4`/`mp4` 未去重。
- 恢复后通过：补全上述三处契约处理并重建 `generation-core.js` 后，运行 `@omnimux/generation-capabilities` 测试全部通过（19/19 联合回归用例全绿，退出码 0）。
