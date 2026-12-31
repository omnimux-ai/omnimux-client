/**
 * Right-sidebar viewer & editor stylesheet injected via `ctx.effect` into
 * the document head using `--dsw-alias-*` host semantic tokens only.
 * @module omnimux-viewer/sidebar/styles
 */

import type { Context } from '@deepseek-ai/cordis'

const STYLE_ID = 'omnimux-viewer-sidebar-styles'

const SIDEBAR_SHEET = `
.omxsv-root {
  display: flex;
  flex-direction: column;
  width: 100%;
  height: 100%;
  min-width: 0;
  min-height: 0;
  padding: 12px;
  gap: 10px;
  box-sizing: border-box;
  overflow: auto;
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-primary);
  font-size: 12px;
  line-height: 1.5;
}
.omxsv-root * { box-sizing: border-box; }

.omxsv-toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.omxsv-spacer { margin-left: auto; }

.omxsv-pill {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 7px;
  padding: 4px 9px;
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-secondary);
  font: inherit;
  font-size: 12px;
  line-height: 18px;
  cursor: pointer;
  white-space: nowrap;
  transition: background-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),
              color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
}
.omxsv-pill:hover {
  background: var(--dsw-alias-interactive-bg-hover, var(--dsw-alias-bg-layer-2));
  color: var(--dsw-alias-label-primary);
}
.omxsv-pill:disabled { opacity: 0.5; cursor: not-allowed; }
.omxsv-pillActive {
  background: var(--dsw-alias-state-business-tertiary, var(--dsw-alias-bg-layer-3));
  color: var(--dsw-alias-state-business-primary, var(--dsw-alias-brand-primary));
  border-color: var(--dsw-alias-brand-primary);
  font-weight: 600;
}
.omxsv-btnPrimary {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  border: 0;
  border-radius: 7px;
  padding: 5px 11px;
  background: var(--dsw-alias-brand-primary);
  color: var(--dsw-alias-bg-base);
  font: inherit;
  font-size: 12px;
  font-weight: 600;
  line-height: 18px;
  cursor: pointer;
  white-space: nowrap;
}
.omxsv-btnPrimary:disabled { opacity: 0.5; cursor: not-allowed; }

.omxsv-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 12px;
  padding: 7px 10px;
  border-radius: 8px;
  border: 1px solid var(--dsw-alias-border-l1);
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
}

.omxsv-bannerWarn {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  padding: 8px 10px;
  border-radius: 8px;
  background: var(--dsw-alias-state-warn-tertiary);
  color: var(--dsw-alias-state-warn-label);
  font-size: 12px;
}
.omxsv-bannerErr {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  padding: 10px 12px;
  border-radius: 8px;
  background: var(--dsw-alias-interactive-bg-hover-danger);
  color: var(--dsw-alias-state-error-primary);
  font-size: 12px;
}
.omxsv-badgeOk {
  display: inline-flex;
  align-items: center;
  padding: 2px 6px;
  border-radius: 5px;
  background: var(--dsw-alias-state-success-tertiary);
  color: var(--dsw-alias-state-success-primary);
  font-size: 11px;
  font-weight: 600;
}
.omxsv-badgeWarn {
  display: inline-flex;
  align-items: center;
  padding: 2px 6px;
  border-radius: 5px;
  background: var(--dsw-alias-state-warn-tertiary);
  color: var(--dsw-alias-state-warn-label);
  font-size: 11px;
  font-weight: 600;
}
.omxsv-badgeDanger {
  display: inline-flex;
  align-items: center;
  padding: 2px 6px;
  border-radius: 5px;
  background: var(--dsw-alias-interactive-bg-hover-danger);
  color: var(--dsw-alias-state-error-primary);
  font-size: 11px;
  font-weight: 600;
}
.omxsv-badgeNeutral {
  display: inline-flex;
  align-items: center;
  padding: 2px 6px;
  border-radius: 5px;
  background: var(--dsw-alias-bg-layer-2);
  border: 1px solid var(--dsw-alias-border-l1);
  color: var(--dsw-alias-label-secondary);
  font-size: 11px;
}

.omxsv-videoStage {
  display: flex;
  align-items: center;
  justify-content: center;
  flex: 1;
  min-height: 220px;
  border-radius: 10px;
  overflow: hidden;
  --omxsv-letterbox: #000; /* exempt-ui03 video letterbox */
  background: var(--omxsv-letterbox);
}
.omxsv-video {
  width: 100%;
  height: 100%;
  max-height: 70vh;
  object-fit: contain;
  outline: none;
}

.omxsv-audioCard {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 18px;
  border-radius: 10px;
  border: 1px solid var(--dsw-alias-border-l1);
  background: var(--dsw-alias-bg-layer-1);
}
.omxsv-audio { width: 100%; }

.omxsv-imageStage {
  display: flex;
  align-items: center;
  justify-content: center;
  flex: 1;
  min-height: 220px;
  overflow: auto;
  padding: 16px;
  border-radius: 10px;
  border: 1px solid var(--dsw-alias-border-l1);
  --omxsv-checker: rgb(128 128 128 / 0.16); /* exempt-ui03 neutral transparency checkerboard */
  background-color: var(--dsw-alias-bg-layer-2);
  background-image:
    linear-gradient(45deg, var(--omxsv-checker) 25%, transparent 25%),
    linear-gradient(-45deg, var(--omxsv-checker) 25%, transparent 25%),
    linear-gradient(45deg, transparent 75%, var(--omxsv-checker) 75%),
    linear-gradient(-45deg, transparent 75%, var(--omxsv-checker) 75%);
  background-size: 16px 16px;
  background-position: 0 0, 0 8px, 8px -8px, -8px 0;
}
.omxsv-img {
  display: block;
  border-radius: 6px;
  object-fit: contain;
  cursor: zoom-in;
}

.omxsv-pdfFrame {
  width: 100%;
  flex: 1;
  min-height: 420px;
  border: 1px solid var(--dsw-alias-border-l1);
  border-radius: 8px;
  background: var(--dsw-alias-bg-layer-2);
}

.omxsv-rtfBody {
  flex: 1;
  overflow: auto;
  padding: 14px;
  border-radius: 8px;
  border: 1px solid var(--dsw-alias-border-l1);
  background: var(--dsw-alias-bg-layer-1);
  white-space: pre-wrap;
  word-break: break-word;
  font-size: 13px;
  line-height: 1.65;
  margin: 0;
}

.omxsv-search {
  width: 100%;
  padding: 6px 10px;
  border-radius: 8px;
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 12px;
}
.omxsv-search:focus {
  outline: none;
  border-color: var(--dsw-alias-brand-primary);
}

.omxsv-tableWrap {
  flex: 1;
  min-height: 160px;
  overflow: auto;
  border: 1px solid var(--dsw-alias-border-l1);
  border-radius: 8px;
  background: var(--dsw-alias-bg-layer-1);
}
.omxsv-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 12px;
}
.omxsv-table th,
.omxsv-table td {
  padding: 6px 8px;
  border-bottom: 1px solid var(--dsw-alias-border-l1);
  text-align: left;
  vertical-align: top;
  white-space: nowrap;
}
.omxsv-table th {
  position: sticky;
  top: 0;
  z-index: 1;
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-secondary);
  font-weight: 600;
}
.omxsv-mono {
  font-family: ui-monospace, 'SF Mono', Menlo, Consolas, monospace;
}
.omxsv-muted {
  color: var(--dsw-alias-label-tertiary, var(--dsw-alias-label-secondary));
}

.omxsv-waterfallRow {
  display: flex;
  align-items: baseline;
  gap: 10px;
  padding: 8px 0;
  border-bottom: 1px solid var(--dsw-alias-border-l1);
  min-width: 0;
}
.omxsv-waterfallSize {
  flex: none;
  width: 38px;
  font-size: 11px;
  color: var(--dsw-alias-label-tertiary, var(--dsw-alias-label-secondary));
  font-family: ui-monospace, 'SF Mono', Menlo, monospace;
}
.omxsv-waterfallSample {
  min-width: 0;
  overflow-wrap: anywhere;
}
.omxsv-glyphGrid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(34px, 1fr));
  gap: 6px;
}
.omxsv-glyphCell {
  display: flex;
  align-items: center;
  justify-content: center;
  height: 36px;
  border-radius: 6px;
  border: 1px solid var(--dsw-alias-border-l1);
  background: var(--dsw-alias-bg-layer-1);
  font-size: 18px;
}

.omxsv-editorLayout {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 10px;
  flex: 1;
  min-height: 280px;
}
.omxsv-editorSplit {
  grid-template-columns: repeat(2, minmax(0, 1fr));
}
@media (max-width: 620px) {
  .omxsv-editorSplit { grid-template-columns: minmax(0, 1fr); }
}
.omxsv-editorPane {
  display: flex;
  min-width: 0;
  min-height: 240px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 8px;
  background: var(--dsw-alias-bg-base);
  overflow: hidden;
}
.omxsv-lineNums {
  flex: none;
  padding: 10px 8px;
  margin: 0;
  min-width: 38px;
  text-align: right;
  user-select: none;
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-tertiary, var(--dsw-alias-label-secondary));
  border-right: 1px solid var(--dsw-alias-border-l1);
  font-family: ui-monospace, 'SF Mono', Menlo, Consolas, monospace;
  font-size: 12px;
  line-height: 1.55;
  overflow: hidden;
}
.omxsv-textarea {
  flex: 1;
  min-width: 0;
  width: 100%;
  border: 0;
  outline: none;
  resize: none;
  padding: 10px;
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-primary);
  font-family: ui-monospace, 'SF Mono', Menlo, Consolas, monospace;
  font-size: 12px;
  line-height: 1.55;
  tab-size: 2;
}
.omxsv-mdPreview {
  padding: 12px 14px;
  border: 1px solid var(--dsw-alias-border-l1);
  border-radius: 8px;
  background: var(--dsw-alias-bg-layer-1);
  overflow: auto;
  font-size: 13px;
  line-height: 1.65;
  min-width: 0;
}
.omxsv-mdPreview h1,
.omxsv-mdPreview h2,
.omxsv-mdPreview h3 { margin: 10px 0 6px; line-height: 1.35; }
.omxsv-mdPreview p { margin: 6px 0; }
.omxsv-mdPreview pre {
  padding: 8px 10px;
  border-radius: 6px;
  background: var(--dsw-alias-bg-layer-2);
  overflow: auto;
  font-family: ui-monospace, 'SF Mono', Menlo, monospace;
  font-size: 12px;
}
.omxsv-mdPreview code {
  padding: 1px 4px;
  border-radius: 4px;
  background: var(--dsw-alias-bg-layer-2);
  font-family: ui-monospace, 'SF Mono', Menlo, monospace;
  font-size: 12px;
}
.omxsv-mdPreview blockquote {
  margin: 6px 0;
  padding: 4px 10px;
  border-left: 3px solid var(--dsw-alias-brand-primary);
  color: var(--dsw-alias-label-secondary);
}

.omxsv-dirtyDot {
  width: 7px;
  height: 7px;
  border-radius: 999px;
  background: var(--dsw-alias-state-warn-label);
  flex: none;
}

.omxsv-cellInput {
  width: 100%;
  min-width: 76px;
  padding: 3px 5px;
  border: 1px solid transparent;
  border-radius: 4px;
  background: transparent;
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 12px;
}
.omxsv-cellInput:focus {
  outline: none;
  border-color: var(--dsw-alias-brand-primary);
  background: var(--dsw-alias-bg-base);
}

.omxsv-overlay {
  position: fixed;
  inset: 0;
  z-index: 2147482000;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 20px;
  background: var(--dsw-alias-bg-mask-1, var(--dsw-alias-border-l2));
}
.omxsv-overlayCard {
  display: flex;
  flex-direction: column;
  width: min(980px, 100%);
  height: min(86vh, 760px);
  border-radius: 12px;
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-base);
  overflow: hidden;
}
.omxsv-overlayHead {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 14px;
  border-bottom: 1px solid var(--dsw-alias-border-l1);
  background: var(--dsw-alias-bg-layer-1);
}
.omxsv-overlayPath {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
}

.omxsv-headerBtn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 3px 8px;
  border-radius: 6px;
  border: 1px solid var(--dsw-alias-border-l1);
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font: inherit;
  font-size: 12px;
  line-height: 18px;
  cursor: pointer;
  white-space: nowrap;
}
.omxsv-headerBtn:hover {
  background: var(--dsw-alias-interactive-bg-hover, var(--dsw-alias-bg-layer-2));
  color: var(--dsw-alias-label-primary);
}
.omxsv-headerBtnActive {
  background: var(--dsw-alias-state-business-tertiary, var(--dsw-alias-bg-layer-3));
  color: var(--dsw-alias-state-business-primary, var(--dsw-alias-brand-primary));
  border-color: var(--dsw-alias-brand-primary);
  font-weight: 600;
}
.omxsv-headerBtnActive:hover {
  background: var(--dsw-alias-state-business-tertiary, var(--dsw-alias-bg-layer-3));
  color: var(--dsw-alias-state-business-primary, var(--dsw-alias-brand-primary));
}
.omxsv-menuItem {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  border: 0;
  border-radius: 6px;
  padding: 6px 10px;
  background: transparent;
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 13px;
  line-height: 18px;
  text-align: left;
  cursor: pointer;
  white-space: nowrap;
}
.omxsv-menuItem:hover {
  background: var(--dsw-alias-interactive-bg-hover, var(--dsw-alias-bg-layer-2));
}

.omxsv-unpreviewableNote {
  max-width: 360px;
  text-align: center;
  font-size: 12px;
  line-height: 1.55;
  color: var(--dsw-alias-label-tertiary, var(--dsw-alias-label-secondary));
  margin: 4px 0 0;
}

@media (prefers-reduced-motion: reduce) {
  .omxsv-pill,
  .omxsv-headerBtn {
    transition: none;
  }
}
`

export function installSidebarViewerStyles(ctx: Context): void {
  if (typeof document === 'undefined') return
  ctx.effect(() => {
    const existing = document.getElementById(STYLE_ID)
    if (existing) {
      existing.textContent = SIDEBAR_SHEET
      return () => {
        const el = document.getElementById(STYLE_ID)
        if (el) el.remove()
      }
    }
    const style = document.createElement('style')
    style.id = STYLE_ID
    style.textContent = SIDEBAR_SHEET
    document.head.appendChild(style)
    return () => {
      style.remove()
    }
  }, 'omnimux-viewer: sidebar styles')
}
