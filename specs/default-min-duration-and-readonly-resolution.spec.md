# 未声明数值默认值的最小值兜底与单项只读清晰度修复规格

## 回归验证

### 缺陷一：网关未声明默认值的数值范围/枚举参数（排除 seed）自动取正数最小值作为默认

- 输入范围：未声明 `default` 的数值范围参数（如 `duration` `minimum: 5, maximum: 30`、`minimum: 4, maximum: 6`、`minimum: 1, maximum: 12`）、数值枚举参数（如 `[-1, 8, 5]`）、明确声明 `default` 的数值参数（如 `default: 10`）、以及不可猜默认值的 `seed` 与字符串枚举参数（如 `aspect_ratio`）。
- 性质：Hub `toLocalParameter()` 在网关未显式声明 `default` 时，将非 `seed` 的数值范围默认置为 `range.min`，将纯数值枚举默认置为正数最小值（无正数时取最小数，如仅 `[-1]` 时为 `-1`）；网关显式声明 `default` 时始终优先；`seed` 与字符串枚举保持未设置并在必填时阻断提示（如 `请设置参数「比例」`）。
- 属性用例：`plugins/plugins/omnimux/src/catalog/gateway-video-group-contract.test.js`
- 撤回后失败：在 `plugins/plugins/omnimux/src/catalog/gateway-contract.js` 临时屏蔽 `numericMinDefault()` 与 `range.min` 默认赋值后，运行 `gateway-video-group-contract.test.js` 退出码 1（12 项 3 项失败）：`firstFrame.parameters.duration.defaultValue` 为 `undefined !== 4`，`deferring a managed visual prompt` 失败并报 `请设置参数「时长」`，且新增用例校验 `defaultValue` 失败。
- 恢复后通过：恢复 `gateway-contract.js` 数值最小值默认投影逻辑后重跑 `gateway-video-group-contract.test.js` 退出码 0（12/12 全过）。

### 缺陷二：工作流侧默认最小值物化与时长滑块打开即可直接拖动

- 输入范围：缺省 `duration` 的已保存画布节点、跨模型/线路切换状态、提交守卫 `resolveCanvasSubmission()`，以及弹窗连续范围时长（`min–max`）、离散数值时长（如 `[5, 10]`）和支持自动 `-1` 的范围时长。
- 性质：工作流共享校验层 `resolveEffectiveParameterDefault()` / `applyEffectiveVideoDefaults()`、画布适配层 `resolveEffectiveVideoParams()` 与提交守卫 `resolveCanvasSubmission()` 在缺省非 `seed` 数值范围/枚举时长时统一按正数最小值生效，跨模型切换清零旧时长并初始化目标模型最小值；弹窗 `VideoParamPopover` 不再渲染「设为 5s」二段按钮，直接呈现处于最小值且立即可拖动的 `<CustomSlider>`。
- 属性用例：`plugins/plugins/omnimux-workflow/tests/gateway-catalog-param-popover.e2e.test.mjs`
- 撤回后失败：在 `lineConstraints.ts` 临时关闭 `range.min` 默认推导并在 `VideoParamPopover.tsx` 恢复 `effectiveCustomDuration = validCustomDuration` 后，联合运行 `VideoParamPopover.unset.test.mjs` 与 `gateway-catalog-param-popover.e2e.test.mjs` 退出码 1（11 项 3 项失败）：`VideoParamPopover.unset.test.mjs` 连续 3 项失败（未渲染 `4s` 滑块、离散未选 `5`、自动模式未默认 `custom`）。
- 恢复后通过：恢复 `lineConstraints.ts` 与 `VideoParamPopover.tsx` 逻辑后重跑退出码 0（全部通过）。

### 缺陷三：单项锁定清晰度以全对比度只读态渲染，不再呈现禁用灰态

