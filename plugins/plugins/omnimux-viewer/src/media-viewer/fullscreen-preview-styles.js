/**
 * 全屏顶层图片预览与就地编辑样式表。
 * 所有色彩均消费宿主白名单 --dsw-* 与 --omnimux-* 语义 Token；
 * 浮层下拉菜单与工具条采用高不透明度底色，禁止使用 backdrop-filter 透底。
 */

export const FULLSCREEN_PREVIEW_STYLE_ID = 'omnimux-fullscreen-image-preview-styles';

export const FULLSCREEN_PREVIEW_CSS = `
.omx-fp-overlay {
  position: fixed;
  inset: 0;
  z-index: 2147482500;
  display: flex;
  flex-direction: column;
  width: 100vw;
  height: 100vh;
  max-width: 100vw;
  max-height: 100vh;
  overflow: hidden;
  background: var(--dsw-alias-bg-mask-photo, var(--dsw-alias-bg-mask-3));
  color: var(--dsw-alias-label-primary);
  -webkit-app-region: no-drag;
  box-sizing: border-box;
  animation: omx-fp-fade-in var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)) forwards;
}

.omx-fp-overlay--nested {
  z-index: 2147482600;
}

.omx-fp-overlay * {
  box-sizing: border-box;
}

@keyframes omx-fp-fade-in {
  from { opacity: 0; }
  to { opacity: 1; }
}

.omx-fp-topbar {
  flex: 0 0 auto;
  height: 56px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 0 16px 0 20px;
  position: relative;
  z-index: 20;
  -webkit-app-region: no-drag;
}

body[data-dsh-desktop-platform="darwin"] .omx-fp-topbar,
html[data-platform="darwin"] .omx-fp-topbar {
  padding-left: 84px;
}

html[data-fullscreen="true"] .omx-fp-topbar,
html[data-fullscreen] .omx-fp-topbar {
  padding-left: 20px;
}

.omx-fp-title-group {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  flex: 1 1 auto;
}

.omx-fp-doc-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 32px;
  padding: 0 12px;
  border-radius: 999px;
  corner-shape: round;
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-specific-menu, var(--dsw-alias-bg-layer-2));
  color: var(--dsw-alias-label-primary);
  font-size: 13px;
  font-weight: 500;
  line-height: 1;
  max-width: min(320px, 100%);
  min-width: 0;
}

.omx-fp-doc-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.omx-fp-top-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: 0 0 auto;
}

.omx-fp-zoom-wrap {
  position: relative;
  display: inline-flex;
}

.omx-fp-pill-btn,
.omx-fp-icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  height: 32px;
  border-radius: 999px;
  corner-shape: round;
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-specific-menu, var(--dsw-alias-bg-layer-2));
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 13px;
  font-weight: 500;
  line-height: 1;
  cursor: pointer;
  white-space: nowrap;
  -webkit-app-region: no-drag;
  transition: background-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),
              border-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),
              transform var(--omnimux-motion-dur-press, 90ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
}

.omx-fp-pill-btn {
  padding: 0 12px;
}

.omx-fp-icon-btn {
  width: 32px;
  padding: 0;
}

.omx-fp-pill-btn:hover:not(:disabled),
.omx-fp-icon-btn:hover:not(:disabled) {
  background: var(--dsw-alias-bg-layer-3, var(--dsw-alias-card-fill-hover));
  border-color: var(--dsw-alias-border-l3);
}

.omx-fp-pill-btn:active:not(:disabled),
.omx-fp-icon-btn:active:not(:disabled) {
  transform: scale(var(--omnimux-motion-press-scale, 0.96));
}

.omx-fp-pill-btn:disabled,
.omx-fp-icon-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.omx-fp-pill-btn:focus-visible,
.omx-fp-icon-btn:focus-visible,
.omx-fp-tool-btn:focus-visible,
.omx-fp-thumb:focus-visible,
.omx-fp-zoom-item:focus-visible,
.omx-fp-swatch:focus-visible {
  outline: 2px solid var(--omnimux-accent-solid, var(--dsw-alias-state-business-primary));
  outline-offset: 2px;
}

.omx-fp-zoom-menu {
  position: absolute;
  top: calc(100% + 6px);
  right: 0;
  z-index: 40;
  min-width: 124px;
  padding: 4px;
  display: flex;
  flex-direction: column;
  gap: 2px;
  border-radius: var(--dsw-radius-md, 12px);
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-specific-menu, var(--dsw-alias-bg-layer-2));
  box-shadow: var(--dsw-shadow-lv3);
}

.omx-fp-zoom-item {
  width: 100%;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font: inherit;
  font-size: 13px;
  font-weight: 500;
  line-height: 1;
  text-align: left;
  padding: 8px 10px;
  cursor: pointer;
  transition: background-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),
              color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
}

.omx-fp-zoom-item:hover {
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-primary);
}

.omx-fp-zoom-item.is-active {
  background: var(--dsw-alias-interactive-bg-active);
  color: var(--dsw-alias-label-primary);
}

.omx-fp-stage {
  flex: 1 1 auto;
  min-height: 0;
  width: 100%;
  position: relative;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 8px 24px;
  overflow: hidden;
  user-select: none;
}

.omx-fp-stage[data-has-rail="true"] {
  padding-left: 88px;
}

.omx-fp-rail {
  position: absolute;
  left: 16px;
  top: 50%;
  transform: translateY(-50%);
  max-height: calc(100% - 24px);
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 10px;
  padding: 6px;
  overflow-y: auto;
  scrollbar-width: none;
  z-index: 15;
}

.omx-fp-rail::-webkit-scrollbar {
  display: none;
}

.omx-fp-thumb {
  position: relative;
  width: 40px;
  height: 40px;
  padding: 0;
  border-radius: 10px;
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-card-fill, var(--dsw-alias-bg-layer-2));
  overflow: hidden;
  opacity: 0.72;
  cursor: pointer;
  flex: 0 0 auto;
  display: flex;
  align-items: center;
  justify-content: center;
  transition: transform var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),
              opacity var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),
              border-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
}

.omx-fp-thumb:hover {
  opacity: 1;
  transform: scale(1.05);
}

.omx-fp-thumb.is-active {
  width: 52px;
  height: 52px;
  opacity: 1;
  border: 2px solid var(--dsw-alias-label-primary);
}

.omx-fp-thumb--failed {
  border-color: var(--dsw-alias-state-error-primary);
  color: var(--dsw-alias-state-error-primary);
  font-size: 11px;
}

.omx-fp-thumb img,
.omx-fp-thumb video {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
  pointer-events: none;
}

.omx-fp-thumb-audio {
  width: 100%;
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--dsw-alias-label-primary);
  pointer-events: none;
}

.omx-fp-thumb-kind {
  position: absolute;
  right: 3px;
  bottom: 3px;
  width: 14px;
  height: 14px;
  border-radius: 50%;
  corner-shape: round;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  background: var(--dsw-alias-bg-mask-1);
  color: var(--dsw-alias-label-on-color);
  pointer-events: none;
}

.omx-fp-media-shell {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  max-width: 100%;
  max-height: 100%;
  transform-origin: center center;
}

.omx-fp-image-frame {
  position: relative;
  display: inline-flex;
  line-height: 0;
  border-radius: var(--dsw-radius-lg, 16px);
  overflow: visible;
  max-width: 100%;
  max-height: 100%;
}

.omx-fp-image {
  display: block;
  width: auto;
  height: auto;
  max-width: min(100vw - 140px, 1280px);
  max-height: calc(100vh - 280px);
  object-fit: contain;
  border-radius: var(--dsw-radius-lg, 16px);
  user-select: none;
  -webkit-user-drag: none;
  background: var(--dsw-alias-card-fill, var(--dsw-alias-bg-layer-2));
}

.omx-fp-stage[data-has-rail="false"] .omx-fp-image {
  max-width: min(100vw - 64px, 1280px);
}

.omx-fp-image.is-commenting {
  cursor: crosshair;
}

.omx-fp-video {
  display: block;
  width: auto;
  height: auto;
  max-width: min(100vw - 140px, 1280px);
  max-height: calc(100vh - 360px);
  border-radius: var(--dsw-radius-lg, 16px);
  user-select: none;
  background: var(--dsw-alias-card-fill, var(--dsw-alias-bg-layer-2));
}

.omx-fp-stage[data-has-rail="false"] .omx-fp-video {
  max-width: min(100vw - 64px, 1280px);
}

.omx-fp-video.is-commenting {
  cursor: crosshair;
}

.omx-fp-overlay[data-preview-only="true"] .omx-fp-image,
.omx-fp-overlay[data-preview-only="true"] .omx-fp-video {
  max-height: calc(100vh - 120px);
}

.omx-fp-audio-card {
  width: min(440px, calc(100vw - 48px));
  padding: 24px;
  border-radius: var(--dsw-radius-lg, 16px);
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-specific-menu, var(--dsw-alias-bg-layer-2));
  box-shadow: var(--dsw-shadow-lv3);
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 12px;
  color: var(--dsw-alias-label-primary);
  user-select: text;
}

.omx-fp-audio-icon {
  width: 56px;
  height: 56px;
  border-radius: 50%;
  corner-shape: round;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  background: var(--dsw-alias-bg-layer-3);
  border: 1px solid var(--dsw-alias-border-l2);
  color: var(--dsw-alias-label-primary);
}

.omx-fp-audio-title {
  max-width: 100%;
  margin: 0;
  font-size: 14px;
  font-weight: 500;
  line-height: 20px;
  color: var(--dsw-alias-label-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  text-align: center;
}

.omx-fp-audio-meta {
  margin: -6px 0 0;
  font-size: 12px;
  line-height: 16px;
  font-variant-numeric: tabular-nums;
  color: var(--dsw-alias-label-secondary);
}

.omx-fp-audio {
  width: 100%;
  min-width: 0;
  height: 40px;
}

.omx-fp-video-dock {
  width: min(760px, calc(100vw - 32px));
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px 12px;
  border-radius: var(--dsw-radius-md, 14px);
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-specific-menu, var(--dsw-alias-bg-layer-2));
  color: var(--dsw-alias-label-primary);
}

.omx-fp-video-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}

.omx-fp-video-timecode {
  margin-left: auto;
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  color: var(--dsw-alias-label-secondary);
}

.omx-fp-video-scrubber-wrap {
  position: relative;
  display: flex;
  align-items: center;
  height: 20px;
}

.omx-fp-video-scrubber {
  width: 100%;
  accent-color: var(--dsw-alias-label-primary);
  cursor: pointer;
}

.omx-fp-video-markers {
  position: absolute;
  inset: 0;
  pointer-events: none;
}

.omx-fp-video-marker {
  position: absolute;
  top: 2px;
  width: 6px;
  height: 6px;
  border-radius: 999px;
  background: var(--dsw-alias-state-warn-primary);
  transform: translateX(-50%);
}

.omx-fp-video-note-row {
  display: flex;
  align-items: center;
  gap: 8px;
}

.omx-fp-video-note-input {
  flex: 1 1 auto;
  min-width: 0;
  height: 32px;
  padding: 0 10px;
  border-radius: var(--dsw-radius-sm, 8px);
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-primary);
  font-size: 12px;
}

.omx-fp-video-error,
.omx-fp-send-status--error {
  font-size: 12px;
  color: var(--dsw-alias-state-error-primary);
}

.omx-fp-send-status--warn {
  font-size: 12px;
  color: var(--dsw-alias-state-warn-label, var(--dsw-alias-state-warn-primary));
}

.omx-fp-send-status--ok {
  font-size: 12px;
  color: var(--dsw-alias-state-success-primary);
}

.omx-fp-frame-strip {
  display: flex;
  gap: 8px;
  overflow-x: auto;
  padding: 2px 0;
}

.omx-fp-frame-card {
  flex: 0 0 176px;
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 6px;
  border-radius: var(--dsw-radius-sm, 10px);
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-1);
  cursor: pointer;
}

.omx-fp-frame-thumb {
  width: 100%;
  aspect-ratio: 16 / 9;
  object-fit: cover;
  border-radius: 6px;
  display: block;
  background: var(--dsw-alias-bg-layer-3);
}

.omx-fp-frame-thumb--degraded {
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 11px;
  color: var(--dsw-alias-state-warn-label, var(--dsw-alias-state-warn-primary));
}

.omx-fp-frame-meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  font-size: 12px;
}

.omx-fp-frame-tc {
  font-variant-numeric: tabular-nums;
  color: var(--dsw-alias-label-secondary);
}

.omx-fp-frame-del {
  border: none;
  background: transparent;
  padding: 0 4px;
  font-size: 12px;
  color: var(--dsw-alias-label-tertiary);
  cursor: pointer;
}

.omx-fp-frame-del:hover {
  color: var(--dsw-alias-state-error-primary);
}

.omx-fp-frame-comment {
  font-size: 12px;
  color: var(--dsw-alias-label-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.omx-fp-canvas {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  border-radius: var(--dsw-radius-lg, 16px);
  pointer-events: none;
  touch-action: none;
}

.omx-fp-canvas.is-drawing {
  pointer-events: auto;
  cursor: crosshair;
}

.omx-fp-generating-card {
  width: min(440px, calc(100vw - 120px));
  aspect-ratio: 4 / 3;
  border-radius: var(--dsw-radius-lg, 16px);
  overflow: hidden;
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-card-fill, var(--dsw-alias-bg-layer-1));
  position: relative;
}

.omx-fp-failure-card {
  max-width: min(420px, calc(100vw - 80px));
  padding: 20px 24px;
  border-radius: var(--dsw-radius-lg, 16px);
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-card-fill, var(--dsw-alias-bg-layer-1));
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 12px;
  text-align: center;
}

.omx-fp-failure-reason {
  margin: 0;
  font-size: 13px;
  line-height: 20px;
  color: var(--dsw-alias-state-error-primary);
}

.omx-fp-pin {
  position: absolute;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  padding: 0;
  border-radius: 50% 50% 50% 4px;
  border: 2px solid var(--dsw-alias-bg-base);
  background: var(--omnimux-accent-solid, var(--dsw-alias-state-business-primary));
  color: var(--omnimux-accent-on-solid, var(--dsw-alias-label-on-color));
  font-size: 12px;
  font-weight: 600;
  line-height: 1;
  transform: translate(-25%, -95%);
  cursor: pointer;
  z-index: 12;
}

.omx-fp-pin-menu {
  position: absolute;
  top: -8px;
  left: 50%;
  transform: translate(-50%, -100%);
  min-width: 180px;
  max-width: 260px;
  padding: 8px 10px;
  border-radius: var(--dsw-radius-md, 12px);
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-specific-menu, var(--dsw-alias-bg-layer-2));
  color: var(--dsw-alias-label-primary);
  box-shadow: var(--dsw-shadow-lv3);
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 12px;
  line-height: 18px;
  z-index: 25;
}

.omx-fp-pin-text {
  flex: 1 1 auto;
  min-width: 0;
  word-break: break-word;
}

.omx-fp-pin-delete {
  flex: 0 0 auto;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--dsw-alias-state-error-primary);
  font: inherit;
  font-size: 12px;
  padding: 4px 6px;
  cursor: pointer;
}

.omx-fp-pin-delete:hover {
  background: var(--dsw-alias-interactive-bg-hover-danger);
}

.omx-fp-comment-popover {
  position: absolute;
  z-index: 28;
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 4px 6px 4px 8px;
  border-radius: 999px;
  corner-shape: round;
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-specific-menu, var(--dsw-alias-bg-layer-2));
  box-shadow: var(--dsw-shadow-lv3);
}

.omx-fp-comment-badge {
  width: 20px;
  height: 20px;
  border-radius: 50%;
  background: var(--omnimux-accent-solid, var(--dsw-alias-state-business-primary));
  color: var(--omnimux-accent-on-solid, var(--dsw-alias-label-on-color));
  font-size: 11px;
  font-weight: 600;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: 0 0 auto;
}

.omx-fp-comment-input {
  border: 0;
  outline: 0;
  background: transparent;
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 13px;
  width: 170px;
  min-width: 120px;
}

.omx-fp-comment-input::placeholder {
  color: var(--dsw-alias-label-tertiary);
}

.omx-fp-comment-submit {
  width: 24px;
  height: 24px;
  border-radius: 50%;
  border: 0;
  background: var(--dsw-alias-label-primary);
  color: var(--dsw-alias-bg-base);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  flex: 0 0 auto;
}

.omx-fp-bottom {
  flex: 0 0 auto;
  width: 100%;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 10px;
  padding: 6px 16px 18px;
  position: relative;
  z-index: 20;
}

.omx-fp-tool-pill {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  justify-content: center;
  gap: 4px;
  padding: 4px;
  max-width: calc(100vw - 32px);
  border-radius: 999px;
  corner-shape: round;
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-specific-menu, var(--dsw-alias-bg-layer-2));
  box-shadow: var(--dsw-shadow-lv2);
}

.omx-fp-tool-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 32px;
  padding: 0 12px;
  border: 0;
  border-radius: 999px;
  corner-shape: round;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font: inherit;
  font-size: 13px;
  font-weight: 500;
  line-height: 1;
  cursor: pointer;
  white-space: nowrap;
  transition: background-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),
              color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),
              transform var(--omnimux-motion-dur-press, 90ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
}

.omx-fp-tool-btn:hover:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-primary);
}

.omx-fp-tool-btn:active:not(:disabled) {
  transform: scale(var(--omnimux-motion-press-scale, 0.96));
}

.omx-fp-tool-btn.is-active {
  background: var(--omnimux-accent-container, var(--dsw-alias-interactive-bg-active));
  color: var(--dsw-alias-label-primary);
}

.omx-fp-tool-btn:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}

.omx-fp-tool-divider {
  width: 1px;
  height: 18px;
  background: var(--dsw-alias-border-l2);
  margin: 0 2px;
}

.omx-fp-swatch {
  width: 22px;
  height: 22px;
  border-radius: 50%;
  border: 2px solid transparent;
  padding: 0;
  cursor: pointer;
  flex: 0 0 auto;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  background: transparent;
}

.omx-fp-swatch::after {
  content: '';
  width: 14px;
  height: 14px;
  border-radius: 50%;
  background: var(--fp-swatch-color, var(--dsw-alias-state-error-primary));
}

.omx-fp-swatch.is-active {
  border-color: var(--dsw-alias-label-primary);
}

.omx-fp-composer-dock {
  width: min(680px, calc(100vw - 32px));
  position: relative;
}

/* Override MediaViewerComposer fixed/absolute dock inside fullscreen preview */
.omx-fp-composer-dock .omx-mv-composer-outer.omx-mv-composer-outer--fullscreen {
  position: relative !important;
  inset: auto !important;
  left: auto !important;
  right: auto !important;
  bottom: auto !important;
  transform: none !important;
  width: 100% !important;
  max-width: 680px !important;
  margin: 0 auto !important;
  padding: 0 !important;
  display: flex;
  justify-content: center;
  z-index: 20;
}

.omx-fp-composer-dock .omx-mv-composer-outer.omx-mv-composer-outer--fullscreen .omx-mv-composer-root {
  position: relative !important;
  left: auto !important;
  right: auto !important;
  bottom: auto !important;
  transform: none !important;
  width: 100% !important;
  max-width: 680px !important;
  background: var(--dsw-alias-card-fill, var(--dsw-alias-bg-layer-1));
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 20px;
  box-shadow: var(--dsw-shadow-lv3);
}

/* Popover notices rendered from MediaViewerComposer inside fullscreen layer */
.omx-fp-composer-dock .omx-params-panel {
  max-height: min(380px, calc(100vh - 180px));
  overflow-y: auto;
}

.omx-fp-composer-dock .omx-slot-notice {
  z-index: 2147482550;
}

.omx-fp-composer-dock .omx-slot-badge-mark {
  white-space: nowrap;
}

@media (max-width: 720px) {
  .omx-fp-topbar {
    padding: 0 12px;
    gap: 8px;
  }

  body[data-dsh-desktop-platform="darwin"] .omx-fp-topbar,
  html[data-platform="darwin"] .omx-fp-topbar {
    padding-left: 12px;
  }

  .omx-fp-title-group {
    display: none;
  }

  .omx-fp-top-actions {
    width: 100%;
    justify-content: flex-end;
    gap: 6px;
  }

  .omx-fp-pill-label {
    display: none;
  }

  .omx-fp-stage {
    flex-direction: column;
    padding: 6px 12px;
    gap: 8px;
  }

  .omx-fp-stage[data-has-rail="true"] {
    padding-left: 12px;
  }

  .omx-fp-rail {
    position: static;
    transform: none;
    flex-direction: row;
    max-width: 100%;
    max-height: none;
    overflow-x: auto;
    overflow-y: hidden;
    padding: 2px 4px;
    flex: 0 0 auto;
  }

  .omx-fp-image {
    max-width: calc(100vw - 24px);
    max-height: 40vh;
  }

  .omx-fp-video {
    max-width: calc(100vw - 24px);
    max-height: 45vh;
  }

  .omx-fp-overlay[data-preview-only="true"] .omx-fp-image,
  .omx-fp-overlay[data-preview-only="true"] .omx-fp-video {
    max-height: 62vh;
  }

  .omx-fp-audio-card {
    width: calc(100vw - 24px);
    padding: 18px 16px;
  }

  .omx-fp-stage[data-has-rail="false"] .omx-fp-image {
    max-width: calc(100vw - 24px);
  }

  .omx-fp-bottom {
    padding: 4px 12px 14px;
    gap: 8px;
  }

  .omx-fp-tool-pill {
    border-radius: 16px;
    corner-shape: superellipse(1.5);
  }

  .omx-fp-tool-btn {
    padding: 0 10px;
    font-size: 12px;
  }

  .omx-fp-composer-dock {
    width: calc(100vw - 24px);
  }
}

@media (prefers-reduced-motion: reduce) {
  .omx-fp-overlay {
    animation: none;
  }
  .omx-fp-pill-btn,
  .omx-fp-icon-btn,
  .omx-fp-tool-btn,
  .omx-fp-thumb,
  .omx-fp-zoom-item {
    transition: none;
  }
  .omx-fp-pill-btn:active,
  .omx-fp-icon-btn:active,
  .omx-fp-tool-btn:active {
    transform: none;
  }
}
`;

export function injectFullscreenPreviewStyles(doc = (typeof document !== 'undefined' ? document : null)) {
  if (!doc?.head) return null;
  let tag = doc.getElementById(FULLSCREEN_PREVIEW_STYLE_ID);
  if (!tag) {
    tag = doc.createElement('style');
    tag.id = FULLSCREEN_PREVIEW_STYLE_ID;
    doc.head.appendChild(tag);
  }
  if (tag.textContent !== FULLSCREEN_PREVIEW_CSS) {
    tag.textContent = FULLSCREEN_PREVIEW_CSS;
  }
  return tag;
}
