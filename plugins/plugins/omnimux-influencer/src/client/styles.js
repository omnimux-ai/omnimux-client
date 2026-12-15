/**
 * Stylesheet for omnimux-influencer Stage & Workbench.
 * Uses only allowlisted `--dsw-*` tokens, solid opaque popover/dialog surfaces (no backdrop-filter),
 * allowlisted UI10 font sizes, and canonical sticky/scroll classes.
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
.omnimux-influencer-stage,
.inf-modal-scope {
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
  --inf-on-primary: var(--dsw-alias-label-primary-foreground);
  --inf-overlay: var(--dsw-alias-bg-mask-photo);
  --inf-scrim-soft: var(--dsw-alias-bg-mask-1);
  --inf-scrim-strong: var(--dsw-alias-bg-mask-photo);
  --inf-well: var(--dsw-alias-interactive-bg-hover);
  --inf-switch-track: var(--dsw-alias-bg-overlay);
  --inf-card-studio: var(--dsw-static-neutral-00);
  --inf-icon-tile: var(--dsw-static-neutral-850);
  --inf-accent: var(--dsw-alias-brand-primary);
  --inf-ring: var(--dsw-alias-brand-primary);
}
.omnimux-influencer-stage {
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
.omnimux-influencer-stage [hidden],
.inf-modal-scope [hidden] {
  display: none !important;
}
.omnimux-influencer-stage *,
.omnimux-influencer-stage *::before,
.omnimux-influencer-stage *::after,
.inf-modal-scope *,
.inf-modal-scope *::before,
.inf-modal-scope *::after {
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
  padding: 14px 14px 10px;
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
  gap: 8px;
  flex: none;
}
.inf-side-eyebrow {
  font-size: 12px;
  line-height: 16px;
  color: var(--inf-txt-3);
}
.inf-side-heading-row {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  flex-wrap: wrap;
}
.inf-side-heading {
  margin: 0;
  font-size: 20px;
  font-weight: 700;
  line-height: 26px;
  color: var(--inf-txt);
}
.inf-seg {
  display: flex;
  flex: none;
  width: 100%;
  padding: 3px;
  border-radius: 999px;
  background: var(--inf-well);
  border: 1px solid var(--inf-line);
  gap: 2px;
}
.inf-seg-pill {
  border-radius: 999px;
}
.omnimux-influencer-stage .inf-seg-btn {
  flex: 1 1 0;
  min-width: 0;
  height: 28px;
  min-height: 28px;
  font-size: 12px;
  border-radius: 999px;
  color: var(--inf-txt-2);
  padding: 0 8px;
  border: 1px solid transparent;
}
.omnimux-influencer-stage .inf-seg-btn[data-active="true"],
.omnimux-influencer-stage .inf-seg-btn[data-active="true"]:hover:not(:disabled):not([aria-disabled="true"]),
.omnimux-influencer-stage .inf-seg-btn[data-active="true"]:active:not(:disabled):not([aria-disabled="true"]) {
  background: var(--inf-bg);
  color: var(--inf-txt);
  font-weight: 600;
  border-color: var(--inf-line);
  box-shadow: var(--dsw-shadow-lv1);
}

.inf-side-scroll {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  overflow-x: hidden;
  padding: 6px 12px 16px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.omnimux-influencer-stage .inf-upload-dashed {
  flex: none;
  width: 100%;
  height: auto;
  min-height: 60px;
  padding: 10px 12px;
  border-radius: 12px;
  border: 1px dashed var(--inf-line-strong);
  background: var(--inf-surface-2);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  color: var(--inf-txt-2);
  white-space: normal;
  cursor: pointer;
}
.omnimux-influencer-stage .inf-upload-dashed:hover:not(:disabled):not([aria-disabled="true"]),
.omnimux-influencer-stage .inf-upload-dashed:active:not(:disabled):not([aria-disabled="true"]) {
  border-color: var(--inf-accent);
  background: var(--inf-surface-2);
  color: var(--inf-txt);
}
.omnimux-influencer-stage .inf-upload-dashed[data-disabled="true"],
.omnimux-influencer-stage .inf-upload-box-dashed[data-disabled="true"] {
  opacity: 0.56;
  cursor: not-allowed;
  background: var(--inf-well);
}
.omnimux-influencer-stage .inf-upload-dashed[data-error="true"],
.omnimux-influencer-stage .inf-upload-box-dashed[data-error="true"],
.inf-video-attached-box[data-error="true"],
.inf-cast-tile[data-exceeded="true"] {
  border-color: var(--dsw-alias-state-error-primary);
  background: var(--dsw-alias-state-error-secondary);
}
.inf-upload-main {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 3px;
  min-width: 0;
  text-align: left;
}
.inf-contract-error {
  border-radius: 10px;
  padding: 8px 10px;
  font-size: 12px;
  line-height: 16px;
  border: 1px solid var(--dsw-alias-state-error-primary);
  background: var(--dsw-alias-state-error-secondary);
  color: var(--dsw-alias-label-primary);
  display: flex;
  flex-direction: column;
  gap: 3px;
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
  flex: none;
  background: var(--inf-surface-2);
  border: 1px solid var(--inf-line);
  border-radius: 14px;
}
.inf-acc-head-row {
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 8px 10px 6px;
}
.omnimux-influencer-stage .inf-acc-trigger {
  flex: 1 1 auto;
  min-width: 0;
  justify-content: flex-start;
  padding: 4px 4px;
  height: 28px;
  min-height: 28px;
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
  font-size: 12px;
  font-weight: 500;
  color: var(--inf-txt-3);
}
.inf-acc-box {
  padding: 0 10px 10px;
}
.inf-opt-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 6px;
}
.inf-opt-grid-2 {
  grid-template-columns: repeat(2, minmax(0, 1fr));
}

/* Option Tile Cards: high specificity beats Kit Button 32px height constraint in Stage + Portal */
.inf-opt-card.inf-opt-card {
  width: 100%;
  height: auto;
  min-height: 82px;
  padding: 4px;
  border-radius: 12px;
  border: 1.5px solid var(--inf-line);
  background: var(--inf-surface);
  color: var(--inf-txt);
  display: flex;
  flex-direction: column;
  align-items: stretch;
  justify-content: flex-start;
  white-space: normal;
  cursor: pointer;
}
.omnimux-influencer-stage .inf-opt-card.inf-opt-card:hover:not(:disabled):not([aria-disabled="true"]),
.omnimux-influencer-stage .inf-opt-card.inf-opt-card:active:not(:disabled):not([aria-disabled="true"]),
.inf-modal-scope .inf-opt-card.inf-opt-card:hover:not(:disabled):not([aria-disabled="true"]),
.inf-modal-scope .inf-opt-card.inf-opt-card:active:not(:disabled):not([aria-disabled="true"]) {
  border-color: var(--inf-line-strong);
  background: var(--dsw-alias-card-fill-hover);
  color: var(--inf-txt);
}
.omnimux-influencer-stage .inf-opt-card.inf-opt-card[data-selected="true"],
.inf-modal-scope .inf-opt-card.inf-opt-card[data-selected="true"],
.omnimux-influencer-stage .inf-opt-card.inf-opt-card[data-selected="true"]:hover:not(:disabled):not([aria-disabled="true"]),
.omnimux-influencer-stage .inf-opt-card.inf-opt-card[data-selected="true"]:active:not(:disabled):not([aria-disabled="true"]),
.inf-modal-scope .inf-opt-card.inf-opt-card[data-selected="true"]:hover:not(:disabled):not([aria-disabled="true"]),
.inf-modal-scope .inf-opt-card.inf-opt-card[data-selected="true"]:active:not(:disabled):not([aria-disabled="true"]) {
  border-color: var(--inf-ring);
  box-shadow: 0 0 0 1px var(--inf-ring);
  background: var(--inf-surface);
  color: var(--inf-txt);
}
.inf-opt-inner {
  display: flex;
  flex-direction: column;
  align-items: stretch;
  justify-content: flex-start;
  gap: 4px;
  width: 100%;
}
.inf-opt-thumb {
  width: 100%;
  aspect-ratio: 1;
  border-radius: 8px;
  overflow: hidden;
  background: var(--dsw-alias-card-tile-fill);
  display: grid;
  place-items: center;
}
.inf-opt-card[data-tile-kind="tier"] .inf-opt-thumb {
  background: var(--inf-card-studio);
  padding: 3px;
}
.inf-opt-card[data-tile-kind="gender"] .inf-opt-thumb {
  background: var(--inf-icon-tile);
  padding: 14px;
}
.inf-opt-thumb img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}
.inf-opt-card[data-tile-kind="tier"] .inf-opt-thumb img,
.inf-opt-card[data-tile-kind="gender"] .inf-opt-thumb img {
  object-fit: contain;
}
.inf-opt-card.inf-opt-text-only {
  min-height: 36px;
  padding: 6px 8px;
  justify-content: center;
}
.inf-opt-label {
  font-size: 12px;
  line-height: 15px;
  text-align: center;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 100%;
  color: var(--inf-txt);
  padding: 1px 2px 3px;
}
.inf-swatch {
  width: 28px;
  height: 28px;
  border-radius: 999px;
  border: 2px solid var(--inf-line-strong);
  background: var(--inf-swatch, var(--inf-surface-3));
  display: inline-block;
}

