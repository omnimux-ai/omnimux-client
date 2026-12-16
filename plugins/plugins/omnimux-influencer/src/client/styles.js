/**
 * Minimal stylesheet for the thin omnimux-influencer desktop web host.
 * Preserves canonical stage sticky and scroll rules and allowlisted `--dsw-*` tokens.
 */

export const STYLES_ID = 'omnimux-influencer-styles'

export const STYLES = `
.omx-stage-sticky {
  position: sticky;
  top: 0;
  z-index: 20;
  background: var(--dsw-alias-bg-base, #111215);
  flex-shrink: 0;
}
.omx-stage-scroll {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  overflow-x: hidden;
}
.omnimux-influencer-stage {
  position: relative;
  width: 100%;
  height: 100%;
  min-height: 0;
  display: flex;
  flex-direction: column;
  background: var(--dsw-alias-bg-base, #0b0c0e);
  color: var(--dsw-alias-label-primary, #f4f4f6);
  overflow: hidden;
  pointer-events: auto;
}
.omnimux-influencer-stage[data-visible="false"] {
  display: none !important;
  pointer-events: none;
}
.omnimux-influencer-stage-header {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
}
.omnimux-influencer-stage-header:empty {
  display: none;
}
.omnimux-influencer-stage-body {
  flex: 1 1 auto;
  min-height: 0;
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--dsw-alias-bg-base, #0b0c0e);
  overflow: hidden;
}
.omnimux-influencer-status-box {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 12px;
  padding: 20px 24px;
  border-radius: 12px;
  background: var(--dsw-alias-bg-layer-1, #141519);
  border: 1px solid var(--dsw-alias-border-l2, rgba(255, 255, 255, 0.08));
}
.omnimux-influencer-status-text {
  font-size: 13px;
  line-height: 18px;
  color: var(--dsw-alias-label-secondary, #a1a6b3);
}
.omnimux-influencer-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}
.omnimux-influencer-btn {
  appearance: none;
  border: 1px solid var(--dsw-alias-border-l2, rgba(255, 255, 255, 0.12));
  background: var(--dsw-alias-bg-layer-2, #1c1e24);
  color: var(--dsw-alias-label-primary, #f4f4f6);
  border-radius: 8px;
  padding: 7px 14px;
  font-size: 13px;
  font-weight: 500;
  line-height: 18px;
  cursor: pointer;
}
.omnimux-influencer-btn:hover {
  background: var(--dsw-alias-interactive-bg-hover, #252830);
}
.omnimux-influencer-btn-primary {
  border-color: transparent;
  background: var(--dsw-alias-brand-primary, #5b6cff);
  color: var(--dsw-alias-label-on-color, #ffffff);
}
`

export function injectInfluencerStyles() {
  if (typeof document === 'undefined') return
  const existing = document.getElementById(STYLES_ID)
  if (existing) {
    if (existing.textContent !== STYLES) existing.textContent = STYLES
    return
  }
  const style = document.createElement('style')
  style.id = STYLES_ID
  style.textContent = STYLES
  document.head.appendChild(style)
}
