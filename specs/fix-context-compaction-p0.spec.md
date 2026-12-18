# P0 上下文压缩阈值与工具 Schema 瘦身治理

关联追踪：#1077

## 背景与范围

高频上下文压缩（甚至出现单步连续重压约 1767 tokens 的 1 条历史记录）由三项 P0 可直接治理的因素共同放大：

1. 网关同步的模型目录 `composer-list.js` 将底层能力的 `maxOutputTokens`（如 128K、262K）直接写入模型配置的 `maxTokens`，在 `dsh-compaction-basic` 的阈值公式 `floor(min(W * 0.8, W - O - headroomTokens))` 中被当作固定输出预留 `O`，大幅挤压 `thresholdTokens` 甚至逼近 `retainTokens`。
2. `omni-agent` 预设与 `omnimux-market` 动态专家预设中的 `compaction-basic` 未显式收紧 `headroomTokens` 与 `maxTokens`，沿用上游默认值 `65536`。
3. 少数超大动态工具（`workflow_director`、`clip_edit`、媒体提交三工具 `omnimux_{image,video,audio}_submit`、`social_{devices,runtime,publish,accounts}_manage`）向模型暴露了大量静态 JSON Schema 与冗余说明文本，推高每轮固定工具前缀开销。

本次 P0 范围仅调整插件层目录同步、预设参数、工具对外发布 Schema 与预算基线，遵循本仓子模块只读边界，不修改 `app/deepseek-harness/` 或 `app/vendor/`。按需领域工具加载（基于 DSH `AgentToolRegistry` 的 `P1` 阶段）留待后续独立 PR 实现。

## 假设

1. 将 `composer-list.js` 从网关能力同步的 `maxTokens` 按模型上下文窗口分档封顶（大于等于 500K 封顶 65536；小于 500K 封顶 `min(maxOutputTokens, 32768, max(1, floor(W * 0.2)))`；未知窗口封顶 32768），同时将 `compaction-basic` 的 `headroomTokens` 与 `maxTokens` 从默认 65536 降为 24576 后，128K 至 1M 主流模型的压缩阈值均可保持在 `retainTokens` 之上且不低于窗口容量的 60%。
2. 将 `workflow_director`、`clip_edit`、媒体提交三工具及社交管理四工具的对外 `parameters` JSON Schema 收敛到紧凑形态，同时在 `execute()` 内部完整保留 Zod / `validateValue` 运行态严格校验与跨模态隔离，可把已测插件工具定义总字符数从 `229652` 显著压低，且不放行非法参数或损坏既有业务不变量。

## 证伪方式

1. 任意受测窗口规格（128K、200K、202K、262K、272K、1M）在 `headroomTokens = 24576`、`retainRatio = 0.16` 条件下出现 `thresholdTokens <= retainTokens`、`thresholdTokens < floor(W * 0.6)` 或 `maxTokens > maxOutputTokens`。
2. `workflow_director`、`clip_edit` 或媒体提交工具在运行时接受了此前会被拒绝的未知嵌套字段、非法操作表达式或禁用字段，或发布态 Schema 突破对应预算测试上限。
3. 预设校验、`verify:tools` 工具契约清单/快照校验、`test:agent-tools --budget` 预算基线或受影响插件单测任一失败。

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：contract
- 决策边界：在不改动只读 DSH 内核且不削弱 `execute()` 运行态参数校验的前提下，修复网关同步 `maxTokens` 过度预留、预设 `compaction-basic` 预留余量过大以及 Top 超大工具 Schema 膨胀问题，并棘轮锁紧 `budget-baseline.json` 工具字符预算。

### 对标 1：deepseek-ai/deepseek-harness

