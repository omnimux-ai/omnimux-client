# Comfy 暂停态面板宿主网格冲突修复规格（#1563）

## 假设

1. `plugins/plugins/omnimux-workflow/src/canvas/theme/comfyPage.css` 中的 `.wf-comfy-page-panel__frame-paused` 使用 `display: grid` 且类名包含 `frame`，会命中桌面主壳 `PRODUCT_STAGE_CHROME` 的 `[class*="frame"]` 三栏 `grid-template-columns: ... !important` 规则，导致暂停提示文本被挤压进窄列。
2. 保持类名不变（兼容既有契约测试）并将其布局改为 `display: flex; align-items: center; justify-content: center; text-align: center;`，可彻底免疫 `grid-template-columns` 覆写且保持居中视觉语义不变。

## 证伪方式

1. 若 `ComfyPausedPanelHostGrid.test.mjs` 在修改前未捕获 `.wf-comfy-page-panel__frame-paused` 的 `display: grid` 冲突，或在修改后仍存在任一 `src/canvas/theme/*.css` 中含 `frame` 字样的选择器使用 `display: grid` / `inline-grid`，即证伪排查完整性。
2. 若在加载真实 `PRODUCT_STAGE_CHROME` 样式的 Chromium 全屏宿主态下，暂停提示的计算样式仍非 `flex` 或文本未在卡片宽度内水平居中，即证伪修复有效性。

## 回归验证

### Comfy 暂停态占位命中宿主网格规则

- 输入范围：桌面全屏与分栏宿主态下的 `.wf-comfy-page-panel__frame-paused` 占位提示，以及 `plugins/plugins/omnimux-workflow/src/canvas/theme/*.css` 全量样式表。
- 性质：类名包含 `frame`（忽略大小写）的规则不得声明 `display: grid` 或 `display: inline-grid`；`.wf-comfy-page-panel__frame-paused` 必须声明 `display: flex`、`align-items: center`、`justify-content: center` 以免疫宿主 `grid-template-columns !important` 覆盖。
- 属性用例：`plugins/plugins/omnimux-workflow/tests/ComfyPausedPanelHostGrid.test.mjs`
- 撤回后失败：在未修改 `comfyPage.css` 时运行 `node --test plugins/plugins/omnimux-workflow/tests/ComfyPausedPanelHostGrid.test.mjs`，2 项均失败，精确命中 `comfyPage.css: .wf-comfy-page-panel__frame-paused` 且实际声明为 `display: grid`。
- 恢复后通过：将 `.wf-comfy-page-panel__frame-paused` 改为 flex 居中后重跑同一命令，全部通过，退出码为 0。

## 免调研声明

本改动属于 PR #1541 同源缺陷的单点样式修复（L1 缺陷修复），沿用既有跨样式表宿主规则校验策略与 `flex` 居中方案，不涉及新架构、新依赖或公共契约变更。
