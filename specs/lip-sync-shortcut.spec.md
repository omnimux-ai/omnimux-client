# 无限画布对口型快捷入口与拼接主按钮悬停修复（`lip-sync-shortcut`）规范

## 目标与边界

在不修改 `plugins/plugins/omnimux/` 与 `plugins/plugins/omnimux-video/` 的前提下，为无限画布补齐云端对口型（`digital_human`）三个快捷创建入口与共用配置弹窗，并顺带修复「拼接视频」弹窗主确认按钮在悬停态下背景被基础规则覆盖的对比度缺陷。

- **三个快捷入口**：
  1. 图片节点工具栏「更多」菜单新增可固定的「对口型」入口，锁定当前人像图并允许选择画布内就绪音频（或暂不绑定）；
  2. 音频节点悬浮工具栏新增「对口型」按钮，锁定当前驱动音频并允许选择画布内就绪图片（或暂不绑定）；
  3. 画布多选恰好 1 个图片节点与 1 个音频节点时，悬浮多选工具栏显示中性「对口型」按钮，打开弹窗并预绑定两项输入。
- **先配置后运行（零自动计费）**：弹窗确认后只创建待配置视频生成节点（`status: 'empty'`、`executionStatus: 'idle'`、`prompt: ''`、`autoOperationId: null`），显式写入与模型声明槽位匹配的锁定 `slotBindings`，绝不自动提交或扣费。
- **动态目录真源**：通过实时 `CapabilityCatalog` 解析支持 `digital_human`（同时声明 `image` 与 `audio` 输入槽）的模型、默认渠道分组与声明参数，零硬编码模型 ID，无可用模型时展示明确禁用提示。
- **拼接按钮悬停修复**：在 `videoTools.css` 为 `.wf-vmerge-btn--primary:hover:not(:disabled)` 补充高优先级悬停规则，消费 `--omnimux-accent-hover`（回退 `--omnimux-accent-solid`），确保亮暗双主题主确认按钮悬停对比度清晰。

## 假设

1. 宿主运行环境提供的 `CapabilityCatalog` 包含至少一个满足 `operation.id === 'digital_human'` 且 `output.type === 'video'`、`listed !== false` 并声明 `image` 与 `audio` 双输入槽的模型（如当前内置目录中的 `minimax-h3-video`）。
2. `planCanvasInputMutation` 对新建 `digital_human` 节点不自动推断空 `slotBindings`，因此创建时必须显式写入与 `addEdges` 一一对应的锁定 `slotBindings`；后续在画布补连另一侧素材边时，系统保留原锁定槽位并自动填充缺失槽位。
3. 音频节点的 `duration`（或 `durationSeconds`/`durationSec`）字段可能为空，为空时弹窗回退使用模型声明的默认时长；存在正数时长时默认向上取整并钳制到模型声明区间。

## 证伪方式

- 在 `cloudVideoToolCatalog.test.mjs` 中验证 `listCloudVideoModelsForOperation(catalog, 'digital_human')` 正确解析双输入槽模型且不误要求视频输入，并保留 `operationInputs`。
- 在 `lipSyncContract.test.mjs` 中验证实时目录筛选、槽位名提取、声明参数投影、按音频时长默认收敛与边界校验，以及画布候选图片/音频过滤与稳定排序。
- 在 `planLipSyncDownstream.test.mjs` 中挂接真实内置 `minimax-h3-video` 目录与 `planCanvasInputMutation` / `prepareExecutionSlotGraph` / `findExecutionReadinessFailure`，验证图+音双绑定直接就绪、仅图绑定创建后补连音频即就绪、仅音绑定创建后补连图片即就绪，且同分组自动扩容、跨分组不误继承父分组。
- 在 `VideoLipSyncModal.test.mjs`、`VideoMergeModal.test.mjs`、`planMultiSelectActions.test.mjs` 与 `FloatingSelectionToolbar.test.mjs` 中验证弹窗交互、英文无中文泄露、亮暗主题 Token、无裸色值、无中点符号、工作区切换自动关闭、拼接按钮悬停规则与多选 1 图 + 1 音过滤契约。

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：contract
- 决策边界：在不修改 `plugins/plugins/omnimux/` 与 `plugins/plugins/omnimux-video/` 的前提下，扩展 `cloudVideoToolCatalog.ts` 以支持 `digital_human` 与 `operationInputs`，新增对口型纯契约、下游节点规划器、共用弹窗与三处画布入口（图片工具栏、音频工具栏、多选悬浮栏），并修复 `VideoMergeModal` 主确认按钮悬停样式。

