/**
 * Styles for the Flow-alignment surface (cost estimate line).
 *
 * The right-side generation history rail was removed: the left thumbnail rail
 * already covers history navigation, so the viewer only keeps the composer cost
 * line here. Kept in the viewer plugin rather than the hub's shared
 * media-viewer sheet because the selector is owned by this plugin's tab UI.
 */

export const FLOW_ALIGNMENT_STYLE_ID = 'omnimux-media-viewer-flow-alignment';

export const FLOW_ALIGNMENT_CSS = `
/* ---------- cost estimate in the composer ---------- */
.omx-mv-cost {
  display: inline-flex;
  align-items: center;
  font-size: 11px;
  line-height: 16px;
  color: var(--dsw-alias-label-secondary);
  white-space: nowrap;
}

.omx-media-viewer[data-layout-compact="true"] .omx-mv-cost {
  display: none;
}

.omx-ref-picker-retry-btn {
  margin-left: 8px;
  padding: 4px 10px;
  border-radius: 6px;
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-primary);
  font-size: 12px;
  cursor: pointer;
}
.omx-ref-picker-retry-btn:hover {
  background: var(--dsw-alias-interactive-bg-hover);
}

.omx-mv-thumbnails-rail__fallback {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 100%;
  height: 100%;
  padding: 4px;
  text-align: center;
  font-size: 10px;
  line-height: 1.2;
  color: var(--dsw-alias-label-tertiary, var(--dsw-alias-label-secondary));
  background: var(--dsw-alias-bg-layer-2);
}
`;

/**
 * Inject the stylesheet once per document.
 * @param {Document} [doc]
 */
export function injectFlowAlignmentStyles(doc = typeof document !== 'undefined' ? document : undefined) {
  if (!doc) return;
  if (doc.getElementById(FLOW_ALIGNMENT_STYLE_ID)) return;
  const tag = doc.createElement('style');
  tag.id = FLOW_ALIGNMENT_STYLE_ID;
  tag.textContent = FLOW_ALIGNMENT_CSS;
  doc.head.appendChild(tag);
}
