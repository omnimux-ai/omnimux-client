# Canvas CustomSelect Gate & Upscale Panels Migration

## 目标与范围

落地 UI 合规复盘中的两项 P0 措施：

1. **画布原生 `<select>` 增量阻断门禁**：补齐 PreToolUse Hook、本地 `prepush:check`、GitHub Quality Gate CI 与 `governance-manifest.json` 四层防线，拦截 `plugins/plugins/omnimux-workflow/src/canvas/` 下所有新增原生 `<select>`，不强行破坏历史存量文件。
2. **高清放大面板统一改用 `CustomSelect`**：对 `CustomSelect` 做向后兼容增强（透传 `triggerProps`、`ArrowDown`/`ArrowUp` 展开、占位符文字 token 类），并将视频与图片高清放大面板的模型选择器从原生 `<select>` 迁移为符合 `DESIGN.md`（`32px` 高、`12px` 圆角、`13px` 字号、L2 不透明浮层）的 `CustomSelect`。

## 开源对标与方案决策

- 豁免原因：属 L1/规范收敛改动，直接复用本仓既有 `CustomSelect` 组件（已接入 `canvasDismissLayer` 与视口钳位）及 `verify-silent-catch.mjs` 同构增量棘轮模式，无新增外部依赖或公共协议变更。

## 旧标准变更

- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/VideoTools/VideoUpscaleConfigPanel.test.mjs` :: `renders live managed schema, commits params with videoLineQuote, enforces mutual exclusion, prunes on model switch, and validates ranges`
  - 原断言：通过 `fireControlChange(modelSelect, 'upscale-lite')` 触发原生 `<select>` 的 `onChange`。
  - 理由：按 `DESIGN.md` UI01 将视频高清放大模型选择器由原生 `<select>` 迁移为画布标准 `CustomSelect` 浮层组件。
  - 新期望证据：校验触发器为 `<button aria-haspopup="listbox">`、页面无 `<select>`、`ArrowDown` 展开与 `Escape` 关闭，并通过点击 `.wf-custom-select-dropdown [role="option"]` 完成模型切换与参数裁剪。
- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/VideoTools/VideoUpscaleConfigPanel.test.mjs` :: `blocks silent fallback when storedModelId is deprecated and re-enables only after explicit reselection`
  - 原断言：通过 `modelSelect.value === ''` 与 `fireControlChange(modelSelect, 'upscale-pro')` 验证过期模型重选。
  - 理由：按 `DESIGN.md` UI01 退役原生 `<select>` 后，`CustomSelect` 触发器以占位符文案呈现未选中状态并通过浮层选项重选。
  - 新期望证据：验证触发器展示 `videoUpscale.selectModelPlaceholder`、提交保持禁用，点击展开后选中 `Upscale Pro` 清除过期告警并恢复提交。
- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/MaterialNode/ConfigPanel/specialPanels/specialPanels.test.mjs` :: `ImageUpscaleConfigPanel has no prompt box, handles unavailable/stale states, chips, late hydration, and Generate`
  - 原断言：通过 `setInputValue(rootEl.querySelector('[data-image-upscale-model-select="true"]'), 'upscaler-b')` 模拟原生 `<select>` 切换模型。
  - 理由：图片高清放大面板同步迁移至 `CustomSelect`，同时为测试桩补充 `Check` 与 `ChevronDown` 图标。
  - 新期望证据：点击 `[data-image-upscale-model-select="true"]` 展开 `.wf-custom-select-dropdown`，选中 `Upscaler B` 选项后确认模型切换为 `upscaler-b`、分辨率重置为 `2K` 且不支持的 `outputFormat` 被裁剪。