- 来源：deepseek-ai/deepseek-harness
- 固定版本：0.3.0-alpha.1 (741a7ae1a55f760398cf93ae3fd9dbd97cb07e90)
- 证据引用：app/deepseek-harness/packages/compaction/compaction-basic/src/config.ts:75-76,153-217、app/deepseek-harness/packages/compaction/compaction-basic/src/region.ts:363,424、app/deepseek-harness/packages/llm/llm-pi-ai/src/catalog.ts:956-961,1066
- 证据等级：source-read
- 许可证核验：MIT（仅阅读仓内只读子模块源码核对契约公式与配置键，未修改或复制上游代码）
- 借鉴点：直接复用 `compaction-basic` 已公开的 `headroomTokens`、`maxTokens` 预设配置键与 `llm-pi-ai` 对模型 `maxTokens` 的读取契约，在插件与预设层完成参数治理。
- 不采用及原因：不在本仓分叉修改 `app/deepseek-harness` 子模块里的压缩阈值公式或单节点重压策略，严格遵守插件仓只读子模块边界与上游可升级性约束。
- 反面样本或已知限制：`compaction-basic` 默认 `headroomTokens` 与 `maxTokens` 均为 65536；当网关能力将 128K `maxOutputTokens` 直接写入 200K–272K 窗口模型的 `maxTokens` 时，`thresholdTokens` 会被压低到接近 `retainTokens` 甚至触发单条历史重复压缩。

### 对标 2：earendil-works/pi (@earendil-works/pi-ai)

- 来源：earendil-works/pi
- 固定版本：v1.9.0
- 证据引用：app/dsh-desktop-next/node_modules/@earendil-works/pi-ai/dist/api/simple-options.js:10-36 (MIN_OUTPUT_WITH_RATIO_MARGIN = 32768, clampMaxTokensToContext, buildBaseOptions)
- 证据等级：source-read
- 许可证核验：MIT（仅核对运行时依赖行为，未复制源码）
- 借鉴点：借鉴其将 32768 作为常规上下文窗口输出封顶基线的经验，在 `composer-list.js` 按上下文窗口分档限制同步到配置层的 `maxTokens`，同时保留 500K 以上超长窗口 65536 的上限。
- 不采用及原因：不采用直接省略模型条目 `maxTokens` 的方案，因为 `buildBaseOptions` 在调用方未显式传 `options.maxTokens` 时会回退到内置默认值（自定义 provider 为 128000），存在超出上游单次输出上限或破坏阈值可预测性的风险。
- 反面样本或已知限制：`clampMaxTokensToContext` 仅在单次发起 LLM 请求时按估算输入和 15% 比例动态收紧输出上限，无法修正 `compaction-basic` 基于静态模型配置计算出的过低压缩阈值。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（基于现状最小改动：仅调低预设 headroomTokens，不改 composer-list 与工具 Schema） | 改动面极小，不触碰网关目录同步和工具契约 | 无法解决 128K+ 能力 `maxOutputTokens` 侵占阈值和超大 Schema 固定前缀膨胀 | 对 272K 窗口配合 128K `maxOutputTokens` 的模型仍会被直接扣减 128K 余量；`workflow_director` 与 `clip_edit` 仍每轮注入超过 62K 字符 | 放弃 |
| 方案 B（推荐方案：composer-list 分档封顶 maxTokens + 预设 headroomTokens/maxTokens 降至 24576 + Top 超大工具对外 Schema 瘦身且 execute 运行态严格校验） | 同步恢复压缩触发余量并削减固定上下文消耗 73496 字符，且运行态校验强度不降级 | 常规模型默认单次输出上限收敛到 32768（128K 档 25600），需维护简洁发布态 Schema 与完整运行态校验的一致性 | 若某业务必须在 500K 以下窗口单次输出超过 32768 tokens，需显式请求覆盖或单独分档；未按需隐藏非当前领域工具的问题留待 P1 解决 | 采用 |

### 证伪条件与最小验证

