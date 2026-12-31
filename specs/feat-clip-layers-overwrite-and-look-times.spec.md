# feat(clip): 显式轨道层级与时间点叠加层查询、可选覆写回执与看片精确时间点数组

## 假设

1. 在 `clip_get` 中显式输出 `trackOrder: "index-0-top"`、非音频轨 `zIndex`（`index: 0` 在最前/顶层，数字越大越靠前；字幕始终高于所有轨道）与片段 `coordinateSpace`（媒体为 `center-px-offset`，文字/图形/字幕为 `normalized-0-1`），并提供 `view: "layers"` 与 `atSec` 半开区间 `[start, end)` 查询，可直接消除 Agent 对遮挡顺序和双坐标系的反复试错。
2. 保持 `clip_edit` 默认防重叠拒止语义（报错列出碰撞片段 ID、时间范围与 `overwrite: true` 修复指引），仅在调用方显式传入 `overwrite: true` 时先做受控 range lift 并返回结构化 `overwritten`（`removedClipIds`、`trimmedClipIds`、`splitClipIds`）回执，可在零意外破坏前提下支持时间轴原位替换与覆写。
3. 为 `clip_look_media` 及 HTTP `/media/contact-sheet` 增加 `times[]`（1–12 个精确秒数，与 `fromSec`/`toSec`/`count` 互斥）并回显 `visualNote.shots[]` 与已缓存 `mediaIndex` 摘要，可大幅减少复刻与卡点场景下 Agent 多次抽帧或退回本地命令行脚本的绕行。

## 证伪方式

1. 确定性单测 `plugins/plugins/omnimux-clip/src/timeline/layersAndOverwrite.test.js` 与现有 `contactSheet.test.js`、`tools.test.js`、`tools-modules.test.js`、`native-live.test.js`：
   - 核验 `trackOrder`、`zIndex`（跳过音频轨）、`coordinateSpace`、`view: "layers"` 前到后精确排序（字幕 > 上轨文字 > 上轨媒体 > 下轨媒体）、半开区间 `[0, 2)` / `[2, 4)` 在 `atSec: 2` 仅命中后段、隐藏轨跳过并计入 `hiddenLayerCount`、`atSec` 与 `fromSec`/`toSec` 互斥，以及 `draftId + atSec` 无头与实时投影一致。
   - 核验 `add_track` 返回 `index` 与 `zIndex`；默认重叠抛出含冲突片段 ID 与范围的 `clip_overlap`；`overwrite: true` 在 `add_clip`、`import_media`、`move_clip`、`trim_clip`、`add_text`、`add_solid` 上正确产生 `removedClipIds`、`trimmedClipIds`、`splitClipIds`，无冲突时为无副作用，锁定轨、Motion 片段与图形模板成员片段 fail-closed 拒止，且 `set_transform`、`add_text` 与 `add_solid` 回传 `coordinateSpace`。
   - 核验 `clip_look_media` 与 HTTP `/media/contact-sheet` 的 `times[]` 保序抽帧、近结尾钳位回显 `requestedTimeSec`、越界报错含真实时长、`times[]` 与 `fromSec`/`toSec`/`count` 互斥、静态图拒止 `times[]`、以及 `visualNote.shots[]` 与 `mediaIndex` 摘要联动输出。
2. 预算与门禁检查：`test-agent-tools.mjs --all --budget`、`verify:tools`、`verify:skills` 与 `corepack pnpm prepush:check` 均通过，且 `skills/clip-craft/SKILL.md` 保持 `<= 140 行 / 11000 字节`。

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：contract
- 决策边界：扩展 `clip_get` 读视图、`clip_edit` 放置与移动可选 `overwrite` 语义、`clip_look_media` 与 HTTP contact-sheet 精确时间点采样契约，以及对应 `CLIP_PROMPT` / `SKILL.md` / 工具契约清单；不改变默认 `clip_get` `summary` 返回、默认防重叠拒止、或 `VideoEngine` 渲染管线。

### 对标 1：robbietilton/Editroom