### 对标 1：OmniMux 官方视频系列 API 与仓内 H3 对口型契约

- 来源：OmniMux 视频系列文档与仓内既有 H3 对口型实现
- 固定版本：基准提交 `b0a1476cc`（核查日期 2026-12-29）
- 证据引用：https://docs.omnimux.ai/en/api-reference/video-series、`plugins/plugins/omnimux/src/catalog/specs/video-models.yaml`、`plugins/plugins/omnimux/src/catalog/contract/submit-guard/map.js` 与 `plugins/plugins/omnimux-workflow/src/shared/validation/h3OperationReadiness.test.mjs`、`Issue #1409`
- 证据等级：source-read
- 许可证核验：仓内自有契约与文档复用，无第三方源码拷贝
- 借鉴点：直接复用现有 `digital_human` 操作契约、canonical routing（含 `videoLineQuote`）与 `slotBindings` 锁定机制，避免重复造轮子或新增私有路由
- 不采用及原因：不采用点击确认后直接调用云端生成接口的方案（避免绕过节点参数核查直接产生计费调用），也不新增硬编码模型列表
- 反面样本或已知限制：当前内置目录仅 `minimax-h3-video` 具备 `digital_human` 能力（支持 1 至 15 秒）；真实付费云端生成调用不在本次离线验收范围内

### 对标 2：仓内既有 `ImageCutoutModal` 与 `VideoUpscaleModal` 配置节点模式

- 来源：`plugins/plugins/omnimux-workflow/src/canvas/editor/components/ImageTools/ImageCutoutModal.tsx`、`plugins/plugins/omnimux-workflow/src/canvas/editor/utils/planVideoUpscaleDownstream.ts`
- 固定版本：基准提交 `b0a1476cc`
- 证据引用：`plugins/plugins/omnimux-workflow/src/canvas/editor/components/ImageTools/ImageCutoutModal.tsx`、`plugins/plugins/omnimux-workflow/src/canvas/editor/utils/planVideoUpscaleDownstream.ts` 与 `plugins/plugins/omnimux-workflow/src/canvas/editor/components/VideoTools/VideoUpscaleModal.tsx`
- 证据等级：source-read
- 许可证核验：仓内自有代码复用
- 借鉴点：延续先配置后运行、L2 高不透明无模糊弹窗、背景拖拽防误关、焦点保存与恢复以及工作区切换自动关闭的统一交互契约
- 不采用及原因：不复用 `slotBindings: {}` 空绑定方式，因为实测确认 `planCanvasInputMutation` 对 `digital_human` 不会自动绑定新连边，必须显式写入锁定 `slotBindings`
- 反面样本或已知限制：多选场景若仅选中单张图片加非音频节点不会展示入口，需至少保持「1 图 + 1 音」精确组合以避免干扰已有拼接视频与群组按钮

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（基于现状最小改动，让用户手动新建视频节点、切模型、选对口型并逐条连线） | 零新代码、无新弹窗 | 路径深、普通用户不易发现 `digital_human`，且容易误留提示词或漏绑音频 | 仅选好人像图或刚提取出语音后需要 5 步以上手工配置 | 放弃 |
| 方案 B（复用现有 `digital_human` 契约，在图片/音频/多选 3 处提供共用配置弹窗并显式锁定槽位） | 零后端/引擎改动、零自动计费、动态适配未来新增对口型模型、支持单素材创建后补连 | 需显式维护锁定 `slotBindings` 与三处入口状态同步 | 若网关下线全部 `digital_human` 模型，弹窗会显式提示不可用并禁用确认 | 采用 |

### 证伪条件与最小验证

- 推翻条件：使用内置 `minimax-h3-video` 目录调用 `planCanvasInputMutation` 创建的对口型节点在双绑后仍报就绪错误，或单绑后在画布补连另一侧素材会丢失原锁定槽位或篡改操作类型。
- 最小实验：在 `planLipSyncDownstream.test.mjs` 中跑通全部 3 种绑定路径，并在 W4 真实画布验收环境实测 3 处入口创建节点与 `VideoMergeModal` 悬停对比度。
- 原创与许可证声明：全部新增代码与样式均为仓内原创实现，未复制任何第三方代码或视觉资产。
