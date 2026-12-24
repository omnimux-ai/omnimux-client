# Spec: 视频复刻理解融合、计划与方言校验扩展、断点续跑、用户记忆与全链路技能同步（Phase 3C，#1165）

## 问题与范围

Phase 3A（#1156 / #1159）与 Phase 3B（#1161 / #1163）已落地容器取证、确定性画面/节奏/叠加框/复用镜取证、11 类转场、自适应接触表与 `VIDEO.md` IR、`video_compare` 量化差异评分与 `reveal_slowmo`、叠加层清除 `video_clean_region`、动作驱动分段/严格拼接 `video_drive_prep`、纯 JS 音频取证 `audio_analyze` 与可选 ONNX 分轨 `audio_stems`。对照 `JuneYaooo/rea-video@80deb2b4`，收官阶段（Phase 3C）仍缺 4 块闭环能力：

1. **`video_analyze` 与确定性取证结果未融合、缺乏反幻觉护栏**：LLM 理解结果尚未消费 `video_forensics` / `audio_analyze` 的客观证据（平台转码、AIGC 声明、24→30 重复帧、复用镜、转场、光线色板与人声/BGM 置信 caveat），也缺少无看图模型降级、单镜头 AI 反方证据与低置信度封顶（`<= 0.7`、`unconfirmed: true`）。
2. **复刻计划 Schema 与模型方言 Lint 覆盖不足**：缺少 `sameClipAs` 复用镜（免重复付费生成）、`imageReviewDecision`/`imageReviewReason` 视觉复核判定、`transitionIn` 转场类型、`stillMotionParams` 静图推拉参数、`forensicsRef`/`audioPlan` 引用，以及 `minimax`/`hailuo`、`sora`、`vidu`/`pixverse`/`wan`、`kling` 多图角色分段等方言检查。
3. **缺少零依赖异步断点续跑状态机与仅用户确认可写的纠偏记忆**：长任务中断后无法幂等续跑、混合管理用户自备素材（`product-real`/`screen-capture`/`film-footage`）与复用镜并输出 `status.md`；也缺少严格门控（必须显式用户确认）的纠偏/偏好存储与评测集导出能力。
4. **相关技能文档尚未对齐 Phase 3A-3C 全量工具与契约**：`video-analyze`、`video-reverse-prompt`、`replicate-viral-video`（含新建 `references/06-forensics-review-and-memory.md`）、`ugc-ad-replicate` 与 `clip-recreate` 需统一引用新能力、守住 `<= 140 行 / 11,000 字节` 渐进式披露预算并清除中文中点（`·`）。

**Phase 3C 边界**：
- 不改动 `omnimux-video` 顶层工具数量（维持 4 工具，总描述字符数 `<= 8,644.9`）。
- 严禁把原片像素作为缺失或非法镜头的占位素材混入成片（`replication_state.mjs` 对缺失或未就绪段显式标记 `blocked_need_user_media` / `pending`）。
- 严禁在无显式用户确认（`--confirmed-by-user` / `{ confirmedByUser: true }`）时自动写入 `replication_memory.mjs` 纠偏或偏好记录。
- 全部新增脚本（`replication_state.mjs`、`replication_memory.mjs`）保持零第三方 npm 依赖，使用 `node:fs/promises` 异步原子写入（临时文件 + `rename`），不引入新运行时依赖、不新增第三方编辑器导出或 PDF 报告。

## 假设