- 来源：robbietilton/Editroom
- 固定版本：34eefa77b8a76a6d012d4a7f98cae8efae62f0bd
- 证据引用：https://github.com/robbietilton/Editroom/blob/34eefa77b8a76a6d012d4a7f98cae8efae62f0bd/Editroom/MCP/MCPTools.swift 和 https://github.com/robbietilton/Editroom/blob/34eefa77b8a76a6d012d4a7f98cae8efae62f0bd/Editroom/MCP/ContactSheet.swift
- 证据等级：source-read
- 许可证核验：MIT，仅借鉴指令首句明示叠放顺序、精确时间点拼图与覆写语义理念，未复制 Swift/AppKit 源码。
- 借鉴点：`look_at_media` 支持传入精确时间数组生成带时间戳拼图并联动持久化笔记；工具指令明确写出轨道叠放方向与覆写行为。
- 不采用及原因：不将默认放置/移动行为改为静默覆写，因为 `omnimux-clip` 既有契约和用户安全预期是默认防重叠拒止；改用显式 `overwrite: true` 加结构化 `overwritten` 回执兼顾安全与效率。
- 反面样本或已知限制：静默默认覆写在多步批处理中容易误删既有片段且不易察觉；显式开关与回执可让 Agent 与测试都清晰追踪被替换、裁切或拆分的片段。

### 对标 2：Augani/openreel-video

- 来源：Augani/openreel-video
- 固定版本：ed150e8900a6b75713d4fd57418ea132e1a0a888
- 证据引用：https://github.com/Augani/openreel-video/blob/ed150e8900a6b75713d4fd57418ea132e1a0a888/packages/agent/src/list-overlays.ts 和 https://github.com/Augani/openreel-video/blob/ed150e8900a6b75713d4fd57418ea132e1a0a888/packages/agent/src/visual-tools.ts
- 证据等级：source-read
- 许可证核验：MIT，仅借鉴按时间点半开区间查询叠加层的筛选契约，未复制上游新代码。
- 借鉴点：`list_overlays` 使用与帧采样一致的半开区间 `[start, end)` 按 `timeSec` 筛选可见叠加层，避免硬切点重复命中左右两段片段。
- 不采用及原因：不新增独立的第 19 个工具 `list_overlays`（会增加工具定义预算与发现成本），而是收拢为 `clip_get` 的 `view: "layers"` 与 `atSec` 参数，同时覆盖媒体层与字幕层并按真实 `VideoEngine` 前到后顺序输出。
- 反面样本或已知限制：独立叠加层查询工具难以直接呈现「哪条视频层盖住哪条视频层」以及字幕与媒体的相对前后顺序。

### 对标 3：nexu-io/openmotion

- 来源：nexu-io/openmotion
- 固定版本：7390abc9237e80bf1846d5975f00a532c5c5466c
- 证据引用：https://github.com/nexu-io/openmotion/blob/7390abc9237e80bf1846d5975f00a532c5c5466c/shared/clip-move-guide.ts 和 https://github.com/nexu-io/openmotion/blob/7390abc9237e80bf1846d5975f00a532c5c5466c/docs/mcp-phase1-tools.md
- 证据等级：source-read
- 许可证核验：Apache-2.0，仅借鉴显式回执与坐标系/碰撞指引思路，未复制代码或文案。
- 借鉴点：在移动或放置失败时直接返回可执行的碰撞上下文与修复指引，减少无依据试错。
- 不采用及原因：不采用整套独立时间轴命令集，继续复用 OpenReel 原生 `planLift`、`resolveTimelinePlacement` 与 `VideoEngine` 单一真源。
- 反面样本或已知限制：另建碰撞计算规则容易与编辑器渲染与撤销栈失步。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（OmniMux Baseline：仅改文档说明，不改工具契约） | 零代码变更 | 仍无法按 `atSec` 精确查前到后图层、碰撞仍只报笼统错误、看片仍无法按精确时间点抽帧 | 硬切边界、遮挡排查与多镜头卡点仍需多次试错或退回脚本 | 放弃 |
| 方案 B（新增独立 `clip_list_layers` 与默认静默覆写） | API 命名直观 | 新增工具增加上下文预算且破坏既有默认防重叠安全契约，易误删片段 | 批处理错位时静默覆写会直接丢失原有剪辑 | 放弃 |
| 方案 C（扩展 `clip_get(layers/atSec)` + 可选 `overwrite: true` + `clip_look_media(times[])`） | 零新增工具数；复用 `planLift` 与 `VideoEngine` 排序真源；默认安全拒止，显式覆写带完整回执；看片直连笔记与缓存索引 | 需维护 `nativeProjectView` 与 `tools-receipts` 同步校验并控制提示词体积 | `overwrite: true` 遇锁定轨、Motion 或图形模板成员片段时显式 fail-closed 拒止 | 采用 |

