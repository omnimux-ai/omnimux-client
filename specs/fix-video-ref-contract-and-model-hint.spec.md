# Fix(#854): Video Reference Contract Clarity, Same-Family Alternative Hints, and Non-Blocking ffprobe Duration Precheck

## 问题定义

1. **参考视频提交契约提示偏弱**：
   - `omnimux_video_submit` 工具的参数说明中 `operation` 与 `references` 描述偏泛（仅写 `Additional typed media references.`），未显式说明参考视频的槽位约定（`operation: "video_multi_ref"` 与 `references: [{ type: "video", role: "reference", pathOrUrl }]`）及 `totalMaxDurationSec` / `video_trim` 前置裁切要求。
   - `plugins/docs/contracts/plugin-agent-tools-inventory.md` 与核心复刻技能（`clip-recreate`、`ugc-ad-replicate`）也缺少该调用约定与前置时长检查提示。
2. **缺少 ISO-BMFF `mvhd` 元数据时的本地视频时长预检断点**：
   - `probeTextVideo`（`plugins/plugins/omnimux/src/text/video.js`）仅同步解析 `durationFromIsoBmff(loaded.data)`。遇到 WebM、无 `mvhd` 或分段 MP4 的本地参考视频时，`durationSec` 为 `undefined`，若模型（如 `seedance-2-0#video_multi_ref`）声明了 `totalMaxDurationSec`，会在 `SubmitGuard` 因 `metadata_unknown` 被拦下或难以提前提示 `video_trim`。
   - 此外 `media/mount.js`、`execute.js` 与 `asset-probe.js` 未透传 Hub `ffmpegResolver` seam，`DURATION_EXCEEDED` 也未提示使用 `video_process(capability="video_trim")`；`execute.js` 错误透传函数 `attachGenerationErrorDetail` 会过滤掉除固定白名单外的自定义引导字段。
3. **停用或未就绪型号缺少同系列替代提示与品牌映射补齐**：
   - 当调用已停用或未上架型号（如 `minimax-h3#end_frame` 或网关下架模型）时，`SubmitGuard` 仅报告当前操作不可用，未在不捏造型号的前提下附带同系列已就绪的可用模型建议（如 `minimax-h3-video`）。
   - `dsh-ui-kit/src/model-brands.js` 中 `BRAND_CATALOG.minimax.models` 未列出现役 `minimax-h3-video`。

## 先例与设计决策

- **Hub `ffmpegResolver` 透传与非阻塞异步 `ffprobe` 兜底**：
  - `host/apply.js` 将 `ffmpegResolver` 传入 `mediaDeps`，经 `mountMedia` -> `executeOmnimuxMedia` -> `probeMediaAssets` -> `probeTextVideo` 透传。
  - `probeTextVideo` 保持 `durationFromIsoBmff` 为主路径（zero subprocess）；仅当本地视频文件的 `durationFromIsoBmff` 返回 `undefined` 时，调用异步 `probeLocalVideoDurationWithFfprobe`（`execFileAsync`，5000ms 超时，`windowsHide: true`）。`ffprobe` 缺失或失败时静默降级为 `undefined`，严禁修改或截断输入文件，也不在 `DURATION_EXCEEDED` 上自动裁剪。
- **同系列已就绪模型建议 (`findReadySameFamilyModels`)**：
  - 按 `model.family`、处置态（`admitDisposition`）、网关在售组（`findSnapshotModel` + `hasUsableGatewayGroups`）、`listed` 操作与相同输出模态（`outputType`，优先精确匹配 `operationId`）筛选最多 5 个真实就绪替代 ID。
  - 绝不跨模态推荐（例如 `seed-audio-1.0` 不推荐 `seedance` 视频型号），绝不捏造模型 ID，且严格保留原错误前缀（如 `operation minimax-h3#end_frame implementation is none, not ready`），通过 `PRESERVED_ADMISSION_DETAIL_KEYS` 保留 `suggestedModels` 与 `suggestedAction`。
- **工具契约与技能卫生闭环**：
  - 按 `kind === 'video'` 定向增强 `omnimux_video_submit` 的 `operation` 与 `references` 说明，不污染图片/音频工具；同步更新工具清单与 `clip-recreate`、`ugc-ad-replicate` 技能说明，并在 `verify-skill-hygiene.mjs` 中合法登记 `video_multi_ref` 与 `MODELS_LIST_TOOL_NAME`。

## 验收标准

1. `omnimux_video_submit` 在 `kind === 'video'` 时显式文档化 `video_multi_ref`、`{ type: "video", role: "reference", pathOrUrl }`、`totalMaxDurationSec` 与 `video_trim`（非视频工具保持原样），工具清单与 `clip-recreate` / `ugc-ad-replicate` 技能同步更新并全数通过 `verify:tools` / `test:agent-tools` / `verify:skill-hygiene` / `verify:skill-bilingual`。
2. `mountMedia` -> `execute.js` -> `asset-probe.js` -> `text/video.js` 透传 `ffmpegResolver`；有 `mvhd` 时零子进程开销，缺 `mvhd` 的本地视频异步触发 `ffprobe` 探测并在超过模型 `totalMaxDurationSec` 时拒绝提交并提示 `video_process(capability="video_trim")`（保留 `details.suggestedAction === 'video_trim'`），全过程输入文件字节哈希不变，缺 `ffprobe` 时优雅降级。
3. 停用或未就绪模型在存在同家族同模态可用模型时保留原报错前缀并附带 `available same-family model(s)` 与 `details.suggestedModels`（如 `minimax-h3` 提示 `minimax-h3-video`），无同模态可用模型时不建议；`BRAND_CATALOG.minimax.models` 包含 `minimax-h3-video`。

