# 修复 headlessSkill 视频任务默认 120s 超时与阶段归因缺失

- 基准提交：`5a144ebd0135ea56863ef9483176273a49fb0156`

## 背景与根因

1. `video_analyze` 经 Hub `headlessSkill.run` 执行时，线上复现 `Error: Headless skill "video-analyze" timed out after 120000ms`（总耗时 `120018ms`，随后触发通用 shell `python3/ffmpeg` 绕行）。
2. `plugins/plugins/omnimux/src/headless/execute.js` 中的 `DEFAULT_TIMEOUT_MS = 120_000` 对 `text`、`image`、`video` 全部模态一视同仁，且用同一个壁钟计时器串联 `resolving-skill`、`preparing-media`（大视频多档 FFmpeg 压缩，`video_inline_analysis_prepare` 自身上限 `600_000ms`）、`executing`（`stream: false` 内联视频推理，如 `gemini-4-carbon`）与 `repairing-schema`（二次修复调用），视频压缩耗时与高延迟视频推理叠加后易在 `120s` 被提前中止。
3. 超时错误仅输出 `Headless skill "<name>" timed out after <ms>ms`（`runCompletion` 兜底路径甚至仅输出 `Headless skill timed out`），未携带超时阶段（`preparing-media` / `executing` / `repairing-schema`）、模态、实际模型或可执行建议，`details` 为空；`omnimux-video` 的 `mapHubError` 透传该消息时，上游与调用方无法区分 FFmpeg 准备超时、模型推理超时与结构修复超时。
4. 说明：复现样本未包含原片字节数、模型分阶段耗时或线上网关时延，无法仅凭代码推断该次调用中具体是媒体准备阶段还是 `gemini-4-carbon` 推理阶段耗尽 `120s`；上述单计时器挤压与 `120s` 硬顶为源码确证根因。

## 假设与方案

- 决策级别：L1（收口 Hub `headlessSkill` 缺省超时分档与错误归因契约，不改变工具 Schema、路由策略或显式 `timeoutMs` 语义）
- 决策类型：bugfix
- 方案：
  1. 在 `plugins/plugins/omnimux/src/headless/execute.js` 新增 `DEFAULT_VIDEO_TIMEOUT_MS = 300_000`（对齐 `video_forensics` / `video_survey` / `video_scene_detect` 与 Node 默认 `headersTimeout`）与 `DEFAULT_MEDIA_PREP_TIMEOUT_MS = 180_000`，以及 `resolveDefaultTimeoutMs(modality)`：`text`/`image` 保持 `120_000ms`，`video` 提升至 `300_000ms`。
  2. 未显式传入 `request.timeoutMs` 且未配置 `deps.defaultTimeoutMs` 时，`video` 任务的 `resolving-skill` + `preparing-media` 阶段使用独立 `180_000ms` 计时器，结束后立即清理并切换为 `300_000ms` 推理计时器，避免大视频压缩挤占推理预算；显式传入 `request.timeoutMs` 或 `deps.defaultTimeoutMs` 时保持单计时器覆盖全阶段。
  3. 实时追踪 `currentStage` 与 `resolvedModel`（初值取 `request.model`，初始或修复调用返回后经 `recordModel` 按 `.trim()` 更新），通过统一 `createTimeoutError` 构造 `headless-skill-timeout`（`details` 含 `skillName`、`modality`、`stage`、`timeoutMs` 与仅在 `executing`/`repairing-schema` 阶段附带的可选 `model`；常规 skill/model 名称下消息正文短于 `videoAnalyzeFailure.ts` 的 200 字符摘要上限，`details` 始终保留完整字段；提示文本避免使用 `/` 以免被下游路径脱敏正则替换为 `<path>`）。
  4. `createTimedSignal` 在 `parentSignal` 已中止时不启动定时器，并在 `onParentAbort` 内立即 `clearTimeout` 以消除取消与超时的竞态；`prepTimed` 到期或父信号中止后不再切换并启动新的 `300_000ms` 推理计时器。
  5. `runCompletion` 超时兜底复用 `makeTimeoutError()` 并先记录 `response?.model`，消除裸 `'Headless skill timed out'` 文案，并在父信号已中止时优先抛出 `headless-skill-cancelled` 防止下游忽略中止信号时误判成功；`finally` 保证清理临时媒体与两个计时器，无泄漏；修复轮完成后将 `currentStage` 恢复为 `validating`。
  6. 同步更新 `plugins/docs/contracts/headless-skill-execution.md`；在 `plugins/plugins/omnimux-video/src/understand/understand.test.js` 与 `plugins/plugins/omnimux-workflow/src/workflow/videoAnalyzeFailure.test.mjs` 补充契约与脱敏回归测试。

