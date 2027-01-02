export const STYLES_ID = 'omnimux-social-styles'

export const STYLES = `
.omx-stage-sticky {
  position: sticky;
  top: 0;
  z-index: 20;
  background: var(--dsw-alias-bg-base, #111215);
  flex-shrink: 0;
}
.omnimux-social-row-end {
  justify-content: flex-end;
}
.omx-stage-scroll {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  overflow-x: hidden;
}
.omnimux-social-stage,
.omnimux-social-screen-modal {
  --omnimux-social-iphone-rim: linear-gradient(
    155deg,
    color-mix(in srgb, var(--dsw-alias-border-l4) 92%, var(--dsw-alias-bg-layer-3)) 0%,
    var(--dsw-alias-border-l2) 52%,
    color-mix(in srgb, var(--dsw-alias-border-l3) 95%, var(--dsw-alias-bg-layer-3)) 100%
  );
  --omnimux-social-iphone-bezel: var(--dsw-static-neutral-bluish-950);
  --omnimux-social-iphone-glass: var(--dsw-static-neutral-bluish-900);
  --omnimux-social-iphone-glass-fg: var(--dsw-static-neutral-50);
  --omnimux-social-iphone-island: var(--dsw-static-neutral-1000);
  --omnimux-social-iphone-home: color-mix(in srgb, var(--dsw-static-neutral-00) 36%, transparent);
  --omnimux-social-iphone-shadow: var(--dsw-elevation-prominent);
  --omnimux-social-dock-shadow: var(--dsw-elevation-panel);
  --omnimux-social-brand-tint: color-mix(in srgb, var(--dsw-alias-brand-primary) 14%, transparent);
  --omnimux-social-recovery-bg: linear-gradient(170deg, var(--dsw-static-neutral-bluish-850) 0%, var(--dsw-static-neutral-bluish-950) 100%);
  --omnimux-social-recovery-fg: var(--dsw-static-neutral-00);
  --omnimux-social-recovery-cmd-bg: color-mix(in srgb, var(--dsw-static-neutral-00) 10%, transparent);
  --omnimux-social-recovery-border: color-mix(in srgb, var(--dsw-static-neutral-00) 18%, transparent);
  --omnimux-social-recovery-warn-bg: color-mix(in srgb, var(--dsw-static-amber-400) 18%, transparent);
  --omnimux-social-recovery-warn-fg: var(--dsw-static-amber-400);
}
.omnimux-social-stage {
  position: relative;
  width: 100%;
  height: 100%;
  display: flex;
  flex-direction: column;
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-primary);
  overflow: hidden;
  pointer-events: auto;
}
.omnimux-social-stage[data-visible="false"] {
  display: none !important;
  pointer-events: none;
}
.omnimux-social-stage *,
.omnimux-social-stage *::before,
.omnimux-social-stage *::after,
.omnimux-social-acc-drawer *,
.omnimux-social-acc-drawer *::before,
.omnimux-social-acc-drawer *::after,
.omnimux-social-screen-modal *,
.omnimux-social-screen-modal *::before,
.omnimux-social-screen-modal *::after {
  box-sizing: border-box;
}
.omnimux-social-stage-body {
  display: flex;
  flex-direction: column;
}
.omnimux-social-tabs-wrap {
  padding: 6px 20px 0;
  min-height: 44px;
  border-bottom: 1px solid var(--dsw-alias-border-l1);
  max-width: 100%;
  overflow-x: auto;
  overflow-y: hidden;
  scrollbar-width: none;
}
.omnimux-social-tabs-wrap::-webkit-scrollbar {
  display: none;
}
.omnimux-social-content {
  container-type: inline-size;
  padding: 16px 20px 28px;
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-width: 0;
}
.omnimux-social-content[data-active-tab="devices"] {
  padding: 0;
  gap: 0;
  flex: 1 0 auto;
  min-height: 0;
}
.omnimux-social-content[data-active-tab="devices"] > .omnimux-social-banner,
.omnimux-social-content[data-active-tab="devices"] > .omnimux-social-notice {
  margin: 12px 20px 0;
}
.omnimux-social-two-col {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
}
.omnimux-social-card-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(290px, 1fr));
  gap: 12px;
}
.omnimux-social-card {
  background: var(--dsw-alias-card-fill);
  border: 1px solid var(--dsw-alias-border-l1);
  border-radius: var(--dsw-radius-lg);
  padding: 14px 16px;
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-width: 0;
  transition: border-color 140ms ease, background 140ms ease;
}
.omnimux-social-card-compact {
  padding: 10px 16px;
}
.omnimux-social-card-interactive {
  cursor: pointer;
}
.omnimux-social-card-interactive:hover {
  border-color: var(--dsw-alias-border-l3);
  background: var(--dsw-alias-card-fill-hover);
}
.omnimux-social-card-interactive:focus-visible {
  outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-brand-primary));
  outline-offset: 2px;
}
.omnimux-social-card > .omnimux-social-toolbar-row:last-child {
  margin-top: auto;
}
.omnimux-social-section {
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-width: 0;
}
.omnimux-social-section-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}
.omnimux-social-status-dot {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--dsw-alias-label-secondary);
  white-space: nowrap;
}
.omnimux-social-status-dot[data-icon-only="true"] {
  justify-content: center;
  padding: 5px;
  margin: -5px;
  border-radius: 999px;
  -webkit-app-region: no-drag;
}
.omnimux-social-dot {
  width: 7px;
  height: 7px;
  border-radius: 999px;
  background: var(--dsw-alias-label-tertiary);
  flex-shrink: 0;
}
.omnimux-social-dot[data-tone="info"] {
  background: var(--dsw-alias-state-business-primary);
}
.omnimux-social-dot[data-tone="success"],
.omnimux-social-status-dot[data-tone="success"] .omnimux-social-dot {
  background: var(--dsw-alias-state-success-primary);
}
.omnimux-social-dot[data-tone="warn"],
.omnimux-social-status-dot[data-tone="warn"] .omnimux-social-dot {
  background: var(--dsw-alias-state-warn-primary);
}
.omnimux-social-dot[data-tone="error"],
.omnimux-social-status-dot[data-tone="error"] .omnimux-social-dot {
  background: var(--dsw-alias-state-error-primary);
}
.omnimux-social-summary-strip {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px 18px;
  padding: 2px 0;
  font-size: 12px;
  color: var(--dsw-alias-label-secondary);
}
.omnimux-social-summary-item {
  display: inline-flex;
  align-items: baseline;
  gap: 5px;
}
.omnimux-social-summary-item strong {
  font-size: 13px;
  font-weight: 600;
  color: var(--dsw-alias-label-primary);
  font-variant-numeric: tabular-nums;
}
.omnimux-social-summary-item[data-tone="warn"] strong {
  color: var(--dsw-alias-state-warn-primary);
}
.omnimux-social-summary-item[data-tone="error"] strong {
  color: var(--dsw-alias-state-error-primary);
}
.omnimux-social-muted-tag {
  font-size: 12px;
  font-weight: 400;
  color: var(--dsw-alias-label-tertiary);
  font-variant-numeric: tabular-nums;
}
.omnimux-social-inline-switch-wrap {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  font-size: 12px;
  color: var(--dsw-alias-label-secondary);
  white-space: nowrap;
}
.omnimux-social-resident-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 12px;
  padding-top: 8px;
  border-top: 1px solid var(--dsw-alias-border-l1);
}
.omnimux-social-idle-select {
  min-width: 96px;
}
.omnimux-social-disclosure {
  border: 1px solid var(--dsw-alias-border-l1);
  border-radius: var(--dsw-radius-lg);
  background: var(--dsw-alias-card-fill);
  min-width: 0;
}
.omnimux-social-disclosure > summary {
  list-style: none;
  cursor: pointer;
  padding: 12px 16px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  font-size: 13px;
  font-weight: 600;
  color: var(--dsw-alias-label-primary);
  user-select: none;
}
.omnimux-social-disclosure > summary::-webkit-details-marker {
  display: none;
}
.omnimux-social-disclosure > summary::after {
  content: "";
  width: 6px;
  height: 6px;
  border-right: 1.5px solid var(--dsw-alias-label-tertiary);
  border-bottom: 1.5px solid var(--dsw-alias-label-tertiary);
  transform: rotate(-45deg);
  flex-shrink: 0;
  transition: transform 120ms ease;
}
.omnimux-social-disclosure[open] > summary::after {
  transform: rotate(45deg);
}
.omnimux-social-disclosure > summary:focus-visible {
  outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-brand-primary));
  outline-offset: -2px;
  border-radius: var(--dsw-radius-lg);
}
.omnimux-social-disclosure-body {
  padding: 12px 16px 14px;
  border-top: 1px solid var(--dsw-alias-border-l1);
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.omnimux-social-risk-summary-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 16px;
}
.omnimux-social-risk-card-footer {
  margin-top: auto;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding-top: 8px;
  border-top: 1px solid var(--dsw-alias-border-l1);
}
.omnimux-social-pub-advanced-summary {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  font-weight: 400;
}
.omnimux-social-card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}
.omnimux-social-card-title {
  margin: 0;
  font-size: 14px;
  font-weight: 600;
  color: var(--dsw-alias-label-primary);
  display: inline-flex;
  align-items: center;
  gap: 8px;
}
.omnimux-social-subline {
  font-size: 12px;
  color: var(--dsw-alias-label-secondary);
  line-height: 18px;
}
.omnimux-social-toolbar-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}
.omnimux-social-row {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.omnimux-social-row-end {
  margin-left: auto;
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.omnimux-social-kv-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.omnimux-social-kv {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  font-size: 12px;
  line-height: 18px;
}
.omnimux-social-kv-k {
  color: var(--dsw-alias-label-secondary);
  flex-shrink: 0;
}
.omnimux-social-kv-v {
  color: var(--dsw-alias-label-primary);
  text-align: right;
  word-break: break-word;
}
.omnimux-social-kv-right {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
  min-width: 0;
  flex: 1;
}
.omnimux-social-kv-right > :not(.omnimux-social-kv-path) {
  flex-shrink: 0;
}
.omnimux-social-kv-path {
  color: var(--dsw-alias-label-primary);
  text-align: right;
  min-width: 0;
  flex-shrink: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.omnimux-social-mono {
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 12px;
}
.omnimux-social-notice {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 14px;
  border-radius: var(--dsw-radius-md);
  border: 1px solid var(--dsw-alias-state-warn-primary);
  background: var(--dsw-alias-state-warn-tertiary);
  color: var(--dsw-alias-label-primary);
  font-size: 13px;
  flex-wrap: wrap;
}
.omnimux-social-notice[data-tone="error"] {
  border-color: var(--dsw-alias-state-error-primary);
  background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 10%, var(--dsw-alias-bg-layer-1));
  color: var(--dsw-alias-label-primary);
}
.omnimux-social-notice[data-tone="info"] {
  border-color: var(--dsw-alias-brand-primary);
  background: var(--dsw-alias-bg-layer-2);
}
.omnimux-social-notice-col {
  display: flex;
  flex-direction: column;
  gap: 6px;
  flex: 1 1 240px;
  min-width: 0;
  overflow-wrap: anywhere;
}
.omnimux-social-progress-track {
  width: 100%;
  height: 6px;
  border-radius: var(--dsw-radius-sm);
  background: var(--dsw-alias-bg-layer-2);
  overflow: hidden;
}
.omnimux-social-progress-fill {
  height: 100%;
  width: calc(var(--social-progress, 0) * 100%);
  background: var(--dsw-alias-brand-primary);
  transition: width 160ms ease;
}
.omnimux-social-field-group {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.omnimux-social-field-label {
  font-size: 12px;
  font-weight: 500;
  color: var(--dsw-alias-label-secondary);
}
.omnimux-social-drawer-section {
  padding: 12px 0;
  border-bottom: 1px solid var(--dsw-alias-border-l2);
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.omnimux-social-drawer-section:last-child {
  border-bottom: none;
}
.omnimux-social-section-title {
  margin: 0;
  font-size: 13px;
  font-weight: 600;
  color: var(--dsw-alias-label-primary);
}
.omnimux-social-check-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 0;
  border-top: 1px solid var(--dsw-alias-border-l1);
  font-size: 12px;
}
.omnimux-social-check-item:first-child {
  border-top: none;
  padding-top: 2px;
}
.omnimux-social-check-item:last-child {
  padding-bottom: 2px;
}
.omnimux-social-toast {
  position: fixed;
  right: 20px;
  bottom: 72px;
  z-index: 1200;
  max-width: min(420px, calc(100vw - 32px));
  padding: 10px 14px;
  border-radius: var(--dsw-radius-md);
  background: var(--dsw-alias-toast-bg);
  color: var(--dsw-alias-toast-label);
  border: 1px solid var(--dsw-alias-border-l2);
  box-shadow: var(--dsw-elevation-prominent);
  font-size: 13px;
}
:has([data-batch-bar="true"]) .omnimux-social-toast {
  bottom: 84px;
}
.omnimux-social-toast[data-error="true"] {
  background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 12%, var(--dsw-alias-bg-layer-2));
  border-color: var(--dsw-alias-state-error-primary);
  color: var(--dsw-alias-label-primary);
}
.omnimux-social-item-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.omnimux-social-list-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 10px 0;
  border-top: 1px solid var(--dsw-alias-border-l1);
  flex-wrap: wrap;
}
.omnimux-social-list-row:first-child {
  border-top: none;
  padding-top: 2px;
}
.omnimux-social-list-row:last-child {
  padding-bottom: 2px;
}
.omnimux-social-stage .omnimux-social-filterbar {
  padding: 0;
}
.omnimux-social-task-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 10px 0;
  border-top: 1px solid var(--dsw-alias-border-l1);
  flex-wrap: wrap;
}
.omnimux-social-task-row:last-child {
  padding-bottom: 2px;
}
.omnimux-social-account-check {
  position: relative;
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
  padding: 10px 12px;
  border-radius: var(--dsw-radius-lg);
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-1);
  font-size: 13px;
  cursor: pointer;
  transition: border-color 120ms ease, background-color 120ms ease;
}
.omnimux-social-account-check:hover {
  border-color: var(--dsw-alias-border-l4);
  background: var(--dsw-alias-interactive-bg-hover-solid);
}
.omnimux-social-textarea {
  width: 100%;
  min-height: 76px;
  padding: 8px 12px;
  border-radius: var(--dsw-radius-sm);
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-primary);
  font-family: inherit;
  font-size: 13px;
  line-height: 1.5;
  resize: vertical;
  transition: border-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, ease);
}
.omnimux-social-textarea:hover {
  border-color: var(--dsw-alias-border-l3);
}
.omnimux-social-textarea:focus {
  outline: none;
  border-color: var(--dsw-alias-brand-primary);
}
@media (max-width: 820px) {
  .omnimux-social-two-col {
    grid-template-columns: minmax(0, 1fr);
  }
  .omnimux-social-tabs-wrap {
    padding: 6px 12px 0;
  }
  .omnimux-social-content {
    padding: 12px 12px 24px;
  }
  .omnimux-social-stage .omnimux-social-filterbar {
    height: auto;
    max-height: none;
    flex-wrap: wrap;
    overflow: visible;
    padding: 4px 0;
  }
  .omnimux-social-stage .omnimux-social-filterbar > div {
    flex: 1 1 100%;
    flex-wrap: wrap;
    margin-left: 0;
    overflow: visible;
  }
  .omnimux-social-stage .omnimux-social-filterbar > div > div {
    flex-wrap: wrap;
  }
}
.omnimux-social-analytics-wrap {
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.omnimux-social-analytics-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}
.omnimux-social-analytics-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.omnimux-social-analytics-sync-note {
  font-size: 12px;
  color: var(--dsw-alias-label-secondary);
}
.omnimux-social-analytics-kpi-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(175px, 1fr));
  gap: 10px;
}
.omnimux-social-analytics-kpi-val {
  font-size: 20px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  color: var(--dsw-alias-label-primary);
  margin: 4px 0;
}
.omnimux-social-analytics-kpi-val[data-empty="true"] {
  color: var(--dsw-alias-label-tertiary);
  font-weight: 500;
}
.omnimux-social-analytics-kpi-title {
  font-size: 14px;
  line-height: 20px;
  font-weight: 600;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.omnimux-social-analytics-chart-wrap {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
}
.omnimux-social-chart-meta-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
  min-height: 18px;
}
.omnimux-social-chart-readout {
  font-size: 12px;
  line-height: 18px;
  color: var(--dsw-alias-label-secondary);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.omnimux-social-chart-footnote {
  font-size: 12px;
  line-height: 18px;
  color: var(--dsw-alias-label-tertiary);
}
.omnimux-social-chart-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 6px;
  min-height: 112px;
  padding: 20px 16px;
  border-radius: var(--dsw-radius-md);
  background: var(--dsw-alias-bg-module-platform);
  text-align: center;
}
.omnimux-social-chart-empty-compact {
  min-height: 84px;
  padding: 14px 16px;
}
.omnimux-social-chart-empty-icon {
  color: var(--dsw-alias-label-tertiary);
  flex-shrink: 0;
}
.omnimux-social-chart-empty-title {
  font-size: 13px;
  line-height: 18px;
  font-weight: 500;
  color: var(--dsw-alias-label-secondary);
}
.omnimux-social-chart-empty-hint {
  font-size: 12px;
  line-height: 18px;
  color: var(--dsw-alias-label-tertiary);
  max-width: 380px;
}
.omnimux-social-chart-empty-action {
  margin-top: 4px;
}
.omnimux-social-hbar-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 4px 0;
}
.omnimux-social-hbar-row {
  display: grid;
  grid-template-columns: minmax(92px, 132px) minmax(0, 1fr) auto;
  align-items: center;
  gap: 12px;
  min-width: 0;
}
.omnimux-social-hbar-label {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  font-size: 13px;
  line-height: 18px;
  color: var(--dsw-alias-label-primary);
}
.omnimux-social-hbar-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.omnimux-social-hbar-track {
  height: 8px;
  border-radius: 9999px;
  corner-shape: round;
  background: var(--dsw-alias-bg-module-platform);
  overflow: hidden;
}
.omnimux-social-hbar-fill {
  height: 100%;
  width: var(--hbar-pct, 0%);
  border-radius: 9999px;
  corner-shape: round;
  background: var(--hbar-color, var(--omnimux-accent-solid, var(--dsw-alias-brand-primary)));
}
.omnimux-social-hbar-metrics {
  display: inline-flex;
  align-items: baseline;
  gap: 6px;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.omnimux-social-hbar-val {
  font-size: 13px;
  line-height: 18px;
  font-weight: 600;
  color: var(--dsw-alias-label-primary);
}
.omnimux-social-hbar-share {
  font-size: 12px;
  line-height: 18px;
  color: var(--dsw-alias-label-tertiary);
}
.omnimux-social-kv-muted {
  opacity: 0.55;
}
.omnimux-social-analytics-legend {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
}
.omnimux-social-analytics-legend-item {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 12px;
  color: var(--dsw-alias-label-secondary);
}
.omnimux-social-analytics-chart {
  width: 100%;
  max-width: 100%;
  display: block;
}
.omnimux-social-analytics-svg-bg {
  stroke: var(--dsw-alias-border-l3);
}
.omnimux-social-analytics-svg-guide {
  stroke: var(--dsw-alias-border-l3);
  stroke-dasharray: 3 3;
}
.omnimux-social-analytics-svg-axis {
  fill: var(--dsw-alias-label-secondary);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}
.omnimux-social-analytics-svg-stop {
  stop-color: var(--omnimux-social-stop-color, var(--omnimux-accent-solid, var(--dsw-alias-brand-primary)));
}
.omnimux-social-analytics-svg-dot {
  fill: var(--omnimux-accent-solid, var(--dsw-alias-brand-primary));
  stroke: var(--dsw-alias-card-fill);
  stroke-width: 2;
}
.omnimux-social-analytics-svg-dot-custom {
  stroke: var(--dsw-alias-card-fill);
  stroke-width: 2;
}
.omnimux-social-analytics-svg-halo {
  fill: var(--omnimux-accent-solid, var(--dsw-alias-brand-primary));
  opacity: 0.18;
}
.omnimux-social-analytics-svg-pill-bg {
  fill: var(--dsw-alias-bg-module-platform);
  stroke: var(--dsw-alias-border-l2);
}
.omnimux-social-analytics-svg-value {
  fill: var(--dsw-alias-label-primary);
  font-size: 12px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}
.omnimux-social-analytics-bar {
  fill: var(--omnimux-accent-solid, var(--dsw-alias-brand-primary));
}
.omnimux-social-analytics-bar[data-active="true"] {
  opacity: 0.85;
}
.omnimux-social-analytics-line {
  fill: none;
  stroke: var(--omnimux-accent-solid, var(--dsw-alias-brand-primary));
  stroke-width: 2;
}
.omnimux-social-analytics-heatmap {
  display: grid;
  grid-template-columns: 38px repeat(24, minmax(8px, 1fr));
  gap: 2px;
  align-items: center;
  min-width: 300px;
}
.omnimux-social-analytics-hm-row {
  display: contents;
}
.omnimux-social-analytics-hm-day {
  font-size: 12px;
  color: var(--dsw-alias-label-secondary);
}
.omnimux-social-analytics-hm-cell {
  width: 100%;
  aspect-ratio: 1;
  border-radius: 2px;
  background: var(--dsw-alias-bg-module-platform);
  border: 1px solid var(--dsw-alias-border-l1);
}
.omnimux-social-analytics-hm-cell[data-level="1"] {
  background: var(--omnimux-accent-solid, var(--dsw-alias-brand-primary));
  border-color: transparent;
  opacity: 0.25;
}
.omnimux-social-analytics-hm-cell[data-level="2"] {
  background: var(--omnimux-accent-solid, var(--dsw-alias-brand-primary));
  border-color: transparent;
  opacity: 0.48;
}
.omnimux-social-analytics-hm-cell[data-level="3"] {
  background: var(--omnimux-accent-solid, var(--dsw-alias-brand-primary));
  border-color: transparent;
  opacity: 0.72;
}
.omnimux-social-analytics-hm-cell[data-level="4"] {
  background: var(--omnimux-accent-solid, var(--dsw-alias-brand-primary));
  border-color: transparent;
}
@media (max-width: 600px) {
  .omnimux-social-analytics-kpi-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .omnimux-social-analytics-kpi-best {
    grid-column: 1 / -1;
  }
  .omnimux-social-hbar-row {
    grid-template-columns: minmax(76px, 96px) minmax(0, 1fr) auto;
    gap: 8px;
  }
}
.omnimux-social-analytics-slots {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
  margin-top: 8px;
}
.omnimux-social-analytics-table-scroll {
  width: 100%;
  overflow-x: auto;
}
.omnimux-social-analytics-title-cell {
  white-space: nowrap;
}
.omnimux-social-analytics-title-text {
  display: block;
  width: fit-content;
  max-width: 280px;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.omnimux-social-analytics-handle-text {
  display: block;
  width: fit-content;
  max-width: 160px;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.omnimux-social-analytics-link {
  color: var(--dsw-alias-brand-primary);
  text-decoration: none;
  border-radius: var(--dsw-radius-xs);
}
.omnimux-social-analytics-link:hover {
  text-decoration: underline;
}
.omnimux-social-analytics-link:focus-visible {
  outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-brand-primary));
  outline-offset: 2px;
}
.omnimux-social-analytics-empty-box {
  padding: 40px 24px;
  border: 1px solid var(--dsw-alias-border-l1);
  border-radius: var(--dsw-radius-lg);
  background: var(--dsw-alias-card-fill);
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
}
.omnimux-social-pub-subbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}
.omnimux-social-search-full.omnimux-social-search-full {
  flex: 0 0 auto;
  width: 100%;
  max-width: none;
}
.omnimux-social-pub-workbench {
  display: grid;
  grid-template-columns: 236px minmax(0, 1fr) 296px;
  gap: 16px;
  align-items: start;
  min-width: 0;
}
.omnimux-social-pub-workbench[data-single-account="true"] {
  grid-template-columns: minmax(0, 1fr) 308px;
}
.omnimux-social-pub-workbench > * {
  min-width: 0;
}
.omnimux-social-pub-accounts-rail {
  position: sticky;
  top: 65px;
  align-self: start;
  gap: 10px;
  padding: 16px;
}
.omnimux-social-pub-rail-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 6px 8px;
  min-height: 28px;
}
.omnimux-social-pub-rail-meta {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.omnimux-social-pub-rail-title {
  margin: 0;
  font-size: 14px;
  font-weight: 600;
  line-height: 20px;
  color: var(--dsw-alias-label-primary);
  white-space: nowrap;
}
.omnimux-social-pub-rail-count {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 20px;
  height: 20px;
  padding: 0 6px;
  border-radius: 999px;
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  font-weight: 500;
  font-variant-numeric: tabular-nums;
}
.omnimux-social-pub-rail-divider {
  height: 1px;
  background: var(--dsw-alias-border-l1);
  flex-shrink: 0;
}
.omnimux-social-stage .omnimux-social-pub-batch-btn {
  display: flex;
  align-items: center;
  justify-content: flex-start;
  gap: 8px;
  width: 100%;
  height: 36px;
  min-height: 36px;
  padding: 0 10px;
  border-radius: var(--dsw-radius-sm);
  border: 1px solid transparent;
  background: transparent;
  box-shadow: none;
  color: var(--dsw-alias-label-secondary);
  font-family: inherit;
  font-size: 13px;
  font-weight: 500;
  cursor: pointer;
  transition: border-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, ease), background-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, ease), color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, ease);
}
.omnimux-social-stage .omnimux-social-pub-batch-btn:hover:not(:disabled):not([aria-disabled="true"]) {
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-primary);
  box-shadow: none;
}
.omnimux-social-stage .omnimux-social-pub-batch-btn[data-active="true"],
.omnimux-social-stage .omnimux-social-pub-batch-btn[aria-pressed="true"],
.omnimux-social-stage .omnimux-social-pub-batch-btn[data-active="true"]:hover:not(:disabled):not([aria-disabled="true"]),
.omnimux-social-stage .omnimux-social-pub-batch-btn[aria-pressed="true"]:hover:not(:disabled):not([aria-disabled="true"]) {
  background: var(--dsw-alias-interactive-bg-active);
  border-color: var(--dsw-alias-border-l2);
  box-shadow: none;
  color: var(--dsw-alias-label-primary);
  font-weight: 600;
}
.omnimux-social-pub-rail-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
  max-height: 460px;
  overflow-y: auto;
}
.omnimux-social-pub-rail-item {
  position: relative;
  display: flex;
  align-items: center;
  min-width: 0;
  border-radius: var(--dsw-radius-sm);
  border: 1px solid transparent;
  background: transparent;
  transition: border-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, ease), background-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, ease);
}
.omnimux-social-pub-rail-item:hover {
  border-color: transparent;
  background: var(--dsw-alias-interactive-bg-hover);
}
.omnimux-social-pub-rail-item[data-active="true"] {
  border-color: var(--dsw-alias-border-l2);
  background: var(--dsw-alias-interactive-bg-active);
}
.omnimux-social-pub-rail-item .omnimux-social-account-plat-badge {
  border-color: var(--dsw-alias-card-fill);
}
.omnimux-social-pub-rail-item:hover .omnimux-social-account-plat-badge {
  border-color: var(--dsw-alias-card-fill-hover);
}
.omnimux-social-pub-rail-item[data-active="true"] .omnimux-social-account-plat-badge {
  border-color: var(--dsw-alias-card-fill-hover);
}
.omnimux-social-stage .omnimux-social-pub-rail-item .omnimux-social-pub-rail-select,
.omnimux-social-stage .omnimux-social-pub-rail-item .omnimux-social-pub-rail-select[aria-pressed="true"],
.omnimux-social-stage .omnimux-social-pub-rail-item .omnimux-social-pub-rail-select:hover:not(:disabled):not([aria-disabled="true"]),
.omnimux-social-stage .omnimux-social-pub-rail-item .omnimux-social-pub-rail-select[aria-pressed="true"]:hover:not(:disabled):not([aria-disabled="true"]),
.omnimux-social-stage .omnimux-social-pub-rail-item .omnimux-social-pub-rail-select:active:not(:disabled):not([aria-disabled="true"]) {
  display: flex;
  align-items: center;
  justify-content: flex-start;
  gap: 10px;
  flex: 1 1 auto;
  width: 100%;
  min-width: 0;
  height: auto;
  min-height: 46px;
  padding: 8px 32px 8px 10px;
  border: none;
  border-radius: var(--dsw-radius-sm);
  background: transparent;
  box-shadow: none;
  color: inherit;
  font-family: inherit;
  font-weight: inherit;
  text-align: left;
  cursor: pointer;
}
.omnimux-social-pub-rail-name-row {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.omnimux-social-pub-custom-tag {
  padding: 1px 6px;
  border-radius: var(--dsw-radius-xs);
  background: var(--dsw-alias-interactive-bg-hover);
  border: 1px solid var(--dsw-alias-border-l1);
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  font-weight: 500;
  flex-shrink: 0;
}
.omnimux-social-pub-rail-item[data-active="true"] .omnimux-social-pub-custom-tag {
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-primary);
}
.omnimux-social-stage .omnimux-social-pub-rail-remove,
.omnimux-social-stage .omnimux-social-pub-rail-remove:active:not(:disabled):not([aria-disabled="true"]) {
  position: absolute;
  right: 6px;
  top: 50%;
  transform: translateY(-50%);
  width: 22px;
  min-width: 22px;
  height: 22px;
  min-height: 22px;
  padding: 0;
  border-radius: var(--dsw-radius-sm);
  border: none;
  background: transparent;
  color: var(--dsw-alias-label-tertiary);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  opacity: 0;
  transition: opacity 120ms ease, background-color 120ms ease, color 120ms ease;
}
.omnimux-social-pub-rail-item:hover .omnimux-social-pub-rail-remove,
.omnimux-social-pub-rail-item:focus-within .omnimux-social-pub-rail-remove,
.omnimux-social-stage .omnimux-social-pub-rail-remove:focus-visible {
  opacity: 1;
}
.omnimux-social-stage .omnimux-social-pub-rail-remove:hover:not(:disabled):not([aria-disabled="true"]) {
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-primary);
}
.omnimux-social-pub-rail-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  text-align: center;
  gap: 6px;
  padding: 24px 12px 20px;
  border-radius: var(--dsw-radius-sm);
  border: none;
  background: transparent;
}
.omnimux-social-pub-rail-empty-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: var(--dsw-alias-label-tertiary);
  margin-bottom: 4px;
}
.omnimux-social-pub-rail-empty-title {
  font-size: 13px;
  font-weight: 600;
  line-height: 18px;
  color: var(--dsw-alias-label-primary);
}
.omnimux-social-pub-rail-empty-desc {
  font-size: 12px;
  line-height: 18px;
  color: var(--dsw-alias-label-secondary);
  max-width: 212px;
}
.omnimux-social-pub-rail-empty-action {
  margin-top: 8px;
}
.omnimux-social-pub-form-col {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-width: 0;
}
.omnimux-social-pub-auth-alert {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 14px;
  border-radius: var(--dsw-radius-lg);
  border: 1px solid var(--dsw-alias-state-error-primary);
  background: var(--dsw-alias-interactive-bg-hover-danger);
  flex-wrap: wrap;
}
.omnimux-social-pub-auth-copy {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  min-width: 0;
}
.omnimux-social-pub-auth-icon {
  color: var(--dsw-alias-state-error-primary);
  display: inline-flex;
  flex-shrink: 0;
  margin-top: 2px;
}
.omnimux-social-pub-auth-text {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
.omnimux-social-pub-auth-title {
  font-size: 13px;
  font-weight: 600;
  line-height: 18px;
  color: var(--dsw-alias-state-error-primary);
}
.omnimux-social-pub-form {
  padding: 18px 20px;
  gap: 16px;
}
.omnimux-social-pub-context-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding-bottom: 10px;
  border-bottom: 1px solid var(--dsw-alias-border-l1);
  flex-wrap: wrap;
}
.omnimux-social-pub-field-hint {
  font-size: 12px;
  line-height: 18px;
  color: var(--dsw-alias-state-warn-primary);
}
.omnimux-social-field-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}
.omnimux-social-char-count {
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  color: var(--dsw-alias-label-tertiary);
}
.omnimux-social-char-count[data-warn="true"] {
  color: var(--dsw-alias-state-warn-primary);
}
.omnimux-social-char-count[data-over="true"] {
  color: var(--dsw-alias-state-error-primary);
  font-weight: 600;
}
.omnimux-social-pub-account-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(100%, 230px), 1fr));
  gap: 10px;
}
.omnimux-social-account-check[data-selected="true"] {
  border-color: var(--dsw-alias-brand-primary);
  background: var(--dsw-alias-bg-layer-2);
}
.omnimux-social-account-input {
  position: absolute;
  width: 1px;
  height: 1px;
  margin: 0;
  opacity: 0;
  pointer-events: none;
}
.omnimux-social-account-check-box {
  box-sizing: border-box;
  width: 16px;
  height: 16px;
  flex-shrink: 0;
  border-radius: var(--dsw-radius-xs);
  border: 1.5px solid var(--dsw-alias-border-l4);
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-primary-foreground);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  transition: background-color 120ms ease, border-color 120ms ease;
}
.omnimux-social-account-check[data-selected="true"] .omnimux-social-account-check-box {
  background: var(--dsw-alias-brand-primary);
  border-color: var(--dsw-alias-brand-primary);
}
.omnimux-social-account-input:focus-visible + .omnimux-social-account-check-box {
  outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-brand-primary));
  outline-offset: 2px;
}
.omnimux-social-account-avatar-wrap {
  position: relative;
  width: 38px;
  height: 38px;
  flex-shrink: 0;
}
.omnimux-social-account-avatar {
  width: 38px;
  height: 38px;
  border-radius: 999px;
  overflow: hidden;
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-2);
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--dsw-alias-label-secondary);
  font-size: 14px;
  font-weight: 600;
}
.omnimux-social-account-avatar-img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}
.omnimux-social-account-avatar-fallback {
  width: 100%;
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
}
.omnimux-social-plat-badge {
  width: var(--stage-social-plat-size, 20px);
  height: var(--stage-social-plat-size, 20px);
  border-radius: var(--dsw-radius-sm);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  background: var(--stage-social-plat-bg, var(--dsw-alias-bg-layer-3));
  background-clip: padding-box;
  color: var(--dsw-alias-label-on-color);
  overflow: hidden;
}
.omnimux-social-plat-badge[data-platform-shape="circle"] {
  border-radius: 999px;
}
.omnimux-social-plat-badge[data-platform-surface="light"] {
  color: var(--dsw-static-neutral-bluish-1000);
  box-shadow: inset 0 0 0 1px var(--dsw-alias-border-l2);
}
.omnimux-social-plat-badge[data-platform-surface="dark"] {
  color: var(--dsw-alias-label-on-color);
  box-shadow: inset 0 0 0 1px var(--dsw-alias-border-l3);
}
.omnimux-social-plat-badge[data-platform-badge="unknown"] {
  background: var(--dsw-alias-bg-layer-3);
  color: var(--dsw-alias-label-secondary);
  box-shadow: inset 0 0 0 1px var(--dsw-alias-border-l2);
}
.omnimux-social-account-plat-badge {
  position: absolute;
  right: -3px;
  bottom: -3px;
  width: 20px;
  height: 20px;
  border-radius: 999px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  background: var(--stage-social-plat-bg, var(--dsw-alias-bg-layer-3));
  background-clip: padding-box;
  color: var(--dsw-alias-label-on-color);
  border: 2px solid var(--dsw-alias-bg-layer-1);
  overflow: hidden;
  transition: border-color 120ms ease;
}
.omnimux-social-account-plat-badge[data-platform-surface="light"],
.omnimux-social-account-plat-badge[data-platform-badge="tiktok"] {
  color: var(--dsw-static-neutral-bluish-1000);
  box-shadow: inset 0 0 0 1px var(--dsw-alias-border-l2);
}
.omnimux-social-account-plat-badge[data-platform-surface="dark"] {
  color: var(--dsw-alias-label-on-color);
  box-shadow: inset 0 0 0 1px var(--dsw-alias-border-l3);
}
.omnimux-social-account-plat-badge[data-platform-badge="unknown"] {
  background: var(--dsw-alias-bg-layer-3);
  color: var(--dsw-alias-label-primary);
}
.omnimux-social-account-check:hover .omnimux-social-account-plat-badge {
  border-color: var(--dsw-alias-interactive-bg-hover-solid);
}
.omnimux-social-account-check[data-selected="true"] .omnimux-social-account-plat-badge {
  border-color: var(--dsw-alias-bg-layer-2);
}
.omnimux-social-account-info {
  min-width: 0;
  flex: 1 1 auto;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.omnimux-social-account-name {
  font-size: 13px;
  font-weight: 600;
  line-height: 1.3;
  color: var(--dsw-alias-label-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.omnimux-social-account-status {
  line-height: 1.3;
}
.omnimux-social-inline-empty {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 12px 14px;
  border-radius: var(--dsw-radius-md);
  border: 1px dashed var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-1);
  flex-wrap: wrap;
}
.omnimux-social-seg-group {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  align-self: flex-start;
  max-width: 100%;
  gap: 2px;
  padding: 2px;
  border-radius: var(--dsw-radius-sm);
  background: var(--dsw-alias-bg-layer-1);
  border: 1px solid var(--dsw-alias-border-l1);
}
.omnimux-social-stage .omnimux-social-seg-btn,
.omnimux-social-seg-group .omnimux-social-seg-btn,
.omnimux-social-crop-presets .omnimux-social-seg-btn {
  border: none;
  background: transparent;
  box-shadow: none;
  color: var(--dsw-alias-label-secondary);
  height: 26px;
  padding: 0 10px;
  border-radius: 6px;
  font-family: inherit;
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  transition: background 120ms ease, color 120ms ease;
}
.omnimux-social-stage .omnimux-social-seg-btn:hover:not(:disabled):not([aria-disabled="true"]),
.omnimux-social-seg-group .omnimux-social-seg-btn:hover:not(:disabled):not([aria-disabled="true"]),
.omnimux-social-crop-presets .omnimux-social-seg-btn:hover:not(:disabled):not([aria-disabled="true"]) {
  color: var(--dsw-alias-label-primary);
  background: var(--dsw-alias-interactive-bg-hover);
  box-shadow: none;
}
.omnimux-social-stage .omnimux-social-seg-btn[data-active="true"],
.omnimux-social-stage .omnimux-social-seg-btn[aria-pressed="true"],
.omnimux-social-stage .omnimux-social-seg-btn[data-active="true"]:hover:not(:disabled):not([aria-disabled="true"]),
.omnimux-social-stage .omnimux-social-seg-btn[aria-pressed="true"]:hover:not(:disabled):not([aria-disabled="true"]),
.omnimux-social-seg-group .omnimux-social-seg-btn[data-active="true"],
.omnimux-social-seg-group .omnimux-social-seg-btn[aria-pressed="true"],
.omnimux-social-seg-group .omnimux-social-seg-btn[data-active="true"]:hover:not(:disabled):not([aria-disabled="true"]),
.omnimux-social-seg-group .omnimux-social-seg-btn[aria-pressed="true"]:hover:not(:disabled):not([aria-disabled="true"]),
.omnimux-social-crop-presets .omnimux-social-seg-btn[data-active="true"],
.omnimux-social-crop-presets .omnimux-social-seg-btn[aria-pressed="true"],
.omnimux-social-crop-presets .omnimux-social-seg-btn[data-active="true"]:hover:not(:disabled):not([aria-disabled="true"]),
.omnimux-social-crop-presets .omnimux-social-seg-btn[aria-pressed="true"]:hover:not(:disabled):not([aria-disabled="true"]) {
  background: var(--dsw-alias-interactive-bg-active);
  box-shadow: none;
  color: var(--dsw-alias-label-primary);
  font-weight: 600;
}
.omnimux-social-media-head-actions {
  display: inline-flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}
.omnimux-social-dropzone {
  position: relative;
  border: 1px dashed var(--dsw-alias-border-l2);
  border-radius: var(--dsw-radius-md);
  background: var(--dsw-alias-bg-layer-1);
  min-height: 92px;
  padding: 16px;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  text-align: center;
  box-sizing: border-box;
  transition: border-color 140ms ease, background-color 140ms ease;
}
.omnimux-social-dropzone[data-filled="true"] {
  border: 0;
  background: transparent;
  min-height: 0;
  padding: 0;
  align-items: stretch;
  justify-content: flex-start;
  text-align: left;
}
.omnimux-social-dropzone[data-filled="false"][data-dragging="true"] {
  border-style: dashed;
  border-color: var(--dsw-alias-brand-primary);
  background: var(--dsw-alias-bg-layer-2);
}
.omnimux-social-dropzone-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 4px;
  max-width: 100%;
}
.omnimux-social-dropzone-title {
  font-size: 13px;
  font-weight: 500;
  line-height: 20px;
  color: var(--dsw-alias-label-secondary);
}
.omnimux-social-dropzone[data-dragging="true"] .omnimux-social-dropzone-title {
  color: var(--dsw-alias-label-primary);
}
.omnimux-social-dropzone-drag-overlay {
  position: absolute;
  inset: 0;
  border: 1.5px dashed var(--dsw-alias-brand-primary);
  border-radius: var(--dsw-radius-md);
  background: var(--dsw-alias-bg-mask-1);
  display: flex;
  align-items: center;
  justify-content: center;
  pointer-events: none;
  z-index: 3;
}
.omnimux-social-dropzone-drag-pill {
  padding: 6px 12px;
  border-radius: 999px;
  border: 1px solid var(--dsw-alias-brand-primary);
  background: var(--dsw-alias-bg-layer-2, var(--dsw-alias-bg-base));
  color: var(--dsw-alias-label-primary);
  font-size: 13px;
  font-weight: 500;
}
.omnimux-social-media-strip {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  width: 100%;
}
.omnimux-social-media-thumb {
  width: 128px;
  border-radius: var(--dsw-radius-md);
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-1);
  overflow: hidden;
  display: flex;
  flex-direction: column;
}
.omnimux-social-media-thumb[data-media-kind="video"] {
  position: relative;
  width: 136px;
  height: 176px;
  background: var(--dsw-alias-bg-presentation-stage);
  flex-shrink: 0;
}
.omnimux-social-media-thumb-stage {
  position: relative;
  height: 80px;
  background: var(--dsw-alias-bg-layer-2);
  overflow: hidden;
}
.omnimux-social-media-thumb[data-media-kind="video"] .omnimux-social-media-thumb-stage {
  width: 100%;
  height: 100%;
  background: var(--dsw-alias-bg-presentation-stage);
}
.omnimux-social-media-thumb-el {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}
.omnimux-social-media-thumb[data-media-kind="video"] .omnimux-social-media-thumb-el {
  object-fit: contain;
}
.omnimux-social-stage .omnimux-social-media-play-btn {
  position: absolute;
  top: 50%;
  left: 50%;
  transform: translate(-50%, -50%);
  width: 38px;
  min-width: 38px;
  height: 38px;
  min-height: 38px;
  border-radius: 999px;
  border: 1.5px solid var(--dsw-alias-label-on-color);
  background: var(--dsw-alias-bg-mask-3);
  color: var(--dsw-alias-label-on-color);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 0 0 0 2px;
  cursor: pointer;
  z-index: 2;
  transition: transform 140ms ease, background-color 140ms ease;
}
.omnimux-social-stage .omnimux-social-media-play-btn:hover:not(:disabled):not([aria-disabled="true"]) {
  background: var(--dsw-alias-bg-mask-photo);
  transform: translate(-50%, -50%) scale(1.06);
}
.omnimux-social-stage .omnimux-social-media-play-btn:active:not(:disabled):not([aria-disabled="true"]) {
  background: var(--dsw-alias-bg-mask-photo);
  transform: translate(-50%, -50%) scale(0.96);
}
.omnimux-social-media-video-caption {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  padding: 5px 8px;
  background: var(--dsw-alias-bg-mask-photo);
  color: var(--dsw-alias-label-on-color);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  font-size: 12px;
  line-height: 16px;
  pointer-events: none;
  z-index: 1;
}
.omnimux-social-media-video-caption .omnimux-social-media-thumb-name {
  color: var(--dsw-alias-label-on-color);
  font-size: 12px;
  min-width: 0;
  flex: 1 1 auto;
}
.omnimux-social-media-video-size {
  flex-shrink: 0;
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  opacity: 0.9;
}
.omnimux-social-video-preview-wrap {
  width: 100%;
  border-radius: var(--dsw-radius-md);
  background: var(--dsw-alias-bg-presentation-stage);
  overflow: hidden;
  display: flex;
  align-items: center;
  justify-content: center;
}
.omnimux-social-video-preview-player {
  width: 100%;
  max-height: min(46vh, 360px);
  display: block;
  object-fit: contain;
}
.omnimux-social-stage .omnimux-social-media-thumb-remove {
  position: absolute;
  top: 4px;
  right: 4px;
  width: 20px;
  min-width: 20px;
  height: 20px;
  padding: 0;
  border-radius: var(--dsw-radius-sm);
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-2, var(--dsw-alias-bg-base));
  color: var(--dsw-alias-label-primary);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  z-index: 2;
}
.omnimux-social-media-arrows {
  display: inline-flex;
  align-items: center;
  gap: 2px;
}
.omnimux-social-media-thumb-meta {
  padding: 6px 8px;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.omnimux-social-media-thumb-name {
  font-size: 12px;
  font-weight: 500;
  color: var(--dsw-alias-label-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.omnimux-social-media-thumb-sub {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  color: var(--dsw-alias-label-tertiary);
}
.omnimux-social-stage .omnimux-social-mini-arrow {
  width: 20px;
  min-width: 20px;
  height: 20px;
  border: none;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  padding: 0;
  border-radius: var(--dsw-radius-xs);
  cursor: pointer;
}
.omnimux-social-stage .omnimux-social-mini-arrow:hover:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-primary);
}
.omnimux-social-stage .omnimux-social-mini-arrow:disabled {
  opacity: 0.35;
  cursor: not-allowed;
}
.omnimux-social-tag-box {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  min-height: 36px;
  padding: 5px 8px;
  border-radius: var(--dsw-radius-sm);
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-1);
  transition: border-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, ease);
}
.omnimux-social-tag-box:hover {
  border-color: var(--dsw-alias-border-l3);
}
.omnimux-social-tag-box:focus-within {
  border-color: var(--dsw-alias-brand-primary);
}
.omnimux-social-tag-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 7px;
  border-radius: var(--dsw-radius-sm);
  background: var(--dsw-alias-bg-layer-3);
  border: 1px solid var(--dsw-alias-border-l1);
  font-size: 12px;
  color: var(--dsw-alias-label-primary);
}
.omnimux-social-stage .omnimux-social-tag-chip-del {
  width: 16px;
  min-width: 16px;
  height: 16px;
  border: none;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  padding: 0;
  cursor: pointer;
}
.omnimux-social-stage .omnimux-social-tag-chip-del:hover {
  color: var(--dsw-alias-label-primary);
}
.omnimux-social-tag-input {
  flex: 1 1 130px;
  min-width: 90px;
  border: none;
  background: transparent;
  color: var(--dsw-alias-label-primary);
  font-family: inherit;
  font-size: 12px;
  outline: none;
  padding: 3px 2px;
}
.omnimux-social-pub-settings-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
}
.omnimux-social-switch-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  min-height: 32px;
  padding: 0 10px;
  border-radius: var(--dsw-radius-sm);
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-1);
}
.omnimux-social-switch-label {
  font-size: 13px;
  color: var(--dsw-alias-label-primary);
}
button.omnimux-social-switch[role="switch"] {
  position: relative;
  width: 36px;
  min-width: 36px;
  height: 20px;
  min-height: 20px;
  border-radius: var(--dsw-radius-lg);
  border: 1px solid var(--dsw-alias-border-l3);
  background: var(--dsw-alias-border-l4);
  cursor: pointer;
  padding: 0;
  flex-shrink: 0;
  transition: background 150ms ease, border-color 150ms ease;
}
button.omnimux-social-switch[role="switch"]:hover:not(:disabled):not([aria-disabled="true"]) {
  background: var(--dsw-alias-border-l4);
  border-color: var(--dsw-alias-border-l4);
}
button.omnimux-social-switch.omnimux-social-switch[aria-checked="true"],
button.omnimux-social-switch[aria-checked="true"]:hover:not(:disabled):not([aria-disabled="true"]) {
  background: var(--dsw-alias-brand-primary);
  border-color: var(--dsw-alias-brand-primary);
}
.omnimux-social-switch-thumb {
  box-sizing: border-box;
  position: absolute;
  top: 2px;
  left: 2px;
  width: 14px;
  height: 14px;
  border-radius: var(--dsw-radius-md);
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-switch-thumb);
  transition: transform 150ms ease;
}
.omnimux-social-switch[aria-checked="true"] .omnimux-social-switch-thumb {
  transform: translateX(16px);
  background: var(--dsw-alias-bg-base);
  border-color: transparent;
}
.omnimux-social-pub-footer {
  position: sticky;
  bottom: 0;
  z-index: 4;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin: 4px -20px -18px;
  padding: 12px 20px;
  border-top: 1px solid var(--dsw-alias-border-l1);
  border-radius: 0 0 var(--dsw-radius-lg) var(--dsw-radius-lg);
  background: var(--dsw-alias-card-fill);
  box-shadow: none;
  flex-wrap: wrap;
}
.omnimux-social-acc-drawer-split {
  display: grid;
  grid-template-columns: 204px minmax(0, 1fr);
  margin: -20px;
  width: calc(100% + 40px);
  height: calc(100% + 40px);
  min-height: 0;
  overflow: hidden;
}
.omnimux-social-acc-drawer-plat-col {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 14px 12px;
  background: var(--dsw-alias-bg-layer-1);
  border-right: 1px solid var(--dsw-alias-border-l1);
  min-width: 0;
  min-height: 0;
}
.omnimux-social-acc-drawer-plat-list {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.omnimux-social-acc-drawer .omnimux-social-acc-drawer-plat-btn {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  width: 100%;
  height: auto;
  min-height: 36px;
  padding: 6px 10px;
  border-radius: var(--dsw-radius-md);
  border: 1px solid transparent;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font-family: inherit;
  font-size: 13px;
  font-weight: 500;
  cursor: pointer;
  text-align: left;
  transition: background-color 120ms ease, color 120ms ease;
}
.omnimux-social-acc-drawer .omnimux-social-acc-drawer-plat-btn:hover:not(:disabled):not([aria-disabled="true"]) {
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-primary);
}
.omnimux-social-acc-drawer .omnimux-social-acc-drawer-plat-btn[data-active="true"],
.omnimux-social-acc-drawer .omnimux-social-acc-drawer-plat-btn[data-active="true"]:hover:not(:disabled):not([aria-disabled="true"]) {
  background: var(--dsw-alias-interactive-bg-active);
  color: var(--dsw-alias-label-primary);
  font-weight: 600;
}
.omnimux-social-acc-drawer-plat-main {
  display: flex;
  align-items: center;
  gap: 9px;
  min-width: 0;
}
.omnimux-social-acc-drawer-plat-label {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.omnimux-social-acc-drawer-plat-icon {
  width: 24px;
  height: 24px;
  border-radius: 999px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  background: var(--stage-social-plat-bg, var(--dsw-alias-bg-layer-3));
  background-clip: padding-box;
  color: var(--dsw-alias-label-on-color);
  overflow: hidden;
}
.omnimux-social-acc-drawer-plat-icon[data-platform-badge="all"] {
  background: var(--dsw-alias-bg-layer-3);
  color: var(--dsw-alias-label-primary);
}
.omnimux-social-acc-drawer-plat-icon[data-platform-surface="light"],
.omnimux-social-acc-drawer-plat-icon[data-platform-badge="tiktok"] {
  color: var(--dsw-static-neutral-bluish-1000);
  box-shadow: inset 0 0 0 1px var(--dsw-alias-border-l2);
}
.omnimux-social-acc-drawer-plat-icon[data-platform-surface="dark"] {
  color: var(--dsw-alias-label-on-color);
  box-shadow: inset 0 0 0 1px var(--dsw-alias-border-l3);
}
.omnimux-social-acc-drawer-right {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 14px 16px;
  background: var(--dsw-alias-bg-layer-2);
  min-width: 0;
  min-height: 0;
}
.omnimux-social-acc-drawer-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}
.omnimux-social-drawer-select-all {
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-size: 13px;
  font-weight: 500;
  color: var(--dsw-alias-label-primary);
  cursor: pointer;
  user-select: none;
}
.omnimux-social-drawer-select-all[data-checked="true"] .omnimux-social-account-check-box,
.omnimux-social-drawer-select-all[data-checked="mixed"] .omnimux-social-account-check-box {
  background: var(--dsw-alias-brand-primary);
  border-color: var(--dsw-alias-brand-primary);
}
.omnimux-social-acc-drawer-search {
  width: min(210px, 100%);
}
.omnimux-social-acc-drawer-scroll {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
}
.omnimux-social-acc-drawer .omnimux-social-pub-account-grid {
  grid-template-columns: repeat(auto-fill, minmax(min(100%, 210px), 1fr));
}
.omnimux-social-acc-drawer .omnimux-social-account-check[data-selected="true"] {
  background: var(--dsw-alias-bg-base);
}
.omnimux-social-acc-drawer .omnimux-social-account-check[data-selected="true"] .omnimux-social-account-plat-badge {
  border-color: var(--dsw-alias-bg-base);
}
.omnimux-social-acc-drawer-footer {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}
.omnimux-social-inline-val {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}
.omnimux-social-pub-preview-panel {
  position: sticky;
  top: 65px;
  align-self: start;
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 14px;
  min-width: 0;
}
@container (max-width: 960px) {
  .omnimux-social-pub-workbench {
    grid-template-columns: 224px minmax(0, 1fr);
  }
  .omnimux-social-pub-workbench[data-single-account="true"] {
    grid-template-columns: minmax(0, 1fr);
  }
  .omnimux-social-pub-preview-panel {
    grid-column: 1 / -1;
    position: static;
  }
}
@media (max-width: 900px) {
  .omnimux-social-pub-workbench,
  .omnimux-social-pub-workbench[data-single-account="true"] {
    grid-template-columns: minmax(0, 1fr);
  }
  .omnimux-social-pub-accounts-rail,
  .omnimux-social-pub-preview-panel {
    position: static;
  }
  .omnimux-social-pub-footer {
    position: static;
    margin: 4px 0 0;
    padding: 12px 0 0;
    border-radius: 0;
    box-shadow: none;
  }
}
@container (max-width: 780px) {
  .omnimux-social-pub-workbench,
  .omnimux-social-pub-workbench[data-single-account="true"] {
    grid-template-columns: minmax(0, 1fr);
  }
  .omnimux-social-pub-accounts-rail,
  .omnimux-social-pub-preview-panel {
    position: static;
  }
  .omnimux-social-pub-footer {
    position: static;
    margin: 4px 0 0;
    padding: 12px 0 0;
    border-radius: 0;
    box-shadow: none;
  }
}
@media (max-width: 640px) {
  .omnimux-social-pub-settings-grid {
    grid-template-columns: minmax(0, 1fr);
  }
  .omnimux-social-acc-drawer-split {
    grid-template-columns: minmax(0, 1fr);
    grid-template-rows: auto minmax(0, 1fr);
  }
  .omnimux-social-acc-drawer-plat-col {
    border-right: none;
    border-bottom: 1px solid var(--dsw-alias-border-l1);
  }
  .omnimux-social-acc-drawer-plat-list {
    flex-direction: row;
    overflow-x: auto;
    overflow-y: hidden;
    padding-bottom: 2px;
  }
  .omnimux-social-acc-drawer .omnimux-social-acc-drawer-plat-btn {
    width: auto;
    flex-shrink: 0;
  }
  .omnimux-social-acc-drawer-search {
    width: 100%;
  }
}
.omnimux-social-acc-card {
  gap: 11px;
}
.omnimux-social-acc-card[data-archived="true"] {
  opacity: 0.78;
}
.omnimux-social-acc-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-width: 0;
}
.omnimux-social-acc-identity {
  display: flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
  flex: 1;
}
.omnimux-social-acc-lead {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  flex-shrink: 0;
}
.omnimux-social-acc-lead-glyph {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  opacity: 1;
  pointer-events: none;
  transition: opacity 120ms ease;
}
.omnimux-social-acc-lead-check {
  position: absolute;
  inset: 0;
  z-index: 2;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  opacity: 0;
  pointer-events: none;
  transition: opacity 120ms ease;
}
.omnimux-social-acc-lead-check .omnimux-social-checkbox {
  position: relative;
}
.omnimux-social-acc-lead-check .omnimux-social-checkbox::before {
  content: '';
  position: absolute;
  inset: -4px;
}
.omnimux-social-acc-card:hover .omnimux-social-acc-lead[data-selectable="true"] .omnimux-social-acc-lead-check,
.omnimux-social-acc-card:has(:focus-visible) .omnimux-social-acc-lead[data-selectable="true"] .omnimux-social-acc-lead-check,
.omnimux-social-acc-card[data-selected="true"] .omnimux-social-acc-lead[data-selectable="true"] .omnimux-social-acc-lead-check,
.omnimux-social-acc-lead[data-selectable="true"][data-selecting="true"] .omnimux-social-acc-lead-check,
.omnimux-social-card-grid[data-selecting="true"] .omnimux-social-acc-lead[data-selectable="true"] .omnimux-social-acc-lead-check {
  opacity: 1;
  pointer-events: auto;
}
.omnimux-social-acc-card:hover .omnimux-social-acc-lead[data-selectable="true"] .omnimux-social-acc-lead-glyph,
.omnimux-social-acc-card:has(:focus-visible) .omnimux-social-acc-lead[data-selectable="true"] .omnimux-social-acc-lead-glyph,
.omnimux-social-acc-card[data-selected="true"] .omnimux-social-acc-lead[data-selectable="true"] .omnimux-social-acc-lead-glyph,
.omnimux-social-acc-lead[data-selectable="true"][data-selecting="true"] .omnimux-social-acc-lead-glyph,
.omnimux-social-card-grid[data-selecting="true"] .omnimux-social-acc-lead[data-selectable="true"] .omnimux-social-acc-lead-glyph {
  opacity: 0;
  pointer-events: none;
}
@media (hover: none) {
  .omnimux-social-acc-lead[data-selectable="true"] .omnimux-social-acc-lead-check {
    opacity: 1;
    pointer-events: auto;
  }
  .omnimux-social-acc-lead[data-selectable="true"] .omnimux-social-acc-lead-glyph {
    opacity: 0;
    pointer-events: none;
  }
}
.omnimux-social-stage .omnimux-social-acc-handle,
.omnimux-social-stage .omnimux-social-acc-handle:hover:not(:disabled):not([aria-disabled="true"]),
.omnimux-social-stage .omnimux-social-acc-handle:active:not(:disabled):not([aria-disabled="true"]) {
  display: inline-flex;
  align-items: center;
  justify-content: flex-start;
  flex: 1 1 auto;
  min-width: 56px;
  width: auto;
  height: auto;
  padding: 0;
  margin: 0;
  border: none;
  border-radius: var(--dsw-radius-xs);
  background: transparent;
  box-shadow: none;
  font-family: inherit;
  font-size: 14px;
  font-weight: 600;
  line-height: 20px;
  color: var(--dsw-alias-label-primary);
  text-align: left;
  cursor: pointer;
}
.omnimux-social-stage .omnimux-social-acc-handle > span {
  display: block;
  min-width: 0;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.omnimux-social-stage .omnimux-social-acc-handle:focus-visible {
  outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-brand-primary));
  outline-offset: 2px;
  border-radius: var(--dsw-radius-xs);
}
.omnimux-social-acc-identity .omnimux-social-acc-meta-val-muted {
  flex: 0 1 92px;
}
.omnimux-social-acc-status-wrap {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  flex-shrink: 0;
}
.omnimux-social-running-pill {
  display: inline-flex;
  align-items: center;
  padding: 1px 6px;
  border-radius: var(--dsw-radius-sm);
  border: 1px solid var(--dsw-alias-brand-primary);
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-brand-primary);
  font-size: 12px;
  font-weight: 500;
  white-space: nowrap;
}
.omnimux-social-acc-meta {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
}
.omnimux-social-acc-meta-row {
  display: flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
  font-size: 12px;
  line-height: 18px;
}
.omnimux-social-acc-meta-icon {
  color: var(--dsw-alias-label-tertiary);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 16px;
  height: 16px;
  flex-shrink: 0;
}
.omnimux-social-acc-meta-val {
  color: var(--dsw-alias-label-primary);
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.omnimux-social-acc-meta-val-muted {
  color: var(--dsw-alias-label-tertiary);
}
.omnimux-social-acc-meta-pill {
  padding: 1px 6px;
  border-radius: var(--dsw-radius-sm);
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  flex-shrink: 0;
}
.omnimux-social-acc-copy {
  margin-left: auto;
  flex-shrink: 0;
  opacity: 0;
  pointer-events: none;
  transition: opacity 120ms ease;
}
.omnimux-social-acc-card:hover .omnimux-social-acc-copy,
.omnimux-social-acc-card:has(:focus-visible) .omnimux-social-acc-copy {
  opacity: 1;
  pointer-events: auto;
}
@media (hover: none) {
  .omnimux-social-acc-copy {
    opacity: 1;
    pointer-events: auto;
  }
}
.omnimux-social-acc-foot {
  margin-top: auto;
  padding-top: 2px;
  justify-content: flex-end;
}
.omnimux-social-acc-actions {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}
.omnimux-social-acc-launch-wrap {
  display: inline-flex;
  opacity: 0;
  pointer-events: none;
  transition: opacity 120ms ease;
}
.omnimux-social-acc-card:hover .omnimux-social-acc-launch-wrap,
.omnimux-social-acc-card:focus-visible .omnimux-social-acc-launch-wrap,
.omnimux-social-acc-card:has(:focus-visible) .omnimux-social-acc-launch-wrap,
.omnimux-social-acc-card[data-menu-open="true"] .omnimux-social-acc-launch-wrap {
  opacity: 1;
  pointer-events: auto;
}
@media (hover: none) {
  .omnimux-social-acc-launch-wrap {
    opacity: 1;
    pointer-events: auto;
  }
}
.omnimux-social-acc-launch-btn {
  transition: border-color 120ms ease, background 120ms ease;
}
.omnimux-social-acc-card:hover .omnimux-social-acc-launch-btn:not(:disabled) {
  border-color: var(--dsw-alias-border-l3);
  background: var(--dsw-alias-interactive-bg-hover);
}
.omnimux-social-acc-more-btn {
  color: var(--dsw-alias-label-secondary);
}
.omnimux-social-card-grid[data-selecting="true"],
.omnimux-social-table-wrap[data-selecting="true"] {
  padding-bottom: 76px;
}
.omnimux-social-checkbox {
  box-sizing: border-box;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 16px;
  height: 16px;
  flex-shrink: 0;
  border-radius: var(--dsw-radius-xs);
  border: 1.5px solid var(--dsw-alias-border-l4);
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-primary-foreground);
  cursor: pointer;
  user-select: none;
  -webkit-user-select: none;
  transition: background-color 120ms ease, border-color 120ms ease;
}
.omnimux-social-checkbox:hover {
  border-color: var(--dsw-alias-label-secondary);
}
.omnimux-social-checkbox[aria-checked="true"],
.omnimux-social-checkbox[aria-checked="mixed"] {
  background: var(--dsw-alias-brand-primary);
  border-color: var(--dsw-alias-brand-primary);
}
.omnimux-social-checkbox:focus-visible {
  outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-brand-primary));
  outline-offset: 2px;
}
.omnimux-social-checkbox-minus {
  width: 8px;
  height: 2px;
  border-radius: 1px;
  background: var(--dsw-alias-label-primary-foreground);
}
.omnimux-social-checkbox[aria-disabled="true"] {
  opacity: 0.4;
  cursor: not-allowed;
  pointer-events: none;
}
.omnimux-social-acc-card[data-selected="true"] {
  border-color: var(--dsw-alias-brand-primary);
  background: var(--dsw-alias-card-fill-hover);
}
.omnimux-social-net-pill {
  padding: 1px 6px;
  border-radius: var(--dsw-radius-sm);
  border: 1px solid transparent;
  font-size: 12px;
  font-weight: 500;
  font-variant-numeric: tabular-nums;
  flex-shrink: 0;
}
.omnimux-social-net-pill[data-tone="ok"] {
  border-color: var(--dsw-alias-state-success-primary);
  background: var(--dsw-alias-state-success-tertiary);
  color: var(--dsw-alias-label-primary);
}
.omnimux-social-net-pill[data-tone="error"] {
  border-color: var(--dsw-alias-state-error-primary);
  background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 12%, var(--dsw-alias-bg-layer-1));
  color: var(--dsw-alias-label-primary);
}
.omnimux-social-table-acc-head,
.omnimux-social-table-acc-cell {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  white-space: nowrap;
}
.omnimux-social-batch-bar {
  position: fixed;
  bottom: 20px;
  left: 50%;
  transform: translateX(-50%);
  z-index: 30;
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  padding: 8px 12px;
  border-radius: var(--dsw-radius-lg);
  border: 1px solid var(--dsw-alias-border-l3);
  background: var(--dsw-alias-bg-layer-2);
  box-shadow: var(--dsw-elevation-prominent);
  width: max-content;
  max-width: calc(100vw - 24px);
}
@media (max-width: 640px) {
  .omnimux-social-batch-bar {
    left: 12px;
    right: 12px;
    bottom: 12px;
    width: auto;
    transform: none;
  }
  :has([data-batch-bar="true"]) .omnimux-social-toast {
    right: 12px;
    bottom: 112px;
    max-width: calc(100vw - 24px);
  }
}
.omnimux-social-batch-count {
  font-size: 12px;
  font-weight: 600;
  color: var(--dsw-alias-label-primary);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.omnimux-social-batch-divider {
  width: 1px;
  height: 18px;
  background: var(--dsw-alias-border-l2);
  flex-shrink: 0;
}
.omnimux-social-pub-batch-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
  min-height: 40px;
  padding: 6px 12px;
  border-radius: var(--dsw-radius-md);
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-1);
}
.omnimux-social-pub-batch-left {
  display: inline-flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  min-width: 0;
}
.omnimux-social-pub-batch-select-all {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}
.omnimux-social-pub-batch-count {
  font-size: 13px;
  color: var(--dsw-alias-label-secondary);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.omnimux-social-stage .omnimux-social-pub-batch-delete-btn {
  color: var(--dsw-alias-state-error-primary);
}
.omnimux-social-stage .omnimux-social-pub-batch-delete-btn:hover:not(:disabled):not([aria-disabled="true"]) {
  background: var(--dsw-alias-interactive-bg-hover-danger);
  color: var(--dsw-alias-state-error-primary);
}
.omnimux-social-pub-list {
  width: 100%;
  box-sizing: border-box;
  container-type: inline-size;
  border-radius: var(--dsw-radius-lg);
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-card-fill);
  overflow: hidden;
}
.omnimux-social-pub-list-head,
.omnimux-social-pub-row {
  display: grid;
  grid-template-columns: minmax(160px, 2.3fr) minmax(90px, 1fr) minmax(100px, 1.2fr) minmax(96px, 0.9fr) 264px;
  align-items: center;
  gap: 10px;
  padding: 10px 14px;
}
.omnimux-social-pub-list[data-batch-mode="true"] .omnimux-social-pub-list-head,
.omnimux-social-pub-list[data-batch-mode="true"] .omnimux-social-pub-row {
  grid-template-columns: 28px minmax(160px, 2.3fr) minmax(90px, 1fr) minmax(100px, 1.2fr) minmax(96px, 0.9fr) 264px;
}
.omnimux-social-pub-check-col,
.omnimux-social-pub-check-cell {
  display: inline-flex;
  align-items: center;
  justify-content: center;
}
.omnimux-social-pub-list-head {
  font-size: 12px;
  font-weight: 600;
  color: var(--dsw-alias-label-tertiary);
  background: var(--dsw-alias-bg-layer-2);
  border-bottom: 1px solid var(--dsw-alias-border-l1);
}
.omnimux-social-pub-head-actions {
  text-align: right;
}
.omnimux-social-pub-row-wrap {
  border-bottom: 1px solid var(--dsw-alias-border-l1);
}
.omnimux-social-pub-row-wrap:last-child {
  border-bottom: none;
}
.omnimux-social-pub-row {
  cursor: pointer;
  transition: background-color 120ms ease;
}
.omnimux-social-pub-row:hover {
  background: var(--dsw-alias-interactive-bg-hover);
}
.omnimux-social-pub-row[data-selected="true"],
.omnimux-social-pub-row[data-selected="true"]:hover {
  background: var(--dsw-alias-interactive-bg-active);
}
.omnimux-social-pub-row[data-locked="true"] {
  cursor: not-allowed;
  opacity: 0.72;
}
.omnimux-social-pub-row:focus-visible {
  outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-brand-primary));
  outline-offset: -2px;
}
.omnimux-social-pub-work-cell {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}
.omnimux-social-pub-thumb {
  width: 56px;
  height: 56px;
  border-radius: var(--dsw-radius-sm);
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-2);
  overflow: hidden;
  position: relative;
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--dsw-alias-label-tertiary);
}
.omnimux-social-pub-thumb-media {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}
.omnimux-social-pub-thumb-fallback {
  width: 100%;
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--dsw-alias-label-tertiary);
}
.omnimux-social-pub-thumb-badge {
  position: absolute;
  right: 4px;
  bottom: 4px;
  min-width: 18px;
  height: 18px;
  padding: 0 4px;
  border-radius: var(--dsw-radius-sm);
  background: var(--dsw-alias-bg-base);
  border: 1px solid var(--dsw-alias-border-l2);
  color: var(--dsw-alias-label-primary);
  font-size: 12px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}
.omnimux-social-pub-work-copy {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.omnimux-social-pub-work-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--dsw-alias-label-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.omnimux-social-pub-work-meta {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--dsw-alias-label-secondary);
  min-width: 0;
}
.omnimux-social-pub-account-cell {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--dsw-alias-label-primary);
  min-width: 0;
}
.omnimux-social-pub-handle-text {
  min-width: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.omnimux-social-pub-status-cell {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.omnimux-social-pub-row-hint {
  font-size: 12px;
  line-height: 1.35;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  color: var(--dsw-alias-state-error-primary);
}
.omnimux-social-pub-row-hint[data-tone="warn"] {
  color: var(--dsw-alias-state-warn-primary);
}
.omnimux-social-pub-time-cell {
  font-size: 12px;
  color: var(--dsw-alias-label-secondary);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.omnimux-social-pub-actions-cell {
  display: inline-flex;
  align-items: center;
  justify-content: flex-end;
  flex-wrap: nowrap;
  gap: 6px;
}
.omnimux-social-pub-subrows {
  padding: 6px 14px 10px 80px;
  border-top: 1px solid var(--dsw-alias-border-l1);
  background: var(--dsw-alias-bg-layer-1);
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.omnimux-social-pub-subrow {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px;
  padding: 4px 0;
  border-top: 1px solid var(--dsw-alias-border-l1);
}
.omnimux-social-pub-subrow:first-child {
  border-top: none;
}
.omnimux-social-pub-drawer-media {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.omnimux-social-pub-drawer-media-item {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.omnimux-social-preview-img,
.omnimux-social-preview-video {
  width: 100%;
  max-height: 260px;
  object-fit: contain;
  background: var(--dsw-alias-bg-layer-2);
  border-radius: var(--dsw-radius-md);
  border: 1px solid var(--dsw-alias-border-l1);
  display: block;
}
.omnimux-social-preview-tags {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.omnimux-social-preview-tag {
  font-size: 12px;
  color: var(--dsw-alias-brand-primary);
}
.omnimux-social-pub-drawer-caption {
  padding: 10px 12px;
  border-radius: var(--dsw-radius-md);
  background: var(--dsw-alias-bg-layer-2);
  border: 1px solid var(--dsw-alias-border-l1);
  font-size: 13px;
  line-height: 1.5;
  color: var(--dsw-alias-label-primary);
  white-space: pre-wrap;
  word-break: break-word;
}
@media (max-width: 860px) {
  .omnimux-social-pub-list-head {
    display: none;
  }
  .omnimux-social-pub-row {
    grid-template-columns: minmax(0, 1fr);
    gap: 8px;
    padding: 12px;
  }
  .omnimux-social-pub-list[data-batch-mode="true"] .omnimux-social-pub-row {
    grid-template-columns: 24px minmax(0, 1fr);
    align-items: start;
  }
  .omnimux-social-pub-list[data-batch-mode="true"] .omnimux-social-pub-check-cell {
    grid-column: 1;
    grid-row: 1;
    padding-top: 4px;
  }
  .omnimux-social-pub-list[data-batch-mode="true"] .omnimux-social-pub-row > :not(.omnimux-social-pub-check-cell) {
    grid-column: 2;
  }
  .omnimux-social-pub-actions-cell {
    justify-content: flex-start;
    flex-wrap: wrap;
  }
  .omnimux-social-pub-subrows {
    padding: 6px 12px 10px;
  }
}
@container (max-width: 860px) {
  .omnimux-social-pub-list-head {
    display: none;
  }
  .omnimux-social-pub-row {
    grid-template-columns: minmax(0, 1fr);
    gap: 8px;
    padding: 12px;
  }
  .omnimux-social-pub-list[data-batch-mode="true"] .omnimux-social-pub-row {
    grid-template-columns: 24px minmax(0, 1fr);
    align-items: start;
  }
  .omnimux-social-pub-list[data-batch-mode="true"] .omnimux-social-pub-check-cell {
    grid-column: 1;
    grid-row: 1;
    padding-top: 4px;
  }
  .omnimux-social-pub-list[data-batch-mode="true"] .omnimux-social-pub-row > :not(.omnimux-social-pub-check-cell) {
    grid-column: 2;
  }
  .omnimux-social-pub-actions-cell {
    justify-content: flex-start;
    flex-wrap: wrap;
  }
  .omnimux-social-pub-subrows {
    padding: 6px 12px 10px;
  }
}
.omnimux-social-tab-panel {
  display: flex;
  flex-direction: column;
  gap: 16px;
  min-width: 0;
}
.omnimux-social-tab-panel[data-active="false"] {
  display: none;
}
@media (max-width: 820px) {
  .omnimux-social-tab-panel {
    gap: 12px;
  }
}
.omnimux-social-banner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
  padding: 10px 14px;
  border-radius: var(--dsw-radius-lg);
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-1);
}
.omnimux-social-banner[data-tone="warn"] {
  border-color: var(--dsw-alias-state-warn-primary);
  background: var(--dsw-alias-state-warn-tertiary);
  color: var(--dsw-alias-label-primary);
}
.omnimux-social-banner[data-tone="error"] {
  border-color: var(--dsw-alias-state-error-primary);
  background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 10%, var(--dsw-alias-bg-layer-1));
  color: var(--dsw-alias-label-primary);
}
.omnimux-social-banner .omnimux-social-field-error {
  color: var(--dsw-alias-label-primary);
  font-weight: 500;
}
.omnimux-social-banner-copy {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
  flex: 1 1 240px;
  overflow-wrap: anywhere;
}
.omnimux-social-banner-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--dsw-alias-label-primary);
}
.omnimux-social-banner-desc {
  font-size: 12px;
  color: var(--dsw-alias-label-secondary);
}
.omnimux-social-field-error {
  font-size: 12px;
  color: var(--dsw-alias-state-error-primary);
  margin-top: 2px;
}
.omnimux-social-cooldown-pill {
  display: inline-flex;
  align-items: center;
  padding: 2px 8px;
  border-radius: var(--dsw-radius-sm);
  border: 1px solid var(--dsw-alias-state-warn-primary);
  background: var(--dsw-alias-state-warn-tertiary);
  color: var(--dsw-alias-label-primary);
  font-size: 12px;
  font-weight: 500;
  font-variant-numeric: tabular-nums;
}
.omnimux-social-skeleton-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(175px, 1fr));
  gap: 10px;
}
.omnimux-social-skeleton-card {
  padding: 14px 16px;
  border-radius: var(--dsw-radius-lg);
  border: 1px solid var(--dsw-alias-border-l1);
  background: var(--dsw-alias-card-fill);
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.omnimux-social-skeleton-line {
  height: 14px;
  border-radius: var(--dsw-radius-xs);
  background: var(--dsw-alias-bg-layer-2);
  animation: omx-skeleton-pulse 1.3s ease-in-out infinite;
}
.omnimux-social-skeleton-line-lg {
  height: 24px;
  width: 55%;
}
.omnimux-social-skeleton-line-sm {
  height: 12px;
  width: 40%;
}
@keyframes omx-skeleton-pulse {
  0%, 100% {
    opacity: 0.45;
  }
  50% {
    opacity: 0.85;
  }
}
.omnimux-social-analytics-hm-head {
  font-size: 12px;
  color: var(--dsw-alias-label-tertiary);
  font-variant-numeric: tabular-nums;
  text-align: center;
}
.omnimux-social-analytics-hm-legend {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-top: 8px;
  flex-wrap: wrap;
  font-size: 12px;
  color: var(--dsw-alias-label-secondary);
}
.omnimux-social-analytics-hm-scale {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}
.omnimux-social-analytics-hm-swatch {
  width: 10px;
  height: 10px;
  border-radius: var(--dsw-radius-xs);
}
.omnimux-social-table-num {
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.omnimux-social-table-nowrap {
  white-space: nowrap;
}
.omnimux-social-table-inline-row {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-wrap: nowrap;
  white-space: nowrap;
}
.omnimux-social-table-ellipsis {
  display: block;
  width: fit-content;
  max-width: 180px;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.omnimux-social-table-cell-sm {
  max-width: 140px;
}
.omnimux-social-table-cell-md {
  max-width: 180px;
}
@media (max-width: 820px) {
  .omnimux-social-analytics-title-text {
    max-width: 200px;
  }
  .omnimux-social-analytics-handle-text {
    max-width: 120px;
  }
  .omnimux-social-table-cell-sm {
    max-width: 110px;
  }
  .omnimux-social-table-cell-md {
    max-width: 140px;
  }
}
@container (max-width: 820px) {
  .omnimux-social-analytics-title-text {
    max-width: 200px;
  }
  .omnimux-social-analytics-handle-text {
    max-width: 120px;
  }
  .omnimux-social-table-cell-sm {
    max-width: 110px;
  }
  .omnimux-social-table-cell-md {
    max-width: 140px;
  }
}
.omnimux-social-filterbar-group {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.omnimux-social-runtime-provider-row {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
}
.omnimux-social-runtime-provider-row .omnimux-social-provider-pill {
  display: flex;
  align-items: center;
  justify-content: flex-start;
  width: 100%;
  height: auto;
  min-height: 36px;
  gap: 8px;
  padding: 9px 12px;
  border-radius: var(--dsw-radius-md);
  border: 1px solid var(--dsw-alias-border-l1);
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-primary);
  font-size: 13px;
  cursor: pointer;
  transition: border-color 120ms ease, background-color 120ms ease;
}
.omnimux-social-runtime-provider-row .omnimux-social-provider-pill:hover:not(:disabled):not([aria-disabled="true"]) {
  background: var(--dsw-alias-interactive-bg-hover);
}
.omnimux-social-runtime-provider-row .omnimux-social-provider-pill[data-active="true"],
.omnimux-social-runtime-provider-row .omnimux-social-provider-pill[data-active="true"]:hover:not(:disabled):not([aria-disabled="true"]) {
  border-color: var(--dsw-alias-brand-primary);
  background: var(--dsw-alias-interactive-bg-active);
}
.omnimux-social-runtime-provider-row .omnimux-social-provider-pill:disabled,
.omnimux-social-runtime-provider-row .omnimux-social-provider-pill[aria-disabled="true"] {
  opacity: 0.55;
  cursor: not-allowed;
}
.omnimux-social-provider-pill-main {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.omnimux-social-device-pick-row {
  display: flex;
  align-items: stretch;
  gap: 8px;
}
.omnimux-social-device-pick-row > :first-child {
  flex: 1 1 auto;
  min-width: 0;
}
.omnimux-social-device-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.omnimux-social-device-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 4px;
  border-bottom: 1px solid var(--dsw-alias-border-l1);
  flex-wrap: wrap;
}
.omnimux-social-device-row:last-child {
  border-bottom: none;
}
.omnimux-social-device-row-main {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  min-width: 0;
  flex: 1 1 220px;
}
.omnimux-social-device-icon-box {
  width: 34px;
  height: 34px;
  border-radius: var(--dsw-radius-md);
  border: 1px solid var(--dsw-alias-border-l1);
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-secondary);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}
.omnimux-social-device-info {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}
.omnimux-social-device-title-row {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.omnimux-social-device-name {
  font-size: 13px;
  font-weight: 600;
  color: var(--dsw-alias-label-primary);
}
.omnimux-social-device-sub {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  font-size: 12px;
  color: var(--dsw-alias-label-secondary);
}
.omnimux-social-device-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.omnimux-social-device-grid-2 {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
}
.omnimux-social-device-grid-3 {
  display: grid;
  grid-template-columns: 1.5fr 0.75fr 0.75fr;
  gap: 10px;
}
.omnimux-social-cloud-card {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 14px;
  border-radius: var(--dsw-radius-md);
  border: 1px dashed var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-1);
  opacity: 0.78;
  flex-wrap: wrap;
}
.omnimux-social-screen-modal.omnimux-social-screen-modal {
  width: min(540px, calc(100vw - 24px));
  height: auto;
  max-height: min(92vh, 900px);
  padding: 0;
  gap: 0;
  border-radius: var(--dsw-radius-lg);
  background: var(--dsw-alias-bg-layer-2);
  border: 1px solid var(--dsw-alias-border-l2);
  box-shadow: var(--dsw-elevation-prominent);
  overflow: hidden;
  color: var(--dsw-alias-label-primary);
}
.omnimux-social-screen-modal.omnimux-social-screen-modal:has([data-zoom="compact"]) {
  width: min(460px, calc(100vw - 24px));
}
.omnimux-social-screen-modal.omnimux-social-screen-modal:has([data-zoom="large"]) {
  width: min(600px, calc(100vw - 24px));
}
.omnimux-social-screen-shell {
  display: flex;
  flex-direction: column;
  width: 100%;
  max-height: min(92vh, 900px);
  min-height: 0;
  --omnimux-screen-phone-h: min(64vh, 572px);
}
.omnimux-social-screen-shell[data-zoom="compact"] {
  --omnimux-screen-phone-h: min(52vh, 456px);
}
.omnimux-social-screen-shell[data-zoom="large"] {
  --omnimux-screen-phone-h: min(72vh, 650px);
}
.omnimux-social-screen-topbar {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  min-height: 48px;
  padding: 8px 14px 8px 18px;
  background: var(--dsw-alias-bg-layer-2);
  border-bottom: 1px solid var(--dsw-alias-border-l1);
  flex-shrink: 0;
}
.omnimux-social-screen-top-id {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  flex: 1 1 auto;
  overflow: hidden;
}
.omnimux-social-screen-title {
  margin: 0;
  font-size: 14px;
  font-weight: 600;
  line-height: 20px;
  color: var(--dsw-alias-label-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  flex: 0 1 auto;
  min-width: 44px;
  max-width: 140px;
}
.omnimux-social-screen-meta {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 12px;
  line-height: 16px;
  color: var(--dsw-alias-label-secondary);
  white-space: nowrap;
  flex: 0 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
}
.omnimux-social-screen-meta svg {
  flex-shrink: 0;
}
.omnimux-social-screen-app-tag {
  font-size: 12px;
  line-height: 16px;
  color: var(--dsw-alias-label-secondary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  min-width: 0;
}
.omnimux-social-screen-top-actions {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}
.omnimux-social-screen-seg {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 2px;
  border-radius: 9999px;
  corner-shape: round;
  background: var(--dsw-alias-bg-module-platform);
}
.omnimux-social-screen-modal .omnimux-social-screen-seg-btn {
  height: 26px;
  min-height: 26px;
  padding: 0 10px;
  border-radius: 9999px;
  corner-shape: round;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  font-weight: 500;
  white-space: nowrap;
  transition: transform var(--omnimux-motion-dur-press, 90ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)), background-color 140ms ease, color 140ms ease;
}
.omnimux-social-screen-modal .omnimux-social-screen-seg-btn:hover:not(:disabled) {
  color: var(--dsw-alias-label-primary);
}
.omnimux-social-screen-modal .omnimux-social-screen-seg-btn[data-active="true"],
.omnimux-social-screen-modal .omnimux-social-screen-seg-btn[data-active="true"]:hover:not(:disabled) {
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-primary);
  font-weight: 600;
}
.omnimux-social-screen-modal .omnimux-social-screen-seg-btn:active:not(:disabled) {
  transform: scale(0.96);
}
.omnimux-social-screen-native-pill {
  padding: 3px 10px;
  border-radius: 9999px;
  corner-shape: round;
  background: var(--dsw-alias-bg-module-platform);
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  line-height: 16px;
  font-weight: 500;
  white-space: nowrap;
}
.omnimux-social-screen-zoom-group {
  display: inline-flex;
  align-items: center;
  gap: 2px;
}
.omnimux-social-screen-stage {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  overflow-x: hidden;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 14px;
  padding: 20px 20px 22px;
  background: var(--dsw-alias-card-fill);
}
.omnimux-social-screen-notice {
  width: 100%;
  margin: 0;
  border: none;
  padding: 8px 12px;
  border-radius: var(--dsw-radius-md);
  font-size: 12px;
  line-height: 18px;
}
.omnimux-social-screen-notice[data-tone="info"] {
  background: var(--dsw-alias-state-business-tertiary);
  color: var(--dsw-alias-label-primary);
}
.omnimux-social-screen-notice[data-tone="warn"] {
  background: var(--dsw-alias-state-warn-tertiary);
  color: var(--dsw-alias-state-warn-label);
}
.omnimux-social-screen-stage-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr);
  align-items: start;
  width: 100%;
}
.omnimux-social-screen-phone-col {
  grid-column: 2;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 12px;
  min-width: 0;
}
.omnimux-social-screen-chassis {
  padding: 3px;
  border-radius: 40px;
  background: var(--omnimux-social-iphone-rim);
  box-shadow: var(--omnimux-social-iphone-shadow);
}
.omnimux-social-screen-bezel {
  padding: 5px;
  border-radius: 37px;
  background: var(--omnimux-social-iphone-bezel);
}
.omnimux-social-device-frame {
  position: relative;
  width: auto;
  height: var(--omnimux-screen-phone-h, min(64vh, 572px));
  max-width: 100%;
  aspect-ratio: 9 / 19.5;
  border-radius: 32px;
  background: var(--omnimux-social-iphone-glass);
  color: var(--omnimux-social-iphone-glass-fg);
  overflow: hidden;
  display: flex;
  align-items: center;
  justify-content: center;
  touch-action: none;
  user-select: none;
  cursor: pointer;
}
.omnimux-social-device-feed {
  width: 100%;
  height: 100%;
  object-fit: contain;
  display: block;
  pointer-events: none;
}
.omnimux-social-device-offline-box {
  padding: 16px;
  text-align: center;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 10px;
  font-size: 12px;
  line-height: 1.5;
  color: var(--omnimux-social-iphone-glass-fg);
}
.omnimux-social-screen-bottom-dock {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 4px 10px;
  border-radius: 9999px;
  corner-shape: round;
  background: var(--dsw-alias-bg-layer-2);
  border: 1px solid var(--dsw-alias-border-l2);
  box-shadow: var(--dsw-elevation-panel);
}
.omnimux-social-screen-modal .omnimux-social-screen-dock-btn {
  width: 34px;
  min-width: 34px;
  height: 34px;
  min-height: 34px;
  padding: 0;
  border-radius: 9999px;
  corner-shape: round;
  color: var(--dsw-alias-label-secondary);
  transition: transform var(--omnimux-motion-dur-press, 90ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)), background-color 140ms ease, color 140ms ease;
}
.omnimux-social-screen-modal .omnimux-social-screen-dock-btn:hover:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-primary);
}
.omnimux-social-screen-modal .omnimux-social-screen-dock-btn:active:not(:disabled) {
  transform: scale(0.96);
}
.omnimux-social-screen-rail {
  grid-column: 3;
  justify-self: start;
  margin-left: 14px;
  position: relative;
  width: 80px;
  flex-shrink: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 6px;
  border-radius: 20px;
  background: var(--dsw-alias-bg-layer-2);
  border: 1px solid var(--dsw-alias-border-l2);
  box-shadow: var(--dsw-elevation-panel);
}
.omnimux-social-screen-modal .omnimux-social-screen-rail-btn {
  width: 100%;
  min-height: 50px;
  height: auto;
  padding: 7px 4px;
  border-radius: 14px;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 3px;
  font-size: 12px;
  font-weight: 500;
  line-height: 14px;
  white-space: normal;
  text-align: center;
  overflow-wrap: break-word;
  overflow: hidden;
  transition: transform var(--omnimux-motion-dur-press, 90ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)), background-color 140ms ease, color 140ms ease;
}
.omnimux-social-screen-modal .omnimux-social-screen-rail-btn:hover:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-primary);
}
.omnimux-social-screen-modal .omnimux-social-screen-rail-btn[data-active="true"],
.omnimux-social-screen-modal .omnimux-social-screen-rail-btn[data-active="true"]:hover:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-active);
  color: var(--dsw-alias-label-primary);
  font-weight: 600;
}
.omnimux-social-screen-modal .omnimux-social-screen-rail-btn:active:not(:disabled) {
  transform: scale(0.96);
}
.omnimux-social-screen-modal .omnimux-social-screen-rail-btn:focus-visible,
.omnimux-social-screen-modal .omnimux-social-screen-dock-btn:focus-visible,
.omnimux-social-screen-modal .omnimux-social-screen-seg-btn:focus-visible,
.omnimux-social-screen-modal .omnimux-social-screen-app-option:focus-visible {
  outline: 2px solid var(--dsw-focus-ring-color, var(--dsw-alias-brand-primary));
  outline-offset: 2px;
}
.omnimux-social-screen-rail-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
}
.omnimux-social-screen-rail-label {
  font-size: 12px;
  line-height: 14px;
  max-width: 100%;
  text-align: center;
}
.omnimux-social-screen-popover {
  position: absolute;
  top: 0;
  right: calc(100% + 10px);
  min-width: 156px;
  max-height: min(320px, 60vh);
  overflow-y: auto;
  padding: 6px;
  border-radius: var(--dsw-radius-lg);
  background: var(--dsw-alias-bg-layer-2);
  border: 1px solid var(--dsw-alias-border-l2);
  box-shadow: var(--dsw-elevation-prominent);
  z-index: 50;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.omnimux-social-screen-modal .omnimux-social-screen-app-option {
  width: 100%;
  min-height: 32px;
  height: auto;
  padding: 0 10px;
  border-radius: 10px;
  background: transparent;
  color: var(--dsw-alias-label-primary);
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 13px;
  font-weight: 400;
}
.omnimux-social-screen-modal .omnimux-social-screen-app-option:hover:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-hover);
}
.omnimux-social-screen-modal .omnimux-social-screen-app-option[data-active="true"] {
  background: var(--dsw-alias-interactive-bg-active);
  font-weight: 600;
}
.omnimux-social-screen-app-option-check {
  display: inline-flex;
  align-items: center;
  color: var(--dsw-alias-label-primary);
}
.omnimux-social-screen-text-tray {
  width: 100%;
  max-width: 396px;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 10px;
  border-radius: 9999px;
  corner-shape: round;
  background: var(--dsw-alias-bg-layer-2);
  border: 1px solid var(--dsw-alias-border-l2);
  box-shadow: var(--dsw-elevation-panel);
}
.omnimux-social-screen-text-tray > :first-child {
  flex: 1 1 auto;
  min-width: 0;
}
.omnimux-social-screen-modal .omnimux-social-screen-send-btn {
  border-radius: 50%;
  corner-shape: round;
  flex-shrink: 0;
}
.omnimux-social-screen-workflow-bar {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 12px 18px 14px;
  background: var(--dsw-alias-bg-layer-2);
  border-top: 1px solid var(--dsw-alias-border-l1);
  flex-shrink: 0;
}
.omnimux-social-screen-wf-block {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.omnimux-social-screen-wf-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--dsw-alias-label-primary);
}
.omnimux-social-device-panel {
  padding: 14px;
  border-radius: var(--dsw-radius-md);
  background: var(--dsw-alias-interactive-bg-hover);
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.omnimux-social-device-input-row {
  display: flex;
  align-items: center;
  gap: 8px;
}
.omnimux-social-device-input-row > :first-child {
  flex: 1 1 auto;
  min-width: 0;
}
.omnimux-social-device-input-row > button {
  flex-shrink: 0;
}
.omnimux-social-cover-empty {
  border: 1px dashed var(--dsw-alias-border-l2);
  border-radius: var(--dsw-radius-md);
  background: var(--dsw-alias-bg-layer-1);
  min-height: 92px;
  padding: 16px;
  display: flex;
  align-items: center;
  justify-content: center;
  text-align: center;
  font-size: 13px;
  color: var(--dsw-alias-label-secondary);
}
.omnimux-social-cover-panel {
  display: flex;
  align-items: flex-start;
  gap: 14px;
  flex-wrap: wrap;
}
.omnimux-social-cover-card {
  position: relative;
  width: 136px;
  height: 176px;
  border-radius: var(--dsw-radius-md);
  border: 1.5px dashed var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-1);
  overflow: hidden;
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}
.omnimux-social-cover-card[data-filled="true"] {
  border-style: solid;
  background: var(--dsw-alias-bg-presentation-stage);
}
.omnimux-social-cover-img {
  width: 100%;
  height: 100%;
  object-fit: contain;
  display: block;
}
.omnimux-social-cover-placeholder {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 12px;
  text-align: center;
  font-size: 13px;
  color: var(--dsw-alias-label-tertiary);
}
.omnimux-social-cover-badge {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  padding: 5px 8px;
  border: none;
  border-radius: 0;
  text-align: center;
  font-size: 12px;
  font-weight: 500;
  line-height: 16px;
  font-variant-numeric: tabular-nums;
  background: var(--dsw-alias-bg-mask-photo);
  color: var(--dsw-alias-label-on-color);
  pointer-events: none;
}
.omnimux-social-cover-meta-col {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 8px;
  min-width: 0;
}
.omnimux-social-cover-actions {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 148px;
}
.omnimux-social-cover-actions > button {
  justify-content: flex-start;
}
.omnimux-social-crop-modal-body,
.omnimux-social-frame-modal-body {
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.omnimux-social-crop-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}
.omnimux-social-crop-presets {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 2px;
  padding: 2px;
  border-radius: var(--dsw-radius-sm);
  background: var(--dsw-alias-bg-layer-1);
  border: 1px solid var(--dsw-alias-border-l1);
}
.omnimux-social-crop-stage {
  position: relative;
  width: 100%;
  min-height: 280px;
  max-height: 420px;
  padding: 12px;
  border-radius: var(--dsw-radius-md);
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-1);
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
  user-select: none;
  box-sizing: border-box;
}
.omnimux-social-crop-canvas {
  position: relative;
  display: inline-flex;
  max-width: 100%;
  max-height: 380px;
  overflow: hidden;
  border-radius: var(--dsw-radius-xs);
}
.omnimux-social-crop-img {
  display: block;
  max-width: 100%;
  max-height: 380px;
  width: auto;
  height: auto;
  object-fit: contain;
  pointer-events: none;
}
.omnimux-social-crop-box {
  position: absolute;
  left: var(--crop-left, 0%);
  top: var(--crop-top, 0%);
  width: var(--crop-width, 100%);
  height: var(--crop-height, 100%);
  border: 2px solid var(--dsw-alias-button-primary-fill);
  box-shadow: 0 0 0 9999px var(--dsw-alias-bg-mask-1);
  cursor: move;
  touch-action: none;
  box-sizing: border-box;
}
.omnimux-social-crop-handle {
  position: absolute;
  width: 12px;
  height: 12px;
  border-radius: 3px;
  background: var(--dsw-alias-button-primary-fill);
  border: 1.5px solid var(--dsw-alias-label-primary-foreground);
  box-sizing: border-box;
}
.omnimux-social-crop-handle--nw {
  top: -6px;
  left: -6px;
  cursor: nwse-resize;
}
.omnimux-social-crop-handle--ne {
  top: -6px;
  right: -6px;
  cursor: nesw-resize;
}
.omnimux-social-crop-handle--sw {
  bottom: -6px;
  left: -6px;
  cursor: nesw-resize;
}
.omnimux-social-crop-handle--se {
  bottom: -6px;
  right: -6px;
  cursor: nwse-resize;
}
.omnimux-social-crop-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  width: 100%;
}
.omnimux-social-frame-stage {
  width: 100%;
  min-height: 220px;
  max-height: 360px;
  border-radius: var(--dsw-radius-md);
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-1);
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
}
.omnimux-social-frame-video {
  width: 100%;
  max-height: 360px;
  display: block;
  object-fit: contain;
}
.omnimux-social-frame-error {
  padding: 24px;
  font-size: 13px;
  color: var(--dsw-alias-state-error-primary);
  text-align: center;
}
.omnimux-social-frame-timeline {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}
.omnimux-social-frame-slider {
  flex: 1 1 160px;
  min-width: 120px;
  accent-color: var(--dsw-alias-brand-primary);
}
.omnimux-social-frame-steps {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.omnimux-social-asset-scope-wrap {
  display: inline-flex;
  align-items: center;
  gap: 12px;
  flex-shrink: 0;
}
.omnimux-social-asset-scope-switch {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 3px;
  border-radius: var(--dsw-radius-md);
  background: var(--dsw-alias-bg-layer-1);
  border: 1px solid var(--dsw-alias-border-l1);
  flex-shrink: 0;
}
.omnimux-social-asset-scope-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 28px;
  padding: 0 11px;
  border: 1px solid transparent;
  border-radius: calc(var(--dsw-radius-md) - 2px);
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font-family: inherit;
  font-size: 12px;
  font-weight: 500;
  line-height: 1;
  white-space: nowrap;
  cursor: pointer;
  box-shadow: none;
  transition: background-color 140ms ease, color 140ms ease, border-color 140ms ease;
}
.omnimux-social-asset-scope-btn:hover:not([data-active="true"]) {
  color: var(--dsw-alias-label-primary);
  background: var(--dsw-alias-interactive-bg-hover);
}
.omnimux-social-asset-scope-btn[data-active="true"] {
  background: var(--dsw-alias-interactive-bg-active);
  color: var(--dsw-alias-label-primary);
  border-color: var(--dsw-alias-border-l2);
  font-weight: 600;
}
.omnimux-social-asset-scope-btn:focus-visible {
  outline: 2px solid var(--dsw-alias-brand-primary);
  outline-offset: 1px;
}
.omnimux-social-asset-scope-divider {
  width: 1px;
  height: 18px;
  background: var(--dsw-alias-border-l2);
  flex-shrink: 0;
}
.omnimux-social-pub-progress-wrap {
  margin-top: 4px;
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.omnimux-social-pub-progress-track {
  width: 100%;
  height: 4px;
  border-radius: 999px;
  background: var(--dsw-alias-bg-layer-2);
  overflow: hidden;
}
.omnimux-social-pub-progress-fill {
  height: 100%;
  border-radius: 999px;
  background: var(--dsw-alias-brand-primary);
  transition: width 220ms ease;
}
.omnimux-social-pub-progress-fill[data-indeterminate="true"] {
  width: 42%;
}
.omnimux-social-pub-progress-meta {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--dsw-alias-label-secondary);
}
.omnimux-social-clear-scope-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-top: 10px;
}
.omnimux-social-clear-scope-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 10px 12px;
  border-radius: var(--dsw-radius-md);
  border: 1px solid var(--dsw-alias-border-l1);
  background: var(--dsw-alias-bg-layer-1);
  cursor: pointer;
}
.omnimux-social-clear-scope-item[data-active="true"] {
  border-color: var(--dsw-alias-brand-primary);
  background: var(--dsw-alias-interactive-bg-active);
}
.omnimux-social-clear-scope-main {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-size: 13px;
  color: var(--dsw-alias-label-primary);
}
.omnimux-social-clear-protected-note {
  margin-top: 10px;
  font-size: 12px;
  color: var(--dsw-alias-label-secondary);
}
.omnimux-social-account-check-main {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
  flex: 1;
  cursor: inherit;
}
.omnimux-social-account-check[data-disabled="true"] {
  opacity: 0.72;
  cursor: not-allowed;
}
.omnimux-social-account-quick-btn {
  margin-left: auto;
  flex-shrink: 0;
}
.omnimux-social-pagination {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding-top: 10px;
  border-top: 1px solid var(--dsw-alias-border-l1);
}
.omnimux-social-health-pills {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px;
}
.omnimux-social-compare-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(210px, 1fr));
  gap: 10px;
}
.omnimux-social-compare-item {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 10px 12px;
  border-radius: var(--dsw-radius-md);
  border: 1px solid var(--dsw-alias-border-l1);
  background: var(--dsw-alias-bg-layer-2);
  min-width: 0;
}
.omnimux-social-drawer-kpi-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
}
.omnimux-social-activity-anchor {
  position: relative;
  display: inline-flex;
  align-items: center;
  -webkit-app-region: no-drag;
}
.omnimux-social-activity-popover {
  position: absolute;
  top: calc(100% + 8px);
  right: 0;
  width: min(360px, calc(100vw - 32px));
  max-height: 420px;
  overflow-y: auto;
  background: var(--dsw-alias-bg-layer-2, var(--dsw-alias-bg-base));
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: var(--dsw-radius-lg);
  box-shadow: var(--dsw-elevation-prominent);
  padding: 12px;
  display: flex;
  flex-direction: column;
  gap: 10px;
  z-index: 40;
}
@container omnimux-social-header (max-width: 480px) {
  .omnimux-social-header .omnimux-social-activity-anchor {
    position: static;
  }
  .omnimux-social-header .omnimux-social-activity-popover {
    inset-inline-end: 20px;
    inline-size: min(360px, calc(100% - 40px));
  }
}
.omnimux-social-activity-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.omnimux-social-activity-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--dsw-alias-label-primary);
}
.omnimux-social-activity-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.omnimux-social-activity-item {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 9px 10px;
  border-radius: var(--dsw-radius-md);
  border: 1px solid var(--dsw-alias-border-l1);
  background: var(--dsw-alias-bg-layer-2);
}
.omnimux-social-activity-item-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.omnimux-social-activity-item-label {
  font-size: 12px;
  font-weight: 500;
  color: var(--dsw-alias-label-primary);
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.omnimux-social-risk-preset-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 10px;
}
.omnimux-social-risk-preset-card {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 10px 12px;
  border-radius: var(--dsw-radius-md);
  border: 1px solid transparent;
  background: var(--dsw-alias-bg-layer-2);
  min-width: 0;
}
.omnimux-social-risk-preset-card[data-active="true"] {
  border-color: var(--dsw-alias-brand-primary);
}
.omnimux-social-confirm-extra {
  margin-top: 10px;
}
.omnimux-social-hidden-input {
  display: none;
}
.omnimux-social-mono-inline {
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 12px;
}
.omnimux-social-truncate {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.omnimux-social-wrap-row {
  flex-wrap: wrap;
}
.omnimux-social-stack-tight {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
.omnimux-social-grow {
  flex: 1 1 0%;
  min-width: 0;
}
.omnimux-social-field-hint {
  font-size: 12px;
  color: var(--dsw-alias-label-secondary);
}
.omnimux-social-field-hint[data-tone="warn"] {
  color: var(--dsw-alias-state-warn-primary);
}
.omnimux-social-devices-tab {
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.omnimux-social-seg-icons .omnimux-social-seg-icon-btn {
  min-width: 30px;
  padding: 0 8px;
}
.omnimux-social-device-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(216px, 1fr));
  gap: 14px;
}
.omnimux-social-device-card {
  padding: 8px;
  gap: 10px;
  border-radius: var(--dsw-radius-lg);
}
.omnimux-social-device-card[data-maintenance="true"] {
  border-color: var(--dsw-alias-border-l2);
}
.omnimux-social-device-card[data-selected="true"] {
  border-color: var(--dsw-alias-brand-primary);
  background: var(--dsw-alias-interactive-bg-active);
}
.omnimux-social-preview-phone-stage {
  position: relative;
  border-radius: calc(var(--dsw-radius-lg) - 4px);
  background: var(--dsw-alias-interactive-bg-hover);
  min-height: 184px;
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
}
.omnimux-social-phone-corner-left {
  position: absolute;
  top: 8px;
  left: 8px;
  z-index: 2;
  opacity: 0;
  transition: opacity 140ms ease;
}
.omnimux-social-phone-corner-right {
  position: absolute;
  top: 6px;
  right: 6px;
  z-index: 2;
  opacity: 0;
  transition: opacity 140ms ease;
}
.omnimux-social-device-card:hover .omnimux-social-phone-corner-left,
.omnimux-social-device-card:hover .omnimux-social-phone-corner-right,
.omnimux-social-device-card:has(:focus-visible) .omnimux-social-phone-corner-left,
.omnimux-social-device-card:has(:focus-visible) .omnimux-social-phone-corner-right,
.omnimux-social-device-card[data-selected="true"] .omnimux-social-phone-corner-left,
.omnimux-social-device-card[data-menu-open="true"] .omnimux-social-phone-corner-right,
.omnimux-social-device-grid[data-selecting="true"] .omnimux-social-phone-corner-left {
  opacity: 1;
}
@media (hover: none) {
  .omnimux-social-phone-corner-left,
  .omnimux-social-phone-corner-right {
    opacity: 1;
  }
}
.omnimux-social-stage .omnimux-social-phone-stage-btn,
.omnimux-social-stage .omnimux-social-phone-stage-btn:hover:not(:disabled),
.omnimux-social-stage .omnimux-social-phone-stage-btn:active:not(:disabled) {
  position: relative;
  width: 100%;
  height: auto;
  min-height: 184px;
  padding: 16px 12px;
  border: none;
  border-radius: calc(var(--dsw-radius-lg) - 4px);
  background: transparent;
  box-shadow: none;
  display: flex;
  align-items: center;
  justify-content: center;
}
.omnimux-social-phone-bezel {
  width: 82px;
  height: 148px;
  border-radius: 18px;
  padding: 5px;
  border: 2px solid var(--dsw-alias-border-l3);
  background: var(--dsw-alias-bg-base);
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: space-between;
  transition: transform 160ms ease, border-color 160ms ease;
}
.omnimux-social-device-card:hover .omnimux-social-phone-bezel {
  transform: translateY(-2px);
  border-color: var(--dsw-alias-border-l4);
}
.omnimux-social-phone-bezel[data-state="in_use"] {
  border-color: var(--dsw-alias-brand-primary);
}
.omnimux-social-phone-bezel[data-state="needs_action"],
.omnimux-social-phone-bezel[data-state="maintenance"] {
  border-color: var(--dsw-alias-state-warn-primary);
}
.omnimux-social-device-card[data-device-state="offline"] .omnimux-social-phone-bezel {
  opacity: 0.56;
}
.omnimux-social-phone-island {
  width: 24px;
  height: 5px;
  border-radius: 999px;
  background: var(--dsw-alias-border-l4);
  margin-top: 2px;
  flex-shrink: 0;
}
.omnimux-social-phone-screen {
  flex: 1 1 auto;
  width: 100%;
  border-radius: 12px;
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--dsw-alias-label-secondary);
}
.omnimux-social-phone-bezel[data-state="needs_action"] .omnimux-social-phone-screen,
.omnimux-social-phone-bezel[data-state="maintenance"] .omnimux-social-phone-screen {
  color: var(--dsw-alias-state-warn-label);
}
.omnimux-social-phone-app-grid {
  display: grid;
  gap: 5px;
  place-items: center;
}
.omnimux-social-phone-app-grid[data-count="2"],
.omnimux-social-phone-app-grid[data-count="3"],
.omnimux-social-phone-app-grid[data-count="4"] {
  grid-template-columns: repeat(2, auto);
}
.omnimux-social-phone-home-bar {
  width: 26px;
  height: 3px;
  border-radius: 999px;
  background: var(--dsw-alias-border-l3);
  margin-bottom: 2px;
  flex-shrink: 0;
}
.omnimux-social-phone-mirror-cue {
  position: absolute;
  bottom: 8px;
  right: 8px;
  width: 24px;
  height: 24px;
  border-radius: 6px;
  background: var(--dsw-alias-bg-layer-1);
  border: 1px solid var(--dsw-alias-border-l1);
  color: var(--dsw-alias-label-secondary);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  opacity: 0;
  pointer-events: none;
  transition: opacity 140ms ease;
}
.omnimux-social-device-card:hover .omnimux-social-phone-mirror-cue {
  opacity: 1;
}
.omnimux-social-device-card-foot {
  padding: 0 4px 4px;
  display: flex;
  flex-direction: column;
  gap: 5px;
  min-width: 0;
}
.omnimux-social-device-foot-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  min-width: 0;
}
.omnimux-social-device-card .omnimux-social-card-title {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  flex: 1 1 auto;
  min-width: 0;
}
.omnimux-social-device-foot-actions {
  display: inline-flex;
  align-items: center;
  flex-shrink: 0;
}
.omnimux-social-device-foot-meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-width: 0;
}
.omnimux-social-device-state {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 12px;
  font-weight: 500;
  white-space: nowrap;
  color: var(--dsw-alias-label-secondary);
}
.omnimux-social-device-state[data-state="ready"] {
  color: var(--dsw-alias-state-success-primary);
}
.omnimux-social-device-state[data-state="in_use"] {
  color: var(--dsw-alias-brand-primary);
}
.omnimux-social-device-state[data-state="needs_action"],
.omnimux-social-device-state[data-state="maintenance"] {
  color: var(--dsw-alias-state-warn-label);
}
.omnimux-social-device-state[data-state="offline"] {
  color: var(--dsw-alias-label-tertiary);
}
.omnimux-social-device-meta-icons {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  flex-shrink: 0;
}
.omnimux-social-device-meta-icon,
.omnimux-social-device-meta-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}
.omnimux-social-device-hint-line {
  font-size: 12px;
  color: var(--dsw-alias-label-secondary);
  min-width: 0;
  display: flex;
  align-items: center;
}
.omnimux-social-device-hint-line[data-tone="warn"] {
  color: var(--dsw-alias-state-warn-label);
}
.omnimux-social-device-batch-pill {
  border-radius: 999px;
  padding: 6px 10px;
  gap: 4px;
  background: var(--dsw-alias-bg-layer-2, var(--dsw-alias-bg-base));
  border-color: var(--dsw-alias-border-l2);
}
.omnimux-social-device-info {
  flex: 1 1 auto;
  min-width: 0;
}
.omnimux-social-device-title-row {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  min-width: 0;
}
.omnimux-social-device-table-wrap {
  width: 100%;
  overflow-x: auto;
}
.omnimux-social-table-actions {
  display: inline-flex;
  align-items: center;
  justify-content: flex-end;
  gap: 4px;
}
.omnimux-social-device-drawer-body {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.omnimux-social-device-drawer-phone {
  width: 28px;
  height: 28px;
  border-radius: var(--dsw-radius-sm);
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-secondary);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}
.omnimux-social-device-drawer-summary {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
  padding: 10px 12px;
  border-radius: var(--dsw-radius-md);
  background: var(--dsw-alias-interactive-bg-hover);
}
.omnimux-social-device-drawer-panel {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.omnimux-social-device-subsection {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding-top: 10px;
  border-top: 1px solid var(--dsw-alias-border-l1);
}
.omnimux-social-device-subsection:first-child {
  padding-top: 0;
  border-top: none;
}
.omnimux-social-device-kv-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 8px;
}
.omnimux-social-device-kv-grid .omnimux-social-kv {
  flex-direction: column;
  align-items: flex-start;
  gap: 2px;
  padding: 8px 10px;
  border-radius: var(--dsw-radius-sm);
  background: var(--dsw-alias-interactive-bg-hover);
}
.omnimux-social-device-kv-grid .omnimux-social-kv-v {
  text-align: left;
  font-weight: 500;
  font-variant-numeric: tabular-nums;
}
.omnimux-social-device-bound-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.omnimux-social-device-bound-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 10px 12px;
  border-radius: var(--dsw-radius-md);
  background: var(--dsw-alias-interactive-bg-hover);
  flex-wrap: wrap;
}
.omnimux-social-device-diag-steps {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.omnimux-social-device-diag-step {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 10px 12px;
  border-radius: var(--dsw-radius-md);
  background: var(--dsw-alias-interactive-bg-hover);
}
.omnimux-social-device-remediation {
  font-size: 12px;
  color: var(--dsw-alias-label-primary);
  padding: 6px 8px;
  border-radius: var(--dsw-radius-sm);
  background: var(--dsw-alias-bg-layer-1);
}
.omnimux-social-device-event-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
  max-height: 280px;
  overflow-y: auto;
}
.omnimux-social-device-event-row {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 8px 10px;
  border-radius: var(--dsw-radius-sm);
  background: var(--dsw-alias-interactive-bg-hover);
}
.omnimux-social-device-event-msg {
  font-size: 12px;
  color: var(--dsw-alias-label-primary);
  line-height: 1.45;
  word-break: break-word;
}
.omnimux-social-device-bucket {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.omnimux-social-device-app-picker {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  max-width: 100%;
}
.omnimux-social-device-danger-zone {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 12px;
  border-radius: var(--dsw-radius-md);
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-1);
  flex-wrap: wrap;
}
/* Stage 2 Apple-style Split Devices Workbench */
.omnimux-social-device-workbench {
  flex: 1 0 auto;
  min-height: 0;
  gap: 0;
  min-width: 0;
}
.omnimux-social-device-pad-pane {
  padding: 20px;
  flex: 0 0 auto;
  min-width: 0;
}
.omnimux-social-device-pad-pane + .omnimux-social-device-pad-pane {
  padding-top: 0;
}
.omnimux-social-device-wb-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 10px 20px;
  background: var(--dsw-alias-bg-base);
  border: none;
  border-bottom: 1px solid var(--dsw-alias-border-l1);
  border-radius: 0;
  flex-shrink: 0;
  flex-wrap: wrap;
}
.omnimux-social-device-wb-left,
.omnimux-social-device-wb-right {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  flex-wrap: wrap;
}
.omnimux-social-device-wb-left {
  flex: 1 1 300px;
}
.omnimux-social-device-wb-search {
  min-width: 170px;
  flex: 0 1 240px;
}
.omnimux-social-device-cols-wrap {
  flex-shrink: 0;
}
.omnimux-social-device-wb-body {
  display: flex;
  align-items: stretch;
  flex: 1 0 auto;
  min-height: 0;
  min-width: 0;
  position: relative;
  border-radius: 0;
}
.omnimux-social-device-sidebar {
  width: 232px;
  flex-shrink: 0;
  background: var(--dsw-alias-bg-layer-1);
  border: none;
  border-right: 1px solid var(--dsw-alias-border-l1);
  border-radius: 0;
  display: flex;
  flex-direction: column;
  min-height: 0;
  transition: width 180ms ease, opacity 140ms ease;
}
.omnimux-social-device-sidebar[data-collapsed="true"] {
  width: 0;
  border-width: 0;
  overflow: hidden;
  opacity: 0;
  visibility: hidden;
  pointer-events: none;
}
.omnimux-social-device-sidebar-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding: 12px 12px 8px;
  flex-shrink: 0;
}
.omnimux-social-device-sidebar-head-left {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.omnimux-social-device-sidebar-count {
  font-size: 12px;
  color: var(--dsw-alias-label-secondary);
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}
.omnimux-social-device-sidebar-list {
  padding: 4px 10px 16px;
  display: flex;
  flex-direction: column;
  gap: 3px;
  overflow-y: auto;
  flex: 1 1 auto;
}
.omnimux-social-device-sidebar-row {
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 9px 10px;
  border-radius: 10px;
  background: transparent;
  cursor: pointer;
  transition: background-color 130ms ease;
}
.omnimux-social-device-sidebar-row:hover {
  background: var(--dsw-alias-interactive-bg-hover);
}
.omnimux-social-device-sidebar-row[data-active="true"] {
  background: var(--omnimux-social-brand-tint);
}
.omnimux-social-device-sidebar-lead {
  width: 18px;
  height: 18px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: var(--dsw-alias-label-secondary);
  flex-shrink: 0;
}
.omnimux-social-device-sidebar-lead[data-tone="warn"] {
  color: var(--dsw-alias-state-warn-primary);
}
.omnimux-social-device-sidebar-main {
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 1px;
}
.omnimux-social-device-sidebar-name {
  font-size: 13px;
  font-weight: 600;
  letter-spacing: -0.01em;
  color: var(--dsw-alias-label-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.omnimux-social-device-sidebar-meta {
  font-size: 12px;
  color: var(--dsw-alias-label-secondary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}
.omnimux-social-device-sidebar-end {
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
}
.omnimux-social-device-sidebar-warn {
  font-size: 12px;
  font-weight: 600;
  color: var(--dsw-alias-state-warn-label);
  white-space: nowrap;
}
.omnimux-social-device-sidebar-info {
  opacity: 0;
  transition: opacity 130ms ease;
}
.omnimux-social-device-sidebar-row:hover .omnimux-social-device-sidebar-info,
.omnimux-social-device-sidebar-row:focus-within .omnimux-social-device-sidebar-info,
.omnimux-social-device-sidebar-row[data-active="true"] .omnimux-social-device-sidebar-info {
  opacity: 1;
}
@media (hover: none) {
  .omnimux-social-device-sidebar-info {
    opacity: 1;
  }
}

.omnimux-social-stage .omnimux-social-circle-check {
  width: 18px;
  min-width: 18px;
  height: 18px;
  min-height: 18px;
  padding: 0;
  border-radius: 999px;
  border: 1.5px solid var(--dsw-alias-border-l4);
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-on-color);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  flex-shrink: 0;
  transition: background-color 130ms ease, border-color 130ms ease, opacity 130ms ease, width 140ms ease, margin-right 140ms ease;
}
.omnimux-social-stage .omnimux-social-circle-check[aria-checked="true"] {
  border-color: var(--dsw-alias-brand-primary);
  background: var(--dsw-alias-brand-primary);
}
.omnimux-social-circle-check svg {
  opacity: 0;
  transform: scale(0.8);
  transition: opacity 110ms ease, transform 110ms ease;
}
.omnimux-social-circle-check[aria-checked="true"] svg {
  opacity: 1;
  transform: scale(1);
}

.omnimux-social-device-wall-pane {
  flex: 1 1 auto;
  min-width: 0;
  padding: 24px 28px 40px;
  background: var(--dsw-alias-bg-base);
}
.omnimux-social-apple-wall {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 252px));
  gap: 28px 24px;
  align-items: start;
  justify-content: start;
  justify-items: stretch;
}
.omnimux-social-apple-wall[data-cols="2"] {
  grid-template-columns: repeat(2, minmax(0, 320px));
}
.omnimux-social-apple-wall[data-cols="3"] {
  grid-template-columns: repeat(3, minmax(0, 284px));
}
.omnimux-social-apple-wall[data-cols="4"] {
  grid-template-columns: repeat(4, minmax(0, 252px));
}
.omnimux-social-apple-wall[data-cols="5"] {
  grid-template-columns: repeat(5, minmax(0, 216px));
}

.omnimux-social-phone-col {
  width: 100%;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 12px;
  min-width: 0;
}
.omnimux-social-phone-caption {
  position: relative;
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-height: 26px;
  padding: 0 10px;
}
.omnimux-social-phone-caption-left {
  display: flex;
  align-items: center;
  gap: 0;
  min-width: 0;
}
.omnimux-social-stage .omnimux-social-phone-select-reveal {
  width: 0;
  min-width: 0;
  border-width: 0;
  margin-right: 0;
  overflow: hidden;
  opacity: 0;
  pointer-events: none;
}
.omnimux-social-phone-col:hover .omnimux-social-phone-select-reveal,
.omnimux-social-phone-col:focus-within .omnimux-social-phone-select-reveal,
.omnimux-social-apple-wall[data-selecting="true"] .omnimux-social-phone-select-reveal,
.omnimux-social-stage .omnimux-social-phone-select-reveal[aria-checked="true"] {
  width: 18px;
  min-width: 18px;
  border-width: 1.5px;
  margin-right: 7px;
  opacity: 1;
  pointer-events: auto;
}
@media (hover: none) {
  .omnimux-social-stage .omnimux-social-phone-select-reveal {
    width: 18px;
    min-width: 18px;
    border-width: 1.5px;
    margin-right: 7px;
    opacity: 1;
    pointer-events: auto;
  }
}
.omnimux-social-phone-caption-title {
  font-size: 14px;
  font-weight: 600;
  letter-spacing: -0.015em;
  color: var(--dsw-alias-label-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  cursor: pointer;
}
.omnimux-social-phone-caption-right {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}
.omnimux-social-phone-meta-icon {
  display: inline-flex;
  align-items: center;
  color: var(--dsw-alias-label-secondary);
}
.omnimux-social-phone-battery {
  font-size: 12px;
  color: var(--dsw-alias-label-secondary);
  font-variant-numeric: tabular-nums;
}
.omnimux-social-stage .omnimux-social-caption-attn {
  min-height: 22px;
  height: auto;
  padding: 2px 8px;
  border-radius: 999px;
  border: none;
  background: var(--dsw-alias-state-warn-tertiary);
  color: var(--dsw-alias-state-warn-label);
  font-size: 12px;
  font-weight: 600;
  white-space: nowrap;
}
.omnimux-social-stage .omnimux-social-caption-attn:hover:not(:disabled) {
  background: var(--dsw-alias-state-warn-tertiary);
  filter: brightness(1.06);
}
.omnimux-social-popover-anchor {
  position: static;
  display: inline-flex;
  align-items: center;
}
.omnimux-social-phone-col:first-child .omnimux-social-expiry-popover {
  right: auto;
  left: 0;
}
.omnimux-social-expiry-popover {
  position: absolute;
  top: calc(100% + 8px);
  right: 0;
  min-width: 248px;
  padding: 14px;
  border-radius: var(--dsw-radius-lg);
  background: var(--dsw-alias-bg-layer-2, var(--dsw-alias-bg-base));
  border: 1px solid var(--dsw-alias-border-l2);
  box-shadow: var(--dsw-elevation-prominent);
  z-index: 40;
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.omnimux-social-expiry-title {
  margin: 0;
  font-size: 13px;
  font-weight: 600;
  color: var(--dsw-alias-label-primary);
}
.omnimux-social-expiry-cmd {
  padding: 8px 10px;
  border-radius: var(--dsw-radius-sm);
  background: var(--dsw-alias-bg-base);
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 12px;
  color: var(--dsw-alias-label-primary);
  user-select: all;
}
.omnimux-social-expiry-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}

.omnimux-social-iphone-chassis {
  width: 100%;
  aspect-ratio: 9 / 19.5;
  border-radius: 36px;
  padding: 2.5px;
  background: var(--omnimux-social-iphone-rim);
  box-shadow: var(--omnimux-social-iphone-shadow);
  position: relative;
  transition: transform 180ms ease, box-shadow 180ms ease;
}
.omnimux-social-phone-col:hover .omnimux-social-iphone-chassis {
  transform: translateY(-2px);
}
.omnimux-social-phone-col[data-active="true"] .omnimux-social-iphone-chassis,
.omnimux-social-iphone-chassis[data-active="true"] {
  box-shadow:
    0 0 0 1px color-mix(in srgb, var(--dsw-alias-label-primary) 30%, transparent),
    var(--omnimux-social-iphone-shadow);
}
.omnimux-social-phone-col[data-selected="true"] .omnimux-social-iphone-chassis {
  box-shadow:
    0 0 0 2px var(--dsw-alias-brand-primary),
    var(--omnimux-social-iphone-shadow);
}
.omnimux-social-phone-col[data-device-state="offline"] .omnimux-social-iphone-chassis {
  opacity: 0.72;
}
.omnimux-social-iphone-bezel {
  width: 100%;
  height: 100%;
  border-radius: 33.5px;
  padding: 4px;
  background: var(--omnimux-social-iphone-bezel);
  display: flex;
  flex-direction: column;
  overflow: hidden;
  position: relative;
}
.omnimux-social-iphone-glass {
  width: 100%;
  height: 100%;
  border-radius: 29.5px;
  background: var(--omnimux-social-iphone-glass);
  color: var(--omnimux-social-iphone-glass-fg);
  display: flex;
  flex-direction: column;
  position: relative;
  overflow: hidden;
  cursor: pointer;
  user-select: none;
}
.omnimux-social-phone-live-img {
  width: 100%;
  height: 100%;
  object-fit: contain;
  background: var(--omnimux-social-iphone-glass);
  display: block;
}
.omnimux-social-phone-standby {
  width: 100%;
  height: 100%;
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  align-items: center;
  padding: 10px 12px;
  color: var(--omnimux-social-iphone-glass-fg);
}
.omnimux-social-phone-standby-island {
  width: 58px;
  height: 15px;
  border-radius: 999px;
  background: var(--omnimux-social-iphone-island);
  flex-shrink: 0;
}
.omnimux-social-phone-standby-body {
  flex: 1 1 auto;
  display: flex;
  align-items: center;
  justify-content: center;
}
.omnimux-social-phone-standby-home {
  width: 74px;
  height: 4px;
  border-radius: 999px;
  background: var(--omnimux-social-iphone-home);
  flex-shrink: 0;
}
.omnimux-social-phone-recovery {
  width: 100%;
  height: 100%;
  background: var(--omnimux-social-recovery-bg);
  color: var(--omnimux-social-recovery-fg);
  cursor: default;
  display: flex;
  flex-direction: column;
  justify-content: center;
  align-items: center;
  text-align: center;
  padding: 20px 14px;
  gap: 10px;
}
.omnimux-social-phone-recovery-icon {
  width: 44px;
  height: 44px;
  border-radius: 14px;
  background: var(--omnimux-social-recovery-warn-bg);
  color: var(--omnimux-social-recovery-warn-fg);
  display: inline-flex;
  align-items: center;
  justify-content: center;
}
.omnimux-social-phone-recovery-title {
  margin: 0;
  font-size: 14px;
  font-weight: 600;
  color: var(--omnimux-social-recovery-fg);
  letter-spacing: -0.01em;
}
.omnimux-social-phone-recovery-cmd {
  padding: 6px 10px;
  border-radius: var(--dsw-radius-sm);
  background: var(--omnimux-social-recovery-cmd-bg);
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 12px;
  color: var(--omnimux-social-recovery-fg);
  user-select: all;
}
.omnimux-social-phone-recovery-actions {
  display: flex;
  flex-direction: column;
  gap: 7px;
  width: 100%;
  margin-top: 4px;
  padding: 0 8px;
}
.omnimux-social-stage .omnimux-social-phone-recovery-btn {
  width: 100%;
  min-height: 32px;
  height: auto;
  border-radius: 999px;
  border: 1px solid var(--omnimux-social-recovery-border);
  background: var(--omnimux-social-recovery-cmd-bg);
  color: var(--omnimux-social-recovery-fg);
  font-size: 12px;
  font-weight: 500;
}
.omnimux-social-stage .omnimux-social-phone-recovery-btn[data-device-open-diag] {
  border-color: transparent;
  background: var(--omnimux-social-recovery-fg);
  color: var(--omnimux-social-iphone-glass);
  font-weight: 600;
}
.omnimux-social-stage .omnimux-social-phone-recovery-btn:hover:not(:disabled) {
  filter: brightness(1.06);
}
.omnimux-social-phone-dock {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 4px 8px;
  border-radius: 999px;
  background: var(--dsw-alias-bg-layer-1);
  border: 1px solid var(--dsw-alias-border-l2);
  box-shadow: var(--omnimux-social-dock-shadow);
}

.omnimux-social-apple-add-col {
  width: 100%;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 12px;
}
.omnimux-social-apple-add-spacer {
  height: 26px;
}
.omnimux-social-stage .omnimux-social-apple-add-slot {
  width: 100%;
  height: auto;
  aspect-ratio: 9 / 19.5;
  border-radius: 36px;
  border: 1px dashed var(--dsw-alias-border-l2);
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
  transition: border-color 150ms ease, background-color 150ms ease, color 150ms ease;
}
.omnimux-social-stage .omnimux-social-apple-add-slot:hover:not(:disabled),
.omnimux-social-stage .omnimux-social-apple-add-slot:focus-visible {
  border-color: var(--dsw-alias-border-l4);
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-primary);
}
.omnimux-social-apple-add-icon {
  width: 44px;
  height: 44px;
  border-radius: 999px;
  background: var(--dsw-alias-interactive-bg-hover);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  transition: background-color 150ms ease;
}
.omnimux-social-stage .omnimux-social-apple-add-slot:hover:not(:disabled) .omnimux-social-apple-add-icon,
.omnimux-social-stage .omnimux-social-apple-add-slot:focus-visible .omnimux-social-apple-add-icon {
  background: var(--dsw-alias-interactive-bg-active);
}
.omnimux-social-apple-add-label {
  font-size: 13px;
  font-weight: 500;
}

.omnimux-social-device-driver-box {
  padding: 12px 14px;
  border-radius: var(--dsw-radius-md);
  background: var(--dsw-alias-interactive-bg-hover);
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.omnimux-social-device-driver-rows {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.omnimux-social-device-cmd-wrap {
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.omnimux-social-device-cmd-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 8px 10px;
  border-radius: var(--dsw-radius-sm);
  background: var(--dsw-alias-interactive-bg-hover);
}
.omnimux-social-device-cmd-step {
  font-size: 12px;
  font-weight: 600;
  color: var(--dsw-alias-label-secondary);
  line-height: 1.4;
}
.omnimux-social-device-cmd-code {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 12px;
  color: var(--dsw-alias-label-primary);
  overflow-x: auto;
  white-space: nowrap;
  user-select: all;
}
.omnimux-social-device-doctor-pre {
  margin: 0;
  padding: 10px 12px;
  border-radius: var(--dsw-radius-sm);
  background: var(--dsw-alias-bg-base);
  border: 1px solid var(--dsw-alias-border-l1);
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 12px;
  line-height: 1.5;
  color: var(--dsw-alias-label-primary);
  white-space: pre-wrap;
  word-break: break-word;
  max-height: 220px;
  overflow-y: auto;
}
.omnimux-social-device-native-mode-label {
  display: inline-flex;
  align-items: center;
  padding: 4px 10px;
  border-radius: 999px;
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  font-weight: 500;
}

@container (max-width: 1180px) {
  .omnimux-social-apple-wall[data-cols="5"] {
    grid-template-columns: repeat(3, minmax(0, 284px));
  }
}
@container (max-width: 1020px) {
  .omnimux-social-apple-wall[data-cols="4"],
  .omnimux-social-apple-wall[data-cols="5"] {
    grid-template-columns: repeat(2, minmax(0, 284px));
  }
}
@container (max-width: 860px) {
  .omnimux-social-apple-wall[data-cols="3"],
  .omnimux-social-apple-wall[data-cols="4"],
  .omnimux-social-apple-wall[data-cols="5"] {
    grid-template-columns: repeat(2, minmax(0, 260px));
  }
  .omnimux-social-device-sidebar {
    width: 210px;
  }
  .omnimux-social-device-cols-wrap {
    display: none;
  }
}
@container (max-width: 720px) {
  .omnimux-social-device-wb-body {
    flex-direction: column;
  }
  .omnimux-social-device-sidebar {
    width: 100%;
    border-radius: 0;
    border-right: none;
    border-bottom: 1px solid var(--dsw-alias-border-l1);
    max-height: 220px;
  }
  .omnimux-social-device-sidebar[data-collapsed="true"] {
    width: 100%;
    max-height: 0;
    border-width: 0;
    visibility: hidden;
  }
  .omnimux-social-device-wall-pane {
    padding: 18px 12px 32px;
  }
  .omnimux-social-apple-wall,
  .omnimux-social-apple-wall[data-cols="2"],
  .omnimux-social-apple-wall[data-cols="3"],
  .omnimux-social-apple-wall[data-cols="4"],
  .omnimux-social-apple-wall[data-cols="5"] {
    grid-template-columns: minmax(0, 280px);
    justify-content: center;
    gap: 24px;
  }
  .omnimux-social-apple-add-spacer {
    display: none;
  }
}
@media (max-width: 820px) {
  .omnimux-social-content[data-active-tab="devices"] > .omnimux-social-banner,
  .omnimux-social-content[data-active-tab="devices"] > .omnimux-social-notice {
    margin: 12px 12px 0;
  }
  .omnimux-social-device-wb-bar {
    padding: 10px 12px;
  }
  .omnimux-social-device-pad-pane {
    padding: 12px;
  }
  .omnimux-social-device-pad-pane + .omnimux-social-device-pad-pane {
    padding-top: 0;
  }
}

@media (max-width: 520px) {
  .omnimux-social-device-grid {
    grid-template-columns: minmax(0, 1fr);
  }
}
.omnimux-social-auto-wrap {
  display: flex;
  flex-direction: column;
  gap: 16px;
  min-width: 0;
}
.omnimux-social-auto-subnav {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}
.omnimux-social-auto-subnav-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}
.omnimux-social-auto-layout {
  display: grid;
  grid-template-columns: minmax(0, 1.55fr) minmax(240px, 0.85fr);
  gap: 16px;
  align-items: start;
}
.omnimux-social-auto-script-card {
  display: flex;
  flex-direction: column;
  gap: 14px;
  padding: 18px 20px;
  border-radius: var(--dsw-radius-lg);
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-2);
  min-width: 0;
}
.omnimux-social-auto-script-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}
.omnimux-social-auto-script-title {
  margin: 0;
  font-size: 16px;
  font-weight: 600;
  line-height: 22px;
  color: var(--dsw-alias-label-primary);
  display: flex;
  align-items: center;
  gap: 8px;
}
.omnimux-social-auto-script-desc {
  margin: 0;
  font-size: 13px;
  line-height: 20px;
  color: var(--dsw-alias-label-secondary);
}
.omnimux-social-auto-meta-row {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  font-size: 12px;
  color: var(--dsw-alias-label-secondary);
}
.omnimux-social-auto-actions-row {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.omnimux-social-auto-telemetry {
  display: flex;
  flex-direction: column;
  gap: 0;
  padding: 6px 16px;
  border-radius: var(--dsw-radius-lg);
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-2);
  min-width: 0;
}
.omnimux-social-auto-telemetry-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 0;
  border-bottom: 1px solid var(--dsw-alias-border-l2);
  font-size: 13px;
}
.omnimux-social-auto-telemetry-row:last-child {
  border-bottom: none;
}
.omnimux-social-auto-telemetry-k {
  color: var(--dsw-alias-label-secondary);
}
.omnimux-social-auto-telemetry-v {
  color: var(--dsw-alias-label-primary);
  font-weight: 500;
  font-variant-numeric: tabular-nums;
}
.omnimux-social-auto-table-scroll {
  width: 100%;
  max-width: 100%;
  overflow-x: auto;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: var(--dsw-radius-lg);
  background: var(--dsw-alias-bg-layer-2);
}
.omnimux-social-auto-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 13px;
  text-align: left;
  white-space: nowrap;
}
.omnimux-social-auto-table th {
  padding: 10px 14px;
  font-size: 12px;
  font-weight: 500;
  color: var(--dsw-alias-label-secondary);
  border-bottom: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-1);
}
.omnimux-social-auto-table td {
  padding: 11px 14px;
  color: var(--dsw-alias-label-primary);
  border-bottom: 1px solid var(--dsw-alias-border-l2);
  font-variant-numeric: tabular-nums;
  vertical-align: middle;
}
.omnimux-social-auto-table tbody tr:last-child td {
  border-bottom: none;
}
.omnimux-social-auto-mono {
  font-variant-numeric: tabular-nums;
  font-size: 12px;
  color: var(--dsw-alias-label-secondary);
}
.omnimux-social-auto-row-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}
.omnimux-social-auto-code-pre {
  margin: 0;
  padding: 12px 14px;
  border-radius: var(--dsw-radius-md);
  background: var(--dsw-alias-bg-layer-1);
  border: 1px solid var(--dsw-alias-border-l2);
  color: var(--dsw-alias-label-primary);
  font-size: 12px;
  line-height: 18px;
  max-height: 360px;
  overflow: auto;
  white-space: pre-wrap;
  word-break: break-word;
}
.omnimux-social-auto-textarea {
  width: 100%;
  min-height: 84px;
  box-sizing: border-box;
  padding: 8px 10px;
  border-radius: var(--dsw-radius-md);
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-primary);
  font-size: 13px;
  line-height: 20px;
  resize: vertical;
  font-family: inherit;
}
.omnimux-social-auto-textarea:focus-visible {
  outline: 2px solid var(--dsw-alias-brand-primary);
  outline-offset: 1px;
}
.omnimux-social-auto-form-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
}
.omnimux-social-auto-acc-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.omnimux-social-auto-acc-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 9px 12px;
  border-radius: var(--dsw-radius-md);
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-1);
  cursor: pointer;
}
.omnimux-social-auto-acc-item[data-selected="true"] {
  border-color: var(--dsw-alias-brand-primary);
}
.omnimux-social-auto-acc-left {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  flex: 1;
  font-size: 13px;
  color: var(--dsw-alias-label-primary);
}
.omnimux-social-auto-acc-left > span {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.omnimux-social-auto-slider-row {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.omnimux-social-auto-slider-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 12px;
  color: var(--dsw-alias-label-secondary);
  font-variant-numeric: tabular-nums;
}
.omnimux-social-auto-slider {
  -webkit-appearance: none;
  appearance: none;
  width: 100%;
  height: 3px;
  border-radius: 999px;
  background: var(--dsw-alias-border-l2);
  cursor: pointer;
}
.omnimux-social-auto-slider::-webkit-slider-thumb {
  -webkit-appearance: none;
  appearance: none;
  width: 12px;
  height: 12px;
  border-radius: 50%;
  background: var(--dsw-alias-brand-primary);
  border: 1px solid var(--dsw-alias-bg-layer-1);
  cursor: pointer;
}
.omnimux-social-auto-slider::-moz-range-thumb {
  width: 12px;
  height: 12px;
  border-radius: 50%;
  background: var(--dsw-alias-brand-primary);
  border: 1px solid var(--dsw-alias-bg-layer-1);
  cursor: pointer;
}
.omnimux-social-auto-days {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.omnimux-social-auto-day-btn {
  min-width: 32px;
  height: 28px;
  padding: 0 8px;
  border-radius: var(--dsw-radius-sm);
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  cursor: pointer;
}
.omnimux-social-auto-day-btn[data-active="true"] {
  border-color: var(--dsw-alias-brand-primary);
  color: var(--dsw-alias-brand-primary);
  font-weight: 500;
}
.omnimux-social-auto-callout {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px 12px;
  border-radius: var(--dsw-radius-md);
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-1);
  font-size: 12px;
  line-height: 18px;
  color: var(--dsw-alias-label-primary);
}
.omnimux-social-auto-callout[data-tone="error"] {
  border-color: var(--dsw-alias-state-error-primary);
}
.omnimux-social-auto-callout[data-tone="warn"] {
  border-color: var(--dsw-alias-state-warn-primary);
}
.omnimux-social-auto-dict-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
  max-height: 260px;
  overflow-y: auto;
}
.omnimux-social-auto-dict-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 10px 12px;
  border-radius: var(--dsw-radius-md);
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-1);
}
.omnimux-social-auto-dict-meta {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
.omnimux-social-auto-dict-name {
  font-size: 13px;
  font-weight: 500;
  color: var(--dsw-alias-label-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.omnimux-social-auto-log-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
  max-height: 280px;
  overflow-y: auto;
}
.omnimux-social-auto-log-item {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 8px 10px;
  border-radius: var(--dsw-radius-sm);
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-1);
  font-size: 12px;
  line-height: 18px;
}
.omnimux-social-auto-log-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  color: var(--dsw-alias-label-secondary);
  font-variant-numeric: tabular-nums;
}
@media (max-width: 820px) {
  .omnimux-social-auto-layout {
    grid-template-columns: minmax(0, 1fr);
  }
}
@media (max-width: 560px) {
  .omnimux-social-auto-form-grid {
    grid-template-columns: minmax(0, 1fr);
  }
  .omnimux-social-auto-subnav {
    align-items: stretch;
  }
  .omnimux-social-auto-wrap button,
  .omnimux-social-auto-subnav-actions button {
    min-height: 36px;
    min-width: 36px;
  }
}
@media (max-width: 720px) {
  .omnimux-social-cover-actions {
    width: 100%;
  }
  .omnimux-social-asset-scope-divider {
    display: none;
  }
  .omnimux-social-risk-preset-grid,
  .omnimux-social-device-kv-grid {
    grid-template-columns: minmax(0, 1fr);
  }
}
@media (max-width: 700px) {
  .omnimux-social-device-grid-2,
  .omnimux-social-device-grid-3,
  .omnimux-social-runtime-provider-row {
    grid-template-columns: minmax(0, 1fr);
  }
  .omnimux-social-device-input-row {
    flex-wrap: wrap;
  }
}
@media (min-width: 561px) and (max-width: 640px) {
  .omnimux-social-screen-shell[data-zoom="large"] {
    --omnimux-screen-phone-h: min(60vh, 520px);
  }
}
@media (max-width: 560px) {
  .omnimux-social-screen-modal.omnimux-social-screen-modal,
  .omnimux-social-screen-modal.omnimux-social-screen-modal:has([data-zoom="compact"]),
  .omnimux-social-screen-modal.omnimux-social-screen-modal:has([data-zoom="large"]) {
    width: calc(100vw - 24px);
    max-height: calc(100vh - 24px);
  }
  .omnimux-social-screen-topbar {
    padding: 8px 12px;
    flex-wrap: wrap;
    align-items: flex-start;
  }
  .omnimux-social-screen-top-id {
    flex: 1 1 100%;
    padding-right: 36px;
  }
  .omnimux-social-screen-modal .omnimux-social-screen-close-btn {
    position: absolute;
    top: 8px;
    right: 10px;
  }
  .omnimux-social-screen-zoom-group {
    display: none;
  }
  .omnimux-social-screen-stage {
    padding: 14px 12px 16px;
  }
  .omnimux-social-screen-stage-row {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 10px;
  }
  .omnimux-social-screen-shell[data-zoom="compact"] .omnimux-social-device-frame,
  .omnimux-social-screen-shell[data-zoom="normal"] .omnimux-social-device-frame,
  .omnimux-social-screen-shell[data-zoom="large"] .omnimux-social-device-frame {
    height: min(46vh, 390px);
  }
  .omnimux-social-screen-rail {
    margin-left: 0;
    width: 100%;
    max-width: 344px;
    flex-direction: row;
    justify-content: space-around;
    border-radius: 16px;
    padding: 4px;
  }
  .omnimux-social-screen-modal .omnimux-social-screen-rail-btn {
    flex: 1 1 0;
    min-height: 44px;
    border-radius: 12px;
    padding: 5px 2px;
  }
  .omnimux-social-screen-popover {
    top: auto;
    bottom: calc(100% + 8px);
    right: 0;
    left: auto;
  }
}
.omnimux-social-proxy-smart-box {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px;
  border: 1px dashed var(--dsw-alias-border-l2);
  border-radius: 10px;
  background: var(--dsw-alias-bg-layer-2);
}
.omnimux-social-proxy-smart-row {
  display: flex;
  align-items: stretch;
  gap: 8px;
  flex-wrap: wrap;
}
.omnimux-social-proxy-smart-row > :first-child {
  flex: 1 1 220px;
  min-width: 0;
}
.omnimux-social-proxy-preview-summary {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.omnimux-social-proxy-preview-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
  max-height: 240px;
  overflow-y: auto;
}
.omnimux-social-proxy-preview-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
  padding: 8px 10px;
  border: 1px solid var(--dsw-alias-border-l1);
  border-radius: 8px;
  background: var(--dsw-alias-bg-layer-1);
}
.omnimux-social-proxy-preview-main {
  flex: 1 1 200px;
  min-width: 0;
  overflow-wrap: anywhere;
  font-size: 12px;
  color: var(--dsw-alias-label-primary);
}
.omnimux-social-sched-panel {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 12px;
  border: 1px solid var(--dsw-alias-border-l1);
  border-radius: 10px;
  background: var(--dsw-alias-bg-layer-2);
}
.omnimux-social-sched-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
  gap: 10px;
}
.omnimux-social-sched-preview {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.omnimux-social-sched-preview-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
  padding: 6px 10px;
  border-radius: 8px;
  border: 1px solid var(--dsw-alias-border-l1);
  background: var(--dsw-alias-bg-layer-1);
  font-size: 12px;
}
.omnimux-social-sched-banner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
  padding: 10px 12px;
  border-radius: 10px;
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-2);
  font-size: 12px;
  color: var(--dsw-alias-label-primary);
}
button.omnimux-social-evidence-thumb-btn {
  display: inline-flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 4px;
  height: auto;
  padding: 6px;
  border-radius: 8px;
  border: 1px solid var(--dsw-alias-border-l1);
  background: var(--dsw-alias-bg-layer-2);
  cursor: pointer;
}
.omnimux-social-evidence-thumb-img {
  max-width: 180px;
  max-height: 110px;
  border-radius: 6px;
  object-fit: cover;
  display: block;
}
.omnimux-social-evidence-lightbox {
  display: flex;
  justify-content: center;
}
.omnimux-social-evidence-lightbox-img {
  max-width: 100%;
  max-height: 70vh;
  border-radius: 8px;
  object-fit: contain;
}
.omnimux-social-notify-form {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.omnimux-social-notify-toggle {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  font-size: 12px;
  color: var(--dsw-alias-label-primary);
}
.omnimux-social-notify-receipts {
  display: flex;
  flex-direction: column;
  gap: 6px;
  max-height: 140px;
  overflow-y: auto;
}
.omnimux-social-notify-receipt-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
  font-size: 12px;
  padding: 6px 8px;
  border-radius: 6px;
  background: var(--dsw-alias-bg-layer-2);
}
.omnimux-social-risk-issues {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 8px 10px;
  border-radius: 8px;
  background: var(--dsw-alias-bg-layer-2);
  font-size: 12px;
  color: var(--dsw-alias-label-secondary);
}
.omnimux-social-risk-alert-card {
  border-color: var(--dsw-alias-border-l1);
}
.omnimux-social-risk-alert-card[data-has-high="true"] {
  border-color: var(--dsw-alias-state-error-primary, var(--dsw-alias-border-l1));
}
.omnimux-social-preview-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
}
.omnimux-social-preview-panel {
  background: var(--dsw-alias-bg-layer-2);
  border: 1px solid var(--dsw-alias-border-l1);
  border-radius: 10px;
  padding: 12px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.omnimux-social-field-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.omnimux-social-check-inline {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-size: 12px;
  color: var(--dsw-alias-label-secondary);
  cursor: pointer;
}
.omnimux-social-check-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
  max-height: 180px;
  overflow-y: auto;
}
@media (max-width: 720px) {
  .omnimux-social-preview-grid {
    grid-template-columns: 1fr;
  }
}
/* P0 4-space shell, pulse bar, env drawer, content calendar, and live safe-zone preview */
.omnimux-social-header {
  flex-wrap: wrap;
  row-gap: 8px;
  position: relative;
  container: omnimux-social-header / inline-size;
}
.omnimux-social-header > * {
  max-inline-size: 100%;
}
.omnimux-social-header h1 {
  white-space: normal;
  overflow-wrap: anywhere;
}
.omnimux-social-header:has(.omnimux-social-activity-popover),
.omnimux-social-header:has(.omnimux-social-ws-popover) {
  /* The task panel and workspace settings popover must remain above the sticky tabs. */
  z-index: 21;
}
.omnimux-social-header-actions {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.omnimux-social-accounts-space {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-width: 0;
}
.omnimux-social-accounts-subnav {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}
.omnimux-social-pulse-bar {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  padding: 6px 16px;
  border-bottom: 1px solid var(--dsw-alias-border-l1);
  background: var(--dsw-alias-bg-layer-1);
}
.omnimux-social-pulse-label {
  font-size: 12px;
  font-weight: 500;
  color: var(--dsw-alias-label-tertiary);
  white-space: nowrap;
}
.omnimux-social-pulse-chip.omnimux-social-pulse-chip {
  height: 26px;
  padding: 0 10px;
  gap: 6px;
  border-radius: 999px;
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-primary);
  font-size: 12px;
  font-weight: 500;
}
.omnimux-social-pulse-chip.omnimux-social-pulse-chip:hover {
  border-color: var(--dsw-alias-border-l3);
  background: var(--dsw-alias-interactive-bg-hover-solid);
}
.omnimux-social-env-drawer {
  background: var(--dsw-alias-bg-layer-2);
}
.omnimux-social-env-drawer-body {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-width: 0;
}
.omnimux-social-cal-wrap {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-width: 0;
}
.omnimux-social-cal-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}
.omnimux-social-cal-nav {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.omnimux-social-cal-period {
  font-size: 14px;
  font-weight: 600;
  color: var(--dsw-alias-label-primary);
  padding: 0 4px;
  white-space: nowrap;
}
.omnimux-social-cal-legend {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--dsw-alias-label-secondary);
  white-space: nowrap;
}
.omnimux-social-cal-frame {
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 12px;
  background: var(--dsw-alias-bg-base);
  overflow: hidden;
  min-width: 0;
}
.omnimux-social-cal-week-grid {
  display: grid;
  grid-template-columns: 104px repeat(7, minmax(0, 1fr));
  min-width: 0;
}
.omnimux-social-cal-corner {
  padding: 10px 8px;
  border-right: 1px solid var(--dsw-alias-border-l1);
  border-bottom: 1px solid var(--dsw-alias-border-l1);
  background: var(--dsw-alias-bg-layer-1);
  font-size: 12px;
  font-weight: 500;
  color: var(--dsw-alias-label-tertiary);
}
.omnimux-social-cal-col-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 4px;
  padding: 9px 10px;
  border-right: 1px solid var(--dsw-alias-border-l1);
  border-bottom: 1px solid var(--dsw-alias-border-l1);
  background: var(--dsw-alias-bg-layer-1);
  font-size: 12px;
  font-weight: 500;
  color: var(--dsw-alias-label-secondary);
  min-width: 0;
}
.omnimux-social-cal-col-head:last-child {
  border-right: none;
}
.omnimux-social-cal-col-head[data-today="true"] {
  color: var(--dsw-alias-state-business-primary);
  background: color-mix(in srgb, var(--dsw-alias-state-business-primary) 10%, var(--dsw-alias-bg-layer-1));
  box-shadow: inset 0 -2px 0 var(--dsw-alias-state-business-primary);
}
.omnimux-social-cal-band-row {
  display: contents;
}
.omnimux-social-cal-band-label {
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: 2px;
  padding: 10px 8px;
  border-right: 1px solid var(--dsw-alias-border-l1);
  border-bottom: 1px solid var(--dsw-alias-border-l1);
  background: var(--dsw-alias-bg-layer-1);
  font-size: 12px;
  color: var(--dsw-alias-label-secondary);
  white-space: nowrap;
}
.omnimux-social-cal-cell {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-height: 98px;
  padding: 8px;
  border-right: 1px solid var(--dsw-alias-border-l1);
  border-bottom: 1px solid var(--dsw-alias-border-l1);
  background: var(--dsw-alias-bg-base);
  transition: background-color 140ms ease, box-shadow 140ms ease;
  min-width: 0;
}
.omnimux-social-cal-cell[data-heat-level="1"] {
  background: color-mix(in srgb, var(--dsw-alias-state-business-primary) 8%, var(--dsw-alias-bg-base));
}
.omnimux-social-cal-cell[data-heat-level="2"] {
  background: color-mix(in srgb, var(--dsw-alias-state-business-primary) 16%, var(--dsw-alias-bg-base));
}
.omnimux-social-cal-cell[data-heat-level="3"] {
  background: color-mix(in srgb, var(--dsw-alias-state-business-primary) 26%, var(--dsw-alias-bg-base));
}
.omnimux-social-cal-cell[data-drop-hover="true"] {
  box-shadow: inset 0 0 0 2px var(--dsw-alias-state-business-primary);
  background: color-mix(in srgb, var(--dsw-alias-state-business-primary) 18%, var(--dsw-alias-bg-base));
}
.omnimux-social-cal-pill {
  display: flex;
  flex-direction: column;
  gap: 3px;
  padding: 7px 8px;
  border-radius: 8px;
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-primary);
  cursor: pointer;
  min-width: 0;
  transition: border-color 140ms ease, background-color 140ms ease;
}
.omnimux-social-cal-pill:hover {
  border-color: var(--dsw-alias-border-l3);
  background: var(--dsw-alias-interactive-bg-hover-solid);
}
.omnimux-social-cal-pill:focus-visible {
  outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-brand-primary));
  outline-offset: 1px;
}
.omnimux-social-cal-pill[draggable="true"] {
  cursor: grab;
}
.omnimux-social-cal-pill[draggable="true"]:active {
  cursor: grabbing;
}
.omnimux-social-cal-pill-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}
.omnimux-social-cal-pill-time {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 12px;
  font-weight: 500;
  color: var(--dsw-alias-label-secondary);
}
.omnimux-social-cal-pill-title {
  font-size: 12px;
  font-weight: 500;
  line-height: 1.35;
  color: var(--dsw-alias-label-primary);
  overflow: hidden;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  word-break: break-word;
}
.omnimux-social-cal-pill-acc {
  font-size: 12px;
  color: var(--dsw-alias-label-tertiary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.omnimux-social-cal-add-btn.omnimux-social-cal-add-btn {
  align-self: flex-start;
  margin-top: auto;
  height: 24px;
  padding: 0 7px;
  gap: 4px;
  font-size: 12px;
  color: var(--dsw-alias-label-tertiary);
}
.omnimux-social-cal-add-btn.omnimux-social-cal-add-btn:hover {
  color: var(--dsw-alias-label-primary);
}
.omnimux-social-cal-month-grid {
  display: grid;
  grid-template-columns: repeat(7, minmax(0, 1fr));
  min-width: 0;
}
.omnimux-social-cal-month-cell {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-height: 108px;
  padding: 8px;
  border-right: 1px solid var(--dsw-alias-border-l1);
  border-bottom: 1px solid var(--dsw-alias-border-l1);
  background: var(--dsw-alias-bg-base);
  min-width: 0;
}
.omnimux-social-cal-month-head {
  justify-content: center;
}
.omnimux-social-cal-month-cell[data-muted="true"] {
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-tertiary);
}
.omnimux-social-cal-month-num {
  font-size: 12px;
  font-weight: 600;
  color: var(--dsw-alias-label-secondary);
}
.omnimux-social-cal-month-num[data-today="true"] {
  color: var(--dsw-alias-state-business-primary);
  font-weight: 700;
}
.omnimux-social-cal-month-pill {
  display: flex;
  align-items: center;
  gap: 5px;
  padding: 3px 6px;
  border-radius: 6px;
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-2);
  font-size: 12px;
  color: var(--dsw-alias-label-primary);
  cursor: pointer;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}
.omnimux-social-cal-agenda {
  display: none;
  flex-direction: column;
  gap: 10px;
  padding: 10px;
}
.omnimux-social-cal-agenda-day {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding-bottom: 10px;
  border-bottom: 1px solid var(--dsw-alias-border-l1);
}
.omnimux-social-cal-agenda-day:last-child {
  border-bottom: none;
  padding-bottom: 0;
}
.omnimux-social-cal-agenda-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 13px;
  font-weight: 600;
  color: var(--dsw-alias-label-primary);
}
.omnimux-social-cal-agenda-head[data-today="true"] {
  color: var(--dsw-alias-state-business-primary);
}
.omnimux-social-rail-group-chips {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.omnimux-social-rail-group-chip.omnimux-social-rail-group-chip {
  height: 24px;
  padding: 0 8px;
  border-radius: 999px;
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
}
.omnimux-social-rail-group-chip.omnimux-social-rail-group-chip:hover {
  border-color: var(--dsw-alias-border-l3);
  color: var(--dsw-alias-label-primary);
}
.omnimux-social-rail-group-chip.omnimux-social-rail-group-chip[data-active="true"] {
  background: var(--dsw-alias-interactive-bg-active);
  border-color: var(--dsw-alias-border-l3);
  color: var(--dsw-alias-label-primary);
  font-weight: 600;
}
.omnimux-social-sched-rec {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.omnimux-social-sched-rec-chips {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.omnimux-social-preview-plat-strip {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-wrap: wrap;
}
.omnimux-social-preview-plat-btn.omnimux-social-preview-plat-btn {
  height: 24px;
  padding: 0 8px;
  border-radius: 6px;
  font-size: 12px;
  color: var(--dsw-alias-label-secondary);
  border: 1px solid transparent;
}
.omnimux-social-preview-plat-btn.omnimux-social-preview-plat-btn[data-active="true"] {
  background: var(--dsw-alias-interactive-bg-active);
  border-color: var(--dsw-alias-border-l3);
  color: var(--dsw-alias-label-primary);
  font-weight: 600;
}
.omnimux-social-phone-frame {
  position: relative;
  width: 100%;
  max-width: 268px;
  margin: 0 auto;
  aspect-ratio: 9 / 16;
  border-radius: 22px;
  border: 1px solid var(--dsw-alias-border-l3);
  background: var(--dsw-alias-bg-presentation-stage);
  overflow: hidden;
  display: flex;
  flex-direction: column;
}
.omnimux-social-phone-frame[data-layout="xhs"],
.omnimux-social-phone-frame[data-layout="feed"] {
  background: var(--dsw-alias-bg-base);
}
.omnimux-social-preview-phone-stage {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--dsw-alias-bg-presentation-stage);
}
.omnimux-social-preview-phone-media {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}
.omnimux-social-preview-phone-empty {
  width: 100%;
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 20px;
  text-align: center;
  font-size: 12px;
  color: var(--dsw-alias-label-tertiary);
  background: var(--dsw-alias-bg-layer-1);
}
.omnimux-social-phone-right-rail {
  position: absolute;
  right: 10px;
  bottom: 92px;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 14px;
  color: var(--dsw-alias-label-on-color);
  pointer-events: none;
}
.omnimux-social-phone-rail-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 30px;
  height: 30px;
  border-radius: 999px;
  background: var(--dsw-alias-bg-mask-2);
}
.omnimux-social-phone-bottom-meta {
  position: absolute;
  left: 0;
  right: 54px;
  bottom: 0;
  padding: 36px 12px 16px;
  display: flex;
  flex-direction: column;
  gap: 4px;
  background: linear-gradient(180deg, transparent 0%, var(--dsw-alias-bg-mask-photo) 100%);
  color: var(--dsw-alias-label-on-color);
  pointer-events: none;
}
.omnimux-social-phone-handle {
  font-size: 12px;
  font-weight: 600;
}
.omnimux-social-phone-title {
  font-size: 12px;
  font-weight: 600;
  line-height: 1.3;
}
.omnimux-social-phone-title[data-over="true"],
.omnimux-social-phone-xhs-title[data-over="true"] {
  color: var(--dsw-alias-state-error-primary);
}
.omnimux-social-phone-copy {
  font-size: 12px;
  line-height: 1.35;
  overflow: hidden;
  display: -webkit-box;
  -webkit-line-clamp: 3;
  -webkit-box-orient: vertical;
  word-break: break-word;
}
.omnimux-social-phone-tags {
  font-size: 12px;
  font-weight: 500;
  opacity: 0.92;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}
.omnimux-social-phone-xhs-media {
  position: relative;
  flex: 1 1 62%;
  min-height: 0;
  background: var(--dsw-alias-bg-layer-1);
  overflow: hidden;
}
.omnimux-social-phone-xhs-body {
  flex: 0 0 auto;
  padding: 10px 12px 12px;
  display: flex;
  flex-direction: column;
  gap: 5px;
  border-top: 1px solid var(--dsw-alias-border-l1);
}
.omnimux-social-phone-xhs-title {
  font-size: 13px;
  font-weight: 600;
  line-height: 1.35;
  color: var(--dsw-alias-label-primary);
}
.omnimux-social-phone-xhs-copy {
  font-size: 12px;
  line-height: 1.4;
  color: var(--dsw-alias-label-secondary);
  overflow: hidden;
  display: -webkit-box;
  -webkit-line-clamp: 3;
  -webkit-box-orient: vertical;
}
.omnimux-social-phone-xhs-tags {
  font-size: 12px;
  color: var(--dsw-alias-brand-text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.omnimux-social-phone-xhs-foot {
  display: flex;
  align-items: center;
  gap: 6px;
  padding-top: 4px;
  font-size: 12px;
  color: var(--dsw-alias-label-tertiary);
}
.omnimux-social-phone-feed {
  padding: 14px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  height: 100%;
  overflow: hidden;
}
.omnimux-social-phone-feed-head {
  display: flex;
  align-items: center;
  gap: 8px;
}
.omnimux-social-phone-feed-meta {
  display: flex;
  flex-direction: column;
  min-width: 0;
}
.omnimux-social-phone-feed-name {
  font-size: 12px;
  font-weight: 600;
  color: var(--dsw-alias-label-primary);
}
.omnimux-social-phone-feed-copy {
  font-size: 12px;
  line-height: 1.45;
  color: var(--dsw-alias-label-primary);
  overflow: hidden;
  display: -webkit-box;
  -webkit-line-clamp: 5;
  -webkit-box-orient: vertical;
  word-break: break-word;
}
.omnimux-social-phone-feed-media {
  flex: 1 1 auto;
  min-height: 120px;
  border-radius: 10px;
  overflow: hidden;
  border: 1px solid var(--dsw-alias-border-l1);
}
.omnimux-social-safezone-overlay {
  position: absolute;
  inset: 0;
  pointer-events: none;
}
.omnimux-social-sz-band {
  position: absolute;
  border: 1px dashed var(--dsw-alias-state-error-primary);
  background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 16%, transparent);
  display: flex;
  padding: 5px;
}
.omnimux-social-sz-top {
  top: 0;
  left: 0;
  right: 0;
  height: 11%;
  align-items: flex-start;
  justify-content: flex-start;
}
.omnimux-social-sz-right {
  top: 26%;
  right: 0;
  width: 21%;
  height: 44%;
  align-items: flex-start;
  justify-content: flex-end;
}
.omnimux-social-sz-bottom {
  bottom: 0;
  left: 0;
  right: 0;
  height: 22%;
  align-items: flex-start;
  justify-content: flex-end;
}
.omnimux-social-sz-bottom-xhs {
  bottom: 0;
  left: 0;
  right: 0;
  height: 16%;
  align-items: flex-end;
  justify-content: flex-end;
}
.omnimux-social-sz-label {
  font-size: 12px;
  font-weight: 600;
  line-height: 1.2;
  padding: 2px 6px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 90%, transparent);
  color: var(--dsw-alias-label-on-color);
  white-space: nowrap;
}
@media (max-width: 920px) {
  .omnimux-social-cal-week-grid,
  .omnimux-social-cal-month-grid {
    display: none;
  }
  .omnimux-social-cal-agenda {
    display: flex;
  }
}
.omnimux-social-ws-anchor {
  position: relative;
  display: inline-flex;
}
.omnimux-social-ws-popover {
  position: absolute;
  top: calc(100% + 6px);
  right: 0;
  z-index: 40;
  display: flex;
  flex-direction: column;
  gap: 10px;
  width: 280px;
  padding: 12px 14px;
  border-radius: var(--dsw-radius-lg);
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-2);
  box-shadow: var(--dsw-elevation-panel);
}
.omnimux-social-ws-popover-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--dsw-alias-label-primary);
}
.omnimux-social-ws-row {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
}
.omnimux-social-ws-copy {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
.omnimux-social-official-onboarding {
  max-width: 560px;
  margin: 36px auto;
  padding: 28px 32px;
  border-radius: var(--dsw-radius-lg);
  border: 1px solid var(--dsw-alias-border-l1);
  background: var(--dsw-alias-card-fill);
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
  gap: 14px;
}
.omnimux-social-official-onboarding-title {
  margin: 0;
  font-size: 18px;
  font-weight: 600;
  color: var(--dsw-alias-label-primary);
}
.omnimux-social-official-cap-row {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: 8px;
}
.omnimux-social-official-attribution {
  font-size: 12px;
  color: var(--dsw-alias-label-tertiary);
}
.omnimux-social-pub-form[data-official-mode="true"] {
  gap: 10px;
  padding: 12px 16px;
}
.omnimux-social-pub-form[data-official-mode="true"] .omnimux-social-pub-context-bar {
  padding-bottom: 6px;
}
.omnimux-social-pub-form[data-official-mode="true"] .omnimux-social-dropzone {
  padding: 8px 10px;
}
.omnimux-social-pub-form[data-official-mode="true"] .omnimux-social-media-thumb[data-media-kind="video"] {
  width: 96px;
  height: 104px;
}
.omnimux-social-pub-form[data-official-mode="true"] .omnimux-social-media-thumb[data-media-kind="video"] .omnimux-social-media-thumb-stage {
  height: 104px;
}
.omnimux-social-pub-form[data-official-mode="true"] .omnimux-social-media-thumb[data-media-kind="image"] {
  width: 136px;
}
.omnimux-social-pub-form[data-official-mode="true"] .omnimux-social-media-thumb[data-media-kind="image"] .omnimux-social-media-thumb-stage {
  height: 76px;
}
.omnimux-social-pub-form[data-official-mode="true"] .omnimux-social-media-thumb-sub {
  flex-wrap: wrap;
  gap: 4px;
}
.omnimux-social-pub-form[data-official-mode="true"] .omnimux-social-textarea {
  min-height: 54px;
  padding: 8px 10px;
}
.omnimux-social-tt-panel {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding-top: 8px;
  border-top: 1px solid var(--dsw-alias-border-l1);
}
.omnimux-social-tt-grid-2 {
  display: grid;
  grid-template-columns: minmax(220px, 260px) minmax(0, 1fr);
  gap: 14px;
  align-items: start;
}
@media (max-width: 760px) {
  .omnimux-social-tt-grid-2 {
    grid-template-columns: 1fr;
  }
}
.omnimux-social-tt-creator-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 8px 12px;
  border-radius: var(--dsw-radius-md);
  border: 1px solid var(--dsw-alias-border-l1);
  background: var(--dsw-alias-bg-layer-2);
}
.omnimux-social-tt-creator-id {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  min-width: 0;
}
.omnimux-social-tt-creator-name {
  font-size: 13px;
  font-weight: 600;
  color: var(--dsw-alias-label-primary);
}
.omnimux-social-tt-select-wrap {
  position: relative;
  display: inline-flex;
  width: 100%;
  max-width: 280px;
}
.omnimux-social-tt-select-trigger {
  display: inline-flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  width: 100%;
  max-width: 280px;
  min-height: 34px;
  padding: 6px 12px;
  border-radius: var(--dsw-radius-sm);
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-primary);
  font-size: 13px;
  cursor: pointer;
}
.omnimux-social-tt-select-trigger[data-empty="true"] {
  color: var(--dsw-alias-label-secondary);
}
.omnimux-social-tt-select-trigger:disabled {
  opacity: 0.6;
  cursor: not-allowed;
}
.omnimux-social-tt-select-menu {
  position: absolute;
  top: calc(100% + 4px);
  left: 0;
  z-index: 40;
  display: flex;
  flex-direction: column;
  gap: 2px;
  width: 100%;
  min-width: 240px;
  padding: 6px;
  border-radius: var(--dsw-radius-md);
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-2);
  box-shadow: var(--dsw-elevation-panel);
}
.omnimux-social-tt-option-tip-wrap {
  width: 100%;
}
.omnimux-social-tt-select-option {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  width: 100%;
  padding: 7px 10px;
  border: none;
  border-radius: var(--dsw-radius-sm);
  background: transparent;
  color: var(--dsw-alias-label-primary);
  font-size: 13px;
  text-align: left;
  cursor: pointer;
}
.omnimux-social-tt-select-option:hover:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-hover-solid);
}
.omnimux-social-tt-select-option[data-selected="true"] {
  background: var(--dsw-alias-bg-layer-3);
  font-weight: 500;
}
.omnimux-social-tt-select-option:disabled,
.omnimux-social-tt-select-option[data-disabled="true"] {
  color: var(--dsw-alias-label-tertiary);
  cursor: not-allowed;
}
.omnimux-social-tt-check-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 12px;
}
.omnimux-social-tt-check {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 4px 2px;
  border: none;
  background: transparent;
  color: var(--dsw-alias-label-primary);
  font-size: 13px;
  cursor: pointer;
}
.omnimux-social-tt-check:disabled {
  color: var(--dsw-alias-label-tertiary);
  cursor: not-allowed;
}
.omnimux-social-tt-check-box {
  width: 15px;
  height: 15px;
  border-radius: 4px;
  border: 1px solid var(--dsw-alias-border-l3);
  background: var(--dsw-alias-bg-layer-1);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: var(--dsw-alias-label-on-color);
  flex-shrink: 0;
}
.omnimux-social-tt-check[data-checked="true"] .omnimux-social-tt-check-box {
  border-color: var(--dsw-alias-brand-primary);
  background: var(--dsw-alias-brand-primary);
}
.omnimux-social-tt-switch-line {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
}
.omnimux-social-tt-switch-copy {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
.omnimux-social-tt-disclosure-box {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px 12px;
  border-radius: var(--dsw-radius-md);
  border: 1px solid var(--dsw-alias-border-l1);
  background: var(--dsw-alias-bg-layer-2);
}
.omnimux-social-tt-consent {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 4px;
}
.omnimux-social-tt-link {
  color: var(--dsw-alias-brand-primary);
  text-decoration: underline;
  font-size: 12px;
}
.omnimux-social-tt-stepper {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px 12px;
  border-radius: var(--dsw-radius-md);
  border: 1px solid var(--dsw-alias-border-l1);
  background: var(--dsw-alias-bg-layer-2);
}
.omnimux-social-tt-steps {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 6px;
}
.omnimux-social-tt-step {
  display: flex;
  align-items: center;
  gap: 5px;
  font-size: 12px;
  color: var(--dsw-alias-label-tertiary);
}
.omnimux-social-tt-step[data-state="active"] {
  color: var(--dsw-alias-label-primary);
  font-weight: 600;
}
.omnimux-social-tt-step[data-state="done"] {
  color: var(--dsw-alias-state-success-primary);
}
.omnimux-social-tt-step-dot {
  width: 18px;
  height: 18px;
  border-radius: 999px;
  border: 1px solid currentColor;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 12px;
  flex-shrink: 0;
}
.omnimux-social-preview-playable-video {
  position: relative;
  z-index: 2;
  background: var(--dsw-static-neutral-1000);
}
.omnimux-social-phone-frame[data-playable-video="true"] .omnimux-social-phone-bottom-meta {
  bottom: 52px;
  pointer-events: none;
  z-index: 3;
}
.omnimux-social-phone-frame[data-playable-video="true"] .omnimux-social-phone-right-rail {
  bottom: 64px;
  pointer-events: none;
  z-index: 3;
}
.omnimux-social-cover-pick-btn {
  margin-top: 2px;
}
@media (prefers-reduced-motion: reduce) {
  .omnimux-social-stage *,
  .omnimux-social-stage *::before,
  .omnimux-social-stage *::after,
  .omnimux-social-acc-drawer *,
  .omnimux-social-screen-modal *,
  .omnimux-social-screen-modal *::before,
  .omnimux-social-screen-modal *::after {
    animation-duration: 0.01ms !important;
    animation-iteration-count: 1 !important;
    transition-duration: 0.01ms !important;
    scroll-behavior: auto !important;
  }
}
`

export function injectSocialStyles() {
  if (typeof document === 'undefined') return
  let styleEl = document.getElementById(STYLES_ID)
  if (!styleEl) {
    styleEl = document.createElement('style')
    styleEl.id = STYLES_ID
    styleEl.textContent = STYLES
    document.head.appendChild(styleEl)
  } else if (styleEl.textContent !== STYLES) {
    styleEl.textContent = STYLES
  }
}
