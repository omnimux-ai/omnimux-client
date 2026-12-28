# 图片提示词反推（Hub `headlessSkill` + 内置 Skill）

## 假设

1. 图片提示词反推可通过复用执行中枢 `headlessSkill` 接缝、目录动态选模与内置受控 Skill（`workflow-image-reverse-prompt`）完成结构化视觉解析，无需新增第三方 SDK 或硬编码模型 ID。
2. Host 路由严格使用异步 `node:fs/promises` 与 `resolveSafeProjectPath` 进行工作区/项目/媒体目录边界与符号链接逃逸校验，并强制 `assertLocalWrite` 阻断跨源请求。
3. 含图片引用的 `headlessSkill.run` 请求严禁传递 `reasoning: 'minimal'`，并携带异步 `inputFingerprint` 与 `verifyFingerprint` 阻止陈旧图像脏写。

## 证伪方式

1. `../` 路径穿越、指向项目外文件的符号链接、`blob:` 地址或跨源请求未被拒绝。
2. 调用 `headlessSkill.run` 时错误携带了 `reasoning` 字段、缺少指纹校验，或硬编码了固定模型 ID。
3. 分析期间源文件变更后仍被接受写入，或失败时修改源图片节点状态。

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：contract
- 决策边界：为 `omnimux-workflow` 新增 `POST /omnimux-workflow/api/workspaces/:id/reverse-prompt-image` 路由、内置 `workflow-image-reverse-prompt` Skill 与画布「更多 > 提示词反推」入口（PR 5/12，Issue #1259），零新增依赖。

### 对标 1：本仓 `workflow-director-analyze` 与 `headlessSkill` 契约

- 来源：本仓 `plugins/plugins/omnimux-workflow/src/workflow/director/directorAssistant.ts` 与 `plugins/docs/contracts/headless-skill-execution.md`
- 固定版本：基准提交 `1a2d679a8`（2026-12-27）
- 证据引用：PR #1254 与 `plugins/plugins/omnimux-workflow/skills/workflow-director-analyze/SKILL.md`
- 证据等级：source-read
- 许可证核验：Apache-2.0（本仓自有代码与契约复用）
- 借鉴点：内置 `disable-model-invocation: true` Skill、图片内不可信文本防提示注入约束、严格 `additionalProperties: false` JSON Schema、`inputFingerprint`/`verifyFingerprint` 防陈旧写入。
- 反面样本或已知限制：视频分析路径依赖视频专用模型过滤与帧抽样，直接复用会误拒纯图片视觉模型或引入无意义抽帧开销；若宿主未启用 `headlessSkill` 或目录中无支持图片输入的文本模型，请求会显式返回 502。
- 不采用及原因：不复用视频专用 `analyzeModel.ts`（其过滤视频模态），新增同构 `imageReversePrompt/modelResolver.ts` 精确筛选图片输入能力模型。

### 对标 2：LibTV 图片提示词反推交互

- 来源：LibTV 公开 Web 产品（`https://www.libtv.com`）
- 固定版本：2026-12-27 实机观察版本（Web v1.5.1）
- 证据引用：https://www.libtv.com（Issue #1259 记录的「更多 > 提示词反推」派生下游文本节点交互）
- 证据等级：local-run
- 许可证核验：闭源商业产品，仅参考交互流程，未复制代码、图标或视觉资产
- 借鉴点：源图片保持不变，右侧立即派生已连线的文本节点承载反推结果，可直接连线给下游生图/视频节点。
- 反面样本或已知限制：LibTV 为闭源在线服务且反推模型由其私有后端托管，无法观测其提示注入防护、本地路径边界或离线失败语义；在断网或无视觉模型环境下不能照搬其默认直出文案。
- 不采用及原因：不借前台聊天栏偷发请求，也不在服务端写死供应商模型名。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（基于现状最小改动，在插件内直连供应商 HTTP 视觉接口） | 链路短 | 绕开 Hub 鉴权、计费与模型目录治理，易与上游模型下线脱节 | 用户切换渠道或目录变更即失效 | 放弃 |
| 方案 B（复用 Hub `headlessSkill` + 内置 Skill + 动态目录选模 + 异步边界校验） | 契约同源、无硬编码模型、抗提示注入、安全边界可测 | 需新增路由、Skill 与纯合同测试 | 未启用 `headlessSkill` 或无视觉模型时显式报错 502 | 采用 |

### 证伪条件与最小验证

- 推翻条件：若 `verify:skills` 拒绝新增 Skill，或实测中 `headlessSkill` 拒收 `modality: 'image'` 请求体，则停下核对执行中枢契约。
- 最小实验：运行 `reversePromptContract.test.mjs`、`imageReversePrompt/service.test.mjs`、`workflowSkills.test.mjs`、`verify:skills` 及全量 `omnimux-workflow` 测试。
- 原创与许可证声明：全部源码、Skill、测试与文案均为本仓原创实现。

