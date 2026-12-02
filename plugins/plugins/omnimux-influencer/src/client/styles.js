/**
 * Stylesheet for omnimux-influencer Stage & Workbench.
 * Uses only allowlisted `--dsw-*` tokens, solid opaque popover surfaces (no backdrop-filter),
 * allowlisted UI10 font sizes, and canonical sticky/scroll classes.
 */

export const STYLES_ID = 'omnimux-influencer-styles'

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
.omnimux-influencer-stage {
  --dsw-bg: var(--dsw-alias-bg-base);
  --inf-bg: var(--dsw-alias-bg-base);
  --inf-surface: var(--dsw-alias-bg-layer-1);
  --inf-surface-2: var(--dsw-alias-bg-layer-2);
  --inf-surface-soft: var(--dsw-alias-bg-layer-2);
  --inf-surface-3: var(--dsw-alias-bg-layer-3);
  --inf-line: var(--dsw-alias-border-l2);
  --inf-line-strong: var(--dsw-alias-border-l1);
  --inf-brand: var(--dsw-alias-brand-primary);
  --inf-brand-fill: var(--dsw-alias-button-primary-fill);
  --inf-brand-hover: var(--dsw-alias-button-primary-hover);
  --inf-brand-text: var(--dsw-alias-brand-text);
  --inf-txt: var(--dsw-alias-label-primary);
  --inf-txt-2: var(--dsw-alias-label-secondary);
  --inf-txt-3: var(--dsw-alias-label-tertiary);
  --inf-on-brand: var(--dsw-alias-label-on-color);
  --inf-overlay: var(--dsw-alias-bg-overlay);
  position: relative;
  width: 100%;
  height: 100%;
  display: flex;
  flex-direction: column;
  background: var(--inf-bg);
  color: var(--inf-txt);
  overflow: hidden;
  pointer-events: auto;
}
.omnimux-influencer-stage[data-visible="false"] {
  display: none !important;
  pointer-events: none;
}
.omnimux-influencer-stage [hidden] {
  display: none !important;
}
.omnimux-influencer-stage *,
.omnimux-influencer-stage *::before,
.omnimux-influencer-stage *::after {
  box-sizing: border-box;
}
.omnimux-influencer-stage-body {
  flex: 1 1 auto;
  min-height: 0;
  width: 100%;
  display: flex;
  flex-direction: row;
  overflow: hidden;
}

