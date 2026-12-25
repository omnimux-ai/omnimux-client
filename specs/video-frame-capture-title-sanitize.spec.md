# 修复视频节点「片段截图」标题含控制字符时返回 400 错误

- 关联工单：#1206
- 基准提交：`cbf89b757`

## 背景与目标

在画布视频节点上点击「片段截图」（截取当前帧 / 首帧 / 尾帧）时，如果视频节点标题（`data.label`，常见于从社媒平台提取的带换行多行文案）包含换行符 `\n` / `\r` 或制表符 `\t` 等控制字符，`POST /omnimux-workflow/api/workspaces/:workspaceId/capture-frame` 会返回 HTTP 400：`title 必须是无控制字符的字符串`。

本修复保持 `nodeId` 与 `videoPath` 的控制字符严格拒绝不变，仅将展示用 `title` 改为单行安全清洗与 UTF-16 代理对安全截断，并在前端截图节点标签拼装、预建、结算与重试入口同步清洗，使多行视频标题与旧失败节点均可正常截图与重试。

## 假设

1. **报错根因在于展示字段 `title` 被按标识字段硬拒绝**：`plugins/plugins/omnimux-workflow/src/workflow/videoFrameCapture/schema.ts` 对 `body.title` 执行 `/[\x00-\x1f]/` 拒绝，而 `title` 仅用于节点展示元数据，不进入文件名、Shell 参数、HTTP 响应头或日志拼接；社媒提取的视频节点常带多行 `label`，触发 400 失败。
2. **前后端同步清洗可同时覆盖新建与重试路径**：仅在前端 `buildCaptureFrameNodeLabel` 清洗无法覆盖已有失败节点重试（`handleRetryFrameCapture`）或直接调用 HTTP 接口的请求；服务端 `parseVideoFrameCaptureRequest` 兜底清洗且前端规划器与重试入口同步清洗并保护后缀，才能使新建、重试与直调接口均保持单行无控制字符且不截断表情代理对。

## 证伪方式

若出现以下任一可观测结果，即证明上述假设不成立：

1. 将含 `\n`、`\r`、`\t`、C0/C1 控制字符或 `\u2028`/`\u2029` 的 `title` 传入 `parseVideoFrameCaptureRequest` 或 `POST /omnimux-workflow/api/workspaces/:workspaceId/capture-frame` 仍返回 400 `invalid-request`，或输出 `title` 仍含控制字符、空串或半个 UTF-16 代理对。
2. 含多行或超长（超过 200 字符且含表情符号）的 `videoLabel` 经 `buildCaptureFrameNodeLabel` 生成后仍包含控制字符、丢失「首帧 / 尾帧 / 当前帧 mm:ss」后缀，或超过 200 字符。
3. `nodeId` 或 `videoPath` 含控制字符时未被继续拒绝为 400，或非字符串 `title`（如数字、`null`、对象）未被拒绝为 400。

可执行验证命令：

- `node --import plugins/plugins/omnimux-workflow/test-setup.mjs --test plugins/plugins/omnimux-workflow/src/workflow/videoFrameCapture/videoFrameCapture.test.mjs plugins/plugins/omnimux-workflow/src/canvas/editor/utils/planVideoFrameCaptureDownstream.test.mjs`（于插件目录使用 `--import ./test-setup.mjs` 执行）
- `node --import ./test-setup.mjs --test tests/video-frame-capture-title-sanitize.e2e.test.mjs`（新增，已纳入 `omnimux-workflow` 默认 `test` 脚本自动门禁，使用桩 `videoProcess` 覆盖多行标题链路与旧失败节点重试自愈）
- `node --test tests/e2e/video-frame-capture.e2e.test.mjs`（既有未改动，覆盖真实 FFmpeg 红/绿/蓝 3s 像素校验）
- `corepack pnpm --filter omnimux-workflow test`

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：contract
- 决策边界：仅修改 `omnimux-workflow` 中 `videoFrameCapture` 请求 Schema 的 `title` 校验与画布截图节点标签清洗逻辑；保持 `nodeId`、`videoPath`、`mode`、`timeSeconds` 的既有契约不变，向后兼容所有既有合法请求。

### 对标 1：仓内视频工具栏兄弟 Schema