- 输入范围：单选项锁定分辨率（`options.length === 1` 且已选中，如 `seedance-2-5-720p` 固定 `720p`）以及仍需禁用的不可用生成方式按钮。
- 性质：单选项锁定分辨率通过 `CfgSegment` 的 `readOnly` 属性渲染 `.wf-cfg-seg__item--readonly` 与 `aria-readonly="true"`，不再设置 HTML `disabled` 属性从而保持全对比度正常显示且点击不触发变更；真正不可用的操作继续保留 `disabled` 禁用灰态。
- 属性用例：`plugins/plugins/omnimux-workflow/tests/gateway-catalog-param-popover.e2e.test.mjs`
- 撤回后失败：将 `SegmentControls.tsx` 中的 `readOnly: singleReadOnly` 临时回退为 `disabled: singleReadOnly` 后，运行 `gateway-catalog-param-popover.e2e.test.mjs` 退出码 1（7 项 2 项失败）：`720p` 按钮触发 `single-option resolution must not use disabled grey state (true !== false)` 且缺少 `.wf-cfg-seg__item--readonly`。
- 恢复后通过：恢复 `SegmentControls.tsx` `readOnly: singleReadOnly`、`CfgSegment.tsx` 与 `components.css` 样式规则后重跑退出码 0（7/7 全过）。

## 旧标准变更

- `plugins/plugins/omnimux/src/catalog/gateway-video-group-contract.test.js` :: `the gateway-generated examples retain whole group variants and required parameters without defaults`
  - 原期望：传入 `{ model, group: 'default', operation: 'first_frame' }` 缺省 `duration`（`minimum: 4, maximum: 6`）时返回 `请设置参数「时长」`。
  - 变更原因：按新产品规则，网关未声明 `default` 的数值范围参数默认取正数最小值（`4`）。
  - 新期望：校验 `first_frame.parameters.duration.defaultValue === 4`、缺省调用直接通过并生成 `duration: 4`，越界 `duration: 7` 与无效分组仍拒绝。
- `plugins/plugins/omnimux/src/catalog/gateway-video-group-contract.test.js` :: `deferring a managed visual prompt keeps required parameters, media and upstream-only text`
  - 原期望：缺省必填范围 `duration` 阻塞在 `.details.field === 'duration'`。
  - 变更原因：范围 `duration` 自动取最小值 `4`，无必填字符串枚举缺失时不该阻塞在时长。
  - 新期望：校验 `duration: 4` 自动生效且无媒体时按槽位下限报 `min_unsatisfied`；并新增无默认值必填 `aspect_ratio` 变体，确认其仍阻塞于 `.details.field === 'aspectRatio'`（`请设置参数「比例」`）。
- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/MaterialNode/ConfigPanel/videoParams/VideoParamPopover.unset.test.mjs` :: `unset range duration is not selected and offers an explicit minimum confirmation`
  - 原期望：缺省范围时长时渲染「未设置」与「设为 4s」按钮且不渲染 `CustomSlider`。
  - 变更原因：范围时长默认按最小值（`4`）直接生效，打开浮层即渲染可拖动滑块。
  - 新期望：校验直接显示 `4s` 与 `<CustomSlider value={4} min={4} max={12} />`、零「设为」按钮，拖动修改为 `8` 触发 `['duration', 8]`。
- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/MaterialNode/ConfigPanel/videoParams/VideoParamPopover.unset.test.mjs` :: `unset discrete duration never selects the five-second option`
  - 原期望：离散 `[5, 10]` 时长选项未设置时停留在「未设置」且不选中 `5`。
  - 变更原因：数值型离散枚举未声明默认值时默认按最小正值 `5` 生效。
  - 新期望：校验直接显示 `5s`、`<DurationGrid value={5} />` 高亮 `5`，点击 `10` 触发 `['duration', 10]`。
- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/MaterialNode/ConfigPanel/videoParams/VideoParamPopover.unset.test.mjs` :: `unset auto-capable duration has neither mode selected before explicit choice`
  - 原期望：带 `allowAuto` 的范围时长 `{ min: 4, max: 12 }` 初始 `CfgSegment.value === ''`。
  - 变更原因：范围时长默认按最小值 `4` 生效，对应时长模式初始处于 `'custom'`。
  - 新期望：校验初始 `CfgSegment.value === 'custom'` 且 `<CustomSlider value={4} />` 就绪，切至 `'auto'` 触发 `['duration', -1]`。
- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/MaterialNode/ConfigPanel/videoParams/videoParamNormalization.test.mjs` :: `blocks required fields with non-empty options and no defaultValue instead of selecting the first option`
  - 原期望：`duration: { options: [8], required: true }` 与字符串枚举一起停留在 `undefined` 并进入 `blocked`。
  - 变更原因：单一/数值时长选项按新规则默认生效为 `8`，仅字符串枚举继续阻塞。
  - 新期望：校验 `result.params.duration === 8`，而 `aspectRatio` / `resolution` / `quality` 仍为 `undefined` 且 `blocked` 为 `['aspectRatio', 'quality', 'resolution']`。