1. 将 `VIDEO_ANALYZE_SCHEMA` 的新增字段全部设为可选并保持既有必填键与 `additionalProperties: false`，在未传 `forensics` 与 `audioAnalysis`（且非 `no_visual_model`）时直接原样返回 `data` 与既有 Markdown 投影，可完全向后兼容既有调用方与测试断言。
2. `formatForensicsContext` 与 `fuseForensicsWithAnalysis` 均为纯函数且不修改入参对象，可在真实 Hub `headlessSkill` 调用与离线单测中复用同一融合口径。
3. `replication_state.mjs` 以 `video-replication-plan.json` 为真源，按 `sameClipAs` 复用前序镜头、对真实素材类标记 `blocked_need_user_media`、对缺失/空文件直接 fail-closed，足以支持断点续跑与混合剪辑而无原片混入风险。
4. `replication_memory.mjs` 默认存储于 `$OMNIMUX_REPLICATION_MEMORY_DIR` 或 `$DSH_HOME/video-replication/memory`（显式缺失且无传入目录时报错而非静默写仓内），并强制检查用户确认标记，可隔离 Agent 猜测与真实用户纠偏。

## 证伪方式

1. `plugins/plugins/omnimux-video/src/understand/understand-phase3c.test.js`：验证 `formatForensicsContext` 字段输出、`fuseForensicsWithAnalysis` 不修改入参、未传取证时原样透传、转码无硬证据降置信并标 `unconfirmed`、单镜头无 AI 破绽封顶 `<= 0.7` 且附反方证据、`no_visual_model` 保留确定性标签并附免责声明、`same_clip_as`/`transition_in`/`lighting`/`color_grade` 融合，以及 `renderAnalyzeMarkdown` 在无新字段时保持旧版输出不变。
2. `plugins/plugins/omnimux-market/src/tests/skill-plan-validators.test.ts`：验证计划校验器新增 `sameClipAs`（存在性、非自指、严格前序、禁链式、禁入 `generationUnits`）、`imageReviewDecision`（`override` 必填原因、`unconfirmed` 告警）、`transitionIn`、`minimax`/`hailuo`/`sora`/`vidu`/`pixverse`/`wan`/`kling` 方言 lint；并实测 `replication_state.mjs`（幂等 `init`、`--reset`、`reused`、`blocked_need_user_media`、缺失/空文件报错、原子写 `status.md`）与 `replication_memory.mjs`（无确认标记 fail-closed、11 类校验、精确 `sourceHash` 与 `>= 2` 高频模式检索、`export-eval` JSON/YAML）。
3. 全套本地门禁与校验：`corepack pnpm --dir plugins run build:all`、`node --test plugins/plugins/omnimux-video/src/**/*.test.js`、`corepack pnpm --filter omnimux-market test`、`verify:no-cycles`、`verify:skills`、`verify:skill-kernel`、`verify:tools`、`verify:silent-catch:diff`、`verify:plugin-load`、`verify-license-consistency.mjs`、`verify-decision-research.mjs`、`verify-test-standard-declarations.mjs`、`node scripts/bundle-lock.mjs --check` 与 `node scripts/workspace-check.mjs --check`。

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：architecture、contract、workflow
- 决策边界：补齐 `omnimux-video` `video_analyze` 取证融合与防幻觉规则、`replicate-viral-video` 计划 Schema/方言 lint、异步断点续跑状态机、用户确认门控记忆脚本，以及 5 个相关视频复刻技能与文档同步；不修改顶层工具数、不引入原片混剪或自动猜写记忆。

### 对标 1：JuneYaooo/rea-video

