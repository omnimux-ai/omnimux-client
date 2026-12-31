# feat(clip): 导出后无头技术解码核验与断链素材重连指引

## 假设

1. 在 Host 接收导出 MP4 上传并持久化前执行异步无头技术解码核验（FFprobe 封装/流/时长/音轨校验、严格 FFmpeg 全流解码 `-xerror -err_detect explode`、首/中/尾三点随机寻址 `framemd5`、SHA-256 与文件防篡改核验），并显式将技术核验结果与人工视听复核项分离在 `output.verification` 中，可阻断损坏或不可寻址成片误入画布与正式交付，同时在 FFmpeg 缺失时诚实标记 `blocked` 而不破坏纯 WebCodecs 导出。
2. 在 `clip_diagnostics` 的 `media_missing` 诊断项中补充安全素材名、类型、受影响片段 ID、可执行 `relinkGuidance`（仅含不透明引用 ID、明确 `requiresAllowVersionUpdate` 与 `nextStep`）及顶层 `relinkSummary` / `unimportedUpstreams`，并在 `headlessSnapshot` 缺素材报错中带上 `mediaId` 与诊断入口指引，可让 Agent 在首轮诊断后直接执行正确的 `relink_media` 操作而不猜字段或泄漏宿主路径。

## 证伪方式

1. `plugins/plugins/omnimux-clip/src/media/verifyExport.test.js`：
   - 覆盖伪 FFmpeg 全绿通过、码流损坏触发 `decoder_error` 并阻断落盘（`export-verification-failed`、`fileSaved: false`、`upload-failed`、不触发画布提交）、`frame=0` `no_frames`、中/尾寻址失败、必填音轨缺失、显式 `expected` 尺寸/帧率/时长不匹配、FFmpeg 缺失诚实返回 `blocked`、核验期间文件被篡改导致 `unchanged-file` 失败、符号链接拒止 `path-denied`、`exportJobs.verify(exportJobId)` 复核与篡改检出、以及端到端 `clip_export` 回执透出 `output.verification` 且零绝对路径泄漏。
   - 在本机存在真实 FFmpeg 时额外核验：合法 H.264 合成 MP4 通过全流解码与三点寻址（`status: 'passed'`、`decodedFrames: 2`）；翻转 `mdat` 视频负载字节后被 `full-decode` 检出失败（`status: 'failed'`）。
2. `plugins/plugins/omnimux-clip/src/timeline/relinkGuidance.test.js`：
   - 覆盖全部 5 种对账状态（`cache_miss_recoverable`、`legacy_unsigned_exact`、`source_drifted`、`legacy_ambiguous`、`missing_unlinked`）及静态兜底，核验 `mediaName`、`mediaType`、`affectedClipIds`、`relinkGuidance`、`relinkSummary`、`unimportedUpstreams`、零宿主绝对路径泄漏、将返回的 `suggestedOperation` 直接送入无头 `clip_edit` 可成功执行、以及 `headlessSnapshot` 缺素材报错包含 `mediaId` 与 `clip_diagnostics` 指引。
3. 门禁与预算：`omnimux-clip` 与 `omnimux-viewer` 构建、`omnimux-clip` 全量单测、`verify:tools`、`test-agent-tools.mjs --all --budget`、`verify:skills`（`SKILL.md <= 140 行 / 11000 字节`）与 `corepack pnpm prepush:check` 均通过。

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：contract
- 决策边界：扩展 `omnimux-clip` 的 Host 导出落盘前技术核验链路（含 `exportJobs.verify`）、`clip_diagnostics` 结构化重连指引、`headlessSnapshot` 缺素材提示，以及对应 `CLIP_PROMPT`、`SKILL.md` 与工具契约清单；不改变 WebCodecs 前端编码引擎，不新增工具数量。

### 对标 1：nexu-io/openmotion

- 来源：nexu-io/openmotion
- 固定版本：7390abc9237e80bf1846d5975f00a532c5c5466c
- 证据引用：https://github.com/nexu-io/openmotion/blob/7390abc9237e80bf1846d5975f00a532c5c5466c/scripts/verify-export.ts
- 证据等级：source-read
- 许可证核验：Apache-2.0，仅借鉴严格技术解码核验项、三点寻址 `framemd5`、防篡改复查及技术/人工验收分离契约，未复制代码或文案。
- 借鉴点：使用 FFprobe 校验容器与流，用 `-xerror -err_detect explode` 做全流解码，在首/中/尾三点做 `framemd5` 寻址检查，核对 SHA-256 与文件元信息未变更，并在报告中单列人工视听复核清单 `remainingChecks`。
- 不采用及原因：不把 `verify-export.ts` 作为独立 CLI 脚本要求用户手工执行，也不照搬固定 540x960/24fps/静音硬编码预期，而是直接内嵌进 Host `export-jobs.js` 落盘前链路，同时在 FFmpeg 缺失时诚实降级为 `blocked` 保留纯 WebCodecs 导出能力。
- 反面样本或已知限制：若仅检查 MP4 Box 与首尾 packet 边界，编码器产生的损坏码流或不可寻址尾部仍可能混过验收并进入画布。