/* Motion Panel Banner & Cards */
.inf-mode-banner {
  flex: none;
  border-radius: 14px;
  overflow: hidden;
  border: 1px solid var(--inf-line);
  background: var(--inf-surface-2);
  display: flex;
  flex-direction: column;
}
.inf-mode-banner-media {
  width: 100%;
  height: 116px;
  background: var(--inf-surface-3);
  overflow: hidden;
}
.inf-mode-banner-media img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}
.inf-mode-banner-copy {
  padding: 10px 12px 12px;
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.inf-mode-banner-title {
  font-size: 14px;
  font-weight: 700;
  line-height: 18px;
  color: var(--inf-accent);
}
.inf-mode-banner-desc {
  font-size: 12px;
  line-height: 16px;
  color: var(--inf-txt-2);
}
.inf-motion-tabs {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 4px;
  flex: none;
  padding: 3px;
  border-radius: 12px;
  background: var(--inf-well);
  border: 1px solid var(--inf-line);
}
.omnimux-influencer-stage .inf-motion-tab-btn {
  width: 100%;
  height: auto;
  min-height: 30px;
  padding: 5px 4px;
  border-radius: 9px;
  border: 1px solid transparent;
  font-size: 12px;
  font-weight: 500;
  color: var(--inf-txt-2);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  white-space: nowrap;
}
.omnimux-influencer-stage .inf-motion-tab-btn[data-active="true"],
.omnimux-influencer-stage .inf-motion-tab-btn[data-active="true"]:hover:not(:disabled):not([aria-disabled="true"]),
.omnimux-influencer-stage .inf-motion-tab-btn[data-active="true"]:active:not(:disabled):not([aria-disabled="true"]) {
  background: var(--inf-bg);
  color: var(--inf-txt);
  font-weight: 600;
  border-color: var(--inf-line);
  box-shadow: var(--dsw-shadow-lv1);
}

.inf-motion-card {
  flex: none;
  border-radius: 14px;
  border: 1px solid var(--inf-line);
  background: var(--inf-surface-2);
  padding: 12px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.omnimux-influencer-stage .inf-upload-box-dashed {
  flex: none;
  width: 100%;
  height: auto;
  min-height: 78px;
  padding: 12px 10px;
  border-radius: 12px;
  border: 1px dashed var(--inf-line-strong);
  background: var(--inf-surface);
  color: var(--inf-txt);
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  text-align: center;
  gap: 5px;
  cursor: pointer;
}
.omnimux-influencer-stage .inf-upload-box-dashed:hover:not(:disabled):not([aria-disabled="true"]),
.omnimux-influencer-stage .inf-upload-box-dashed:active:not(:disabled):not([aria-disabled="true"]) {
  border-color: var(--inf-accent);
  background: var(--dsw-alias-card-fill-hover);
  color: var(--inf-txt);
}
.omnimux-influencer-stage .inf-upload-box-dashed[data-filled="true"] {
  border-style: solid;
}
.inf-upload-box-title {
  font-size: 12px;
  font-weight: 500;
  line-height: 16px;
  color: var(--inf-txt);
}
.inf-upload-box-hint {
  font-size: 12px;
  line-height: 15px;
  color: var(--inf-txt-3);
}
.inf-trio-icons {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  color: var(--inf-txt-2);
}
.inf-trio-dot {
  width: 22px;
  height: 22px;
  border-radius: 999px;
  background: var(--inf-surface-2);
  border: 1px solid var(--inf-line);
  display: inline-grid;
  place-items: center;
}
.inf-cast-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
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
  font-size: 12px;
  font-weight: 600;
  background: var(--inf-scrim-strong);
  color: var(--inf-on-brand);
}
.inf-cast-remove {
  position: absolute;
  top: 4px;
  right: 4px;
}
.inf-video-attached-box {
  position: relative;
  border-radius: 10px;
  border: 1px solid var(--inf-line);
  background: var(--inf-surface);
  padding: 8px 10px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.omnimux-influencer-stage .inf-style-row {
  flex: none;
  width: 100%;
  height: auto;
  min-height: 44px;
  padding: 8px 10px;
  border-radius: 10px;
  border: 1px solid var(--inf-line);
  background: var(--inf-surface);
  color: var(--inf-txt);
  cursor: pointer;
}
.omnimux-influencer-stage .inf-style-row:hover:not(:disabled):not([aria-disabled="true"]),
.omnimux-influencer-stage .inf-style-row:active:not(:disabled):not([aria-disabled="true"]) {
  background: var(--dsw-alias-card-fill-hover);
  border-color: var(--inf-line-strong);
  color: var(--inf-txt);
}
.inf-style-inner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  width: 100%;
  text-align: left;
}
.inf-style-left {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.inf-style-action {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 12px;
  color: var(--inf-txt-2);
  flex: none;
}
.inf-style-thumbs {
  display: flex;
  align-items: center;
  flex: none;
}
.inf-style-thumb {
  width: 24px;
  height: 24px;
  border-radius: 6px;
  border: 1px solid var(--inf-line-strong);
  object-fit: cover;
  margin-left: -6px;
  background: var(--inf-surface-2);
}
.inf-style-thumb:first-child {
  margin-left: 0;
}

/* Switch toggle for collapsible Prompt card */
.inf-switch {
  width: 34px;
  height: 20px;
  border-radius: 999px;
  padding: 2px;
  background: var(--inf-switch-track);
  border: 1px solid var(--inf-line-strong);
  display: inline-flex;
  align-items: center;
  cursor: pointer;
  flex: none;
}
.inf-switch[aria-checked="true"] {
  background: var(--inf-accent);
  border-color: var(--inf-accent);
  justify-content: flex-end;
}
.inf-switch-thumb {
  width: 14px;
  height: 14px;
  border-radius: 999px;
  background: var(--inf-card-studio);
  box-shadow: var(--dsw-shadow-lv1);
  display: block;
}

.inf-textarea {
  width: 100%;
  min-height: 84px;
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
  outline: 2px solid var(--inf-ring);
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
  background: var(--dsw-alias-bg-layer-1);
  border: 1px solid var(--dsw-alias-border-l1);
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
.omnimux-influencer-stage .inf-chip-btn[data-active="true"],
.inf-modal-scope .inf-chip-btn[data-active="true"] {
  background: var(--inf-brand-fill);
  color: var(--inf-on-primary);
  border-color: var(--inf-brand-fill);
  font-weight: 600;
}
.omnimux-influencer-stage .inf-chip-btn[data-active="true"]:hover:not(:disabled):not([aria-disabled="true"]),
.omnimux-influencer-stage .inf-chip-btn[data-active="true"]:active:not(:disabled):not([aria-disabled="true"]),
.inf-modal-scope .inf-chip-btn[data-active="true"]:hover:not(:disabled):not([aria-disabled="true"]),
.inf-modal-scope .inf-chip-btn[data-active="true"]:active:not(:disabled):not([aria-disabled="true"]) {
  background: var(--inf-brand-hover);
  color: var(--inf-on-primary);
  border-color: var(--inf-brand-hover);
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
  border-radius: 10px;
  padding: 8px 10px;
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.inf-summary-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 12px;
  color: var(--inf-txt-3);
}
.inf-summary-actions {
  display: flex;
  align-items: center;
  gap: 4px;
}
.inf-summary-text {
  font-size: 12px;
  line-height: 16px;
  color: var(--inf-txt-2);
  word-break: break-word;
}
.inf-summary-text[data-expanded="false"] {
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.inf-summary-text[data-expanded="true"] {
  max-height: 140px;
  overflow-y: auto;
}
.inf-gen-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}
.inf-cta-primary.inf-cta-primary {
  flex: 1 1 auto;
  border-radius: 999px;
  height: 38px;
  min-height: 38px;
  font-weight: 600;
}
.inf-pill-cta.inf-pill-cta {
  border-radius: 999px;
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
  padding: 10px 24px 8px;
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
  padding: 8px 24px 32px;
  display: flex;
  flex-direction: column;
  gap: 20px;
}

/* Explore Centered Hero + Fanned 5-Card Collage */
.inf-explore-hero {
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
  padding: 12px 16px 6px;
  gap: 10px;
}
.inf-hero-fan {
  height: 146px;
  display: flex;
  align-items: center;
  justify-content: center;
  position: relative;
  margin-bottom: 6px;
}
.inf-fan-card {
  width: 84px;
  height: 124px;
  border-radius: 12px;
  overflow: hidden;
  border: 2px solid var(--inf-bg);
  background: var(--inf-surface-2);
  box-shadow: var(--dsw-shadow-lv2);
  margin: 0 -14px;
}
.inf-fan-card img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}
.inf-fan-card[data-fan-index="0"] {
  transform: translateY(10px) rotate(-14deg);
  z-index: 1;
}
.inf-fan-card[data-fan-index="1"] {
  transform: translateY(3px) rotate(-7deg);
  z-index: 2;
}
.inf-fan-card[data-fan-index="2"] {
  transform: translateY(-2px) rotate(0deg);
  z-index: 3;
}
.inf-fan-card[data-fan-index="3"] {
  transform: translateY(3px) rotate(7deg);
  z-index: 2;
}
.inf-fan-card[data-fan-index="4"] {
  transform: translateY(10px) rotate(14deg);
  z-index: 1;
}
.inf-hero-title {
  margin: 0;
  font-size: 24px;
  font-weight: 700;
  line-height: 32px;
  color: var(--inf-txt);
}
.inf-hero-desc {
  margin: 0;
  font-size: 13px;
  line-height: 20px;
  color: var(--inf-txt-2);
  max-width: 520px;
}
.inf-explore-tabs {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 6px;
}
.omnimux-influencer-stage .inf-explore-pill {
  height: 32px;
  min-height: 32px;
  padding: 0 16px;
  border-radius: 999px;
  border: 1px solid var(--inf-line);
  background: transparent;
  color: var(--inf-txt-2);
  font-size: 12px;
  font-weight: 500;
}
.omnimux-influencer-stage .inf-explore-pill[data-active="true"] {
  background: var(--inf-brand-fill);
  color: var(--inf-on-primary);
  border-color: var(--inf-brand-fill);
  font-weight: 600;
}
.omnimux-influencer-stage .inf-explore-pill[data-active="true"]:hover:not(:disabled):not([aria-disabled="true"]),
.omnimux-influencer-stage .inf-explore-pill[data-active="true"]:active:not(:disabled):not([aria-disabled="true"]) {
  background: var(--inf-brand-hover);
  color: var(--inf-on-primary);
  border-color: var(--inf-brand-hover);
}

/* Borderless 4-Column Media Grids (Explore) */
.inf-grid-cards {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 10px;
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
.inf-media-card:not(.inf-history-card) {
  position: relative;
  border-radius: 12px;
  overflow: hidden;
  background: var(--inf-surface-2);
  aspect-ratio: 3 / 4;
  cursor: pointer;
  border: 1px solid var(--inf-line);
}
.inf-media-card[data-kind="portrait"] {
  background: var(--inf-card-studio);
}
.inf-media-card[data-kind="video"] {
  aspect-ratio: 9 / 16;
}
.inf-media-card:not(.inf-history-card):hover,
.inf-media-card:not(.inf-history-card):focus-visible {
  border-color: var(--inf-ring);
  outline: none;
}
.inf-media-card:not(.inf-history-card) img,
.inf-media-card:not(.inf-history-card) video {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}
.inf-media-card[data-kind="portrait"] img {
  object-fit: contain;
}
.inf-video-dur-pill {
  position: absolute;
  top: 8px;
  right: 8px;
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 12px;
  font-weight: 600;
  background: var(--inf-scrim-strong);
  color: var(--inf-on-brand);
  z-index: 2;
}
.inf-local-pill {
  position: absolute;
  top: 8px;
  left: 8px;
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 12px;
  font-weight: 600;
  background: var(--inf-scrim-strong);
  color: var(--inf-on-brand);
  z-index: 2;
}
.inf-play-circle {
  position: absolute;
  top: 50%;
  left: 50%;
  transform: translate(-50%, -50%);
  width: 40px;
  height: 40px;
  border-radius: 999px;
  background: var(--inf-scrim-strong);
  color: var(--inf-on-brand);
  display: grid;
  place-items: center;
  z-index: 2;
  pointer-events: none;
}
.inf-card-scrim-foot {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  padding: 28px 12px 10px;
  background: linear-gradient(180deg, transparent 0%, var(--inf-scrim-strong) 100%);
  color: var(--inf-on-brand);
  font-size: 13px;
  font-weight: 600;
  line-height: 18px;
  z-index: 2;
  pointer-events: none;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* History Panel: Aligned 16:10 Frameless Matte Tray Cards (shared dsh-ui-kit MediaCard) */
.inf-history-grid {
  row-gap: 20px;
  align-items: start;
  width: 100%;
}
.inf-history-card .inf-history-media,
.inf-history-card .inf-history-video {
  max-width: 100%;
  max-height: 100%;
  width: auto;
  height: auto;
  object-fit: contain;
  object-position: center;
  border-radius: 8px;
  display: block;
  outline: 1px solid var(--dsw-alias-border-l1);
  outline-offset: -1px;
  transition: transform 0.18s cubic-bezier(0.16, 1, 0.3, 1);
}
.inf-history-card:hover .inf-history-media,
.inf-history-card:hover .inf-history-video {
  transform: scale(1.015);
}
@media (prefers-reduced-motion: reduce) {
  .inf-history-card:hover .inf-history-media,
  .inf-history-card:hover .inf-history-video {
    transform: none;
  }
}
.inf-history-video-play {
  position: absolute;
  top: 50%;
  left: 50%;
  transform: translate(-50%, -50%);
  width: 32px;
  height: 32px;
  border-radius: 999px;
  background: var(--dsw-alias-bg-mask-1);
  color: var(--dsw-alias-label-on-color);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  pointer-events: none;
}
.inf-history-video-play svg {
  margin-left: 2px;
}
.inf-history-progress {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
}
.inf-history-progress-ring {
  position: relative;
  width: 40px;
  height: 40px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}
.inf-history-progress-ring svg {
  transform: rotate(-90deg);
}
.inf-history-progress-track {
  stroke: var(--dsw-alias-border-l3);
}
.inf-history-progress-arc {
  stroke: var(--dsw-alias-label-primary);
  transition: stroke-dashoffset 0.2s ease;
}
.inf-history-progress-pct {
  position: absolute;
  font-size: 12px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  color: var(--dsw-alias-label-primary);
}
.inf-history-failed {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
}
.inf-history-placeholder-icon {
  width: 44px;
  height: 44px;
  border-radius: 10px;
  background: var(--dsw-alias-bg-base);
  box-shadow: inset 0 0 0 1px var(--dsw-alias-border-l2);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: var(--dsw-alias-label-secondary);
}
.inf-history-placeholder-icon--error {
  color: var(--dsw-alias-state-error-primary);
}
.omnimux-influencer-stage .inf-history-badge {
  height: 22px;
  box-sizing: border-box;
  font-size: 12px;
  line-height: 20px;
  padding: 0 8px;
  border-radius: 999px;
  background: var(--dsw-alias-bg-base);
  border: 1px solid var(--dsw-alias-border-l2);
  color: var(--dsw-alias-label-secondary);
}
.omnimux-influencer-stage .inf-history-badge--error {
  border-color: var(--dsw-alias-state-error-primary);
  color: var(--dsw-alias-state-error-primary);
}
.omnimux-influencer-stage .inf-history-quick-btn {
  opacity: 0;
  pointer-events: none;
  width: 24px;
  min-width: 24px;
  height: 24px;
  min-height: 24px;
  padding: 0;
  border-radius: 6px;
  background: var(--dsw-alias-bg-base);
  border: 1px solid var(--dsw-alias-border-l2);
  color: var(--dsw-alias-label-primary);
  transition: opacity 0.14s ease, background-color 0.14s ease, border-color 0.14s ease, color 0.14s ease;
}
.inf-history-card:hover .inf-history-quick-btn,
.inf-history-card:focus-within .inf-history-quick-btn,
.omnimux-influencer-stage .inf-history-quick-btn:focus-visible {
  opacity: 1;
  pointer-events: auto;
}
.omnimux-influencer-stage .inf-history-quick-btn.inf-history-quick-btn:hover:not(:disabled):not([aria-disabled="true"]),
.omnimux-influencer-stage .inf-history-quick-btn.inf-history-quick-btn:active:not(:disabled):not([aria-disabled="true"]) {
  opacity: 1;
  pointer-events: auto;
  background: var(--dsw-alias-button-primary-fill);
  border-color: var(--dsw-alias-button-primary-fill);
  color: var(--dsw-alias-label-primary-foreground);
}
.inf-history-card-title {
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.inf-history-card-more {
  flex: none;
  display: inline-flex;
  align-items: center;
}
.omnimux-influencer-stage .inf-history-more-btn {
  width: 24px;
  min-width: 24px;
  height: 24px;
  min-height: 24px;
  padding: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--dsw-alias-label-tertiary);
  opacity: 0.72;
  transition: opacity 0.14s ease, color 0.14s ease, background-color 0.14s ease;
}
.inf-history-card:hover .inf-history-more-btn,
.inf-history-card:focus-within .inf-history-more-btn,
.omnimux-influencer-stage .inf-history-more-btn[aria-expanded="true"] {
  opacity: 1;
  color: var(--dsw-alias-label-secondary);
}
.omnimux-influencer-stage .inf-history-more-btn.inf-history-more-btn:hover:not(:disabled):not([aria-disabled="true"]) {
  opacity: 1;
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-primary);
}
.omnimux-influencer-stage .inf-history-more-btn.inf-history-more-btn:active:not(:disabled):not([aria-disabled="true"]) {
  opacity: 1;
  background: var(--dsw-alias-interactive-bg-active);
  color: var(--dsw-alias-label-primary);
}
.inf-history-card .inf-mv-tile {
  position: absolute;
  bottom: 10px;
  right: 10px;
  width: 44px;
  height: 44px;
  min-width: 44px;
  padding: 0;
  z-index: 4;
  border-radius: 8px;
  border: 2px solid var(--dsw-alias-bg-base);
  background: var(--inf-scrim-strong);
  color: var(--inf-on-brand);
  overflow: hidden;
}
.omnimux-influencer-stage .inf-history-card .inf-mv-tile,
.omnimux-influencer-stage .inf-history-card .inf-mv-tile:hover:not(:disabled):not([aria-disabled="true"]),
.omnimux-influencer-stage .inf-history-card .inf-mv-tile:active:not(:disabled):not([aria-disabled="true"]) {
  background: var(--inf-scrim-strong);
  color: var(--inf-on-brand);
  border-color: var(--dsw-alias-bg-base);
}
.inf-mv-tile img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}
.inf-mv-pct {
  font-size: 12px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}

/* Full-Bleed Lightbox + 360px Right-Side Inspector Drawer */
.inf-lightbox-dialog.inf-lightbox-dialog {
  width: min(1160px, calc(100vw - 40px));
  max-width: none;
  height: min(86vh, 840px);
  max-height: none;
  padding: 0;
  border-radius: 16px;
  overflow: hidden;
  background: var(--dsw-alias-bg-base);
  border: 1px solid var(--dsw-alias-border-l1);
}
.inf-lightbox-split {
  display: flex;
  flex-direction: row;
  width: 100%;
  height: 100%;
  min-height: 0;
}
.inf-lightbox-stage {
  flex: 1 1 auto;
  min-width: 0;
  min-height: 0;
  position: relative;
  background: var(--dsw-alias-bg-base);
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  padding: 24px;
}
.inf-lightbox-stage img,
.inf-lightbox-stage video {
  max-width: 100%;
  max-height: 100%;
  border-radius: 12px;
  object-fit: contain;
  display: block;
}
.inf-lightbox-stage-bar {
  position: absolute;
  top: 16px;
  left: 16px;
  right: 16px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  pointer-events: none;
}
.inf-lightbox-stage-bar > * {
  pointer-events: auto;
}
.inf-lightbox-drawer {
  width: 360px;
  flex: none;
  height: 100%;
  min-height: 0;
  display: flex;
  flex-direction: column;
  background: var(--dsw-alias-bg-layer-1);
  border-left: 1px solid var(--dsw-alias-border-l2);
}
.inf-drawer-head {
  padding: 16px 18px;
  border-bottom: 1px solid var(--dsw-alias-border-l2);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex: none;
}
.inf-drawer-title {
  margin: 0;
  font-size: 16px;
  font-weight: 600;
  line-height: 22px;
  color: var(--inf-txt);
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.inf-drawer-scroll {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  padding: 16px 18px;
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.inf-drawer-foot {
  flex: none;
  padding: 14px 18px 18px;
  border-top: 1px solid var(--dsw-alias-border-l2);
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.inf-drawer-chip {
  font-size: 12px;
  line-height: 18px;
  color: var(--inf-txt-2);
}
.inf-prompt-box {
  border-radius: 12px;
  padding: 12px;
  background: var(--dsw-alias-bg-layer-2);
  border: 1px solid var(--dsw-alias-border-l2);
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.inf-prompt-copy {
  margin: 0;
  font-size: 12px;
  line-height: 18px;
  color: var(--inf-txt-2);
  word-break: break-word;
}
.inf-kv-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.inf-kv-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  font-size: 12px;
  line-height: 18px;
}
.inf-kv-key {
  color: var(--inf-txt-3);
  flex: none;
}
.inf-kv-val {
  color: var(--inf-txt);
  text-align: right;
  word-break: break-word;
}
@media (max-width: 820px) {
  .inf-lightbox-split {
    flex-direction: column;
  }
  .inf-lightbox-drawer {
    width: 100%;
    height: auto;
    max-height: 55%;
    border-left: none;
    border-top: 1px solid var(--dsw-alias-border-l2);
  }
}

/* Wide 3-Column Style Selection Modal */
.inf-style-dialog.inf-style-dialog {
  width: min(840px, calc(100vw - 40px));
  max-width: none;
  max-height: min(86vh, 780px);
  background: var(--dsw-alias-bg-base);
}
.inf-style-dialog-body.inf-style-dialog-body {
  max-height: min(64vh, 580px);
  overflow-y: auto;
}
.inf-style-modal-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 12px;
  padding: 2px;
}
@media (max-width: 720px) {
  .inf-style-modal-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
.inf-style-card {
  border-radius: 12px;
  border: 1.5px solid var(--inf-line);
  background: var(--dsw-alias-bg-layer-1);
  padding: 6px 6px 10px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  cursor: pointer;
}
.inf-style-card:hover {
  border-color: var(--inf-line-strong);
}
.inf-style-card[data-selected="true"] {
  border-color: var(--inf-ring);
  box-shadow: 0 0 0 1px var(--inf-ring);
}
.inf-style-preview-169 {
  width: 100%;
  aspect-ratio: 16 / 9;
  border-radius: 8px;
  overflow: hidden;
  background: var(--dsw-alias-bg-layer-2);
  display: grid;
  place-items: center;
  color: var(--inf-txt-2);
}
.inf-style-preview-169 img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}
.inf-style-card-meta {
  padding: 0 4px;
  text-align: center;
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.inf-style-card-title {
  font-size: 13px;
  font-weight: 600;
  line-height: 18px;
  color: var(--inf-txt);
}
.inf-style-card-sub {
  font-size: 12px;
  line-height: 15px;
  color: var(--inf-txt-3);
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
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
  font-size: 12px;
  font-weight: 500;
  color: var(--inf-txt-3);
}
.inf-caps-row {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

/* Narrow / Mobile Responsive 4-Tab Bottom Nav (<768px) */
.inf-mobile-nav {
  display: none;
  flex: none;
  height: 52px;
  padding: 6px 10px;
  gap: 6px;
  border-top: 1px solid var(--inf-line);
  background: var(--inf-surface);
}
.inf-mobile-btn.inf-mobile-btn {
  flex: 1 1 0;
  min-width: 0;
  border-radius: 999px;
  font-size: 12px;
}
.omnimux-influencer-stage .inf-mobile-btn[data-active="true"] {
  background: var(--inf-brand-fill);
  color: var(--inf-on-primary);
  font-weight: 600;
}
.omnimux-influencer-stage .inf-mobile-btn[data-active="true"]:hover:not(:disabled):not([aria-disabled="true"]),
.omnimux-influencer-stage .inf-mobile-btn[data-active="true"]:active:not(:disabled):not([aria-disabled="true"]) {
  background: var(--inf-brand-hover);
  color: var(--inf-on-primary);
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

/* Modals, Picker & Toast */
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
.inf-toast {
  position: fixed;
  top: 18px;
  left: 50%;
  transform: translateX(-50%);
  z-index: 80;
  max-width: 440px;
  padding: 9px 14px;
  border-radius: 10px;
  background: var(--dsw-alias-bg-layer-1);
  border: 1px solid var(--dsw-alias-state-warn-primary);
  color: var(--dsw-alias-state-warn-label);
  box-shadow: var(--dsw-shadow-lv2);
  font-size: 12px;
  display: inline-flex;
  align-items: center;
  gap: 8px;
}
.inf-toast[data-error="true"] {
  background: var(--dsw-alias-state-error-secondary);
  border-color: var(--dsw-alias-state-error-primary);
  color: var(--dsw-alias-label-primary);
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
  font-size: 12px;
  color: var(--inf-txt-2);
}
.inf-caps-line {
  margin: 0;
  font-size: 12px;
  line-height: 18px;
  color: var(--inf-txt-2);
}
.inf-alert-inline {
  margin: 0;
  font-size: 12px;
  line-height: 18px;
  color: var(--dsw-alias-state-error-primary);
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