- 推翻条件：若在 128K 至 1M 模型矩阵下仍出现压缩阈值低于 `retainTokens`、常规对话工具参数提示退化导致无法生成合法场景/剪辑操作、或运行态放行未知嵌套字段，则判定本方案存在设计缺陷并调整对应封顶或 Schema 字段集。
- 最小实验：依次运行网关模型目录单测、预设校验、工具契约门禁、`test:agent-tools --budget` 与 5 个受影响插件单测，确认 `totalToolChars` 显著下降且全部契约与运行态拒错用例通过。
- 原创与许可证声明：本 PR 全部代码与文档改动均为本仓原创实现，未复制第三方代码、文案或视觉资产。

## 回归验证

### 网关同步模型目录 maxTokens 过度预留

- 输入范围：128K、200K、202K、262K、272K、1M 窗口配合 64K 至 384K `maxOutputTokens`，以及缺失或 0 值输入和 `composeComposerModels` 合并场景。
- 性质：`resolveComposerMaxTokens` 与 `composeComposerModels` 按窗口分档封顶 `maxTokens`，使 `thresholdTokens > retainTokens` 且不低于窗口容量的 60%，同时不超过原始输出能力。
- 属性用例：`plugins/plugins/omnimux/src/catalog/composer-list.test.js`
- 撤回后失败：仅撤回 `plugins/plugins/omnimux/src/catalog/composer-list.js` 核心修复后运行 `node --test plugins/plugins/omnimux/src/catalog/composer-list.test.js`，`resolveComposerMaxTokens` 用例在 `128k-64k` 断言失败（预期 `25600` 实际返回 `65536`，AssertionError ERR_ASSERTION，20 pass / 1 fail，退出码 1）。
- 恢复后通过：恢复 `plugins/plugins/omnimux/src/catalog/composer-list.js` 后重跑 `node --test plugins/plugins/omnimux/src/catalog/composer-list.test.js`，21/21 用例全部通过，退出码 0。

### omni-agent 预设 compaction-basic 预留余量过大

- 输入范围：预设生成脚本 `build-agent-presets.mjs`、仓库交付配置 `plugins/presets/omni-agent/agent.cordis.yml` 与插件补丁 `plugins/plugins/omnimux/presets/omni-agent.patch.yml`。
- 性质：`omni-agent` 的 `@deepseek-ai/dsh-compaction-basic` 同时声明 `compactionRetries: 0`、`headroomTokens: 24576` 与 `maxTokens: 24576`。
- 属性用例：`plugins/scripts/verify-agent-presets.test.mjs`
- 撤回后失败：仅撤回 `plugins/scripts/build-agent-presets.mjs` 并重新生成预设后运行 `node --test plugins/scripts/verify-agent-presets.test.mjs`，报错 `agent.cordis.yml compaction-basic must configure headroomTokens: 24576`（12 pass / 1 fail，退出码 1）。
- 恢复后通过：恢复 `plugins/scripts/build-agent-presets.mjs` 并重生成预设后重跑 `node --test plugins/scripts/verify-agent-presets.test.mjs`，13/13 用例全部通过，退出码 0。

### omnimux-market 动态专家 compaction-basic 预留余量过大

- 输入范围：市场动态专家运行时 `buildExpertPresetDocument` 构建出的 `default-expert` 与全量注册专家预设文档。
- 性质：动态专家 `compaction-basic` 配置始终显式设置 `compactionRetries: 0`、`headroomTokens: 24576` 与 `maxTokens: 24576`。
- 属性用例：`plugins/plugins/omnimux-market/src/tests/expert-tool-scope.test.ts`
- 撤回后失败：仅撤回 `plugins/plugins/omnimux-market/src/expert-runtime.ts` 并构建后运行 `node --test plugins/plugins/omnimux-market/lib/tests/expert-tool-scope.test.js`，报错 `default-expert must set headroomTokens: 24576`（7 pass / 1 fail，退出码 1）。
- 恢复后通过：恢复 `plugins/plugins/omnimux-market/src/expert-runtime.ts` 并构建后重跑 `node --test plugins/plugins/omnimux-market/lib/tests/expert-tool-scope.test.js`，8/8 用例全部通过，退出码 0。