### 对标 2：Augani/openreel-video

- 来源：Augani/openreel-video
- 固定版本：ed150e8900a6b75713d4fd57418ea132e1a0a888
- 证据引用：https://github.com/Augani/openreel-video/blob/ed150e8900a6b75713d4fd57418ea132e1a0a888/apps/desktop/src/main/mcp/core.ts
- 证据等级：source-read
- 许可证核验：MIT，仅借鉴按错误码/状态附带可执行修复提示（`MCP_ERROR_HINTS`）的做法，未复制上游桌面 MCP 代码。
- 借鉴点：每类失败状态都附带直接面向下一步工具调用的明确指引，减少 Agent 猜测参数名或漏传确认标记。
- 不采用及原因：不在客户端或通用错误层暴露宿主绝对路径或内部 `rel`，所有建议选择器仅使用不透明 ID（如 `canvasNodeId`、`libraryAssetId`、`projectAssetId`、`inspirationId`、`productId`）。
- 反面样本或已知限制：泛化的「素材缺失，请重连」提示会导致 Agent 反复尝试错误参数或漏传 `allowVersionUpdate: true`。

### 对标 3：robbietilton/Editroom

- 来源：robbietilton/Editroom
- 固定版本：34eefa77b8a76a6d012d4a7f98cae8efae62f0bd
- 证据引用：https://github.com/robbietilton/Editroom/blob/34eefa77b8a76a6d012d4a7f98cae8efae62f0bd/Editroom/MCP/MCPTools.swift
- 证据等级：source-read
- 许可证核验：MIT，仅借鉴结构化自愈诊断与清晰下一步语义，未复制 Swift/AppKit 源码。
- 借鉴点：让工具返回值本身携带受影响范围、候选与可直接执行的下一步动作，帮助 Agent 一次性定位断链并安全修复。
- 不采用及原因：不自动在只读诊断中静默替用户切换已漂移的素材版本，仍坚持 `source_drifted` 须显式 `allowVersionUpdate: true` 确认。
- 反面样本或已知限制：静默替换版本可能无声改变成片时长与画面语义。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（OmniMux Baseline：仅 MP4 Box + 首尾 packet 探测 + 基础 `reason` 字符串） | 零额外子进程开销 | 无法发现码流解码错误与随机寻址失败；Agent 需自行拼装 `relink_media` 且易漏传 `allowVersionUpdate` | 坏帧或尾部不可 seek 的 MP4 会误入画布；漂移素材反复撞 `media-version-mismatch` | 放弃 |
| 方案 B（强制要求 FFmpeg，缺失即拒绝一切导出） | 核验最严格 | 破坏未安装 FFmpeg 环境下纯 WebCodecs 导出可用性 | 新装桌面端用户无 FFmpeg 时无法导出任何基础成片 | 放弃 |
| 方案 C（Host 异步无头核验 + FFmpeg 缺失诚实标 `blocked` + `clip_diagnostics` 结构化重连指引） | 零新增工具数；拦截损坏/不可寻址成片；区分技术与人工验收；保留无 FFmpeg 导出可用性；重连建议可直接执行且不泄路径 | 有 FFmpeg 时每次导出上传增加一次异步探测/解码/寻址开销（受控超时 60s） | 无法验证画面审美或配乐契合度（由 `remainingChecks` 明确交由人工复核） | 采用 |

### 证伪条件与最小验证

- 推翻条件：若损坏 MP4 仍能落盘或触发画布提交、随机寻址/篡改检测失效、返回体或报错泄漏宿主绝对路径、`relinkGuidance.suggestedOperation` 无法直接通过无头 `clip_edit` 执行、FFmpeg 缺失阻断纯 WebCodecs 导出、或工具预算超标，即推翻重修。
- 最小实验：运行 `verifyExport.test.js`、`relinkGuidance.test.js`、`export-jobs.test.js`、`clip-mixed-export.test.mjs`、`clip-media-unification.test.mjs` 及全量 `omnimux-clip` 测试与 `prepush:check`。
- 原创与许可证声明：本变更全部为原创实现，复用本仓既有 `runControlled`、`FFMPEG_PROTOCOL_WHITELIST`、`reconcileProjectMedia` 与 `ClipDomainError`，未复制第三方代码、模板或视觉资产。

## 旧标准变更

- `plugins/plugins/omnimux-clip/src/export-jobs.test.js` :: `canvas failure preserves the MP4 and retries the original binding without uploading or encoding`
  - 原断言：`assert.deepEqual(failed.output, { videoPath, revision, sha256, durationMs, width, height })` 未包含 `verification`。
  - 变更理由：本 PR 在 Host 接收并持久化导出 MP4 时新增结构化技术解码核验结果 `output.verification`（含 `scope: 'technical'`、`status`、`sha256`、`checks` 与人工复核项 `remainingChecks`）。
  - 新期望证据：该用例改为校验原字段与 `output.verification` 的核心契约字段（`scope === 'technical'`、`status` 为 `'passed'` 或 `'blocked'`、`sha256` 一致、含 `remainingChecks`），并在 `verifyExport.test.js` 中对伪 FFmpeg 与真实 FFmpeg 分支做全量断言。
