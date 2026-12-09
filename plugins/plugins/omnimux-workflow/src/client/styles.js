export const STYLES_ID = 'omnimux-workflow-styles'

export const WORKFLOW_CSS = `
:root {
  --omnimux-motion-ease-out: cubic-bezier(0.16, 1, 0.3, 1);
  --omnimux-motion-ease-spatial: cubic-bezier(0.32, 0.72, 0, 1);
  --omnimux-motion-ease-exit: cubic-bezier(0.32, 0, 0.67, 0);
  --omnimux-motion-ease-linear: linear;
  --omnimux-motion-dur-press: 90ms;
  --omnimux-motion-dur-fast: 140ms;
  --omnimux-motion-dur-base: 200ms;
  --omnimux-motion-dur-sheet: 260ms;
  --omnimux-motion-press-scale: 0.96;
  --omnimux-motion-press-scale-subtle: 0.985;
}
@media (prefers-reduced-motion: reduce) {
  :root {
    --omnimux-motion-dur-press: 0ms;
    --omnimux-motion-dur-fast: 0ms;
    --omnimux-motion-dur-base: 0ms;
    --omnimux-motion-dur-sheet: 0ms;
    --omnimux-motion-press-scale: 1;
    --omnimux-motion-press-scale-subtle: 1;
  }
}
.omx-stage-scroll {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  overflow-x: hidden;
}
.omx-stage-sticky {
  position: sticky;
  top: 0;
  z-index: 20;
  background: var(--dsw-alias-bg-base, var(--dsw-bg, #111215));
}
.omnimux-workflow-stage,
.omnimux-workflow-library-page {
  position: relative;
  box-sizing: border-box;
  width: 100%;
  max-width: 100%;
  height: 100%;
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-primary, inherit);
  pointer-events: auto;
}
.omnimux-workflow-stage {
  overflow: hidden;
}
.omnimux-workflow-library-page {
  container-type: inline-size;
  container-name: workflow-library;
}
.omnimux-workflow-library-page .dshUk-PageHeader-pageHeader,
.omnimux-workflow-library-page .dshUk-PageHeader-heading,
.omnimux-workflow-library-page .dshUk-PageHeader-controls {
  min-width: 0;
  max-width: 100%;
}
.omnimux-workflow-stage[data-visible="false"],
.omnimux-workflow-library-page[data-visible="false"] {
  display: none !important;
  pointer-events: none;
}
.omnimux-workflow-count-badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 20px;
  min-width: 20px;
  padding: 0 6px;
  border-radius: 999px;
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  font-weight: 500;
  line-height: 16px;
  font-variant-numeric: tabular-nums;
}
.omnimux-workflow-action-row,
.omnimux-workflow-library-action-row {
  flex: none;
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
  padding: 8px 20px 12px;
  box-sizing: border-box;
  width: 100%;
  max-width: 100%;
  min-width: 0;
}
.dshUk-PageHeader-controls .omnimux-workflow-library-action-row {
  width: auto;
  padding: 0;
}
.omnimux-workflow-library-filter {
  flex: none;
  box-sizing: border-box;
  width: 100%;
  max-width: 100%;
  min-width: 0;
  padding: 2px 20px 10px;
  border-bottom: 1px solid var(--dsw-alias-border-l1);
}
.omnimux-workflow-library-filter .dshUk-Toolbar-left {
  flex: 1 1 auto;
  min-width: 0;
}
.omnimux-workflow-library-filter .dshUk-Toolbar-right {
  flex: 0 1 auto;
  min-width: 0;
  gap: 8px;
}
.omnimux-workflow-library-filter .dshUk-SearchField-root,
.omnimux-workflow-library-filter .dshUk-SearchField-stretch {
  flex: 0 1 200px;
  width: 200px;
  max-width: 220px;
  min-width: 120px;
}
.omnimux-workflow-filter-tools {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  flex: 0 0 auto;
}
.omnimux-workflow-library-filter [role="tab"] {
  flex-shrink: 0;
  white-space: nowrap;
}
@container workflow-library (max-width: 720px) {
  .omnimux-workflow-library-page .omnimux-workflow-library-filter,
  .omnimux-workflow-library-filter.dshUk-Toolbar-bar,
  .omnimux-workflow-library-filter[class*="Toolbar-bar"],
  .omnimux-workflow-library-filter [class*="Toolbar-bar"] {
    height: auto;
    max-height: none;
    flex-wrap: wrap;
    row-gap: 8px;
    padding-top: 6px;
    padding-bottom: 6px;
    overflow: visible;
  }
  .omnimux-workflow-library-page .omnimux-workflow-library-filter [class*="Toolbar-left"] {
    flex: 1 1 100%;
    width: 100%;
    overflow-x: visible;
  }
  .omnimux-workflow-library-page .omnimux-workflow-library-filter [class*="Toolbar-right"],
  .omnimux-workflow-library-filter [class*="Toolbar-right"],
  .omnimux-workflow-library-filter .dshUk-Toolbar-right {
    width: 100%;
    flex: 1 1 100%;
    flex-wrap: wrap;
    margin-left: 0;
    justify-content: space-between;
  }
  .omnimux-workflow-library-filter .dshUk-SearchField-root,
  .omnimux-workflow-library-filter .dshUk-SearchField-stretch,
  .omnimux-workflow-library-filter [class*="SearchField-root"] {
    flex: 1 1 140px;
    width: auto;
    max-width: none;
  }
}
.omnimux-workflow-stage-toolbar {
  flex: none;
  padding: 0 20px 12px;
  height: 44px;
  box-sizing: border-box;
  width: 100%;
  max-width: 100%;
  min-width: 0;
}
.omnimux-workflow-tools-cluster {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  flex-wrap: wrap;
}
.omnimux-workflow-search-wrap {
  width: min(260px, 100%);
  max-width: 100%;
  min-width: 0;
}
.omnimux-workflow-chip {
  font-size: 13px;
  font-weight: 500;
  line-height: 20px;
  padding: 4px 12px;
  border-radius: 8px;
  background: var(--dsw-alias-interactive-bg-active);
  flex-shrink: 0;
}
.omnimux-workflow-muted {
  font-size: 12px;
  color: var(--dsw-alias-label-secondary);
  flex-shrink: 0;
  white-space: nowrap;
}
.omnimux-workflow-error,
.omnimux-workflow-library-error {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin: 0;
  padding: 8px 20px;
  font-size: 12px;
  color: var(--dsw-alias-state-error-primary, var(--dsw-alias-label-error));
  box-sizing: border-box;
  width: 100%;
  max-width: 100%;
}
.omnimux-workflow-body {
  flex: 1 1 auto;
  min-height: 0;
  min-width: 0;
  overflow: auto;
  padding: 16px 20px 20px;
  box-sizing: border-box;
  width: 100%;
  max-width: 100%;
}
.omnimux-workflow-library-body {
  flex: 1 0 auto;
  min-height: 0;
  min-width: 0;
  padding: 16px 20px 28px;
  box-sizing: border-box;
  width: 100%;
  max-width: 100%;
}
.omnimux-workflow-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(224px, 100%), 1fr));
  gap: 16px;
  width: 100%;
  max-width: 100%;
  box-sizing: border-box;
}
.omnimux-folder-skeleton {
  position: relative;
  aspect-ratio: 516 / 378;
  border-radius: 9% / 12.3%;
  background: var(--dsw-alias-bg-layer-1);
  border: 1px solid var(--dsw-alias-border-l1);
  padding: 14px;
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  justify-content: flex-end;
  gap: 6px;
}
.omnimux-skeleton-block {
  background: var(--dsw-alias-bg-skeleton);
  animation: omnimux-skeleton-pulse 1.4s ease-in-out infinite;
}
.omnimux-skeleton-line {
  height: 12px;
  border-radius: 4px;
  background: var(--dsw-alias-bg-skeleton);
  animation: omnimux-skeleton-pulse 1.4s ease-in-out infinite;
}
.omnimux-skeleton-line--title { width: 64%; height: 14px; }
.omnimux-skeleton-line--meta { width: 44%; height: 10px; }
.omnimux-skeleton-line--short { width: 30%; height: 10px; }
@keyframes omnimux-skeleton-pulse {
  0%, 100% { opacity: 0.5; }
  50% { opacity: 1; }
}
@media (prefers-reduced-motion: reduce) {
  .omnimux-skeleton-block,
  .omnimux-skeleton-line { animation: none; }
}
.omnimux-prompt-footer {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  width: 100%;
}
.omnimux-prompt-form {
  margin: 8px 0;
}
.omnimux-prompt-input {
  width: 100%;
  height: 32px;
  box-sizing: border-box;
  padding: 0 10px;
  border-radius: 8px;
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-primary);
  font-size: 13px;
  outline: none;
}
.omnimux-prompt-input:focus-visible {
  border-color: var(--dsw-alias-brand-primary);
}
.omnimux-workflow-empty,
.omnimux-workflow-library-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
  box-sizing: border-box;
  width: 100%;
  max-width: 100%;
  height: 100%;
  min-height: 200px;
  padding: 24px 16px;
  color: var(--dsw-alias-label-secondary);
  font-size: 13px;
  text-align: center;
  border: 1px dashed var(--dsw-alias-border-l4, var(--dsw-alias-border));
  border-radius: 12px;
}
.omnimux-workflow-empty p,
.omnimux-workflow-library-empty-title,
.omnimux-workflow-library-empty-sub { margin: 0; }
.omnimux-workflow-library-empty-title {
  font-size: 14px;
  font-weight: 600;
  line-height: 20px;
  color: var(--dsw-alias-label-primary, inherit);
}
.omnimux-workflow-library-empty-sub {
  font-size: 13px;
  line-height: 18px;
  color: var(--dsw-alias-label-secondary);
}
.omnimux-workflow-card {
  border: 1px solid var(--dsw-alias-border-l2, var(--dsw-alias-border));
  border-radius: 12px;
  padding: 14px;
  cursor: pointer;
  background: var(--dsw-alias-bg-base, var(--dsw-bg));
  min-height: 96px;
  min-width: 0;
  max-width: 100%;
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  gap: 8px;
  text-align: left;
}
.omnimux-workflow-card:hover {
  border-color: var(--dsw-alias-border-l4, var(--dsw-alias-border));
}
.omnimux-workflow-card:focus-visible {
  outline: 2px solid var(--dsw-alias-label-primary);
  outline-offset: 2px;
}
.omnimux-workflow-card-main,
.omnimux-workflow-card-head {
  flex: 1;
  min-width: 0;
}
.omnimux-workflow-card-title {
  font-size: 14px;
  font-weight: 600;
  line-height: 20px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.omnimux-workflow-card-meta {
  font-size: 12px;
  line-height: 18px;
  color: var(--dsw-alias-label-secondary);
  margin-top: 4px;
}
.omnimux-workflow-card-desc {
  font-size: 12px;
  line-height: 18px;
  color: var(--dsw-alias-label-secondary);
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.omnimux-workflow-card-actions {
  display: flex;
  gap: 6px;
  justify-content: flex-end;
  align-items: center;
  opacity: 0;
  pointer-events: none;
  transition: opacity 0.12s ease;
}
.omnimux-workflow-card:hover .omnimux-workflow-card-actions,
.omnimux-workflow-card:focus-within .omnimux-workflow-card-actions {
  opacity: 1;
  pointer-events: auto;
}
.omnimux-workflow-app-card .omnimux-workflow-app-card-more {
  color: var(--dsw-alias-label-secondary);
  opacity: 0;
  transition:
    opacity var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),
    background-color var(--omnimux-motion-dur-press, 90ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),
    color var(--omnimux-motion-dur-press, 90ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
}
.omnimux-workflow-app-card:hover .omnimux-workflow-app-card-more,
.omnimux-workflow-app-card:focus-within .omnimux-workflow-app-card-more,
.omnimux-workflow-app-card[data-menu-open="true"] .omnimux-workflow-app-card-more,
.omnimux-workflow-app-card .omnimux-workflow-app-card-more[aria-expanded="true"] {
  opacity: 1;
}
.omnimux-workflow-app-card .omnimux-workflow-app-card-more:hover:not(:disabled):not([aria-disabled="true"]),
.omnimux-workflow-app-card .omnimux-workflow-app-card-more[aria-expanded="true"] {
  color: var(--dsw-alias-label-primary);
  background: var(--dsw-alias-interactive-bg-hover);
}
.omnimux-workflow-app-card .omnimux-workflow-app-card-more:active:not(:disabled):not([aria-disabled="true"]) {
  color: var(--dsw-alias-label-primary);
  background: var(--dsw-alias-interactive-bg-active);
}
@media (hover: none) {
  .omnimux-workflow-app-card .omnimux-workflow-app-card-more {
    opacity: 1;
  }
}
@container workflow-library (max-width: 580px) {
  .omnimux-workflow-library-page .omnimux-workflow-action-row,
  .omnimux-workflow-library-page .omnimux-workflow-library-action-row,
  .omnimux-workflow-library-page .omnimux-workflow-library-filter,
  .omnimux-workflow-library-page .omnimux-workflow-body,
  .omnimux-workflow-library-page .omnimux-workflow-library-body {
    padding-left: 12px;
    padding-right: 12px;
  }
  .omnimux-workflow-library-page .dshUk-PageHeader-controls .omnimux-workflow-library-action-row {
    padding-left: 0;
    padding-right: 0;
  }
  .omnimux-workflow-library-page .omnimux-workflow-library-filter {
    flex-wrap: wrap;
    height: auto;
    max-height: none;
    gap: 8px;
  }
  .omnimux-workflow-library-page .omnimux-workflow-grid {
    grid-template-columns: repeat(auto-fill, minmax(min(180px, 100%), 1fr));
    gap: 12px;
  }
}
.omnimux-workflow-form {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.omnimux-workflow-form-error {
  margin: 0;
  font-size: 12px;
  color: var(--dsw-alias-state-error-primary, var(--dsw-alias-label-error));
}
.omnimux-project-create-fields {
  container-type: inline-size;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 12px;
  background: var(--dsw-alias-interactive-bg-hover);
}
.omnimux-project-create-fields .omnimux-new-project-name {
  height: 48px;
  margin: -1px -1px 0;
  border-radius: 12px;
  background: var(--dsw-alias-bg-layer-2);
}
.omnimux-project-create-fields .omnimux-new-project-name:focus-within {
  box-shadow: inset 0 0 0 1px var(--dsw-alias-brand-primary);
}
.omnimux-project-create-fields .omnimux-new-project-name input {
  padding-inline: 12px;
  font-size: 16px;
  font-weight: 500;
  color: var(--dsw-alias-label-primary);
}
.omnimux-project-create-location {
  display: flex;
  align-items: center;
  min-height: 48px;
  padding: 5px 6px 5px 12px;
  gap: 6px;
}
.omnimux-project-create-location-icon {
  display: inline-flex;
  flex: none;
  align-items: center;
  justify-content: center;
  color: inherit;
}
.omnimux-project-create-location > .omnimux-project-create-location-icon,
.omnimux-project-create-location-label {
  color: var(--dsw-alias-label-secondary);
}
.omnimux-project-create-destination {
  display: flex;
  align-items: baseline;
  flex: 1;
  min-width: 0;
  gap: 8px;
  font-size: 13px;
  line-height: 18px;
}
.omnimux-project-create-location-label {
  flex: none;
}
.omnimux-project-create-path {
  display: block;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--dsw-alias-label-primary);
}
.omnimux-project-create-location .omnimux-project-create-change {
  color: var(--dsw-alias-link);
  font-weight: 600;
}
.omnimux-project-create-status {
  display: flex;
  align-items: center;
  gap: 8px;
  box-sizing: border-box;
  min-height: 52px;
  margin: 0;
  padding: 8px 12px;
  border-radius: 10px;
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-secondary);
  font-size: 13px;
  line-height: 18px;
  overflow-wrap: anywhere;
}
.omnimux-project-create-status[data-error] {
  color: var(--dsw-alias-state-error-primary);
}
.omnimux-project-create .omnimux-workflow-dialog-footer button {
  min-width: 68px;
}
@container (max-width: 340px) {
  .omnimux-project-create-location {
    min-height: 56px;
    padding-inline-start: 8px;
  }
  .omnimux-project-create-destination {
    display: block;
  }
  .omnimux-project-create-location-label {
    font-size: 11px;
    line-height: 16px;
  }
}
.omnimux-workflow-dialog-footer {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  width: 100%;
}
.omnimux-new-project-name {
  display: flex;
  align-items: stretch;
  height: 40px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 10px;
  background: var(--dsw-alias-bg-layer-1);
  overflow: hidden;
  transition: border-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)), box-shadow var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
}
.omnimux-new-project-name:focus-within {
  border-color: var(--dsw-alias-brand-primary);
  box-shadow: 0 0 0 2px var(--dsw-alias-state-business-tertiary);
}
.omnimux-new-project-name label {
  display: flex;
  flex: 1;
  min-width: 0;
  height: 100%;
  margin: 0;
}
.omnimux-new-project-name label > span {
  flex: 1;
  display: flex;
  align-items: stretch;
  min-width: 0;
  height: 100%;
  border: none !important;
  background: transparent !important;
  box-shadow: none !important;
  padding: 0 !important;
}
.omnimux-new-project-name-prefix {
  width: 40px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: var(--dsw-alias-label-secondary);
  border-right: 1px solid var(--dsw-alias-border-l1);
  flex: none;
}
.omnimux-new-project-name .omnimux-new-project-name-field,
.omnimux-new-project-name input {
  flex: 1;
  min-width: 0;
  height: 100%;
  border: none !important;
  box-shadow: none !important;
  background: transparent !important;
  border-radius: 0 !important;
}
.omnimux-new-project-source-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  min-height: 20px;
  gap: 8px;
}
.omnimux-new-project-source-label {
  font-size: 13px;
  font-weight: 500;
  color: var(--dsw-alias-label-secondary);
}
.omnimux-new-project-device {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--dsw-alias-label-tertiary);
}
.omnimux-new-project-drop {
  appearance: none;
  width: 100%;
  height: 36px !important;
  min-height: 36px;
  padding: 0 12px !important;
  border: 1px dashed var(--dsw-alias-border-l2) !important;
  border-radius: 8px !important;
  background: transparent !important;
  color: var(--dsw-alias-label-secondary) !important;
  display: flex !important;
  flex-direction: row;
  align-items: center;
  justify-content: flex-start;
  gap: 8px;
  box-sizing: border-box;
  cursor: pointer;
  font-size: 13px;
  font-family: inherit;
}
.omnimux-new-project-drop:hover:not(:disabled) {
  border-color: var(--dsw-alias-border-hover) !important;
  background: var(--dsw-alias-interactive-bg-hover) !important;
  color: var(--dsw-alias-label-primary) !important;
}
.omnimux-new-project-drop:disabled {
  opacity: 0.4;
  cursor: default !important;
}
.omnimux-new-project-drop:focus-visible {
  outline: 2px solid var(--dsw-alias-brand-primary);
  outline-offset: 2px;
}
.omnimux-new-project-drop-title {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 13px;
  font-weight: 500;
}
.omnimux-new-project-add-pill {
  height: 24px;
  padding: 0 8px;
  border-radius: 6px;
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-primary);
  font-size: 12px;
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.omnimux-new-project-picked {
  display: flex;
  align-items: center;
  height: 36px;
  padding: 0 6px 0 12px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 8px;
  background: var(--dsw-alias-bg-layer-1);
  gap: 8px;
}
.omnimux-new-project-picked-icon {
  color: var(--dsw-alias-label-secondary);
  display: inline-flex;
  flex: none;
}
.omnimux-new-project-picked-name {
  flex: 1;
  min-width: 0;
  font-size: 13px;
  color: var(--dsw-alias-label-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.omnimux-new-project-picked-actions {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  margin-left: auto;
}
.omnimux-new-project-change-btn {
  border: none;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  padding: 0 8px;
  height: 24px;
  border-radius: 6px;
  cursor: pointer;
}
.omnimux-new-project-change-btn:hover:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-primary);
}
.omnimux-new-project-change-btn:disabled {
  opacity: 0.4;
  cursor: default;
}
.omnimux-new-project-browse {
  display: flex;
  flex-direction: column;
  min-height: 220px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 12px;
  overflow: hidden;
  background: var(--dsw-alias-bg-layer-1);
}
.omnimux-new-project-browse-bar {
  display: flex;
  align-items: center;
  gap: 8px;
  height: 40px;
  padding: 0 6px 0 4px;
  border-bottom: 1px solid var(--dsw-alias-border-l1);
}
.omnimux-new-project-browse-path {
  flex: 1;
  min-width: 0;
  font-size: 12px;
  color: var(--dsw-alias-label-tertiary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.omnimux-new-project-browse-list {
  flex: 1;
  max-height: 220px;
  overflow: auto;
  padding: 6px;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.omnimux-new-project-folder-row {
  width: 100% !important;
  height: 36px !important;
  justify-content: flex-start !important;
  gap: 8px !important;
  padding: 0 8px !important;
  border: none !important;
  background: transparent !important;
  color: var(--dsw-alias-label-primary) !important;
  border-radius: 8px !important;
}
.omnimux-new-project-folder-row:hover:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-hover) !important;
}
.omnimux-new-project-folder-row:disabled {
  opacity: 0.4;
  cursor: default !important;
}
.omnimux-new-project-folder-row:focus-visible {
  outline: 2px solid var(--dsw-alias-brand-primary);
  outline-offset: 1px;
}
.omnimux-new-project-browse-empty {
  margin: 0;
  padding: 16px 8px;
  font-size: 12px;
  color: var(--dsw-alias-label-tertiary);
  text-align: center;
}
.omnimux-new-project-browse-actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  padding: 8px 10px;
  border-top: 1px solid var(--dsw-alias-border-l1);
}
.omnimux-workflow-canvas-host {
  position: absolute;
  inset: 0;
  overflow: hidden;
}
.omnimux-workflow-canvas-root {
  width: 100%;
  height: 100%;
}
.omnimux-workflow-canvas-status {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
  font-size: 13px;
  color: var(--dsw-alias-label-secondary);
}
/* 加载态：单一细弧 + 一行说明。不得加底环、光晕或第二段动效。 */
.omnimux-workflow-canvas-loading {
  gap: 12px;
  animation: omnimux-workflow-canvas-loading-fade 280ms ease-out both;
}
.omnimux-workflow-canvas-loading-spinner {
  display: block;
  width: 32px;
  height: 32px;
  transform-origin: center;
  animation: omnimux-workflow-canvas-loading-spin 1.35s linear infinite;
}
.omnimux-workflow-canvas-loading-arc {
  fill: none;
  stroke: var(--dsw-alias-brand-purple, #cfc7ff);
}
.omnimux-workflow-canvas-loading-label {
  font-size: 13px;
  line-height: 1.4;
  letter-spacing: .05em;
  color: var(--dsw-alias-label-tertiary, #9aa0ae);
}
@keyframes omnimux-workflow-canvas-loading-spin {
  to { transform: rotate(360deg); }
}
@keyframes omnimux-workflow-canvas-loading-fade {
  from { opacity: 0; }
  to { opacity: 1; }
}
@media (prefers-reduced-motion: reduce) {
  .omnimux-workflow-canvas-loading {
    animation: none;
  }
  .omnimux-workflow-canvas-loading-spinner {
    animation: none;
  }
}
.omnimux-workflow-canvas-body {
  flex: 1;
  min-height: 0;
  position: relative;
}
.omnimux-workflow-canvas-tab {
  position: relative;
  display: flex;
  flex-direction: column;
  width: 100%;
  height: 100%;
  min-height: 0;
  overflow: hidden;
}
.omnimux-workflow-canvas-tab[data-visible="false"] {
  visibility: hidden;
}
.omnimux-workflow-clip-return {
  flex: none;
  padding: 8px 12px;
  color: var(--dsw-alias-label-primary);
  background: var(--dsw-specific-menu, var(--dsw-alias-bg-layer-1, var(--dsw-alias-bg-base, Canvas)));
  border-bottom: 1px solid var(--dsw-alias-border-l1);
  -webkit-app-region: no-drag;
}
.omnimux-workflow-clip-return-row,
.omnimux-workflow-clip-return-actions,
.omnimux-workflow-clip-return-outputs:not([hidden]) {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}
.omnimux-workflow-clip-return-title {
  flex: 1 1 180px;
  min-width: 0;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
  font-size: 13px;
  font-weight: 600;
}
.omnimux-workflow-clip-return-outputs:not([hidden]) {
  max-height: min(132px, 28vh);
  overflow-y: auto;
  padding: 6px 2px 2px;
  margin-top: 4px;
}
.omnimux-workflow-clip-return-output {
  max-width: 100%;
}
.omnimux-workflow-clip-return-output > span {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.omnimux-workflow-clip-return-name {
  overflow: hidden;
  text-overflow: ellipsis;
}
.omnimux-workflow-clip-return-type {
  flex: none;
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
}
.omnimux-workflow-clip-return-error {
  margin-top: 6px;
  color: var(--dsw-alias-label-danger);
  font-size: 12px;
}
.omnimux-workflow-canvas-unprojected {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  padding: 32px;
  text-align: center;
}
.omnimux-workflow-unprojected-title {
  font-size: 15px;
  font-weight: 600;
  color: var(--dsw-alias-label-primary);
  margin-bottom: 8px;
}
.omnimux-workflow-unprojected-sub {
  font-size: 13px;
  color: var(--dsw-alias-label-secondary);
  max-width: 380px;
  line-height: 1.5;
  margin-bottom: 20px;
}
/* OmniMux AI App Tab Styles */
.omx-apptab-root {
  display: flex;
  flex-direction: column;
  width: 100%;
  height: 100%;
  min-height: 0;
  box-sizing: border-box;
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-primary);
  overflow: hidden;
  font-family: inherit;
}
.omx-apptab-empty {
  padding: 32px;
  text-align: center;
  color: var(--dsw-alias-label-secondary);
  font-size: 14px;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  height: 100%;
}
.omx-apptab-empty-icon {
  font-size: 28px;
  margin-bottom: 12px;
}
.omx-apptab-empty-title {
  font-weight: 600;
  color: var(--dsw-alias-label-primary);
  margin-bottom: 6px;
}
.omx-apptab-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 12px 20px;
  border-bottom: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-1);
  flex-shrink: 0;
  gap: 16px;
}
.omx-apptab-header-left {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
  flex: 1;
}
.omx-apptab-title {
  font-size: 15px;
  font-weight: 600;
  color: var(--dsw-alias-label-primary);
  flex-shrink: 0;
}
.omx-apptab-badge {
  padding: 2px 8px;
  border-radius: 4px;
  font-size: 11px;
  font-weight: 500;
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-secondary);
  border: 1px solid var(--dsw-alias-border-l1);
  flex-shrink: 0;
}
.omx-apptab-version {
  font-size: 12px;
  color: var(--dsw-alias-label-tertiary);
  flex-shrink: 0;
}
.omx-apptab-desc {
  font-size: 12px;
  color: var(--dsw-alias-label-secondary);
  margin-left: 6px;
  max-width: 520px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.omx-apptab-header-right {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-shrink: 0;
}
.omx-apptab-edit-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 28px;
  padding: 0 12px;
  border-radius: 6px;
  font-size: 12px;
  font-weight: 500;
  color: var(--dsw-alias-label-primary);
  background: var(--dsw-alias-bg-layer-2);
  border: 1px solid var(--dsw-alias-border-l2);
  cursor: pointer;
  transition: background-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)), border-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)), color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
  user-select: none;
}
.omx-apptab-edit-btn:hover:not(:disabled) {
  background: var(--dsw-alias-bg-layer-3);
  border-color: var(--dsw-alias-border-l1);
}
.omx-apptab-edit-btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
.omx-apptab-restore-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 28px;
  padding: 0 10px;
  border-radius: 6px;
  font-size: 12px;
  font-weight: 400;
  color: var(--dsw-alias-label-secondary);
  background: transparent;
  border: 1px solid var(--dsw-alias-border-l1);
  cursor: pointer;
  transition: color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)), background-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)), border-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
  user-select: none;
}
.omx-apptab-restore-btn:hover:not(:disabled) {
  color: var(--dsw-alias-label-primary);
  background: var(--dsw-alias-bg-layer-2);
  border-color: var(--dsw-alias-border-l2);
}
.omx-apptab-restore-btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
.omx-apptab-restore-desc {
  font-size: 13px;
  line-height: 1.6;
  color: var(--dsw-alias-label-secondary);
}
.omx-apptab-edit-icon {
  width: 13px;
  height: 13px;
  stroke: currentColor;
}
@keyframes omx-apptab-notice-in {
  from {
    opacity: 0;
    transform: translateX(-50%) translateY(-6px);
  }
  to {
    opacity: 1;
    transform: translateX(-50%) translateY(0);
  }
}
.omx-apptab-notice {
  position: fixed;
  top: 16px;
  left: 50%;
  transform: translateX(-50%);
  z-index: 10000;
  max-width: min(560px, calc(100vw - 48px));
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  font-size: 12px;
  padding: 8px 14px;
  border-radius: 8px;
  line-height: 16px;
  box-shadow: var(--dsw-shadow-lv2);
  animation: omx-apptab-notice-in var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)) forwards;
}
.omx-apptab-notice--info {
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-brand-primary);
  border: 1px solid var(--dsw-alias-border-l2);
}
.omx-apptab-notice--success {
  background: var(--dsw-alias-state-success-tertiary);
  color: var(--dsw-alias-state-success-primary);
  border: 1px solid var(--dsw-alias-border-l1);
}
.omx-apptab-notice--error {
  background: var(--dsw-alias-interactive-bg-hover-danger);
  color: var(--dsw-alias-state-error-primary);
  border: 1px solid var(--dsw-alias-border-l1);
}
.omx-apptab-body {
  display: flex;
  flex: 1;
  min-height: 0;
  overflow: hidden;
}
.omx-apptab-form-panel {
  width: 448px;
  min-width: 448px;
  max-width: 448px;
  box-sizing: border-box;
  padding: 20px 24px 24px;
  border-right: 1px solid var(--dsw-alias-border-l2);
  display: flex;
  flex-direction: column;
  background: var(--dsw-alias-bg-layer-1);
  overflow-y: auto;
}
.omx-apptab-form {
  display: flex;
  flex-direction: column;
  height: 100%;
}
.omx-apptab-form-fields {
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 16px;
}
.omx-apptab-field-group {
  display: flex;
  flex-direction: column;
  gap: 6px;
  width: 398px;
}
.omx-apptab-label-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
}
.omx-apptab-label {
  font-size: 13px;
  font-weight: 500;
  color: var(--dsw-alias-label-primary);
  display: flex;
  align-items: center;
  gap: 4px;
}
.omx-apptab-required {
  color: var(--dsw-alias-state-error-primary);
}
.omx-apptab-hint {
  font-size: 11px;
  color: var(--dsw-alias-label-tertiary);
}
.omx-apptab-input,
.omx-apptab-select {
  height: 40px;
  width: 398px;
  border-radius: 8px;
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-primary);
  padding: 0 12px;
  font-size: 13px;
  outline: none;
  box-sizing: border-box;
}
.omx-apptab-input.is-error,
.omx-apptab-select.is-error,
.omx-apptab-textarea.is-error {
  border-color: var(--dsw-alias-state-error-primary);
}
.omx-apptab-select option {
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-primary);
}
.omx-apptab-checkbox-label {
  display: flex;
  align-items: center;
  gap: 8px;
  cursor: pointer;
  font-size: 13px;
  height: 40px;
  color: var(--dsw-alias-label-secondary);
}
.omx-apptab-checkbox {
  width: 16px;
  height: 16px;
  accent-color: var(--dsw-alias-brand-primary);
}
.omx-apptab-textarea {
  height: 80px;
  width: 398px;
  border-radius: 10px;
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-primary);
  padding: 8px 12px;
  font-size: 13px;
  resize: none;
  outline: none;
  box-sizing: border-box;
  font-family: inherit;
}
.omx-apptab-error-text {
  font-size: 11px;
  color: var(--dsw-alias-state-error-primary);
  display: flex;
  align-items: center;
  gap: 4px;
}
/* 比例卡片网格与卡片 */
.omx-apptab-ratio-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(80px, 1fr));
  gap: 8px;
  width: 398px;
  box-sizing: border-box;
}
.omx-apptab-ratio-card {
  height: 40px;
  border-radius: 8px;
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-primary);
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  outline: none;
  transition: background-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)), border-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)), color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
}
.omx-apptab-ratio-card:hover {
  background: var(--dsw-alias-interactive-bg-hover);
}
.omx-apptab-ratio-card.is-active {
  background: var(--dsw-alias-interactive-bg-active);
  border-color: var(--dsw-alias-brand-primary);
  color: var(--dsw-alias-brand-primary);
  font-weight: 600;
}
/* 单选定制下拉菜单 */
.omx-apptab-select-single {
  position: relative;
  width: 398px;
  box-sizing: border-box;
}
.omx-apptab-select-single.is-open {
  z-index: 50;
}
.omx-apptab-field-group.is-dropdown-open {
  position: relative;
  z-index: 50;
}
.omx-apptab-select-trigger {
  width: 398px;
  height: 40px;
  border-radius: 8px;
  box-sizing: border-box;
  padding: 0 12px;
  font-size: 13px;
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-primary);
  display: flex;
  align-items: center;
  justify-content: space-between;
  cursor: pointer;
  user-select: none;
  transition: border-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
}
.omx-apptab-select-trigger:hover {
  border-color: var(--dsw-alias-border-l3);
}
.omx-apptab-select-trigger.is-open {
  border-color: var(--dsw-alias-brand-primary);
}
.omx-apptab-select-trigger.is-error {
  border-color: var(--dsw-alias-state-error-primary);
}
@keyframes omx-apptab-dropdown-in {
  from {
    opacity: 0;
    transform: translateY(-4px) scale(0.985);
  }
  to {
    opacity: 1;
    transform: translateY(0) scale(1);
  }
}
.omx-apptab-select-options {
  position: absolute;
  top: 44px;
  left: 0;
  width: 398px;
  max-height: 200px;
  overflow-y: auto;
  border-radius: 8px;
  box-sizing: border-box;
  background-color: var(--dsw-alias-bg-elevated, #1c1c1f) !important;
  border: 1px solid var(--dsw-alias-border-l2);
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.6) !important; /* exempt-ui03 issue-2622 dropdown solid shadow */
  z-index: 100;
  transform-origin: top center;
  animation: omx-apptab-dropdown-in var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)) forwards;
}
.omx-apptab-select-option {
  padding: 8px 12px;
  font-size: 12px;
  color: var(--dsw-alias-label-primary);
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: space-between;
}
.omx-apptab-select-option:hover {
  background: var(--dsw-alias-interactive-bg-hover);
}
.omx-apptab-select-option.is-selected {
  color: var(--dsw-alias-brand-primary);
  font-weight: 500;
}
.omx-apptab-model-option-content {
  display: flex;
  flex-direction: column;
  gap: 2px;
  text-align: left;
  overflow: hidden;
}
.omx-apptab-model-name {
  font-size: 13px;
  line-height: 1.3;
  color: var(--dsw-alias-label-primary);
}
.omx-apptab-select-option.is-selected .omx-apptab-model-name {
  color: var(--dsw-alias-brand-primary);
}
.omx-apptab-select-option--static {
  cursor: default;
  justify-content: space-between;
}
.omx-apptab-catalog-error {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-top: 6px;
  padding: 6px 10px;
  border-radius: 8px;
  font-size: 12px;
  color: var(--dsw-alias-label-secondary);
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-1);
}
.omx-apptab-catalog-retry-btn {
  border: none;
  background: transparent;
  cursor: pointer;
  border-radius: 6px;
  color: var(--dsw-alias-brand-primary);
  font-size: 12px;
  font-weight: 500;
  line-height: 1.4;
  padding: 2px 6px;
}
.omx-apptab-catalog-retry-btn:hover {
  background: var(--dsw-alias-interactive-bg-hover);
}
.omx-apptab-model-sub {
  font-size: 11px;
  line-height: 1.2;
  color: var(--dsw-alias-label-tertiary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
/* 分段选项卡 */
.omx-apptab-seg-tabs {
  display: flex;
  height: 40px;
  width: 398px;
  box-sizing: border-box;
  border-radius: 8px;
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-1);
  padding: 3px;
  gap: 4px;
}
.omx-apptab-seg-tab {
  flex: 1;
  height: 100%;
  border-radius: 6px;
  border: none;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  transition: background-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)), color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)), box-shadow var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
}
.omx-apptab-seg-tab:hover {
  color: var(--dsw-alias-label-primary);
}
.omx-apptab-seg-tab.is-on {
  background: var(--dsw-alias-surface-raised);
  color: var(--dsw-alias-label-primary);
  font-weight: 600;
  box-shadow: 0 1px 4px var(--dsw-alias-bg-mask-1);
}
/* 多选胶囊 */
.omx-apptab-multi-box {
  width: 398px;
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.omx-apptab-multi-tags {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.omx-apptab-mtag {
  height: 30px;
  border-radius: 6px;
  padding: 0 10px;
  font-size: 12px;
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-secondary);
  display: inline-flex;
  align-items: center;
  gap: 4px;
  cursor: pointer;
  transition: background-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)), border-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)), color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
}
.omx-apptab-mtag:hover:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-primary);
}
.omx-apptab-mtag.is-on {
  border-color: var(--dsw-alias-brand-primary);
  background: var(--dsw-alias-interactive-bg-active);
  color: var(--dsw-alias-brand-primary);
  font-weight: 500;
}
.omx-apptab-mtag.is-locked {
  opacity: 0.4;
  cursor: not-allowed;
}
.omx-apptab-multi-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 11px;
  color: var(--dsw-alias-label-tertiary);
}
.omx-apptab-multi-limit {
  color: var(--dsw-alias-state-warn-primary);
}
/* 选定回填展示卡片 */
.omx-apptab-picked {
  width: 398px;
  height: 48px;
  border-radius: 8px;
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-2);
  display: flex;
  align-items: center;
  padding: 0 10px;
  gap: 8px;
  box-sizing: border-box;
}
.omx-apptab-picked-thumb {
  width: 32px;
  height: 32px;
  border-radius: 6px;
  background: var(--dsw-alias-bg-layer-3);
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--dsw-alias-label-secondary);
  overflow: hidden;
  flex-shrink: 0;
}
.omx-apptab-picked-thumb-img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}
.omx-apptab-picked-info {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  justify-content: center;
}
.omx-apptab-picked-title {
  font-size: 12px;
  font-weight: 500;
  color: var(--dsw-alias-label-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.omx-apptab-picked-sub {
  font-size: 10px;
  color: var(--dsw-alias-label-tertiary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.omx-apptab-picked-clear {
  width: 24px;
  height: 24px;
  border-radius: 4px;
  border: none;
  background: transparent;
  color: var(--dsw-alias-label-tertiary);
  display: flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  flex-shrink: 0;
}
.omx-apptab-picked-clear:hover {
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-primary);
}
/* 资产库触发按钮 */
.omx-apptab-library-trigger {
  width: 398px;
  height: 40px;
  border-radius: 8px;
  border: 1px dashed var(--dsw-alias-border-l3);
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-secondary);
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 0 12px;
  font-size: 13px;
  cursor: pointer;
  box-sizing: border-box;
  transition: border-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)), color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)), background-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
}
.omx-apptab-library-trigger:hover {
  border-color: var(--dsw-alias-brand-primary);
  color: var(--dsw-alias-label-primary);
}
/* 提取器与复合输入 */
.omx-apptab-extractor {
  display: flex;
  gap: 6px;
  width: 398px;
  box-sizing: border-box;
  align-items: center;
}
.omx-apptab-extractor-input {
  flex: 1;
  height: 40px;
  border-radius: 8px;
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-primary);
  padding: 0 10px;
  font-size: 12px;
  outline: none;
  box-sizing: border-box;
}
.omx-apptab-extractor-input:focus {
  border-color: var(--dsw-alias-brand-primary);
}
.omx-apptab-extractor-btn {
  height: 36px;
  padding: 0 12px;
  border-radius: 6px;
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-primary);
  font-size: 12px;
  cursor: pointer;
  white-space: nowrap;
}
.omx-apptab-extractor-btn:hover {
  background: var(--dsw-alias-interactive-bg-hover);
}
.omx-apptab-extractor-icon-btn {
  width: 36px;
  height: 36px;
  border-radius: 6px;
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-secondary);
  display: flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  flex-shrink: 0;
}
.omx-apptab-extractor-icon-btn:hover {
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-primary);
}
/* 上传器 */
.omx-apptab-uploader {
  width: 398px;
  height: 64px;
  border-radius: 8px;
  border: 1px dashed var(--dsw-alias-border-l3);
  background: var(--dsw-alias-bg-layer-2);
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 4px;
  cursor: pointer;
  box-sizing: border-box;
  transition: border-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)), background-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
}
.omx-apptab-uploader:hover {
  border-color: var(--dsw-alias-brand-primary);
}
.omx-apptab-uploader-icon {
  color: var(--dsw-alias-label-tertiary);
}
.omx-apptab-uploader-hint {
  font-size: 12px;
  color: var(--dsw-alias-label-secondary);
}
.omx-apptab-uploader-link-btn {
  background: transparent;
  border: none;
  font-size: 11px;
  color: var(--dsw-alias-brand-primary);
  cursor: pointer;
  padding: 2px 6px;
  border-radius: 4px;
}
.omx-apptab-uploader-link-btn:hover {
  background: var(--dsw-alias-interactive-bg-hover);
  text-decoration: underline;
}

@keyframes omx-apptab-mask-in {
  from { opacity: 0; }
  to { opacity: 1; }
}
@keyframes omx-apptab-modal-in {
  from {
    opacity: 0;
    transform: scale(0.97);
  }
  to {
    opacity: 1;
    transform: scale(1);
  }
}
/* 轻量模态输入弹层（消除原生 window.prompt） */
.omx-apptab-modal-mask {
  position: fixed;
  inset: 0;
  background: var(--dsw-alias-bg-mask-1, rgba(0, 0, 0, 0.45)); /* exempt-ui03 modal mask overlay */
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 1000;
  animation: omx-apptab-mask-in var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)) forwards;
}
.omx-apptab-modal {
  width: 360px;
  border-radius: 12px;
  background: var(--dsw-alias-bg-layer-1);
  border: 1px solid var(--dsw-alias-border-l1);
  box-shadow: 0 12px 32px var(--dsw-alias-bg-mask-1, rgba(0, 0, 0, 0.28)); /* exempt-ui03 modal shadow */
  display: flex;
  flex-direction: column;
  overflow: hidden;
  animation: omx-apptab-modal-in var(--omnimux-motion-dur-base, 200ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)) forwards;
}
.omx-apptab-modal-header {
  height: 48px;
  padding: 0 16px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  border-bottom: 1px solid var(--dsw-alias-border-l1);
}
.omx-apptab-modal-title {
  font-size: 14px;
  font-weight: 600;
  color: var(--dsw-alias-label-primary);
}
.omx-apptab-modal-close {
  width: 28px;
  height: 28px;
  border-radius: 6px;
  border: none;
  background: transparent;
  color: var(--dsw-alias-label-tertiary);
  display: flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
}
.omx-apptab-modal-close:hover {
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-primary);
}
.omx-apptab-modal-body {
  padding: 16px;
  display: flex;
  flex-direction: column;
}
.omx-apptab-modal-footer {
  height: 52px;
  padding: 0 16px;
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
  border-top: 1px solid var(--dsw-alias-border-l1);
  background: var(--dsw-alias-bg-layer-2);
}
.omx-apptab-modal.is-wide {
  width: 440px;
}
.omx-apptab-product-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
  max-height: 240px;
  overflow-y: auto;
  margin-top: 10px;
}
.omx-apptab-product-item {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px;
  border-radius: 8px;
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-2);
  cursor: pointer;
  transition: border-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)), background-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
  user-select: none;
}
.omx-apptab-product-item:hover {
  border-color: var(--dsw-alias-brand-primary);
  background: var(--dsw-alias-interactive-bg-hover);
}
.omx-apptab-product-item-thumb {
  width: 36px;
  height: 36px;
  border-radius: 6px;
  object-fit: cover;
  flex-shrink: 0;
  background: var(--dsw-alias-bg-layer-3);
}
.omx-apptab-product-item-meta {
  flex: 1;
  min-width: 0;
}
.omx-apptab-product-item-name {
  font-size: 13px;
  color: var(--dsw-alias-label-primary);
  font-weight: 500;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.omx-apptab-product-item-sub {
  font-size: 11px;
  color: var(--dsw-alias-label-tertiary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.omx-apptab-btn-ghost {
  height: 32px;
  padding: 0 14px;
  border-radius: 6px;
  border: 1px solid var(--dsw-alias-border-l2);
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font-size: 13px;
  cursor: pointer;
}
.omx-apptab-btn-ghost:hover {
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-primary);
}
.omx-apptab-btn-primary {
  height: 32px;
  padding: 0 16px;
  border-radius: 6px;
  border: none;
  background: var(--dsw-alias-brand-primary);
  color: var(--dsw-alias-label-primary-foreground);
  font-size: 13px;
  font-weight: 500;
  cursor: pointer;
}
.omx-apptab-btn-primary:hover {
  opacity: 0.9;
}
.omx-apptab-cta-wrap {
  margin-top: 24px;
  padding-top: 16px;
  border-top: 1px solid var(--dsw-alias-border-l1);
}
/* Ink CTA：填充取 label-primary、文字取 label-primary-foreground，
   深色主题为浅底深字、浅色主题为深底浅字，随宿主主题级联自适应。 */
.omx-apptab-cta-btn {
  height: 44px;
  width: 398px;
  border-radius: 8px;
  background: var(--dsw-alias-label-primary);
  color: var(--dsw-alias-label-primary-foreground);
  border: none;
  font-size: 14px;
  font-weight: 600;
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  transition: background-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),
    transform var(--omnimux-motion-dur-press, 90ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
}
.omx-apptab-cta-btn:hover:not(:disabled) {
  background: var(--dsw-alias-button-primary-hover);
}
.omx-apptab-cta-btn:active:not(:disabled) {
  transform: scale(var(--omnimux-motion-press-scale, 0.96));
}
.omx-apptab-cta-btn:disabled {
  background: var(--dsw-alias-button-primary-dimmed);
  color: var(--dsw-alias-label-tertiary);
  cursor: not-allowed;
}
.omx-apptab-output-panel {
  flex: 1;
  display: flex;
  flex-direction: column;
  min-width: 0;
  background: var(--dsw-alias-bg-base);
  overflow: hidden;
}
.omx-apptab-right-tabs {
  display: flex;
  align-items: center;
  gap: 6px;
  height: 40px;
  padding: 0 20px;
  border-bottom: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-1);
  flex-shrink: 0;
}
.omx-apptab-tab-pill {
  height: 28px;
  padding: 0 12px;
  border-radius: 6px;
  font-size: 12px;
  font-weight: 500;
  border: 1px solid transparent;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  cursor: pointer;
}
.omx-apptab-tab-pill.is-active {
  font-weight: 600;
  border-color: var(--dsw-alias-border-l2);
  background: var(--dsw-alias-interactive-bg-active);
  color: var(--dsw-alias-label-primary);
}
.omx-apptab-output-content {
  flex: 1;
  overflow-y: auto;
  padding: 24px;
}
.omx-apptab-tasks-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  height: 70%;
  color: var(--dsw-alias-label-secondary);
  text-align: center;
}
.omx-apptab-tasks-empty-icon {
  font-size: 32px;
  margin-bottom: 12px;
}
.omx-apptab-tasks-empty-title {
  font-weight: 600;
  font-size: 15px;
  color: var(--dsw-alias-label-primary);
  margin-bottom: 6px;
}
.omx-apptab-tasks-empty-desc {
  font-size: 13px;
  max-width: 320px;
}
.omx-apptab-tasks-list {
  display: flex;
  flex-direction: column;
  gap: 16px;
}
.omx-apptab-task-card {
  padding: 16px;
  border-radius: 10px;
  background: var(--dsw-alias-bg-layer-1);
  border: 1px solid var(--dsw-alias-border-l2);
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.omx-apptab-task-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
}
.omx-apptab-task-meta {
  display: flex;
  align-items: center;
  gap: 8px;
}
.omx-apptab-status-badge {
  font-size: 12px;
  font-weight: 600;
  padding: 2px 8px;
  border-radius: 4px;
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-brand-primary);
}
.omx-apptab-status-badge.is-completed {
  background: var(--dsw-alias-state-success-tertiary);
  color: var(--dsw-alias-state-success-primary);
}
/* 宿主未提供 error 层浅色底，danger 只存在半透明叠加色，故失败态与错误框共用该色。 */
.omx-apptab-status-badge.is-failed {
  background: var(--dsw-alias-interactive-bg-hover-danger);
  color: var(--dsw-alias-state-error-primary);
}
.omx-apptab-task-time {
  font-size: 12px;
  color: var(--dsw-alias-label-tertiary);
}
.omx-apptab-task-id {
  font-size: 11px;
  color: var(--dsw-alias-label-tertiary);
  font-family: monospace;
}
.omx-apptab-media-box {
  border-radius: 8px;
  overflow: hidden;
  background: var(--dsw-alias-bg-layer-2);
  border: 1px solid var(--dsw-alias-border-l1);
  display: flex;
  flex-direction: column;
  align-items: center;
  padding: 8px;
}
.omx-apptab-media-video {
  width: 100%;
  max-height: 360px;
  border-radius: 6px;
}
.omx-apptab-media-audio {
  width: 100%;
  padding: 16px 8px;
  box-sizing: border-box;
}
.omx-apptab-media-img {
  max-width: 100%;
  max-height: 360px;
  border-radius: 6px;
  object-fit: contain;
}
.omx-apptab-text-output {
  padding: 12px;
  border-radius: 6px;
  background: var(--dsw-alias-bg-base);
  border: 1px solid var(--dsw-alias-border-l2);
  color: var(--dsw-alias-label-primary);
  font-size: 13px;
  line-height: 1.55;
  white-space: pre-wrap;
  word-break: break-word;
}
.omx-apptab-error-box {
  padding: 8px 12px;
  border-radius: 6px;
  background: var(--dsw-alias-interactive-bg-hover-danger);
  border: 1px solid var(--dsw-alias-state-error-primary);
  color: var(--dsw-alias-state-error-primary);
  font-size: 12px;
}
.omx-apptab-inputs-summary {
  font-size: 12px;
  color: var(--dsw-alias-label-secondary);
  background: var(--dsw-alias-bg-base);
  padding: 8px 12px;
  border-radius: 6px;
}
.omx-apptab-inputs-summary span {
  margin-right: 12px;
}
.omx-apptab-showcase-list {
  display: flex;
  flex-direction: column;
  gap: 20px;
}
.omx-apptab-showcase-empty {
  color: var(--dsw-alias-label-secondary);
  text-align: center;
  padding: 40px;
}
.omx-apptab-showcase-card {
  padding: 16px;
  border-radius: 10px;
  background: var(--dsw-alias-bg-layer-1);
  border: 1px solid var(--dsw-alias-border-l2);
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.omx-apptab-showcase-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
}
.omx-apptab-showcase-title {
  font-weight: 600;
  font-size: 14px;
  color: var(--dsw-alias-label-primary);
}
.omx-apptab-showcase-btn {
  font-size: 12px;
  padding: 4px 10px;
  border-radius: 6px;
  background: var(--dsw-alias-bg-layer-2);
  border: 1px solid var(--dsw-alias-border-l1);
  color: var(--dsw-alias-label-primary);
  cursor: pointer;
}
.omx-apptab-showcase-media {
  border-radius: 8px;
  overflow: hidden;
  background: var(--dsw-alias-bg-layer-2);
  display: flex;
  justify-content: center;
}

/* ==================== 项目工程中心 / 文件夹视图 / 创作页 / 资产浏览器 ==================== */

.omnimux-project-breadcrumb-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 12px 20px;
  border-bottom: 1px solid var(--dsw-alias-border-l1);
  box-sizing: border-box;
  min-height: 48px;
  flex: none;
}

.omnimux-project-breadcrumbs {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 14px;
  line-height: 20px;
  min-width: 0;
}

.omnimux-project-crumb-link {
  color: var(--dsw-alias-label-secondary);
  font-weight: 500;
  padding: 0 6px;
  height: 28px;
  transition: color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)), background-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
}

.omnimux-project-crumb-link:hover {
  color: var(--dsw-alias-label-primary);
}

.omnimux-project-crumb-sep {
  color: var(--dsw-alias-label-tertiary);
  flex: none;
  user-select: none;
}

.omnimux-project-crumb-current {
  color: var(--dsw-alias-label-primary);
  font-weight: 600;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.omnimux-project-detail-tabs-bar {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  padding: 0 20px;
  border-bottom: 1px solid var(--dsw-alias-border-l1);
  min-height: 44px;
  box-sizing: border-box;
  flex: none;
}

.omnimux-tab-label-wrap {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.omnimux-tab-info-icon {
  font-size: 13px;
  color: var(--dsw-alias-label-tertiary);
  opacity: 0.8;
  cursor: help;
  display: inline-flex;
  align-items: center;
  user-select: none;
  transition: opacity var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)), color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
}
.omnimux-tab-info-icon:hover {
  opacity: 1;
  color: var(--dsw-alias-label-secondary);
}

.omnimux-create-page-btn {
  height: 32px;
  margin-bottom: 6px;
  border-radius: 8px;
}

.omnimux-pages-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(224px, 100%), 1fr));
  gap: 16px;
  padding: 20px;
}

.omnimux-page-card {
  position: relative;
  background: var(--dsw-alias-bg-layer-1);
  border: 1px solid var(--dsw-alias-border-l1);
  border-radius: 16px;
  padding: 10px 10px 14px 10px;
  cursor: pointer;
  transition: border-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)), transform var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)), box-shadow var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
  display: flex;
  flex-direction: column;
  box-sizing: border-box;
}
.omnimux-page-card[data-menu-open="true"] {
  z-index: 10;
}
.omnimux-page-card--skeleton {
  cursor: default;
}
.omnimux-page-card-opening {
  position: absolute;
  inset: 0;
  z-index: 2;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  border-radius: inherit;
  background: var(--dsw-alias-bg-mask-1);
  color: var(--dsw-alias-label-on-color, var(--dsw-alias-label-primary));
  font-size: 13px;
  font-weight: 600;
  cursor: progress;
}

.omnimux-page-card:hover {
  border-color: var(--dsw-alias-border-l3);
  transform: translateY(-2px);
  box-shadow: 0 6px 20px var(--dsw-alias-bg-mask-1);
}

.omnimux-page-card--active {
  border-color: var(--dsw-alias-brand-primary);
}

.omnimux-page-card-cover {
  width: 100%;
  aspect-ratio: 16 / 10;
  border-radius: 10px;
  overflow: hidden;
  background: var(--dsw-alias-bg-layer-2);
  display: flex;
  align-items: center;
  justify-content: center;
  position: relative;
}

.omnimux-page-card-img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
  border-radius: 10px;
}

.omnimux-page-cover-placeholder {
  width: 100%;
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  background: linear-gradient(135deg, var(--dsw-alias-bg-layer-2) 0%, var(--dsw-alias-bg-layer-1) 100%);
  color: var(--dsw-alias-label-tertiary);
}

.omnimux-page-cover-icon {
  width: 38px;
  height: 38px;
  opacity: 0.65;
}

.omnimux-page-card-info {
  padding: 12px 4px 2px 4px;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.omnimux-page-card-title {
  font-size: 14px;
  font-weight: 600;
  color: var(--dsw-alias-label-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  line-height: 20px;
}

.omnimux-page-card-meta {
  font-size: 12px;
  color: var(--dsw-alias-label-tertiary);
  display: flex;
  align-items: center;
  justify-content: space-between;
  line-height: 18px;
  min-height: 20px;
  font-variant-numeric: tabular-nums;
}

.omnimux-page-card-date {
  font-size: 12px;
  color: var(--dsw-alias-label-tertiary);
}

/* 顶层文件夹卡片 */
.omnimux-project-folder-card {
  position: relative;
  background: var(--dsw-alias-bg-layer-1);
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 12px;
  overflow: hidden;
  cursor: pointer;
  transition: border-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)), transform var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)), box-shadow var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
  display: flex;
  flex-direction: column;
  min-height: 180px;
}

.omnimux-project-folder-card:hover {
  border-color: var(--dsw-alias-border-l3);
  transform: translateY(-2px);
  box-shadow: 0 6px 18px var(--dsw-alias-bg-mask-1);
}

.omnimux-project-folder-cover {
  position: relative;
  height: 110px;
  background: var(--dsw-alias-bg-layer-2);
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
  border-bottom: 1px solid var(--dsw-alias-border-l1);
}

.omnimux-folder-tab-shape {
  position: absolute;
  top: 10px;
  left: 12px;
  right: 12px;
  bottom: 0;
  background: var(--dsw-alias-bg-base);
  border-top-left-radius: 8px;
  border-top-right-radius: 8px;
  border: 1px solid var(--dsw-alias-border-l1);
  border-bottom: none;
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
}

.omnimux-folder-waveform-svg {
  width: 80%;
  height: 36px;
  opacity: 0.85;
}

.omnimux-workflow-card-actions--visible {
  opacity: 1 !important;
  pointer-events: auto !important;
}

.omnimux-project-folder-info {
  padding: 12px 14px;
  display: flex;
  flex-direction: column;
  gap: 4px;
  background: var(--dsw-alias-bg-base);
}

.omnimux-project-folder-title {
  font-size: 14px;
  font-weight: 600;
  color: var(--dsw-alias-label-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.omnimux-project-folder-meta {
  font-size: 12px;
  color: var(--dsw-alias-label-tertiary);
  display: flex;
  justify-content: space-between;
  align-items: center;
}

/* 项目资产浏览器 (必须收敛至 .omnimux-assets-tab 容器下，严禁污染主资产库) */
.omnimux-assets-tab .omnimux-assets-action-row {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 16px;
  padding: 16px 20px;
}

.omnimux-assets-tab .omnimux-assets-action-card {
  display: flex;
  align-items: center;
  justify-content: flex-start;
  text-align: left;
  width: 100%;
  height: auto;
  gap: 14px;
  padding: 14px 16px;
  background: var(--dsw-alias-bg-layer-1);
  border: 1px solid var(--dsw-alias-border-l1);
  border-radius: 10px;
  cursor: pointer;
  transition: background-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)), border-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)), transform var(--omnimux-motion-dur-press, 90ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
  user-select: none;
}

.omnimux-assets-tab .omnimux-assets-action-card:hover {
  background: var(--dsw-alias-interactive-bg-hover);
  border-color: var(--dsw-alias-border-l2);
}

.omnimux-assets-tab .omnimux-assets-action-card:active {
  transform: scale(0.99);
}

.omnimux-assets-tab .omnimux-assets-card-icon-box {
  width: 40px;
  height: 40px;
  border-radius: 8px;
  background: var(--dsw-alias-bg-base);
  border: 1px solid var(--dsw-alias-border-l1);
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--dsw-alias-label-primary);
  flex-shrink: 0;
}

.omnimux-assets-tab .omnimux-assets-card-text {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.omnimux-assets-tab .omnimux-assets-card-title {
  font-size: 13px;
  font-weight: 500;
  color: var(--dsw-alias-label-primary);
}

.omnimux-assets-tab .omnimux-assets-card-subtitle {
  font-size: 11px;
  color: var(--dsw-alias-label-secondary);
}

.omnimux-assets-tab .omnimux-assets-browser {
  padding: 0 20px 24px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.omnimux-assets-tab .omnimux-assets-filter-line {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 8px 0;
  flex-wrap: wrap;
}

.omnimux-assets-tab .omnimux-assets-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 12px;
}

.omnimux-assets-tab .omnimux-assets-table th {
  text-align: left;
  padding: 8px 12px;
  color: var(--dsw-alias-label-tertiary);
  font-weight: 500;
  border-bottom: 1px solid var(--dsw-alias-border-l1);
}

.omnimux-assets-tab .omnimux-assets-table td {
  padding: 10px 12px;
  color: var(--dsw-alias-label-primary);
  border-bottom: 1px solid var(--dsw-alias-border-l1);
  vertical-align: middle;
}

.omnimux-assets-tab .omnimux-assets-table tr:hover td {
  background: var(--dsw-alias-interactive-bg-hover);
}

.omnimux-assets-tab .omnimux-assets-folder-row {
  cursor: pointer;
}

.omnimux-assets-tab .omnimux-file-folder-btn {
  display: inline-flex;
  align-items: center;
  justify-content: flex-start;
  gap: 8px;
  padding: 0 4px;
  height: 26px;
}

.omnimux-assets-tab .omnimux-file-name-cell {
  display: flex;
  align-items: center;
  gap: 8px;
}

.omnimux-assets-tab .omnimux-assets-num-cell {
  font-variant-numeric: tabular-nums;
  color: var(--dsw-alias-label-secondary);
}

.omnimux-assets-tab .omnimux-file-icon-folder {
  color: var(--dsw-alias-brand-primary);
  flex-shrink: 0;
}

.omnimux-assets-tab .omnimux-file-icon-media {
  color: var(--dsw-alias-label-secondary);
  flex-shrink: 0;
}

.omnimux-assets-tab .omnimux-assets-search-cluster {
  display: flex;
  align-items: center;
  gap: 8px;
}

.omnimux-assets-tab .omnimux-col-name {
  width: 60%;
}

.omnimux-assets-tab .omnimux-col-size {
  width: 20%;
}

.omnimux-assets-tab .omnimux-col-time {
  width: 20%;
}

.omnimux-assets-tab .omnimux-file-folder-name {
  font-weight: 500;
}

.omnimux-assets-tab .omnimux-assets-empty-cell {
  text-align: center;
  padding: 32px 0;
  color: var(--dsw-alias-label-tertiary);
}

/* 应用编辑副本弹窗 */
.omx-fork-dialog-desc {
  margin: 0 0 16px 0;
  font-size: 13px;
  color: var(--dsw-alias-label-secondary);
  line-height: 1.5;
}
.omx-fork-mode-section {
  margin-bottom: 16px;
}
.omx-fork-mode-label {
  font-size: 12px;
  font-weight: 500;
  color: var(--dsw-alias-label-secondary);
  margin-bottom: 8px;
}
.omx-fork-mode-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 8px;
}
.omx-fork-mode-card {
  padding: 10px 12px;
  border-radius: 8px;
  border: 1px solid var(--dsw-alias-border-l2);
  background: transparent;
  cursor: pointer;
  user-select: none;
  transition: border-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)), background-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
  outline: none;
}
.omx-fork-mode-card:focus-visible {
  outline: 2px solid var(--dsw-alias-brand-primary);
  outline-offset: 2px;
}
.omx-fork-mode-card:hover {
  background: var(--dsw-alias-interactive-bg-hover);
}
.omx-fork-mode-card.is-active {
  border-color: var(--dsw-alias-brand-primary);
  background: var(--dsw-alias-interactive-bg-active);
}
.omx-fork-mode-title {
  font-size: 13px;
  font-weight: 500;
  color: var(--dsw-alias-label-primary);
}
.omx-fork-mode-sub {
  font-size: 11px;
  color: var(--dsw-alias-label-secondary);
  margin-top: 2px;
}
.omx-fork-error-text {
  margin-top: 12px;
}
.omx-fork-source-head {
  margin-top: 16px;
}
.omx-fork-input-group {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.omx-fork-input-label {
  font-size: 12px;
  font-weight: 500;
  color: var(--dsw-alias-label-secondary);
}
.omx-fork-input-hint {
  font-size: 11px;
  color: var(--dsw-alias-label-tertiary);
  line-height: 1.4;
  margin-top: 4px;
}
@media (prefers-reduced-motion: reduce) {
  .omnimux-workflow-card-actions,
  .omnimux-workflow-app-card .omnimux-workflow-app-card-more,
  .omnimux-new-project-name,
  .omnimux-project-crumb-link,
  .omnimux-tab-info-icon,
  .omnimux-page-card,
  .omnimux-project-folder-card,
  .omnimux-assets-tab .omnimux-assets-action-card,
  .omx-apptab-edit-btn,
  .omx-apptab-restore-btn,
  .omx-apptab-ratio-card,
  .omx-apptab-select-trigger,
  .omx-apptab-seg-tab,
  .omx-apptab-mtag,
  .omx-apptab-library-trigger,
  .omx-apptab-uploader,
  .omx-apptab-product-item,
  .omx-apptab-cta-btn,
  .omx-fork-mode-card {
    transition: none;
  }
  .omx-apptab-notice,
  .omx-apptab-select-options,
  .omx-apptab-modal-mask,
  .omx-apptab-modal {
    animation: none;
  }
  .omx-apptab-cta-btn:active:not(:disabled),
  .omnimux-assets-tab .omnimux-assets-action-card:active,
  .omnimux-project-folder-card:hover {
    transform: none;
  }
}
`

export function injectWorkflowStyles() {
  if (typeof document === 'undefined') return
  let styleNode = document.getElementById(STYLES_ID)
  if (!styleNode) {
    styleNode = document.createElement('style')
    styleNode.id = STYLES_ID
    document.head.appendChild(styleNode)
  }
  if (styleNode.textContent !== WORKFLOW_CSS) {
    styleNode.textContent = WORKFLOW_CSS
  }
}