- 来源：`plugins/plugins/omnimux-workflow/src/workflow/videoDeconstruct/schema.ts`、`videoStoryboard/schema.ts`、`videoDepth/schema.ts`、`audioExtract/schema.ts`
- 固定版本：`cbf89b757`
- 证据引用：`plugins/plugins/omnimux-workflow/src/workflow/videoDeconstruct/schema.ts:27-41`、`plugins/plugins/omnimux-workflow/src/workflow/videoStoryboard/schema.ts:27-41`、`plugins/plugins/omnimux-workflow/src/workflow/videoDepth/schema.ts:18-33`、`plugins/plugins/omnimux-workflow/src/workflow/audioExtract/schema.ts:19-42`
- 证据等级：source-read
- 许可证核验：仓内自有源码，直接对齐兄弟契约，无外部代码引入。
- 借鉴点：四个兄弟视频操作 Schema 均对 `nodeId`、`videoPath` 保留 `/[\x00-\x1f]/` 硬拒绝，而对展示字段 `title` 仅校验 `typeof body.title === 'string'` 并在空值时回退默认名称。
- 不采用及原因：不完全照搬兄弟 Schema 的无清洗直存策略；原因是截图节点标题会写入画布节点显示与单行输入，直接保留 `\n`/`\x00`/Unicode 行分隔符会导致显示异常或潜在控制符注入。
- 反面样本或已知限制：若仅校验类型而不清洗控制字符，多行标题原样写入节点 `data.label`，后续仍可能被其他单行展示面或下游工具截断错位。

### 对标 2：仓内展示名安全清洗与 UTF-16 截断实现

- 来源：`plugins/plugins/omnimux-assets/src/image-ingest.js` 与 `plugins/plugins/omnimux-assets/src/library.js`（委托 `plugins/plugins/omnimux-assets/src/utf16.js`）
- 固定版本：`cbf89b757`
- 证据引用：`plugins/plugins/omnimux-assets/src/image-ingest.js:59-70`、`plugins/plugins/omnimux-assets/src/library.js:54-60` 与 `plugins/plugins/omnimux-assets/src/utf16.js:14`
- 证据等级：source-read
- 许可证核验：仓内自有源码，未跨包导入内部实现，仅沿用同一展示名清洗策略。
- 借鉴点：`sanitizeDisplayName` 明确区分标识硬校验与用户可见脏标题清洗——控制字符归一为空格、折叠连续空白、去除首尾空白，为空回退默认名；`utf16.js` 先调用 `toWellFormed()` 规整已有孤立代理项，再做 UTF-16 代理对安全截断避免切半表情符号。
- 不采用及原因：不直接跨插件导入 `omnimux-assets` 的函数（遵循插件边界），也不剔除 `/`、`\`、`.` 等普通标题字符（截图 `title` 不用于拼接文件系统路径，保留社媒文案原义）。
- 反面样本或已知限制：若直接使用 `String.prototype.slice(0, maxLen)` 在包含四字节表情字符的字符串边界截断，可能产生孤立高代理项导致 `isWellFormed()` 为 `false`；同时前端拼装时若不预留后缀长度，截断后会丢失「首帧 / 尾帧 / 当前帧 mm:ss」标识。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（基于现状最小改动：仅在前端 `buildCaptureFrameNodeLabel` 清洗） | 改动范围最小，不触及后端 Schema | 既有失败节点重试入口或直接 HTTP 调用仍返回 400 | 传入含 `\n` 的 `title` 调接口或点击旧失败节点重试时依然报错 `title 必须是无控制字符的字符串` | 放弃 |
| 方案 B（推荐：服务端 Schema 清洗兜底 + 前端规划器与重试入口同步清洗） | 新建、重试与直调接口全部自愈，保留 `nodeId`/`videoPath` 严格拒绝与表情代理对安全 | 需更新 1 条既有 Schema 拒绝断言并同步声明 `## 旧标准变更` | 纯控制字符标题清洗后为空，需显式回退对应模式默认标题（已覆盖测试） | 采用 |

### 证伪条件与最小验证

- 推翻条件：执行修复后，带换行/控制字符的 `title` 仍触发 400，或清洗后 `title` 含控制字符、孤立代理对、丢失后缀，或 `nodeId`/`videoPath` 控制字符不再返回 400。
- 最小实验：对 `parseVideoFrameCaptureRequest`、`createVideoFrameCaptureRoutes` 与 `buildCaptureFrameNodeLabel` 注入真实多行社媒标题、全量 C0/C1 控制字符、`U+2028`/`U+2029` 与边界表情字符串，对比撤回核心修复前后的断言结果。
- 原创与许可证声明：本修复为仓内原创实现，无第三方代码或视觉资产复制。

## 旧标准变更

- `plugins/plugins/omnimux-workflow/src/workflow/videoFrameCapture/videoFrameCapture.test.mjs` :: `schema: validates current/first/last modes and rejects bad inputs`
  - 原断言：`parseVideoFrameCaptureRequest({ nodeId: 'n1', videoPath: '/v.mp4', mode: 'first', title: 'bad\ntitle' })` 预期抛出匹配 `/title/` 的错误。
  - 变更理由：视频节点 `data.label` 来自社媒提取或文件标题，常包含 `\n`、`\r`、`\t` 等控制字符；`title` 仅作为展示元数据而非路径或命令参数，硬拒绝导致用户点击「片段截图」直接报错 400。
  - 新期望：非字符串 `title`（如 `123`、`null`、`{}`）仍抛出匹配 `/title/` 的 400 错误；字符串 `title` 中的控制字符（含 `\n`）被清洗为单行空格且无控制字符（`'bad\ntitle'` -> `'bad title'`），`nodeId` 与 `videoPath` 的控制字符硬拒绝保持不变。