- `plugins/plugins/omnimux-workflow/src/shared/graph/catalogReconcile.test.mjs` :: `retains the retired-line draft when the default is missing or lacks required parameter choices`
  - 原期望：以 `duration: { range: { min: 4, max: 8 }, required: true }` 构造「缺乏必需参数默认值」的场景。
  - 变更原因：范围 `duration` 现在自带最小值默认 `4`，不再代表「缺乏必填参数选择」。
  - 新期望：在该场景的 `requiresChoice` 变体中补充必填多选字符串枚举 `aspectRatio`（无 `defaultValue`），继续严格验证原线路下线且无完整默认时保留草稿并报 `line_selection_required`。
- `plugins/plugins/omnimux-workflow/src/workflow/execution/managedVideoExecution.test.mjs` :: `managed submission rejects an unpinned group or a parameter valid only in a different group`
  - 原期望：`resolveCanvasSubmission` 在 `duration: undefined`（即使声明了 `defaultValue: 4`）时直接抛出 `parameter_required`（`请设置参数「时长」`）。
  - 变更原因：新规则在提交边界同样对未传数值默认值生效，且未传素材引用会触及 `min_unsatisfied` 检查。
  - 新期望：传入合法参考图后验证 `duration: undefined` 解析为 `4`，同时为无默认值必填字符串枚举 `aspectRatio` 验证缺省时仍抛出 `parameter_required`（`请设置参数「比例」`）。
- `plugins/plugins/omnimux-workflow/tests/gateway-catalog-param-popover.e2e.test.mjs` :: `seedance-2-5 gateway effective_video fixture renders real aspect ratio cards, resolution segments, and localized missing-param alerts across all groups`
  - 原期望：`seedance-2-5` 缺省调用时 `blocked[0]` 为 `'duration'`（`请设置参数「时长」`）。
  - 变更原因：`duration` 范围（`5–30`）按最小值 `5` 默认生效，缺省阻断顺延到未声明默认值的必填 `aspectRatio`，同时弹窗直接渲染滑块与非禁用只读 `720p`。
  - 新期望：校验 `t2v.effective.duration === 5`、`blocked[0]` 为 `aspectRatio` / `请设置参数「比例」`、渲染 `<input type="range" min="5" max="30" value="5">`、零「设为」按钮，以及 `720p` 带 `.wf-cfg-seg__item--readonly` 且无 `disabled` 属性。
- `plugins/plugins/omnimux-workflow/tests/gateway-catalog-param-popover.e2e.test.mjs` :: `sibling constraints and guards preserve fixed-range labels and localize missing required parameters`
  - 原期望：仅缺省 `duration` 的节点在就绪校验与 `resolveCanvasSubmission` 报 `parameter_required`（`请设置参数「时长」`）。
  - 变更原因：新规则下缺省范围 `duration` 自动取 `5` 并可通过校验与提交，必填且无默认值的 `aspectRatio` 仍阻塞报错。
  - 新期望：验证仅缺 `duration` 时就绪检查为 `null` 且提交结果 `duration === 5`；同时构造缺 `aspectRatio` 节点验证两端均返回 `parameter_required`（`请设置参数「比例」`）。
- `plugins/plugins/omnimux-workflow/tests/gateway-catalog-param-popover.e2e.test.mjs` :: `unset multi-mode group avoids fake mode summary/controls and preserves valid mode across model switch`
  - 原期望：跨模型切换到 `seedance-2-5-720p` 时 `switched.duration` 为 `undefined`。
  - 变更原因：跨模型切换仍清空来源模型旧时长（`10`），随后按目标变体最小值（`5`）初始化。
  - 新期望：切换 `muse-video`（`duration: 10`）到 `seedance-2-5-720p` 后验证 `switched.duration === 5`（证明旧值 `10` 未透传且目标最小值已生效）。
