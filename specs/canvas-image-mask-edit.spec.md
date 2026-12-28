# 局部擦除与重绘（共享蒙版编辑组件与双图参考策略）

## 假设

1. 单一共享内联蒙版编辑组件（支持画笔、框选、橡皮擦、笔刷大小、撤销/重做）可同时驱动「擦除」与「重绘」两项工具，无需上游新增专属二进制 mask 接口。
2. 本地 Canvas 2D 合成高对比度品红蒙版引导图（长边封顶 2048px）并经 `importMediaBytes` 落盘；当所选模型支持 ≥ 2 张参考图（或无上限）时同时连入原图与引导图，否则仅连入引导图并自动调整提示词说明。

## 证伪方式

1. 擦除全部笔画后仍允许提交，或重绘提示词为空时仍允许提交。
2. 模型 `maxReferences === 1` 时仍传入两张参考图，或原图节点被错误修改。
3. 撤销/重做破坏笔触顺序，或画布拖拽过程中指针逃出后卡死。

## 开源对标与方案决策

- 决策级别：L2-Light
- 决策类型：ux-paradigm
- 决策边界：在 `omnimux-workflow` 画布「更多 > 擦除 / 重绘」新增纯蒙版编译器、Canvas 2D 引导图合成器与共享内联编辑浮层（PR 10/12，Issue #1264），复用既有 `spawnCloudImageEditNode` 的 `extraSourceNodeId` 连线能力，通过先上传引导图再落盘就绪节点（不扩展 `DERIVED_TASK_ORIGINS`）适配上游动态目录模型，零新增依赖。

### 对标 1：LibTV 擦除与重绘交互

- 来源：LibTV 公开 Web 产品（`https://www.libtv.com`）
- 固定版本：2026-12-27 实机观察版本（Web v1.5.1）
- 证据引用：https://www.libtv.com（Issue #1264 记录的卡片上方工具条 + 下方参数条内联编辑体验）
- 证据等级：local-run
- 许可证核验：闭源商业产品，仅参考交互流程，未复制代码、图标或视觉资产
- 借鉴点：画笔、框选、橡皮、滑块与撤销/重做收于顶部胶囊条，重绘模式在底部补充提示词输入与实时模型/参数选择。
- 反面样本或已知限制：闭源后端提供专用掩码协议，本仓上游当前走标准 `image_to_image` / `multi_reference` 通道，因此通过本地引导图与单/双图提示词分流适配。
- 不采用及原因：不伪造上游二进制 mask 端点，也不改动原图节点状态。

### 对标 2：本仓 `ImageTools` 共享编辑器规范

- 来源：本仓 `plugins/plugins/omnimux-workflow/src/canvas/editor/components/ImageTools/`
- 固定版本：基准提交 `ea8a473ef`（2026-12-27）
- 证据引用：PR #1254 / #1286（`derivedImageNodeRunner.ts`、`derivedNodeLayout.ts`）
- 证据等级：source-read
- 许可证核验：AGPL-3.0（本仓自有代码复用）
- 借鉴点：复用 `listImageEditModels` / `resolveImageEditModel`、`planDerivedImageNode`、`planDerivedImageSettlement`、`spawnCloudImageEditNode` 与双主题 Token 样式。
- 反面样本或已知限制：上传引导图时若中途切换工作区，需在落盘节点前 fail-closed 退出；无可用图生图模型时禁用提交并明确提示。
- 不采用及原因：不把一次性引导图混入 `DERIVED_TASK_ORIGINS`，也不创建可能孤立停留在加载态的占位节点。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（基于现状最小改动，等待上游新增专属二进制 mask API） | 协议更原生 | 阻塞交付，且不同供应商兼容性不一 | 上游未提供该接口即完全不可用 | 放弃 |
| 方案 B（本地 Canvas 2D 蒙版引导图 + 共享编辑组件 + 动态单/双图参考策略） | 零依赖即时可用，兼容现有云端目录模型 | 复杂边缘依赖模型理解品红引导区 | 无可用图生图模型时禁用提交 | 采用 |

### 证伪条件与最小验证

- 推翻条件：若单测验证橡皮无法清空蒙版状态、参考模式分流错误，或真实画布亮/暗主题不可读，则退回修正。
- 最小实验：运行 `maskEditPrompt.test.mjs`、全量 `omnimux-workflow` 单测、`guard:popover`、`test:ui` 以及隔离 `canvas-harness` 亮/暗双主题交互验证。
- 原创与许可证声明：全部源码、测试与文案均为本仓原创实现。
