export const HIGHLIGHTS_LINEAGE_STYLE_ID = 'omnimux-media-viewer-highlights-lineage';

export const HIGHLIGHTS_LINEAGE_CSS = `
.omx-mv-toolbar__left {
  grid-column: 1;
  justify-self: start;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 6px;
}

.omx-media-viewer[data-layout-compact="true"] .omx-mv-toolbar {
  height: auto;
  min-height: 44px;
  padding: 6px 10px;
  gap: 6px;
}

.omx-mv-body-layout {
  display: flex;
  flex: 1;
  min-height: 0;
  min-width: 0;
  width: 100%;
  height: 100%;
  position: relative;
}

.omx-mv-body-main {
  flex: 1;
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
  position: relative;
}

.omx-mv-btn--active {
  background: var(--dsw-alias-interactive-bg-active);
  border-color: var(--dsw-alias-brand-primary);
  color: var(--dsw-alias-brand-primary);
}

/* ---------- Floating locate error notice (only shown when locate fails) ---------- */
.omx-mv-floating-error {
  position: absolute;
  top: 52px;
  left: 50%;
  transform: translateX(-50%);
  z-index: 45;
  padding: 6px 12px;
  border-radius: var(--dsw-radius-sm, 6px);
  background: var(--dsw-alias-bg-layer-2);
  border: 1px solid var(--dsw-alias-state-error-primary);
  color: var(--dsw-alias-label-primary);
  font-size: 12px;
  line-height: 18px;
  pointer-events: none;
  max-width: min(360px, 90%);
  text-align: center;
}

/* ---------- Highlights Gallery View ---------- */
.omx-mv-gallery {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  background: var(--dsw-alias-bg-base);
}

.omx-mv-gallery__header {
  padding: 10px 16px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
  border-bottom: 1px solid var(--dsw-alias-border-l1);
}

.omx-mv-gallery__grid {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 14px 16px 24px;
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(172px, 1fr));
  gap: 14px 12px;
  align-content: start;
}

.omx-media-viewer[data-layout-compact="true"] .omx-mv-gallery__grid {
  grid-template-columns: repeat(auto-fill, minmax(148px, 1fr));
  padding: 12px;
}

.omx-mv-gallery-card {
  display: flex;
  flex-direction: column;
  gap: 6px;
  cursor: pointer;
  min-width: 0;
}

.omx-mv-gallery-card__stage {
  position: relative;
  width: 100%;
  aspect-ratio: 16 / 10;
  border-radius: 10px;
  background: var(--dsw-alias-bg-module-platform, var(--dsw-alias-bg-layer-2));
  box-shadow: inset 0 0 0 1px var(--dsw-alias-border-l1);
  padding: 6px;
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
  box-sizing: border-box;
}

.omx-mv-gallery-card:hover .omx-mv-gallery-card__stage {
  box-shadow: inset 0 0 0 1px var(--dsw-alias-border-l3);
}

.omx-mv-gallery-card.is-selected .omx-mv-gallery-card__stage {
  box-shadow: inset 0 0 0 2px var(--dsw-alias-brand-primary);
}

.omx-mv-gallery-card__stage > img,
.omx-mv-gallery-card__stage > video {
  max-width: 100%;
  max-height: 100%;
  width: auto;
  height: auto;
  object-fit: contain;
  border-radius: var(--dsw-radius-sm, 6px);
  display: block;
}

.omx-mv-gallery-card__status {
  font-size: 11px;
  color: var(--dsw-alias-label-secondary);
  text-align: center;
}

.omx-mv-gallery-card__badge {
  position: absolute;
  top: 6px;
  left: 6px;
  height: 18px;
  padding: 0 6px;
  border-radius: 5px;
  background: var(--dsw-alias-bg-layer-1);
  border: 1px solid var(--dsw-alias-border-l2);
  color: var(--dsw-alias-label-primary);
  font-size: 10px;
  font-weight: 500;
  display: inline-flex;
  align-items: center;
  pointer-events: none;
}

.omx-mv-gallery-card__title {
  font-size: 12px;
  font-weight: 500;
  line-height: 16px;
  color: var(--dsw-alias-label-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.omx-mv-gallery-card__model {
  font-size: 11px;
  line-height: 15px;
  color: var(--dsw-alias-label-secondary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.omx-mv-gallery-card__actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: nowrap;
}

.omx-mv-mini-btn {
  height: 24px;
  padding: 0 8px;
  border-radius: var(--dsw-radius-sm, 6px);
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-primary);
  font-size: 11px;
  font-weight: 500;
  white-space: nowrap;
  flex-shrink: 0;
  cursor: pointer;
}

.omx-mv-mini-btn:hover:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-hover);
  border-color: var(--dsw-alias-border-l3);
}

.omx-mv-mini-btn:disabled {
  opacity: 0.48;
  cursor: not-allowed;
}

/* ---------- Lineage Drawer (Solid Opaque Surface) ---------- */
.omx-mv-lineage-drawer {
  width: 300px;
  flex-shrink: 0;
  background: var(--dsw-alias-bg-layer-1);
  border-left: 1px solid var(--dsw-alias-border-l2);
  display: flex;
  flex-direction: column;
  min-height: 0;
  z-index: 30;
  box-sizing: border-box;
}

.omx-media-viewer[data-layout-compact="true"] .omx-mv-lineage-drawer {
  position: absolute;
  top: 0;
  right: 0;
  bottom: 0;
  width: min(320px, 92%);
  z-index: 40;
  box-shadow: -8px 0 24px var(--dsw-alias-bg-mask-1);
}

@media (max-width: 720px) {
  .omx-mv-lineage-drawer {
    position: absolute;
    top: 0;
    right: 0;
    bottom: 0;
    width: min(320px, 92%);
    z-index: 40;
    box-shadow: -8px 0 24px var(--dsw-alias-bg-mask-1);
  }
}

.omx-mv-lineage-drawer__header {
  height: 44px;
  padding: 0 14px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  border-bottom: 1px solid var(--dsw-alias-border-l1);
  font-size: 13px;
  font-weight: 600;
  color: var(--dsw-alias-label-primary);
  flex-shrink: 0;
}

.omx-mv-lineage-drawer__body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  overflow-x: hidden;
  padding: 14px;
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.omx-mv-lineage-preview {
  width: 100%;
  aspect-ratio: 16 / 10;
  border-radius: var(--dsw-radius-md, 12px);
  background: var(--dsw-alias-bg-module-platform, var(--dsw-alias-bg-layer-2));
  border: 1px solid var(--dsw-alias-border-l1);
  padding: 6px;
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
  box-sizing: border-box;
}

.omx-mv-lineage-preview > img,
.omx-mv-lineage-preview > video {
  max-width: 100%;
  max-height: 100%;
  width: auto;
  height: auto;
  object-fit: contain;
  border-radius: var(--dsw-radius-sm, 6px);
  display: block;
}

.omx-mv-lineage-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.omx-mv-lineage-section__title {
  font-size: 11px;
  font-weight: 600;
  color: var(--dsw-alias-label-secondary);
  margin-bottom: 6px;
}

.omx-mv-param-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.omx-mv-chip {
  font-size: 11px;
  line-height: 16px;
  padding: 2px 8px;
  border-radius: var(--dsw-radius-sm, 6px);
  background: var(--dsw-alias-bg-layer-2);
  border: 1px solid var(--dsw-alias-border-l1);
  color: var(--dsw-alias-label-primary);
  font-variant-numeric: tabular-nums;
}

.omx-mv-lineage-prompt {
  box-sizing: border-box;
  width: 100%;
  max-width: 100%;
  padding: 10px 12px;
  border-radius: var(--dsw-radius-sm, 6px);
  background: var(--dsw-alias-bg-layer-2);
  border: 1px solid var(--dsw-alias-border-l1);
  font-size: 12px;
  line-height: 1.55;
  color: var(--dsw-alias-label-primary);
  white-space: pre-wrap;
  word-break: break-word;
  overflow-wrap: anywhere;
}

.omx-mv-lineage-prompt.is-empty {
  color: var(--dsw-alias-label-tertiary);
}

.omx-mv-ref-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
}

.omx-mv-ref-card {
  border-radius: var(--dsw-radius-sm, 6px);
  background: var(--dsw-alias-bg-layer-2);
  border: 1px solid var(--dsw-alias-border-l1);
  padding: 6px;
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}

.omx-mv-ref-card__thumb {
  width: 100%;
  aspect-ratio: 16 / 10;
  border-radius: var(--dsw-radius-sm, 6px);
  background: var(--dsw-alias-bg-module-platform, var(--dsw-alias-bg-layer-3));
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
}

.omx-mv-ref-card__thumb > img {
  max-width: 100%;
  max-height: 100%;
  width: auto;
  height: auto;
  object-fit: contain;
  display: block;
}

.omx-mv-ref-card__placeholder {
  font-size: 10px;
  color: var(--dsw-alias-label-tertiary);
}

.omx-mv-ref-card__label {
  font-size: 11px;
  color: var(--dsw-alias-label-secondary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
`;

/**
 * Inject Highlights gallery and Lineage drawer stylesheet once per document.
 * @param {Document} [doc]
 */
export function injectHighlightsLineageStyles(doc = typeof document !== 'undefined' ? document : undefined) {
  if (!doc) return;
  if (doc.getElementById(HIGHLIGHTS_LINEAGE_STYLE_ID)) return;
  const tag = doc.createElement('style');
  tag.id = HIGHLIGHTS_LINEAGE_STYLE_ID;
  tag.textContent = HIGHLIGHTS_LINEAGE_CSS;
  doc.head.appendChild(tag);
}