### 证伪条件与最小验证

- 推翻条件：若 `layers` 视图与 `VideoEngine.composeFrameOnce` 实际绘制顺序不一致、半开区间 `[start, end)` 在硬切边界命中两个相邻片段、`overwrite: true` 破坏无关转场或绕过锁定轨/Motion 保护、或工具定义字符数突破 `budget-baseline.json`（`1.1x`），即推翻重修。
- 最小实验：编写覆盖所有排序、边界、保护与回执的确定性单测，运行 `omnimux-clip` 全量单测、`verify:tools`、`test-agent-tools.mjs --all --budget`、`verify:skills` 与 `prepush:check`。
- 覆写左边缘 ID 说明：由于 OpenReel `prepareClipSplit` 将原 ID 保留在左半段并为右半段分配新 ID，从左边缘覆写某片段（例如 `[0, 4]` 被 `[0, 3]` 覆盖后仅剩 `[3, 4]`）时，`overwritten` 会将原 ID 记入 `removedClipIds`，并将幸存的右半段新 ID 记入 `splitClipIds`。
- 已知限制：`VideoEngine.composeFrameOnce` 中无 `trackId` 的全局 `motionInstances` 绘于所有轨后方，现有 `nativeClipsByTrack` 仅投影带 `trackId` 的项目，本 PR 保持既有投影范围不变。
- 原创与许可证声明：本变更全部为原创实现，复用本仓已有的 OpenReel `planLift`、`getVisibleTrackRenderOrder` 语义与 `contactSheet` FFmpeg 管线，未复制第三方代码、模板或视觉资产。

## 旧标准变更

- `plugins/plugins/omnimux-clip/src/live/headlessEdit.test.js` :: `set_transform handles media crop, replace-on-clearCrop, reset, overlays, and animated push-in keyframes`
  - 原断言：`assert.deepEqual(b2.results[0], ...)` 期望 `set_transform` 回执不包含 `coordinateSpace` 字段。
  - 变更理由：本 PR 显式向 `set_transform`、`add_text` 与 `add_solid` 回执补充 `coordinateSpace`（媒体为 `center-px-offset`，文字/图形为 `normalized-0-1`），消除双坐标系盲猜。
  - 新期望证据：该用例更新为校验 `coordinateSpace: 'center-px-offset'`，并在 `plugins/plugins/omnimux-clip/src/timeline/layersAndOverwrite.test.js` 校验文字与纯色层返回 `normalized-0-1` 及媒体返回 `center-px-offset`。
- `plugins/plugins/omnimux-clip/src/session-isolation.test.js` :: `tools & broker: background autoOpen fails fast on queued open and distinguishes conversation-inactive EDITOR_OFFLINE`
  - 原断言：在另一会话持活窗口且未传 `autoOpen` 时，调用 `clip_snapshot({ projectId: createdB.projectId, times: [0] })` 期望抛出 `EDITOR_OFFLINE`（`reason: 'conversation-inactive'`）。
  - 变更理由：主干合并 #1580 后，带 `projectId` 的 `clip_snapshot` 按设计启用无头渲染回退（不再走纯实时 `EDITOR_OFFLINE` 分支），导致与 #1574 合入的旧断言在主干冲突。
  - 新期望证据：该用例改为对纯实时入口（省略 `projectId` 的 `clip_snapshot({ times: [0] })`，覆盖后台会话 `conversation-inactive`、无视口活跃窗口与全部断连三个分支，以及省略 `autoOpen` 的 `clip_export({ projectId, confirm: true })`）断言 `EDITOR_OFFLINE` 并保持 `exportBegins === 0`，同时保留带过期 `windowInstanceId` 仍走实时拒止。
