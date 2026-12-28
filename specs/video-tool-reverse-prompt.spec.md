# 视频节点提示词反推工具

- 关联工单：#1307
- 基准提交：`310d6c550`

## 背景与目标

为无限画布视频节点新增「提示词反推」工具（视频工具栏系列 PR 6/11），通过 Hub `headlessSkill` 调用现有 `workflow-video-deconstruct` 技能新增的 Mode 3（视频提示词反推模式），根据视频实际画面、运镜、光影与音频输出结构化提示词，并在右侧创建独立文本节点（`materialType: 'text'`、`origin: 'video_reverse_prompt'`）供直接编辑或作为生成提示词复用。源视频节点保持零侵入。

## 假设

1. **复用既有技能名 `workflow-video-deconstruct`**：在现有 `SKILL.md` 中增量补充 Mode 3（含反提示注入与严格 JSON Schema 约束），不新增技能目录名，避免扩散修改跨仓技能治理清单。
2. **严格契约与无硬编码模型**：分析模型通过 `resolveVideoAnalyzeModel` 从实时目录获取；失败时显式返回可操作错误（`502 analyze-model-unavailable`），禁止写死模型 ID 或静默降级。
3. **严格路径范围与全程异步校验**：本地视频路径统一限制在项目根、工作区目录与媒体目录内（`resolveSafeProjectPath` 拦截越界与软链接），仅当外部导入节点与工作区已存节点记录完全匹配且非软链接时放行；远端 URL 复用 `@omnimux/host-kit` 的 `isPrivateHostname` 拦截内网、回环、元数据与保留 IP 段；指纹校验使用异步 `node:fs/promises` `stat`（零同步 `fs` I/O），配合 `verifyFingerprint` 防止分析期间源文件被替换。
4. **统一派生任务契约**：在 `lineageOrigins` 中激活 `video_reverse_prompt: 'text'`，在 `derivedTaskActivity` 与 `toolbarDerivedTaskContract` 中登记；文本卡片支持失联自愈与就地重试。

## 证伪方式

1. 跨来源请求未返回 403、非法工作区未返回 400、找不到视频未返回 404、`blob:`/`file:` 地址、工作区外本地路径、软链接逃逸或内网/元数据 URL 未返回 400。
2. 未配置 `headlessSkill` 或实时目录无可用视频理解模型时仍返回 200 或伪造结果。
3. `headlessSkill` 返回空 `prompt` 或非对象时未返回 `502 analyze-empty`，或调用前后视频文件指纹变化未返回 `409 stale-input`。
4. 点击「提示词反推」修改了源视频节点，或连续两次点击生成的文本节点坐标重叠，或重试时未清空旧 `content`/`executionError`。

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：contract
- 决策边界：仅在 `omnimux-workflow` 扩展 `workflow-video-deconstruct/SKILL.md`（Mode 3）、新增 `POST /api/workspaces/:workspaceId/reverse-prompt-video` 接口、共享纯契约、下游文本节点规划器与工具栏注册项；不新增技能名、不改动 `omnimux-video` 与跨仓技能治理文件。

### 对标 1：仓内图片提示词反推 `imageReversePrompt`（PR #1285）

- 来源：`plugins/plugins/omnimux-workflow/src/shared/imageTools/reversePromptContract.ts`、`plugins/plugins/omnimux-workflow/src/workflow/routes/imageReversePromptRoutes.ts`、`plugins/plugins/omnimux-workflow/src/workflow/imageReversePrompt/`
- 固定版本：`310d6c550`
- 证据引用：`src/shared/imageTools/reversePromptContract.ts:1-125`、`src/workflow/routes/imageReversePromptRoutes.ts:15-67`、`src/workflow/imageReversePrompt/service.ts:111-283`
- 证据等级：source-read
- 许可证核验：仓内自有代码，直接复用。
- 借鉴点：沿用纯共享契约（Schema + 输入构造 + 规范化 + 文本格式化）、结构化响应体、明确错误码映射与反提示注入规则。
- 不采用及原因：不照搬图片专用的 `composition` 字段与新技能注册流程；视频反推改用 `camera_motion` 并复用既有 `workflow-video-deconstruct` 技能，避免扩大跨仓治理改动面。
- 反面样本或已知限制：独立新技能若漏改 `cross-repo-skill-governance.*`、`plugins.registry.json` 与 `dsh.manifest.json` 会直接阻断治理门禁。

