# 视频节点元素替换与动作迁移工具

- 关联工单：#1318
- 基准提交：`22ee612c4`

## 背景与目标

为无限画布视频节点新增「元素替换与动作迁移」弹窗工具（视频工具栏系列 PR 10/11）。用户在双分段弹窗中切换 `元素替换` 或 `动作迁移`，从画布已有图片节点多选参考图（受模型实时 `maxImageRefs` 上限约束），并可选用快捷指令模板或自定义场景描述；确认后在画布创建连接源视频与所有选中参考图的预配下游视频生成节点（先配后跑，不自动提交付费生成请求）。

## 假设

1. **模式驱动实时目录选型**：`element_replace` 优先选用支持 `video_edit` 且 `maxImageRefs !== 0` 的实时模型，缺失时显式选用支持 `video_multi_ref` 且 `maxImageRefs !== 0` 的模型；`motion_transfer` 仅选用支持 `video_multi_ref` 且 `maxImageRefs !== 0` 的实时模型；零硬编码模型 ID、零静默回退。
2. **多源连线与上限守卫**：`planVideoElementReplaceNode` 去重并过滤实时存在且非源视频节点本身的图片节点，按 `maxImageRefs` 截断，生成从源视频与全部选中参考图连向下游生成节点的独立血缘边（不修改源节点）。
3. **先配后跑与完备状态**：未选择参考图或无可用模型时禁用确认并给出明确提示；切换标签若导致 `maxImageRefs` 变小自动裁剪已选列表；关闭或卸载弹窗时恢复焦点；文本框内 Escape 带输入法合成守卫。

## 证伪方式

1. 选中 `maxImageRefs === 0` 的视频模型用于元素替换或动作迁移，或未选中任何参考图仍可点击确认创建。
2. 连线漏连源视频或漏连/重复连接选中参考图，或未按 `maxImageRefs` 截断上限。
3. 自动调用 `startNodeExecution` 扣费生成，或暗/亮主题不可用提示对比度不达标，或 390px 窄屏横向溢出。

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：contract
- 决策边界：在 `omnimux-workflow` 新增 `elementReplaceContract.ts`、`planVideoElementReplaceDownstream.ts`、`useVideoElementReplaceAction.ts`、`VideoElementReplaceModal.tsx`，并接入 `registry.ts`、`useVideoNodeTools.tsx`、`MaterialNode/index.tsx`、`videoTools.css` 与双语字典；不改动服务端路由与上游网关协议。

### 对标 1：仓内云端视频工具目录解析器 `cloudVideoToolCatalog`

- 来源：`plugins/plugins/omnimux-workflow/src/shared/videoTools/cloudVideoToolCatalog.ts`
- 固定版本：`22ee612c4`
- 证据引用：`src/shared/videoTools/cloudVideoToolCatalog.ts:1-310`
- 证据等级：source-read
- 许可证核验：仓内自有代码，直接复用。
- 借鉴点：复用 `listCloudVideoModelsForOperation`，在此基础上增加 `maxImageRefs !== 0` 过滤与按操作优先级尊重 `catalog.defaults.video`。
- 不采用及原因：不直接用仅过滤 `videoMax` 的 `resolveCloudVideoToolModel`，因元素替换与动作迁移还必须强制至少接受 1 张图片参考。
- 反面样本或已知限制：若仅检查 `videoMax > 0`，会选出纯视频编辑而不接受参考图的模型，导致参考图连线失效。

### 对标 2：仓内逐帧拉片弹窗 `VideoBreakdownModal`

- 来源：`plugins/plugins/omnimux-workflow/src/canvas/editor/components/VideoTools/VideoBreakdownModal.tsx`
- 固定版本：`22ee612c4`
- 证据引用：`src/canvas/editor/components/VideoTools/VideoBreakdownModal.tsx:1-196`
- 证据等级：source-read
- 许可证核验：仓内自有代码，直接复用交互模式。
- 借鉴点：沿用 L2 不透明弹窗背板、`role="dialog"`、`aria-modal="true"`、`useCanvasDismissLayer` Escape 关闭及 `open: true -> false` 与卸载双路径焦点恢复。
- 不采用及原因：新增双分段标签、画布参考图多选网格（含上限禁用态）与快捷模板胶囊。
- 反面样本或已知限制：弹窗打开期间若源节点被删卸载，缺卸载清理会丢失焦点恢复。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（基于现状最小改动：不提供弹窗，直接创建空生成节点并提示用户手选图片） | 开发工作量小 | 用户需手动连线多张参考图、手选模式并自行查找可用模型，难以区分替换与动作迁移 | 易漏连参考图或选到不支持多参考的线路 | 放弃 |
| 方案 B（独立 `elementReplaceContract` + 双分段 `VideoElementReplaceModal` + 多源连线规划器） | 自动过滤可用模型与上限、一次生成完整多图拓扑、严守先配后跑 | 新增一组轻量契约与弹窗文件 | 画布无图片节点时须清晰呈现空态引导 | 采用 |

### 证伪条件与最小验证

- 推翻条件：`maxImageRefs === 0` 模型被选中，或选中 0 张参考图可确认，或多源连线缺漏/重复，或 390px 窄屏溢出。
- 最小实验：单测覆盖双模式模型优先级、`maxImageRefs === 0` 排除、候选图过滤、上限裁剪与多边拓扑；真实浏览器验证双标签、空选禁用、2/2 上限锁定、暗/亮不可用对比度、390px 窄屏与确认输出。
- 原创与许可证声明：全部为仓内原创实现，未复制第三方代码或视觉资产。
