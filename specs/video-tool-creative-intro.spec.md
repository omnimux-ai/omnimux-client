# 视频节点创意片头两步式串联工具

- 关联工单：#1319
- 基准提交：`2a87e6148`

## 背景与目标

为无限画布视频节点新增「创意片头」两步式工具（视频工具栏系列 PR 11/11）。第 1 步支持拖动时间条定格选帧并输入片头标题；第 2 步提供 8 套原创视觉风格预设（含自定义风格描述）与可选的「文字动效视频」开关。确认后先调用既有 `/capture-frame` 抽取无损关键帧，再原子串联预配好的「片名海报生图节点」（图生图）与可选的「文字动效生视频节点」（首帧生视频）。全链路严格遵循先配后跑原则，不自动发起付费生成请求。

## 假设

1. **原创风格与零抄袭**：8 套预设（`smart_match`、`minimal_editorial`、`chinese_calligraphy`、`literary_handwriting`、`anime_impact`、`cyber_scifi`、`gothic_fantasy`、`custom`）全部为仓内原创描述与语义色 Token，零第三方文案复制、零中点符号。
2. **动态目录唯一真源**：生图海报节点调用既有 `resolveImageEditModel(catalog)`（仅在模型声明了比例选项时通过 `snapAspectRatioToModel` 对齐）；可选文字动效视频节点调用 `resolveCloudVideoToolModel(catalog, ['first_frame'])`。无可用生图模型时禁用确认并明确说明；无可用首帧视频模型时仅禁用动效勾选项。
3. **原子落图与失败保留表单**：先调用 `/capture-frame` 并校验工作区未切换；抽帧失败时保持弹窗打开且保留用户输入的标题/帧位置/风格，弹窗内以 `role="alert"` 展示可读错误；抽帧成功后单次 `undoStep: true` 原子创建 2 节点或 3 节点拓扑并选中海报节点，不自动触发生成。

## 证伪方式

1. 片头标题为空时仍允许进入第 2 步，或抽帧失败后弹窗关闭丢失表单状态。
2. 无可用生图模型时仍可点击创建片头链路，或硬编码任何生图/生视频模型 ID，或画幅比例写入模型未声明的值。
3. 2 节点/3 节点连线顺序错误、未扩展父分组包围盒，或自动触发 `startNodeExecution` 付费请求。

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：contract
- 决策边界：在 `omnimux-workflow` 新增 `creativeIntroPresets.ts`、`planVideoCreativeIntroDownstream.ts`、`videoCreativeIntroRunner.ts`、`useVideoCreativeIntroAction.ts`、`VideoCreativeIntroModal.tsx`，并接入 `lineageOrigins.ts`、`registry.ts`、`useVideoNodeTools.tsx`、`MaterialNode/index.tsx`、`videoTools.css` 与双语字典；不改动服务端路由与上游协议。

### 对标 1：仓内生图目录解析器 `catalogResolver`

- 来源：`plugins/plugins/omnimux-workflow/src/shared/imageTools/catalogResolver.ts`
- 固定版本：`2a87e6148`
- 证据引用：`src/shared/imageTools/catalogResolver.ts:1-165`
- 证据等级：source-read
- 许可证核验：仓内自有代码，直接复用。
- 借鉴点：直接复用 `resolveImageEditModel` 与 `snapAspectRatioToModel`，严守实时目录真源且零硬编码模型 ID。
- 不采用及原因：不复用 `spawnCloudImageEditNode`（其面向单节点即时生成），改为纯多节点链式规划器以在同一撤销步中原子串联抽帧、海报生图与可选首帧生视频。
- 反面样本或已知限制：若模型未声明 `aspectRatio` 选项，严禁写入未声明比例值。

### 对标 2：仓内视频抽帧路由契约 `videoFrameCapture/schema`

- 来源：`plugins/plugins/omnimux-workflow/src/workflow/videoFrameCapture/schema.ts`
- 固定版本：`2a87e6148`
- 证据引用：`src/workflow/videoFrameCapture/schema.ts:35-119`
- 证据等级：source-read
- 许可证核验：仓内自有代码，直接复用接口。
- 借鉴点：直接复用 `captureVideoFrame`（`mode: 'current'`, `timeSeconds`），获得无损关键帧路径与媒体地址后直接落入已结算的导入图片节点。
- 不采用及原因：不自行新增抽帧后端接口，避免重复安全校验与媒体落盘路径。
- 反面样本或已知限制：抽帧期间若用户切换工作区，须在返回后检查 `getLiveWorkspaceId() === workspaceId` 放弃写图。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（基于现状最小改动：先抽帧再让用户手工创建生图与生视频节点） | 改动少 | 打断创作流程，需要反复拖拽连线与手写风格提示词 | 用户漏设 `image_to_image` 或 `first_frame` 模式 | 放弃 |
| 方案 B（两步式 `VideoCreativeIntroModal` + 8 套原创预设 + 原子 2/3 节点链式规划器） | 一键搭齐可审核片头链路，抽帧失败保留表单可重试，严守先配后跑 | 新增一组轻量预设/规划/弹窗文件 | 目录缺生图或首帧视频模型时须清晰分层禁用 | 采用 |

### 证伪条件与最小验证

- 推翻条件：空标题可推进第 2 步，抽帧失败关闭弹窗丢输入，或 2/3 节点拓扑断连/重复/自动触发付费生成。
- 最小实验：单测覆盖 8 套预设零中点、双语提示词构建、2 节点/3 节点拓扑、分组扩展、抽帧失败保留状态与工作区切换守卫；真实浏览器验证第 1 步空标题禁用、第 2 步 8 预设/自定义输入框/动效开关、暗/亮主题与 390px 窄屏。
- 原创与许可证声明：8 套预设名称与提示词均为原创编写，未复制第三方文案或视觉资产。
