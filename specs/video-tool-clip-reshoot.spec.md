# 视频节点片段重拍工具

- 关联工单：#1315
- 基准提交：`4b0a638f9`

## 背景与目标

为无限画布视频节点新增「片段重拍」工具（视频工具栏系列 PR 8/11），同时建立 PR 8 至 PR 11 共用的实时云端视频工具目录解析器 `cloudVideoToolCatalog.ts`。用户可在源视频下方选择全片或局部区间并输入修改指令，系统派生连接预配好的下游视频生成节点并展开配置底栏供用户审核，不自动提交付费生成请求。

## 假设

1. **实时目录唯一真源**：`cloudVideoToolCatalog.ts` 同时支持带 `effectiveVideoVersion` 的线路组模型（`effectiveOperations`）与旧版扁平 `operations` 模型（按 `constraints.operations` 与线路输入上限收窄），绝不硬编码模型 ID，目录缺失可用模型时显式返回 `null` 并在界面禁用确认按钮。
2. **先配后跑**：所有下游生成节点均以 `status: 'empty'`、`executionStatus: 'idle'` 创建并选中，不自动调用 `startNodeExecution`。
3. **局部区间两步拓扑**：全片重拍（起止容差 ≤ 0.05s）直接将源视频连向重拍生成节点；局部区间重拍先复用既有 `/trim-video` 创建并收敛裁剪片段节点，再从该片段节点串联重拍生成节点。

## 证伪方式

1. `cloudVideoToolCatalog.ts` 选中 `selectable: false` 或线路未开放目标操作的模型，或遗漏 `routing.groupId` / 线路输入上限收窄，或在目录为空时仍返回兜底模型 ID。
2. 重拍动作自动触发付费生成请求，或在局部区间重拍时未先裁剪片段直接连接全片。
3. 目录无可用 `video_edit` / `video_multi_ref` 模型时界面仍允许点击确认重拍，或源视频节点在任务中途被删/切换工作区时向新工作区写入脏节点。

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：contract
- 决策边界：在 `omnimux-workflow` 新增共享 `cloudVideoToolCatalog.ts`、`planVideoReshootDownstream.ts`、`useVideoReshootAction.ts`、`VideoReshootBar.tsx`，并在 `registry.ts`、`useVideoNodeTools.tsx`、`MaterialNode/index.tsx` 与双语字典接线；不改动服务端路由与上游网关协议。

### 对标 1：仓内生图模型目录解析器 `catalogResolver`

- 来源：`plugins/plugins/omnimux-workflow/src/shared/imageTools/catalogResolver.ts`
- 固定版本：`4b0a638f9`
- 证据引用：`src/shared/imageTools/catalogResolver.ts:1-165`
- 证据等级：source-read
- 许可证核验：仓内自有代码，直接复用设计模式。
- 借鉴点：按操作优先级扫描实时 `CapabilityCatalog`，优先 `preferredModelId` 再取目录默认模型，零硬编码模型 ID，参数选项均从契约读取。
- 不采用及原因：图片工具无需处理视频线路组 `effectiveVideoVersion` 与 `effectiveOperations`，视频工具必须补充线路级约束收窄与 `routing.groupId` 透出。
- 反面样本或已知限制：若忽略 `channelGroups[].constraints.operations`，可能选到当前线路实际拒绝执行的视频操作。

### 对标 2：仓内视频线路约束校验 `lineConstraints`

- 来源：`plugins/plugins/omnimux-workflow/src/shared/validation/lineConstraints.ts`
- 固定版本：`4b0a638f9`
- 证据引用：`src/shared/validation/lineConstraints.ts:56-185`
- 证据等级：source-read
- 许可证核验：仓内自有代码，直接复用导出函数。
- 借鉴点：直接复用 `groupMatchesEffectiveVideoVersion`、`effectiveVideoOperations`、`applyEffectiveVideoDefaults` 与 `findDefaultChannelGroup`，确保派生节点参数默认值和线路路由与画布校验器单一真源一致。
- 不采用及原因：不复制其约束合并逻辑，避免前后端及后续校验发生契约漂移。
- 反面样本或已知限制：当线路将 `inputs.video.max` 限制为 0 时，`video_edit` / `video_extend` / `video_multi_ref` 均不可用，必须过滤。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（基于现状最小改动：复用 `catalogResolver` 简单模式在组件内过滤 `model.operations`） | 少建一个共享文件 | 遗漏 `effectiveOperations`、`routing.groupId` 与线路输入上限，后续 PR 9/10/11 需重复编写且易漂移 | 托管线路模型无法命中，或选中不支持视频输入的线路 | 放弃 |
| 方案 B（新建统一 `cloudVideoToolCatalog.ts` + 先配后跑规划器 + 内联 `VideoReshootBar`） | 复用 `lineConstraints` 单一真源，一次服务 PR 8 至 PR 11，零付费误触 | 新增共享目录解析器与单测 | 目录缺可用模型时须在界面清晰说明不可用原因 | 采用 |

### 证伪条件与最小验证

- 推翻条件：`cloudVideoToolCatalog` 选出不可执行模型或缺失 `routing`，或局部区间重拍绕过 `/trim-video` 直接连源视频。
- 最小实验：单测覆盖 `effectiveOperations` / 扁平 `operations` / `constraints.operations` / `selectable: false` / 空目录返回 `null`；规划器单测覆盖全片判定、分组包围盒扩展与 `status: 'empty'`；真实浏览器验证亮暗主题、不可用禁用态与 390px 窄屏。
- 原创与许可证声明：全部为仓内原创实现，未复制第三方代码或视觉资产。
