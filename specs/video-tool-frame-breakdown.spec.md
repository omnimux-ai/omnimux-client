# 视频节点逐帧拉片工具

- 关联工单：#1313
- 基准提交：`4fa09730a`

## 背景与目标

为无限画布视频节点新增「逐帧拉片」工具（视频工具栏系列 PR 7/11），支持创作者在弹窗中按需多选 `分镜`、`动态`、`音乐` 三个拆解维度（至少保留 1 项），组合调用本地 `video_scene_detect`（含转场分类）、`video_forensics`、`audio_analyze` 与 Hub `headlessSkill`（复用 `workflow-video-deconstruct` 新增的 Mode 4），生成带关键帧缩略图与动态列结构的独立 `.htable` 表格节点（`origin: 'video_frame_breakdown'`），源视频节点保持零侵入。

## 假设

1. **复用既有技能名 `workflow-video-deconstruct`**：增量补充 Mode 4（逐帧拉片模式），含防提示注入约束与调用方语言覆盖说明，不新增技能目录名，避免扩散修改跨仓技能治理清单。
2. **复用 PR #1308 安全基座**：后端复用 `resolveContainedVideoRef`（项目根/工作区/媒体目录严格范围约束 + 软链接拦截 + 已存外部导入节点校验 + `@omnimux/host-kit` `isPrivateHostname` SSRF 校验）与异步 `computeAsyncVideoFingerprint`，零同步 `fs` I/O。
3. **维度驱动列结构与无虚假数据**：基础必含 `镜头`、`分镜画面`、`时间码`；仅按用户所选维度追加 `景别与转场` / `画面内容`（`shots`）、`运镜与动态`（`motion`）、`台词与音乐`（`music`）。无音轨时显式标注 `未检测到音轨`，缺失本地分析能力时仅跳过对应辅助提示，不伪造检测数值。
4. **统一派生表格契约与就地重试**：`targetNodeId` 复用前置校验；`TableNode` 登记失联自愈；`retryDerivedTableNode` 保留原所选 `breakdownDimensions` 就地重跑；删除源节点后重试不生成悬空连线。

## 证伪方式

1. `dimensions` 为空或包含非法值未返回 400；`blob:`/`file:` 地址、越界本地路径、软链接或内网/元数据/单标签主机名 URL 未返回 400；跨来源未返回 403；`targetNodeId` 被非表格或他源占用未返回 400。
2. 未配置 `headlessSkill` 或无可用视频理解模型时仍返回 200，或返回空 `shots` 未报错 `502 shots-empty`，或调用前后文件指纹变化未返回 `409 stale-input`。
3. 不同维度组合生成的表格列数与标题不匹配所选维度，或无音轨视频仍输出虚假音乐情绪描述。
4. 弹窗允许取消全部维度后仍可点击 `开始拉片`，或源视频节点在任务途中被删除导致衍生表格永久卡在加载态，或重试时丢弃原维度配置 / 生成悬空连线。

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：contract
- 决策边界：仅在 `omnimux-workflow` 扩展 `workflow-video-deconstruct/SKILL.md`（Mode 4）、新增 `POST /omnimux-workflow/api/workspaces/:workspaceId/breakdown-video` 接口、共享纯契约、下游表格规划器/执行器、拉片维度选择弹窗及 `TableNode` 接线；不改动 `omnimux-video` 与跨仓技能治理文件。

### 对标 1：仓内视频分镜表 `videoStoryboard`

