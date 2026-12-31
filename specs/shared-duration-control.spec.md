# 规格：恢复手动调整时长并在 `dsh-ui-kit` 中交付共享 `DurationControl`

关联工单：#1720

## 假设

1. 移除参考视频时长区的「自动 (Xs)」一键对齐按钮后，仅保留参考视频卡槽时长角标、实时预估消耗与模型契约自带的自动时长选项（`allowAuto` / `-1`），能够消除「默认开启自动开关」的认知混淆与双「自动」控件冲突。
2. 在 `plugins/packages/dsh-ui-kit` 新增无 `@deepseek-ai/dsh-client-ui-primitives` 依赖的瘦子路径 `dsh-ui-kit/duration-control`，集成精密数值步进器（`−` / 可编辑等宽数值与单位 / `+`）与优化拖拽交互的原生可访问滑块（加高热区、悬停与拖拽轨道微扩、零延迟跟手拖拽、防边缘裁切浮动读数气泡、画布防拖拽穿透标记），可同时被 `omnimux-viewer`、`omnimux-workflow`（含 React 独立岛 `lib/canvas.js` 与 `AppTab`）和 `omnimux-inspiration` 轻量复用，无需各处维护风格不一的 `<input type="range">` 与裸数字框。

## 证伪方式

1. 若 `dsh-ui-kit/duration-control` 产物中出现任何非 `react` / `react/jsx-runtime` 的外部导入（尤其是 `@deepseek-ai/dsh-client-ui-primitives`），或 `omnimux-workflow/lib/canvas.js` 独立岛构建出现重复 React / CSS 注入异常，即证明瘦子路径隔离假设失效。
2. 若在真实浏览器中拖拽滑块至 `min` 或 `max` 端点时浮动气泡发生裁切、轨道或拇指动画滞后、长按步进器释放或卸载后仍继续递增、在画布节点弹窗中拖拽被 React Flow 抢占，或任意迁移入口仍残余「自动 (Xs)」参考对齐按钮或未消费允许列表 Token，即证明交互与一致性假设失效。

## 开源对标与方案决策

- 决策级别：L2-Light
- 决策类型：ux-paradigm
- 决策边界：在 `dsh-ui-kit` 内新增纯 React + Token 化 CSS Modules 的 `DurationControl`（子路径 `dsh-ui-kit/duration-control`），统一替换媒体生成面板、画布视频参数面板、应用表单时长字段、对口型弹窗、多图合成弹窗、链接转视频弹窗与批量广告弹窗共 7 处时长调节入口，并移除参考视频「自动 (Xs)」对齐按钮。

### 对标 1：`radix-ui/primitives` Slider

- 来源：https://github.com/radix-ui/primitives
- 固定版本：`@radix-ui/react-slider@1.2.3`（核查日期 2026-12-31，MIT）
- 证据引用：https://www.radix-ui.com/primitives/docs/components/slider （官方组件文档关于键盘方向键、Shift 大步长、pointer 拖拽连续反馈与无障碍角色说明）
- 证据等级：official-doc
- 借鉴点：连续滑块保持原生可访问键盘步进（方向键小步、`Shift` 大步）、拖拽过程即时更新无缓动滞后，松开或点击时可平滑过渡。
- 不采用及原因：不引入 `@radix-ui/react-slider` 运行时新依赖，避免改动根锁文件与增加 React 独立岛体积；直接使用底层原生 `<input type="range">` 叠加定制渲染层即可兼顾屏幕阅读器、表单语义与零额外依赖。
- 反面样本或已知限制：Radix Slider 本身不提供内建数字步进输入框与防边缘裁切气泡，仍需业务层拼装并手动维护双控同步与长按定时器清理。

### 对标 2：仓内既有共享控件 `Switch`

- 来源：`plugins/packages/dsh-ui-kit/src/switch/Switch.tsx` 与 `plugins/packages/dsh-ui-kit/src/switch/Switch.module.css`
- 固定版本：`20b995d86df0c92e3a74b1a4bf0aee9dc61ac9e2`
- 证据引用：`plugins/packages/dsh-ui-kit/src/switch/Switch.tsx`（第 1-62 行）与 `plugins/packages/dsh-ui-kit/src/switch/Switch.module.css`（第 1-126 行）
- 证据等级：source-read
- 借鉴点：延续 `dsh-ui-kit` 既有规范，直接消费 `--omnimux-accent-solid`、`--dsw-alias-*`、`--omnimux-motion-*`、`corner-shape: round` 与 `prefers-reduced-motion` 降级，零宿主 primitives 依赖与零裸色字面量。
- 不采用及原因：不沿用 `Switch` 的布尔开关语义到参考视频时长对齐上，按用户决定恢复显式手动调整并统一为数值调节器 + 优化拖拽滑块。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（基于现状最小改动）：保留各插件各自 `<input type="range">`，仅删「自动 (Xs)」按钮并在 `viewer` / `workflow` 各自补 `<input type="number">` | 改动文件最少 | 7 处时长滑块与数值框继续分裂为 4 套样式与校验逻辑，小数步进、长按连增、防边缘气泡与画布防穿透需重复修复 | 后续再改圆角、Token 或修复拖拽穿透时极易漏改部分弹窗，导致行为漂移 | 放弃 |
| 方案 B（推荐方案）：在 `dsh-ui-kit/duration-control` 交付共享 `DurationControl`，全仓 7 处入口统一复用并清除参考对齐按钮 | 单一真源、零新依赖、兼容 React 独立岛与轻量 explore 分包，视觉与交互完全统一 | 需同步调整多插件构建别名与旧选择器测试断言 | 若未做好 `nodrag nowheel` 与定时器清理，或 `tsdown` CSS Modules 正则误改数值小数点（如 `.5s`），会产生构建或交互回归；需靠单测与真浏览器验证覆盖 | 采用 |

### 证伪条件与最小验证

- 推翻条件：若 `omnimux-viewer` 打包纯净性、`omnimux-workflow/lib/canvas.js` 独立岛或 `omnimux-inspiration` 分包无法干净内联 `dsh-ui-kit/duration-control`，或真浏览器验证发现无法解决的拖拽/气泡裁切/主题对比度冲突，则停下重新评估拆分方案。
- 最小实验：先在独立可交互 HTML 演示中用真实 `DESIGN.md` v3.0 亮暗 Token 验证 4 类典型场景的拖拽、端点气泡定位、长按步进与键盘输入，再实施 `dsh-ui-kit/duration-control` 并运行全量受影响单测与构建。
- 原创与许可证声明：本组件及样式为本仓原创实现，未复制第三方源码或视觉资产。
