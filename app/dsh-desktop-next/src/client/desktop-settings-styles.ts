/** Desktop settings section styles, installed independently of presentation mode. */
import { DESKTOP_PACKAGE_NAME } from '../product-identity.ts'

const STYLE_ID = 'dsh-desktop-settings-styles'

const CSS = `
.dshDesktopSettings {
  display: flex;
  flex-direction: column;
  gap: 24px;
  width: min(100%, 880px);
  padding: 2px 0 36px;
  color: var(--dsw-alias-label-primary);
}
.dshDesktopSettingsHeader h2,
.dshDesktopSettingsGroup h3 {
  margin: 0;
  font-weight: 600;
}
.dshDesktopSettingsHeader h2 { font-size: 22px; line-height: 1.35; }
.dshDesktopSettingsGroup h3 { font-size: 16px; line-height: 1.4; }
.dshDesktopSettingsHeader p,
.dshDesktopSettingsGroupIntro,
.dshDesktopSettingsHint {
  margin: 6px 0 0;
  color: var(--dsw-alias-label-secondary);
  font-size: 13px;
  line-height: 1.6;
}
.dshDesktopSettingsGroup {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding-top: 16px;
  border-top: 0.5px solid var(--dsw-alias-border-l2);
}
/* The official SegmentedTabs at the Plugins page's width rules; a label that cannot fit ends in an ellipsis. */
.dshDesktopSettingsTabs {
  align-self: flex-start;
  box-sizing: border-box;
  width: fit-content;
  min-width: 240px;
  max-width: 100%;
}
.dshDesktopSettingsTabs [role="tab"] { min-width: 0; }
.dshDesktopSettingsTabLabel {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.dshDesktopSettingsTabPanel {
  display: flex;
  flex-direction: column;
  gap: 24px;
  min-width: 0;
}
.dshDesktopSettingsTabPanel[hidden] { display: none; }
.dshDesktopSettingsTabPanel > .dshDesktopSettingsGroup:first-child {
  padding-top: 0;
  border-top: 0;
}
.dshDesktopSettingsList { display: grid; gap: 8px; }
.dshDesktopSettingsChoice {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  min-width: 0;
  padding: 13px 14px;
  border: 1px solid var(--dsw-alias-border-l1);
  border-radius: 10px;
  background: var(--dsw-alias-bg-layer-1);
  box-sizing: border-box;
  width: 100%;
  color: inherit;
  cursor: default;
  text-align: left;
  font: inherit;
}
.dshDesktopSettingsToggleRow,
.dshDesktopSettingsMaterialField,
.dshDesktopSettingsUpdateRow {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 24px;
  min-width: 0;
  padding: 16px 0;
  border: 0;
  border-bottom: 0.5px solid var(--dsw-alias-border-l2);
  border-radius: 0;
  background: transparent;
}
.dshDesktopSettingsGroup > :is(.dshDesktopSettingsToggleRow, .dshDesktopSettingsMaterialField, .dshDesktopSettingsUpdateRow):first-child,
.dshDesktopSettingsGroup > .dshDesktopSettingsExpandableGroup:first-child > .dshDesktopSettingsToggleRow:first-child {
  padding-top: 0;
}
.dshDesktopSettingsGroup > :is(.dshDesktopSettingsToggleRow, .dshDesktopSettingsMaterialField, .dshDesktopSettingsUpdateRow):has(+ .dshDesktopSettingsHint:last-child),
.dshDesktopSettingsGroup > .dshDesktopSettingsExpandableGroup:has(+ .dshDesktopSettingsHint:last-child) > .dshDesktopSettingsToggleRow:last-child,
.dshDesktopSettingsGroup > .dshDesktopSettingsExpandableGroup:has(+ .dshDesktopSettingsHint:last-child) > .dshDesktopSettingsExpandedRows:last-child > :last-child {
  border-bottom: 0;
  padding-bottom: 0;
}
.dshDesktopSettingsGroup > :is(.dshDesktopSettingsToggleRow, .dshDesktopSettingsMaterialField, .dshDesktopSettingsUpdateRow):last-child,
.dshDesktopSettingsGroup > .dshDesktopSettingsExpandableGroup:last-child > .dshDesktopSettingsToggleRow:last-child,
.dshDesktopSettingsGroup > .dshDesktopSettingsExpandableGroup:last-child > .dshDesktopSettingsExpandedRows:last-child > :last-child {
  border-bottom: 0;
  padding-bottom: 0;
  margin-bottom: -8px;
}
.dshDesktopSettingsChoice[data-actionable="true"] { cursor: pointer; }
.dshDesktopSettingsChoice[data-actionable="true"]:hover { background: var(--dsw-alias-interactive-bg-hover); }
.dshDesktopSettingsChoice:focus-visible {
  outline: 2px solid var(--dsw-alias-brand-primary);
  outline-offset: 2px;
}
.dshDesktopSettingsChoice[data-selected="true"] {
  border-color: var(--dsw-alias-brand-primary);
  box-shadow: 0 0 0 1px var(--dsw-alias-brand-primary);
}
.dshDesktopSettingsChoice[aria-disabled="true"]:not([data-selected="true"]) { opacity: .58; }
/* Inside Desktop settings, choice cards such as the Profiles use the official settings card material
   (docs/ui-radius.md#settings-cards). A selected card takes the platform fill and the selected border,
   as the default Agent preset does. */
.dshDesktopSettings .dshDesktopSettingsChoice {
  padding: 14px 16px;
  border: 0.5px solid var(--dsw-alias-settings-card-stroke);
  border-radius: var(--dsw-radius-xl);
  background: var(--dsw-alias-settings-card-fill);
  transition: border-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)), background-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)), transform var(--omnimux-motion-dur-press, 90ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
}
.dshDesktopSettings .dshDesktopSettingsChoice[data-actionable="true"]:active:not([aria-disabled="true"]),
.dshDesktopSettings .dshDesktopSettingsChoice[role="radio"]:active:not([aria-disabled="true"]) {
  transform: scale(var(--omnimux-motion-press-scale-subtle, 0.985));
}
.dshDesktopSettings .dshDesktopSettingsChoice[data-selected="true"] {
  border-color: var(--dsw-alias-border-selected);
  box-shadow: none;
  background: var(--dsw-alias-bg-module-platform);
}
.dshDesktopSettings .dshDesktopSettingsChoice:focus-visible {
  outline: var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
  outline-offset: -2px;
}
.dshDesktopSettingsChoiceCopy { display: block; flex: 1; min-width: 0; }
.dshDesktopSettingsToggleCopy {
  display: flex;
  flex-direction: column;
  gap: 4px;
  flex: 1;
  min-width: 0;
}
.dshDesktopSettingsToggleLabel {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  min-width: 0;
  color: var(--dsw-alias-label-primary);
  font-size: 14px;
  line-height: 22px;
}
.dshDesktopSettingsToggleDescription {
  margin: 0;
  color: var(--dsw-alias-label-tertiary);
  font-size: 12px;
  line-height: 18px;
  font-weight: 400;
}
.dshDesktopSettingsChoiceAside { flex: 0 0 auto; margin-left: 12px; }
.dshDesktopSettingsDeleteConfirm { display: flex; align-items: flex-end; flex-direction: column; gap: 8px; max-width: 320px; }
.dshDesktopSettingsDeleteWarning { color: var(--dsw-alias-state-warning-primary); font-size: 12px; line-height: 1.4; text-align: right; }
.dshDesktopSettingsDeleteActions { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 6px; }
.dshDesktopSettingsChoiceTitle {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  font-size: 14px;
  font-weight: 500;
}
.dshDesktopSettingsChoiceBody {
  display: block;
  margin-top: 3px;
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  line-height: 1.5;
}
.dshDesktopSettingsChoiceLink {
  color: var(--dsw-alias-brand-primary);
  text-decoration: underline;
  text-decoration-thickness: 1px;
  text-underline-offset: 2px;
}
.dshDesktopSettingsChoiceLink:hover { text-decoration-thickness: 2px; }
.dshDesktopSettingsChoiceTitle .dshDesktopSettingsChoiceLink {
  text-decoration: none;
}
.dshDesktopSettingsChoiceTitle .dshDesktopSettingsChoiceLink:hover {
  opacity: .82;
}
.dshDesktopSettingsBadge {
  display: inline-flex;
  align-items: center;
  min-height: 20px;
  padding: 1px 8px;
  border-radius: 999px;
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-secondary);
  font-size: 11px;
  font-weight: 400;
}
.dshDesktopSettingsForm {
  display: flex;
  align-items: flex-end;
  gap: 10px;
}
.dshDesktopSettingsField {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
}
.dshDesktopSettingsField > span { width: 100%; }
.dshDesktopSettingsInput {
  width: 100%;
  min-height: 36px;
  box-sizing: border-box;
  padding: 7px 11px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 8px;
  outline: none;
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 13px;
  transition: border-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)), box-shadow var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
}
.dshDesktopSettingsInput:focus-visible {
  border-color: var(--dsw-alias-brand-primary);
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--dsw-alias-brand-primary) 20%, transparent);
}
.dshDesktopSettingsButton,
button.dshDesktopSettingsButton {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: 0 0 auto;
  box-sizing: border-box;
  width: fit-content;
  height: 36px;
  min-width: 90px;
  max-width: 280px;
  padding: 0 14px;
  border: none;
  border-radius: var(--dsw-radius-md, 8px);
  background: var(--dsw-alias-bg-module-platform);
  color: var(--dsw-alias-label-primary);
  cursor: pointer;
  font: inherit;
  font-size: 14px;
  font-weight: 400;
  line-height: 22px;
  white-space: nowrap;
  transition: background-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)), border-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)), color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)), box-shadow var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)), transform var(--omnimux-motion-dur-press, 90ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
}
.dshDesktopSettingsGroup > .dshDesktopSettingsButton {
  align-self: flex-start;
  justify-self: start;
}
.dshDesktopSettingsToolActions {
  display: flex;
  align-items: center;
  justify-content: flex-start;
  gap: 8px;
  flex-wrap: nowrap;
}
.dshDesktopSettingsToolActions .dshDesktopSettingsButton {
  min-width: 0;
  padding: 0 12px;
}
.dshDesktopSettingsDataPath {
  overflow-wrap: anywhere;
  color: var(--dsw-alias-label-secondary);
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 12px;
  line-height: 18px;
  user-select: text;
}
.dshDesktopSettingsRowActions {
  display: flex;
  flex: 0 0 auto;
  gap: 8px;
}
.dshDesktopSettingsRowActions .dshDesktopSettingsButton {
  min-width: 0;
  padding: 0 12px;
}
.dshDesktopSettingsButton:hover:not(:disabled),
button.dshDesktopSettingsButton:hover:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-hover);
}
.dshDesktopSettingsButton:active:not(:disabled),
button.dshDesktopSettingsButton:active:not(:disabled) {
  transform: scale(var(--omnimux-motion-press-scale, 0.96));
}
a.dshDesktopSettingsButton,
a.dshDesktopSettingsButton:hover {
  color: var(--dsw-alias-label-primary);
  text-decoration: none;
}
.dshDesktopSettingsButtonSecondary,
button.dshDesktopSettingsButtonSecondary {
  color: var(--dsw-alias-label-primary);
}
.dshDesktopSettingsButtonDanger,
button.dshDesktopSettingsButtonDanger {
  color: var(--dsw-alias-state-error-primary);
}
.dshDesktopSettingsButtonPrimary,
button.dshDesktopSettingsButtonPrimary {
  background: var(--dsw-alias-brand-primary);
  color: var(--dsw-alias-label-primary-foreground);
  font-weight: 500;
}
.dshDesktopSettingsButtonPrimary:hover:not(:disabled),
button.dshDesktopSettingsButtonPrimary:hover:not(:disabled) {
  background: color-mix(in srgb, var(--dsw-alias-brand-primary) 88%, var(--dsw-alias-label-primary));
}
.dshUpdateHeader {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}
.dshUpdateIdentity {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  min-width: 0;
}
.dshUpdateVersion {
  color: var(--dsw-alias-label-secondary);
  font-size: 13px;
  font-variant-numeric: tabular-nums;
}
.dshUpdateNotesLink {
  display: inline-flex;
  align-items: center;
  min-height: 36px;
  padding: 0 10px;
  border-radius: var(--dsw-radius-sm, 8px);
  color: var(--dsw-alias-label-secondary);
  font-size: 13px;
  font-weight: 500;
  text-decoration: underline;
  text-decoration-color: var(--dsw-alias-border-l2);
  text-underline-offset: 4px;
  white-space: nowrap;
  transition: background-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)), color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)), transform var(--omnimux-motion-dur-press, 90ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
}
.dshUpdateNotesLink:hover {
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-primary);
  text-decoration: none;
}
.dshUpdateNotesLink:active {
  transform: scale(var(--omnimux-motion-press-scale, 0.96));
}
.dshUpdateNotesLink:focus-visible {
  outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
  outline-offset: 2px;
}
.dshUpdateBadgeBrand {
  background: var(--dsw-alias-state-business-tertiary);
  color: var(--dsw-alias-state-business-primary);
  font-weight: 500;
}
.dshUpdateBadgeWarn {
  background: var(--dsw-alias-state-warn-tertiary);
  color: var(--dsw-alias-state-warn-label);
  font-weight: 500;
}
.dshUpdateCard {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 16px;
  border: 0.5px solid var(--dsw-alias-settings-card-stroke);
  border-radius: var(--dsw-radius-xl, 20px);
  background: var(--dsw-alias-settings-card-fill);
  transition: border-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
}
.dshUpdateCard[data-tone="error"] {
  border-color: color-mix(in srgb, var(--dsw-alias-state-error-primary) 35%, var(--dsw-alias-settings-card-stroke));
}
.dshUpdateCard[data-tone="success"] {
  border-color: color-mix(in srgb, var(--dsw-alias-state-success-primary) 35%, var(--dsw-alias-settings-card-stroke));
}
.dshUpdateCardTop {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
}
.dshUpdateCardSummary {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
  flex: 1;
}
.dshUpdateIdentityRow {
  display: flex;
  align-items: center;
  gap: 12px;
  min-width: 0;
}
.dshUpdateAppIcon {
  width: 32px;
  height: 32px;
  flex: none;
  border-radius: var(--dsw-radius-sm, 8px);
  background: var(--dsw-alias-brand-primary);
  color: var(--dsw-alias-label-primary-foreground);
  display: grid;
  place-items: center;
}
.dshUpdateIdentityCopy {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
  flex: 1;
}
.dshUpdateHeadlineRow {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  flex-wrap: nowrap;
  min-width: 0;
}
.dshUpdateHeadlineRow .dshUpdateSpinner {
  margin-top: 3px;
}
.dshUpdateHeadlineRow .dshDesktopSettingsBadge {
  flex: none;
}
.dshUpdateStatusDot {
  width: 8px;
  height: 8px;
  margin-top: 7px;
  border-radius: 999px;
  corner-shape: round;
  flex: none;
  background: var(--dsw-alias-state-business-primary);
}
.dshUpdateStatusDot[data-tone="success"] { background: var(--dsw-alias-state-success-primary); }
.dshUpdateStatusDot[data-tone="error"] { background: var(--dsw-alias-state-error-primary); }
.dshUpdateStatusDot[data-tone="neutral"] { background: var(--dsw-alias-label-tertiary); }
.dshUpdateToneIcon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  color: var(--dsw-alias-label-secondary);
}
.dshUpdateToneIcon[data-tone="success"] { color: var(--dsw-alias-state-success-primary); }
.dshUpdateToneIcon[data-tone="error"] { color: var(--dsw-alias-state-error-primary); }
.dshUpdateSpinner {
  width: 14px;
  height: 14px;
  flex: none;
  color: var(--dsw-alias-state-business-primary);
  animation: dshUpdateSpin 900ms linear infinite;
}
.dshUpdateSubmeta {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.dshUpdateTransition {
  display: inline-flex;
  align-items: center;
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}
.dshUpdateCardAction {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: 0 0 auto;
}
.dshUpdateIconButton {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  padding: 0;
  border: 0;
  border-radius: 9999px;
  corner-shape: round;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  cursor: pointer;
  transition: background-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)), color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
}
.dshUpdateIconButton:hover:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-primary);
}
.dshUpdateIconButton:disabled { opacity: .45; cursor: default; }
.dshUpdateStatusText {
  margin: 0;
  min-width: 0;
  flex: 0 1 auto;
  font-size: 14px;
  font-weight: 500;
  line-height: 1.5;
  color: var(--dsw-alias-label-primary);
}
.dshUpdateStatusText[data-tone="error"] { color: var(--dsw-alias-state-error-primary); }
.dshUpdateMeta {
  color: var(--dsw-alias-label-tertiary);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}
.dshUpdateProgress {
  appearance: none;
  width: 100%;
  height: 6px;
  border: 0;
  border-radius: 999px;
  background: var(--dsw-alias-bg-module-platform);
  overflow: hidden;
  accent-color: var(--dsw-alias-brand-primary);
}
.dshUpdateProgress::-webkit-progress-bar {
  border-radius: 999px;
  background: var(--dsw-alias-bg-module-platform);
}
.dshUpdateProgress::-webkit-progress-value {
  border-radius: 999px;
  background: var(--dsw-alias-brand-primary);
  transition: width var(--omnimux-motion-dur-base, 200ms) var(--omnimux-motion-ease-spatial, cubic-bezier(0.32, 0.72, 0, 1));
}
.dshUpdateNotes {
  margin: 0;
  padding: 12px 0 0;
  border-top: 0.5px solid var(--dsw-alias-border-l2);
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 8px;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font-size: 13px;
  line-height: 1.65;
}
.dshUpdateNotes li {
  position: relative;
  padding-left: 14px;
}
.dshUpdateNotes li::before {
  content: '';
  position: absolute;
  left: 0;
  top: 9px;
  width: 5px;
  height: 5px;
  border-radius: 999px;
  background: var(--dsw-alias-label-tertiary);
}
.dshUpdateNoteTitle {
  color: var(--dsw-alias-label-primary);
  font-weight: 500;
}
.dshUpdateCardFooter {
  padding-top: 10px;
  border-top: 0.5px solid var(--dsw-alias-border-l2);
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.dshUpdateCardFooter .dshDesktopSettingsHint {
  margin-top: 0;
}
.dshUpdateErrorBlock {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.dshUpdateErrorToggle,
.dshUpdateInlineLink {
  align-self: flex-start;
  display: inline-flex;
  align-items: center;
  min-height: 28px;
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font: inherit;
  font-size: 12px;
  cursor: pointer;
  text-decoration: underline;
  text-decoration-color: var(--dsw-alias-border-l2);
  text-underline-offset: 3px;
}
.dshUpdateErrorToggle:hover,
.dshUpdateInlineLink:hover {
  color: var(--dsw-alias-label-primary);
}
.dshUpdateSelfStart { align-self: flex-start; }
.dshUpdateFullWidth,
button.dshDesktopSettingsButton.dshUpdateFullWidth {
  width: 100%;
  max-width: none;
}
.dshUpdateDetailsBox {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 8px 10px;
  border-radius: var(--dsw-radius-sm, 8px);
  background: var(--dsw-alias-bg-module-platform);
}
.dshUpdateErrorDetail {
  margin: 0;
  flex: 1;
  min-width: 0;
  color: var(--dsw-alias-label-secondary);
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 12px;
  line-height: 1.5;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.dshUpdateCopyBtn {
  flex: none;
  height: 26px;
  padding: 0 8px;
  border: 0.5px solid var(--dsw-alias-border-l2);
  border-radius: var(--dsw-radius-sm, 8px);
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 12px;
  cursor: pointer;
}
.dshUpdateCopyBtn:hover { background: var(--dsw-alias-interactive-bg-hover); }
.dshUpdateSettingsRow {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 20px;
  padding: 12px 0;
  border-top: 0.5px solid var(--dsw-alias-border-l2);
}
.dshUpdateRowCopy {
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
  flex: 1;
}
.dshUpdateRowLabel {
  color: var(--dsw-alias-label-primary);
  font-size: 14px;
  font-weight: 500;
  line-height: 20px;
}
.dshUpdateRowDesc {
  margin: 0;
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  line-height: 18px;
}
.dshUpdateSegmented {
  display: inline-flex;
  align-items: center;
  flex: none;
  gap: 2px;
  padding: 3px;
  border-radius: 9999px;
  corner-shape: round;
  background: var(--dsw-alias-bg-module-platform);
}
.dshUpdateSegmented button {
  height: 28px;
  padding: 0 12px;
  border: 0;
  border-radius: 9999px;
  corner-shape: round;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font: inherit;
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  white-space: nowrap;
  transition: background-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)), color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
}
.dshUpdateSegmented button[aria-checked="true"] {
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-primary);
  box-shadow: var(--dsw-elevation-stroke);
}
.dshUpdateSegmented button:disabled { opacity: .45; cursor: default; }
.dshUpdateErrorToggle:focus-visible,
.dshUpdateInlineLink:focus-visible,
.dshUpdateIconButton:focus-visible,
.dshUpdateCopyBtn:focus-visible,
.dshUpdateSegmented button:focus-visible,
.dshUpdatePillTrigger:focus-visible,
.dshUpdatePillAction:focus-visible,
.dshUpdatePopoverTitleBtn:focus-visible,
.dshUpdatePopoverLink:focus-visible,
.dshUpdateFloatClose:focus-visible,
.dshUpdatePill:focus-visible,
.dshUpdateNoticeDismiss:focus-visible {
  outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
  outline-offset: 2px;
}
.dshUpdatePill {
  display: inline-flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  box-sizing: border-box;
  width: 100%;
  min-height: 32px;
  padding: 4px 6px 4px 8px;
  border: 0.5px solid var(--dsw-alias-border-l2);
  border-radius: var(--dsw-radius-md, 10px);
  background: var(--dsw-alias-bg-module-platform);
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 12px;
  font-weight: 500;
  transition: background-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)), border-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)), transform var(--omnimux-motion-dur-press, 90ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
}
.dshUpdatePill[data-phase="failed"] {
  background: var(--dsw-alias-interactive-bg-hover-danger);
  border-color: transparent;
  color: var(--dsw-alias-state-error-primary);
}
.dshUpdatePillTrigger {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex: 1;
  min-width: 0;
  padding: 2px 0;
  border: 0;
  background: transparent;
  color: inherit;
  font: inherit;
  font-weight: 500;
  cursor: pointer;
  text-align: left;
}
.dshUpdatePillText {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.dshUpdatePillAction {
  flex: none;
  height: 22px;
  padding: 0 8px;
  border: 0.5px solid var(--dsw-alias-border-l2);
  border-radius: 9999px;
  corner-shape: round;
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 11px;
  font-weight: 500;
  cursor: pointer;
  white-space: nowrap;
}
.dshUpdatePill[data-phase="failed"] .dshUpdatePillAction {
  color: var(--dsw-alias-state-error-primary);
}
.dshUpdatePillAction:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover); }
.dshUpdatePillAction:disabled { opacity: .45; cursor: default; }
.dshUpdatePill[data-compact="true"],
body [class*="collapsed"] .dshUpdatePill {
  width: 32px;
  min-width: 32px;
  height: 32px;
  padding: 0;
  justify-content: center;
  cursor: pointer;
}
.dshUpdatePill[data-compact="true"] .dshUpdatePillText,
.dshUpdatePill[data-compact="true"] .dshUpdatePillAction,
body [class*="collapsed"] .dshUpdatePillText,
body [class*="collapsed"] .dshUpdatePillAction {
  display: none;
}
.dshUpdatePopover {
  position: fixed;
  z-index: 2147483002;
  width: 304px;
  max-width: calc(100vw - 16px);
  border: 0.5px solid var(--dsw-alias-border-l3);
  border-radius: var(--dsw-radius-lg, 14px);
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-primary);
  box-shadow: var(--dsw-elevation-panel);
  overflow: hidden;
  pointer-events: auto;
  -webkit-app-region: no-drag;
}
.dshUpdatePopoverMain {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 10px 10px 12px;
}
.dshUpdatePopoverTitleBtn {
  border: 0;
  padding: 0;
  background: transparent;
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
}
.dshUpdatePopoverTitleBtn:hover { text-decoration: underline; }
.dshUpdatePopoverVer {
  margin-left: auto;
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.dshUpdatePopoverFooter {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 10px;
  border-top: 0.5px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-module-platform);
}
.dshUpdatePopoverLink {
  border: 0;
  padding: 4px 6px;
  border-radius: var(--dsw-radius-sm, 6px);
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font: inherit;
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
}
.dshUpdatePopoverLink:hover {
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-primary);
}
.dshUpdateCornerStack {
  position: fixed;
  right: 16px;
  bottom: 16px;
  z-index: 2147483001;
  width: min(360px, calc(100vw - 24px));
  display: flex;
  flex-direction: column-reverse;
  gap: 12px;
  pointer-events: none;
  -webkit-app-region: no-drag;
}
.dshUpdateFloatingCard {
  position: relative;
  pointer-events: auto;
  display: flex;
  flex-direction: column;
  gap: 12px;
  box-sizing: border-box;
  padding: 16px;
  border: 0.5px solid var(--dsw-alias-border-l3);
  border-radius: var(--dsw-radius-lg, 16px);
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-primary);
  box-shadow: var(--dsw-elevation-panel);
  -webkit-app-region: no-drag;
  animation: dshUpdateCardEnter 200ms var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)) both;
}
.dshUpdateCardExiting {
  animation: dshUpdateCardExit 150ms var(--omnimux-motion-ease-exit, cubic-bezier(0.32, 0, 0.67, 0)) both;
}
.dshUpdateFloatCompact {
  flex-direction: row;
  align-items: center;
  gap: 10px;
  padding: 12px 40px 12px 14px;
}
.dshUpdateFloatCompactText {
  font-size: 13px;
  color: var(--dsw-alias-label-primary);
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.dshUpdateReassuranceCard {
  position: relative;
  pointer-events: auto;
  padding: 12px 38px 12px 14px;
  border: 0.5px solid var(--dsw-alias-border-l2);
  border-radius: var(--dsw-radius-md, 14px);
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  line-height: 18px;
  box-shadow: var(--dsw-shadow-lv2);
  animation: dshUpdateCardEnter 200ms var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)) both;
}
.dshUpdateFloatHeader {
  display: flex;
  align-items: flex-start;
  gap: 12px;
  padding-right: 24px;
}
.dshUpdateErrorIconBox {
  width: 36px;
  height: 36px;
  flex: none;
  display: grid;
  place-items: center;
  border: 0.5px solid var(--dsw-alias-border-l2);
  border-radius: var(--dsw-radius-md, 10px);
  background: var(--dsw-alias-bg-module-platform);
  color: var(--dsw-alias-label-secondary);
}
.dshUpdateErrorIconBox[data-tone="error"] {
  border-color: transparent;
  background: var(--dsw-alias-interactive-bg-hover-danger);
  color: var(--dsw-alias-state-error-primary);
}
.dshUpdateFloatCopy {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
  padding-right: 24px;
}
.dshUpdateFloatHeader .dshUpdateFloatCopy {
  padding-right: 0;
}
.dshUpdateFloatTitle {
  margin: 0;
  font-size: 14px;
  font-weight: 600;
  line-height: 20px;
  color: var(--dsw-alias-label-primary);
}
.dshUpdateFloatBody {
  margin: 0;
  font-size: 13px;
  line-height: 19px;
  color: var(--dsw-alias-label-secondary);
}
.dshUpdateErrorExplainer {
  margin: 0;
  padding: 10px 12px;
  border-radius: var(--dsw-radius-sm, 10px);
  background: var(--dsw-alias-bg-module-platform);
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  line-height: 18px;
}
.dshUpdateFloatMetaRow {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.dshUpdateFloatActions {
  display: flex;
  gap: 8px;
}
.dshUpdateFloatActions .dshDesktopSettingsButton {
  flex: 1;
  min-width: 0;
  max-width: none;
}
.dshUpdateFloatClose {
  position: absolute;
  top: 8px;
  right: 8px;
  width: 28px;
  height: 28px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 0;
  border: 0;
  border-radius: var(--dsw-radius-sm, 8px);
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  cursor: pointer;
}
.dshUpdateFloatClose:hover {
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-primary);
}
.dshPostUpdateNotice {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  width: 100%;
  box-sizing: border-box;
  padding: 10px 14px;
  border: 0.5px solid var(--dsw-alias-border-l2);
  border-radius: var(--dsw-radius-xl, 12px);
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-primary);
  box-shadow: var(--dsw-shadow-lv2);
  pointer-events: auto;
  -webkit-app-region: no-drag;
  animation: dshUpdateCardEnter 200ms var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)) both;
}
.dshPostUpdateCopy {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
  font-size: 13px;
}
.dshPostUpdateActions {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex: none;
}
.dshUpdateNoticeDismiss {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  border: 0;
  border-radius: var(--dsw-radius-md, 8px);
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  cursor: pointer;
  font-size: 16px;
  line-height: 1;
  transition: background-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)), color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)), transform var(--omnimux-motion-dur-press, 90ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
}
.dshUpdateNoticeDismiss:hover { background: var(--dsw-alias-interactive-bg-hover); }
.dshUpdateNoticeDismiss:active { transform: scale(var(--omnimux-motion-press-scale, 0.96)); }
.dshMandatoryBackdrop {
  position: fixed;
  z-index: 2147483003;
  inset: 0;
  display: grid;
  place-items: center;
  padding: 24px;
  background: var(--dsw-alias-bg-mask-1);
  pointer-events: auto;
  -webkit-app-region: no-drag;
  animation: dshSettingsFadeIn var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)) forwards;
}
.dshMandatoryCard {
  width: min(460px, 100%);
  max-height: calc(100vh - 48px);
  overflow-y: auto;
  box-sizing: border-box;
  padding: 20px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: var(--dsw-radius-xl, 12px);
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-primary);
  display: flex;
  flex-direction: column;
  gap: 12px;
  pointer-events: auto;
  -webkit-app-region: no-drag;
  animation: dshSettingsDialogIn var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)) forwards;
}
.dshMandatoryCard h4 {
  margin: 0;
  font-size: 16px;
  font-weight: 600;
  color: var(--dsw-alias-label-primary);
}
.dshMandatoryActions {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 8px;
  margin-top: 4px;
}
@keyframes dshUpdateSpin {
  from { transform: rotate(0deg); }
  to { transform: rotate(360deg); }
}
@keyframes dshUpdateCardEnter {
  from { opacity: 0; transform: translateX(100%); }
  to { opacity: 1; transform: translateX(0); }
}
@keyframes dshUpdateCardExit {
  from { opacity: 1; }
  to { opacity: 0; }
}
@media (max-width: 720px) {
  .dshUpdateNotesLink,
  .dshUpdateErrorToggle,
  .dshUpdateInlineLink {
    min-height: 40px;
  }
  .dshUpdateCardTop,
  .dshUpdateSettingsRow {
    flex-direction: column;
    align-items: stretch;
    gap: 12px;
  }
  .dshUpdateCardAction .dshDesktopSettingsButton {
    flex: 1;
    width: 100%;
    max-width: none;
    height: auto;
    min-height: 40px;
  }
  .dshUpdateSegmented {
    width: 100%;
  }
  .dshUpdateSegmented button {
    flex: 1;
    min-width: 0;
  }
  .dshUpdateCornerStack {
    left: 12px;
    right: 12px;
    bottom: 12px;
    width: auto;
    max-width: none;
  }
}
@media (prefers-reduced-motion: reduce) {
  .dshUpdateProgress::-webkit-progress-value,
  .dshUpdateCard,
  .dshUpdateNotesLink,
  .dshUpdatePill,
  .dshUpdateIconButton,
  .dshUpdateSegmented button,
  .dshUpdateNoticeDismiss { transition: none; }
  .dshUpdateNotesLink:active,
  .dshUpdatePill:active,
  .dshUpdateNoticeDismiss:active { transform: none; }
  .dshUpdateSpinner,
  .dshUpdateFloatingCard,
  .dshUpdateCardExiting,
  .dshUpdateReassuranceCard,
  .dshPostUpdateNotice,
  .dshMandatoryBackdrop,
  .dshMandatoryCard { animation: none; }
}
.dshDesktopSettingsButton:disabled,
button.dshDesktopSettingsButton:disabled {
  cursor: default;
  opacity: .45;
}
.dshDesktopNativeActions[data-placement="settings"] {
  display: flex;
  align-items: center;
  gap: 8px;
}
.dshDesktopNativeActions[data-placement="settings"] .dshDesktopNativeActionMenuAnchor { position: relative; }
.dshDesktopNativeActions[data-placement="settings"] .dshDesktopActionMenu {
  position: absolute;
  z-index: 2147483001;
  top: calc(100% + 5px);
  right: 0;
  display: grid;
  grid-auto-flow: row;
  grid-template-columns: minmax(0, 1fr);
  min-width: 220px;
  padding: 5px;
  border: 1px solid var(--dsw-alias-border-l1);
  border-radius: 10px;
  background: var(--dsw-alias-bg-layer-1);
  box-shadow: var(--dsw-shadow-lv2);
  -webkit-app-region: no-drag;
  animation: dshSettingsMenuIn var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)) forwards;
}
.dshDesktopNativeActions[data-placement="settings"] .dshDesktopActionMenuItem {
  display: flex;
  align-items: center;
  gap: 9px;
  width: 100%;
  min-height: 32px;
  padding: 5px 9px;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: var(--dsw-alias-label-primary);
  cursor: pointer;
  font: inherit;
  font-size: 12px;
  text-align: start;
  white-space: nowrap;
  transition: background-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)), transform var(--omnimux-motion-dur-press, 90ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
}
.dshDesktopNativeActions[data-placement="settings"] .dshDesktopActionMenuItem:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover); }
.dshDesktopNativeActions[data-placement="settings"] .dshDesktopActionMenuItem:active:not(:disabled) { transform: scale(var(--omnimux-motion-press-scale-subtle, 0.985)); }
.dshDesktopNativeActions[data-placement="settings"] .dshDesktopActionMenuItem:disabled { cursor: default; opacity: .45; }
.dshDesktopNativeActions[data-placement="settings"] .dshDesktopActionMenuItem svg { width: 14px; height: 14px; stroke-width: 1.8; }
.dshDesktopNativeActions[data-placement="settings"] .dshDesktopActionMenuItem span { flex: 1; }
.dshDesktopSettingsHeaderButton {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 28px;
  padding: 0 10px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 14px;
  background: transparent;
  color: var(--dsw-alias-label-primary);
  cursor: pointer;
  font: inherit;
  font-size: 12px;
  line-height: 18px;
  transition: background-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)), border-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)), transform var(--omnimux-motion-dur-press, 90ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
}
.dshDesktopSettingsHeaderButton svg { width: 14px; height: 14px; margin-left: 5px; transition: transform var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)); }
.dshDesktopSettingsHeaderButton[aria-expanded="true"] svg { transform: rotate(180deg); }
.dshDesktopSettingsHeaderButton:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover); }
.dshDesktopSettingsHeaderButton:active:not(:disabled) { transform: scale(var(--omnimux-motion-press-scale, 0.96)); }
.dshDesktopSettingsHeaderButton:disabled { cursor: not-allowed; opacity: .4; }
.dshDesktopNativeActionError {
  max-width: 260px;
  color: var(--dsw-alias-state-error-primary);
  font-size: 11px;
  line-height: 1.4;
}
.dshDesktopSettingsMaterialCopy { min-width: 0; }
.dshDesktopSettingsSelect,
button.dshDesktopSettingsSelect {
  display: inline-flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex: 0 0 auto;
  height: 36px;
  padding: 0 14px;
  border: none;
  border-radius: var(--dsw-radius-md, 8px);
  background-color: var(--dsw-alias-bg-module-platform);
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 14px;
  line-height: 22px;
  cursor: pointer;
  white-space: nowrap;
  transition: background-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)), transform var(--omnimux-motion-dur-press, 90ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
}
.dshDesktopSettingsSelect:hover:not(:disabled),
button.dshDesktopSettingsSelect:hover:not(:disabled) {
  background-color: var(--dsw-alias-interactive-bg-hover);
}
.dshDesktopSettingsSelect:active:not(:disabled),
button.dshDesktopSettingsSelect:active:not(:disabled) {
  transform: scale(var(--omnimux-motion-press-scale-subtle, 0.985));
}
.dshDesktopSettingsSelect:disabled,
button.dshDesktopSettingsSelect:disabled {
  cursor: default;
  opacity: .45;
}
.dshDesktopSettingsSelectChevron {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  transition: transform var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
}
.dshDesktopSettingsSelect[aria-expanded="true"] .dshDesktopSettingsSelectChevron {
  transform: rotate(180deg);
}
.dshDesktopSettingsNotice,
.dshDesktopSettingsError,
.dshDesktopSettingsSuccess {
  margin: 0;
  padding: 10px 12px;
  border-radius: 8px;
  font-size: 12px;
  line-height: 1.55;
  animation: dshSettingsNoticeIn var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)) forwards;
}
.dshDesktopSettingsNotice { background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-secondary); }
.dshDesktopSettingsError { color: var(--dsw-alias-state-error-primary); background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 10%, transparent); }
.dshDesktopSettingsSuccess { color: var(--dsw-alias-state-success-primary); background: color-mix(in srgb, var(--dsw-alias-state-success-primary) 10%, transparent); }
.dshDesktopSettingsExpandableGroup,
.dshDesktopSettingsExpandedRows {
  display: flex;
  flex-direction: column;
}
.dshDesktopSettingsToggleControl {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  flex: 0 0 auto;
}
.dshDesktopSettingsExpander {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  padding: 0;
  border: none;
  border-radius: var(--dsw-radius-xs, 4px);
  background: transparent;
  color: var(--dsw-alias-label-tertiary);
  cursor: pointer;
  transition: background-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)), color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)), transform var(--omnimux-motion-dur-press, 90ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
}
.dshDesktopSettingsExpander:hover {
  background: var(--dsw-alias-interactive-bg-hover);
}
.dshDesktopSettingsExpander:active {
  transform: scale(var(--omnimux-motion-press-scale, 0.96));
}
.dshDesktopSettingsExpander:focus-visible {
  outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
  outline-offset: 2px;
}
.dshDesktopSettingsExpander svg {
  transition: transform var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
}
.dshDesktopSettingsExpander[aria-expanded="true"] svg {
  transform: rotate(180deg);
}
.dshDesktopSettingsToggle {
  box-sizing: border-box;
  position: relative;
  flex: 0 0 auto;
  width: 36px;
  height: 20px;
  padding: 2px;
  border: 0;
  border-radius: 999px;
  corner-shape: round;
  background: var(--dsw-alias-border-l3);
  cursor: pointer;
  transition: background-color var(--omnimux-motion-dur-base, 200ms) var(--omnimux-motion-ease-spatial, cubic-bezier(0.32, 0.72, 0, 1));
}
.dshDesktopSettingsToggle[aria-checked="true"] {
  background: var(--dsw-alias-brand-primary);
}
.dshDesktopSettingsToggle:disabled { cursor: default; opacity: .5; }
.dshDesktopSettingsToggle:focus-visible {
  outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
  outline-offset: 2px;
}
.dshDesktopSettingsToggleKnob {
  display: block;
  width: 16px;
  height: 16px;
  border-radius: 50%;
  corner-shape: round;
  background: var(--dsw-alias-label-primary-foreground);
  transition: transform var(--omnimux-motion-dur-base, 200ms) var(--omnimux-motion-ease-spatial, cubic-bezier(0.32, 0.72, 0, 1)), background-color var(--omnimux-motion-dur-base, 200ms) var(--omnimux-motion-ease-spatial, cubic-bezier(0.32, 0.72, 0, 1));
}
.dshDesktopSettingsToggle[aria-checked="false"] .dshDesktopSettingsToggleKnob {
  background: var(--dsw-alias-switch-thumb);
}
.dshDesktopSettingsToggle[aria-checked="true"] .dshDesktopSettingsToggleKnob {
  transform: translateX(16px);
}
.dshDesktopSettingsLanStatus {
  display: grid;
  gap: 3px;
  padding: 10px 12px;
  border-radius: 8px;
  background: var(--dsw-alias-bg-layer-2);
}
.dshDesktopSettingsLanStatus[data-state="ready"] .dshDesktopSettingsBadge {
  color: var(--dsw-alias-state-success-primary);
}
.dshDesktopSettingsLanStatus[data-state="failed"] .dshDesktopSettingsBadge {
  color: var(--dsw-alias-state-error-primary);
}
.dshDesktopSettingsLanStatus code,
.dshDesktopSettingsLanFingerprint code {
  overflow-wrap: anywhere;
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 11px;
}
.dshDesktopSettingsLanFingerprint {
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  line-height: 1.5;
}
.dshDesktopSettingsUrls {
  display: grid;
  gap: 5px;
  padding: 12px 14px;
  border: 1px solid var(--dsw-alias-border-l1);
  border-radius: 10px;
  background: var(--dsw-alias-bg-layer-1);
}
.dshDesktopSettingsUrls a {
  width: fit-content;
  max-width: 100%;
  overflow-wrap: anywhere;
  color: var(--dsw-alias-brand-primary);
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 12px;
}
.dshDesktopSettingsUrlRow {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  padding: 8px 10px;
  border: 1px solid var(--dsw-alias-border-l1);
  border-radius: 8px;
}
.dshDesktopSettingsUrlRow a {
  flex: 1;
  min-width: 0;
  width: auto;
  white-space: nowrap;
  overflow-x: auto;
  overflow-wrap: normal;
  padding-block: 4px;
  text-decoration: none;
}
.dshDesktopSettingsUrlCopy {
  display: grid;
  place-items: center;
  flex: none;
  width: 32px;
  height: 32px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: inherit;
  cursor: pointer;
  transition: background-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)), color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)), transform var(--omnimux-motion-dur-press, 90ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
}
.dshDesktopSettingsUrlCopy:hover { background: var(--dsw-alias-bg-layer-2); }
.dshDesktopSettingsUrlCopy:active:not(:disabled) { transform: scale(var(--omnimux-motion-press-scale, 0.96)); }
.dshDesktopSettingsUrlCopy[data-copied="true"] { color: var(--dsw-alias-state-success-primary); }
.dshDesktopSettingsUrlCopy[data-copied="true"] svg { animation: dshSettingsCopyPop var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)) forwards; }
.dshDesktopSettingsUrlCopy:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 2px; }
.dshDesktopSettingsUrlCopy:disabled { opacity: 0.5; cursor: wait; }
.dshDesktopSettingsDialogBackdrop {
  position: fixed;
  z-index: 2147483002;
  inset: 0;
  display: grid;
  place-items: center;
  padding: 24px;
  background: var(--dsw-alias-bg-mask-1);
  animation: dshSettingsFadeIn var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)) forwards;
}
.dshDesktopSettingsDialog {
  width: min(440px, 100%);
  box-sizing: border-box;
  padding: 20px;
  border: 1px solid var(--dsw-alias-border-l1);
  border-radius: 14px;
  background: var(--dsw-alias-bg-layer-1);
  box-shadow: var(--dsw-shadow-lv3);
  animation: dshSettingsDialogIn var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)) forwards;
}
.dshDesktopSettingsDialog h3 { margin: 0; color: var(--dsw-alias-state-error-primary); font-size: 16px; }
.dshDesktopSettingsDialog p { margin: 12px 0 0; color: var(--dsw-alias-label-secondary); font-size: 13px; line-height: 1.65; }
.dshDesktopSettingsDialogActions { display: flex; justify-content: flex-end; gap: 8px; margin-top: 20px; }
@media (max-width: 720px) {
  .dshDesktopSettingsChoice,
  .dshDesktopSettingsUpdateRow,
  .dshDesktopSettingsToggleRow { align-items: flex-start; }
  .dshDesktopSettingsForm { align-items: stretch; flex-direction: column; }
}
/* Chromium's Windows and Linux <select> popup takes its fill from the control's
   own background-color and its text from the inherited color. Upstream's
   transparent selects (voice input, Cordis) therefore open a white popup with
   the dark palette's light text. An opaque option fill keeps that list readable;
   the closed control is unchanged, and macOS's native menu ignores it. */
body[data-ds-dark-theme] select :is(option, optgroup) { background-color: var(--dsw-alias-bg-layer-2); }
@keyframes dshSettingsFadeIn { from { opacity: 0; } to { opacity: 1; } }
@keyframes dshSettingsMenuIn { from { opacity: 0; transform: translateY(-4px) scale(0.985); } to { opacity: 1; transform: none; } }
@keyframes dshSettingsDialogIn { from { opacity: 0; transform: translateY(4px) scale(0.97); } to { opacity: 1; transform: none; } }
@keyframes dshSettingsNoticeIn { from { opacity: 0; transform: translateY(4px); } to { opacity: 1; transform: none; } }
@keyframes dshSettingsCopyPop { from { transform: scale(0.84); opacity: 0.7; } to { transform: none; opacity: 1; } }
@media (prefers-reduced-motion: reduce) {
  .dshDesktopSettings .dshDesktopSettingsChoice,
  .dshDesktopSettingsInput,
  .dshDesktopSettingsButton,
  button.dshDesktopSettingsButton,
  .dshDesktopNativeActions[data-placement="settings"] .dshDesktopActionMenuItem,
  .dshDesktopSettingsHeaderButton,
  .dshDesktopSettingsHeaderButton svg,
  .dshDesktopSettingsSelect,
  button.dshDesktopSettingsSelect,
  .dshDesktopSettingsSelectChevron,
  .dshDesktopSettingsExpander,
  .dshDesktopSettingsExpander svg,
  .dshDesktopSettingsToggle,
  .dshDesktopSettingsToggleKnob,
  .dshDesktopSettingsUrlCopy { transition: none; }
  .dshDesktopSettings .dshDesktopSettingsChoice[data-actionable="true"]:active:not([aria-disabled="true"]),
  .dshDesktopSettings .dshDesktopSettingsChoice[role="radio"]:active:not([aria-disabled="true"]),
  .dshDesktopSettingsButton:active:not(:disabled),
  button.dshDesktopSettingsButton:active:not(:disabled),
  .dshDesktopNativeActions[data-placement="settings"] .dshDesktopActionMenuItem:active:not(:disabled),
  .dshDesktopSettingsHeaderButton:active:not(:disabled),
  .dshDesktopSettingsSelect:active:not(:disabled),
  button.dshDesktopSettingsSelect:active:not(:disabled),
  .dshDesktopSettingsExpander:active,
  .dshDesktopSettingsUrlCopy:active:not(:disabled) { transform: none; }
  .dshDesktopNativeActions[data-placement="settings"] .dshDesktopActionMenu,
  .dshDesktopSettingsNotice,
  .dshDesktopSettingsError,
  .dshDesktopSettingsSuccess,
  .dshDesktopSettingsUrlCopy[data-copied="true"] svg,
  .dshDesktopSettingsDialogBackdrop,
  .dshDesktopSettingsDialog { animation: none; }
}
`

/** Install one scoped stylesheet; tolerate headless Client boot. */
export function installDesktopSettingsStyles(owner: string = DESKTOP_PACKAGE_NAME): () => void {
  if (typeof document === 'undefined') return () => {}
  const existing = document.getElementById(STYLE_ID)
  if (existing !== null) return () => {}
  const style = document.createElement('style')
  style.id = STYLE_ID
  // The upstream loader claims every untagged stylesheet for the next module
  // it materializes, then removes it when that unrelated plugin is unloaded.
  style.dataset.plugin = owner
  style.dataset.pluginCss = `${owner}/desktop-settings`
  style.textContent = CSS
  document.head.appendChild(style)
  return () => { style.remove() }
}
