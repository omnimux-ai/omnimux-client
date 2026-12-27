# 图片节点裁剪（7 种比例预设 + 三分线网格）

## 假设

1. 归一化 `[0..1]` 裁剪几何与 7 种画幅锁定逻辑可完全抽离至零依赖纯函数层 `cropMath.ts`，通过浏览器 Canvas 2D 按原图像素精度裁剪并复用 `importMediaBytes` 落盘为下游派生节点，源图零修改。
2. 通过 `useImageNodeTools` 返回统一 `overlayProps` 并在 `MaterialNode/index.tsx` 展开传入 `ImageToolsOverlayHost`，后续 9 个内联工具编辑器均无需再次修改 `MaterialNode/index.tsx`。

## 证伪方式

1. 任一固定比例在拖拽角/边手柄或切换比例时出现超出 `[0, 1]` 越界、小于最小尺寸 `0.05` 或像素尺寸偏离目标比例。
2. 裁剪确认修改了原图节点的 `executionStatus` / `mediaUrl`，或在暗色模式下浮层背景透底。

## 开源对标与方案决策

- 决策级别：L2-Light
- 决策类型：ux-paradigm
- 决策边界：为 `omnimux-workflow` 图片节点工具栏新增裁剪编辑器（PR 3/12，Issue #1256），零新增依赖，覆盖自由、原图、`1:1`、`4:3`、`3:4`、`16:9`、`9:16` 七种比例。

### 对标 1：LibTV 图片裁剪交互

- 来源：LibTV 公开 Web 产品（`https://www.libtv.com`）
- 固定版本：2026-12-27 实机观察版本（Web v1.5.1）
- 证据引用：https://www.libtv.com（Issue #1256 记录的裁剪比例栏、三分线网格、手柄拖拽与确认派生流程实机观察）
- 证据等级：local-run
- 许可证核验：闭源商业产品，仅观察交互模式，未复制任何代码、图标或视觉资产
- 借鉴点：顶部紧凑工具条承载关闭、比例预设与确认，画布中心保留暗色遮罩与三分线网格辅助构图。
- 不采用及原因：不引入第三方重型 cropper npm 依赖，使用纯 TS 几何函数 + Canvas 2D 完成，保持零新增包体积。

### 对标 2：本仓 `ImageTools` 派生节点与 Portal 规范

- 来源：本仓 `plugins/plugins/omnimux-workflow/src/canvas/editor/components/ImageTools/`
- 固定版本：基准提交 `2a25b0d03`（2026-12-27）
- 证据引用：PR #1254（`plugins/plugins/omnimux-workflow/src/canvas/editor/components/ImageTools/derivedImageNodeRunner.ts`）
- 证据等级：source-read
- 许可证核验：Apache-2.0（本仓自有代码复用，未引入第三方依赖）
- 借鉴点：所有弹窗挂载至 `.wf-canvas-root` 继承双主题 Token，派生结果落盘至右侧独立下游图片节点。
- 不采用及原因：不在 `MaterialNode/index.tsx` 中逐工具新增独立回调属性，统一收敛至 `overlayProps`。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（基于现状最小改动，引入第三方 `react-easy-crop` 依赖） | 现成组件 | 增加依赖与包体积，且难以统一语义 Token 与暗色遮罩契约 | 新依赖引发锁文件与许可证审计负担 | 放弃 |
| 方案 B（零依赖 `cropMath.ts` + `ImageCropOverlay.tsx` + Canvas 2D） | 零依赖、算法全单测覆盖、100% 遵循本仓 Token 与键盘规范 | 需自行维护角/边缩放与比例锁定数学逻辑 | 若后续需要自由角度旋转矫正，可再增量扩展矩阵变换 | 采用 |

### 证伪条件与最小验证

- 推翻条件：若真实浏览器拖拽手柄产生画布平移冲突或 `cropImageToBlob` 输出尺寸越界，则暂停修正事件隔离与钳制函数。
- 最小实验：运行 `cropMath.test.mjs` 验证 7 种比例与极值边界，并在隔离 `canvas-harness` 实测亮/暗双主题裁剪浮层。
- 原创与许可证声明：全部源码、测试、样式与文案均为本仓原创实现。

## 回归验证

### 极小裁剪尺寸与极端画幅比例锁锚点漂移

- 输入范围：非正方形画布（`1920×1080` 锁定 `1:1` 四角缩放与 `n`/`s`/`w` 边缩放、`4000×100` 极窄全景锁定 `9:16`），以及 `NaN` 拖拽位移输入。
- 性质：所有固定比例缩放与拟合均严格维持目标像素宽高比（误差 `<= 1px`），对边/对角锚点零漂移（`< 1e-9`），边界始终位于 `[0, 1]` 且 `NaN` 位移不重置裁剪框。
- 属性用例：`plugins/plugins/omnimux-workflow/src/shared/imageTools/cropMath.test.mjs`
- 撤回后失败：在修复前版本（`17f7a5a60`）以同一夹具执行计算，`1920×1080` 锁定 `1:1` 左上角 `nw` 缩至极小时输出 `96×54`（`rightDrift = 0.021875`），`4000×100` 拟合 `9:16` 输出 `200×100` 偏离目标比例。
- 恢复后通过：运行 `node --test plugins/plugins/omnimux-workflow/src/shared/imageTools/cropMath.test.mjs` 与全量 `omnimux-workflow` 测试（4169/4169），退出码为 0。