- 来源：`plugins/plugins/omnimux-workflow/src/workflow/videoStoryboard/service.ts`、`plugins/plugins/omnimux-workflow/src/canvas/editor/utils/planVideoStoryboardDownstream.ts`
- 固定版本：`9a3820e7e`
- 证据引用：`src/workflow/videoStoryboard/service.ts:201-684`、`src/canvas/editor/utils/planVideoStoryboardDownstream.ts:1-309`
- 证据等级：source-read
- 许可证核验：仓内自有代码，直接复用。
- 借鉴点：复用 `TableStorageService.saveTable`、`.htable` 附件缩略图落盘（`persistProjectMedia`）、`targetNodeId` 前置占用校验、`findDerivedDownstreamPosition` 无重叠槽位规划与 `TableNode` 失联自愈机制。
- 不采用及原因：不沿用 `videoStoryboard` 内的同步 `existsSync`/`statSync`/`mkdirSync`/`unlinkSync` 与无范围校验的 `resolveVideoAbsolutePath`；改为全程 `node:fs/promises` 异步 I/O 并复用 `resolveContainedVideoRef` 与 `computeAsyncVideoFingerprint`。
- 反面样本或已知限制：固定 6 列分镜表无法表达用户的按需维度选择（如仅分析运镜动态或仅拆音乐节拍），且不含转场分类与音频轨道探测摘要。

### 对标 2：仓内视频内容拆解 `videoDeconstruct`

- 来源：`plugins/plugins/omnimux-workflow/src/workflow/videoDeconstruct/service.ts`
- 固定版本：`9a3820e7e`
- 证据引用：`src/workflow/videoDeconstruct/service.ts:158-230`
- 证据等级：source-read
- 许可证核验：仓内自有代码，直接复用。
- 借鉴点：复用 `readTargetNodeId`、`findTargetNodeReuseBlock`、`resolveVideoAnalyzeModel`、`describeVideoAnalyzeModelFailure`、`describeVideoAnalyzeFailure` 与 `WORKFLOW_VIDEO_DECONSTRUCT_SKILL`。
- 不采用及原因：不新建独立技能名，避免扩散修改跨仓技能治理清单；不在 `videoDeconstruct` 内部堆叠维度参数与音频/动态探测逻辑，而是独立 `videoBreakdown` 模块保持单一职责。
- 反面样本或已知限制：若将拉片强塞进五维拆解接口，会破坏现有 `video_deconstruct` 节点的复用与重试语义。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（基于现状最小改动：扩展 `videoStoryboard` 参数支持多选维度并共用同一 `origin`） | 少建一组路由与规划器 | 破坏既有 `video_storyboard` 固定 6 列与旧版同源复用逻辑，沿用同步 `fs` 与弱路径校验 | 重试旧分镜表可能覆盖维度列，且同步 I/O 阻塞 Host 主线程 | 放弃 |
| 方案 B（独立 `videoBreakdown` 模块 + Mode 4 + 全程异步安全路径 + 独立 `VideoBreakdownModal`） | 与分镜表完全解耦、零同步 `fs`、严格路径边界、按需列结构、保留原维度重试 | 新增一组契约/服务/弹窗模块 | 实时目录缺分析模型或无音轨时须显式说明与报错 | 采用 |

### 证伪条件与最小验证

- 推翻条件：Mode 4 导致既有拆解/分镜单测回归失败，或异步抽帧/落盘路径越界测试未拦截逃逸。
- 最小实验：单测覆盖全部维度列组合、`hasAudio === false` 显式标注、越界/软链接/SSRF 400、跨来源 403、`targetNodeId` 冲突 400、指纹变更 409、删源节点重试无悬空边、源节点途中卸载不影响衍生表结算，以及 `VideoBreakdownModal` 亮暗主题与 390px 窄屏实测。
- 原创与许可证声明：全部为仓内原创实现，未复制第三方代码或视觉资产。

## 旧标准变更

- `plugins/plugins/omnimux-workflow/src/canvas/editor/utils/toolbarDerivedTaskContract.test.mjs` :: `TOOLBAR_DERIVED_ACTION_REGISTRY: 覆盖全部 16 个工具栏派生操作并满足统一契约`
  - 原断言：`TOOLBAR_DERIVED_ACTION_REGISTRY.length === 17` 且 `ids.size === 17`。
  - 变更原因：新增第 18 个工具栏派生操作 `frame-breakdown`（`origin: 'video_frame_breakdown'`），严格遵守既有 `always-create`、`buttonShowsTaskStatus: false`、`sourceNodeMutation: 'none'` 与 `immediate` 契约。
  - 新期望证据：更新期望数量为 `18`，并继续校验与 `DERIVED_TASK_ORIGINS` 完全一致及全部统一契约字段。