## 回归验证

### 同家族同模态可用模型建议与模态隔离

- 输入范围：来自真实合约索引与网关快照的停用模型（`minimax-h3#end_frame` 与缺 `operation` 的 `minimax-h3`）、下架视频模型（`seedance-2-0-fast`）、跨模态停用音频模型（`seed-audio-1.0#text_to_speech`），以及全目录模型的 `fast-check` 随机 `(model, outputType)` 组合。
- 性质：存在同家族同模态可用替代模型时必须保留原始拒绝前缀并在消息及 `details.suggestedModels` 中列出真实可用 ID；跨模态或无可用替代时禁止建议；返回列表严格位于同一 `family`、同一 `outputType` 且长度不超过 5。
- 属性用例：`plugins/plugins/omnimux/src/catalog/contract/submit-guard/admission-alternative.test.js`
- 撤回后失败：运行 `node --test plugins/plugins/omnimux/src/catalog/contract/submit-guard/admission-alternative.test.js`（在 `guard.js` 的 `withSameFamilySuggestions` 入口直接返回原 `rejection`），6 项测试中 4 项失败，包括：`minimax-h3#end_frame` 报错仅余 `'operation minimax-h3#end_frame implementation is none, not ready'` 导致 `/available same-family model\(s\): .*minimax-h3-video/` 匹配失败、`executeOmnimuxVideo` `details.suggestedModels` 为 `undefined`、`minimax-h3` 推断失败缺少 `minimax-h3-video` 提示、`seedance-2-0-fast` 缺少 `details.suggestedModels`。
- 恢复后通过：同一命令和输入下 `6/6` 用例全部通过，退出码为 0。
- 覆盖边界：通过离线契约索引与网关快照夹具验证逻辑正确性，尚未针对线上实时网关返回发起真实网络提交。

### 本地视频异步 ffprobe 时长预检与 video_trim 引导

- 输入范围：无 `mvhd` 的本地 WebM / headerless MP4 文件、携带有效 `mvhd` 的本地 MP4 文件、模拟缺失或异常退出的 `ffprobe`，以及区间 `[2.0s, 15.0s]`（合法）与 `[15.3s, 60.0s]`（超限）的 `fast-check` 随机时长。
- 性质：带 `mvhd` 的 MP4 零子进程直接解析时长；缺 `mvhd` 的本地文件经统一 `ffmpegResolver` 异步探测时长，`ffprobe` 缺失或报错时降级返回 `undefined`；超限输入在进入上游前触发 `duration_exceeded` 与 `video_process(capability="video_trim")` 提示（`details.suggestedAction === 'video_trim'`），且输入文件 SHA-256 字节零改动。
- 属性用例：`plugins/plugins/omnimux/src/media/video-duration-precheck.test.js`
- 撤回后失败：运行 `node --test plugins/plugins/omnimux/src/media/video-duration-precheck.test.js`（在 `text/video.js` 的 `probeLocalVideoDurationWithFfprobe` 入口直接返回 `undefined`），4 项中 2 项失败：`executeOmnimuxVideo` 抛出 `guardCode === 'metadata_unknown'`（期待 `'duration_exceeded'`），属性测试首个反例 `{sec: 2, over: false}` 报错 `undefined !== 2`。
- 恢复后通过：同一命令和输入下 `4/4` 用例全部通过，退出码为 0。
- 覆盖边界：通过模拟 `ffmpegResolver` 与 `execFileFn` 注入时长及错误场景验证状态机与输入文件不可变性，未在真机调用外部真实 `ffprobe` 二进制处理物理大文件。

### 工具参考视频契约说明与 ffmpegResolver seam 透传

- 输入范围：以 `kind: 'video'` 与 `kind: 'image'` 挂载 `mountMedia`，通过注入 `ctx.get('ffmpegResolver')` 分别从 `omnimux_video_submit` 工具和 `videoGenerate` seam 发起调用。
- 性质：视频工具参数必须明确文档化 `video_multi_ref`、`{ type: "video", role: "reference", pathOrUrl }`、`totalMaxDurationSec` 与 `video_trim` 且非视频工具描述不受影响；工具和 seam 均向执行器透传同一 `ffmpegResolver` 实例。
- 属性用例：`plugins/plugins/omnimux/src/media/mount-video-ref.test.js`
- 撤回后失败：运行 `node --test plugins/plugins/omnimux/src/media/mount-video-ref.test.js`（将 `mount.js` 中 `referencesDescription` 撤回为 `'Additional typed media references.'`），1 项中 1 项失败：`'Additional typed media references.'` 未匹配 `/type:\s*"video"/`。
- 恢复后通过：同一命令和输入下 `1/1` 用例通过，退出码为 0。
- 兄弟路径排查：同步核查 `plugins/packages/dsh-ui-kit/src/model-brands.test.js`（补充 `minimax-h3-video` 品牌注册断言）、`plugins/docs/contracts/plugin-agent-tools-inventory.md`、`plugins/plugins/omnimux-clip/skills/clip-recreate/SKILL.md`、`plugins/plugins/omnimux-market/catalog/skills/ugc-ad-replicate/SKILL.md` 与 `plugins/scripts/verify-skill-hygiene.mjs`（补充 `video_multi_ref` 与 `MODELS_LIST_TOOL_NAME`）。
