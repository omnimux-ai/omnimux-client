# 视频节点智能续写工具

- 关联工单：#1317
- 基准提交：`7ad6a62c9`

## 背景与目标

为无限画布视频节点新增「智能续写」工具（视频工具栏系列 PR 9/11）。用户点击后在视频画面顶部显示前置片段引导提示，在卡片下方展开可拖动区间条与可选续写描述输入框；全片模式直接派生连接 `operation: 'video_extend'` 的下游视频生成节点，截段模式先调用既有 `/trim-video` 裁剪前置片段节点再串联下游 `video_extend` 生成节点。全流程遵循先配后跑原则，不自动发起付费生成请求。

## 假设

1. **复用统一实时目录解析器**：直接调用 `resolveCloudVideoToolModel(catalog, ['video_extend'])`，自动排除不可用线路、BYOK 线路与 `videoMax === 0` 的操作变体，零硬编码模型 ID、零静默回退。
2. **先配后跑与状态隔离**：下游生成节点以 `status: 'empty'`、`executionStatus: 'idle'` 创建并选中，不调用 `startNodeExecution`；局部截段先独立结算 `trimNode`（`undoStep: false`）再创建续写生成节点（`undoStep: true`），避免突变被拒或撤销导致占位卡卡死。
3. **时长真源与生命周期一致**：`VideoSmartExtendBar` 使用 `touchedRef` 追踪用户是否拖选并透传实时解析的 `durationSeconds`；异步截取不随源视频节点卸载而中断，仅在工作区切换时取消。

## 证伪方式

1. 目录缺失支持 `video_extend` 的可用模型时仍允许确认创建，或错误回退到 `video_edit` / `video_multi_ref`。
2. 截段续写未先裁剪前置片段节点，或后置续写突变被拒导致截取节点卡在加载态，或视频元数据晚到导致全片误裁。
3. 自动触发付费生成请求，或顶部引导与内联栏违反 `DESIGN.md` 语义 Token / 对比度 / 窄屏不溢出规范。

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：contract
- 决策边界：仅在 `omnimux-workflow` 新增 `planVideoSmartExtendDownstream.ts`、`videoSmartExtendRunner.ts`、`useVideoSmartExtendAction.ts`、`VideoSmartExtendBar.tsx` 并接入 `registry.ts`、`useVideoNodeTools.tsx`、`MaterialNode/index.tsx`、`videoTools.css` 与双语字典；不修改服务端路由与上游协议。

### 对标 1：仓内云端视频工具目录解析器 `cloudVideoToolCatalog`

- 来源：`plugins/plugins/omnimux-workflow/src/shared/videoTools/cloudVideoToolCatalog.ts`
- 固定版本：`7ad6a62c9`
- 证据引用：`src/shared/videoTools/cloudVideoToolCatalog.ts:1-310`
- 证据等级：source-read
- 许可证核验：仓内自有代码，直接复用。
- 借鉴点：复用 `resolveCloudVideoToolModel(catalog, ['video_extend'])` 统一过滤 `isChannelGroupAvailable`、`!isByokGroup`、`videoMax > 0` 与 `routing.groupId` 透出。
- 不采用及原因：不回退至 `video_edit` 或 `video_multi_ref`，因续写契约要求显式 `video_extend` 语义。
- 反面样本或已知限制：当线路将 `inputs.video.max` 限制为 0 时须显式返回不可用并禁用确认。

### 对标 2：仓内片段重拍内联条 `VideoReshootBar`

- 来源：`plugins/plugins/omnimux-workflow/src/canvas/editor/components/VideoTools/VideoReshootBar.tsx`
- 固定版本：`7ad6a62c9`
- 证据引用：`src/canvas/editor/components/VideoTools/VideoReshootBar.tsx:1-184`
- 证据等级：source-read
- 许可证核验：仓内自有代码，直接复用模式。
- 借鉴点：沿用 `touchedRef`、`durationSeconds` 透传、IME Escape 守卫、`dismissOnEscape: !submitting`、`.wf-slot-well__spin` 与 `--dsw-alias-interactive-bg-hover-danger` 不可用徽标。
- 不采用及原因：智能续写额外需要 `overlayContent` 顶部引导胶囊 `VideoSmartExtendCue` 以提示用户截取前置视频。
- 反面样本或已知限制：元数据晚到且未追踪 `touchedRef` 会把全片续写误裁为默认 10 秒。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（基于现状最小改动：复用 `VideoReshootBar` 仅靠 prop 切换文案） | 少建一个组件文件 | 耦合重拍与续写的不同提示槽位（顶部引导胶囊）、默认模型查询策略与后续迭代路径 | 后续分别调整续写时长/尾帧策略易产生分支膨胀 | 放弃 |
| 方案 B（独立 `VideoSmartExtendBar` + `VideoSmartExtendCue` + 独立规划器/执行器，复用共享 `cloudVideoToolCatalog` 与 `VideoRangeScrubber`） | 职责清晰、零重复目录逻辑、完整继承 PR 8 全部防御契约 | 新增一组轻量文件 | 目录缺 `video_extend` 模型时须清晰禁用并说明原因 | 采用 |

### 证伪条件与最小验证

- 推翻条件：`video_extend` 缺失时仍能创建节点，或截段后置突变被拒导致 `trimNode` 永久卡死，或亮暗/390px 对比度/溢出不达标。
- 最小实验：单测覆盖全片/截段拓扑、分组扩展、独立结算、删节点守卫与工作区切换中断；真实浏览器验证暗色、无可用模型暗/亮对比度、亮色与 390px 窄屏。
- 原创与许可证声明：全部为仓内原创实现，未复制第三方代码或视觉资产。