## 证伪方式

- 在隔离工作树固定测试 `plugins/plugins/omnimux/src/headless/headless.test.js` 与假时钟输入，分别在未修复基线（`5a144ebd0135ea56863ef9483176273a49fb0156`）与修复后运行 `node --test`，确认 4 条新回归用例在基线全部命中业务断言失败、修复后全部通过。
- 运行 `omnimux-video` 理解层、`hub-errors` 与 `videoAnalyzeFailure` 回归测试，以及插件边界与仓级预推门禁。

## 回归验证

### headlessSkill 视频默认超时分档、媒体准备预算隔离与阶段归因

- 输入范围：通过 `mountHeadlessSkill` 配合可控假时钟（`t.mock.timers`）覆盖 ① `video-analyze`（`modality: 'video'`、`model: 'gemini-4-carbon'`）在 `125_000ms` 完成与挂起至 `300_000ms` 超时；② `text` 与 `image` 缺省超时保持 `120_000ms`；③ 98MB 视频在 `preparing-media` 耗时 `100_000ms` 后 `executing` 耗时 `250_000ms` 完成，以及 `preparing-media` 挂起至 `180_000ms` 超时并清理临时文件；④ 显式 `request.timeoutMs: 500` 覆盖全阶段并在 `repairing-schema` 报告超时，以及 `deps.defaultTimeoutMs: 1500` 覆盖缺省策略。
- 性质：缺省条件下 `video` 不在 `120s` 被误杀、独立媒体准备不挤占 `300s` 推理预算、`text`/`image` 保持 `120s` 上限、显式 `timeoutMs`/`defaultTimeoutMs` 仍严格生效，且所有超时均以 `headless-skill-timeout` 返回准确的 `details`（`skillName`、`modality`、`stage`、`timeoutMs`、可选 `model`）、可执行建议并清理临时媒体文件。
- 属性用例：`plugins/plugins/omnimux/src/headless/headless.test.js`
- 撤回后失败：在修复前基线 `5a144ebd0135ea56863ef9483176273a49fb0156` 上运行 `node --test plugins/plugins/omnimux/src/headless/headless.test.js`，退出码 `1`（16 通过 / 4 失败）：4 条新增用例全部命中业务断言失败（`video job must not abort at 120s: true !== false`、`text`/`image` 超时缺 `details.stage`、`execution must still have budget after 100s prep + 250s exec: true !== false`、`repairing-schema` 超时缺 `details.stage`）。
- 恢复后通过：应用 `plugins/plugins/omnimux/src/headless/execute.js` 修复及独立评审 6 项修正后重跑全部 5 条 `headlessSkill timeout budgets and stage diagnostics` 用例（21/21 通过）及 `transport.test.js`、`understand.test.js`、`hub-errors.test.mjs`、`headless.test.js`（video）、`understand-phase3c.test.js`、`default-group-routing.test.js`、`videoAnalyzeFailure.test.mjs` 均通过，退出码 `0`。
- 兄弟路径排查：已检索全仓 `headlessSkill.run(` 全部生产调用点，所有视频模态消费者（`omnimux-video` 的 `analyze.js` 与 `reverse.js`、`omnimux-workflow` 的 `videoDeconstruct`/`videoStoryboard`/`videoReversePrompt`/`videoBreakdown`、`omnimux-inspiration` 的 `scoped-analysis.js`）均未显式传入 `timeoutMs`，修复下沉到 Hub `headless/execute.js` 后全部自动生效且保持 `text`/`image` 原契约不变；`omnimux-video/src/understand/hub-errors.js` 已原生保留 `code`、`upstreamCode` 与完整 `message`，`omnimux-workflow/src/workflow/videoAnalyzeFailure.ts` 已透传 `upstream.code` 与 200 字符脱敏摘要。