- 来源：https://github.com/JuneYaooo/rea-video
- 固定版本：80deb2b46c09242aa3bf20fcd2ba65beb84c0345
- 证据引用：https://github.com/JuneYaooo/rea-video/blob/80deb2b46c09242aa3bf20fcd2ba65beb84c0345/skills/rea-video/references/review.md 、https://github.com/JuneYaooo/rea-video/blob/80deb2b46c09242aa3bf20fcd2ba65beb84c0345/skills/rea-video/references/memory.md 、https://github.com/JuneYaooo/rea-video/blob/80deb2b46c09242aa3bf20fcd2ba65beb84c0345/skills/rea-video/references/remake.md 、https://github.com/JuneYaooo/rea-video/blob/80deb2b46c09242aa3bf20fcd2ba65beb84c0345/skills/rea-video/SKILL.md
- 证据等级：source-read
- 许可证核验：Apache-2.0；仅借鉴看图复核融合规则（转码失效噪声证据、单镜头反方证据、无看图模型禁推翻确定性标签）、用户显式纠偏记忆与评测样本导出设计、断点续跑与混合自备素材状态跟踪流程，以及模型方言差异规则。全部代码、Schema、脚本与中文技能文案均为 OmniMux 原创实现。
- 借鉴点：硬证据优先级（AIGC 标识 + 24→30 重复帧高于主观“看着真”）；单镜头无明确 AI 破绽时封顶 `0.7` 并标待确认；复用镜 `sameClipAs` 去重免生；只记用户明确纠偏并支持 `export-eval` 评测样本导出；`status.md` 逐镜追踪生成/复用/待用户素材状态。
- 不采用及原因：不把原片作为缺失镜头占位混剪进最终成片（违反 OmniMux 复刻真实性边界）；不把 `prefs` 或 `correct` 自动改写底层分类权重（须人工评测后迭代）；不引入第三方外部编辑器导出格式（ChatCut / capsule-cinema 等）或 Chrome PDF 报告；不硬编码静态模型时长/价格表（统一走 `omnimux_models_list`）。
- 反面样本或已知限制：当前 `fuseForensicsWithAnalysis` 依据确定性规则和文本破绽提示封顶置信度，无法替代多模态看图模型直接检视像素瑕疵；`replication_memory.mjs` 默认仅本机持久化，不做跨设备云同步。

### 对标 2：OmniMux 既有视频理解与市场技能基线

- 来源：plugins/plugins/omnimux-video 与 plugins/plugins/omnimux-market
- 固定版本：2586ccc49bcc71b060e6e3d5311cbeec378709c9
- 证据引用：plugins/plugins/omnimux-video/src/understand/analyze.js 、plugins/plugins/omnimux-video/src/understand/schemas.js 、plugins/plugins/omnimux-market/catalog/skills/replicate-viral-video/scripts/validate_video_replication_plan.mjs 、plugins/plugins/omnimux-market/catalog/kernel-checksums.json
- 证据等级：source-read
- 许可证核验：仓内自有源码（AGPL-3.0 / MIT）
- 借鉴点：沿用严格 `additionalProperties: false` 结构化输出契约、`headlessSkill` 解耦调用、`validate_video_replication_plan.mjs` 零依赖 CLI 预检门禁及 `kernel-checksums.json` 跨仓内核校验。
- 不采用及原因：不在 `omnimux-video` 内直接持久化用户记忆文件（记忆由技能脚本按需调用且严格受用户确认门控，避免污染运行时插件数据边界）。
- 反面样本或已知限制：`ugc-ad-replicate/SKILL.md`（9,943 B）与 `clip-recreate/SKILL.md`（10,095 B）距 `11,000 B` 门禁上限较近，同步新增工具引用需精简措辞控制字节数；`omnimux-video` 工具描述基线为 `7,760` 字符（上限 `8,644.9`）。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 0（保持现状，最小改动：保留 Phase 3B 运行时能力，不做理解融合、状态机、记忆与技能同步） | 零新代码改动 | 确定性取证与音频 caveat 无法传给 `video_analyze`；复刻计划无法表达复用镜与复核判定；无断点续跑或纠偏记录；技能文档与已交付工具脱节 | 转码短视频仍易被模型误判高置信度实拍/AI；长片中途失败需从头重跑；Agent 会遗忘已完成的用户纠偏 | 放弃 |
| 方案 A（把状态机与记忆做进 `omnimux-video` 新顶层工具） | 无需调 CLI 脚本 | 突破 `omnimux-video` 工具预算上限（`8,644.9` 字符）并增加每次对话上下文税，且需改插件数据目录权限 | 即使纯剪辑会话也背负记忆工具描述开销；难以与 `replicate-viral-video` 市场技能独立演进 | 放弃 |
| 方案 B（允许 Agent 自动将猜测写入纠偏记忆，缺段时用原片占位续跑） | 自动化程度看似更高 | 错误猜测自我强化污染后续复刻；原片混剪违反真实性与版权红线 | 单次误判被写入记忆后，同类实拍/定格视频反复错分流；缺段成片被误认为全量复刻成品 | 放弃 |
| 方案 C（纯函数融合进 `video_analyze` + 计划/方言校验扩展 + 零依赖异步状态机与用户确认门控记忆脚本 + 5 技能同步） | 零新 npm 依赖、工具数不变、向后兼容既有契约、防幻觉与真实性 fail-closed | 技能文件字节预算紧凑，需同步维护 `kernel-checksums.json` 与 `bundle.lock.json` | 无看图模型时只能保留取证倾向并提示待复核；用户未传确认标记时记忆写入显式报错 | 采用 |