## 回归验证

### 服务端 `parseVideoFrameCaptureRequest` 拒绝含控制字符的展示标题（#1206）

- 输入范围：含 `\n`、`\r`、`\t` 的真实多行社媒标题（`'我在等你\n#黑长直 #高马尾\r\n\t 首帧'`）、全部 C0（`0x00..0x1f`）与 C1（`0x7f..0x9f`）控制字符、`U+2028`/`U+2029` 行段分隔符、纯控制字符标题、超过 200 字符且边界含四字节表情符号的标题、自带孤立高/低 UTF-16 代理项的标题，以及非字符串 `title`（`123`、`null`、`{}`）与含控制字符的 `nodeId`/`videoPath`。
- 性质：字符串 `title` 先经 `toWellFormed()` 归一化并清洗后单行无控制字符、保持合法 UTF-16 编码（`isWellFormed() === true`）且长度不超过 200，纯控制字符或空白回退对应模式默认标题，HTTP `POST /omnimux-workflow/api/workspaces/:workspaceId/capture-frame` 返回 200 与清洗后 `data.title`；非字符串 `title` 及含控制字符的 `nodeId`/`videoPath` 仍返回 400。
- 属性用例：`plugins/plugins/omnimux-workflow/src/workflow/videoFrameCapture/videoFrameCapture.test.mjs`
- 撤回后失败：在保留导出签名的前提下仅撤回 `schema.ts` 中 `title` 清洗与 `toWellFormed()` 分支并回退 `/[\x00-\x1f]/` 硬拒绝，在插件目录运行 `node --import ./test-setup.mjs --test src/workflow/videoFrameCapture/videoFrameCapture.test.mjs src/canvas/editor/utils/planVideoFrameCaptureDownstream.test.mjs` 退出码为 1（`7 pass / 2 fail / 0 skipped`），精确失败用例为 `schema: validates current/first/last modes and rejects bad inputs` 与 `schema & route: sanitizes control characters and preserves UTF-16 surrogates in title`。
- 恢复后通过：恢复 `schema.ts` 清洗实现后联跑上述两份单测、`tests/video-frame-capture-title-sanitize.e2e.test.mjs`（新增，桩 `videoProcess` 覆盖多行标题链路与旧失败节点重试自愈）与 `tests/e2e/video-frame-capture.e2e.test.mjs`（既有未改动，真实 FFmpeg 像素校验），退出码为 0（`17 pass / 0 fail / 0 skipped`）。

### 前端截图标签拼装、预建、结算与重试未清理控制字符且截断丢失后缀（#1206）

- 输入范围：含 `\n`、`\r`、`\t`、全量 C0/C1 控制字符、`U+2028`/`U+2029` 的 `videoLabel`，自带孤立高/低 UTF-16 代理项的字符串，超过 200 字符且边界含四字节表情符号的长标题搭配 `first` / `last` / `current`（`12s`）三种截图模式；另覆盖 `planVideoFrameCaptureProvisioning`（含纯控制字符与 250 个 `\x00`）与 `planVideoFrameCaptureSettlement`（含回填与回退）输入。
- 性质：`sanitizeCaptureFrameLabel` 与 `buildCaptureFrameNodeLabel` 输出不含任何控制字符、长度不超过 200、保持 UTF-16 合法（`isWellFormed() === true`）且始终保留 `' 首帧'` / `' 尾帧'` / `' 当前帧 00:12'` 后缀；预建与结算补丁均严格清洗 `label` 且不回退原始脏文本。
- 属性用例：`plugins/plugins/omnimux-workflow/src/canvas/editor/utils/planVideoFrameCaptureDownstream.test.mjs`
- 撤回后失败：在保留导出签名的前提下仅撤回 `planVideoFrameCaptureDownstream.ts` 中 `sanitizeCaptureFrameLabel`、`buildCaptureFrameNodeLabel` 清洗逻辑及预建回退修复，在插件目录运行 `node --import ./test-setup.mjs --test src/workflow/videoFrameCapture/videoFrameCapture.test.mjs src/canvas/editor/utils/planVideoFrameCaptureDownstream.test.mjs` 退出码为 1（`8 pass / 1 fail / 0 skipped`），精确失败用例为 `sanitizeCaptureFrameLabel & buildCaptureFrameNodeLabel strip controls, preserve suffix, and keep UTF-16 well-formed`。
- 恢复后通过：恢复 `planVideoFrameCaptureDownstream.ts` 实现后联跑上述两份单测及两份 E2E 测试，退出码为 0（`17 pass / 0 fail / 0 skipped`）。
