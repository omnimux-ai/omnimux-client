export const DOCK_STYLES = `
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
.omx-attachment-dock {
  box-sizing: border-box;
  width: 100%;
  padding: 6px 12px 2px 12px;
  margin: 0;
}
.omx-video-token-action-row {
  display: flex !important;
  flex-direction: row !important;
  align-items: center !important;
  gap: 8px !important;
  padding: 2px 0 6px 0 !important;
  box-sizing: border-box !important;
}
.omx-btn-insert-link {
  display: inline-flex !important;
  flex-direction: row !important;
  align-items: center !important;
  justify-content: center !important;
  gap: 6px !important;
  height: 28px !important;
  box-sizing: border-box !important;
  padding: 0 12px !important;
  border-radius: 9999px !important;
  border: 1px dashed var(--dsw-alias-border-l3) !important;
  background: transparent !important;
  color: var(--dsw-alias-label-secondary) !important;
  font: inherit !important;
  font-size: 12px !important;
  font-weight: 500 !important;
  white-space: nowrap !important;
  cursor: pointer !important;
  transition: background-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)), border-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)), color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)), transform var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)) !important;
  user-select: none !important;
  flex-shrink: 0 !important;
}
.omx-btn-insert-link span {
  white-space: nowrap !important;
  display: inline-block !important;
}
.omx-btn-insert-link:hover {
  border-color: var(--dsw-alias-brand-primary) !important;
  color: var(--dsw-alias-brand-text) !important;
  background: color-mix(in srgb, var(--dsw-alias-brand-primary) 12%, transparent) !important;
  transform: translateY(-0.5px) !important;
}
/* 官方原生引用胶囊（nativeVideoChip 插入的 source=link 节点）的暗色微光皮肤。
   快捷方式的链接胶囊不走这里：它有自己的节点结构与样式表
   （composer-quick-shortcuts/styles.js 的 .omx-link-chip），因此不再列在此选择器组里，
   避免同一形态两处同义样式。 */
[data-composer-chip="link"] {
  display: inline-flex !important;
  vertical-align: middle !important;
  box-sizing: border-box !important;
  margin: 0 2px !important;
  padding: 0 6px !important;
}
[data-composer-chip="link"] > span {
  display: inline-flex !important;
  align-items: center !important;
  gap: 4px !important;
  background: color-mix(in srgb, var(--dsw-alias-brand-primary) 12%, transparent) !important;
  border: 1px solid color-mix(in srgb, var(--dsw-alias-brand-primary) 35%, transparent) !important;
  color: var(--dsw-alias-brand-text) !important;
  border-radius: 6px !important;
  padding: 2px 8px !important;
  transition: background-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)), border-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)), color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)) !important;
}
[data-composer-chip="link"] > span:hover {
  background: color-mix(in srgb, var(--dsw-alias-brand-primary) 20%, transparent) !important;
  border-color: var(--dsw-alias-brand-primary) !important;
  color: var(--dsw-alias-brand-text) !important;
}
[data-composer-chip="link"] > span::before {
  content: "" !important;
  display: inline-block !important;
  width: 13px !important;
  height: 13px !important;
  flex-shrink: 0 !important;
  background-color: var(--dsw-alias-brand-primary) !important;
  -webkit-mask: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='currentColor' stroke-width='2.2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71'/%3E%3Cpath d='M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71'/%3E%3C/svg%3E") no-repeat center / contain !important;
  mask: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='currentColor' stroke-width='2.2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71'/%3E%3Cpath d='M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71'/%3E%3C/svg%3E") no-repeat center / contain !important;
}
[data-composer-chip="link"] > span:hover::before {
  background-color: var(--dsw-alias-brand-text) !important;
}
[data-composer-chip="link"] svg {
  display: none !important;
}
[data-composer-input="true"] ::selection,
[data-composer-card] [contenteditable="true"] ::selection {
  background-color: color-mix(in srgb, var(--dsw-alias-brand-primary) 28%, transparent) !important;
  color: var(--dsw-alias-label-primary) !important;
}
::highlight(omx-prompt-slot) {
  background-color: color-mix(in srgb, var(--dsw-alias-brand-primary) 16%, transparent) !important;
  color: inherit !important;
  text-decoration: none !important;
}
.omx-prompt-slots-dock {
  display: flex !important;
  flex-direction: row !important;
  align-items: center !important;
  flex-wrap: wrap !important;
  gap: 8px !important;
  padding: 4px 16px 6px 16px !important;
  box-sizing: border-box !important;
}
.omx-prompt-slot-chip {
  display: inline-flex !important;
  flex-direction: row !important;
  align-items: center !important;
  justify-content: center !important;
  gap: 6px !important;
  height: 28px !important;
  box-sizing: border-box !important;
  padding: 0 12px !important;
  border-radius: 9999px !important;
  border: 1px dashed var(--dsw-alias-border-l3) !important;
  background: transparent !important;
  color: var(--dsw-alias-label-secondary) !important;
  font: inherit !important;
  font-size: 12px !important;
  font-weight: 500 !important;
  white-space: nowrap !important;
  cursor: pointer !important;
  transition: background-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)), border-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)), color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)), transform var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)) !important;
  user-select: none !important;
  flex-shrink: 0 !important;
}
/* 悬浮高亮只给可点态：禁用胶囊（链接已在输入框内）不该在悬停时变亮上浮。 */
.omx-prompt-slot-chip:not(.is-disabled):hover {
  border-color: var(--dsw-alias-border-selected) !important;
  color: var(--dsw-alias-label-primary) !important;
  background: var(--dsw-alias-interactive-bg-hover) !important;
  transform: translateY(-0.5px) !important;
}
.omx-prompt-slot-chip.is-active {
  border-style: solid !important;
  border-color: var(--dsw-alias-brand-primary) !important;
  color: var(--dsw-alias-label-primary) !important;
  background: var(--dsw-alias-interactive-bg-active) !important;
}
.omx-prompt-slot-chip.has-value {
  border-style: solid !important;
  border-color: var(--dsw-alias-border-l3) !important;
  background: var(--dsw-alias-bg-layer-2) !important;
  color: var(--dsw-alias-label-primary) !important;
}
.omx-prompt-slot-check {
  display: inline-flex !important;
  align-items: center !important;
  color: var(--dsw-alias-state-success-primary) !important;
  opacity: 0.9 !important;
}
/* 链接已在输入框内时卡槽不可点：降透明度 + 虚线边框，两态一眼可辨 */
.omx-prompt-slot-chip.is-disabled {
  opacity: 0.45 !important;
  cursor: default !important;
  border-style: dashed !important;
}
.omx-prompt-slot-chip svg {
  flex-shrink: 0 !important;
  color: currentColor !important;
  opacity: 0.8 !important;
}
.omx-prompt-slot-chip:not(.is-disabled):hover svg,
.omx-prompt-slot-chip.is-active svg {
  opacity: 1 !important;
}
.omx-prompt-slot-chip-text {
  white-space: nowrap !important;
  max-width: 220px !important;
  overflow: hidden !important;
  text-overflow: ellipsis !important;
}
.omx-attachment-tray {
  box-sizing: border-box;
  display: flex;
  flex-direction: row;
  align-items: center;
  flex-wrap: nowrap;
  gap: 8px;
  max-width: 100%;
  overflow-x: auto;
  overflow-y: hidden;
  scrollbar-width: none;
  padding: 6px 0 2px 0;
}
.omx-attachment-tray::-webkit-scrollbar {
  display: none;
}
.omx-att-card {
  position: relative;
  box-sizing: border-box;
  flex-shrink: 0;
  display: flex;
  align-items: center;
  background: var(--dsw-alias-bg-layer-1);
  border: 1px solid var(--dsw-alias-border-l2);
  user-select: none;
  cursor: default;
  transition: border-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)), background-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)), box-shadow var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
}
.omx-att-card:hover {
  background: var(--dsw-alias-bg-layer-2);
  border-color: var(--dsw-alias-border-l3);
  z-index: 2;
}
.omx-att-card--highlight {
  animation: omx-att-pulse 0.6s ease-in-out;
}
@keyframes omx-att-pulse {
  0% { transform: scale(1); border-color: var(--dsw-alias-state-business-primary); }
  50% { transform: scale(1.04); border-color: var(--dsw-alias-state-business-primary); }
  100% { transform: scale(1); border-color: var(--dsw-alias-border-l2); }
}
.omx-att-card--media {
  width: 44px;
  height: 44px;
  border-radius: 8px;
  padding: 0;
  justify-content: center;
  cursor: zoom-in;
}
.omx-att-card__media-frame {
  position: absolute;
  inset: 0;
  overflow: hidden;
  border-radius: 8px;
}
.omx-att-card__media-thumb {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
  pointer-events: none;
}
.omx-att-card__media-placeholder {
  width: 100%;
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-tertiary);
}
.omx-att-card__play-icon {
  position: absolute;
  top: 50%;
  left: 50%;
  transform: translate(-50%, -50%);
  width: 16px;
  height: 16px;
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--dsw-alias-bg-mask-1);
  backdrop-filter: blur(2px);
  border-radius: 50%;
  color: var(--dsw-static-neutral-00);
  pointer-events: none;
}
.omx-att-card__duration-badge {
  position: absolute;
  bottom: 2px;
  right: 2px;
  background: var(--dsw-alias-bg-mask-1);
  backdrop-filter: blur(4px);
  color: var(--dsw-static-neutral-00);
  font-size: 9px;
  font-weight: 500;
  line-height: 11px;
  padding: 0 3px;
  border-radius: 4px;
  pointer-events: none;
}
.omx-att-card--file {
  height: 40px;
  min-width: 110px;
  max-width: 165px;
  border-radius: 8px;
  padding: 4px 8px;
  gap: 6px;
}
.omx-att-card--folder {
  height: 44px;
  min-width: 140px;
  max-width: 210px;
  border-radius: 10px;
  padding: 5px 10px 5px 6px;
  gap: 8px;
  background: var(--dsw-alias-bg-layer-2);
}
.omx-att-card__file-icon--folder {
  width: 30px;
  height: 30px;
  border-radius: 7px;
  background: var(--dsw-alias-bg-module-platform);
  border: 1px solid var(--dsw-alias-border-l1);
}
.omx-att-card--folder .omx-att-card__file-title {
  max-width: 144px;
  font-size: 13px;
  line-height: 16px;
}
.omx-att-card__file-ext--folder {
  font-size: 11px;
  font-weight: 400;
  line-height: 14px;
  letter-spacing: 0;
  text-transform: none;
}
.omx-att-card--clickable {
  cursor: pointer;
}
.omx-att-card--media.omx-att-card--clickable {
  cursor: zoom-in;
}
.omx-att-card--clickable:focus-visible {
  outline: 2px solid var(--dsw-alias-state-business-primary);
  outline-offset: 2px;
}
.omx-att-card__file-icon {
  flex-shrink: 0;
  width: 20px;
  height: 20px;
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--dsw-alias-label-secondary);
}
.omx-att-card__file-info {
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: 1px;
}
.omx-att-card__file-title {
  font-size: 12px;
  font-weight: 500;
  line-height: 15px;
  color: var(--dsw-alias-label-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 100px;
}
.omx-att-card__file-ext {
  font-size: 9px;
  font-weight: 600;
  line-height: 11px;
  color: var(--dsw-alias-label-tertiary);
  letter-spacing: 0.5px;
  text-transform: uppercase;
}
.omx-att-card__spinner {
  animation: omx-att-spin 0.9s linear infinite;
  color: var(--dsw-alias-state-business-primary, currentColor);
}
@keyframes omx-att-spin {
  from { transform: rotate(0deg); }
  to { transform: rotate(360deg); }
}
.omx-att-card--uploading .omx-att-card__file-ext {
  text-transform: none;
}
.omx-att-card--failed .omx-att-card__file-ext {
  text-transform: none;
  color: var(--dsw-alias-state-error-primary, var(--dsw-alias-label-tertiary));
}
.omx-att-card__retry-btn {
  flex-shrink: 0;
  border: 1px solid var(--dsw-alias-border-l2, currentColor);
  border-radius: 9999px;
  background: transparent;
  color: var(--dsw-alias-label-secondary, inherit);
  font: inherit;
  font-size: 9px;
  line-height: 11px;
  padding: 1px 6px;
  cursor: pointer;
}
.omx-att-card__retry-btn:disabled {
  opacity: 0.5;
  cursor: default;
}
.omx-att-card__remove-btn {
  position: absolute;
  top: -4px;
  right: -4px;
  width: 16px;
  height: 16px;
  border-radius: 50%;
  font-size: 9px;
  background: var(--dsw-alias-bg-layer-2);
  border: 1px solid var(--dsw-alias-border-l2);
  color: var(--dsw-alias-label-secondary);
  display: flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  padding: 0;
  opacity: 0;
  transform: scale(0.8);
  transition: opacity var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)), transform var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)), background-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)), color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
  z-index: 6;
}
.omx-att-card__remove-btn--media {
  background: var(--dsw-alias-bg-mask-1);
  border-color: transparent;
  color: var(--dsw-static-neutral-00);
  backdrop-filter: blur(2px);
  box-shadow: var(--dsw-shadow-lv1);
}
.omx-att-card:hover .omx-att-card__remove-btn,
.omx-att-card__remove-btn:focus-visible {
  opacity: 1;
  transform: scale(1);
}
.omx-att-card__remove-btn:hover {
  background: var(--dsw-alias-state-error-primary);
  border-color: var(--dsw-alias-state-error-primary);
  color: var(--dsw-static-neutral-00);
}
@media (pointer: coarse) {
  .omx-att-card__remove-btn {
    opacity: 1;
    transform: scale(1);
  }
}
.omx-clip-context-chip {
  padding: 0;
}
.omx-clip-context-chip.is-pinned {
  border-color: var(--dsw-alias-state-warn-label);
}
.omx-clip-context-chip.is-open {
  background: var(--dsw-alias-bg-layer-2);
  border-color: var(--dsw-alias-border-l3);
}
.omx-clip-context-trigger {
  appearance: none;
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  height: 100%;
  min-width: 0;
  padding: 3px 8px;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: pointer;
}
.omx-clip-context-trigger:focus-visible {
  outline: 2px solid var(--dsw-alias-brand-primary);
  outline-offset: 1px;
}
.omx-clip-context-chip .omx-clip-context-icon {
  color: var(--dsw-alias-brand-primary);
}
.omx-clip-context-chip.is-pinned .omx-clip-context-icon {
  color: var(--dsw-alias-state-warn-label);
}
.omx-clip-context-chip .omx-clip-context-info {
  min-width: 0;
}
.omx-clip-context-chip .omx-clip-context-title {
  max-width: 100%;
}
.omx-clip-context-chip .omx-clip-context-sub {
  font-size: 10px;
  font-weight: 400;
  line-height: 13px;
  letter-spacing: 0;
  text-transform: none;
  color: var(--dsw-alias-label-secondary);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.omx-clip-context-chip.is-pinned .omx-clip-context-sub {
  color: var(--dsw-alias-state-warn-label);
}
.omx-clip-context-popover {
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 12px;
  overflow-y: auto;
  border-radius: 12px;
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-primary);
  box-shadow: var(--dsw-shadow-lv3);
  font-family: inherit;
}
.omx-clip-context-popover-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px;
}
.omx-clip-context-popover-heading {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.omx-clip-context-popover-title {
  font-size: 13px;
  font-weight: 600;
  line-height: 18px;
  color: var(--dsw-alias-label-primary);
  overflow-wrap: anywhere;
}
.omx-clip-context-popover-mode {
  font-size: 12px;
  line-height: 16px;
  color: var(--dsw-alias-label-tertiary);
}
.omx-clip-context-popover button.omx-clip-context-pin:not(:disabled) {
  appearance: none;
  flex-shrink: 0;
  height: auto;
  min-height: 26px;
  padding: 2px 10px;
  border-radius: 6px;
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 12px;
  font-weight: 500;
  line-height: 18px;
  cursor: pointer;
  white-space: nowrap;
  transition: background-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)), border-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)), color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
}
.omx-clip-context-popover button.omx-clip-context-pin:hover:not(:disabled):not([aria-disabled="true"]) {
  background: var(--dsw-alias-interactive-bg-hover);
  border-color: var(--dsw-alias-border-l3);
}
.omx-clip-context-popover button.omx-clip-context-pin[aria-pressed="true"],
.omx-clip-context-popover button.omx-clip-context-pin[aria-pressed="true"]:hover:not(:disabled):not([aria-disabled="true"]) {
  background: var(--dsw-alias-state-warn-tertiary);
  border-color: var(--dsw-alias-state-warn-label);
  color: var(--dsw-alias-state-warn-label);
}
.omx-clip-context-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  line-height: 18px;
  color: var(--dsw-alias-label-secondary);
  font-variant-numeric: tabular-nums;
}
.omx-clip-context-popover button.omx-clip-context-pill:not(:disabled) {
  appearance: none;
  display: inline-flex;
  align-items: center;
  height: auto;
  min-height: 24px;
  padding: 2px 8px;
  border-radius: 6px;
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 12px;
  line-height: 16px;
  font-variant-numeric: tabular-nums;
  cursor: pointer;
  max-width: 100%;
  white-space: normal;
  overflow-wrap: anywhere;
  text-align: left;
  transition: background-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)), border-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
}
.omx-clip-context-popover button.omx-clip-context-pill:hover:not(:disabled):not([aria-disabled="true"]) {
  background: var(--dsw-alias-interactive-bg-hover);
  border-color: var(--dsw-alias-border-l3);
}
.omx-clip-context-pill-text {
  color: var(--dsw-alias-label-secondary);
  font-variant-numeric: tabular-nums;
}
.omx-product-slot-menu {
  box-sizing: border-box;
  background: var(--dsw-alias-bg-layer-2);
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 12px;
  box-shadow: var(--dsw-shadow-lv3);
  overflow: hidden;
  font-family: inherit;
  animation: omx-slot-menu-in var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)) forwards;
}
@keyframes omx-slot-menu-in {
  from { opacity: 0; transform: scale(0.96) translateY(-4px); }
  to { opacity: 1; transform: scale(1) translateY(0); }
}
.omx-product-slot-menu__header {
  padding: 10px 14px 6px;
  font-size: 12px;
  font-weight: 600;
  color: var(--dsw-alias-label-tertiary);
}
.omx-product-slot-menu__quick-list {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 2px 6px;
  max-height: 220px;
  overflow-y: auto;
}
.omx-product-slot-menu__product-item {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 6px 8px;
  border-radius: 8px;
  border: none;
  background: transparent;
  cursor: pointer;
  width: 100%;
  text-align: left;
  transition: background-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
  user-select: none;
}
.omx-product-slot-menu__product-item:hover {
  background: var(--dsw-alias-interactive-bg-hover);
}
.omx-product-slot-menu__thumb {
  width: 32px;
  height: 32px;
  border-radius: 6px;
  background: var(--dsw-alias-bg-layer-3);
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
  flex-shrink: 0;
  color: var(--dsw-alias-label-tertiary);
}
.omx-product-slot-menu__thumb-img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}
.omx-product-slot-menu__info {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.omx-product-slot-menu__title {
  font-size: 13px;
  font-weight: 500;
  color: var(--dsw-alias-label-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.omx-product-slot-menu__meta {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--dsw-alias-label-tertiary);
}
.omx-product-slot-menu__badge-recent {
  font-size: 12px;
  line-height: 16px;
  padding: 0;
  color: var(--dsw-alias-brand-text);
  font-weight: 500;
}
.omx-product-slot-menu__price {
  font-weight: 600;
  color: var(--dsw-alias-label-secondary);
}
.omx-product-slot-menu__cat {
  max-width: 80px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.omx-product-slot-menu__empty-hint {
  padding: 12px 14px;
  font-size: 12px;
  color: var(--dsw-alias-label-tertiary);
  text-align: center;
}
.omx-product-slot-menu__loading {
  padding: 14px;
  font-size: 12px;
  color: var(--dsw-alias-label-tertiary);
  text-align: center;
}
.omx-product-slot-menu__divider {
  height: 1px;
  background: var(--dsw-alias-border-l3);
  margin: 4px 0;
}
.omx-product-slot-menu__actions {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 4px 6px 6px;
}
.omx-product-slot-menu__action-btn {
  display: flex;
  align-items: center;
  gap: 10px;
  height: 32px;
  padding: 0 10px;
  border-radius: 8px;
  border: none;
  background: transparent;
  cursor: pointer;
  width: 100%;
  text-align: left;
  transition: background-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
  user-select: none;
}
.omx-product-slot-menu__action-btn:hover {
  background: var(--dsw-alias-interactive-bg-hover);
}
.omx-product-slot-menu__action-icon {
  width: 20px;
  height: 20px;
  border-radius: 6px;
  background: var(--dsw-alias-bg-layer-3);
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  color: var(--dsw-alias-label-secondary);
}
.omx-product-slot-menu__action-text {
  font-size: 13px;
  font-weight: 500;
  color: var(--dsw-alias-label-primary);
}
@keyframes omx-att-opacity-pulse {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.42; }
}
@media (prefers-reduced-motion: reduce) {
  .omx-att-card--highlight,
  .omx-product-slot-menu {
    animation: none;
  }
  .omx-att-card__spinner {
    animation: omx-att-opacity-pulse 1.6s ease-in-out infinite;
  }
  .omx-btn-insert-link,
  [data-composer-chip="link"] > span,
  .omx-prompt-slot-chip,
  .omx-att-card,
  .omx-att-card__remove-btn,
  .omx-clip-context-popover button.omx-clip-context-pin:not(:disabled),
  .omx-clip-context-popover button.omx-clip-context-pill:not(:disabled),
  .omx-product-slot-menu__product-item,
  .omx-product-slot-menu__action-btn {
    transition: none !important;
  }
  .omx-btn-insert-link:hover,
  .omx-prompt-slot-chip:not(.is-disabled):hover {
    transform: none !important;
  }
}
`;