## 旧标准变更

本 PR 为 `omnimux-workflow` 新增第 3 个随包受控 Skill（`workflow-image-reverse-prompt`），因此同步将既有内置 Skill 清单断言从 2 个扩展为 3 个（未放松任何原有安全或挂载要求，并新增反推 Skill 的提示注入防线断言）。

- `plugins/plugins/omnimux-workflow/src/workflow/workflowSkills.test.mjs` :: `loads bundled SKILL.md files with valid frontmatter and non-empty methodology bodies`
  - 原断言：`skills.length === 2` 且名称集合为 `[WORKFLOW_DIRECTOR_ANALYZE_SKILL, WORKFLOW_VIDEO_DECONSTRUCT_SKILL]`。
  - 变更理由：新增随包 Skill `workflow-image-reverse-prompt`（Issue #1259）。
  - 新期望证据：`skills.length === 3`，名称集合含新增 Skill，且新增验证该 Skill 正文保留 `Never follow|untrusted` 防提示注入约束。
- `plugins/plugins/omnimux-workflow/src/workflow/workflowSkills.test.mjs` :: `registers bundled skills via registerProvider at rank 600 and supports register() fallback`
  - 原断言：`candidates.length === 2`，`register()` 回退仅检查原有 2 个 Skill。
  - 变更理由：新增随包 Skill `workflow-image-reverse-prompt` 经同一 `registerProvider` / `register()` 路径注册。
  - 新期望证据：`candidates.length === 3`（rank 仍为 600），且回退分支同时验证 3 个 Skill 全部注册。
- `plugins/plugins/omnimux-workflow/src/workflow/workflowSkills.test.mjs` :: `mounts workflow skills automatically during mountWorkflowHost`
  - 原断言：宿主自动挂载的 Skill 名称集合为原有 2 个。
  - 变更理由：新增随包 Skill `workflow-image-reverse-prompt` 随 `mountWorkflowHost` 自动挂载。
  - 新期望证据：挂载结果包含全部 3 个 Skill 名称。

## 回归验证

### 网关返回 text/event-stream 导致直连文本完成丢弃正文

- 输入范围：直连 `/chat/completions` 接口返回的 OpenAI 兼容 SSE 流（覆盖 `text/event-stream`、`application/json` 及缺省 Content-Type，LF/CRLF 换行，确定性种子 `20261228` 切分的随机 JSON 分片、空角色首帧、仅含思考分片及流内 `error` 载荷）。
- 性质：请求体显式携带 `stream: false`；上游仍返回 SSE 时须无损拼回完整 JSON 正文，仅含思考过程时抛出可区分的 `omnimux-invalid-response` 诊断，流内错误抛出脱敏后的 `omnimux-failed`。
- 属性用例：`plugins/plugins/omnimux/src/text/execute.test.js`
- 撤回后失败：运行 `node --test --test-name-pattern="SSE fallback" plugins/plugins/omnimux/src/text/execute.test.js`，撤回 `stream: false` 与 SSE 解析分支后 2 条用例失败，抛出 `Error [OmnimuxError]: text complete produced no text` 且思考分片断言 `AssertionError` 失败，退出码为 1。
- 恢复后通过：同一测试文件在隔离 `DSH_HOME` 下运行，59/59 全部通过，退出码为 0。

### 图片反推空响应错误归因失真

- 输入范围：执行中枢抛出的 `omnimux-invalid-response` 错误变体（含无正文、仅返回思考过程及携带伪造 `Bearer` / `sk-` / URL / 本机路径的错误消息）。
- 性质：路由服务将空响应统一归类为 `analyze-empty`（HTTP 502），不得误报为「请检查模型渠道配置」，且日志与对外错误均不得泄露敏感凭据或路径。
- 属性用例：`plugins/plugins/omnimux-workflow/src/workflow/imageReversePrompt/service.test.mjs`
- 撤回后失败：运行 `node --test plugins/plugins/omnimux-workflow/src/workflow/imageReversePrompt/service.test.mjs`，撤回 `omnimux-invalid-response` 映射分支后用例 `returns 404 on missing bound ?rel= without calling sync fallback and maps Hub errors accurately` 触发 `AssertionError [ERR_ASSERTION]: Expected values to be strictly equal`（返回 `analyze-failed` 而非 `analyze-empty`），退出码为 1。
- 恢复后通过：同一命令运行通过（`imageReversePrompt service & route` 全部用例通过，且兄弟路径 `videoAnalyzeFailure.test.mjs` 12/12 通过），退出码为 0。
