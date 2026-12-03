export const STYLES_ID = 'omnimux-social-styles'

export const STYLES = `
.omx-stage-sticky {
  position: sticky;
  top: 0;
  z-index: 20;
  background: var(--dsw-alias-bg-base, var(--dsw-bg, #111215));
}
.omx-stage-scroll {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  overflow-x: hidden;
}
.omnimux-social-stage {
  --dsw-bg: var(--dsw-alias-bg-base);
  position: relative;
  width: 100%;
  height: 100%;
  display: flex;
  flex-direction: column;
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-primary);
  overflow: hidden;
  pointer-events: auto;
}
.omnimux-social-stage[data-visible="false"] {
  display: none !important;
  pointer-events: none;
}
.omnimux-social-stage *,
.omnimux-social-stage *::before,
.omnimux-social-stage *::after {
  box-sizing: border-box;
}
.omnimux-social-stage-body {
  display: flex;
  flex-direction: column;
}
.omnimux-social-tabs-wrap {
  padding: 6px 20px;
  border-bottom: 1px solid var(--dsw-alias-border-l2);
}
.omnimux-social-content {
  padding: 16px 20px 32px;
  display: flex;
  flex-direction: column;
  gap: 16px;
}
.omnimux-social-two-col {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 14px;
}
.omnimux-social-card-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(290px, 1fr));
  gap: 12px;
}
.omnimux-social-card {
  background: var(--dsw-alias-card-fill);
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: var(--dsw-radius-lg);
  padding: 14px 16px;
  display: flex;
  flex-direction: column;
  gap: 10px;
  transition: border-color 140ms ease, background 140ms ease;
}
.omnimux-social-card-interactive {
  cursor: pointer;
}
.omnimux-social-card-interactive:hover {
  border-color: var(--dsw-alias-border-l3);
  background: var(--dsw-alias-card-fill-hover);
}
.omnimux-social-card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}
.omnimux-social-card-title {
  margin: 0;
  font-size: 14px;
  font-weight: 600;
  color: var(--dsw-alias-label-primary);
  display: inline-flex;
  align-items: center;
  gap: 8px;
}
.omnimux-social-subline {
  font-size: 12px;
  color: var(--dsw-alias-label-secondary);
  line-height: 18px;
}
.omnimux-social-toolbar-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}
.omnimux-social-row {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.omnimux-social-row-end {
  margin-left: auto;
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.omnimux-social-kv-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.omnimux-social-kv {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  font-size: 12px;
  line-height: 18px;
}
.omnimux-social-kv-k {
  color: var(--dsw-alias-label-secondary);
  flex-shrink: 0;
}
.omnimux-social-kv-v {
  color: var(--dsw-alias-label-primary);
  text-align: right;
  word-break: break-word;
}
.omnimux-social-mono {
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 12px;
}
.omnimux-social-notice {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 14px;
  border-radius: var(--dsw-radius-md);
  border: 1px solid var(--dsw-alias-state-warn-primary);
  background: var(--dsw-alias-state-warn-tertiary);
  color: var(--dsw-alias-label-primary);
  font-size: 13px;
  flex-wrap: wrap;
}
.omnimux-social-notice[data-tone="error"] {
  border-color: var(--dsw-alias-state-error-primary);
  background: var(--dsw-alias-state-error-secondary);
}
.omnimux-social-notice-col {
  display: flex;
  flex-direction: column;
  gap: 6px;
  flex: 1 1 240px;
  min-width: 0;
}
.omnimux-social-progress-track {
  width: 100%;
  height: 6px;
  border-radius: var(--dsw-radius-sm);
  background: var(--dsw-alias-bg-layer-2);
  overflow: hidden;
}
.omnimux-social-progress-fill {
  height: 100%;
  width: calc(var(--social-progress, 0) * 100%);
  background: var(--dsw-alias-brand-primary);
  transition: width 160ms ease;
}
.omnimux-social-field-group {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.omnimux-social-field-label {
  font-size: 12px;
  font-weight: 500;
  color: var(--dsw-alias-label-secondary);
}
.omnimux-social-drawer-section {
  padding: 12px 0;
  border-bottom: 1px solid var(--dsw-alias-border-l2);
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.omnimux-social-drawer-section:last-child {
  border-bottom: none;
}
.omnimux-social-section-title {
  margin: 0;
  font-size: 13px;
  font-weight: 600;
  color: var(--dsw-alias-label-primary);
}
.omnimux-social-check-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 10px;
  border-radius: var(--dsw-radius-md);
  background: var(--dsw-alias-bg-layer-1);
  border: 1px solid var(--dsw-alias-border-l2);
  font-size: 12px;
}
.omnimux-social-toast {
  position: fixed;
  right: 20px;
  bottom: 20px;
  z-index: 600;
  max-width: min(420px, calc(100vw - 32px));
  padding: 10px 14px;
  border-radius: var(--dsw-radius-md);
  background: var(--dsw-alias-toast-bg);
  color: var(--dsw-alias-toast-label);
  border: 1px solid var(--dsw-alias-border-l2);
  box-shadow: var(--dsw-elevation-prominent);
  font-size: 13px;
}
.omnimux-social-toast[data-error="true"] {
  background: var(--dsw-alias-state-error-secondary);
  border-color: var(--dsw-alias-state-error-primary);
  color: var(--dsw-alias-label-primary);
}
.omnimux-social-item-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.omnimux-social-list-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 10px 12px;
  border-radius: var(--dsw-radius-md);
  background: var(--dsw-alias-bg-layer-1);
  border: 1px solid var(--dsw-alias-border-l2);
  flex-wrap: wrap;
}
.omnimux-social-stage .omnimux-social-filterbar {
  padding: 0;
}
.omnimux-social-task-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 10px 12px;
  border-radius: var(--dsw-radius-md);
  background: var(--dsw-alias-bg-layer-1);
  border: 1px solid var(--dsw-alias-border-l2);
  flex-wrap: wrap;
}
.omnimux-social-account-check {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 10px;
  border-radius: var(--dsw-radius-md);
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-1);
  font-size: 13px;
  cursor: pointer;
}
.omnimux-social-textarea {
  width: 100%;
  min-height: 76px;
  padding: 8px 10px;
  border-radius: var(--dsw-radius-md);
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-primary);
  font-family: inherit;
  font-size: 13px;
  resize: vertical;
}
.omnimux-social-segmented {
  display: inline-flex;
  gap: 4px;
  padding: 3px;
  border-radius: var(--dsw-radius-md);
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-1);
  align-self: flex-start;
}
.omnimux-social-segmented-btn {
  border: none;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  padding: 5px 12px;
  border-radius: var(--dsw-radius-sm);
  font-size: 12px;
  cursor: pointer;
}
.omnimux-social-segmented-btn[data-active="true"] {
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-primary);
  font-weight: 600;
}
@media (max-width: 760px) {
  .omnimux-social-two-col {
    grid-template-columns: minmax(0, 1fr);
  }
  .omnimux-social-tabs-wrap {
    padding: 6px 12px;
  }
  .omnimux-social-content {
    padding: 12px 12px 24px;
  }
  .omnimux-social-stage .omnimux-social-filterbar {
    height: auto;
    max-height: none;
    flex-wrap: wrap;
    overflow: visible;
    padding: 4px 0;
  }
  .omnimux-social-stage .omnimux-social-filterbar > div {
    flex: 1 1 100%;
    flex-wrap: wrap;
    margin-left: 0;
    overflow: visible;
  }
  .omnimux-social-stage .omnimux-social-filterbar > div > div {
    flex-wrap: wrap;
  }
}
`

export function injectSocialStyles() {
  if (typeof document === 'undefined') return
  let styleEl = document.getElementById(STYLES_ID)
  if (!styleEl) {
    styleEl = document.createElement('style')
    styleEl.id = STYLES_ID
    styleEl.textContent = STYLES
    document.head.appendChild(styleEl)
  } else if (styleEl.textContent !== STYLES) {
    styleEl.textContent = STYLES
  }
}
