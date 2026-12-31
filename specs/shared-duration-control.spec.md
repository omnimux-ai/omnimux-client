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

## 旧标准变更

以下测试断言因 #1720 明确移除参考视频「自动 (Xs)」一键对齐按钮并将 7 处时长滑块与数字框统一迁移至共享 `dsh-ui-kit/duration-control` 而同步调整，未削弱视频卡槽时长角标、按秒实时积分预估或模型原生 `allowAuto`（`-1`）校验：

- `plugins/packages/client-shared/test/model-contracts.test.mjs` :: `applies consistent rounding tolerance between duration badges and continuous alignment targets`
  - 原断言：校验 `resolveReferenceDurationAlignment` 在舍入容差内的对齐目标值。
  - 变更理由：按 #1720 移除 `resolveReferenceDurationAlignment` 函数与参考视频自动对齐功能。
  - 新期望证据：保留 `formatCompactVideoDuration` 时长角标格式化校验，`@omnimux/client-shared` 76/76 单测通过。
- `plugins/packages/client-shared/test/model-contracts.test.mjs` :: `resolves explicit reference duration alignment across range, discrete, combined limit, and excluded ops`
  - 原断言：校验连续/离散/联合上限及排除操作下的参考视频时长自动对齐计算。
  - 变更理由：按 #1720 移除 `resolveReferenceDurationAlignment` 导出与调用链。
  - 新期望证据：`verify:model-contracts` 与 `@omnimux/client-shared` 76/76 单测通过。
- `plugins/plugins/omnimux-inspiration/src/explore/component.test.js` :: `url to video modal renders carousel and submits video ad prompt`
  - 原断言：通过旧类名 `.omnimux-u2v-slider` 查询链接转视频弹窗滑块。
  - 变更理由：迁移至 `DurationControl` 并移除 `session-guide/styles.js` 中废弃的 `.omnimux-u2v-slider*` 样式与死类名。
  - 新期望证据：改为断言 `[data-dsh-duration-control="true"] input[type="range"]`、`data-muted`、`自动` 占位文案及拖拽退出自动模式，`src/explore/component.test.js` 10/10 通过。
- `plugins/plugins/omnimux-viewer/src/media-viewer/flow-alignment.dom.test.js` :: `视频模式渲染参考时长角标与一键对齐按钮并同步更新按秒预估消耗`
  - 原断言：断言 `.omx-duration-align-btn` 存在并可点击对齐参考视频时长。
  - 变更理由：按 #1720 移除参考视频一键对齐按钮，保留时长角标与实时积分预估。
  - 新期望证据：改为负向断言不存在 `.omx-duration-align-btn` 并验证卡槽时长角标与按秒积分同步更新，`omnimux-viewer` 单测 414/416（0 失败）通过。
- `plugins/plugins/omnimux-viewer/src/media-viewer/media-config-controls.e2e.test.js` :: `Step 7: 视频时长滑块刻度两端对齐（4s/15s 不得堆叠左侧）`
  - 原断言：校验旧私有类 `.omx-duration-limits` 的两端对齐 CSS 规则。
  - 变更理由：迁移至共享 `DurationControl`，其刻度容器样式由 `DurationControl.module.css` 的 `.limits` 统一提供。
  - 新期望证据：改为断言 `DurationControl` 导入、`<DurationControl ... showLimits` 以及 `MEDIA_VIEWER_CSS` 中 `.omx-duration-header` 的 `justify-content: space-between` 规则，且真实构建产物浏览器 QA 验证无溢出，`media-config-controls.e2e.test.js` 与 `video-ref-duration-cost.e2e.test.js` 10/10 通过。
- `plugins/plugins/omnimux-viewer/src/media-viewer/video-ref-duration-cost.e2e.test.js` :: `aligns 14.02s within rounding tolerance, keeps align button non-stretching, and enforces URL-keyed fallback parity`
  - 原断言：验证参考对齐按钮对 `14.02s` 的容差对齐及按钮不拉伸样式。
  - 变更理由：按 #1720 移除参考视频对齐按钮与相关样式。
  - 新期望证据：负向断言无 `.omx-duration-align-btn` / `[data-testid="omx-duration-align-btn"]`，并验证角标显示与手动调整后实时积分更新，10/10 E2E 通过。
- `plugins/plugins/omnimux-viewer/src/media-viewer/video-ref-duration-cost.e2e.test.js` :: `disables alignment when combined duration ceiling is exceeded and preserves active hover specificity in CSS`
  - 原断言：验证联合时长上限超出时对齐按钮禁用态与 hover 特异性。
  - 变更理由：按 #1720 移除参考视频对齐按钮与对应 CSS。
  - 新期望证据：保留联合时长契约校验与手动 `DurationControl` 拖拽/步进边界钳制，`video-ref-duration-cost.e2e.test.js` 与 `dsh-ui-kit` 178/178 单测通过。
