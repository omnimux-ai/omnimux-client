# 图片节点打光效果编辑器（SVG 光球 + 动态图生图模型）

## 假设

1. 6 向主光源、亮度（`0–100%`）、光源色调、智能模式与轮廓光开关可由纯函数 `relightPrompt.ts` 确定性编译，无需 WebGL/GPU 实时光追渲染器。
2. 提交时复用实时目录动态选模与 `spawnCloudImageEditNode`（`autoRun: true`）创建并运行下游生图节点，源图零修改。

## 证伪方式

1. 非法色值注入或越界亮度未清洗。
2. 智能模式或轮廓光关闭时仍输出对应冲突描述。
3. 无可用图生图模型时仍可提交。

## 开源对标与方案决策

- 决策级别：L2-Light
- 决策类型：ux-paradigm
- 决策边界：为 `omnimux-workflow` 图片节点「更多」菜单新增「打光」编辑器（PR 8/12，Issue #1262），零新增依赖。

### 对标 1：LibTV 打光效果面板

- 来源：LibTV 公开 Web 产品（`https://www.libtv.com`）
- 固定版本：2026-12-27 实机观察版本（Web v1.5.1）
- 证据引用：https://www.libtv.com（Issue #1262 记录的透视/正面切换、交互光球、智能模式、亮度/颜色/6 向光与轮廓光面板）
- 证据等级：local-run
- 许可证核验：闭源商业产品，仅参考交互结构，未复制代码或视觉资产
- 借鉴点：光球拖拽预览光锥方向，右侧集中提供 6 向快捷按钮与亮度/色调/轮廓光开关。
- 反面样本或已知限制：SVG 光球仅示意主光方向与色调，不模拟真实次表面散射、局部遮挡阴影或环境反光。
- 不采用及原因：不引入 WebGL/Three.js 渲染管线，也不在本地用简单滤镜冒充重打光。

### 对标 2：本仓 `ImageTools` 共享编辑器规范

- 来源：本仓 `plugins/plugins/omnimux-workflow/src/canvas/editor/components/ImageTools/`
- 固定版本：基准提交 `1a2d679a8`（2026-12-27）
- 证据引用：PR #1254（`plugins/plugins/omnimux-workflow/src/canvas/editor/components/ImageTools/derivedImageNodeRunner.ts`）
- 证据等级：source-read
- 许可证核验：Apache-2.0（本仓自有代码复用）
- 借鉴点：复用 `listImageEditModels` / `resolveImageEditModel`、`spawnCloudImageEditNode` 与双主题 Token 样式。
- 反面样本或已知限制：当实时模型目录没有可执行图生图模型时，重打光无法在本地合成替代结果，必须禁用提交并提示用户先配置渠道。
- 不采用及原因：不写死任何固定模型名。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（基于现状最小改动，在本地 Canvas 用径向渐变叠层模拟光照） | 零等待 | 无法改变真实人物阴影与环境反光，观感假 | 无法满足商业主图重打光诉求 | 放弃 |
| 方案 B（SVG 交互光球 + `relightPrompt.ts` + 动态云端图生图） | 真实光影重绘、零新增依赖、低能耗预览 | 依赖在线可用图生图模型 | 无可用模型时禁用提交并明确提示 | 采用 |

### 证伪条件与最小验证

- 推翻条件：若光球拖拽触发画布平移，或非法色值进入编译提示词，则收紧事件隔离与清洗正则。
- 最小实验：运行 `relightPrompt.test.mjs` 与隔离 `canvas-harness` 亮/暗双主题交互验证。
- 原创与许可证声明：全部源码、测试、样式与文案均为本仓原创实现。
