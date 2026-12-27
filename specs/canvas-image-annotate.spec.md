# 图片节点矢量标注（画笔、矩形、文字、撤销重做）

## 假设

1. 画笔、矩形与文字标注以归一化 `[0..1]` 矢量状态机维护在纯逻辑模块 `annotateModel.ts`，可脱离 React/DOM 完成撤销、重做、空笔触裁剪与长度边界单测。
2. 保存时通过 Canvas 2D 按原图自然分辨率合成 PNG 并落盘为右侧独立下游图片节点，原图节点零侵入；纯 `fillText` 绘制无 HTML 注入风险。

## 证伪方式

1. 零位移画笔、极小矩形或纯空白文字被错误写入历史栈。
2. 撤销/重做破坏历史顺序，或新写入未清空 redo 栈。
3. 保存操作修改源图片节点状态，或未在 `finally` 清零画布与释放对象地址。

## 开源对标与方案决策

- 决策级别：L2-Light
- 决策类型：ux-paradigm
- 决策边界：为 `omnimux-workflow` 图片节点工具栏右侧增加「标注」入口（PR 4/12，Issue #1258），零新增依赖，覆盖画笔、矩形、文字、色板、线宽与撤销/重做。

### 对标 1：LibTV 图片标注工具条

- 来源：LibTV 公开 Web 产品（`https://www.libtv.com`）
- 固定版本：2026-12-27 实机观察版本（Web v1.5.1）
- 证据引用：https://www.libtv.com（Issue #1258 记录的工具栏右侧标注入口与画笔/矩形/文字工具条实机观察）
- 证据等级：local-run
- 许可证核验：闭源商业产品，仅观察交互模式，未复制任何代码、图标或视觉资产
- 借鉴点：右侧图标快速进入标注态，顶部单行工具栏聚合绘制工具、色板、线宽、撤销/重做与保存。
- 不采用及原因：不引入 Excalidraw / Fabric.js 等重型画板依赖，使用轻量 SVG 预览 + Canvas 2D 合成即可满足单图快速批注需求。

### 对标 2：本仓 `ImageTools` 统一派生节点规范

- 来源：本仓 `plugins/plugins/omnimux-workflow/src/canvas/editor/components/ImageTools/`
- 固定版本：基准提交 `1a2d679a8`（2026-12-27）
- 证据引用：PR #1254（`plugins/plugins/omnimux-workflow/src/canvas/editor/components/ImageTools/derivedImageNodeRunner.ts`）
- 证据等级：source-read
- 许可证核验：Apache-2.0（本仓自有代码复用，未引入第三方依赖）
- 借鉴点：通过 `overlayProps` 与 `runLocalDerivedImageTool` 复用统一派生与错误收敛链路。
- 不采用及原因：不支持跨会话可编辑图层持久化，保持轻量化与单文件精简。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（基于现状最小改动，接入第三方画板依赖） | 现成图形能力 | 增加数百 KB 体积与样式主题冲突 | 难与宿主双主题及键盘热键协调 | 放弃 |
| 方案 B（纯 TS 矢量模型 + SVG 预览 + Canvas 2D 合成） | 零依赖、原分辨率合成、纯逻辑易单测 | 暂不支持二次编辑历史图层 | 需复杂矢量编排时可升级至独立图层模型 | 采用 |

### 证伪条件与最小验证

- 推翻条件：若在缩放/高分屏下文字或线宽与 SVG 预览偏差明显，或画布拦截标注拖拽，则调整缩放映射与 `nodrag nowheel nopan` 隔离。
- 最小实验：运行 `annotateModel.test.mjs` 与隔离 `canvas-harness` 亮/暗双主题交互验证。
- 原创与许可证声明：全部源码、测试、样式与文案均为本仓原创实现。