### workflow_director 对外参数 Schema 膨胀与运行态嵌套校验

- 输入范围：`workflow_director` 工具对外暴露的 `parameters` 六分支结构、序列化字符长度，以及携带未知嵌套字段 `objects: [{ badField: true }]` 的 `save` 调用载荷。
- 性质：发布态 Schema 保持六动作 `oneOf` 严格分支、`save.properties.scene` 的 22 个顶层键及 `additionalProperties: false`，序列化总长控制在 3000 字符以内，同时运行态仍拒绝非法嵌套场景载荷。
- 属性用例：`plugins/plugins/omnimux-workflow/src/workflow/agent/directorTools.test.mjs`
- 撤回后失败：仅撤回 `plugins/plugins/omnimux-workflow/src/workflow/agent/directorTools.ts` 后运行 `node --test plugins/plugins/omnimux-workflow/src/workflow/agent/directorTools.test.mjs`，报错 `AssertionError [ERR_ASSERTION]: workflow_director schema exceeded 3000 chars budget: 33065`（16 pass / 1 fail，退出码 1）。
- 恢复后通过：恢复 `plugins/plugins/omnimux-workflow/src/workflow/agent/directorTools.ts` 后重跑 `node --test plugins/plugins/omnimux-workflow/src/workflow/agent/directorTools.test.mjs`，17/17 用例全部通过，退出码 0。

### clip_edit 对外参数 Schema 膨胀与运行态严格校验

- 输入范围：`clip_edit` 发布态参数序列化长度，以及包含未定义字段或受禁动作表达式字段 `sourceCode` 的 `operations` 调用载荷。
- 性质：`clip_edit` 对外参数序列化长度控制在 3000 字符以内，同时 `execute()` 仍运行完整 `validateValue` 校验并按 `invalid-json` 与 `motion-expression-denied` 拒绝非法参数。
- 属性用例：`plugins/plugins/omnimux-clip/src/tools-modules.test.js`
- 撤回后失败：仅撤回 `plugins/plugins/omnimux-clip/src/tools.js` 后运行 `node --test plugins/plugins/omnimux-clip/src/tools-modules.test.js`，报错 `AssertionError [ERR_ASSERTION]: clip_edit schema exceeded 3000 chars budget: 29759`（4 pass / 1 fail，退出码 1）。
- 恢复后通过：恢复 `plugins/plugins/omnimux-clip/src/tools.js` 后重跑 `node --test plugins/plugins/omnimux-clip/src/tools-modules.test.js`，5/5 用例全部通过，退出码 0。

### 媒体提交工具跨模态冗余字段注入

- 输入范围：分别挂载的 `omnimux_image_submit`、`omnimux_video_submit`、`omnimux_audio_submit` 工具定义与跨模态专属参数键集合。
- 性质：每个媒体提交工具仅声明对应模态的专属参数字段（例如图片不包含 `image_tail`、`audioTrack`、`style`、`instrumental`、`speed`；音频不包含 `image_tail`、`aspectRatio`、`resolution`、`fileUrl`），且三工具参数序列化总量不超过 9500 字符。
- 属性用例：`plugins/plugins/omnimux/src/media/mount.test.js`
- 撤回后失败：仅撤回 `plugins/plugins/omnimux/src/media/mount.js` 后运行 `node --test plugins/plugins/omnimux/src/media/mount.test.js`，报错 `AssertionError [ERR_ASSERTION]: omnimux_image_submit must omit image_tail`（14 pass / 1 fail，退出码 1）。
- 恢复后通过：恢复 `plugins/plugins/omnimux/src/media/mount.js` 后重跑 `node --test plugins/plugins/omnimux/src/media/mount.test.js`，15/15 用例全部通过，退出码 0。
