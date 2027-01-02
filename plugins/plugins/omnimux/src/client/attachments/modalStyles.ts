export const MODAL_STYLES = `
@keyframes omx-att-fade-in {
  from { opacity: 0; }
  to { opacity: 1; }
}
@keyframes omx-att-modal-scale-in {
  from { opacity: 0; transform: scale(0.97); }
  to { opacity: 1; transform: scale(1); }
}
.omx-att-drop-mask {
  position: fixed;
  inset: 0;
  z-index: 1000;
  container-type: inline-size;
  display: flex;
  align-items: center;
  justify-content: center;
  pointer-events: none;
  background-color: var(--dsw-alias-bg-mask-drop, var(--dsw-alias-bg-mask-1));
  backdrop-filter: blur(8px);
  -webkit-backdrop-filter: blur(8px);
  animation: omx-att-fade-in var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)) forwards;
}
.omx-att-drop-mask--scoped {
  position: absolute;
  inset: 0;
  z-index: 10;
}
.omx-att-drop-wrap {
  position: absolute;
  inset: 12px;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
  padding: 0 28px 44px;
  border: 1.5px dashed var(--omnimux-accent-ring, var(--dsw-alias-border-l3));
  border-radius: 16px;
  background: color-mix(in srgb, var(--omnimux-accent-solid, var(--dsw-alias-brand-primary)) 8%, transparent);
  color: var(--dsw-alias-label-primary);
  text-align: center;
}
.omx-att-drop-icon {
  width: 44px;
  height: 44px;
  border-radius: 12px;
  display: grid;
  place-items: center;
  background: var(--dsw-alias-bg-layer-1);
  border: 1px solid var(--dsw-alias-border-l2);
  color: var(--omnimux-accent-solid, var(--dsw-alias-brand-primary));
}
.omx-att-drop-title {
  font: var(--dsw-font-l-20, 600 18px/26px inherit);
  text-wrap: balance;
}
.omx-att-drop-desc {
  font: var(--dsw-font-s-14, 400 13px/19px inherit);
  color: var(--dsw-alias-label-secondary);
  white-space: pre-wrap;
  text-wrap: balance;
}
.omx-att-drop-mask--blocked .omx-att-drop-wrap {
  border-color: var(--dsw-alias-border-l3);
  background: transparent;
  color: var(--dsw-alias-label-secondary);
}
.omx-att-drop-mask--blocked .omx-att-drop-icon {
  color: var(--dsw-alias-label-tertiary);
}
@container (max-width: 420px) {
  .omx-att-drop-wrap {
    inset: 8px;
    padding: 0 20px 40px;
    gap: 8px;
  }
  .omx-att-drop-icon {
    width: 38px;
    height: 38px;
  }
  .omx-att-drop-title {
    font-size: 16px;
    line-height: 24px;
  }
  .omx-att-drop-desc {
    font-size: 12px;
    line-height: 18px;
  }
}
@media (prefers-reduced-transparency: reduce) {
  .omx-att-drop-mask {
    backdrop-filter: none;
    -webkit-backdrop-filter: none;
    background-color: var(--dsw-alias-bg-base);
  }
}
.omx-att-preview {
  position: fixed;
  inset: 0;
  z-index: 2147482400;
  display: grid;
  place-items: center;
  padding: 40px;
  -webkit-app-region: no-drag;
}
.omx-att-preview[hidden] {
  display: none !important;
}
.omx-att-preview__mask {
  position: absolute;
  inset: 0;
  background: var(--dsw-alias-bg-mask-1);
  animation: omx-att-fade-in var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)) forwards;
}
.omx-att-preview__dialog {
  position: relative;
  z-index: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  max-width: min(100%, 1160px);
  max-height: calc(100vh - 80px);
  animation: omx-att-modal-scale-in var(--omnimux-motion-dur-base, 200ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)) forwards;
}
.omx-att-preview__dialog--split {
  display: grid;
  grid-template-columns: minmax(280px, 1.35fr) minmax(260px, 0.9fr);
  align-items: stretch;
  width: min(1040px, 100%);
  max-height: calc(100vh - 80px);
  border-radius: 12px;
  overflow: hidden;
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-specific-input-major, var(--dsw-alias-bg-layer-1));
  box-shadow: var(--dsw-shadow-lv3);
}
.omx-att-preview__dialog--text {
  width: min(760px, 100%);
}
.omx-att-preview__stage {
  display: flex;
  align-items: center;
  justify-content: center;
  min-width: 0;
  min-height: 0;
}
.omx-att-preview__dialog--split .omx-att-preview__stage {
  background: var(--dsw-alias-bg-layer-2);
  padding: 16px;
}
.omx-att-preview__image,
.omx-att-preview__video {
  position: relative;
  display: block;
  max-width: min(100%, 1600px);
  max-height: calc(100vh - 80px);
  object-fit: contain;
  border-radius: 12px;
  background: var(--dsw-specific-input-major, var(--dsw-alias-bg-layer-1));
  box-shadow: var(--dsw-shadow-lv3);
}
.omx-att-preview__dialog--split .omx-att-preview__image,
.omx-att-preview__dialog--split .omx-att-preview__video {
  max-width: 100%;
  max-height: calc(100vh - 120px);
  border-radius: 8px;
  box-shadow: none;
}
.omx-att-preview__side {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 20px;
  border-left: 1px solid var(--dsw-alias-border-l1);
  background: var(--dsw-specific-input-major, var(--dsw-alias-bg-layer-1));
  overflow-y: auto;
  min-width: 0;
}
.omx-att-preview__audio-card,
.omx-att-preview__text-card {
  width: min(720px, 100%);
  max-height: calc(100vh - 80px);
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 20px 24px;
  border-radius: 12px;
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-specific-input-major, var(--dsw-alias-bg-layer-1));
  color: var(--dsw-alias-label-primary);
  box-shadow: var(--dsw-shadow-lv3);
  overflow-y: auto;
}
.omx-att-preview__audio-card {
  width: min(480px, 100%);
}
.omx-att-preview__audio {
  width: 100%;
  display: block;
}
.omx-att-preview__audio-inline {
  padding-top: 4px;
}
.omx-att-preview__title {
  margin: 0;
  font-size: 15px;
  font-weight: 600;
  line-height: 22px;
  color: var(--dsw-alias-label-primary);
  word-break: break-word;
}
.omx-att-preview__meta-list {
  margin: 0;
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(120px, 1fr));
  gap: 8px;
}
.omx-att-preview__meta-row {
  margin: 0;
  padding: 8px 10px;
  border-radius: 8px;
  border: 1px solid var(--dsw-alias-border-l1);
  background: var(--dsw-alias-bg-layer-2);
}
.omx-att-preview__meta-label {
  font-size: 12px;
  line-height: 16px;
  color: var(--dsw-alias-label-tertiary);
}
.omx-att-preview__meta-value {
  margin: 2px 0 0;
  font-size: 13px;
  font-weight: 500;
  line-height: 18px;
  color: var(--dsw-alias-label-primary);
  word-break: break-word;
}
.omx-att-preview__text-body {
  margin: 0;
  padding: 12px 14px;
  border-radius: 8px;
  border: 1px solid var(--dsw-alias-border-l1);
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-primary);
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 12px;
  line-height: 19px;
  white-space: pre-wrap;
  word-break: break-word;
  overflow-x: auto;
  max-height: 46vh;
}
.omx-att-preview__files-block {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.omx-att-preview__section-label {
  font-size: 12px;
  font-weight: 500;
  line-height: 16px;
  color: var(--dsw-alias-label-secondary);
}
.omx-att-preview__file-list {
  margin: 0;
  padding: 0;
  list-style: none;
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.omx-att-preview__file-item {
  padding: 4px 8px;
  border-radius: 6px;
  border: 1px solid var(--dsw-alias-border-l1);
  background: var(--dsw-alias-bg-layer-3);
  font-size: 12px;
  line-height: 16px;
  color: var(--dsw-alias-label-secondary);
}
.omx-att-preview__notice,
.omx-att-preview__loading {
  font-size: 12px;
  line-height: 18px;
  color: var(--dsw-alias-label-tertiary);
}
.omx-att-preview__error {
  padding: 16px 20px;
  border-radius: 10px;
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-specific-input-major, var(--dsw-alias-bg-layer-1));
  color: var(--dsw-alias-state-error-primary);
  font-size: 13px;
  line-height: 20px;
  text-align: center;
}
.omx-att-preview__close {
  position: fixed;
  top: 20px;
  right: 20px;
  z-index: 2;
  display: grid;
  place-items: center;
  width: 36px;
  height: 36px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 999px;
  background: var(--dsw-specific-input-major, var(--dsw-alias-bg-layer-1));
  color: var(--dsw-alias-label-primary);
  cursor: pointer;
  transition: background-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)), transform var(--omnimux-motion-dur-press, 90ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
}
.omx-att-preview__close:active {
  transform: scale(var(--omnimux-motion-press-scale, 0.96));
}
@media (max-width: 720px) {
  .omx-att-preview {
    padding: 16px;
  }
  .omx-att-preview__dialog--split {
    grid-template-columns: 1fr;
    max-height: calc(100vh - 32px);
  }
  .omx-att-preview__side {
    border-left: none;
    border-top: 1px solid var(--dsw-alias-border-l1);
  }
}
@media (prefers-reduced-motion: reduce) {
  .omx-att-drop-mask,
  .omx-att-preview__mask,
  .omx-att-preview__dialog {
    animation: none;
  }
  .omx-att-preview__close {
    transition: none;
  }
  .omx-att-preview__close:active {
    transform: none;
  }
}
`;
