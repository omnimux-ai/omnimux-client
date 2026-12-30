export const STYLES_ID = 'omnimux-assets-styles'

export const ASSETS_CSS = `
/* 全站一级页骨架契约类（Issue 1977 · 契约 §二·补）：整页唯一滚动区 + 导航栈到顶吸附，声明与其它插件逐字一致 */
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
.omnimux-assets-stage {
  position: relative;
  width: 100%;
  height: 100%;
  display: flex;
  flex-direction: column;
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-primary, inherit);
  overflow: hidden;
  pointer-events: auto;
  container-type: inline-size;
  container-name: assets-stage;
}
html body .omnimux-assets-stage:has(> .omnimux-products-subscreen) > .dshUk-PageHeader-pageHeader,
.omnimux-assets-stage:has(> .omnimux-products-subscreen) > .dshUk-PageHeader-pageHeader {
  -webkit-app-region: no-drag;
}
.omnimux-assets-stage[data-visible="false"] {
  display: none !important;
  pointer-events: none;
}
.omnimux-assets-action-row {
  flex: none;
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px 20px 12px;
}
.omnimux-assets-stage-toolbar {
  flex: none;
  padding: 0 20px;
  height: 48px;
}
.omnimux-assets-tools-cluster {
  display: flex;
  align-items: center;
  gap: 8px;
}
.omnimux-assets-search-wrap {
  width: 220px;
}
.omnimux-assets-stage-toolbar [role="tab"] {
  flex-shrink: 0;
  white-space: nowrap;
}
@container assets-stage (max-width: 680px) {
  .omnimux-assets-stage .omnimux-assets-stage-toolbar,
  .omnimux-assets-stage-toolbar.dshUk-Toolbar-bar,
  .omnimux-assets-stage-toolbar[class*="Toolbar-bar"],
  .omnimux-assets-stage-toolbar [class*="Toolbar-bar"] {
    height: auto;
    max-height: none;
    flex-wrap: wrap;
    row-gap: 8px;
    padding-top: 6px;
    padding-bottom: 6px;
    overflow: visible;
  }
  .omnimux-assets-stage .omnimux-assets-stage-toolbar [class*="Toolbar-left"],
  .omnimux-assets-stage .omnimux-assets-stage-toolbar [class*="Toolbar-right"] {
    flex: 1 1 100%;
    width: 100%;
    flex-wrap: wrap;
    justify-content: space-between;
    margin-left: 0;
  }
  .omnimux-assets-stage .omnimux-assets-stage-toolbar [class*="Toolbar-left"] {
    overflow-x: visible;
  }
  .omnimux-assets-stage .omnimux-assets-tools-cluster {
    width: 100%;
    flex-wrap: wrap;
    justify-content: space-between;
  }
  .omnimux-assets-stage .omnimux-assets-search-wrap {
    flex: 1 1 150px;
    width: auto;
    min-width: 120px;
  }
}
@container assets-stage (max-width: 420px) {
  .omnimux-assets-stage-toolbar [role="tab"] {
    min-inline-size: 44px;
  }
  .omnimux-assets-search-wrap [class*="SearchField-root"] {
    min-block-size: 46px;
  }
  .omnimux-assets-search-wrap [class*="SearchField-input"] {
    font-size: 16px;
  }
  .omnimux-assets-cloud-nav .omnimux-assets-cloud-chip {
    min-block-size: 44px;
  }
}
@container assets-stage (max-width: 580px) {
  .omnimux-assets-stage .omnimux-assets-action-row,
  .omnimux-assets-stage .omnimux-assets-stage-toolbar,
  .omnimux-assets-stage .omnimux-assets-local-nav {
    padding-left: 12px;
    padding-right: 12px;
  }
  .omnimux-assets-stage .omnimux-assets-local-grid,
  .omnimux-assets-stage .omnimux-generations-grid {
    grid-template-columns: repeat(auto-fill, minmax(min(180px, 100%), 1fr));
    column-gap: 12px;
    row-gap: 16px;
  }
}
/* ---- local category nav --------------------------------------------------
   The local tab's filter row, sitting under the toolbar. Layout only: the pill
   shape, the pressed ink and the count all come from the shared chip blocks in
   the cloud section below, which list this nav's selectors next to the cloud
   one's so the two rows cannot drift apart. */
.omnimux-assets-local-nav {
  flex: none;
  padding: 12px 20px 14px;
}
.omnimux-assets-local-nav-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}
.omnimux-assets-local-nav-divider {
  width: 1px;
  height: 16px;
  margin: 0 2px;
  background: var(--dsw-alias-border-l2);
  flex: none;
}
.omnimux-assets-local-custom-chip-wrap {
  position: relative;
  display: inline-flex;
  align-items: center;
}
.omnimux-assets-local-nav .omnimux-assets-local-nav-row .omnimux-assets-local-custom-chip-wrap.is-selected .omnimux-assets-local-custom-chip,
.omnimux-assets-local-nav .omnimux-assets-local-nav-row .omnimux-assets-local-custom-chip-wrap.is-menu-open .omnimux-assets-local-custom-chip,
.omnimux-assets-local-nav .omnimux-assets-local-nav-row .omnimux-assets-local-custom-chip-wrap:hover .omnimux-assets-local-custom-chip,
.omnimux-assets-local-nav .omnimux-assets-local-nav-row .omnimux-assets-local-custom-chip-wrap:focus-within .omnimux-assets-local-custom-chip {
  padding-inline-end: 28px;
}
.omnimux-assets-local-custom-more-slot {
  position: absolute;
  inset-inline-end: 3px;
  top: 50%;
  transform: translateY(-50%);
  display: inline-flex;
  align-items: center;
  opacity: 0;
  pointer-events: none;
}
.omnimux-assets-local-custom-more {
  border-radius: 999px;
}
.omnimux-assets-local-custom-chip-wrap.is-selected .omnimux-assets-local-custom-more-slot,
.omnimux-assets-local-custom-chip-wrap.is-menu-open .omnimux-assets-local-custom-more-slot,
.omnimux-assets-local-custom-chip-wrap:hover .omnimux-assets-local-custom-more-slot,
.omnimux-assets-local-custom-chip-wrap:focus-within .omnimux-assets-local-custom-more-slot {
  opacity: 1;
  pointer-events: auto;
}
.omnimux-assets-local-nav .omnimux-assets-local-nav-row .omnimux-assets-add-custom-chip {
  border: 1px dashed var(--dsw-alias-border-l2);
  color: var(--dsw-alias-label-secondary);
}
.omnimux-assets-local-nav .omnimux-assets-local-nav-row .omnimux-assets-add-custom-chip:hover:not(:disabled) {
  border-color: var(--dsw-alias-border-l3);
  color: var(--dsw-alias-label-primary);
}
.omnimux-assets-detail-type-row {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.omnimux-assets-inline-cat-btn {
  flex: none;
  white-space: nowrap;
}
.omnimux-assets-inline-cat-row {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  margin-top: 8px;
}
.omnimux-assets-custom-cat-dialog {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.omnimux-trash-view {
  display: flex;
  flex-direction: column;
  gap: 14px;
  padding: 4px 0 24px;
  min-width: 0;
}
.omnimux-trash-toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 14px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 12px;
  background: var(--dsw-alias-bg-layer-1);
}
.omnimux-trash-kinds {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.omnimux-trash-kind-chip {
  border-radius: 999px;
  padding: 0 10px;
  gap: 6px;
  border: 1px solid transparent;
  color: var(--dsw-alias-label-secondary);
}
.omnimux-trash-kind-chip[aria-pressed="true"],
.omnimux-trash-kind-chip[aria-pressed="true"]:hover:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-active);
  border-color: var(--dsw-alias-border-l3);
  color: var(--dsw-alias-label-primary);
  font-weight: 600;
}
.omnimux-trash-kind-count {
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  color: var(--dsw-alias-label-tertiary);
}
.omnimux-trash-controls {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
}
.omnimux-trash-retention {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}
.omnimux-trash-retention-label {
  font-size: 12px;
  color: var(--dsw-alias-label-secondary);
  white-space: nowrap;
}
.omnimux-trash-banner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 14px;
  border-radius: 10px;
  font-size: 13px;
  border: 1px solid var(--dsw-alias-border-l2);
}
.omnimux-trash-banner--error {
  color: var(--dsw-alias-state-error-primary);
  border-color: color-mix(in srgb, var(--dsw-alias-state-error-primary) 35%, transparent);
  background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 10%, transparent);
}
.omnimux-trash-banner--info {
  color: var(--dsw-alias-label-primary);
  background: var(--dsw-alias-bg-layer-2);
}
.omnimux-trash-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.omnimux-trash-row {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 12px 14px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 12px;
  background: var(--dsw-alias-bg-layer-1);
  min-width: 0;
  transition: border-color 140ms ease, background 140ms ease;
}
.omnimux-trash-row:hover {
  border-color: var(--dsw-alias-border-l3);
  background: var(--dsw-alias-bg-layer-2);
}
.omnimux-trash-thumb {
  width: 44px;
  height: 44px;
  border-radius: 8px;
  flex: none;
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-tertiary);
  border: 1px solid var(--dsw-alias-border-l2);
}
.omnimux-trash-thumb img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}
.omnimux-trash-meta {
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.omnimux-trash-title-line {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.omnimux-trash-title {
  font-size: 14px;
  font-weight: 500;
  color: var(--dsw-alias-label-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.omnimux-trash-badge {
  flex: none;
  font-size: 11px;
  line-height: 18px;
  padding: 0 7px;
  border-radius: 999px;
  border: 1px solid var(--dsw-alias-border-l2);
  color: var(--dsw-alias-label-secondary);
  background: var(--dsw-alias-bg-layer-2);
}
.omnimux-trash-sub-line {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
  font-size: 12px;
  color: var(--dsw-alias-label-tertiary);
  font-variant-numeric: tabular-nums;
}
.omnimux-trash-subtitle {
  max-width: 260px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.omnimux-trash-countdown {
  color: var(--dsw-alias-label-secondary);
}
.omnimux-trash-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex: none;
}
.omnimux-trash-purge-btn:hover:not(:disabled) {
  color: var(--dsw-alias-state-error-primary);
}
.omnimux-trash-empty {
  padding: 40px 16px;
  border: 1px dashed var(--dsw-alias-border-l2);
  border-radius: 12px;
  background: var(--dsw-alias-bg-layer-1);
}
.omnimux-trash-row--skeleton {
  pointer-events: none;
}
.omnimux-trash-skeleton-thumb {
  width: 44px;
  height: 44px;
  border-radius: 8px;
  background: var(--dsw-alias-bg-layer-2);
  flex: none;
}
.omnimux-trash-skeleton-lines {
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.omnimux-trash-skeleton-line {
  height: 12px;
  border-radius: 6px;
  background: var(--dsw-alias-bg-layer-2);
}
.omnimux-trash-skeleton-line--title {
  width: 40%;
}
.omnimux-trash-skeleton-line--meta {
  width: 65%;
}
@media (max-width: 640px) {
  .omnimux-trash-row {
    flex-wrap: wrap;
  }
  .omnimux-trash-actions {
    width: 100%;
    justify-content: flex-end;
  }
}
.omnimux-assets-view-toggle {
  display: inline-flex;
  align-items: center;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 8px;
  padding: 2px;
  gap: 2px;
  background: var(--dsw-alias-bg-layer-1, transparent);
}
.omnimux-assets-list-wrap {
  width: 100%;
  overflow-x: clip;
  container-type: inline-size;
  container-name: assets-list;
}
.omnimux-assets-list-wrap .omnimux-assets-list-table {
  width: 100%;
  border-collapse: separate;
  border-spacing: 0 2px;
  table-layout: fixed;
  font-size: 13px;
  background: transparent;
  background-color: transparent;
  color: var(--dsw-alias-label-primary);
}
.omnimux-assets-list-wrap .omnimux-assets-list-table thead,
.omnimux-assets-list-wrap .omnimux-assets-list-table tbody {
  background: transparent;
  background-color: transparent;
}
.omnimux-assets-list-wrap .omnimux-assets-list-table thead th {
  position: sticky;
  top: var(--stage-rail-h, 0px);
  z-index: 2;
  background: var(--dsw-alias-bg-base);
  background-color: var(--dsw-alias-bg-base);
  height: 36px;
  padding: 8px 10px;
  color: var(--dsw-alias-label-tertiary);
  font-weight: 500;
  font-size: 12px;
  line-height: 16px;
  border-bottom: 1px solid var(--dsw-alias-border-l2);
  text-align: left;
  white-space: nowrap;
}
.omnimux-assets-list-wrap .omnimux-assets-list-table thead th[aria-sort]:hover {
  background: var(--dsw-alias-bg-module-platform);
  background-color: var(--dsw-alias-bg-module-platform);
  color: var(--dsw-alias-label-primary);
}
.omnimux-assets-list-wrap .omnimux-assets-list-table thead th.omnimux-assets-th-check {
  width: 36px;
  padding: 8px 0 8px 10px;
  text-align: center;
}
.omnimux-assets-list-wrap .omnimux-assets-list-table thead th.omnimux-assets-th-name {
  width: 30%;
  min-width: 180px;
}
.omnimux-assets-list-wrap .omnimux-assets-list-table thead th.omnimux-assets-th-type {
  width: 88px;
}
.omnimux-assets-list-wrap .omnimux-assets-list-table thead th.omnimux-assets-th-desc {
  width: auto;
}
.omnimux-assets-list-wrap .omnimux-assets-list-table thead th.omnimux-assets-th-files {
  width: 108px;
  text-align: right;
}
.omnimux-assets-list-wrap .omnimux-assets-list-table thead th.omnimux-assets-th-updated {
  width: 104px;
  text-align: right;
}
.omnimux-assets-list-wrap .omnimux-assets-list-table thead th.omnimux-assets-th-actions {
  width: 164px;
  padding-right: 12px;
  text-align: right;
}
.omnimux-assets-list-wrap .omnimux-assets-list-table thead th[aria-sort]:focus-visible {
  outline: 2px solid var(--dsw-alias-brand-primary);
  outline-offset: -2px;
  border-radius: 6px;
}
@container assets-list (max-width: 820px) {
  .omnimux-assets-list-table .omnimux-assets-th-desc,
  .omnimux-assets-list-table .omnimux-assets-td-desc {
    display: none;
  }
  .omnimux-assets-list-wrap .omnimux-assets-list-table thead th.omnimux-assets-th-name {
    width: auto;
    min-width: 0;
  }
}
@container assets-list (max-width: 600px) {
  .omnimux-assets-list-table .omnimux-assets-th-updated,
  .omnimux-assets-list-table .omnimux-assets-td-updated {
    display: none;
  }
}
@container assets-list (max-width: 460px) {
  .omnimux-assets-list-table .omnimux-assets-th-type,
  .omnimux-assets-list-table .omnimux-assets-td-type {
    display: none;
  }
  .omnimux-assets-list-wrap .omnimux-assets-list-table thead th.omnimux-assets-th-files {
    width: 78px;
  }
}
.omnimux-assets-list-wrap .omnimux-assets-list-table .omnimux-assets-list-row,
.omnimux-assets-list-wrap .omnimux-assets-list-table .omnimux-assets-list-row:hover,
.omnimux-assets-list-wrap .omnimux-assets-list-table .omnimux-assets-list-row[aria-selected="true"],
.omnimux-assets-list-wrap .omnimux-assets-list-table .omnimux-assets-list-row[aria-selected="true"]:hover {
  cursor: pointer;
  border-bottom: none;
  background: transparent;
  background-color: transparent;
  outline: none;
}
.omnimux-assets-list-table .omnimux-assets-list-row td {
  height: 52px;
  padding: 8px 10px;
  vertical-align: middle;
  border-bottom: 1px solid var(--dsw-alias-border-l1);
  transition: background-color 120ms ease;
}
.omnimux-assets-list-table .omnimux-assets-list-row:last-child td {
  border-bottom-color: transparent;
}
.omnimux-assets-list-table .omnimux-assets-list-row td:first-child {
  width: 36px;
  padding: 8px 0 8px 10px;
  text-align: center;
  border-top-left-radius: 8px;
  border-bottom-left-radius: 8px;
}
.omnimux-assets-list-table .omnimux-assets-list-row td:last-child {
  padding-right: 12px;
  border-top-right-radius: 8px;
  border-bottom-right-radius: 8px;
}
.omnimux-assets-list-table .omnimux-assets-list-row:hover td,
.omnimux-assets-list-table .omnimux-assets-list-row[data-menu-open="true"] td {
  background-color: var(--dsw-alias-interactive-bg-hover);
  border-bottom-color: transparent;
}
.omnimux-assets-list-table .omnimux-assets-list-row[aria-selected="true"] td {
  background-color: var(--dsw-alias-interactive-bg-active);
  border-bottom-color: transparent;
}
.omnimux-assets-list-table .omnimux-assets-list-row:focus-visible td {
  background-color: var(--dsw-alias-interactive-bg-hover);
  border-bottom-color: transparent;
}
.omnimux-assets-list-table .omnimux-assets-list-row:focus-visible td:first-child {
  box-shadow: inset 2px 0 0 var(--dsw-alias-brand-primary);
}
.omnimux-assets-list-table .omnimux-assets-list-row[data-highlighted="true"] td {
  background-color: var(--dsw-alias-interactive-bg-active);
  border-bottom-color: transparent;
}
.omnimux-assets-list-table .omnimux-assets-list-row[data-highlighted="true"] td:first-child {
  box-shadow: inset 3px 0 0 var(--dsw-alias-brand-primary);
}
.omnimux-assets-td-check {
  user-select: none;
  -webkit-user-select: none;
}
.omnimux-assets-checkbox {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 16px;
  height: 16px;
  border-radius: 4px;
  border: 1.5px solid var(--dsw-alias-border-l4);
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-primary-foreground);
  cursor: pointer;
  vertical-align: middle;
  box-sizing: border-box;
  opacity: 0.85;
  user-select: none;
  -webkit-user-select: none;
  transition: background-color 120ms ease, border-color 120ms ease, opacity 120ms ease;
}
.omnimux-assets-th-check .omnimux-assets-checkbox,
.omnimux-assets-list-table[data-selecting="true"] .omnimux-assets-checkbox,
.omnimux-assets-list-row:hover .omnimux-assets-checkbox,
.omnimux-assets-list-row:focus-within .omnimux-assets-checkbox,
.omnimux-assets-checkbox[aria-checked="true"],
.omnimux-assets-checkbox[aria-checked="mixed"] {
  opacity: 1;
}
.omnimux-assets-checkbox:hover {
  border-color: var(--dsw-alias-label-secondary);
}
.omnimux-assets-checkbox[aria-checked="true"],
.omnimux-assets-checkbox[aria-checked="mixed"] {
  background: var(--dsw-alias-brand-primary);
  border-color: var(--dsw-alias-brand-primary);
}
.omnimux-assets-checkbox:focus-visible {
  outline: 2px solid var(--dsw-alias-brand-primary);
  outline-offset: 2px;
}
.omnimux-assets-checkbox-minus {
  width: 8px;
  height: 2px;
  border-radius: 1px;
  background: var(--dsw-alias-label-primary-foreground);
}
.omnimux-assets-list-cell-name {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}
.omnimux-assets-list-thumb {
  flex: none;
  width: 40px;
  height: 28px;
  border-radius: 6px;
  background: var(--dsw-alias-bg-module-platform);
  border: 1px solid var(--dsw-alias-border-l1);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
  color: var(--dsw-alias-label-tertiary);
  box-sizing: border-box;
}
.omnimux-assets-list-thumb-img {
  width: 100%;
  height: 100%;
  object-fit: contain;
  display: block;
}
.omnimux-assets-list-name-text {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 13px;
  font-weight: 500;
  line-height: 20px;
  color: var(--dsw-alias-label-primary);
}
.omnimux-assets-list-badge {
  position: static !important;
}
.omnimux-assets-list-type {
  font-size: 12px;
  color: var(--dsw-alias-label-secondary);
}
.omnimux-assets-td-desc {
  color: var(--dsw-alias-label-secondary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.omnimux-assets-list-desc-muted {
  color: var(--dsw-alias-label-tertiary);
}
.omnimux-assets-td-files {
  text-align: right;
  color: var(--dsw-alias-label-secondary);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.omnimux-assets-list-files-inner {
  display: inline-flex;
  align-items: center;
  justify-content: flex-end;
  gap: 6px;
}
.omnimux-assets-list-table .omnimux-assets-list-missing {
  position: static;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 1px 6px;
  border-radius: 999px;
  font-size: 12px;
  font-weight: 500;
  line-height: 16px;
  color: var(--dsw-alias-state-warn-label);
  background: var(--dsw-alias-state-warn-tertiary);
}
.omnimux-assets-list-missing-dot {
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: var(--dsw-alias-state-warn-primary);
}
.omnimux-assets-td-updated {
  text-align: right;
  font-size: 12px;
  color: var(--dsw-alias-label-tertiary);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.omnimux-assets-td-actions {
  text-align: right;
  white-space: nowrap;
}
.omnimux-assets-list-actions {
  display: inline-flex;
  align-items: center;
  justify-content: flex-end;
  gap: 6px;
}
.omnimux-assets-list-actions .omnimux-assets-list-add-btn {
  border-radius: 999px;
  opacity: 0;
  pointer-events: none;
  transition: opacity 140ms ease, background-color 120ms ease;
}
.omnimux-assets-list-actions .omnimux-assets-list-add-btn[data-added="true"],
.omnimux-assets-list-row:hover .omnimux-assets-list-actions .omnimux-assets-list-add-btn,
.omnimux-assets-list-row:focus-within .omnimux-assets-list-actions .omnimux-assets-list-add-btn,
.omnimux-assets-list-row[data-menu-open="true"] .omnimux-assets-list-actions .omnimux-assets-list-add-btn {
  opacity: 1;
  pointer-events: auto;
}
.omnimux-assets-list-actions .omnimux-assets-list-more-btn {
  opacity: 0.45;
  transition: opacity 140ms ease, background-color 120ms ease, color 120ms ease;
}
.omnimux-assets-list-row:hover .omnimux-assets-list-actions .omnimux-assets-list-more-btn,
.omnimux-assets-list-row:focus-within .omnimux-assets-list-actions .omnimux-assets-list-more-btn,
.omnimux-assets-list-row[data-menu-open="true"] .omnimux-assets-list-actions .omnimux-assets-list-more-btn {
  opacity: 1;
}
.omnimux-assets-list-more-menu {
  position: fixed;
  top: var(--assets-menu-top, 0px);
  left: var(--assets-menu-left, 0px);
  z-index: 260;
  min-width: 156px;
  padding: 4px;
  border-radius: 10px;
  background: var(--dsw-alias-bg-layer-2);
  border: 1px solid var(--dsw-alias-border-l2);
  box-shadow: var(--dsw-shadow-lv3);
  display: flex;
  flex-direction: column;
  gap: 2px;
  box-sizing: border-box;
  animation: omnimux-assets-menu-enter var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)) forwards;
}
.omnimux-assets-list-more-menu .omnimux-assets-list-menu-item {
  width: 100%;
  justify-content: flex-start;
  height: 30px;
  padding: 0 8px;
  border-radius: 6px;
  font-size: 12px;
  font-weight: 400;
  color: var(--dsw-alias-label-primary);
}
.omnimux-assets-list-more-menu .omnimux-assets-list-menu-item:hover:not(:disabled):not([aria-disabled="true"]) {
  background: var(--dsw-alias-interactive-bg-hover);
}
.omnimux-assets-list-more-menu .omnimux-assets-list-menu-item--danger {
  color: var(--dsw-alias-state-error-primary);
}
.omnimux-assets-list-more-menu .omnimux-assets-list-menu-item--danger:hover:not(:disabled):not([aria-disabled="true"]) {
  background: var(--dsw-alias-interactive-bg-hover-danger);
  color: var(--dsw-alias-state-error-primary);
}
.omnimux-assets-list-menu-sep {
  height: 1px;
  margin: 3px 6px;
  background: var(--dsw-alias-border-l1);
}
.omnimux-assets-list-preview-popover {
  position: fixed;
  top: var(--assets-preview-top, 0px);
  left: var(--assets-preview-left, 0px);
  z-index: 270;
  padding: 6px;
  border-radius: 12px;
  background: var(--dsw-alias-bg-layer-2);
  border: 1px solid var(--dsw-alias-border-l2);
  box-shadow: var(--dsw-shadow-lv3);
  pointer-events: none;
  display: flex;
  flex-direction: column;
  gap: 6px;
  box-sizing: border-box;
  animation: omnimux-assets-menu-enter var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)) forwards;
}
.omnimux-assets-list-preview-img {
  display: block;
  max-width: 340px;
  max-height: 340px;
  width: auto;
  height: auto;
  border-radius: 6px;
  background: var(--dsw-alias-bg-module-platform);
  object-fit: contain;
}
.omnimux-assets-list-preview-caption {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  max-width: 340px;
  padding: 0 2px;
  font-size: 12px;
  line-height: 16px;
  color: var(--dsw-alias-label-secondary);
}
.omnimux-assets-list-preview-title {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-weight: 500;
  color: var(--dsw-alias-label-primary);
}
.omnimux-assets-list-preview-type {
  flex: none;
  font-size: 12px;
  color: var(--dsw-alias-label-tertiary);
}
.omnimux-assets-selection {
  flex: none;
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 8px 20px;
  font-size: 13px;
  background: var(--dsw-alias-bg-module-platform);
  border-bottom: 1px solid var(--dsw-alias-border-l2);
  animation: omnimux-assets-fade-in var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)) forwards;
}
.omnimux-assets-selection-actions {
  margin-left: auto;
  display: flex;
  gap: 8px;
  align-items: center;
}
.omnimux-assets-error {
  position: fixed;
  top: 24px;
  left: 50%;
  transform: translateX(-50%);
  z-index: 99999;
  max-width: min(560px, calc(100vw - 48px));
  margin: 0;
  padding: 10px 16px;
  border-radius: 10px;
  border: 1px solid var(--dsw-alias-state-error-primary);
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-state-error-primary);
  font-size: 13px;
  font-weight: 500;
  line-height: 1.5;
  box-shadow: var(--dsw-shadow-lv3);
  pointer-events: none;
  animation: omnimux-assets-fade-in var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)) forwards;
}
.omnimux-assets-form .omnimux-assets-error {
  position: static;
  top: auto;
  left: auto;
  transform: none;
  max-width: none;
  padding: 6px 0;
  border: none;
  background: transparent;
  box-shadow: none;
  font-size: 12px;
  font-weight: 400;
  pointer-events: auto;
}
.omnimux-generations-toast {
  position: fixed;
  top: 24px;
  left: 50%;
  transform: translateX(-50%);
  z-index: 99999;
  max-width: min(560px, calc(100vw - 48px));
  margin: 0;
  padding: 10px 16px;
  border-radius: 10px;
  border: 1px solid var(--dsw-alias-state-error-primary);
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-state-error-primary);
  font-size: 13px;
  font-weight: 500;
  line-height: 1.5;
  box-shadow: var(--dsw-shadow-lv3);
  pointer-events: none;
  animation: omnimux-assets-fade-in var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)) forwards;
}
.omnimux-assets-body {
  width: 100%;
  box-sizing: border-box;
  min-height: 0;
  display: flex;
}
.omnimux-assets-main {
  width: 100%;
  box-sizing: border-box;
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
  padding: 16px 20px;
}
/* 公共的分类行自带 12px 上内边距；main 的上内边距叠加上去会让公共比其余三个页签多 16px（见 specs/assets-public-nav-breathing-parity.spec.md）。 */
.omnimux-assets-main:has(> .omnimux-assets-cloud) {
  padding-top: 0;
}
/* 列数由脚本按容器宽度算好、封顶 5 列后写在 data-columns 上（见 grid-columns.js），
   公共分类瀑布流容器横向 flex，每一列再纵向堆卡片。 */
.omnimux-assets-grid {
  display: flex;
  align-items: flex-start;
  gap: 16px;
}
.omnimux-assets-masonry-col {
  flex: 1 1 0;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 16px;
}
/* 本地资产、文件夹浏览与产品库共用等高横版网格（16:10 托盘规范）：
   常规桌面宽屏稳定呈现 4–5 列，同排展台严格齐平。 */
.omnimux-assets-local-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(220px, 100%), 1fr));
  column-gap: 16px;
  row-gap: 20px;
  align-items: start;
  width: 100%;
}
.omnimux-assets-empty {
  border: 1px dashed var(--dsw-alias-border-l4);
  border-radius: 12px;
  min-height: 160px;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
  color: var(--dsw-alias-label-tertiary);
  font-size: 13px;
}
.omnimux-assets-empty p { margin: 0; }
.omnimux-assets-card {
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 12px;
  overflow: hidden;
  cursor: pointer;
  background: var(--dsw-alias-bg-base);
  display: flex;
  flex-direction: column;
}
.omnimux-assets-card[aria-selected="true"] {
  border-color: var(--dsw-alias-label-primary);
}
.omnimux-assets-card-thumb {
  min-height: 112px;
  background: var(--dsw-alias-bg-module-platform);
  position: relative;
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--dsw-alias-label-tertiary);
  overflow: hidden;
}
.omnimux-assets-card-thumb:has(.omnimux-assets-card-media),
.omnimux-assets-card-thumb:has(.omnimux-assets-card-video) {
  min-height: 0;
  display: block;
}
/* ── 本地 / 钻取浏览 / AI 生成统一 16:10 横版托盘式卡片规范 ──
   去重框底栏：取消整卡外框与底色，展台与底栏分离；底栏直接落在页面底色上。
   选择器保持高于 dsh-ui-kit MediaCard.module.css 的 :hover (0,4,0) 特异性，并排除公共云端卡片与骨架。 */
.omnimux-assets-card:not(.omnimux-assets-cloud-card):not(.omnimux-assets-cloud-skeleton),
.omnimux-assets-card.omnimux-assets-card--tray {
  border: none;
  border-radius: 12px;
  overflow: visible;
  background: transparent;
  box-shadow: none;
  gap: 8px;
  min-width: 0;
}
.omnimux-assets-card:not(.omnimux-assets-cloud-card):not(.omnimux-assets-cloud-skeleton):hover,
.omnimux-assets-card:not(.omnimux-assets-cloud-card):not(.omnimux-assets-cloud-skeleton)[aria-selected="true"],
.omnimux-assets-card.omnimux-assets-card--tray:hover:not(.omnimux-assets-cloud-card):not(.omnimux-assets-cloud-skeleton),
.omnimux-assets-card.omnimux-assets-card--tray:focus-within:not(.omnimux-assets-cloud-card):not(.omnimux-assets-cloud-skeleton),
.omnimux-assets-card.omnimux-assets-card--tray[aria-selected="true"]:not(.omnimux-assets-cloud-card):not(.omnimux-assets-cloud-skeleton),
.omnimux-assets-stage .omnimux-assets-card.omnimux-assets-card--tray:hover:not(.omnimux-assets-cloud-card):not(.omnimux-assets-cloud-skeleton),
.omnimux-assets-stage .omnimux-assets-card.omnimux-assets-card--tray[aria-selected="true"]:not(.omnimux-assets-cloud-card):not(.omnimux-assets-cloud-skeleton) {
  border: none;
  border-color: transparent;
  box-shadow: none;
  background: transparent;
  overflow: visible;
}
/* 独立 16:10 圆角展台容器：统一呼吸内边距 8px，柔和中性次级底色（亮/暗双主题自然分离）。 */
.omnimux-assets-card:not(.omnimux-assets-cloud-card):not(.omnimux-assets-cloud-skeleton) [class*="coverWrapper"] {
  aspect-ratio: 16 / 10;
  width: 100%;
  border-radius: 12px;
  overflow: hidden;
  position: relative;
  background: var(--dsw-alias-bg-module-platform, var(--dsw-alias-bg-layer-1));
}
.omnimux-assets-card:not(.omnimux-assets-cloud-card):not(.omnimux-assets-cloud-skeleton) .omnimux-assets-card-thumb,
.omnimux-assets-card:not(.omnimux-assets-cloud-card):not(.omnimux-assets-cloud-skeleton) .omnimux-assets-card-thumb:has(.omnimux-assets-card-media),
.omnimux-assets-card:not(.omnimux-assets-cloud-card):not(.omnimux-assets-cloud-skeleton) .omnimux-assets-card-thumb:has(.omnimux-assets-card-video) {
  aspect-ratio: 16 / 10;
  width: 100%;
  height: 100%;
  min-height: 0;
  padding: 8px;
  box-sizing: border-box;
  border-radius: 12px;
  position: relative;
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
  background: var(--dsw-alias-bg-module-platform, var(--dsw-alias-bg-layer-1));
  box-shadow: inset 0 0 0 1px var(--dsw-alias-border-l1);
  transition: box-shadow 0.15s ease;
}
.omnimux-assets-card:not(.omnimux-assets-cloud-card):not(.omnimux-assets-cloud-skeleton):hover .omnimux-assets-card-thumb,
.omnimux-assets-card:not(.omnimux-assets-cloud-card):not(.omnimux-assets-cloud-skeleton):focus-within .omnimux-assets-card-thumb {
  box-shadow: inset 0 0 0 1px var(--dsw-alias-border-l3);
}
.omnimux-assets-card:not(.omnimux-assets-cloud-card):not(.omnimux-assets-cloud-skeleton)[aria-selected="true"] .omnimux-assets-card-thumb {
  box-shadow: inset 0 0 0 2px var(--dsw-alias-brand-primary);
}
@keyframes omnimux-assets-locate-pulse {
  0% {
    box-shadow: 0 0 0 0 var(--dsw-alias-brand-primary), var(--dsw-shadow-lv2);
  }
  40% {
    box-shadow: 0 0 0 3px var(--dsw-alias-brand-primary), var(--dsw-shadow-lv2);
  }
  100% {
    box-shadow: 0 0 0 2px var(--dsw-alias-brand-primary), var(--dsw-shadow-lv2);
  }
}
.omnimux-assets-card:not(.omnimux-assets-cloud-card):not(.omnimux-assets-cloud-skeleton)[data-highlighted="true"] [class*="coverWrapper"] {
  box-shadow: 0 0 0 2px var(--dsw-alias-brand-primary), var(--dsw-shadow-lv2);
  animation: omnimux-assets-locate-pulse 0.8s var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
}
.omnimux-assets-card:not(.omnimux-assets-cloud-card):not(.omnimux-assets-cloud-skeleton)[data-highlighted="true"] .omnimux-assets-card-thumb {
  box-shadow: inset 0 0 0 2px var(--dsw-alias-brand-primary);
}
/* 全类型媒体统一等比完整居中呈现（不裁切角色/横图/方图/视频），带独立 8px 内圆角。 */
.omnimux-assets-card:not(.omnimux-assets-cloud-card):not(.omnimux-assets-cloud-skeleton) .omnimux-assets-card-media,
.omnimux-assets-card:not(.omnimux-assets-cloud-card):not(.omnimux-assets-cloud-skeleton) .omnimux-assets-card-video {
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
.omnimux-assets-card:not(.omnimux-assets-cloud-card):not(.omnimux-assets-cloud-skeleton):hover .omnimux-assets-card-media,
.omnimux-assets-card:not(.omnimux-assets-cloud-card):not(.omnimux-assets-cloud-skeleton):hover .omnimux-assets-card-video {
  transform: scale(1.015);
}
@media (prefers-reduced-motion: reduce) {
  .omnimux-assets-card:not(.omnimux-assets-cloud-card):not(.omnimux-assets-cloud-skeleton):hover .omnimux-assets-card-media,
  .omnimux-assets-card:not(.omnimux-assets-cloud-card):not(.omnimux-assets-cloud-skeleton):hover .omnimux-assets-card-video {
    transform: none;
  }
}
/* 无封面 / 文档 / 文件夹：居中克制图标托座，消除大面积空白压迫感。 */
.omnimux-assets-card-placeholder {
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
/* 本地视频封面播放提示徽标（光学右偏 1px 居中三角形）。 */
.omnimux-assets-card-video-play {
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
.omnimux-assets-card-video-play svg {
  margin-left: 2px;
}
/* 上传中态：托盘中央圆环进度指示。 */
.omnimux-assets-card-progress {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
}
.omnimux-assets-card-progress-ring {
  position: relative;
  width: 40px;
  height: 40px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}
.omnimux-assets-card-progress-ring svg {
  transform: rotate(-90deg);
}
.omnimux-assets-card-progress-track {
  stroke: var(--dsw-alias-border-l3);
}
.omnimux-assets-card-progress-arc {
  stroke: var(--dsw-alias-label-primary);
  transition: stroke-dashoffset 0.2s ease;
}
.omnimux-assets-card-progress-pct {
  position: absolute;
  font-size: 12px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  color: var(--dsw-alias-label-primary);
}
.omnimux-assets-card-media {
  width: 100%;
  height: auto;
  display: block;
}
.omnimux-assets-card-video {
  width: 100%;
  height: auto;
  display: block;
  background: var(--dsw-alias-bg-module-platform);
}
.omnimux-assets-badge,
.omnimux-assets-stage .omnimux-assets-badge {
  position: absolute;
  top: 10px;
  right: 10px;
  height: 22px;
  box-sizing: border-box;
  font-size: 12px;
  line-height: 20px;
  padding: 0 8px;
  border-radius: 999px;
  background: var(--dsw-alias-bg-base);
  border: 1px solid var(--dsw-alias-border-l2);
  color: var(--dsw-alias-label-secondary);
  z-index: 1;
}
/* 展台右上角：快捷动作（加入会话 / 打开文件位置）与类型角标并排右对齐，不遮挡画面主体。 */
.omnimux-assets-card-corner {
  position: absolute;
  top: 10px;
  right: 10px;
  display: flex;
  align-items: center;
  gap: 6px;
  z-index: 2;
}
.omnimux-assets-card-corner .omnimux-assets-badge,
.omnimux-assets-stage .omnimux-assets-card-corner .omnimux-assets-badge {
  position: static;
  top: auto;
  right: auto;
  z-index: auto;
}
.omnimux-assets-card-corner .omnimux-assets-quick-add {
  opacity: 0;
  pointer-events: none;
}
.omnimux-assets-card-corner .omnimux-assets-quick-add,
.omnimux-assets-card-corner .omnimux-assets-quick-add:hover,
.omnimux-assets-card-corner .omnimux-assets-quick-add:active {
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
.omnimux-assets-card:hover .omnimux-assets-card-corner .omnimux-assets-quick-add,
.omnimux-assets-card:focus-within .omnimux-assets-card-corner .omnimux-assets-quick-add,
.omnimux-assets-card-corner .omnimux-assets-quick-add:hover,
.omnimux-assets-card-corner .omnimux-assets-quick-add:focus-visible,
.omnimux-assets-card-corner .omnimux-assets-quick-add[data-added="true"] {
  opacity: 1;
  pointer-events: auto;
}
.omnimux-assets-card-corner .omnimux-assets-quick-add:hover:not(:disabled):not([aria-disabled="true"]) {
  background: var(--dsw-alias-button-primary-fill);
  border-color: var(--dsw-alias-button-primary-fill);
  color: var(--dsw-alias-label-primary-foreground);
}
.omnimux-assets-card-corner .omnimux-assets-reveal {
  opacity: 0;
}
.omnimux-assets-card-corner .omnimux-assets-reveal,
.omnimux-assets-card-corner .omnimux-assets-reveal:hover,
.omnimux-assets-card-corner .omnimux-assets-reveal:active {
  width: 24px;
  min-width: 24px;
  height: 24px;
  min-height: 24px;
  padding: 0;
  border-radius: 6px;
  background: var(--dsw-alias-bg-base);
  border: 1px solid var(--dsw-alias-border-l2);
  color: var(--dsw-alias-label-secondary);
  transition: opacity 0.15s ease, color 0.15s ease, border-color 0.15s ease, background-color 0.15s ease;
}
/* 悬停卡片才浮现；键盘进入卡片或聚焦按钮时同样可见，不牺牲可达性。 */
.omnimux-assets-card:hover .omnimux-assets-card-corner .omnimux-assets-reveal,
.omnimux-assets-card:focus-within .omnimux-assets-card-corner .omnimux-assets-reveal,
.omnimux-assets-card-corner .omnimux-assets-reveal:hover:not(:disabled):not([aria-disabled="true"]),
.omnimux-assets-card-corner .omnimux-assets-reveal:focus-visible {
  opacity: 1;
  background: var(--dsw-alias-bg-base);
  border-color: var(--dsw-alias-border-l4);
  color: var(--dsw-alias-label-primary);
}
.omnimux-assets-missing {
  position: absolute;
  bottom: 10px;
  left: 10px;
  font-size: 12px;
  line-height: 16px;
  padding: 1px 7px;
  border-radius: 6px;
  background: var(--dsw-alias-bg-base);
  border: 1px solid var(--dsw-alias-border-l2);
  color: var(--dsw-alias-state-warn-primary);
  z-index: 2;
}
.omnimux-assets-card-body {
  padding: 10px 12px 12px;
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-height: 48px;
}
/* 无框紧凑底栏：直接落在页面底色上，与托盘左右光学对齐。 */
.omnimux-assets-card:not(.omnimux-assets-cloud-card):not(.omnimux-assets-cloud-skeleton) [class*="MediaCard-body"],
.omnimux-assets-card:not(.omnimux-assets-cloud-card):not(.omnimux-assets-cloud-skeleton) .omnimux-assets-card-body {
  padding: 0 2px;
  min-height: 0;
  gap: 2px;
  background: transparent;
}
.omnimux-assets-card:not(.omnimux-assets-cloud-card):not(.omnimux-assets-cloud-skeleton) [class*="MediaCard-title"] {
  overflow: visible;
  font-size: 13px;
  font-weight: 500;
  line-height: 20px;
}
.omnimux-assets-card:not(.omnimux-assets-cloud-card):not(.omnimux-assets-cloud-skeleton) [class*="MediaCard-subtitle"] {
  font-size: 12px;
  line-height: 16px;
  color: var(--dsw-alias-label-tertiary);
  font-variant-numeric: tabular-nums;
}
.omnimux-assets-card-head {
  display: flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
  min-height: 24px;
}
.omnimux-assets-card-title {
  flex: 1 1 auto;
  min-width: 0;
  font-size: 13px;
  font-weight: 500;
  line-height: 20px;
  color: var(--dsw-alias-label-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.omnimux-assets-card-more {
  flex: none;
  display: inline-flex;
  align-items: center;
}
.omnimux-assets-card-more-btn {
  width: 24px;
  min-width: 24px;
  height: 24px;
  min-height: 24px;
  padding: 0;
  color: var(--dsw-alias-label-tertiary);
  opacity: 0.72;
  transition: opacity 0.14s ease, color 0.14s ease, background-color 0.14s ease;
}
.omnimux-assets-card:hover .omnimux-assets-card-more-btn,
.omnimux-assets-card:focus-within .omnimux-assets-card-more-btn,
.omnimux-assets-card-more-btn[aria-expanded="true"] {
  opacity: 1;
  color: var(--dsw-alias-label-secondary);
}
.omnimux-assets-card-more-btn:hover,
.omnimux-assets-card-more-btn[aria-expanded="true"] {
  color: var(--dsw-alias-label-primary);
}
.omnimux-assets-card-desc {
  font-size: 12px;
  line-height: 16px;
  color: var(--dsw-alias-label-tertiary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.omnimux-assets-card-actions {
  display: flex;
  gap: 8px;
  margin-top: 6px;
}
.omnimux-assets-stage .omnimux-assets-card-thumb .omnimux-assets-check {
  opacity: 0;
}
.omnimux-assets-stage .omnimux-assets-card-thumb .omnimux-assets-check,
.omnimux-assets-stage .omnimux-assets-card-thumb .omnimux-assets-check:hover,
.omnimux-assets-stage .omnimux-assets-card-thumb .omnimux-assets-check:active {
  position: absolute;
  top: 10px;
  left: 10px;
  width: 22px;
  min-width: 22px;
  height: 22px;
  min-height: 22px;
  border-radius: 50%;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 0;
  cursor: pointer;
  z-index: 3;
  transform: none;
  transition: opacity 0.15s ease, border-color 0.15s ease;
  border: 1px solid var(--dsw-alias-border-l4);
  background: var(--dsw-alias-bg-base);
  color: inherit;
}
.omnimux-assets-stage .omnimux-assets-card-thumb .omnimux-assets-check:hover {
  border-color: var(--dsw-alias-label-primary);
}
.omnimux-assets-stage .omnimux-assets-card-thumb .omnimux-assets-check[data-selected="true"],
.omnimux-assets-stage .omnimux-assets-card-thumb .omnimux-assets-check[data-selected="true"]:hover {
  opacity: 1;
  border: none;
  background: var(--dsw-alias-button-primary-fill);
  color: var(--dsw-alias-label-primary-foreground);
}
.omnimux-assets-focusable:focus-visible {
  outline: 2px solid var(--dsw-alias-label-primary);
  outline-offset: 2px;
  border-radius: 8px;
}
.omnimux-assets-focusable:hover { border-color: var(--dsw-alias-border-l4); }
.omnimux-assets-stage .omnimux-assets-focusable:hover .omnimux-assets-check,
.omnimux-assets-stage .omnimux-assets-focusable:focus-within .omnimux-assets-check,
.omnimux-assets-stage .omnimux-assets-card-thumb .omnimux-assets-check:hover,
.omnimux-assets-stage .omnimux-assets-card-thumb .omnimux-assets-check:focus-visible { opacity: 1; }
.omnimux-assets-browse { display: flex; flex-direction: column; gap: 12px; min-height: 100%; }
.omnimux-assets-crumbs {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  align-items: center;
  font-size: 13px;
}
.omnimux-assets-crumb-edit {
  color: var(--dsw-alias-label-secondary);
  display: inline-flex;
  align-items: center;
  justify-content: center;
}
.omnimux-assets-crumb-edit:hover {
  color: var(--dsw-alias-label-primary);
}
.omnimux-assets-detail-dialog-body {
  display: flex;
  flex-direction: column;
  gap: 14px;
  font-size: 13px;
  padding: 4px 0;
}
.omnimux-assets-detail-field {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.omnimux-assets-crumb {
  display: inline-flex;
  gap: 6px;
  align-items: center;
}
.omnimux-assets-crumb-sep { color: var(--dsw-alias-label-tertiary); }
.omnimux-assets-muted {
  margin: 0;
  font-size: 13px;
  color: var(--dsw-alias-label-tertiary);
}
.omnimux-assets-detail {
  flex: none;
  width: 320px;
  overflow: auto;
  border-left: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-base);
  display: flex;
  flex-direction: column;
}
.omnimux-assets-detail-header {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 14px;
  border-bottom: 1px solid var(--dsw-alias-border-l2);
}
.omnimux-assets-detail-title {
  margin: 0;
  flex: 1;
  font-size: 13px;
  font-weight: 600;
}
.omnimux-assets-detail-body {
  padding: 14px;
  display: flex;
  flex-direction: column;
  gap: 12px;
  font-size: 13px;
}
.omnimux-assets-textarea {
  width: 100%;
  min-height: 96px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 8px;
  padding: 6px 8px;
  resize: vertical;
  color: inherit;
  background: inherit;
  font: inherit;
  box-sizing: border-box;
}
.omnimux-assets-cite { font-size: 12px; }
.omnimux-assets-drop {
  width: 100%;
  min-height: 128px;
  border: 1px dashed var(--dsw-alias-border-l4);
  border-radius: 12px;
  background: transparent;
  color: var(--dsw-alias-label-tertiary);
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
  font-size: 13px;
  padding: 16px;
  box-sizing: border-box;
}
.omnimux-assets-drop-actions {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
  justify-content: center;
}
.omnimux-assets-filelist {
  margin: 10px 0 0;
  padding: 0;
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.omnimux-assets-filelist li {
  display: flex;
  gap: 8px;
  font-size: 12px;
  color: var(--dsw-alias-label-secondary);
  align-items: center;
}
.omnimux-assets-filelist-name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.omnimux-assets-folder-badge {
  font-size: 12px;
  color: var(--dsw-alias-label-tertiary);
}
.omnimux-assets-tags { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 8px; }
.omnimux-assets-tag {
  font-size: 12px;
  padding: 2px 8px;
  border-radius: 999px;
  background: var(--dsw-alias-bg-module-platform);
  display: inline-flex;
  align-items: center;
  gap: 4px;
}
.omnimux-assets-form { display: flex; flex-direction: column; gap: 12px; }
.omnimux-assets-name-row {
  display: flex;
  align-items: center;
  gap: 8px;
}
.omnimux-assets-at {
  color: var(--dsw-alias-label-tertiary);
  font-size: 18px;
}
.omnimux-assets-name-field { flex: 1; min-width: 0; }
.omnimux-assets-type-row {
  display: flex;
  align-items: center;
  gap: 8px;
}
.omnimux-assets-type-sep {
  width: 1px;
  height: 16px;
  background: var(--dsw-alias-border-l2);
  flex: none;
}
.omnimux-assets-desc-field { flex: 1; min-width: 0; }
/* ── 表单输入「双重边框」防御 ──
   dsh-ui-kit 的 InputField 由外层 .dshUk-InputField-control 绘制圆角边框，并用
   :focus-within 绘制聚焦环；内部原生 <input> 自身不应再出现任何边框或轮廓。
   AddAssetDialog 打开时用 useEffect 立即 focus 名称输入框，命中全局
   :focus-visible（带 !important），其权重高于 Kit 的 .input{outline:none}，
   于是外层圆角框内又多出一个直角 outline，形成「两个框」。
   此处用同等 !important + 更高选择器权重（.omnimux-assets-form input:focus-visible
   = 0,2,1 > :focus-visible = 0,1,0）做防御性重置，确保全局样式与浏览器默认样式都无法再叠加。 */
.omnimux-assets-form input:focus,
.omnimux-assets-form input:focus-visible,
.omnimux-assets-form textarea:focus,
.omnimux-assets-form textarea:focus-visible,
.omnimux-assets-form select:focus,
.omnimux-assets-form select:focus-visible {
  outline: none !important;
  outline-offset: 0 !important;
  box-shadow: none !important;
}
.omnimux-assets-form [class*="InputField-control"] input,
.omnimux-assets-form [class*="SearchField-root"] input {
  border: none !important;
  outline: none !important;
  box-shadow: none !important;
}
.omnimux-assets-icon {
  flex: none;
  display: inline-block;
  vertical-align: middle;
}
.omnimux-assets-modal-backdrop {
  position: fixed;
  inset: 0;
  background: var(--dsw-alias-bg-mask-1);
  backdrop-filter: blur(16px);
  -webkit-backdrop-filter: blur(16px);
  z-index: 200;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
  animation: omnimux-assets-fade-in 140ms ease;
}
@keyframes omnimux-assets-fade-in {
  from { opacity: 0; }
  to { opacity: 1; }
}
@keyframes omnimux-assets-zoom-in {
  from { opacity: 0; transform: scale(0.96); }
  to { opacity: 1; transform: scale(1); }
}
@keyframes omnimux-assets-menu-enter {
  from { opacity: 0.94; transform: translateY(-4px) scale(0.985); }
  to { opacity: 1; transform: translateY(0) scale(1); }
}
@keyframes omnimux-assets-notice-enter {
  from { opacity: 0.92; transform: translate(-50%, -6px); }
  to { opacity: 1; transform: translate(-50%, 0); }
}
.omnimux-assets-modal-wrapper {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 100%;
  max-width: 860px;
}
.omnimux-assets-modal-close-external,
.omnimux-modal-close-btn {
  position: absolute;
  width: 36px;
  height: 36px;
  border-radius: 50%;
  background: var(--dsw-alias-bg-layer-2);
  border: 1px solid var(--dsw-alias-border-l1);
  color: var(--dsw-alias-label-secondary);
  display: flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  transition: background 140ms ease, color 140ms ease, transform 120ms ease, border-color 140ms ease;
  z-index: 100002;
  pointer-events: auto;
  box-shadow: 0 4px 16px var(--dsw-alias-bg-base);
  box-sizing: border-box;
  padding: 0;
}
.omnimux-assets-modal-close-external:hover,
.omnimux-modal-close-btn:hover {
  background: var(--dsw-alias-bg-layer-3);
  color: var(--dsw-alias-label-primary);
  border-color: var(--dsw-alias-border-l2);
  transform: scale(1.08);
}
.omnimux-assets-modal-close-external:active,
.omnimux-modal-close-btn:active {
  transform: scale(0.96);
}
.omnimux-assets-modal-close-external svg,
.omnimux-modal-close-btn svg {
  pointer-events: none;
  display: block;
}
.omnimux-assets-modal-close-external.is-external,
.omnimux-modal-close-btn.is-external {
  top: 0px;
  right: -50px;
}
@media (max-width: 1280px) {
  .omnimux-assets-modal-close-external.is-external,
  .omnimux-modal-close-btn.is-external {
    top: 14px;
    right: 14px;
    background: var(--dsw-alias-bg-layer-3);
  }
}
.omnimux-assets-modal-container {
  position: relative;
  display: flex;
  flex-direction: column;
  width: 100%;
  max-width: 860px;
  max-height: 85vh;
  border-radius: 16px;
  overflow: hidden;
  background: var(--dsw-alias-bg-base);
  border: 1px solid var(--dsw-alias-border-l2);
  box-shadow: 0 16px 48px var(--dsw-alias-bg-mask-1);
  animation: omnimux-assets-zoom-in 140ms ease;
}
.omnimux-assets-modal-header {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 18px;
  border-bottom: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-module-platform, var(--dsw-alias-bg-base));
}
.omnimux-assets-modal-header-left {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.omnimux-assets-modal-title {
  margin: 0;
  font-size: 15px;
  font-weight: 600;
  color: var(--dsw-alias-label-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.omnimux-assets-modal-badge {
  font-size: 12px;
  line-height: 16px;
  padding: 1px 7px;
  border-radius: 999px;
  background: var(--dsw-alias-bg-layer-1, var(--dsw-alias-bg-base));
  border: 1px solid var(--dsw-alias-border-l3);
  color: var(--dsw-alias-label-secondary);
  font-weight: 500;
}
.omnimux-assets-modal-close {
  flex: none;
  width: 32px !important;
  height: 32px !important;
  border-radius: 50% !important;
  background: var(--dsw-alias-bg-layer-2) !important;
  border: 1px solid var(--dsw-alias-border-l1) !important;
  color: var(--dsw-alias-label-secondary) !important;
  display: flex !important;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  transition: background 140ms ease, color 140ms ease, transform 120ms ease, border-color 140ms ease !important;
  box-shadow: 0 2px 8px var(--dsw-alias-bg-base);
}
.omnimux-assets-modal-close:hover {
  background: var(--dsw-alias-bg-layer-3) !important;
  color: var(--dsw-alias-label-primary) !important;
  border-color: var(--dsw-alias-border-l2) !important;
  transform: scale(1.08) !important;
}
.omnimux-assets-modal-close:active {
  transform: scale(0.96) !important;
}
.omnimux-assets-modal-body {
  flex: 1;
  min-height: 240px;
  max-height: calc(85vh - 120px);
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--dsw-alias-bg-layer-1, var(--dsw-alias-bg-base));
  overflow: hidden;
  position: relative;
}
.omnimux-assets-modal-media-wrap {
  width: 100%;
  height: 100%;
  max-height: calc(85vh - 120px);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 16px;
  box-sizing: border-box;
}
.omnimux-assets-modal-image {
  max-width: 100%;
  max-height: calc(85vh - 152px);
  object-fit: contain;
  border-radius: 8px;
  display: block;
}
.omnimux-assets-modal-video {
  max-width: 100%;
  max-height: calc(85vh - 152px);
  border-radius: 8px;
  background: var(--dsw-alias-bg-module-platform);
  display: block;
}
/* A voice has no picture to zoom, so the preview centers an artwork plinth
   above a responsive player pill with dark color-scheme support in dark mode. */
.omnimux-assets-modal-audio-stage {
  flex-direction: column;
  gap: 18px;
  padding: 32px 24px;
}
.omnimux-assets-modal-audio-artwork {
  width: 72px;
  height: 72px;
  border-radius: 18px;
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--dsw-alias-bg-module-platform);
  border: 1px solid var(--dsw-alias-border-l2);
  color: var(--dsw-alias-label-secondary);
}
.omnimux-assets-modal-audio {
  width: min(440px, 100%);
  border-radius: 28px;
  background: var(--dsw-alias-bg-module-platform);
}
body[data-ds-dark-theme] .omnimux-assets-modal-audio {
  color-scheme: dark;
}
/* A text asset is read, not zoomed: the body scrolls instead of the dialog. */
.omnimux-assets-modal-text-wrap {
  width: 100%;
  height: 100%;
  max-height: calc(85vh - 120px);
  overflow-y: auto;
  padding: 4px 20px 20px;
  box-sizing: border-box;
}
.omnimux-assets-modal-text {
  margin: 0;
  font-size: 13px;
  line-height: 21px;
  color: var(--dsw-alias-label-secondary);
  white-space: pre-wrap;
  word-break: break-word;
}
.omnimux-assets-modal-unsupported {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 12px;
  padding: 40px 24px;
  text-align: center;
  color: var(--dsw-alias-label-tertiary);
}
.omnimux-assets-modal-unsupported-icon {
  color: var(--dsw-alias-label-secondary);
}
.omnimux-assets-modal-unsupported-text {
  margin: 0;
  font-size: 14px;
  color: var(--dsw-alias-label-secondary);
}
.omnimux-assets-modal-unsupported-filename {
  font-size: 12px;
  color: var(--dsw-alias-label-tertiary);
}
.omnimux-assets-modal-footer {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px 16px;
  padding: 10px 18px;
  border-top: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-module-platform, var(--dsw-alias-bg-base));
}
.omnimux-assets-modal-variants {
  display: flex;
  min-width: 0;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px;
}
/* Preserve a usable target when the preview fits a narrow viewport. */
@media (max-width: 480px) {
  .omnimux-assets-modal-footer button {
    min-inline-size: 44px;
    min-block-size: 44px;
  }
  .omnimux-assets-modal-actions {
    flex-wrap: wrap;
    max-inline-size: 100%;
  }
}
.omnimux-assets-modal-path {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--dsw-alias-label-tertiary);
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.omnimux-assets-modal-path-label {
  font-weight: 500;
  color: var(--dsw-alias-label-secondary);
}
.omnimux-assets-modal-path-text {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.omnimux-assets-modal-actions {
  flex: none;
  display: flex;
  align-items: center;
  gap: 8px;
}
/* The modal's half of the cloud -> local bridge. The scoped selector is what
   outranks the kit's own outline-button rule; 已保存 then reads as a filled
   plate, so a reopened preview still shows the row as done. */
.omnimux-assets-modal-actions .omnimux-assets-modal-save[aria-pressed="true"] {
  background: var(--dsw-alias-label-primary);
  border-color: var(--dsw-alias-label-primary);
  color: var(--dsw-alias-label-primary-foreground);
}
.omnimux-assets-file-table, .omnimux-assets-artifact-table {
  width: 100%;
}
.omnimux-assets-th-file-name {
  width: 40%;
}
.omnimux-assets-th-artifact-name {
  width: 34%;
}
.omnimux-assets-clickable-row {
  cursor: pointer;
}
.omnimux-assets-cell-file-title {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  max-width: 100%;
}
.omnimux-assets-cell-ellipsis {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.omnimux-assets-cell-dir-arrow {
  display: inline-flex;
  color: var(--dsw-alias-label-secondary);
}
.omnimux-assets-mapping-invalid {
  margin: 0;
  font-size: 12px;
  line-height: 18px;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  color: var(--dsw-alias-state-warn-primary);
}

/* ---- cloud assets -------------------------------------------------------
   The cloud tab reuses the local card. What it adds is the two-level
   navigation, a fixed tile ratio that stops the grid from reflowing as covers
   load, the scroll container, and the top-right control that mounts a card into
   the conversation. Colour stays neutral end to end: the selected chip is inked
   with the label colour — a white pill with black text on the dark theme, the
   reverse on the light one — never with a brand accent. The two rows also sit
   the same distance from the content under them: this nav carries 20px of bottom
   padding, which together with the 10px gap of the cloud stack equals the local
   path's 14px of bottom padding plus the 16px top padding of
   .omnimux-assets-main. */

.omnimux-assets-cloud {
  width: 100%;
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  min-height: 0;
  gap: 10px;
}
.omnimux-assets-cloud-nav {
  display: flex;  flex-direction: column;
  gap: 8px;
  flex: 0 0 auto;
  padding: 12px 0 20px;
}
/* 云端的一级/二级分类行吸附在一级工具栏正下方（骨架契约 §二·补）。 */
.omnimux-assets-cloud-nav.omx-stage-sticky {
  top: var(--stage-rail-h, 0px);
}
.omnimux-assets-cloud-nav-row,
.omnimux-assets-cloud-subnav {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}
.omnimux-assets-cloud-subnav {
  padding-inline-start: 10px;
  border-left: 2px solid var(--dsw-alias-border-l2);
}
/* Category chips, both levels, in both navs. The nav wrappers are part of the
   selectors because the kit's own rules for this control reach (0,2,0)
   unselected and (0,4,0) on hover, so a bare class would lose to them. The
   local library's row lists its selectors here too: it is the same chip, and
   one shared block is what keeps the two rows from drifting apart. */
.omnimux-assets-cloud-nav .omnimux-assets-cloud-nav-row .omnimux-assets-cloud-chip,
.omnimux-assets-cloud-nav .omnimux-assets-cloud-subnav .omnimux-assets-cloud-chip,
.omnimux-assets-local-nav .omnimux-assets-local-nav-row .omnimux-assets-cloud-chip {
  border-radius: 999px;
  padding: 0 12px;
}
/* Selected: a filled pill in the label colour, with the label inverted on top
   of it. No accent hue is involved, in either theme. */
.omnimux-assets-cloud-nav .omnimux-assets-cloud-nav-row .omnimux-assets-cloud-chip[aria-pressed="true"],
.omnimux-assets-cloud-nav .omnimux-assets-cloud-subnav .omnimux-assets-cloud-chip[aria-pressed="true"],
.omnimux-assets-local-nav .omnimux-assets-local-nav-row .omnimux-assets-cloud-chip[aria-pressed="true"],
.omnimux-assets-cloud-nav .omnimux-assets-cloud-nav-row .omnimux-assets-cloud-chip[aria-pressed="true"]:hover:not(:disabled):not([aria-disabled="true"]),
.omnimux-assets-cloud-nav .omnimux-assets-cloud-subnav .omnimux-assets-cloud-chip[aria-pressed="true"]:hover:not(:disabled):not([aria-disabled="true"]),
.omnimux-assets-local-nav .omnimux-assets-local-nav-row .omnimux-assets-cloud-chip[aria-pressed="true"]:hover:not(:disabled):not([aria-disabled="true"]),
.omnimux-assets-cloud-nav .omnimux-assets-cloud-nav-row .omnimux-assets-cloud-chip[aria-pressed="true"]:active:not(:disabled):not([aria-disabled="true"]),
.omnimux-assets-cloud-nav .omnimux-assets-cloud-subnav .omnimux-assets-cloud-chip[aria-pressed="true"]:active:not(:disabled):not([aria-disabled="true"]),
.omnimux-assets-local-nav .omnimux-assets-local-nav-row .omnimux-assets-cloud-chip[aria-pressed="true"]:active:not(:disabled):not([aria-disabled="true"]) {
  background: var(--dsw-alias-interactive-bg-active, rgba(255, 255, 255, 0.16));
  border-color: var(--dsw-alias-border-l3, rgba(255, 255, 255, 0.28));
  box-shadow: none;
  color: var(--dsw-alias-label-primary);
  font-weight: 700;
}
/* On a filled chip the count has to invert with the label, or it lands as
   tertiary grey on white. */
.omnimux-assets-cloud-chip[aria-pressed="true"] .omnimux-assets-cloud-count {
  color: inherit;
  opacity: 0.55;
}
.omnimux-assets-cloud-count {
  margin-left: 6px;
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  color: var(--dsw-alias-label-tertiary);
}
/* 角色的八维筛选栏。它取代二级分类那一行，形态与它一致：一排胶囊，未选中是
   中性描边，选中反白。没有任何品牌色参与。 */
.omnimux-assets-cloud-dimensions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  padding-inline-start: 10px;
  border-left: 2px solid var(--dsw-alias-border-l2);
}
.omnimux-assets-cloud-dimension {
  position: relative;
}
.omnimux-assets-cloud-dimensions .omnimux-assets-cloud-dimension-btn {
  gap: 4px;
  border-radius: 999px;
  padding: 0 10px 0 12px;
  border: 1px solid var(--dsw-alias-border-l2);
  color: var(--dsw-alias-label-secondary);
}
.omnimux-assets-cloud-dimensions .omnimux-assets-cloud-dimension-btn:hover:not(:disabled):not([aria-disabled="true"]) {
  border-color: var(--dsw-alias-border-l3);
  color: var(--dsw-alias-label-primary);
}
/* 选中态与分类胶囊同一套：底色是标签色，标签反白。 */
.omnimux-assets-cloud-dimensions .omnimux-assets-cloud-dimension-btn[aria-pressed="true"],
.omnimux-assets-cloud-dimensions .omnimux-assets-cloud-dimension-btn[aria-pressed="true"]:hover:not(:disabled):not([aria-disabled="true"]) {
  background: var(--dsw-alias-label-primary);
  border-color: var(--dsw-alias-label-primary);
  color: var(--dsw-alias-label-primary-foreground);
}
.omnimux-assets-cloud-dimension-caret {
  color: var(--dsw-alias-label-tertiary);
  transform: rotate(90deg);
  transition: transform var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-spatial, cubic-bezier(0.32, 0.72, 0, 1));
}
.omnimux-assets-cloud-dimension-btn[aria-expanded="true"] .omnimux-assets-cloud-dimension-caret {
  transform: rotate(-90deg);
}
.omnimux-assets-cloud-dimension-btn[aria-pressed="true"] .omnimux-assets-cloud-dimension-caret {
  color: inherit;
  opacity: 0.7;
}
.omnimux-assets-cloud-dimension-menu {
  position: absolute;
  top: calc(100% + 6px);
  inset-inline-start: 0;
  z-index: 20;
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 168px;
  max-height: 264px;
  overflow-y: auto;
  padding: 4px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 8px;
  background: var(--dsw-alias-bg-layer-2);
  box-shadow: var(--dsw-shadow-lv2);
  animation: omnimux-assets-menu-enter var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)) forwards;
}
/* 面板里的选项是同一套胶囊文字的列表行：左标签右计数，选中反白。 */
.omnimux-assets-cloud-dimension-menu .omnimux-assets-cloud-dimension-option {
  width: 100%;
  justify-content: space-between;
  border-radius: 6px;
  padding: 0 8px;
  font-weight: 400;
  color: var(--dsw-alias-label-secondary);
}
.omnimux-assets-cloud-dimension-menu .omnimux-assets-cloud-dimension-option:hover:not(:disabled):not([aria-disabled="true"]) {
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-primary);
}
.omnimux-assets-cloud-dimension-menu .omnimux-assets-cloud-dimension-option[aria-pressed="true"],
.omnimux-assets-cloud-dimension-menu .omnimux-assets-cloud-dimension-option[aria-pressed="true"]:hover:not(:disabled):not([aria-disabled="true"]) {
  background: var(--dsw-alias-label-primary);
  color: var(--dsw-alias-label-primary-foreground);
}
.omnimux-assets-cloud-dimension-option-label {
  min-width: 0;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}
.omnimux-assets-cloud-dimension-menu .omnimux-assets-cloud-count {
  margin-left: 12px;
}
.omnimux-assets-cloud-dimension-option[aria-pressed="true"] .omnimux-assets-cloud-count {
  color: inherit;
  opacity: 0.55;
}
/* 重置只在有筛选时出现，且是这一行里最轻的一个控件。 */
.omnimux-assets-cloud-dimensions .omnimux-assets-cloud-dimension-reset {
  margin-inline-start: 4px;
  border-radius: 999px;
  color: var(--dsw-alias-label-tertiary);
}
.omnimux-assets-cloud-dimensions .omnimux-assets-cloud-dimension-reset:hover:not(:disabled):not([aria-disabled="true"]) {
  color: var(--dsw-alias-label-primary);
}
.omnimux-assets-cloud-scroll {
  display: contents;
}
/* 列数由脚本写在 data-columns 上，本地货架与公共货架共用同一套瀑布流列
   （见 grid-columns.js / masonry.js）。图片到达前用 HTML width/height 属性
   按默认立绘比例占位，不再用固定像素高度裁切封面。 */
/* Every part of the card opens the preview, so the pointer says so. A voice card
   overrides this on its own plate, which plays instead. */
.omnimux-assets-cloud-card {
  position: relative;
  cursor: pointer;
}
.omnimux-assets-cloud-card .omnimux-assets-cloud-thumb--action {
  cursor: pointer;
}
/* 图片/视频：封面按原始比例完整展示，下面一行标题。 */
.omnimux-assets-cloud-card--media .omnimux-assets-cloud-thumb {
  height: auto;
  min-height: 0;
  display: block;
  aspect-ratio: auto;
}
/* 首次加载的骨架卡：按默认立绘比例占位，数据到达后换成真图。
   动效只用一次克制的透明度呼吸，跟随主题 token，深浅色下都读得清。 */
.omnimux-assets-cloud-skeleton {
  pointer-events: none;
}
.omnimux-assets-cloud-skeleton-thumb {
  aspect-ratio: 9 / 16;
  height: auto;
  border-radius: 10px;
  background-color: var(--dsw-alias-bg-layer-2);
  animation: omnimux-assets-skeleton-breathe 1.6s ease-in-out infinite;
}
.omnimux-assets-cloud-skeleton-line {
  height: 14px;
  margin-top: 10px;
  width: 60%;
  border-radius: 6px;
  background-color: var(--dsw-alias-bg-layer-2);
  animation: omnimux-assets-skeleton-breathe 1.6s ease-in-out infinite;
}
@keyframes omnimux-assets-skeleton-breathe {
  0%, 100% { opacity: 0.45; }
  50% { opacity: 0.85; }
}
@media (prefers-reduced-motion: reduce) {
  .omnimux-assets-cloud-skeleton-thumb,
  .omnimux-assets-cloud-skeleton-line {
    animation: none;
    opacity: 0.6;
  }
}
/* 声音：一块暗调微彩底板，正中间一个居中的播放/暂停键，点一下即播即停。
   底板不画任何波形、刻度或跳动条——一排音色卡片同时出现细密竖线会变成视觉噪点，
   行与行的区别只交给颜色本身，整块面板因此保持干净。
   底色仍由官方 Token 打底，上面叠一层极低饱和的深色微彩：深靛青 / 墨绿 / 曜蓝 /
   暗紫夜 / 深炭黑五种，按行 id 确定性轮换。色相压到最低、明度压到最深，浅色和深色
   主题下都保持同一块暗色板，只用来让连续的音效卡片彼此可分辨，不出现任何亮色。
   这里是媒体展示面（等同缩略图底），不是界面控件色，故按 design.md 的特化场景豁免。 */
.omnimux-assets-cloud-card--audio .omnimux-assets-cloud-thumb {
  height: 112px;
  background-color: var(--dsw-alias-bg-layer-2);
  background-image: linear-gradient(135deg, rgba(18, 22, 30, 0.94), rgba(10, 12, 17, 0.98)); /* exempt-ui03 音效卡片暗调底：媒体展示面，非控件色 */
}
.omnimux-assets-cloud-card--audio[data-theme="indigo"] .omnimux-assets-cloud-thumb {
  background-image: linear-gradient(135deg, rgba(24, 32, 60, 0.94), rgba(12, 16, 30, 0.98)); /* exempt-ui03 深靛青微彩 */
}
.omnimux-assets-cloud-card--audio[data-theme="jade"] .omnimux-assets-cloud-thumb {
  background-image: linear-gradient(135deg, rgba(20, 42, 38, 0.94), rgba(10, 20, 19, 0.98)); /* exempt-ui03 墨绿微彩 */
}
.omnimux-assets-cloud-card--audio[data-theme="azure"] .omnimux-assets-cloud-thumb {
  background-image: linear-gradient(135deg, rgba(20, 36, 58, 0.94), rgba(10, 17, 28, 0.98)); /* exempt-ui03 曜蓝微彩 */
}
.omnimux-assets-cloud-card--audio[data-theme="violet"] .omnimux-assets-cloud-thumb {
  background-image: linear-gradient(135deg, rgba(38, 26, 56, 0.94), rgba(17, 12, 26, 0.98)); /* exempt-ui03 暗紫夜微彩 */
}
.omnimux-assets-cloud-card--audio[data-theme="charcoal"] .omnimux-assets-cloud-thumb {
  background-image: linear-gradient(135deg, rgba(32, 34, 38, 0.94), rgba(15, 17, 19, 0.98)); /* exempt-ui03 深炭黑微彩 */
}
.omnimux-assets-cloud-preview {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: fill;
  opacity: 0;
  transition: opacity 0.18s ease;
  pointer-events: none;
}
/* 没有封面的片段：首帧就是卡片正面，不等悬停才显形。否则一张没有海报的视频卡要么
   一片空白，要么退化成类型图标，也就是用户看到的「灰底占位符」。有封面的卡片不适用
   这条规则，预览仍旧只在悬停时浮出。 */
.omnimux-assets-cloud-preview--bare {
  /* 没有封面的片段就是卡片门面，必须留在文档流里：它自己的宽高比撑开缩略图容器。
     绝对定位只能覆盖在有图封面上，单独使用时父容器 height:auto + min-height:0 会塌成 0。 */
  position: static;
  inset: auto;
  width: 100%;
  height: auto;
  display: block;
  object-fit: cover;
  background-color: var(--dsw-alias-bg-module-platform);
  opacity: 1;
}
.omnimux-assets-cloud-card:hover .omnimux-assets-cloud-preview,
.omnimux-assets-cloud-card:focus-within .omnimux-assets-cloud-preview {
  opacity: 1;
}
/* The play control is decoration: the whole thumbnail is the button, so the
   glyph inside it never takes a click of its own. */
.omnimux-assets-cloud-play {
  position: absolute;
  top: 50%;
  left: 50%;
  transform: translate(-50%, -50%);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  border-radius: 999px;
  background: var(--dsw-alias-label-primary);
  color: var(--dsw-alias-label-primary-foreground);
  pointer-events: none;
  transition: opacity 0.18s ease;
}
/* 带封面的卡片（拟人角色/视频/立绘）：默认隐藏播放图标，鼠标悬停、键盘聚焦或正在播放时才显示 */
.omnimux-assets-cloud-card--media .omnimux-assets-cloud-play {
  opacity: 0;
}
.omnimux-assets-cloud-card--media:hover .omnimux-assets-cloud-play,
.omnimux-assets-cloud-card--media:focus-within .omnimux-assets-cloud-play,
.omnimux-assets-cloud-card--media [aria-pressed="true"] .omnimux-assets-cloud-play,
.omnimux-assets-cloud-card--media .omnimux-assets-cloud-thumb[aria-pressed="true"] .omnimux-assets-cloud-play {
  opacity: 1;
}
/* Top-right hover cluster: two controls share one corner — 保存到本地 copies the
   row into the local library, 加入会话 mounts it into the conversation. Both wear
   the same neutral plate, declared once on the shared class so the pair cannot
   drift apart; it inverts to ink under the pointer and carries no hue of its own.
   The cluster is pinned to the corner — absolute, above the card body — so it
   never joins the flow and never lands in the middle of the text. */
.omnimux-assets-cloud-actions {
  position: absolute;
  top: 8px;
  right: 8px;
  z-index: 5;
  display: flex;
  align-items: center;
  gap: 6px;
}
.omnimux-assets-cloud-card .omnimux-assets-cloud-action {
  border-radius: 8px;
  background: var(--dsw-alias-bg-layer-2);
  border-color: var(--dsw-alias-border-l2);
  color: var(--dsw-alias-label-primary);
  opacity: 0;
  transition: opacity 0.16s ease, background-color 0.15s ease, border-color 0.15s ease, color 0.15s ease;
}
.omnimux-assets-cloud-card:hover .omnimux-assets-cloud-action,
.omnimux-assets-cloud-card:focus-within .omnimux-assets-cloud-action,
.omnimux-assets-cloud-card .omnimux-assets-cloud-action[aria-pressed="true"],
.omnimux-assets-cloud-card .omnimux-assets-cloud-action[aria-busy="true"] {
  opacity: 1;
}
.omnimux-assets-cloud-card .omnimux-assets-cloud-action:hover:not(:disabled):not([aria-disabled="true"]) {
  background: var(--dsw-alias-label-primary);
  border-color: var(--dsw-alias-label-primary);
  color: var(--dsw-alias-label-primary-foreground);
}
/* ---- card bodies ---------------------------------------------------------
   Three kinds, one card (see cloudCardKind): 图片/视频 = 缩略图 + 一行标题；
   声音 = 暗调微彩底板 + 居中播放键 + 一句音色描述；文本类（没有封面也没有可播
   媒体的文档行）= 标题 + 描述。文本类画一块占位图只会把标题和描述挤成一行省略，
   所以它直接按阅读版式排版。 */

/* 声音卡片的描述就是那句音色说明，一行。 */
.omnimux-assets-cloud-desc {
  margin: 0;
  font-size: 12px;
  line-height: 17px;
  color: var(--dsw-alias-label-tertiary);
  display: -webkit-box;
  -webkit-line-clamp: 1;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
/* 文本类：标题最多 2 行、描述最多 4 行。标题给右上角那块悬浮牌子让出位置，
   所以按钮展开时不会盖住任何一行字。 */
.omnimux-assets-cloud-card--text .omnimux-assets-card-body {
  flex: 1;
  gap: 6px;
  padding: 14px;
}
.omnimux-assets-cloud-card--text .omnimux-assets-card-title {
  font-size: 14px;
  font-weight: 600;
  line-height: 20px;
  white-space: normal;
  overflow-wrap: anywhere;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  /* 14px 卡片内边距 + 32px：一块 28px 的牌子离右边缘 8px，标题文字正好停在它
     左边，按钮展开时一行都不压。 */
  padding-right: 32px;
}
.omnimux-assets-cloud-card--text .omnimux-assets-cloud-desc {
  -webkit-line-clamp: 4;
  line-height: 18px;
  color: var(--dsw-alias-label-secondary);
}
/* 图片/视频：只有缩略图和一行标题。 */
.omnimux-assets-cloud-card--media .omnimux-assets-card-title {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.omnimux-assets-cloud-sentinel {
  height: 1px;
}
.omnimux-assets-cloud-more {
  display: flex;
  justify-content: center;
  padding: 14px 0 4px;
}
.omnimux-assets-cloud-end {
  margin: 0;
  padding: 14px 0 6px;
  text-align: center;
  font-size: 12px;
  color: var(--dsw-alias-label-secondary);
}
.omnimux-assets-cloud-notice {
  position: fixed;
  top: 16px;
  left: 50%;
  transform: translateX(-50%);
  z-index: 10000;
  max-width: min(560px, calc(100vw - 48px));
  margin: 0;
  padding: 9px 14px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 8px;
  font-size: 12px;
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-primary);
  box-shadow: var(--dsw-shadow-lv2);
  /* 资产名可以很长：截断成一行，避免通知条换行把工具区向下顶。 */
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  pointer-events: none;
  animation: omnimux-assets-notice-enter var(--omnimux-motion-dur-base, 200ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)) forwards;
}
.omnimux-assets-save-toast {
  position: fixed;
  top: 16px;
  left: 50%;
  transform: translateX(-50%);
  z-index: 100005;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  max-width: min(560px, calc(100vw - 48px));
  margin: 0;
  padding: 8px 10px 8px 14px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 10px;
  font-size: 13px;
  line-height: 18px;
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-primary);
  box-shadow: var(--dsw-shadow-lv3);
  pointer-events: auto;
  animation: omnimux-assets-notice-enter var(--omnimux-motion-dur-base, 200ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)) forwards;
}
.omnimux-assets-save-toast--error {
  border-color: var(--dsw-alias-state-error-primary);
}
.omnimux-assets-save-toast-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  color: var(--dsw-alias-state-success-primary);
}
.omnimux-assets-save-toast--error .omnimux-assets-save-toast-icon {
  color: var(--dsw-alias-state-error-primary);
}
.omnimux-assets-save-toast-text {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-weight: 500;
}
.omnimux-assets-save-toast-action {
  flex: none;
  color: var(--dsw-alias-brand-primary);
  font-weight: 600;
}
.omnimux-assets-save-toast-close {
  flex: none;
  color: var(--dsw-alias-label-tertiary);
}
.omnimux-assets-save-toast-close:hover:not(:disabled):not([aria-disabled="true"]) {
  color: var(--dsw-alias-label-primary);
}

/* ---- cloud assets category rows layout (All category stream) ---- */
.omnimux-assets-cloud-rows-scroll {
  display: flex;
  flex-direction: column;
  gap: 36px;
  padding: 12px 0 48px;
}

.omnimux-assets-cloud-row-section {
  display: flex;
  flex-direction: column;
  gap: 14px;
  position: relative;
}

.omnimux-assets-cloud-row-header {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 16px;
  padding: 0 4px;
}

.omnimux-assets-cloud-row-info {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.omnimux-assets-cloud-row-title {
  margin: 0;
  font-size: 18px;
  font-weight: 700;
  letter-spacing: -0.01em;
  color: var(--dsw-alias-label-primary);
  cursor: pointer;
  transition: color 0.15s ease;
}

.omnimux-assets-cloud-row-title:hover {
  color: var(--dsw-alias-label-secondary);
}

.omnimux-assets-cloud-row-desc {
  margin: 0;
  font-size: 13px;
  color: var(--dsw-alias-label-tertiary);
  line-height: 1.4;
}

.omnimux-assets-cloud-row-view-all {
  border-radius: 9999px !important;
  font-size: 13px !important;
  height: 30px !important;
  padding: 0 14px !important;
  color: var(--dsw-alias-label-secondary) !important;
  border: 1px solid var(--dsw-alias-border-l2) !important;
  background: var(--dsw-alias-bg-layer-1) !important;
  flex-shrink: 0;
  transition: color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),
              background-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),
              border-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),
              transform var(--omnimux-motion-dur-press, 90ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
}

.omnimux-assets-cloud-row-view-all svg {
  transition: transform var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
}

.omnimux-assets-cloud-row-view-all:hover:not(:disabled):not([aria-disabled="true"]) {
  color: var(--dsw-alias-label-primary) !important;
  background: var(--dsw-alias-bg-layer-2) !important;
  border-color: var(--dsw-alias-border-l3) !important;
  transform: translateX(2px);
}

.omnimux-assets-cloud-row-view-all:hover:not(:disabled):not([aria-disabled="true"]) svg {
  transform: translateX(2px);
}

.omnimux-assets-cloud-row-view-all:active:not(:disabled):not([aria-disabled="true"]) {
  transform: scale(var(--omnimux-motion-press-scale, 0.96));
}

.omnimux-assets-cloud-row-wrapper {
  position: relative;
  width: 100%;
}

.omnimux-assets-cloud-row-cards {
  display: flex;
  gap: 14px;
  overflow-x: auto;
  overflow-y: hidden;
  scroll-behavior: smooth;
  scrollbar-width: none;
  padding: 6px 4px 14px;
  content-visibility: auto;
  contain-intrinsic-size: auto 358px;
}

.omnimux-assets-cloud-row-section[data-category="style"] .omnimux-assets-cloud-row-cards,
.omnimux-assets-cloud-row-section[data-category="audio"] .omnimux-assets-cloud-row-cards {
  contain-intrinsic-size: auto 189px;
}

.omnimux-assets-cloud-row-cards::-webkit-scrollbar {
  display: none;
}

.omnimux-assets-cloud-row-cards .omnimux-assets-cloud-card {
  flex: 0 0 190px;
  width: 190px;
  max-width: 190px;
  height: 338px;
  aspect-ratio: 9 / 16;
  position: relative;
  overflow: hidden;
}

/* 风格、声音：固定 16:9 横版卡片。声音没有画面，竖长色块只剩一个播放键。 */
.omnimux-assets-cloud-row-cards .omnimux-assets-cloud-card[data-aspect="horizontal"],
.omnimux-assets-cloud-row-section[data-category="style"] .omnimux-assets-cloud-card,
.omnimux-assets-cloud-row-section[data-category="audio"] .omnimux-assets-cloud-card {
  flex: 0 0 300px;
  width: 300px;
  max-width: 300px;
  height: 169px;
  aspect-ratio: 16 / 9;
}

/* 满画幅自适应铺满卡片容器 */
.omnimux-assets-cloud-row-cards .omnimux-assets-cloud-thumb {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  min-height: 0;
}

.omnimux-assets-cloud-row-cards .omnimux-assets-card-media,
.omnimux-assets-cloud-row-cards .omnimux-assets-cloud-preview {
  width: 100%;
  height: 100%;
  object-fit: cover;
}

/* 悬停暗化遮罩蒙层（对标图 3） */
.omnimux-assets-cloud-card-mask {
  position: absolute;
  inset: 0;
  background: var(--dsw-alias-bg-mask-1);
  opacity: 0;
  transition: opacity 0.22s ease;
  pointer-events: none;
  z-index: 2;
}

.omnimux-assets-cloud-card:hover .omnimux-assets-cloud-card-mask {
  opacity: 1;
}

/* 单行流卡片默认不显示标题，悬停时浮现大字标题（对标图 2 & 图 3） */
.omnimux-assets-cloud-row-cards .omnimux-assets-card-body {
  position: absolute;
  bottom: 0;
  left: 0;
  right: 0;
  padding: 14px 14px 12px;
  z-index: 3;
  opacity: 0;
  transform: translateY(8px);
  transition: opacity 0.22s ease, transform 0.22s ease;
  pointer-events: none;
  background: linear-gradient(to top, var(--dsw-alias-bg-mask-1) 0%, transparent 100%);
}

.omnimux-assets-cloud-row-cards .omnimux-assets-cloud-card:hover .omnimux-assets-card-body {
  opacity: 1;
  transform: translateY(0);
}

.omnimux-assets-cloud-row-cards .omnimux-assets-card-title {
  color: var(--dsw-alias-label-primary) !important;
  font-weight: 700 !important;
  font-size: 14px;
  text-shadow: 0 2px 6px var(--dsw-alias-bg-mask-1);
  white-space: normal;
  line-height: 1.3;
  margin: 0;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.omnimux-assets-cloud-row-cards .omnimux-assets-cloud-desc {
  color: var(--dsw-alias-label-secondary) !important;
  font-size: 12px;
  text-shadow: 0 1px 4px var(--dsw-alias-bg-mask-1);
  margin: 2px 0 0;
  line-height: 1.2;
  text-overflow: ellipsis;
  overflow: hidden;
  white-space: nowrap;
}

.omnimux-assets-cloud-row-cards .omnimux-assets-cloud-actions {
  z-index: 4;
  opacity: 0;
  transition: opacity 0.2s ease;
}

.omnimux-assets-cloud-row-cards .omnimux-assets-cloud-card:hover .omnimux-assets-cloud-actions,
.omnimux-assets-cloud-row-cards .omnimux-assets-cloud-card:focus-within .omnimux-assets-cloud-actions,
.omnimux-assets-cloud-row-cards .omnimux-assets-cloud-card:has(.omnimux-assets-cloud-action[aria-pressed="true"], .omnimux-assets-cloud-action[aria-busy="true"]) .omnimux-assets-cloud-actions {
  opacity: 1;
}

/* ── 单行流里的文本卡：正文就是卡片唯一的内容，因此它常驻可见，不做悬停浮现。
   底板取中性的次级表面（design.md §3.1「次级卡片容器」），不取声音行的五色微彩：
   五色微彩是「本身没有内容的媒体展示面」的豁免（exempt-ui03），文本卡是常规内容卡，
   按 design.md §3.6 保持黑白中性，不引入有色底、不扩 data-theme。 */
.omnimux-assets-cloud-row-cards .omnimux-assets-cloud-card--text {
  background: var(--dsw-alias-bg-layer-1);
}

/* 正文铺满整张卡、顶部对齐、常驻可见；不再有底部渐变蒙层。 */
.omnimux-assets-cloud-row-cards .omnimux-assets-cloud-card--text .omnimux-assets-card-body {
  position: absolute;
  inset: 0;
  padding: 14px;
  background: none;
  opacity: 1;
  transform: none;
}

/* 标题：与网格版式逐项一致（styles.js:1360-1372）。既有单行流规则用了
   !important 锁死 700 字重与主色，这里必须同样用 !important 才能覆盖。 */
.omnimux-assets-cloud-row-cards .omnimux-assets-cloud-card--text .omnimux-assets-card-title {
  font-size: 14px;
  font-weight: 600 !important;
  line-height: 20px;
  color: var(--dsw-alias-label-primary) !important;
  text-shadow: none;
  padding-right: 32px;
  white-space: normal;
  overflow-wrap: anywhere;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
}

/* 描述：与网格版式逐项一致（styles.js:1373-1377），行数上限 4 行。 */
.omnimux-assets-cloud-row-cards .omnimux-assets-cloud-card--text .omnimux-assets-cloud-desc {
  font-size: 12px;
  line-height: 18px;
  color: var(--dsw-alias-label-secondary) !important;
  text-shadow: none;
  white-space: normal;
  overflow-wrap: anywhere;
  text-overflow: clip;
  display: -webkit-box;
  -webkit-line-clamp: 4;
  -webkit-box-orient: vertical;
}

/* 文本卡没有画面可暗化：暗化蒙层只会压暗卡片唯一的内容、拉低对比度，
   且不提供任何可供性（卡片本身整块可点）。 */
.omnimux-assets-cloud-row-cards .omnimux-assets-cloud-card--text .omnimux-assets-cloud-card-mask {
  display: none;
}

/* 常驻可见 → 悬停不改变正文位置与透明度；悬停只让右上角按钮淡入。 */
.omnimux-assets-cloud-row-cards .omnimux-assets-cloud-card--text:hover .omnimux-assets-card-body,
.omnimux-assets-cloud-row-cards .omnimux-assets-cloud-card--text:focus-within .omnimux-assets-card-body {
  opacity: 1;
  transform: none;
}

.omnimux-assets-cloud-row-skeleton {
  flex: 0 0 190px;
  width: 190px;
  height: 338px;
  aspect-ratio: 9 / 16;
}

.omnimux-assets-cloud-row-section[data-category="style"] .omnimux-assets-cloud-row-skeleton,
.omnimux-assets-cloud-row-section[data-category="audio"] .omnimux-assets-cloud-row-skeleton {
  flex: 0 0 300px;
  width: 300px;
  height: 169px;
  aspect-ratio: 16 / 9;
}

.omnimux-assets-cloud-row-arrow {
  position: absolute;
  top: 50%;
  transform: translateY(-50%);
  width: 36px !important;
  height: 36px !important;
  border-radius: 50% !important;
  background: var(--dsw-alias-bg-layer-2) !important;
  border: 1px solid var(--dsw-alias-border-l2) !important;
  color: var(--dsw-alias-label-primary) !important;
  z-index: 5;
  box-shadow: 0 4px 12px var(--dsw-alias-bg-mask-1);
  backdrop-filter: blur(8px);
  -webkit-backdrop-filter: blur(8px);
  transition: background-color var(--omnimux-motion-dur-base, 200ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),
              border-color var(--omnimux-motion-dur-base, 200ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),
              transform var(--omnimux-motion-dur-base, 200ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),
              opacity var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
}

.omnimux-assets-cloud-row-arrow:hover:not(:disabled):not([aria-disabled="true"]) {
  background: var(--dsw-alias-bg-layer-3) !important;
  border-color: var(--dsw-alias-border-l3) !important;
  transform: translateY(-50%) scale(1.08);
}

.omnimux-assets-cloud-row-arrow:active:not(:disabled):not([aria-disabled="true"]) {
  transform: translateY(-50%) scale(var(--omnimux-motion-press-scale, 0.96));
  transition-duration: var(--omnimux-motion-dur-press, 90ms);
}

.omnimux-assets-cloud-row-arrow--left {
  left: -12px;
}

.omnimux-assets-cloud-row-arrow--right {
  right: -12px;
}

.omnimux-generations-container {
  width: 100%;
  padding: 0 0 24px;
  box-sizing: border-box;
}
.omnimux-generations-grid {
  display: grid !important;
  grid-template-columns: repeat(auto-fill, minmax(min(220px, 100%), 1fr));
  column-gap: 16px;
  row-gap: 20px;
  align-items: start;
  width: 100%;
}
.omnimux-generations-type-select {
  margin-left: 6px;
  flex: none;
}
.omnimux-generations-nav-divider {
  width: 1px;
  height: 16px;
  background: var(--dsw-alias-border-l3);
  margin: 0 6px;
  align-self: center;
}
.omnimux-generation-card {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 8px;
  width: 100%;
  min-width: 0;
  cursor: pointer;
}
.omnimux-generation-card-thumb {
  position: relative;
  width: 100%;
  aspect-ratio: 16 / 10;
  padding: 8px;
  box-sizing: border-box;
  border-radius: 12px;
  background: var(--dsw-alias-bg-module-platform, var(--dsw-alias-bg-layer-1));
  box-shadow: inset 0 0 0 1px var(--dsw-alias-border-l1);
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
  transition: box-shadow 0.15s ease;
}
.omnimux-generation-card:hover .omnimux-generation-card-thumb,
.omnimux-generation-card:focus-within .omnimux-generation-card-thumb {
  box-shadow: inset 0 0 0 1px var(--dsw-alias-border-l3);
}
.omnimux-generation-image-thumb,
.omnimux-generation-video-preview {
  max-width: 100%;
  max-height: 100%;
  width: auto;
  height: auto;
  display: block;
  object-fit: contain;
  border-radius: 8px;
}
.omnimux-generation-play-badge {
  position: absolute;
  top: 50%;
  left: 50%;
  transform: translate(-50%, -50%);
  width: 32px;
  height: 32px;
  border-radius: 999px;
  background: var(--dsw-alias-bg-mask-1);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: var(--dsw-alias-label-on-color);
  pointer-events: none;
}
.omnimux-generation-play-badge svg {
  margin-left: 2px;
}
.omnimux-generation-audio-placeholder {
  width: 100%;
  height: 100%;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 0 12px;
  box-sizing: border-box;
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  text-align: center;
}
.omnimux-generation-card-sub {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  flex: 1 1 auto;
}
.omnimux-generation-badge {
  flex: none;
  font-size: 12px;
  line-height: 16px;
  color: var(--dsw-alias-label-tertiary);
  white-space: nowrap;
}
.omnimux-generation-card-meta {
  padding: 0 2px;
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
.omnimux-generation-card-title {
  margin: 0;
  font-size: 13px;
  font-weight: 500;
  line-height: 20px;
  color: var(--dsw-alias-label-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.omnimux-generation-card-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}
.omnimux-generation-time {
  flex: 0 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 12px;
  line-height: 16px;
  color: var(--dsw-alias-label-tertiary);
  font-variant-numeric: tabular-nums;
}
.omnimux-generation-actions {
  flex: none;
  display: flex;
  align-items: center;
  gap: 2px;
}
.omnimux-generation-action-btn {
  padding: 4px;
  border-radius: 6px;
}
.omnimux-generations-skeleton-card {
  cursor: default;
  pointer-events: none;
}
.omnimux-generations-skeleton-thumb {
  width: 100%;
  aspect-ratio: 16 / 10;
  border-radius: 12px;
  background: var(--dsw-alias-bg-layer-2, var(--dsw-alias-bg-layer-1));
  opacity: 0.7;
}
.omnimux-generations-skeleton-line {
  height: 14px;
  width: 72%;
  border-radius: 6px;
  background: var(--dsw-alias-bg-layer-2, var(--dsw-alias-bg-layer-1));
  opacity: 0.7;
}
.omnimux-generations-error-box {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 12px;
  min-height: 180px;
  padding: 20px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 12px;
  color: var(--dsw-alias-state-error-primary);
  text-align: center;
}

.omnimux-generations-refresh-error {
  position: fixed;
  top: 24px;
  left: 50%;
  transform: translateX(-50%);
  z-index: 99999;
  max-width: min(560px, calc(100vw - 48px));
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin: 0;
  padding: 10px 14px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 10px;
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-state-error-primary);
  font-size: 13px;
  box-shadow: var(--dsw-shadow-lv3);
  pointer-events: auto;
}

.omnimux-generations-refresh-error p {
  margin: 0;
}

/* ---- Recipe Batch Replication Modal --------------------------------------- */
.omnimux-recipe-batch-dialog {
  width: min(640px, calc(100vw - 24px));
  max-width: calc(100vw - 24px);
}
.omnimux-recipe-batch-body {
  padding-top: 10px;
}
.omnimux-recipe-batch-shell {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-width: 0;
}
.omnimux-recipe-batch-recipe-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}
.omnimux-recipe-batch-recipe-name {
  font-size: 13px;
  font-weight: 600;
  color: var(--dsw-alias-label-primary);
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.omnimux-recipe-batch-recipe-badge {
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
}
.omnimux-recipe-batch-counter {
  font-size: 12px;
  line-height: 18px;
  color: var(--dsw-alias-label-secondary);
  font-variant-numeric: tabular-nums;
}
.omnimux-recipe-batch-counter[data-full="true"] {
  color: var(--dsw-alias-state-warn-label);
}
.omnimux-recipe-batch-step {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-width: 0;
}
.omnimux-recipe-batch-toolbar {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.omnimux-recipe-batch-search {
  flex: 1 1 auto;
  min-width: 0;
}
.omnimux-recipe-batch-toolbar-actions {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex: none;
}
.omnimux-recipe-batch-list,
.omnimux-recipe-batch-queue-list {
  display: flex;
  flex-direction: column;
  gap: 2px;
  max-height: 280px;
  overflow-y: auto;
  padding: 2px 0;
  border-top: 1px solid var(--dsw-alias-border-l2);
  border-bottom: 1px solid var(--dsw-alias-border-l2);
  background: transparent;
}
.omnimux-recipe-batch-product-row {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px 10px;
  border-radius: 6px;
  border: none;
  border-bottom: 1px solid var(--dsw-alias-border-l2);
  background: transparent;
  cursor: pointer;
  transition: background 120ms ease;
  min-width: 0;
}
.omnimux-recipe-batch-product-row:last-child {
  border-bottom: none;
}
.omnimux-recipe-batch-product-row:hover {
  background: var(--dsw-alias-interactive-bg-hover);
}
.omnimux-recipe-batch-product-row[data-selected="true"] {
  background: var(--dsw-alias-interactive-bg-active);
}
.omnimux-recipe-batch-checkbox {
  flex: none;
  width: 16px;
  height: 16px;
  margin: 0;
  accent-color: var(--dsw-alias-brand-primary);
  cursor: pointer;
}
.omnimux-recipe-batch-thumb {
  flex: none;
  width: 34px;
  height: 34px;
  border-radius: 6px;
  overflow: hidden;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  background: var(--dsw-alias-bg-layer-2);
  border: 1px solid var(--dsw-alias-border-l2);
  color: var(--dsw-alias-label-tertiary);
}
.omnimux-recipe-batch-thumb-img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}
.omnimux-recipe-batch-product-main {
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.omnimux-recipe-batch-product-name {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 13px;
  font-weight: 500;
  color: var(--dsw-alias-label-primary);
}
.omnimux-recipe-batch-product-meta {
  flex: none;
  display: inline-flex;
  align-items: center;
}
.omnimux-recipe-batch-media-pill {
  font-size: 12px;
  line-height: 16px;
  color: var(--dsw-alias-label-tertiary);
  font-variant-numeric: tabular-nums;
}
.omnimux-recipe-batch-warn-pill {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 12px;
  line-height: 16px;
  color: var(--dsw-alias-state-warn-label);
}
.omnimux-recipe-batch-prefix-row {
  min-width: 0;
}
.omnimux-recipe-batch-empty,
.omnimux-recipe-batch-error-box {
  padding: 20px 14px;
  border-radius: 10px;
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-secondary);
  font-size: 13px;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 10px;
  text-align: center;
}
.omnimux-recipe-batch-inline-error {
  padding: 8px 10px;
  border-radius: 8px;
  border: 1px solid var(--dsw-alias-state-error-primary);
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-state-error-primary);
  font-size: 12px;
  line-height: 18px;
}
.omnimux-recipe-batch-progress-card {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px 12px;
  border-radius: 10px;
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-1);
}
.omnimux-recipe-batch-progress-stats {
  display: flex;
  flex-wrap: wrap;
  gap: 12px;
}
.omnimux-recipe-batch-stat {
  font-size: 12px;
  line-height: 16px;
  color: var(--dsw-alias-label-secondary);
  font-variant-numeric: tabular-nums;
}
.omnimux-recipe-batch-stat[data-tone="done"] {
  color: var(--dsw-alias-state-success-primary);
}
.omnimux-recipe-batch-stat[data-tone="running"] {
  color: var(--dsw-alias-brand-primary);
}
.omnimux-recipe-batch-stat[data-tone="failed"] {
  color: var(--dsw-alias-state-error-primary);
}
.omnimux-recipe-batch-stat[data-tone="canceled"] {
  color: var(--dsw-alias-state-warn-label);
}
.omnimux-recipe-batch-progress-track {
  width: 100%;
  height: 4px;
  border-radius: 999px;
  overflow: hidden;
  background: var(--dsw-alias-bg-layer-2);
}
.omnimux-recipe-batch-progress-fill {
  height: 100%;
  border-radius: 999px;
  background: var(--dsw-alias-brand-primary);
  transition: width 180ms ease;
}
.omnimux-recipe-batch-queue-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 9px 10px;
  border-bottom: 1px solid var(--dsw-alias-border-l2);
  background: transparent;
  min-width: 0;
}
.omnimux-recipe-batch-queue-row:last-child {
  border-bottom: none;
}
.omnimux-recipe-batch-queue-main {
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.omnimux-recipe-batch-queue-top {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.omnimux-recipe-batch-queue-name {
  font-size: 13px;
  font-weight: 500;
  color: var(--dsw-alias-label-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.omnimux-recipe-batch-status-pill {
  flex: none;
  font-size: 12px;
  line-height: 16px;
  color: var(--dsw-alias-label-tertiary);
}
.omnimux-recipe-batch-status-pill[data-status="running"] {
  padding: 1px 7px;
  border-radius: 999px;
  background: var(--dsw-alias-bg-layer-1);
  border: 1px solid var(--dsw-alias-brand-primary);
  color: var(--dsw-alias-brand-primary);
}
.omnimux-recipe-batch-status-pill[data-status="done"] {
  color: var(--dsw-alias-state-success-primary);
}
.omnimux-recipe-batch-status-pill[data-status="failed"] {
  padding: 1px 7px;
  border-radius: 999px;
  background: var(--dsw-alias-bg-layer-1);
  border: 1px solid var(--dsw-alias-state-error-primary);
  color: var(--dsw-alias-state-error-primary);
}
.omnimux-recipe-batch-status-pill[data-status="canceled"] {
  color: var(--dsw-alias-state-warn-label);
}
.omnimux-recipe-batch-queue-project {
  font-size: 12px;
  color: var(--dsw-alias-label-secondary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.omnimux-recipe-batch-queue-warning {
  font-size: 12px;
  line-height: 16px;
  color: var(--dsw-alias-state-warn-label);
}
.omnimux-recipe-batch-queue-error {
  font-size: 12px;
  line-height: 16px;
  color: var(--dsw-alias-state-error-primary);
}
.omnimux-recipe-batch-queue-action {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.omnimux-recipe-batch-footer {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  flex-wrap: wrap;
  gap: 8px;
}
@media (max-width: 480px) {
  .omnimux-recipe-batch-toolbar {
    flex-direction: column;
    align-items: stretch;
  }
  .omnimux-recipe-batch-toolbar-actions {
    justify-content: flex-end;
  }
  .omnimux-recipe-batch-product-main {
    flex-direction: column;
    align-items: flex-start;
    gap: 4px;
  }
  .omnimux-recipe-batch-queue-row {
    flex-direction: column;
    align-items: stretch;
  }
  .omnimux-recipe-batch-queue-action {
    justify-content: flex-end;
  }
}

@media (prefers-reduced-motion: reduce) {
  .omnimux-assets-cloud-row-cards {
    scroll-behavior: auto;
  }
  .omnimux-assets-list-more-menu,
  .omnimux-assets-list-preview-popover,
  .omnimux-assets-selection,
  .omnimux-assets-error,
  .omnimux-generations-toast,
  .omnimux-assets-modal-backdrop,
  .omnimux-assets-modal-container,
  .omnimux-assets-cloud-dimension-menu,
  .omnimux-assets-cloud-notice,
  .omnimux-assets-save-toast,
  .omnimux-assets-card:not(.omnimux-assets-cloud-card):not(.omnimux-assets-cloud-skeleton)[data-highlighted="true"] [class*="coverWrapper"] {
    animation: none;
  }
  .omnimux-assets-cloud-dimension-caret,
  .omnimux-assets-cloud-row-view-all,
  .omnimux-assets-cloud-row-view-all svg,
  .omnimux-assets-cloud-row-arrow,
  .omnimux-assets-cloud-card-mask,
  .omnimux-assets-cloud-row-cards .omnimux-assets-card-body,
  .omnimux-assets-cloud-row-cards .omnimux-assets-cloud-actions,
  .omnimux-assets-card:not(.omnimux-assets-cloud-card):not(.omnimux-assets-cloud-skeleton) .omnimux-assets-card-media,
  .omnimux-assets-card:not(.omnimux-assets-cloud-card):not(.omnimux-assets-cloud-skeleton) .omnimux-assets-card-video,
  .omnimux-assets-card:not(.omnimux-assets-cloud-card):not(.omnimux-assets-cloud-skeleton) .omnimux-assets-card-thumb {
    transition: none;
  }
  .omnimux-assets-cloud-row-view-all:hover:not(:disabled):not([aria-disabled="true"]),
  .omnimux-assets-cloud-row-view-all:hover:not(:disabled):not([aria-disabled="true"]) svg,
  .omnimux-assets-cloud-row-view-all:active:not(:disabled):not([aria-disabled="true"]) {
    transform: none;
  }
  .omnimux-assets-cloud-row-arrow:hover:not(:disabled):not([aria-disabled="true"]),
  .omnimux-assets-cloud-row-arrow:active:not(:disabled):not([aria-disabled="true"]) {
    transform: translateY(-50%);
  }
}

.omnimux-assets-cloud-cancel {
  position: absolute;
  top: 44px;
  right: 8px;
  z-index: 4;
  height: 24px;
  padding: 0 8px;
  border-radius: 999px;
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-primary);
  font-size: 12px;
  line-height: 1;
  cursor: pointer;
}
.omnimux-assets-cloud-cancel:hover {
  background: var(--dsw-alias-interactive-bg-hover);
}
.omnimux-recipe-batch-recipe-meta {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}

`

export function injectAssetsStyles() {
  if (typeof document === 'undefined') return
  let styleNode = document.getElementById(STYLES_ID)
  if (!styleNode) {
    styleNode = document.createElement('style')
    styleNode.id = STYLES_ID
    document.head.appendChild(styleNode)
  }
  if (styleNode.textContent !== ASSETS_CSS) styleNode.textContent = ASSETS_CSS
}
