# 图片节点多角度编辑器（SVG 经纬球 + 动态图生图模型）

## 假设

1. 多角度相机参数（7 个预设、水平环绕 `0–345°`、垂直俯仰 `-90–90°`、3 档景别缩放与可选补充词）可由纯函数 `multiAnglePrompt.ts` 确定性编译，无需引入 Three.js/WebGL 等重型依赖。
2. 提交时通过实时模型目录动态解析可用 `image_to_image` / `multi_reference` 模型，并复用 `spawnCloudImageEditNode`（`autoRun: true`）派生已连线并自动执行的下游节点，源图零修改。

## 证伪方式

1. 拖拽经纬球与滑块/预设坐标不一致，或产生超出 `0–345°` / `-90–90°` 范围的值。
2. 硬编码固定模型 ID，或在无可用图生图模型时仍创建残缺节点。
3. 关闭提示词开关后仍将草稿内容拼入编译结果。

## 开源对标与方案决策

- 决策级别：L2-Light
- 决策类型：ux-paradigm
- 决策边界：为 `omnimux-workflow` 图片节点主工具栏新增「多角度」入口（PR 6/12，Issue #1260），零新增依赖，通过 SVG 经纬球与 CSS 3D 透视缩略图提供轻量可视化控位体验。

### 对标 1：LibTV 多角度编辑器

- 来源：LibTV 公开 Web 产品（`https://www.libtv.com`）
- 固定版本：2026-12-27 实机观察版本（Web v1.5.1）
- 证据引用：https://www.libtv.com（Issue #1260 记录的多角度预设胶囊、球体控位与环绕/俯仰/景别滑块交互）
- 证据等级：local-run
- 许可证核验：闭源商业产品，仅观察交互模式，未复制代码、图标或视觉资产
- 借鉴点：顶部 7 视角预设、左侧球体 + 四向箭头直观控位、右侧环绕/俯仰/景别滑块与可选提示词开关。
- 反面样本或已知限制：LibTV 为闭源在线服务且视角重绘依赖私有模型；CSS 3D 透视预览仅表达相机方位趋势，不能替代真实三维网格光照与遮挡关系。
- 不采用及原因：不引入 WebGL/Three.js 运行时包，使用轻量 SVG + CSS `perspective`/`rotateX`/`rotateY` 实现低能耗预览。

### 对标 2：本仓 `ImageTools` 动态选模与派生链路

- 来源：本仓 `plugins/plugins/omnimux-workflow/src/shared/imageTools/catalogResolver.ts`
- 固定版本：基准提交 `1a2d679a8`（2026-12-27）
- 证据引用：PR #1254（`plugins/plugins/omnimux-workflow/src/canvas/editor/components/ImageTools/derivedImageNodeRunner.ts`）
- 证据等级：source-read
- 许可证核验：Apache-2.0（本仓自有代码复用）
- 借鉴点：严格从实时目录解析可用 `image_to_image` 模型，并复用 `spawnCloudImageEditNode` 原子创建下游生图节点。
- 反面样本或已知限制：目录中若未启用支持图片编辑的模型，提交按钮会禁用且无法离线本地生成新视角。
- 不采用及原因：不伪造默认模型或降级回退至未验证渠道。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（基于现状最小改动，在主面板内用 Three.js 渲染 3D 相机球） | 真 3D 网格 | 增大画布包体积与 GPU 上下文竞争 | 低配笔记本打开多个编辑器易掉帧 | 放弃 |
| 方案 B（纯 SVG 经纬球 + CSS 3D 预览 + `multiAnglePrompt.ts`） | 零新增依赖、低 CPU/内存占用、单测覆盖完整 | 非真实网格光照预览 | 需要专业 3D 运镜布景时用户可使用独立导演台 | 采用 |

### 证伪条件与最小验证

- 推翻条件：若在无可用图生图模型时仍可提交，或球体拖拽在画布内误触发画布平移，则收紧禁用态与事件隔离。
- 最小实验：运行 `multiAnglePrompt.test.mjs` 与隔离 `canvas-harness` 亮/暗双主题交互验证。
- 原创与许可证声明：全部源码、测试、样式与文案均为本仓原创实现。

## 回归验证

### 水平 0° 方位词与非零俯仰角冲突

- 输入范围：穷举全部 `24 × 13 × 3 = 936` 组 `(azimuthDeg ∈ 0..345步长15, elevationDeg ∈ -90..90步长15, shotScale ∈ {close, medium, wide})` 坐标组合及 7 个 `MULTI_ANGLE_PRESETS` 预设。
- 性质：水平方位 `describeAzimuth(0)` 不包含垂直俯仰词「平视」；当 `elevationDeg !== 0` 时编译结果不含「平视」，负仰角仅含仰拍语义且不含「俯拍」，正俯角仅含俯拍语义且不含「仰拍」，仅 `elevationDeg === 0` 输出「水平平视机位（0°）」。
- 属性用例：`plugins/plugins/omnimux-workflow/src/shared/imageTools/multiAnglePrompt.test.mjs`
- 撤回后失败：运行 `node --test plugins/plugins/omnimux-workflow/src/shared/imageTools/multiAnglePrompt.test.mjs`，将 `describeAzimuth(0)` 撤回为 `'正面平视方向（0°）'` 后触发 `AssertionError [ERR_ASSERTION]: non-zero elevation -90 at az=0 must not contain 平视`，退出码为 1。
- 恢复后通过：同一命令运行 4/4 全部通过（936 组组合及 7 预设全数满足），退出码为 0。