### 证伪条件与最小验证

- 推翻条件：未传取证时破坏 `result.data === ANALYZE_DATA` 引用等价性、转码/单镜头 AI 防幻觉封顶失效、`sameClipAs` 允许自指/环/链或入 `generationUnits`、`replication_state.mjs` 在缺失或空文件时静默继续或混入原片、`replication_memory.mjs` 在无用户确认标记时落盘、任一技能超出 `140 行 / 11,000 字节` 或 `omnimux-video` 工具字符超限。
- 最小实验：`understand-phase3c.test.js`、`skill-plan-validators.test.ts`、全套 `omnimux-video` / `omnimux-market` 单测、以及仓库静态/契约/锁文件门禁。
- 原创与许可证声明：本任务新增与修改的代码、Schema、脚本、测试与文档均为 OmniMux 原创实现，仅参考 Apache-2.0 项目的算法与流程设计。

## 涉及文件与验收清单

- `specs/video-replication-phase3c.spec.md`（新增）
- `plugins/plugins/omnimux-video/src/understand/schemas.js`
- `plugins/plugins/omnimux-video/src/understand/analyze.js`
- `plugins/plugins/omnimux-video/src/index.js`
- `plugins/plugins/omnimux-video/skills/video-analyze/SKILL.md`
- `plugins/plugins/omnimux-video/skills/video-reverse-prompt/SKILL.md`
- `plugins/docs/contracts/plugin-agent-tools-inventory.md`
- `plugins/plugins/omnimux-market/catalog/skills/replicate-viral-video/schemas/video-replication-plan.schema.json`
- `plugins/plugins/omnimux-market/catalog/skills/replicate-viral-video/scripts/validate_video_replication_plan.mjs`
- `plugins/plugins/omnimux-market/catalog/skills/replicate-viral-video/scripts/replication_state.mjs`（新增）
- `plugins/plugins/omnimux-market/catalog/skills/replicate-viral-video/scripts/replication_memory.mjs`（新增）
- `plugins/plugins/omnimux-market/catalog/skills/replicate-viral-video/references/06-forensics-review-and-memory.md`（新增）
- `plugins/plugins/omnimux-market/catalog/skills/replicate-viral-video/SKILL.md`
- `plugins/plugins/omnimux-market/catalog/skills/replicate-viral-video/references/01-deconstruct-and-brief.md`
- `plugins/plugins/omnimux-market/catalog/skills/replicate-viral-video/references/02-route-and-asset-plan.md`
- `plugins/plugins/omnimux-market/catalog/skills/replicate-viral-video/references/03-clip-assembly-and-qa.md`
- `plugins/plugins/omnimux-market/catalog/skills/replicate-viral-video/references/05-model-prompt-lint.md`
- `plugins/plugins/omnimux-market/catalog/skills/ugc-ad-replicate/SKILL.md`
- `plugins/plugins/omnimux-clip/skills/clip-recreate/SKILL.md`
- `plugins/plugins/omnimux-market/catalog/kernel-checksums.json`
- `plugins/plugins/omnimux-video/src/understand/understand-phase3c.test.js`（新增）
- `plugins/plugins/omnimux-market/src/tests/skill-plan-validators.test.ts`
- `bundle.lock.json`