/* Left Sidebar (320px) */
.inf-sidebar {
  width: 320px;
  flex: none;
  height: 100%;
  min-height: 0;
  display: flex;
  flex-direction: column;
  background: var(--inf-surface);
  border-right: 1px solid var(--inf-line);
}
.inf-side-body {
  flex: 1 1 auto;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
.inf-side-head {
  padding: 12px 14px 10px;
  display: flex;
  flex-direction: column;
  gap: 10px;
  flex: none;
}
.inf-side-eyebrow {
  font-size: 11px;
  color: var(--inf-txt-3);
}
.inf-side-heading-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.inf-side-heading {
  margin: 0;
  font-size: 18px;
  font-weight: 600;
  line-height: 24px;
  color: var(--inf-txt);
}
.inf-seg {
  display: flex;
  width: 100%;
  padding: 2px;
  border-radius: 10px;
  background: var(--inf-surface-2);
  gap: 2px;
}
.inf-seg-pill {
  border-radius: 999px;
}
.inf-seg-btn {
  flex: 1 1 0;
  min-width: 0;
  height: 28px;
  font-size: 12px;
  border-radius: 8px;
  color: var(--inf-txt-2);
}
.inf-seg-btn[data-active="true"] {
  background: var(--inf-surface);
  color: var(--inf-txt);
  font-weight: 600;
  box-shadow: var(--dsw-shadow-lv1);
}
.inf-seg-pill .inf-seg-btn {
  border-radius: 999px;
}

.inf-side-scroll {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  overflow-x: hidden;
  padding: 4px 12px 14px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.inf-upload-dashed {
  width: 100%;
  min-height: 54px;
  padding: 8px 12px;
  border-radius: 10px;
  border: 1px dashed var(--inf-line-strong);
  background: var(--inf-surface-2);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  color: var(--inf-txt-2);
}
.inf-upload-dashed:hover {
  border-color: var(--inf-brand);
  color: var(--inf-txt);
}
.inf-ref-thumb {
  width: 34px;
  height: 34px;
  border-radius: 6px;
  object-fit: cover;
  flex: none;
}

/* Accordions & Trait Pickers */
.inf-acc {
  background: var(--inf-surface-2);
  border: 1px solid var(--inf-line);
  border-radius: 12px;
  overflow: hidden;
}
.inf-acc-head-row {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 6px 8px;
}
.inf-acc-trigger {
  flex: 1 1 auto;
  min-width: 0;
  justify-content: flex-start;
  padding: 4px 6px;
  height: 30px;
}
.inf-acc-trigger-inner {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  min-width: 0;
}
.inf-acc-title {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 13px;
  font-weight: 600;
  color: var(--inf-txt);
}
.inf-acc-count {
  white-space: nowrap;
  flex: none;
  font-size: 11px;
  font-weight: 500;
  padding: 1px 6px;
  border-radius: 999px;
  background: var(--inf-surface-3);
  color: var(--inf-txt-2);
}
.inf-acc-box {
  padding: 0 8px 8px;
}
.inf-opt-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 6px;
}
.inf-opt-grid-2 {
  grid-template-columns: repeat(2, minmax(0, 1fr));
}
.inf-opt-card {
  width: 100%;
  min-height: 76px;
  height: auto;
  padding: 6px 4px;
  border-radius: 9px;
  border: 1px solid transparent;
  background: var(--inf-surface);
  color: var(--inf-txt);
}
.inf-opt-card[data-selected="true"] {
  border-color: var(--dsw-alias-border-selected);
  background: var(--dsw-alias-interactive-bg-active);
}
.inf-opt-inner {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 5px;
  width: 100%;
}
.inf-opt-thumb {
  width: 100%;
  aspect-ratio: 1;
  border-radius: 6px;
  overflow: hidden;
  background: var(--dsw-alias-card-tile-fill);
  display: grid;
  place-items: center;
}
.inf-opt-thumb img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}
.inf-opt-text-only {
  min-height: 36px;
  height: auto;
  padding: 6px 8px;
}
.inf-opt-label {
  font-size: 11px;
  line-height: 15px;
  text-align: center;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 100%;
}
.inf-swatch {
  width: 24px;
  height: 24px;
  border-radius: 999px;
  border: 2px solid var(--inf-line-strong);
  background: var(--inf-swatch, var(--inf-surface-3));
  display: inline-block;
}

/* Motion Panel Slots */
.inf-slot-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
}
.inf-media-slot {
  width: 100%;
  min-height: 92px;
  height: auto;
  padding: 8px;
  border-radius: 10px;
  border: 1px dashed var(--inf-line-strong);
  background: var(--inf-surface);
  position: relative;
}
.inf-media-slot[data-filled="true"] {
  border-style: solid;
  border-color: var(--inf-line);
}
.inf-slot-inner {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 6px;
  width: 100%;
  text-align: center;
}
.inf-slot-preview {
  width: 100%;
  max-height: 82px;
  border-radius: 6px;
  object-fit: cover;
  display: block;
}
.inf-cast-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 6px;
}
.inf-cast-tile {
  position: relative;
  border-radius: 8px;
  border: 1px solid var(--inf-line);
  background: var(--inf-surface);
  overflow: hidden;
  aspect-ratio: 1;
}
.inf-cast-tile img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}
.inf-cast-badge {
  position: absolute;
  bottom: 4px;
  left: 4px;
  padding: 1px 6px;
  border-radius: 999px;
  font-size: 10px;
  font-weight: 600;
  background: var(--inf-overlay);
  color: var(--inf-on-brand);
}
.inf-cast-remove {
  position: absolute;
  top: 4px;
  right: 4px;
}

.inf-style-row {
  width: 100%;
  height: auto;
  padding: 8px 10px;
  border-radius: 10px;
  border: 1px solid var(--inf-line);
  background: var(--inf-surface);
}
.inf-style-inner {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  text-align: left;
}
.inf-style-thumbs {
  display: flex;
  align-items: center;
  flex: none;
}
.inf-style-thumb {
  width: 22px;
  height: 22px;
  border-radius: 5px;
  border: 1px solid var(--inf-line-strong);
  object-fit: cover;
  margin-left: -6px;
  background: var(--inf-surface-2);
}
.inf-style-thumb:first-child {
  margin-left: 0;
}

