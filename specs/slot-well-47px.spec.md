# 规格：画布 ConfigPanel 素材卡槽尺寸调整为 47px (#804)

> Issue: [#804](https://github.com/omnimux-ai/omnimux-client/issues/804)

## 研究依据与设计取舍

- **现状与诉求诊断**：
  1. 当前 `omnimux-workflow` 配置面板（`ConfigPanel` / `SlotWells`）的素材卡槽（`.wf-slot-well`、`.wf-slot-well--filled`、`button.wf-slot-well.wf-slot-well--append`）在 [#767](https://github.com/omnimux-ai/omnimux-client/pull/778) 中由 `44px × 44px` 调整为 `56px × 56px`。在实际画布卡片顶部工具栏重构（[#799](https://github.com/omnimux-ai/omnimux-client/pull/800) 将「画布参考」「预设提示词」移到卡槽行上方）之后，`56px` 略显高大、挤占配置面板纵向视觉紧凑度；用户明确要求将素材卡槽尺寸调整为 `47px × 47px`。
  2. 沿用 `56px` 时期的内部角标与图标尺寸在 `47px` 外框（扣去上下左右 `1px` 边框后内容区为 `45px × 45px`）下空间偏紧：例如 `.wf-slot-well--has-ordinal .wf-slot-well__tile` 原先顶部留白 `padding-top: 18px` + `16px` 图标 + `2px` 间距 + `12px` 标题 + `4px` 底边距 = `52px > 45px`，会裁切带有序号角标的文本/音频卡片名称。
- **方案选型与比例微调**：
  - 将 `.wf-slot-well`、`.wf-slot-well--filled`、`button.wf-slot-well.wf-slot-well--append`（含 `min-width`）统一调整为 `47px × 47px`，保持 `border-radius: 10px` 与空态/追加按钮 `Plus size={20}`。
  - 等比收敛卡槽内部元素，确保 `45px × 45px` 内容盒零裁切、零重叠：
    - `.wf-slot-well__ordinal`：`top: 2px; left: 2px; min-width: 15px; height: 15px; padding: 0 3px; font-size: 9px;`，与右上角 `16×16` `.wf-slot-well__clear` 保留安全横向间距。
    - `.wf-slot-well__tile`：`padding: 4px 3px 3px; gap: 2px;`，保持 `overflow: hidden` 与 `background: var(--dsw-alias-bg-layer-2)`；`.wf-slot-well--has-ordinal .wf-slot-well__tile` 调整为 `padding: 15px 3px 3px; gap: 1px;`，并增加 `.wf-slot-well--has-ordinal .wf-slot-well__tile > svg { width: 13px; height: 13px; }`（`15 + 13 + 1 + 12 + 3 = 44px <= 45px`），确保带序号的音频/文本卡槽名称单行省略完整可见。
    - `.wf-slot-well__play-badge` 收敛为 `18px × 18px`，`.wf-slot-well__duration` 收敛为 `bottom: 2px; left: 2px; padding: 0 3px; font-size: 8.5px; line-height: 11px;`，中心播放键（纵坐标 `13.5..31.5px`）与左下角时长（纵坐标 `32..43px`）无重叠。
    - `.wf-config-panel__slot-row` 维持 `min-height: 44px`（由 `47px` 子项自然撑开，并保持 `textSlotAcceptance.test.mjs` 最小高度契约不变）。

## 假设

如果将 `omnimux-workflow` 配置面板素材卡槽（`.wf-slot-well`、`.wf-slot-well--filled` 与 `button.wf-slot-well.wf-slot-well--append`）统一调整为 `47px × 47px`，并同步将序号角标（`15px`）、带角标 tile 内图标/顶距（`13px` / `15px`）、视频播放徽标（`18px`）及左下角时长徽章按 `45px` 内框等比收拢，那么所有空态、必填空槽、`+` 追加槽、已填图片/视频/音频/文本文案卡槽在亮/暗双主题及窄屏下都能稳定呈现为 `47px × 47px` 正方形大圆角，且序号角标、清除按钮、播放徽标、时长标签与单行省略文件名均不发生重叠或裁切，既有的多卡槽换行与两行顶栏布局保持稳定。

## 证伪方式

出现以下任一现象即证伪上述假设：
1. 任意形态的 `.wf-slot-well`（空态、`--required`、`--append`、已填图片/视频/文本/音频）在真实 Chromium 计算盒模型中的 `width` 或 `height` 不等于 `47px`。
2. `47px` 尺寸下出现元素互相遮挡或内容溢出裁切：例如带序号角标的音频/文本卡槽出现 `nameBottom > tileBottom` 裁切、`--has-ordinal` 角标与 `.wf-slot-well__clear` 横向重叠、或视频播放徽标与 `.wf-slot-well__duration` 纵向重叠。
3. 多卡槽场景（`600px` 默认面板或 `640px` 窄屏）出现水平溢出、双排顶栏错位，或 `omnimux-workflow` 单测、设计 Token / anti-slop 静态门禁、真实浏览器 E2E 任一项失败。

## 验收标准

- **AC-1（`47px × 47px` 卡槽外框一致）**：`.wf-slot-well`、`.wf-slot-well--filled`、`button.wf-slot-well.wf-slot-well--append`（含 `min-width: 47px`）在亮/暗双主题和 `640px` 窄屏下实测渲染尺寸均为 `47px × 47px`，保持 `border-radius: 10px` 与居中 `Plus size={20}`。
- **AC-2（内部子元素比例无裁切/无重叠）**：带序号角标的音频/文本缩略卡槽名称单行省略显示且完全位于 `.wf-slot-well__tile` 内；视频卡槽中心 `18px` 播放徽标与左下角时长胶囊不重叠；悬停清晰出现右上角 `×` 卸装填按钮。
- **AC-3（规范与验证全绿）**：先产出高保真 HTML 对比演示（`56px` vs `47px`）并在真实 Chromium 验证，再完成代码修改、锁文件校验、全套单测与静态门禁以及真实浏览器 E2E 验收（0 fail / 0 skip）。

## 旧标准变更

由于本次需求按用户指令（[#804](https://github.com/omnimux-ai/omnimux-client/issues/804)）将素材卡槽尺寸从 `56px × 56px` 调整为 `47px × 47px`，以下既有测试断言中的 `56px` / `56` 数值需同步更新为 `47px` / `47`：

- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/MaterialNode/ConfigPanel/issue739Acceptance.test.mjs` :: `TC-739-06: 视觉规格核查：44x44px 虚线加号框与样式规范`
  - 原断言：`themeCss` 匹配 `.wf-slot-well` 与 `.wf-slot-well--append` 的 `width: 56px;`、`height: 56px;`；必须改的理由：需求（#804）将素材卡槽尺寸调整为 `47px × 47px`；新期望：精确匹配 `.wf-slot-well` 与 `.wf-slot-well--append` 的 `width: 47px;`、`height: 47px;`，其余 `border-radius: 10px`、虚线框与 `Plus size={20}` 检查不变。

- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/MaterialNode/ConfigPanel/panelVisualRestoration.test.mjs` :: `TC-737-03: SlotWells 空态 44px 大方圆角虚线框且绝无截断文字`
  - 原断言：`themeCss` 匹配 `.wf-slot-well` `width: 56px` / `height: 56px`；必须改的理由：需求（#804）将素材卡槽尺寸调整为 `47px × 47px`；新期望：精确匹配 `width: 47px`、`height: 47px`，其余圆角、`__label` 隐藏与 `Plus size={20}` 检查不变。

- `plugins/plugins/omnimux-workflow/tests/e2e/unified-text-audio-slot-wells.e2e.test.mjs` :: `Issue #339: unified text and audio slot wells render in top material bar across presets and themes`
  - 原断言：`strip` 场景下文本与音频卡槽实测尺寸断言 `tile.width === 56`、`tile.height === 56`；必须改的理由：需求（#804）将卡槽规格统一调整为 `47px × 47px`；新期望：在亮/暗双主题真实浏览器下验证 `tile.width === 47` 且 `tile.height === 47`，并保留截断、不透明背景、`firstAdd` 顺序与悬停预览对比度断言。

- `plugins/plugins/omnimux-workflow/tests/e2e/modal-polish.e2e.test.mjs` :: `V1 real browser: four new empty nodes select, preview, disable and reuse canvas text`
  - 原断言：`browserJourney` 中检查 `actual.offsetWidth === 56 && actual.offsetHeight === 56`；必须改的理由：需求（#804）将未缩放素材卡槽尺寸调整为 `47px × 47px`；新期望：检查 `actual.offsetWidth === 47 && actual.offsetHeight === 47`，其余 SVG 几何、可见性与对比度校验不变。

- `plugins/plugins/omnimux-workflow/tests/e2e/native-file-picker.e2e.test.mjs` :: `V1 real browser: four new empty nodes select, preview, disable and reuse canvas text`
  - 原断言：`browserJourney` 中检查 `actual.offsetWidth === 56 && actual.offsetHeight === 56`；必须改的理由：需求（#804）将未缩放素材卡槽尺寸调整为 `47px × 47px`；新期望：检查 `actual.offsetWidth === 47 && actual.offsetHeight === 47`，其余文件选择与对比度校验不变。

- `plugins/plugins/omnimux-workflow/tests/unified-upstream-input-2848.browser.mjs` :: `V1 real browser: four new empty nodes select, preview, disable and reuse canvas text`
  - 原断言：`browserJourney` 中检查 `actual.offsetWidth === 56 && actual.offsetHeight === 56`；必须改的理由：需求（#804）将未缩放素材卡槽尺寸调整为 `47px × 47px`；新期望：检查 `actual.offsetWidth === 47 && actual.offsetHeight === 47`，其余上游输入流回归校验不变。
