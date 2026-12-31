# 提示词预览弹窗不透明背景修复规格

## 假设

在 `plugins/plugins/omnimux-viewer/src/media-viewer/prompt-library-styles.js` 的 `.omx-pl-modal-dialog` 规则中，将 `background: var(--dsw-specific-menu, var(--dsw-alias-bg-layer-2));` 替换为 `background: var(--dsw-alias-bg-layer-2, var(--dsw-alias-bg-base));` 后，可以消除全仓 `guard-no-transparent-popover` 仅剩的 1 处 `POPOVER_NO_TRANSLUCENT_MENU_TOKEN` 阻断违规（另一处 `.omx-mv-mention-popover` 已由 #1730 修复），并保证在缺失 `html[data-platform="darwin"]` 属性时，亮暗双主题与窄屏下弹窗容器背景保持完全不透明。

## 证伪方式

执行 `corepack pnpm --dir plugins run guard:popover`、`corepack pnpm --dir plugins run test:popover`、`node --test plugins/plugins/omnimux-viewer/src/media-viewer/prompt-library-styles.test.js`，以及在无 `html[data-platform="darwin"]` 属性的真实浏览器中检查打包后的 `PromptPreviewModal` 在亮色桌面（1280x800）、暗色桌面（1280x800）、暗色窄屏（390x844）和亮色窄屏（390x844）下的计算样式与视觉截图。若任一浮层门禁仍报告阻断违规、弹窗计算 `backgroundColor` 的 alpha 小于 1、出现可见透底或横向溢出，则证伪本修复。

## 免调研声明

本改动属于 L1 单点 CSS 语义令牌修复，严格沿用既有 `DESIGN.md` 第 4.2 节 `l2-high-opacity-popover` 规范及 `omnimux-viewer` 同模块已合入修复（`.omx-mv-mention-popover` 于 PR #1730 与 `.omx-fp-zoom-menu` 于 `fullscreen-preview-styles.js`），不引入新架构、新依赖或公共契约变更。

## 回归验证

### 提示词预览弹窗不透明背景规则

- 输入范围：`PROMPT_LIBRARY_CSS` 中 `.omx-pl-modal-dialog` 主规则、`@media (max-width: 760px)` 窄屏规则，以及同弹窗兄弟表面 `.omx-pl-modal-media`、`.omx-pl-modal-index`、`.omx-pl-modal-info`、`.omx-pl-modal-actions`
- 性质：`.omx-pl-modal-dialog` 使用不透明宿主令牌 `var(--dsw-alias-bg-layer-2, var(--dsw-alias-bg-base))`，且全文件不含 `--dsw-specific-menu`、`--dsw-menu-surface-fill` 或 `backdrop-filter`，经 `checkContentForTransparencyViolations` 校验无 fatal 违规
- 属性用例：`plugins/plugins/omnimux-viewer/src/media-viewer/prompt-library-styles.test.js`
- 撤回后失败：临时将 `prompt-library-styles.js` 第 374 行恢复为 `var(--dsw-specific-menu, var(--dsw-alias-bg-layer-2))` 后，单测退出码 1（4 项中 1 通过、3 失败，报告 `POPOVER_NO_TRANSLUCENT_MENU_TOKEN`），且 `guard:popover` 扫描 2713 个源文件退出码 1（1 处 FATAL）
- 恢复后通过：恢复为 `var(--dsw-alias-bg-layer-2, var(--dsw-alias-bg-base))` 后，单测退出码 0（4/4 通过），且 `guard:popover` 扫描 2713 个源文件退出码 0（0 阻断项）

兄弟路径排查：已核查 `.omx-mv-mention-popover`（`plugins/plugins/omnimux-viewer/src/media-viewer/styles.js:1332`，已由 #1730 修复并由 `prompt-at-ref.test.js` 与 `prompt-at-ref.e2e.test.js` 覆盖）及 `prompt-library-styles.js` 内其余弹窗子表面，均使用不透明宿主令牌且无半透明菜单令牌残留。