.inf-textarea {
  width: 100%;
  min-height: 82px;
  padding: 8px 10px;
  border-radius: 9px;
  resize: vertical;
  border: 1px solid var(--inf-line-strong);
  background: var(--inf-surface);
  color: var(--inf-txt);
  font-family: inherit;
  font-size: 12px;
  line-height: 18px;
}
.inf-textarea:focus {
  outline: 2px solid var(--inf-brand);
  outline-offset: -1px;
}
.inf-mention-wrap {
  position: relative;
}
.inf-mention-popover {
  position: absolute;
  left: 0;
  right: 0;
  bottom: calc(100% + 4px);
  z-index: 40;
  background: var(--inf-surface);
  border: 1px solid var(--inf-line-strong);
  border-radius: 10px;
  padding: 4px;
  box-shadow: var(--dsw-shadow-lv2);
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.inf-chips-row {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.inf-chip-btn[data-active="true"] {
  background: var(--inf-brand-fill);
  color: var(--inf-on-brand);
  border-color: transparent;
}

/* Bottom Generate Bar */
.inf-gen-bar {
  flex: none;
  padding: 10px 12px 12px;
  border-top: 1px solid var(--inf-line);
  background: var(--inf-surface);
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.inf-summary-box {
  background: var(--inf-surface-2);
  border-radius: 9px;
  padding: 8px 10px;
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.inf-summary-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 11px;
  color: var(--inf-txt-3);
}
.inf-summary-actions {
  display: flex;
  align-items: center;
  gap: 6px;
}
.inf-summary-text {
  font-size: 11px;
  line-height: 16px;
  color: var(--inf-txt-2);
}
.inf-summary-text[data-expanded="false"] {
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.inf-gen-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}
.inf-cta-primary {
  flex: 1 1 auto;
}

/* Right Main Pane */
.inf-main {
  flex: 1 1 auto;
  min-width: 0;
  height: 100%;
  min-height: 0;
  display: flex;
  flex-direction: column;
  background: var(--inf-bg);
}
.inf-tabs-bar {
  padding: 8px 20px 0;
  border-bottom: 1px solid var(--inf-line);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}
.inf-tabs-status {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: none;
}
.inf-main-scroll {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  overflow-x: hidden;
  padding: 16px 20px 28px;
  display: flex;
  flex-direction: column;
  gap: 14px;
}

/* Explore Hero + Grids */
.inf-hero {
  border-radius: 14px;
  padding: 18px 20px;
  background: var(--inf-surface);
  border: 1px solid var(--inf-line);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  flex-wrap: wrap;
}
.inf-hero-title {
  margin: 0 0 4px;
  font-size: 18px;
  font-weight: 600;
  line-height: 24px;
}
.inf-hero-desc {
  margin: 0;
  font-size: 12px;
  line-height: 18px;
  color: var(--inf-txt-2);
  max-width: 580px;
}
.inf-grid-cards {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 12px;
}
@media (max-width: 1180px) {
  .inf-grid-cards {
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }
}
@media (max-width: 920px) {
  .inf-grid-cards {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
.inf-card {
  border-radius: 12px;
  overflow: hidden;
  background: var(--dsw-alias-card-fill);
  border: 1px solid var(--inf-line);
  display: flex;
  flex-direction: column;
}
.inf-card:hover {
  background: var(--dsw-alias-card-fill-hover);
  border-color: var(--inf-line-strong);
}
.inf-card-media {
  position: relative;
  aspect-ratio: 3 / 4;
  background: var(--dsw-alias-card-tile-fill);
  overflow: hidden;
  cursor: pointer;
}
.inf-card-media-video {
  aspect-ratio: 9 / 14;
}
.inf-card-media img,
.inf-card-media video {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}
.inf-card-status-overlay {
  position: absolute;
  inset: 0;
  background: var(--inf-overlay);
  color: var(--inf-on-brand);
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 12px;
  text-align: center;
  font-size: 12px;
}
.inf-card-media .inf-mv-tile {
  position: absolute;
  bottom: 8px;
  right: 8px;
  width: 48px;
  height: 48px;
  min-width: 48px;
  padding: 0;
  z-index: 3;
  border-radius: 8px;
  border: 1.5px solid var(--inf-line-strong);
  background: var(--inf-overlay);
  color: var(--inf-on-brand);
  overflow: hidden;
}
.inf-mv-tile img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}
.inf-mv-pct {
  font-size: 10px;
  font-weight: 600;
}
.inf-card-foot {
  padding: 8px 10px 10px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.inf-card-title {
  font-size: 12px;
  font-weight: 600;
  line-height: 16px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.inf-card-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
}

/* Models Configuration Tab */
.inf-models-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}
.inf-models-title {
  margin: 0 0 4px;
  font-size: 16px;
  font-weight: 600;
  line-height: 22px;
}
.inf-models-subtitle {
  margin: 0;
  font-size: 12px;
  color: var(--inf-txt-2);
}
.inf-warn-banner {
  padding: 10px 14px;
  border-radius: 10px;
  background: var(--dsw-alias-state-warn-secondary);
  border: 1px solid var(--dsw-alias-state-warn-primary);
  color: var(--dsw-alias-state-warn-label);
  font-size: 12px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}
.inf-role-list {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.inf-role-card {
  border-radius: 12px;
  padding: 14px 16px;
  background: var(--inf-surface);
  border: 1px solid var(--inf-line);
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.inf-role-card[data-warn="true"] {
  border-color: var(--dsw-alias-state-warn-primary);
}
.inf-role-top {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}
.inf-role-title {
  font-size: 14px;
  font-weight: 600;
  line-height: 20px;
}
.inf-role-desc {
  font-size: 12px;
  color: var(--inf-txt-2);
}
.inf-role-controls {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
}
@media (max-width: 820px) {
  .inf-role-controls {
    grid-template-columns: minmax(0, 1fr);
  }
}
.inf-field-col {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.inf-field-label {
  font-size: 11px;
  font-weight: 500;
  color: var(--inf-txt-3);
}
.inf-caps-row {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

/* Narrow / Mobile Responsive Bottom Navigation (<768px) */
.inf-mobile-nav {
  display: none;
  flex: none;
  height: 52px;
  padding: 6px 8px;
  gap: 4px;
  border-top: 1px solid var(--inf-line);
  background: var(--inf-surface);
}
.inf-mobile-btn {
  flex: 1 1 0;
  min-width: 0;
}
.inf-mobile-btn[data-active="true"] {
  background: var(--dsw-alias-interactive-bg-active);
  font-weight: 600;
}
@media (max-width: 767px) {
  .omnimux-influencer-stage-body {
    flex-direction: column;
  }
  .inf-sidebar {
    width: 100%;
    height: auto;
    flex: 1 1 auto;
    border-right: none;
  }
  .inf-main {
    flex: 1 1 auto;
  }
  .omnimux-influencer-stage-body[data-mobile-pane="sidebar"] .inf-main {
    display: none;
  }
  .omnimux-influencer-stage-body[data-mobile-pane="main"] .inf-sidebar {
    display: none;
  }
  .inf-mobile-nav {
    display: flex;
  }
}

/* Modals, Preview & Toast */
.inf-preview-layout {
  display: grid;
  grid-template-columns: minmax(0, 1.2fr) minmax(0, 1fr);
  gap: 16px;
}
@media (max-width: 720px) {
  .inf-preview-layout {
    grid-template-columns: minmax(0, 1fr);
  }
}
.inf-preview-media-box {
  border-radius: 12px;
  overflow: hidden;
  background: var(--inf-surface-2);
  border: 1px solid var(--inf-line);
  display: grid;
  place-items: center;
  max-height: 460px;
}
.inf-preview-media-box img,
.inf-preview-media-box video {
  max-width: 100%;
  max-height: 460px;
  object-fit: contain;
  display: block;
}
.inf-preview-meta {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-width: 0;
}
.inf-info-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
}
.inf-info-item {
  padding: 6px 8px;
  border-radius: 8px;
  background: var(--inf-surface-2);
  font-size: 12px;
}
.inf-info-key {
  font-size: 11px;
  color: var(--inf-txt-3);
}
.inf-picker-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 10px;
  max-height: 360px;
  overflow-y: auto;
  padding: 2px;
}
.inf-toast {
  position: fixed;
  right: 20px;
  bottom: 20px;
  z-index: 60;
  max-width: 380px;
  padding: 10px 14px;
  border-radius: 10px;
  background: var(--inf-surface);
  border: 1px solid var(--inf-line-strong);
  color: var(--inf-txt);
  box-shadow: var(--dsw-shadow-lv2);
  font-size: 12px;
}
.inf-toast[data-error="true"] {
  background: var(--dsw-alias-state-error-secondary);
  border-color: var(--dsw-alias-state-error-primary);
}
.inf-stack-sm {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.inf-stack-md {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.inf-row-between {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.inf-row-wrap {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.inf-muted-text {
  font-size: 12px;
  color: var(--inf-txt-2);
}
.inf-section-label {
  font-size: 12px;
  font-weight: 600;
  color: var(--inf-txt);
}
.inf-card-caption {
  font-size: 11px;
  color: var(--inf-txt-2);
}
.inf-sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
  white-space: nowrap;
  border: 0;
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
