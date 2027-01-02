/**
 * Stylesheet for Quick Prompts floating pinned bar, trigger button, and opaque L2 popover.
 * Strictly consumes allowlisted `--dsw-*` and `--omnimux-*` tokens (no bare colors, no backdrop-filter).
 */

export const QUICK_PROMPTS_STYLE_ID = 'omnimux-quick-prompts-style'

export const QUICK_PROMPTS_CSS = `
.omx-qp-popover [hidden] { display: none !important; }

/* ── 输入框上方悬浮置顶提示词条 ── */
.omx-qp-float-row {
  box-sizing: border-box;
  display: flex;
  align-items: center;
  gap: 5px;
  width: min(
    var(--dsh-composer-card-max-width, 680px),
    calc(100% - 2 * var(--dsh-composer-side-clearance, 16px))
  );
  margin: 0 auto;
  padding: 0 4px 2px;
  overflow-x: auto;
  scrollbar-width: none;
  user-select: none;
  z-index: 20;
}
.omx-qp-float-row::-webkit-scrollbar {
  display: none;
}
.omx-qp-float-row[data-hidden="true"] {
  display: none !important;
}
[data-phase='hero'] .omx-qp-float-row {
  margin-top: 4px;
}

.omx-qp-chip {
  flex: 0 0 auto;
  display: inline-flex;
  align-items: center;
  max-width: 176px;
  height: 24px;
  min-height: 24px;
  padding: 0 9px;
  border-radius: 6px;
  border: 1px solid transparent;
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-secondary);
  font-family: inherit;
  font-size: 12px;
  font-weight: 400;
  line-height: 1;
  cursor: pointer;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  transition: background-color 140ms var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),
    color 140ms var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),
    transform 90ms var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
}
.omx-qp-chip:hover {
  background: var(--dsw-alias-interactive-bg-active);
  color: var(--dsw-alias-label-primary);
}
.omx-qp-chip:active {
  transform: scale(var(--omnimux-motion-press-scale, 0.96));
}
.omx-qp-chip[data-flash="true"] {
  color: var(--dsw-alias-state-success-primary);
  background: var(--dsw-alias-state-success-tertiary);
}

/* ── 底栏触发按钮（28×28 圆形） ── */
.omx-qp-trigger-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  min-width: 28px;
  min-height: 28px;
  padding: 0;
  border: none;
  border-radius: 9999px;
  corner-shape: round;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  cursor: pointer;
  flex-shrink: 0;
  transition: background-color 140ms var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),
    color 140ms var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),
    transform 90ms var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
}
.omx-qp-trigger-btn:hover {
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-primary);
}
.omx-qp-trigger-btn[data-active="true"] {
  background: var(--dsw-alias-interactive-bg-active);
  color: var(--dsw-alias-label-primary);
}
.omx-qp-trigger-btn:active {
  transform: scale(var(--omnimux-motion-press-scale, 0.96));
}

/* ── L2 实体不透明命令浮层（严禁 backdrop-filter） ── */
.omx-qp-popover {
  position: fixed;
  left: var(--omnimux-qp-left, 12px);
  bottom: var(--omnimux-qp-bottom, 88px);
  width: var(--omnimux-qp-width, 500px);
  max-width: calc(100vw - 24px);
  max-height: min(560px, calc(100vh - var(--omnimux-qp-bottom, 88px) - 16px));
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  border-radius: 14px;
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-2, var(--dsw-alias-bg-base));
  color: var(--dsw-alias-label-primary);
  box-shadow: var(--dsw-elevation-panel);
  z-index: 9999;
  overflow: hidden;
  font-family: inherit;
  font-size: 13px;
  animation: omx-qp-pop-in 120ms cubic-bezier(0.2, 0.8, 0.2, 1);
}
@keyframes omx-qp-pop-in {
  from { opacity: 0; transform: translateY(4px) scale(0.99); }
  to { opacity: 1; transform: translateY(0) scale(1); }
}
.omx-qp-popover[data-placement="bottom"] {
  top: var(--omnimux-qp-top, 12px);
  bottom: auto;
  max-height: min(560px, calc(100vh - var(--omnimux-qp-top, 12px) - 16px));
  animation: omx-qp-pop-in-below 120ms cubic-bezier(0.2, 0.8, 0.2, 1);
}
@keyframes omx-qp-pop-in-below {
  from { opacity: 0; transform: translateY(-4px) scale(0.99); }
  to { opacity: 1; transform: translateY(0) scale(1); }
}

.omx-qp-search-bar {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 12px;
  border-bottom: 1px solid var(--dsw-alias-border-l1);
}
.omx-qp-search-icon {
  flex: 0 0 auto;
  color: var(--dsw-alias-label-tertiary);
  display: inline-flex;
}
.omx-qp-search-input {
  flex: 1 1 auto;
  min-width: 0;
  border: none;
  background: transparent;
  color: var(--dsw-alias-label-primary);
  font-family: inherit;
  font-size: 13px;
  outline: none;
}
.omx-qp-search-input::placeholder {
  color: var(--dsw-alias-label-tertiary);
}

.omx-qp-groups {
  display: flex;
  flex-wrap: nowrap;
  align-items: center;
  gap: 4px;
  padding: 7px 12px;
  overflow-x: auto;
  scrollbar-width: none;
  border-bottom: 1px solid var(--dsw-alias-border-l1);
}
.omx-qp-groups::-webkit-scrollbar {
  display: none;
}
.omx-qp-group-pill {
  flex: 0 0 auto;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 24px;
  min-height: 24px;
  padding: 0 9px;
  border-radius: 6px;
  border: none;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  font-weight: 400;
  white-space: nowrap;
  cursor: pointer;
}
.omx-qp-group-pill:hover {
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-primary);
}
.omx-qp-group-pill[data-active="true"] {
  background: var(--dsw-alias-interactive-bg-active);
  color: var(--dsw-alias-label-primary);
  font-weight: 500;
}

.omx-qp-list {
  flex: 1 1 auto;
  overflow-y: auto;
  padding: 6px;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.omx-qp-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 8px 10px;
  border-radius: 9px;
  cursor: pointer;
  transition: background-color 100ms var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
}
.omx-qp-row[data-selected="true"],
.omx-qp-row:hover {
  background: var(--dsw-alias-interactive-bg-hover);
}
.omx-qp-row-main {
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.omx-qp-row-head {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.omx-qp-row-title {
  font-size: 13px;
  font-weight: 500;
  color: var(--dsw-alias-label-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.omx-qp-pin-icon {
  flex: 0 0 auto;
  display: inline-flex;
  color: var(--dsw-alias-state-warn-label);
}
.omx-qp-group-tag {
  flex: 0 0 auto;
  font-size: 11px;
  line-height: 16px;
  padding: 0 6px;
  border-radius: 4px;
  background: var(--dsw-alias-bg-module-platform);
  color: var(--dsw-alias-label-secondary);
}
.omx-qp-row-preview {
  font-size: 12px;
  line-height: 17px;
  color: var(--dsw-alias-label-secondary);
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  word-break: break-word;
}

.omx-qp-row-right {
  flex: 0 0 auto;
  display: inline-flex;
  align-items: center;
  gap: 2px;
}
.omx-qp-kbd {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 20px;
  height: 20px;
  padding: 0 5px;
  border-radius: 5px;
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-card-fill);
  color: var(--dsw-alias-label-secondary);
  font-family: inherit;
  font-size: 11px;
  line-height: 1;
  white-space: nowrap;
}
.omx-qp-row-actions {
  display: none;
  align-items: center;
  gap: 2px;
}
.omx-qp-row:hover .omx-qp-row-actions,
.omx-qp-row[data-confirming="true"] .omx-qp-row-actions {
  display: inline-flex;
}
.omx-qp-row:hover .omx-qp-row-kbd,
.omx-qp-row[data-confirming="true"] .omx-qp-row-kbd {
  display: none;
}

.omx-qp-mini-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 24px;
  height: 24px;
  min-height: 24px;
  padding: 0 6px;
  border-radius: 6px;
  border: none;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  cursor: pointer;
  white-space: nowrap;
}
.omx-qp-mini-btn:hover:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-active);
  color: var(--dsw-alias-label-primary);
}
.omx-qp-mini-btn[data-pinned="true"] {
  color: var(--dsw-alias-state-warn-label);
}
.omx-qp-mini-btn[data-danger="true"]:hover,
.omx-qp-mini-btn[data-confirm="true"] {
  color: var(--dsw-alias-state-error-primary);
  background: var(--dsw-alias-interactive-bg-hover-danger);
}

.omx-qp-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 7px 12px;
  border-top: 1px solid var(--dsw-alias-border-l1);
  font-size: 12px;
  color: var(--dsw-alias-label-secondary);
}
.omx-qp-footer-right {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}
.omx-qp-footer-count {
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  color: var(--dsw-alias-label-tertiary);
}
.omx-qp-empty {
  padding: 28px 12px;
  text-align: center;
  font-size: 12px;
  color: var(--dsw-alias-label-secondary);
}
.omx-qp-error-state {
  padding: 24px 12px;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  text-align: center;
  font-size: 12px;
  color: var(--dsw-alias-state-error-primary);
}
.omx-qp-more-btn {
  width: 100%;
  height: 30px;
  margin-top: 2px;
}

/* ── 内联表单（新建 / 编辑 / 导入 JSON） ── */
.omx-qp-pop-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 10px 12px;
  border-bottom: 1px solid var(--dsw-alias-border-l1);
}
.omx-qp-pop-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--dsw-alias-label-primary);
}
.omx-qp-form {
  padding: 12px;
  display: flex;
  flex-direction: column;
  gap: 10px;
  overflow-y: auto;
}
.omx-qp-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.omx-qp-label {
  font-size: 12px;
  color: var(--dsw-alias-label-secondary);
  font-weight: 500;
}
.omx-qp-form-row {
  display: flex;
  gap: 8px;
}
.omx-qp-form-row > .omx-qp-field {
  flex: 1 1 0;
  min-width: 0;
}
.omx-qp-input,
.omx-qp-textarea {
  width: 100%;
  box-sizing: border-box;
  padding: 7px 10px;
  border-radius: 8px;
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-primary);
  font-family: inherit;
  font-size: 13px;
  outline: none;
}
.omx-qp-input:focus,
.omx-qp-textarea:focus {
  border-color: var(--omnimux-accent-solid, var(--dsw-alias-label-primary));
  box-shadow: 0 0 0 2px var(--omnimux-accent-container, var(--dsw-alias-interactive-bg-active));
}
.omx-qp-textarea {
  min-height: 160px;
  max-height: 260px;
  resize: vertical;
  line-height: 1.5;
}
.omx-qp-checkbox-row {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--dsw-alias-label-secondary);
  cursor: pointer;
  user-select: none;
}
.omx-qp-radio-row {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.omx-qp-import-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.omx-qp-import-summary {
  font-size: 12px;
  color: var(--dsw-alias-state-success-primary);
}
.omx-qp-error {
  font-size: 12px;
  color: var(--dsw-alias-state-error-primary);
}
.omx-qp-form-actions {
  display: flex;
  justify-content: flex-end;
  align-items: center;
  gap: 6px;
  padding-top: 4px;
}

@media (max-width: 520px) {
  .omx-qp-footer {
    flex-wrap: wrap;
    row-gap: 6px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .omx-qp-popover,
  .omx-qp-popover[data-placement="bottom"] {
    animation: none;
  }
  .omx-qp-chip,
  .omx-qp-trigger-btn,
  .omx-qp-row {
    transition: none;
  }
  .omx-qp-chip:active,
  .omx-qp-trigger-btn:active {
    transform: none;
  }
}
`

export function ensureQuickPromptsStyles(doc = typeof document !== 'undefined' ? document : null) {
  if (!doc || !doc.head) return null
  let style = doc.getElementById(QUICK_PROMPTS_STYLE_ID)
  if (!style) {
    style = doc.createElement('style')
    style.id = QUICK_PROMPTS_STYLE_ID
    doc.head.appendChild(style)
  }
  if (style.textContent !== QUICK_PROMPTS_CSS) style.textContent = QUICK_PROMPTS_CSS
  return style
}

export function acquireQuickPromptsStyles(doc = typeof document !== 'undefined' ? document : null) {
  const style = ensureQuickPromptsStyles(doc)
  if (!style?.getAttribute) return () => {}
  const count = Number(style.getAttribute('data-users')) || 0
  style.setAttribute('data-users', String(count + 1))
  let released = false
  return () => {
    if (released) return
    released = true
    const remaining = Math.max(0, (Number(style.getAttribute('data-users')) || 1) - 1)
    if (remaining) style.setAttribute('data-users', String(remaining))
    else style.remove()
  }
}
