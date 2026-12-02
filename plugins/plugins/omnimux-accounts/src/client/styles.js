/**
 * Stylesheet for the Accounts app. CSS-in-JS string injection (same pattern as
 * the hub's sidebar-entry.js) because esbuild bundles this package without a
 * CSS output path — a CSS Module import cannot build. All class names are
 * prefixed `.omnimux-accounts-`; colors go through `var(--dsw-alias-*, fallback)`
 * (platform brand colors are the documented exception). Spacing 8/12/16/24,
 * cards 12px radius / 16px padding.
 */

export const STYLES = `
/* 全站一级页骨架契约类（Issue 1977 · 契约 §二·补）：整页唯一滚动区 + 导航栈到顶吸附，声明与其它插件逐字一致 */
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
.omnimux-accounts-stage {
  position: relative;
  width: 100%;
  height: 100%;
  display: flex;
  flex-direction: column;
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-primary, inherit);
  overflow: auto;
  pointer-events: auto;
}
.omnimux-accounts-stage[data-visible="false"] {
  display: none !important;
  pointer-events: none;
}
.omnimux-accounts-stage-body {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow-y: auto;
  overflow-x: hidden;
}
.omnimux-accounts-root {
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 0 20px 24px;
  color: var(--dsw-alias-label-primary, inherit);
}
.omnimux-accounts-root *,
.omnimux-accounts-root *::before,
.omnimux-accounts-root *::after { box-sizing: border-box; }

/* ---------- action row (layer 2) ---------- */
.omnimux-accounts-action-row {
  flex: none;
  display: flex;
  align-items: center;
  gap: 10px;
  padding-top: 8px;
}

/* ---------- overview bar ---------- */
.omnimux-accounts-overview {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(140px, 1fr));
  gap: 12px;
  align-items: stretch;
  margin: 0;
}
.omnimux-accounts-stat {
  display: flex !important;
  flex-direction: column !important;
  align-items: flex-start !important;
  justify-content: space-between !important;
  gap: 8px !important;
  min-height: 72px !important;
  height: auto !important;
  padding: 12px 16px !important;
  border: 1px solid var(--dsw-alias-border-l2) !important;
  border-radius: 12px !important;
  background: var(--dsw-alias-bg-layer-1, rgba(128,128,128,0.04)) !important;
  color: inherit !important;
  font: inherit !important;
  text-align: left !important;
  white-space: normal !important;
  cursor: pointer !important;
  user-select: none !important;
  box-shadow: none !important;
  transition: background-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),
              border-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),
              transform var(--omnimux-motion-dur-press, 90ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),
              box-shadow var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)) !important;
}
.omnimux-accounts-stat:hover {
  background: var(--dsw-alias-interactive-bg-hover, rgba(128,128,128,0.12)) !important;
  border-color: var(--dsw-alias-border-l3, rgba(255,255,255,0.22)) !important;
}
.omnimux-accounts-stat:active {
  transform: scale(var(--omnimux-motion-press-scale-subtle, 0.985)) !important;
  background: var(--dsw-alias-interactive-bg-active, rgba(128,128,128,0.18)) !important;
}
.omnimux-accounts-stat:focus {
  outline: none !important;
}
.omnimux-accounts-stat:focus-visible {
  outline: 2px solid var(--dsw-alias-brand-primary, #4c8dff) !important;
  outline-offset: 2px !important;
}
.omnimux-accounts-stat[aria-pressed="true"] {
  background: var(--dsw-alias-button-ghost-active-fill, rgba(255,255,255,0.14)) !important;
  border-color: var(--dsw-alias-button-ghost-active-border, rgba(255,255,255,0.26)) !important;
}
.omnimux-accounts-stat[aria-pressed="true"]:hover {
  background: var(--dsw-alias-button-ghost-active-hover, rgba(255,255,255,0.2)) !important;
  border-color: var(--dsw-alias-button-ghost-active-border, rgba(255,255,255,0.26)) !important;
}
.omnimux-accounts-stat:disabled {
  cursor: default !important;
  opacity: 0.6 !important;
  transform: none !important;
}
.omnimux-accounts-stat > [class*="Button-label"],
.omnimux-accounts-stat > span:first-child {
  display: flex !important;
  flex-direction: column !important;
  align-items: flex-start !important;
  justify-content: space-between !important;
  gap: 8px !important;
  width: 100% !important;
  min-width: 0 !important;
  white-space: normal !important;
}
@media (prefers-reduced-motion: reduce) {
  .omnimux-accounts-stat {
    transition: none !important;
  }
  .omnimux-accounts-stat:active {
    transform: none !important;
  }
}
.omnimux-accounts-stat-head {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.omnimux-accounts-stat-label {
  font-size: 12px;
  line-height: 16px;
  color: var(--dsw-alias-label-secondary, rgba(255,255,255,0.72));
  font-weight: 500;
}
.omnimux-accounts-stat-value {
  font-size: 24px;
  font-weight: 600;
  line-height: 32px;
  font-variant-numeric: tabular-nums;
  letter-spacing: -0.3px;
  color: var(--dsw-alias-label-primary, #ffffff);
}
.omnimux-accounts-toolbar {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: nowrap;
  margin-bottom: 0;
}
/* ---------- filter bar ---------- */
.omnimux-accounts-filterbar {
  flex: 1 1 auto;
  min-width: 0;
  padding: 0;
  height: 44px;
}
.omnimux-accounts-filter-actions {
  display: inline-flex;
  flex-wrap: nowrap;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}
.omnimux-accounts-search {
  flex: 1 1 200px;
  min-width: 140px;
  max-width: 240px;
  height: 32px;
  padding: 0 12px;
  border: 1px solid var(--dsw-alias-border-l2, rgba(255,255,255,0.12));
  border-radius: 8px;
  background: var(--dsw-alias-bg-layer-1, rgba(255,255,255,0.04));
  color: inherit;
  font: inherit;
  font-size: 13px;
  transition: border-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),
              background-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),
              box-shadow var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
}
.omnimux-accounts-search:hover {
  border-color: var(--dsw-alias-border-l3, rgba(255,255,255,0.22));
  background: var(--dsw-alias-interactive-bg-hover, rgba(255,255,255,0.07));
}
.omnimux-accounts-search:focus {
  outline: none;
  border-color: var(--dsw-alias-brand-primary, #3b82f6);
  box-shadow: 0 0 0 2px var(--dsw-alias-state-business-tertiary, rgba(59,130,246,0.22));
  background: var(--dsw-alias-bg-layer-1, rgba(255,255,255,0.06));
}
.omnimux-accounts-search::placeholder {
  color: var(--dsw-alias-label-tertiary, rgba(255,255,255,0.38));
}

/* ---------- dropdown select ---------- */
.omnimux-accounts-dropdown {
  position: relative;
  display: inline-block;
  flex-shrink: 0;
}
.omnimux-accounts-dropdown-trigger {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  height: 32px;
  padding: 0 10px 0 12px;
  border: 1px solid var(--dsw-alias-border-l2, rgba(255,255,255,0.12));
  border-radius: 8px;
  background-color: var(--dsw-alias-bg-layer-1, rgba(255,255,255,0.04));
  color: var(--dsw-alias-label-primary, inherit);
  font: inherit;
  font-size: 13px;
  cursor: pointer;
  white-space: nowrap;
  user-select: none;
  transition: background-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),
              border-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),
              box-shadow var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
}
.omnimux-accounts-dropdown-trigger:not(:disabled):hover {
  background-color: var(--dsw-alias-interactive-bg-hover, rgba(255,255,255,0.08));
  border-color: var(--dsw-alias-border-l3, rgba(255,255,255,0.22));
}
.omnimux-accounts-dropdown-trigger--open {
  background-color: var(--dsw-alias-interactive-bg-hover, rgba(255,255,255,0.08));
  border-color: var(--dsw-alias-brand-primary, #3b82f6);
  box-shadow: 0 0 0 2px var(--dsw-alias-state-business-tertiary, rgba(59,130,246,0.22));
}
.omnimux-accounts-dropdown-trigger:disabled {
  cursor: default;
  opacity: 0.5;
}
.omnimux-accounts-dropdown-label {
  line-height: 1;
}
.omnimux-accounts-dropdown-chevron {
  flex-shrink: 0;
  opacity: 0.55;
  transition: transform var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-spatial, cubic-bezier(0.32, 0.72, 0, 1)),
              opacity var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
}
.omnimux-accounts-dropdown-trigger:hover .omnimux-accounts-dropdown-chevron {
  opacity: 0.85;
}
.omnimux-accounts-dropdown-trigger--open .omnimux-accounts-dropdown-chevron {
  transform: rotate(180deg);
  opacity: 1;
  stroke: var(--dsw-alias-brand-primary, #3b82f6);
}
.omnimux-accounts-dropdown-menu {
  position: absolute;
  top: calc(100% + 5px);
  left: 0;
  z-index: 50;
  min-width: 100%;
  width: max-content;
  max-width: 240px;
  max-height: 280px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 5px;
  border: 1px solid var(--dsw-alias-border-l2, rgba(255,255,255,0.14));
  border-radius: 10px;
  background: var(--dsw-alias-bg-layer-2, var(--dsw-alias-bg-base));
  box-shadow: 0 10px 28px var(--dsw-alias-bg-mask-1, rgba(0, 0, 0, 0.5)), 0 2px 8px var(--dsw-alias-bg-mask-1, rgba(0, 0, 0, 0.3));
  animation: omnimux-accounts-menu-pop var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)) forwards;
}
@keyframes omnimux-accounts-menu-pop {
  from {
    opacity: 0.94;
    transform: translateY(-4px) scale(0.985);
  }
  to {
    opacity: 1;
    transform: translateY(0) scale(1);
  }
}
.omnimux-accounts-dropdown-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  width: 100%;
  padding: 6px 10px;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--dsw-alias-label-secondary, rgba(255,255,255,0.8));
  font: inherit;
  font-size: 13px;
  line-height: 1.4;
  text-align: left;
  white-space: nowrap;
  cursor: pointer;
  user-select: none;
  transition: background 0.1s ease, color 0.1s ease;
}
.omnimux-accounts-dropdown-item:hover {
  background: var(--dsw-alias-interactive-bg-hover, rgba(255,255,255,0.08));
  color: var(--dsw-alias-label-primary, #ffffff);
}
.omnimux-accounts-dropdown-item--selected {
  background: var(--dsw-alias-state-business-tertiary, rgba(59, 130, 246, 0.12));
  color: var(--dsw-alias-brand-primary, #60a5fa);
  font-weight: 500;
}
.omnimux-accounts-dropdown-item--selected:hover {
  background: var(--dsw-alias-state-business-tertiary, rgba(59, 130, 246, 0.2));
  color: var(--dsw-alias-brand-primary, #93c5fd);
}
.omnimux-accounts-dropdown-item-text {
  flex: 1 1 auto;
}
.omnimux-accounts-dropdown-check {
  flex-shrink: 0;
  stroke: var(--dsw-alias-brand-primary, #60a5fa);
}

.omnimux-accounts-select {
  appearance: none;
  -webkit-appearance: none;
  -moz-appearance: none;
  flex-shrink: 0;
  height: 32px;
  padding: 0 28px 0 12px;
  border: 1px solid var(--dsw-alias-border-l2, rgba(255,255,255,0.12));
  border-radius: 8px;
  background-color: var(--dsw-alias-bg-layer-1, rgba(255,255,255,0.04));
  background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16' width='12' height='12' fill='none' stroke='rgba(255,255,255,0.45)' stroke-width='1.5' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='m4 6 4 4 4-4'/%3E%3C/svg%3E");
  background-repeat: no-repeat;
  background-position: right 8px center;
  color: var(--dsw-alias-label-primary, inherit);
  font: inherit;
  font-size: 13px;
  cursor: pointer;
  transition: background-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),
              border-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),
              box-shadow var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
}
.omnimux-accounts-select:hover {
  background-color: var(--dsw-alias-interactive-bg-hover, rgba(255,255,255,0.08));
  border-color: var(--dsw-alias-border-l3, rgba(255,255,255,0.22));
}
.omnimux-accounts-select:focus {
  outline: none;
  border-color: var(--dsw-alias-brand-primary, #3b82f6);
  box-shadow: 0 0 0 2px var(--dsw-alias-state-business-tertiary, rgba(59,130,246,0.22));
}
.omnimux-accounts-select option {
  background-color: var(--dsw-alias-bg-layer-2, #1a1a1c);
  color: var(--dsw-alias-label-primary, #ededed);
}
.omnimux-accounts-select:disabled { cursor: default; opacity: 0.5; }

/* ---------- card grid ---------- */
.omnimux-accounts-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(240px, 1fr));
  align-items: stretch;
  gap: 12px;
}
.omnimux-accounts-card {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-height: 168px;
  padding: 16px;
  border: 1px solid var(--dsw-alias-border-l2, rgba(255,255,255,0.08));
  border-radius: 12px;
  background: var(--dsw-alias-bg-layer-1, rgba(255,255,255,0.04));
  transition: background-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),
              border-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),
              transform var(--omnimux-motion-dur-press, 90ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
}
.omnimux-accounts-card:hover {
  background: var(--dsw-alias-interactive-bg-hover, rgba(128,128,128,0.08));
  border-color: var(--dsw-alias-border-l3, rgba(255,255,255,0.18));
}
.omnimux-accounts-card:active {
  transform: scale(var(--omnimux-motion-press-scale-subtle, 0.985));
}
.omnimux-accounts-card[data-busy="true"] { opacity: 0.6; }
.omnimux-accounts-card[data-selected="true"] {
  border-color: var(--dsw-alias-brand-primary);
}
.omnimux-accounts-card-head {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
  padding-right: 32px; /* keep the title clear of the ⋯ button */
}
.omnimux-accounts-card-check {
  flex: 0 0 auto;
  width: 14px;
  height: 14px;
  margin: 0;
  accent-color: var(--dsw-alias-brand-primary);
  cursor: pointer;
}
.omnimux-accounts-card-check:disabled {
  cursor: default;
}
.omnimux-accounts-avatar {
  flex: 0 0 auto;
  width: 40px;
  height: 40px;
  border-radius: 8px;
  object-fit: cover;
  display: block;
}
.omnimux-accounts-avatar-fallback {
  flex: 0 0 auto;
  width: 40px;
  height: 40px;
  border-radius: 8px;
  display: grid;
  place-items: center;
  background: var(--dsw-alias-interactive-bg-hover, rgba(128,128,128,0.18));
  color: var(--dsw-alias-label-primary, inherit);
  font-size: 16px;
  font-weight: 600;
  user-select: none;
}
.omnimux-accounts-id {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
.omnimux-accounts-name {
  margin: 0;
  font-size: 15px;
  font-weight: 600;
  line-height: 22px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.omnimux-accounts-username {
  margin: 0;
  font-size: 12px;
  line-height: 16px;
  color: var(--dsw-alias-label-secondary, rgba(255,255,255,0.72));
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.omnimux-accounts-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.omnimux-accounts-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 11px;
  line-height: 16px;
  white-space: nowrap;
}
.omnimux-accounts-chip--solid {
  background: var(--dsw-alias-bg-module-platform);
  color: var(--dsw-alias-label-primary);
}
.omnimux-accounts-chip--accent {
  background: color-mix(in srgb, var(--dsw-accounts-platform-color, rgba(128,128,128,1)) 16%, transparent);
  color: var(--dsw-accounts-platform-color, var(--dsw-alias-label-primary, inherit));
}
.omnimux-accounts-chip--group {
  background: var(--dsw-alias-interactive-bg-hover, rgba(128,128,128,0.12));
  color: var(--dsw-alias-label-secondary, rgba(255,255,255,0.72));
}

/* ---------- status ---------- */
.omnimux-accounts-dot {
  flex: 0 0 auto;
  width: 8px;
  height: 8px;
  border-radius: 999px;
  display: inline-block;
}
.omnimux-accounts-dot--active {
  background: var(--dsw-alias-state-success-primary, #4caf7d);
}
.omnimux-accounts-dot--expiring {
  background: var(--dsw-alias-state-warn-primary, #d9a13b);
}
.omnimux-accounts-dot--needsAttention {
  background: var(--dsw-alias-state-warn-primary, #b45309);
}
.omnimux-accounts-dot--platforms {
  background: var(--dsw-alias-brand-primary, #4c8dff);
}
.omnimux-accounts-dot--total {
  background: var(--dsw-alias-label-secondary, rgba(255,255,255,0.72));
}
.omnimux-accounts-dot--expired,
.omnimux-accounts-dot--error {
  background: var(--dsw-alias-state-error-primary, #e06c75);
}
.omnimux-accounts-status {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  line-height: 18px;
}
.omnimux-accounts-status--expiring { color: var(--dsw-alias-state-warn-primary, #d9a13b); }
.omnimux-accounts-status--expired,
.omnimux-accounts-status--error { color: var(--dsw-alias-state-error-primary, #e06c75); }
.omnimux-accounts-expiry {
  color: var(--dsw-alias-label-secondary);
}
.omnimux-accounts-table-statusrow {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}
.omnimux-accounts-meta {
  margin: 0;
  font-size: 12px;
  line-height: 18px;
  color: var(--dsw-alias-label-secondary, rgba(255,255,255,0.72));
}

/* ---------- agent usable switch ---------- */
.omnimux-accounts-switchrow {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-top: auto;
}
.omnimux-accounts-switch-group {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}
.omnimux-accounts-reauth-btn {
  flex-shrink: 0;
}
.omnimux-accounts-stage .omnimux-accounts-switch,
.omnimux-accounts-stage .omnimux-accounts-switch:hover,
.omnimux-accounts-stage .omnimux-accounts-switch:active,
.omnimux-accounts-drawer-body .omnimux-accounts-switch,
.omnimux-accounts-drawer-body .omnimux-accounts-switch:hover,
.omnimux-accounts-drawer-body .omnimux-accounts-switch:active {
  position: relative;
  width: 36px;
  min-width: 36px;
  height: 20px;
  min-height: 20px;
  padding: 0;
  border: none;
  border-radius: 999px;
  background: var(--dsw-alias-interactive-bg-hover, rgba(128,128,128,0.30));
  cursor: pointer;
  transform: none;
  transition: background-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
  overflow: visible;
}
.omnimux-accounts-stage .omnimux-accounts-switch[aria-checked="true"],
.omnimux-accounts-stage .omnimux-accounts-switch[aria-checked="true"]:hover,
.omnimux-accounts-drawer-body .omnimux-accounts-switch[aria-checked="true"],
.omnimux-accounts-drawer-body .omnimux-accounts-switch[aria-checked="true"]:hover {
  background: var(--dsw-alias-state-success-primary, #4caf7d);
}
.omnimux-accounts-stage .omnimux-accounts-switch:disabled,
.omnimux-accounts-drawer-body .omnimux-accounts-switch:disabled { cursor: default; opacity: 0.5; }
.omnimux-accounts-switch-knob {
  position: absolute;
  top: 2px;
  left: 2px;
  width: 16px;
  height: 16px;
  border-radius: 999px;
  background: var(--dsw-alias-label-primary-foreground, var(--dsw-alias-label-primary-inverted));
  transition: transform var(--omnimux-motion-dur-base, 200ms) var(--omnimux-motion-ease-spatial, cubic-bezier(0.32, 0.72, 0, 1));
  pointer-events: none;
}
.omnimux-accounts-stage .omnimux-accounts-switch[aria-checked="true"] .omnimux-accounts-switch-knob,
.omnimux-accounts-drawer-body .omnimux-accounts-switch[aria-checked="true"] .omnimux-accounts-switch-knob {
  transform: translateX(16px);
}
.omnimux-accounts-switch-label {
  font-size: 12px;
  line-height: 16px;
  color: var(--dsw-alias-label-secondary, rgba(255,255,255,0.72));
}

/* ---------- card menu + confirm popover ---------- */
.omnimux-accounts-more {
  position: absolute;
  top: 8px;
  right: 8px;
  z-index: 1;
  display: grid;
  place-items: center;
  width: 26px;
  height: 26px;
  padding: 0;
  border: 1px solid var(--dsw-alias-border-l2, rgba(255,255,255,0.16));
  border-radius: 8px;
  background: transparent;
  color: inherit;
  font: inherit;
  font-size: 16px;
  line-height: 1;
  cursor: pointer;
  transition: background-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),
              transform var(--omnimux-motion-dur-press, 90ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
}
.omnimux-accounts-more:not(:disabled):hover {
  background: var(--dsw-alias-interactive-bg-hover, rgba(128,128,128,0.12));
}
.omnimux-accounts-more:not(:disabled):active {
  transform: scale(var(--omnimux-motion-press-scale, 0.96));
}
.omnimux-accounts-popover {
  position: absolute;
  top: 38px;
  right: 8px;
  z-index: 5;
  min-width: 200px;
  max-width: 280px;
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 6px;
  border: 1px solid var(--dsw-alias-border-l2, rgba(255,255,255,0.16));
  border-radius: 10px;
  background: var(--dsw-alias-bg-base, #16181d);
  box-shadow: 0 8px 24px var(--dsw-alias-bg-mask-1, rgba(0,0,0,0.35));
  animation: omnimux-accounts-menu-pop var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)) forwards;
}
.omnimux-accounts-menuitem {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 2px;
  padding: 6px 10px;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: inherit;
  font: inherit;
  font-size: 13px;
  text-align: left;
  cursor: pointer;
  transition: background-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
}
.omnimux-accounts-menuitem:not(:disabled):hover {
  background: var(--dsw-alias-interactive-bg-hover, rgba(128,128,128,0.12));
}
.omnimux-accounts-menuitem:disabled { cursor: default; opacity: 0.5; }
.omnimux-accounts-menuitem--danger {
  color: var(--dsw-alias-state-error-primary, #e06c75);
}
.omnimux-accounts-popover-text {
  margin: 0;
  font-size: 13px;
  line-height: 1.5;
}
.omnimux-accounts-popover-summary {
  margin: 0;
  font-size: 12px;
  line-height: 1.5;
  opacity: 0.7;
}
.omnimux-accounts-popover-actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  margin-top: 8px;
}
.omnimux-accounts-btn {
  flex: 0 0 auto;
  padding: 4px 10px;
  border: 1px solid var(--dsw-alias-border-l2, rgba(255,255,255,0.16));
  border-radius: 8px;
  background: transparent;
  color: inherit;
  font: inherit;
  font-size: 13px;
  cursor: pointer;
}
.omnimux-accounts-btn:not(:disabled):hover {
  background: var(--dsw-alias-interactive-bg-hover, rgba(128,128,128,0.12));
}
.omnimux-accounts-btn:disabled { cursor: default; opacity: 0.5; }
.omnimux-accounts-btn--primary {
  border: none;
  background: var(--dsw-alias-interactive-bg-hover, rgba(128,128,128,0.22));
}
.omnimux-accounts-btn--danger {
  color: var(--dsw-alias-state-error-primary, #e06c75);
}

/* ---------- skeleton / empty / error ---------- */
.omnimux-accounts-skeleton {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(240px, 1fr));
  gap: 12px;
}
.omnimux-accounts-skeleton-card {
  height: 168px;
  border: 1px solid var(--dsw-alias-border-l2, rgba(255,255,255,0.08));
  border-radius: 12px;
  background: var(--dsw-alias-interactive-bg-hover, rgba(128,128,128,0.08));
  animation: omnimux-accounts-pulse 1.2s ease-in-out infinite;
}
.omnimux-accounts-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 12px;
  padding: 48px 16px;
  border: 1px dashed var(--dsw-alias-border-l2, rgba(255,255,255,0.16));
  border-radius: 12px;
}
.omnimux-accounts-empty-text {
  margin: 0;
  font-size: 13px;
  line-height: 1.6;
  color: var(--dsw-alias-label-secondary, rgba(255,255,255,0.72));
  text-align: center;
}
.omnimux-accounts-error {
  margin: 0;
  padding: 8px 12px;
  border: 1px solid color-mix(in srgb, var(--dsw-alias-state-error-primary, #e06c75) 40%, transparent);
  border-radius: 8px;
  color: var(--dsw-alias-state-error-primary, #e06c75);
  font-size: 13px;
  line-height: 1.5;
}
.omnimux-accounts-muted {
  margin: 0;
  font-size: 13px;
  line-height: 1.6;
  color: var(--dsw-alias-label-secondary, rgba(255,255,255,0.72));
}
.omnimux-accounts-filter-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 10px;
  padding: 36px 16px;
  border: 1px dashed var(--dsw-alias-border-l2);
  border-radius: 12px;
}
@keyframes omnimux-accounts-pulse {
  0%, 100% { opacity: 0.55; }
  50% { opacity: 1; }
}

/* ---------- table view + bulk bar (T05 wiring; styles land now) ---------- */
.omnimux-accounts-tablewrap {
  overflow: auto;
  border: 1px solid var(--dsw-alias-border-l2, rgba(255,255,255,0.08));
  border-radius: 12px;
}
.omnimux-accounts-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 13px;
}
.omnimux-accounts-table th {
  position: sticky;
  top: 0;
  z-index: 1;
  padding: 8px 12px;
  background: var(--dsw-alias-bg-base, #16181d);
  text-align: left;
  font-weight: 600;
  font-size: 12px;
  color: var(--dsw-alias-label-secondary, rgba(255,255,255,0.72));
  border-bottom: 1px solid var(--dsw-alias-border-l2, rgba(255,255,255,0.12));
}
.omnimux-accounts-table td {
  padding: 8px 12px;
  border-bottom: 1px solid var(--dsw-alias-border-l2, rgba(255,255,255,0.06));
  vertical-align: middle;
  white-space: nowrap;
  transition: background-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
}
.omnimux-accounts-table tr:last-child td { border-bottom: none; }
.omnimux-accounts-table tbody tr:hover {
  background: var(--dsw-alias-interactive-bg-hover, rgba(128,128,128,0.08));
}
.omnimux-accounts-row-selected {
  background: color-mix(in srgb, var(--dsw-alias-state-business-primary, #4c8dff) 10%, transparent);
}
.omnimux-accounts-table-check { width: 36px; }
.omnimux-accounts-table input[type="checkbox"] {
  accent-color: var(--dsw-alias-state-business-primary, #4c8dff);
  cursor: pointer;
}
.omnimux-accounts-table input[type="checkbox"]:disabled { cursor: default; }
.omnimux-accounts-thtext {
  font-size: 12px;
  font-weight: 600;
}
.omnimux-accounts-cell-id {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}
.omnimux-accounts-cellmenu {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  vertical-align: middle;
  position: relative;
}
/* Table-only overrides. Default .omnimux-accounts-more / .omnimux-accounts-popover
   stay absolute so grid cards keep pinning the ⋯ to the card corner. */
.omnimux-accounts-cellmenu .omnimux-accounts-more {
  position: static;
  top: auto;
  right: auto;
  z-index: auto;
  width: 26px;
  height: 26px;
}
.omnimux-accounts-cellmenu .omnimux-accounts-popover {
  top: calc(100% + 4px);
  right: 0;
  left: auto;
  z-index: 6;
  min-width: 200px;
  max-width: min(280px, 70vw);
}
.omnimux-accounts-table tbody tr:last-child .omnimux-accounts-cellmenu .omnimux-accounts-popover,
.omnimux-accounts-table tbody tr:nth-last-child(2) .omnimux-accounts-cellmenu .omnimux-accounts-popover {
  top: auto;
  bottom: calc(100% + 4px);
}
.omnimux-accounts-bulkbar {
  position: sticky;
  bottom: 0;
  z-index: 2;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  padding: 8px 12px;
  border: 1px solid var(--dsw-alias-border-l2, rgba(255,255,255,0.16));
  border-radius: 10px;
  background: var(--dsw-alias-bg-base, #16181d);
  box-shadow: 0 -4px 16px var(--dsw-alias-bg-mask-1, rgba(0,0,0,0.25));
  animation: omnimux-accounts-bulk-enter var(--omnimux-motion-dur-base, 200ms) var(--omnimux-motion-ease-spatial, cubic-bezier(0.32, 0.72, 0, 1)) forwards;
}
@keyframes omnimux-accounts-bulk-enter {
  from { opacity: 0.94; transform: translateY(8px); }
  to { opacity: 1; transform: translateY(0); }
}
@keyframes omnimux-accounts-fade {
  from { opacity: 0; }
  to { opacity: 1; }
}
@keyframes omnimux-accounts-dialog-enter {
  from { opacity: 0.92; transform: translateY(6px) scale(0.985); }
  to { opacity: 1; transform: translateY(0) scale(1); }
}
@keyframes omnimux-accounts-reduced-pulse {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.42; }
}
.omnimux-accounts-bulkbar .omnimux-accounts-popover {
  top: auto;
  bottom: 44px;
}
.omnimux-accounts-bulk-text {
  font-size: 13px;
  color: var(--dsw-alias-label-secondary, rgba(255,255,255,0.72));
}
.omnimux-accounts-bulk-progress {
  font-size: 12px;
  color: var(--dsw-alias-label-secondary, rgba(255,255,255,0.72));
  font-variant-numeric: tabular-nums;
}

/* ---------- notice (non-error feedback channel) ---------- */
.omnimux-accounts-notice {
  margin: 0;
  font-size: 13px;
  line-height: 1.5;
  color: var(--dsw-alias-state-success-primary, #4caf7d);
}

/* ---------- connect modal ---------- */
.omnimux-accounts-modal-overlay {
  position: fixed;
  inset: 0;
  z-index: 300;
  display: grid;
  place-items: center;
  padding: 24px;
  background: var(--dsw-alias-bg-mask-1, rgba(0,0,0,0.55));
  animation: omnimux-accounts-fade var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)) forwards;
}
.omnimux-accounts-modal {
  width: min(480px, 100%);
  max-height: min(560px, 100%);
  overflow: auto;
  display: flex;
  flex-direction: column;
  border: 1px solid var(--dsw-alias-border-l2, rgba(255,255,255,0.16));
  border-radius: 12px;
  background: var(--dsw-alias-bg-base, #16181d);
  box-shadow: 0 16px 48px var(--dsw-alias-bg-mask-1, rgba(0,0,0,0.45));
  animation: omnimux-accounts-dialog-enter var(--omnimux-motion-dur-base, 200ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)) forwards;
}
.omnimux-accounts-modal-head {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 12px 16px;
  border-bottom: 1px solid var(--dsw-alias-border-l2, rgba(255,255,255,0.08));
}
.omnimux-accounts-modal-title {
  margin: 0;
  flex: 1;
  font-size: 15px;
  font-weight: 600;
  line-height: 22px;
}
.omnimux-accounts-modal-close {
  display: grid;
  place-items: center;
  width: 28px;
  height: 28px;
  padding: 0;
  border: none;
  border-radius: 8px;
  background: transparent;
  color: inherit;
  font: inherit;
  font-size: 20px;
  line-height: 1;
  cursor: pointer;
}
.omnimux-accounts-modal-close:not(:disabled):hover {
  background: var(--dsw-alias-interactive-bg-hover, rgba(128,128,128,0.12));
}
.omnimux-accounts-modal-body {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 16px;
}
.omnimux-accounts-modal-text {
  margin: 0;
  font-size: 13px;
  line-height: 1.6;
}
.omnimux-accounts-modal-actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}
.omnimux-accounts-modal-link {
  align-self: flex-start;
}
.omnimux-accounts-modal-subtitle {
  margin: 0 0 16px 0;
  font-size: 13px;
  line-height: 18px;
  color: var(--dsw-alias-label-secondary, rgba(255,255,255,0.72));
}
.omnimux-accounts-platform-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 12px;
}
.omnimux-accounts-platform-grid--single {
  grid-template-columns: minmax(0, 1fr);
}
.omnimux-accounts-platform-grid--double {
  grid-template-columns: repeat(2, minmax(0, 1fr));
}
.omnimux-accounts-platform-btn {
  position: relative;
  display: flex;
  flex-direction: row;
  align-items: center;
  gap: 10px;
  width: 100%;
  box-sizing: border-box;
  min-height: 68px;
  padding: 12px 12px;
  border: 1px solid var(--dsw-alias-border-l2, rgba(255,255,255,0.12));
  border-radius: 12px;
  background: var(--dsw-alias-bg-layer-1, rgba(255,255,255,0.04));
  color: inherit;
  cursor: pointer;
  text-align: left;
  white-space: normal;
  transition: background-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),
              border-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),
              transform var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
  justify-content: flex-start;
  font: inherit;
}
.omnimux-accounts-platform-btn:not(:disabled):hover {
  background: var(--dsw-alias-interactive-bg-hover, rgba(128,128,128,0.12));
  border-color: var(--dsw-alias-border-l3, rgba(255,255,255,0.22));
  transform: translateY(-1px);
}
.omnimux-accounts-platform-btn:active {
  transform: scale(var(--omnimux-motion-press-scale-subtle, 0.985));
  transition-duration: var(--omnimux-motion-dur-press, 90ms);
  background: var(--dsw-alias-interactive-bg-active, rgba(128,128,128,0.18));
}
.omnimux-accounts-platform-btn:disabled { cursor: default; opacity: 0.5; }
.omnimux-accounts-platform-btn--coming {
  cursor: not-allowed;
  opacity: 0.48;
  border-style: dashed;
}
.omnimux-accounts-platform-btn--coming:hover {
  transform: none;
  background: var(--dsw-alias-bg-layer-1, rgba(255,255,255,0.04));
  border-color: var(--dsw-alias-border-l2, rgba(255,255,255,0.12));
}
.omnimux-accounts-coming-section {
  margin-top: 14px;
}
.omnimux-accounts-coming-strip {
  background: var(--dsw-alias-bg-layer-1, rgba(255,255,255,0.03));
  border: 1px dashed var(--dsw-alias-border-l2, rgba(255,255,255,0.12));
  border-radius: 12px;
  padding: 10px 14px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  box-sizing: border-box;
}
.omnimux-accounts-coming-left {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}
.omnimux-accounts-coming-icons {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}
.omnimux-accounts-mini-icon {
  width: 24px;
  height: 24px;
  border-radius: 6px;
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}
.omnimux-accounts-coming-text {
  font-size: 12px;
  line-height: 16px;
  color: var(--dsw-alias-label-secondary, rgba(255,255,255,0.72));
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.omnimux-accounts-brand-icon {
  width: 42px;
  height: 42px;
  border-radius: 10px;
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  position: relative;
  overflow: hidden;
}
.omnimux-accounts-brand-icon--tiktok {
  background: var(--omnimux-brand-tiktok, #000000);
  border: 1px solid var(--dsw-alias-border-l2, rgba(255,255,255,0.14));
  color: var(--dsw-alias-label-on-color, #ffffff);
}
.omnimux-accounts-brand-icon--instagram {
  background: radial-gradient(circle at 30% 107%, #fdf497 0%, #fdf497 5%, #fd5949 45%, #d6249f 60%, #285aeb 90%); /* exempt-ui03 官方品牌渐变色 */
  color: var(--dsw-alias-label-on-color, #ffffff);
}
.omnimux-accounts-brand-icon--youtube {
  background: var(--dsw-static-red-600);
  color: var(--dsw-alias-label-on-color);
}
.omnimux-accounts-brand-icon--x {
  background: var(--dsw-static-neutral-900);
  border: 1px solid var(--dsw-alias-border-l2);
  color: var(--dsw-alias-label-on-color);
}
.omnimux-accounts-brand-icon--facebook {
  background: var(--dsw-static-blue-600);
  color: var(--dsw-alias-label-on-color);
}
.omnimux-accounts-platform-info {
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.omnimux-accounts-platform-name-row {
  display: flex;
  align-items: center;
  gap: 8px;
}
.omnimux-accounts-platform-name {
  font-size: 14px;
  font-weight: 600;
  line-height: 20px;
  color: var(--dsw-alias-label-primary, #ffffff);
}
.omnimux-accounts-platform-desc {
  font-size: 12px;
  line-height: 16px;
  color: var(--dsw-alias-label-tertiary, rgba(255,255,255,0.48));
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.omnimux-accounts-platform-soon {
  font-size: 11px;
  line-height: 16px;
  padding: 1px 8px;
  border-radius: 999px;
  background: var(--dsw-alias-interactive-bg-hover, rgba(128,128,128,0.18));
  color: var(--dsw-alias-label-secondary, rgba(255,255,255,0.72));
  white-space: nowrap;
}
.omnimux-accounts-platform-action {
  color: var(--dsw-alias-label-tertiary, rgba(255,255,255,0.48));
  opacity: 0;
  transform: translateX(-4px);
  transition: opacity var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),
              transform var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),
              color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}
.omnimux-accounts-platform-btn:not(:disabled):hover .omnimux-accounts-platform-action {
  opacity: 1;
  transform: translateX(0);
  color: var(--dsw-alias-label-primary, #ffffff);
}
.omnimux-accounts-modal-security {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-top: 16px;
  padding-top: 12px;
  border-top: 1px solid var(--dsw-alias-border-l1, rgba(255,255,255,0.06));
  font-size: 12px;
  line-height: 16px;
  color: var(--dsw-alias-label-tertiary, rgba(255,255,255,0.48));
}
.omnimux-accounts-security-icon {
  flex-shrink: 0;
  color: var(--dsw-alias-label-tertiary, rgba(255,255,255,0.48));
}

/* ---------- empty state ---------- */
.omnimux-accounts-empty-icon {
  color: var(--dsw-alias-label-secondary, rgba(255,255,255,0.72));
}
.omnimux-accounts-empty-title {
  margin: 0;
  font-size: 15px;
  font-weight: 600;
  line-height: 22px;
}
.omnimux-accounts-empty-platforms {
  display: flex;
  flex-direction: column;
  gap: 12px;
  width: 100%;
  padding-top: 12px;
  border-top: 1px dashed var(--dsw-alias-border-l2, rgba(255,255,255,0.16));
}
.omnimux-accounts-empty-group {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
}
.omnimux-accounts-empty-grouptitle {
  margin: 0;
  font-size: 12px;
  line-height: 16px;
  color: var(--dsw-alias-label-secondary, rgba(255,255,255,0.72));
}
.omnimux-accounts-empty-soonchip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}


/* ---------- unified hub seat bar, provider notice & inspector drawer ---------- */
.omnimux-accounts-seatbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  padding: 10px 14px;
  margin-bottom: 12px;
  border-radius: 10px;
  background: var(--dsw-alias-bg-layer-1);
  border: 1px solid var(--dsw-alias-border-l2);
}
.omnimux-accounts-seatbar-rate {
  font-size: 12px;
  line-height: 18px;
  color: var(--dsw-alias-label-secondary);
}
.omnimux-accounts-provider-warn {
  margin: 0 0 12px;
  padding: 8px 12px;
  border-radius: 8px;
  font-size: 12px;
  line-height: 18px;
  color: var(--dsw-alias-state-warn-primary);
  background: var(--dsw-alias-bg-layer-1);
  border: 1px solid var(--dsw-alias-border-l2);
}
.omnimux-accounts-drawer-body {
  display: flex;
  flex-direction: column;
  gap: 16px;
}
.omnimux-accounts-drawer-identity {
  display: flex;
  align-items: center;
  gap: 12px;
}
.omnimux-accounts-drawer-tags {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.omnimux-accounts-drawer-section {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.omnimux-accounts-drawer-heading {
  margin: 0;
  font-size: 13px;
  font-weight: 600;
  line-height: 18px;
  color: var(--dsw-alias-label-primary);
}
.omnimux-accounts-drawer-kv {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  font-size: 13px;
  line-height: 20px;
}
.omnimux-accounts-drawer-label {
  color: var(--dsw-alias-label-secondary);
}
.omnimux-accounts-drawer-val {
  color: var(--dsw-alias-label-primary);
  font-weight: 500;
}
.omnimux-accounts-drawer-seatbox {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px;
  border-radius: 10px;
  background: var(--dsw-alias-bg-layer-1);
  border: 1px solid var(--dsw-alias-border-l2);
}
.omnimux-accounts-drawer-hint {
  margin: 0;
  font-size: 12px;
  line-height: 18px;
  color: var(--dsw-alias-label-secondary);
}
.omnimux-accounts-drawer-actions,
.omnimux-accounts-drawer-footer {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
}
.omnimux-accounts-drawer-groupform {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}
.omnimux-accounts-drawer-groupform > :first-child {
  flex: 1 1 180px;
  min-width: 0;
}
.omnimux-accounts-renew-preview {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-top: 12px;
  padding: 12px;
  border-radius: 8px;
  background: var(--dsw-alias-bg-layer-1);
  border: 1px solid var(--dsw-alias-border-l2);
}

/* ---------- focus visibility (keyboard only) ---------- */
.omnimux-accounts-root :focus-visible {
  outline: 2px solid var(--dsw-alias-state-business-primary, #4c8dff);
  outline-offset: 1px;
}

@media (prefers-reduced-motion: reduce) {
  .omnimux-accounts-skeleton-card {
    animation: omnimux-accounts-reduced-pulse 1.6s ease-in-out infinite;
  }
  .omnimux-accounts-dropdown-menu,
  .omnimux-accounts-popover,
  .omnimux-accounts-bulkbar,
  .omnimux-accounts-modal-overlay,
  .omnimux-accounts-modal {
    animation: none;
  }
  .omnimux-accounts-search,
  .omnimux-accounts-dropdown-trigger,
  .omnimux-accounts-dropdown-chevron,
  .omnimux-accounts-dropdown-item,
  .omnimux-accounts-select,
  .omnimux-accounts-card,
  .omnimux-accounts-stage .omnimux-accounts-switch,
  .omnimux-accounts-drawer-body .omnimux-accounts-switch,
  .omnimux-accounts-switch-knob,
  .omnimux-accounts-more,
  .omnimux-accounts-menuitem,
  .omnimux-accounts-table td,
  .omnimux-accounts-platform-btn,
  .omnimux-accounts-platform-action {
    transition: none;
  }
  .omnimux-accounts-card:active,
  .omnimux-accounts-more:not(:disabled):active,
  .omnimux-accounts-platform-btn:not(:disabled):hover,
  .omnimux-accounts-platform-btn:active {
    transform: none;
  }
}
`

const STYLE_ELEMENT_ID = 'omnimux-accounts-styles'

/**
 * Idempotent <style> injection into document.head.
 * @returns {void}
 */
export function injectAccountsStyles() {
  if (typeof document === 'undefined') return
  let style = document.getElementById(STYLE_ELEMENT_ID)
  if (!style) {
    style = document.createElement('style')
    style.id = STYLE_ELEMENT_ID
    document.head.append(style)
  }
  if (style.textContent !== STYLES) style.textContent = STYLES
}