### 对标 2：仓内视频结构化拆解 `videoDeconstruct`

- 来源：`plugins/plugins/omnimux-workflow/src/workflow/videoDeconstruct/`
- 固定版本：`310d6c550`
- 证据引用：`service.ts:285-350`、`videoAnalysisSchema.ts:1-130`
- 证据等级：source-read
- 许可证核验：仓内自有代码，直接复用。
- 借鉴点：复用 `WORKFLOW_VIDEO_DECONSTRUCT_SKILL`、`resolveVideoAnalyzeModel`、`describeVideoAnalyzeModelFailure`、`describeVideoAnalyzeFailure` 与 `headlessSkill.run` 契约。
- 不采用及原因：不直接复用 `computeMediaInputFingerprint`（内部使用同步 `existsSync`/`statSync`），避免违反 Host 零同步 `fs` I/O 约束；改为在 `videoReversePrompt/service.ts` 编写异步 `stat` 指纹函数。
- 反面样本或已知限制：`videoDeconstruct` 目标产物是 `.htable` 表格，而反推提示词的目标是可编辑文本节点，须走独立的 `materialType: 'text'` 派生规划器。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（基于现状最小改动：新建独立 `workflow-video-reverse-prompt` 技能并复用 `videoDeconstruct` 表格流程） | 提示词与拆解表格完全分离 | 需修改 5 处跨仓技能治理文件，且同步 `statSync` 与表格产物不符合文本节点场景 | 跨仓治理清单漏同步导致门禁失败，且用户难以一键复制/继续编辑提示词 | 放弃 |
| 方案 B（复用既有 `workflow-video-deconstruct` 增加 Mode 3，新增异步视频反推路由并输出独立文本节点） | 零跨仓治理扩散、全程异步 I/O、输出可编辑文本节点与统一重试 | 需在 `SKILL.md` 内清晰区分各任务模式与字段 | 实时目录无可用视频分析模型时须显式报错引导配置 | 采用 |

### 证伪条件与最小验证

- 推翻条件：复用 `workflow-video-deconstruct` 导致既有拆解/分镜单测回归失败，或异步指纹校验无法拦截文件变更。
- 最小实验：单测 mock `headlessSkill` 验证正常响应、空结果 502、无模型 502、缺失服务 502、指纹变化 409、跨来源 403、非法工作区 400、下游文本节点连续两次零重叠与重试清空旧内容；同步跑 `workflowSkills.test.mjs` 确认无回归。
- 原创与许可证声明：全部为仓内原创实现，未复制第三方代码或视觉资产。

## 旧标准变更

- `plugins/plugins/omnimux-workflow/src/canvas/editor/utils/toolbarDerivedTaskContract.test.mjs` :: `TOOLBAR_DERIVED_ACTION_REGISTRY: 覆盖全部 16 个工具栏派生操作并满足统一契约`
  - 原断言：`TOOLBAR_DERIVED_ACTION_REGISTRY.length === 16` 且 `ids.size === 16`。
  - 变更原因：新增第 17 个工具栏派生操作 `reverse-prompt`（`origin: 'video_reverse_prompt'`），严格遵守既有 `always-create`、`buttonShowsTaskStatus: false`、`sourceNodeMutation: 'none'` 与 `immediate` 契约。
  - 新期望证据：更新期望数量为 `17`，并继续校验与 `DERIVED_TASK_ORIGINS` 完全一致及全部统一契约字段。
