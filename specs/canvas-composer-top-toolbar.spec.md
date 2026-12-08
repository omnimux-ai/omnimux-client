# 规格：画布配置面板顶栏动作条置顶与按钮文案对齐 (#799)

> Issue: [#799](https://github.com/omnimux-ai/omnimux-client/issues/799)

## 研究依据与设计取舍

- **现状与参考图对比**：
  1. 既有 `.wf-config-panel__prompt-header` 采用单层 `flex-wrap` 行把 `SlotWells` / 文本源 / 文档源卡槽与操作按钮组（`.wf-config-panel__prompt-header-actions`）放在同一层，且动作组靠 `margin-left: auto` 推到右侧。当节点连入 6 枚以上参考素材发生换行或贴满行宽时，动作按钮被挤到素材卡槽下方右端（图 1），视觉层级倒置，且在无卡槽与有卡槽状态之间发生按钮横向跳动。
  2. 参考图 2 布局与既有 `omnimux-workflow` 无框中性样式体系（`ConfigPanel`、`PromptPresetPopover`、`CanvasRefPickBanner`）：将操作栏与卡槽区拆分为上下两行结构，使高频触发入口（`画布参考`、`预设提示词`）与右上角展开/收起按钮（`Maximize2` / `Minimize2`）稳定置顶，下方专注承载多模态卡槽行。
- **方案取舍**：
  1. **中英按钮文案对齐**：`refPick.triggerLabel` 从 `画布点选` / `Pick on Canvas` 改为 `画布参考` / `Canvas Reference`；`preset.triggerLabel` 从 `预设` / `Presets` 改为 `预设提示词` / `Prompt Presets`。同步修复 `PromptPresetPopover` 通过旧英文文案 `t('preset.triggerLabel') === 'Presets'` 判断英文 locale 的脆弱耦合，改为判断弹窗标题键 `t('preset.dialogTitle') === 'Prompt Presets'`（保留只 stub `useT` 的测试兼容性）。
  2. **仅重排现有入口，不引入第三方新入口**：顶栏左侧放置 `画布参考`（按 `allowedRefTypes.length > 0` 条件显隐）与 `预设提示词`（`<PromptPresetPopover>`），右侧以 `margin-left: auto` 固定 `.wf-config-panel__expand-btn`（`32px × 32px`）。不引入参考图中的 `+ 上传`、`角色库`、`更多` 或导演图标，现有素材上传继续由下方 `+` 卡槽承担。
  3. **胶囊尺寸与图标细节**：`.wf-config-panel__header-chip` 保持无框中性 `--dsw-alias-*` / `--wb-*` Token（零硬编码色值、零 `backdrop-filter`、按钮类名不含 `"add"`），高度调整为 `28px`（`padding: 0 10px 0 8px; border-radius: 8px; gap: 5px;`），图标 `<Crosshair>` 与 `<BookMarked>` 升至 `13px`。因右侧展开按钮本就为 `32px × 32px`，顶栏总高度零增加，并与下方 `56px` 卡槽比例均衡。
  4. **无卡槽节点一致对齐**：`.wf-config-panel__slot-row` 仅在存在 `hasSlots || textOnlySources.length > 0 || documentSources.length > 0` 时渲染；纯文本 / `text_to_video` 空卡槽态仅渲染顶栏 `.wf-config-panel__prompt-toolbar`，动作胶囊保持左上对齐、展开按钮保持右上对齐，切换生成模式或连入素材时顶栏位置稳定不跳动。

## 假设

如果将 `.wf-config-panel__prompt-header` 拆分为上下两行（第一行 `.wf-config-panel__prompt-toolbar` 始终左排 `画布参考` + `预设提示词`、右排展开按钮；第二行 `.wf-config-panel__slot-row` 仅在有卡槽或上游文本/JSON 源时在下方左对齐流式渲染），并将芯片高度规范为 `28px`、更新中英文文案且解除 `PromptPresetPopover` 对旧英文按钮文案的 locale 判定依赖，那么无论节点无卡槽、单卡槽还是 6+ 多素材换行，动作按钮始终稳居素材卡槽上方且不与卡槽或展开按钮发生重叠或水平跳动，中英文切换与既有 `refPick` / 预设 / 展开交互均保持完好。

## 证伪方式

1. 若在 6+ 素材卡槽换行或 `640px` 窄屏状态下，`画布参考`、`预设提示词` 或展开按钮任一盒模型的 `bottom` 大于 `.wf-config-panel__slot-row` 的 `top`，或动作按钮与展开按钮横向重叠、被裁切，则假设不成立。
2. 若纯文本或 `text_to_video` 无卡槽节点仍渲染空的 `.wf-config-panel__slot-row` 占位高度，或顶栏按钮未左对齐、展开按钮未靠右吸附，则假设不成立。
3. 若英文环境（`locale === 'en'`）下 `PromptPresetPopover` 内置模板与分类标签未切换为英文，或 CSS 出现硬编码色值、`backdrop-filter`、按钮类名含 `"add"` 子串，则假设不成立。

## 验收标准

- **AC-1（中英文案与 Locale 判定修复）**：中文按钮展示 `画布参考` 与 `预设提示词`，英文按钮展示 `Canvas Reference` 与 `Prompt Presets`，零中点 `·`；`PromptPresetPopover` 改为依据 `t('preset.dialogTitle') === 'Prompt Presets'` 识别英文环境，英文模式下弹窗内模板、分类与搜索占位均为英文。
- **AC-2（两行独立布局与几何约束）**：`.wf-config-panel__prompt-header` 纵向排布，`.wf-config-panel__prompt-toolbar` 始终位于 `.wf-config-panel__slot-row` 上方；`画布参考`（在允许引用时）位于最左，右侧紧邻 `预设提示词`，`.wf-config-panel__expand-btn` 通过 `margin-left: auto` 固定于顶栏最右端；多卡槽（6+）换行时按钮行始终不掉到卡槽下方或右侧。
- **AC-3（无卡槽节点紧凑收口）**：无媒体卡槽且无上游文本/JSON 输入时，仅渲染顶栏工具条与 `--empty-slots` 紧凑底距（`margin-bottom: 4px`），不渲染 `.wf-config-panel__slot-row` 或空槽占位。
- **AC-4（Token、可访问性与交互保持）**：`.wf-config-panel__header-chip` 高度 `28px`、100% 复用 `--dsw-alias-*` / `--wb-*` 语义 Token、无硬编码 Hex/rgba 与 `backdrop-filter`、按钮类名不含 `"add"`；补全展开按钮 `aria-label`；点击 `画布参考` 进入点选态并展示顶部条，点击 `预设提示词` 打开预设弹窗并可 `Esc` 关闭，点击展开按钮切换编辑区行数。
- **AC-5（演示、构建、静态门禁与双主题 E2E）**：高保真 HTML 演示、TypeScript 类型检查、插件全量构建、`omnimux-workflow` 单测、Token/Stage/Anti-Slop 静态门禁及真实 Chromium（`ego-browser`）亮/暗双主题 + `640px` 窄屏 E2E 全部通过。

## 旧标准变更

由于本次需求明确要求将动作胶囊高度从 `24px` 调整为 `28px`，并将 `.wf-config-panel__prompt-header` 从“卡槽与右侧动作按钮共行”拆分为“上方 `.wf-config-panel__prompt-toolbar`（左动作 + 右侧 `margin-left: auto` 展开按钮）+ 下方 `.wf-config-panel__slot-row`（左对齐 8px 流式卡槽）”，以下既有布局与高度断言已同步更新至新契约：

- `plugins/plugins/omnimux-workflow/tests/canvas-pick-ref-and-presets.test.mjs` :: `AC-1 & AC-6: ConfigPanel places compact triggers in prompt-header-actions with zero height regression and zero button[class*="add"] traps`
  - 原断言：匹配 `.wf-config-panel__header-chip` 的 `height: 24px;`。
  - 必须改的理由：需求参考图 2 顶栏布局将动作胶囊高度调整为 `28px`（与右侧 `32px` 展开按钮同高内居中，不额外增加行高）。
  - 新期望与证据：匹配 `.wf-config-panel__header-chip` 的 `height: 28px;`，并补充校验 `dict.zh.ts`（`画布参考` / `预设提示词`）、`dict.en.ts`（`Canvas Reference` / `Prompt Presets`）与 `wf-prompt-toolbar` 先于 `wf-prompt-slot-row` 的结构，运行 `omnimux-workflow` 单测通过。

- `plugins/plugins/omnimux-workflow/tests/canvas-ui-craft-alignment.test.mjs` :: `AC-1..AC-6: All aligned CSS slices enforce neutral tokens, zero backdrop-filter, zero bare colors, and zero dead accent selectors`
  - 原断言：正则要求 `.wf-config-panel__header-chip` 规则内包含 `height: 24px;` 与 `border: none;`。
  - 必须改的理由：胶囊高度按设计更新为 `28px`，其余中性 Token、无框、零 `backdrop-filter` 与零硬编码色值约束不变。
  - 新期望与证据：正则更新为匹配 `height: 28px;` 与 `border: none;`，并新增英文 locale 下 `PromptPresetPopover` 挂载验证用例，运行 `canvas-ui-craft-alignment.test.mjs` 通过。

- `plugins/plugins/omnimux-workflow/tests/e2e/slotMediaCover.e2e.test.mjs` :: `E2E: 顶栏多卡槽共存时必须自左向右紧凑排布 (justify-content: flex-start; gap: 8px)，右侧展开按钮 margin-left: auto 吸附右端 (Issue #2651)`
  - 原断言：校验 `.wf-config-panel__prompt-header` 直接承载 `justify-content: flex-start; gap: 8px;`，并校验 `.wf-config-panel__prompt-header-actions` 承载 `margin-left: auto;`。
  - 必须改的理由：两行拆分后，卡槽左对齐流式排布由 `.wf-config-panel__slot-row` 承担，动作胶囊移至顶栏左侧，仅展开按钮 `.wf-config-panel__expand-btn` 通过 `margin-left: auto` 吸附最右端。
  - 新期望与证据：校验 `.wf-config-panel__slot-row` 包含 `justify-content: flex-start;` 与 `gap: 8px;` 且不含 `space-between`，并校验 `.wf-config-panel__expand-btn` 包含 `margin-left: auto;`，运行 `slotMediaCover.e2e.test.mjs` 通过。

- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/MaterialNode/ConfigPanel/textSlotAcceptance.test.mjs` :: `TC-T02-03: CSS 规范核查：empty-slots 自适应高度 24px，消除 44px 强制留白`
  - 原断言：校验单行结构下 `.wf-config-panel__prompt-header` `min-height: 44px;` 与 `.wf-config-panel__prompt-header--empty-slots` `min-height: 24px; margin-bottom: 4px; justify-content: flex-end;`。
  - 必须改的理由：头部拆分为顶栏与条件卡槽行两层，卡槽行默认 `min-height: 44px;` 且空卡槽时不渲染该行，顶栏工具条 `min-height: 28px;`，`--empty-slots` 保留 `margin-bottom: 4px;` 收紧与编辑器间距。
  - 新期望与证据：校验 `.wf-config-panel__prompt-header` `flex-direction: column; margin-bottom: 8px;`、`.wf-config-panel__prompt-header--empty-slots` `margin-bottom: 4px;`、`.wf-config-panel__prompt-toolbar` `min-height: 28px;` 及 `.wf-config-panel__slot-row` `min-height: 44px;`，运行 `textSlotAcceptance.test.mjs` 通过。

- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/MaterialNode/ConfigPanel/textSlotAcceptance.test.mjs` :: `TC-T02-04: CSS 规范核查：prompt-header 靠左对齐且具备 8px gap，操作区 margin-left: auto 吸附右侧 (Issue #2651)`
  - 原断言：校验 `.wf-config-panel__prompt-header` `justify-content: flex-start; gap: 8px;` 与 `.wf-config-panel__prompt-header-actions` `margin-left: auto;`。
  - 必须改的理由：动作区迁至顶栏左侧紧随左边界排布，卡槽左排由 `.wf-config-panel__slot-row` 承担，展开按钮 `.wf-config-panel__expand-btn` 通过 `margin-left: auto` 吸附最右端。
  - 新期望与证据：校验 `.wf-config-panel__slot-row` 包含 `justify-content: flex-start;` 与 `gap: 8px;`、`.wf-config-panel__prompt-header-actions` 包含 `justify-content: flex-start;` 且 `.wf-config-panel__expand-btn` 包含 `margin-left: auto;`，运行 `textSlotAcceptance.test.mjs` 通过。

- `plugins/plugins/omnimux-workflow/tests/e2e/canvas-mention-ux.e2e.test.mjs` :: `Issue #705 real-browser E2E: canvas @-mention flows across light/dark, multimodal, wiring, undo, and narrow viewports`
  - 原断言：第 2 步选中画布底端 `empty-img`（`y: 470`）后未平移画布直接点击其下挂提示词输入框。
  - 必须改的理由：两行顶栏（工具条置顶 + 卡槽行居中流式排布）为带卡槽节点增加约 `40px` 垂直高度，使位于画布最底端的 `empty-img` 展开后输入框落入底部悬浮画布工具栏 `.wf-canvas-toolbar` 后方/视口下界外（在 `goto` 前调高视口又会触发初始 `fitView` 等比例放大，故需选中节点后通过中键拖拽平移画布以让开 `.wf-canvas-toolbar`）。
  - 新期望与证据：保持 `1280x820` 原视口及全部断言完全不变，仅在第 2 步选中 `empty-img` 后通过有界中键拖拽平移画布直至 `emptyEditor` 越过 `.wf-canvas-toolbar` 顶边且经 `elementFromPoint` 确认可命中后再点击，运行 `canvas-mention-ux.e2e.test.mjs` 实测通过。
