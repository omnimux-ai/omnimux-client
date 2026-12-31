export const PROMPT_LIBRARY_STYLE_ID = 'omnimux-media-viewer-prompt-library';

export const PROMPT_LIBRARY_CSS = `
.omx-mv-toolbar[data-view-mode="inspiration"] .omx-mv-toolbar__right {
  min-width: 0;
}

.omx-mv-prompt-search {
  width: 210px;
  max-width: 100%;
}

.omx-media-viewer[data-layout-compact="true"] .omx-mv-toolbar[data-view-mode="inspiration"] {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: center;
  padding: 6px 10px 0;
  row-gap: 4px;
  column-gap: 8px;
}

.omx-media-viewer[data-layout-compact="true"] .omx-mv-toolbar[data-view-mode="inspiration"] .omx-mv-toolbar__center {
  order: 3;
  width: 100%;
  justify-content: flex-start;
  border-top: 1px solid var(--dsw-alias-border-l1);
}

.omx-media-viewer[data-layout-compact="true"] .omx-mv-toolbar[data-view-mode="inspiration"] .omx-mv-prompt-search {
  width: 132px;
}

.omx-pl-root {
  flex: 1;
  min-height: 0;
  min-width: 0;
  display: flex;
  flex-direction: column;
  background: var(--dsw-alias-bg-base);
  position: relative;
  overflow: hidden;
}

.omx-pl-filter-bar {
  flex-shrink: 0;
  padding: 10px 20px 8px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  border-bottom: 1px solid var(--dsw-alias-border-l1);
  background: var(--dsw-alias-bg-base);
  position: relative;
  z-index: 12;
}

.omx-pl-zone-scroll {
  display: flex;
  align-items: center;
  gap: 6px;
  overflow-x: auto;
  scrollbar-width: none;
  min-width: 0;
  flex: 1;
  padding: 1px 0;
}

.omx-pl-zone-scroll::-webkit-scrollbar {
  display: none;
}

.omx-pl-zone-pill {
  flex-shrink: 0;
  height: 28px !important;
  border-radius: 9999px !important;
  corner-shape: round !important;
  white-space: nowrap;
}

.omx-pl-zone-pill.is-active {
  background: var(--omnimux-accent-container, var(--dsw-alias-interactive-bg-active)) !important;
  color: var(--omnimux-accent-on-container, var(--dsw-alias-label-primary)) !important;
  border-color: transparent !important;
  font-weight: 600 !important;
}

.omx-pl-dropdowns {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}

.omx-pl-select {
  min-width: 88px;
}

.omx-media-viewer[data-layout-compact="true"] .omx-pl-filter-bar {
  padding: 8px 12px;
  flex-direction: column;
  align-items: stretch;
  gap: 8px;
}

.omx-media-viewer[data-layout-compact="true"] .omx-pl-dropdowns {
  justify-content: flex-start;
  flex-wrap: wrap;
}

.omx-pl-scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  overflow-x: hidden;
  padding: 16px 20px calc(var(--omnimux-mv-composer-reserve, 188px) + 18px);
  scrollbar-width: thin;
  scrollbar-color: var(--dsw-alias-border-l3) transparent;
}

.omx-media-viewer[data-layout-compact="true"] .omx-pl-scroll {
  padding: 12px 12px calc(var(--omnimux-mv-composer-reserve, 224px) + 16px);
}

.omx-pl-masonry {
  display: flex;
  align-items: flex-start;
  gap: 14px;
  width: 100%;
}

.omx-pl-col {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.omx-media-viewer[data-layout-compact="true"] .omx-pl-masonry {
  gap: 10px;
}

.omx-media-viewer[data-layout-compact="true"] .omx-pl-col {
  gap: 12px;
}

.omx-pl-card {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 7px;
  min-width: 0;
  width: 100%;
  cursor: pointer;
  border-radius: var(--dsw-radius-md, 12px);
  outline: none;
}

.omx-pl-card:focus-visible .omx-pl-card__media::after {
  box-shadow: inset 0 0 0 2px var(--omnimux-accent-ring, var(--dsw-alias-brand-primary));
}

.omx-pl-card__media {
  position: relative;
  width: 100%;
  aspect-ratio: var(--omx-pl-aspect-ratio, 4 / 5);
  overflow: hidden;
  border-radius: var(--dsw-radius-md, 12px);
  background: var(--dsw-alias-bg-module-platform);
  isolation: isolate;
}

.omx-pl-card__media::after {
  content: '';
  position: absolute;
  inset: 0;
  border-radius: var(--dsw-radius-md, 12px);
  box-shadow: inset 0 0 0 1px var(--dsw-alias-border-l2);
  pointer-events: none;
  z-index: 3;
  transition: box-shadow var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
}

.omx-pl-card:hover .omx-pl-card__media::after {
  box-shadow: inset 0 0 0 1px var(--dsw-alias-border-l3);
}

.omx-pl-card__img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
  object-position: center 22%;
  transition: transform 240ms var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),
              opacity var(--omnimux-motion-dur-base, 200ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
}

.omx-pl-card:hover .omx-pl-card__img {
  transform: scale(1.025);
}

.omx-pl-card__broken {
  width: 100%;
  height: 100%;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 6px;
  color: var(--dsw-alias-label-tertiary);
  font-size: 12px;
  padding: 12px;
  text-align: center;
  box-sizing: border-box;
}

.omx-pl-card__play {
  position: absolute;
  right: 8px;
  bottom: 8px;
  z-index: 2;
  width: 24px;
  height: 24px;
  border-radius: 50%;
  corner-shape: round;
  background: var(--dsw-alias-bg-mask-1);
  color: var(--dsw-alias-label-on-color, var(--dsw-alias-bg-base));
  display: inline-flex;
  align-items: center;
  justify-content: center;
  pointer-events: none;
  transition: opacity var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
}

.omx-pl-card__play svg {
  margin-left: 1.5px;
}

.omx-pl-card__quick-wrap {
  position: absolute;
  right: 8px;
  bottom: 8px;
  z-index: 4;
  opacity: 0;
  pointer-events: none;
  transform: translateY(4px);
  transition: opacity var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),
              transform var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
}

.omx-pl-card:hover .omx-pl-card__quick-wrap,
.omx-pl-card:focus-within .omx-pl-card__quick-wrap {
  opacity: 1;
  pointer-events: auto;
  transform: translateY(0);
}

.omx-pl-card:hover .omx-pl-card__play,
.omx-pl-card:focus-within .omx-pl-card__play {
  opacity: 0;
}

.omx-pl-card__meta {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 0 2px;
  min-width: 0;
}

.omx-pl-card__title {
  margin: 0;
  font-size: 13px;
  line-height: 18px;
  font-weight: 500;
  color: var(--dsw-alias-label-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.omx-pl-card__model {
  font-size: 12px;
  line-height: 16px;
  color: var(--dsw-alias-label-secondary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

@keyframes omx-pl-pulse {
  0% { opacity: 0.65; }
  50% { opacity: 0.38; }
  100% { opacity: 0.65; }
}

.omx-pl-skeleton {
  aspect-ratio: var(--omx-pl-aspect-ratio, 4 / 5);
  border-radius: var(--dsw-radius-md, 12px);
  background: var(--dsw-alias-bg-module-platform);
  animation: omx-pl-pulse 1.4s ease-in-out infinite;
}

.omx-pl-skeleton-line {
  height: 12px;
  border-radius: 6px;
  background: var(--dsw-alias-bg-module-platform);
  animation: omx-pl-pulse 1.4s ease-in-out infinite;
}

.omx-pl-skeleton-line--short {
  width: 44%;
  height: 10px;
}

.omx-pl-skeleton-line--long {
  width: 76%;
}

.omx-pl-skeleton-card {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.omx-pl-load-more {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  padding-top: 22px;
}

.omx-pl-load-more-error {
  margin: 0;
  font-size: 12px;
  line-height: 16px;
  color: var(--dsw-alias-state-error-primary);
}

.omx-pl-state {
  display: flex;
  align-items: center;
  justify-content: center;
  min-height: 300px;
  padding: 24px 16px;
}

.omx-mv-empty-state__actions {
  margin-top: 4px;
}

/* ---------- L2 Solid Split Preview Modal (no translucent backdrop blur) ---------- */
.omx-pl-modal-backdrop {
  position: fixed;
  inset: 0;
  z-index: 160;
  background: var(--dsw-alias-bg-mask-1);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
  box-sizing: border-box;
}

.omx-pl-modal-dialog {
  width: min(1040px, 100%);
  height: min(680px, calc(100vh - 48px));
  border-radius: var(--dsw-radius-lg, 16px);
  overflow: hidden;
  display: grid;
  grid-template-columns: minmax(0, 1.35fr) minmax(320px, 410px);
  background: var(--dsw-alias-bg-layer-2, var(--dsw-alias-bg-base));
  border: 1px solid var(--dsw-alias-border-l2);
  box-shadow: var(--dsw-elevation-panel);
  box-sizing: border-box;
}

.omx-pl-modal-media {
  position: relative;
  background: var(--dsw-alias-bg-module-platform);
  display: flex;
  align-items: center;
  justify-content: center;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  padding: 16px;
}

.omx-pl-modal-media img,
.omx-pl-modal-media video {
  max-width: 100%;
  max-height: 100%;
  border-radius: var(--dsw-radius-sm, 8px);
  object-fit: contain;
  display: block;
}

.omx-pl-modal-nav {
  position: absolute;
  top: 50%;
  transform: translateY(-50%);
  z-index: 4;
}

.omx-pl-modal-nav--prev {
  left: 12px;
}

.omx-pl-modal-nav--next {
  right: 12px;
}

.omx-pl-modal-index {
  position: absolute;
  left: 50%;
  bottom: 12px;
  transform: translateX(-50%);
  height: 24px;
  padding: 0 10px;
  border-radius: 9999px;
  corner-shape: round;
  background: var(--dsw-alias-bg-layer-2);
  border: 1px solid var(--dsw-alias-border-l2);
  color: var(--dsw-alias-label-primary);
  font-size: 12px;
  line-height: 22px;
  font-variant-numeric: tabular-nums;
  pointer-events: none;
}

.omx-pl-modal-info {
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  background: var(--dsw-alias-card-fill);
  border-left: 1px solid var(--dsw-alias-border-l1);
}

.omx-pl-modal-header {
  flex-shrink: 0;
  padding: 16px 16px 0 20px;
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
}

.omx-pl-modal-heading {
  min-width: 0;
}

.omx-pl-modal-model {
  font-size: 12px;
  line-height: 16px;
  font-weight: 500;
  color: var(--dsw-alias-label-secondary);
}

.omx-pl-modal-title {
  margin: 4px 0 0;
  font-size: 18px;
  line-height: 24px;
  font-weight: 600;
  letter-spacing: -0.015em;
  color: var(--dsw-alias-label-primary);
  text-wrap: balance;
  word-break: break-word;
}

.omx-pl-modal-scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 12px 20px 18px;
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.omx-pl-modal-desc {
  margin: 0;
  font-size: 13px;
  line-height: 20px;
  color: var(--dsw-alias-label-secondary);
  text-wrap: pretty;
}

.omx-pl-modal-prompt-label {
  margin: 0 0 6px;
  font-size: 12px;
  font-weight: 600;
  color: var(--dsw-alias-label-secondary);
}

.omx-pl-modal-prompt {
  margin: 0;
  padding: 12px 14px;
  border-radius: var(--dsw-radius-md, 12px);
  background: var(--dsw-alias-bg-module-platform);
  color: var(--dsw-alias-label-primary);
  font-family: inherit;
  font-size: 13px;
  line-height: 21px;
  white-space: pre-wrap;
  word-break: break-word;
}

.omx-pl-modal-actions {
  flex-shrink: 0;
  padding: 14px 20px;
  border-top: 1px solid var(--dsw-alias-border-l1);
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  background: var(--dsw-alias-card-fill);
}

.omx-pl-modal-source {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  margin-left: auto;
  font-size: 12px;
  color: var(--dsw-alias-label-secondary);
  text-decoration: none;
}

.omx-pl-modal-source:hover {
  color: var(--dsw-alias-label-primary);
}

@media (max-width: 760px) {
  .omx-pl-modal-backdrop {
    padding: 12px;
  }

  .omx-pl-modal-dialog {
    display: flex;
    flex-direction: column;
    height: calc(100vh - 24px);
  }

  .omx-pl-modal-media {
    flex: 0 0 42%;
    padding: 10px;
  }

  .omx-pl-modal-info {
    flex: 1;
    border-left: 0;
    border-top: 1px solid var(--dsw-alias-border-l1);
  }
}

@media (prefers-reduced-motion: reduce) {
  .omx-pl-skeleton,
  .omx-pl-skeleton-line,
  .omx-pl-card__img,
  .omx-pl-card__quick-wrap,
  .omx-pl-card__play,
  .omx-pl-card__media::after {
    animation: none;
    transition: none;
  }
}
`;

export function injectPromptLibraryStyles() {
  if (typeof document === 'undefined') return;
  if (document.getElementById(PROMPT_LIBRARY_STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = PROMPT_LIBRARY_STYLE_ID;
  style.textContent = PROMPT_LIBRARY_CSS;
  document.head.appendChild(style);
}