- `plugins/plugins/omnimux-viewer/src/media-viewer/video-ref-duration-cost.e2e.test.js` :: `displays durations without placeholders, aligns explicitly on click, scales cost across duration/resolution/auto, and respects combined limit`
  - 原断言：验证点击对齐按钮更新时长。
  - 变更理由：按 #1720 恢复手动调整，不再提供点击对齐按钮。
  - 新期望证据：保留无占位时长角标、手动调整跨时长/分辨率/原生自动模式的实时积分预估断言，10/10 E2E 通过。
- `plugins/plugins/omnimux-viewer/src/media-viewer/video-ref-duration-cost.e2e.test.js` :: `video reference duration badge, alignment, and live cost e2e`
  - 原断言：suite 名称与用例聚焦对齐按钮交互。
  - 变更理由：按 #1720 移除参考视频对齐按钮，仅保留角标、手动 `DurationControl` 与实时预估。
  - 新期望证据：更新后的视频参考时长角标与实时费用端到端套件 10/10 通过。
- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/MaterialNode/ConfigPanel/videoParams/VideoParamPopover.document.test.mjs` :: `reference duration alignment button clicks target duration, reflects active/disabled states, and renders live cost footer`
  - 原断言：断言 `wf-video-duration-align-btn` 点击与禁用/激活态。
  - 变更理由：按 #1720 移除画布视频参数面板中的参考时长对齐按钮。
  - 新期望证据：负向断言 `wf-video-duration-align-btn` 不存在，并验证 `CustomSlider`（封装 `DurationControl`）渲染限值与底部实时费用行，测试通过。
- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/MaterialNode/ConfigPanel/videoParams/VideoParamPopover.test.mjs` :: `VideoParamPopover 支持参考视频时长一键对齐按钮与底部预估消耗行且不带裸色`
  - 原断言：断言 `VideoParamPopover.tsx` 包含 `wf-video-duration-align-btn` 与 `referenceDurationAlignment`。
  - 变更理由：按 #1720 移除参考视频一键对齐按钮与对应 prop。
  - 新期望证据：改为负向断言不含 `wf-video-duration-align-btn` 与 `referenceDurationAlignment`，保留底部预估消耗行与零裸色断言，测试通过。
- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/MaterialNode/ConfigPanel/videoParams/VideoParamPopover.unset.test.mjs` :: `explicit duration still drives the range control`
  - 原断言：断言弹窗中另行渲染静态文本节点 `8s`。
  - 变更理由：迁移至 `CustomSlider` / `DurationControl` 后，当前时长与单位 `s` 已内建于步进器输入框中，不再重复渲染静态 `8s` 标题文本。
  - 新期望证据：改为断言 `CustomSlider` 的 `value === 8` 且 `unit === 's'`，同时遍历 `label`/`headerExtra`/`subHeader` 校验 `CfgSegment`，`VideoParamPopover.unset.test.mjs` 7/7 通过。
- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/MaterialNode/ConfigPanel/videoParams/VideoParamPopover.unset.test.mjs` :: `unset range duration is not selected and offers an explicit minimum confirmation`
  - 原断言：断言弹窗中另行渲染静态文本节点 `4s`。
  - 变更理由：迁移至 `CustomSlider` / `DurationControl` 后，最小值与单位 `s` 由 `CustomSlider` 统一渲染，不再重复输出静态 `4s` 节点。
  - 新期望证据：改为断言 `CustomSlider` 的 `value === 4`、`unit === 's'`、`min === 4`、`max === 12` 及 `onChange` 联动，`VideoParamPopover.unset.test.mjs` 7/7 通过。

## 回归验证

### 小数起点格式化精度、失焦未编辑保留自动模式与长按边界清理

- 输入范围：起点带小数但步进为整数的区间（如 `min=0.5, max=10.5, step=1`）、`muted` 自动态下聚焦后未编辑直接失焦的输入框、在 `max - 1` 按住 `+` 触发禁用及拖拽滑出按钮后释放、右键点击滑杆、`min > max` 反向边界、以及 `min=4, max=15` 下逐字符输入 `1` 与 `10`。
- 性质：格式化精度始终取 `step` 与 `min` 的较大值；未编辑失焦不得触发 `onChange` 退出自动模式；按钮到达边界禁用或拖出释放后长按定时器停止且不吞下一次键盘点击；右键不触发拖拽；反向边界归一化为安全区间；多位数字输入首字符不得被抢跑截断。
- 属性用例：`plugins/packages/dsh-ui-kit/src/duration-control/duration-control.test.js`
- 撤回后失败：在内存临时换回修复前构建产物 `243a65967:plugins/packages/dsh-ui-kit/lib/duration-control.js` 并运行 `node --test --test-name-pattern 'computes precision|preserves muted auto mode' src/duration-control/duration-control.test.js`，退出码 1，`computes precision` 报 `AssertionError`（实际 `'1'`，预期 `'0.5'`），`preserves muted auto mode` 报 `AssertionError`（实际 `[ 15 ]`，预期 `[]`）。
- 恢复后通过：恢复当前构建产物并运行 `node --test src/duration-control/duration-control.test.js`，6/6 全部通过，退出码为 0。
