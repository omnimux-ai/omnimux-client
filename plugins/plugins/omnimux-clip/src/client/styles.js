export const STYLES_ID = 'omnimux-clip-stage-styles'

export const CLIP_CSS = `
.omnimux-clip-stage[data-clip-mode] {
  position: fixed;
  z-index: 250;
  top: var(--stage-top, 0px);
  left: var(--stage-left, 56px);
  width: var(--stage-width, calc(100vw - 56px));
  height: var(--stage-height, 100vh);
  min-width: 320px;
  min-height: 240px;
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  background: var(--dsw-alias-bg-base, #111113);
  color: var(--dsw-alias-label-primary, #ffffff);
  overflow: hidden;
  pointer-events: auto;
  -webkit-app-region: no-drag;
  isolation: isolate;
  contain: layout paint;
}
.omnimux-clip-stage[data-visible="false"] {
  display: none !important;
  pointer-events: none !important;
}
.omnimux-clip-stage[data-clip-mode="canvas"] {
  position: absolute;
  inset: 0;
  top: 0;
  left: 0;
  width: 100%;
  height: 100%;
  min-width: 0;
  min-height: 0;
}
.omnimux-clip-stage[data-clip-mode="canvas"] .workspace-actions {
  margin-inline-start: auto;
}
.omnimux-clip-stage .omnimux-clip-ai-edit {
  height: 30px;
  padding-inline: 9px;
  font-size: 12px;
  -webkit-app-region: no-drag;
}
.omnimux-clip-stage .omnimux-clip-export-recipe {
  height: 30px;
  padding-inline: 9px;
  font-size: 12px;
  -webkit-app-region: no-drag;
}
/* Keep the Button ring above the host's important global focus outline. */
.omnimux-clip-stage .omnimux-clip-ai-edit:focus-visible,
.omnimux-clip-stage .omnimux-clip-export-recipe:focus-visible {
  outline: 2px solid var(--dsw-alias-brand-primary) !important;
}
.omnimux-clip-stage .omnimux-clip-ai-edit-content,
.omnimux-clip-stage .omnimux-clip-export-recipe-content {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}
.omnimux-clip-stage .omnimux-clip-ai-edit-content svg {
  color: var(--dsw-alias-brand-primary);
}
.omnimux-clip-stage .workspace-topbar .workspace-project {
  container: clip-project / inline-size;
}
.omnimux-clip-stage .workspace-project input {
  min-width: 0;
}
.omnimux-clip-stage .workspace-topbar .workspace-saved {
  display: inline-flex;
}
@container clip-project (width < 240px) {
  .omnimux-clip-stage .workspace-project-meta:not(.workspace-saved) {
    display: none;
  }
}
/* The existing compact menu leaves room for the project name and save status. */
@container clip-stage (1100px < width < 1240px) {
  .omnimux-clip-stage .editor-shell .workspace-topbar .workspace-compact-menu {
    display: inline-flex;
  }
  .omnimux-clip-stage .editor-shell .workspace-topbar .workspace-menu {
    display: none;
  }
}
@container clip-stage (width < 660px) {
  .omnimux-clip-stage .workspace-topbar .workspace-share {
    display: none;
  }
}
@container clip-stage (width < 560px) {
  .omnimux-clip-stage .editor-shell .omnimux-clip-ai-edit,
  .omnimux-clip-stage .editor-shell .omnimux-clip-export-recipe {
    width: 30px;
    min-width: 30px;
    min-height: 30px;
    padding: 0;
  }
  .omnimux-clip-stage .omnimux-clip-ai-edit-label,
  .omnimux-clip-stage .omnimux-clip-export-recipe-label {
    display: none;
  }
}
.omnimux-clip-stage[data-clip-mode="canvas"][data-visible="true"] {
  display: flex !important;
  pointer-events: auto !important;
}
html:not([data-dsh-product-stage]) .omnimux-clip-stage[data-clip-mode="canvas"][data-visible="true"] {
  display: flex !important;
  pointer-events: auto !important;
}
/* exempt-ui08: embedded editor return row, not a first-level page header.
   Keep it outside OpenReel's header: Electron marks that underlying header as
   a native drag region, which can swallow clicks on an overlapping sibling. */
.omnimux-clip-stage[data-clip-mode="canvas"] .omnimux-clip-stage-heading { /* exempt-ui08: 画布内浮层操作区标题，非页面标题栏 */
  display: none !important;
}
.omnimux-clip-stage[data-clip-mode="canvas"] [data-toolbar-section="left"],
.omnimux-clip-stage[data-clip-mode="canvas"] .openreel-toolbar-left {
  display: none !important;
}
.omnimux-clip-stage[data-clip-mode="canvas"] [data-toolbar-section="center"],
.omnimux-clip-stage[data-clip-mode="canvas"] .openreel-toolbar-center {
  display: none !important;
}
.omnimux-clip-stage[data-clip-mode="canvas"] [data-toolbar-section="right"],
.omnimux-clip-stage[data-clip-mode="canvas"] .openreel-toolbar-right {
  display: flex !important;
  margin-left: auto !important;
}
/* canvas 模式下隐藏媒体素材卡片上的生成 (KieAI/Sparkles) 图标按钮 */
.omnimux-clip-stage[data-clip-mode="canvas"] [data-action="kieai"],
.omnimux-clip-stage[data-clip-mode="canvas"] .openreel-media-kieai-btn {
  display: none !important;
}
.omnimux-clip-stage[data-clip-mode="standalone"] [data-toolbar-section="left"]:where(:not([data-toolbar-responsive="true"])),
.omnimux-clip-stage[data-clip-mode="standalone"] .openreel-toolbar-left:where(:not([data-toolbar-responsive="true"])) {
  display: flex !important;
}
.omnimux-clip-stage[data-clip-mode="standalone"] [data-toolbar-section="center"]:where(:not([data-toolbar-responsive="true"])),
.omnimux-clip-stage[data-clip-mode="standalone"] .openreel-toolbar-center:where(:not([data-toolbar-responsive="true"])) {
  display: flex !important;
}
.omnimux-clip-stage[data-clip-mode="standalone"] [data-toolbar-section="right"]:where(:not([data-toolbar-responsive="true"])),
.omnimux-clip-stage[data-clip-mode="standalone"] .openreel-toolbar-right:where(:not([data-toolbar-responsive="true"])) {
  display: flex !important;
}
@media (min-width: 1024px) {
  .omnimux-clip-stage[data-clip-mode="standalone"] [data-toolbar-section="center"][data-toolbar-responsive="true"],
  .omnimux-clip-stage[data-clip-mode="standalone"] .openreel-toolbar-center[data-toolbar-responsive="true"] {
    display: flex !important;
  }
}
.omnimux-clip-stage-header, /* exempt-ui08: 画布内浮层操作区，非页面标题栏 */
.omnimux-clip-stage[data-clip-mode="standalone"] .omnimux-clip-stage-header, /* exempt-ui08: 同上 */
.omnimux-clip-stage[data-clip-mode="canvas"] .omnimux-clip-stage-header { /* exempt-ui08: 同上 */
  display: none !important;
}
.omnimux-clip-stage-heading, /* exempt-ui08: 画布内浮层操作区标题，非页面标题栏 */
.omnimux-clip-stage-icon-btn,
.omnimux-clip-stage-save-btn,
.omnimux-clip-stage-save-status,
.omnimux-clip-stage[data-clip-mode="standalone"] .omnimux-clip-stage-heading, /* exempt-ui08: 同上 */
.omnimux-clip-stage[data-clip-mode="standalone"] .omnimux-clip-stage-icon-btn,
.omnimux-clip-stage[data-clip-mode="standalone"] .omnimux-clip-stage-save-btn,
.omnimux-clip-stage[data-clip-mode="standalone"] .omnimux-clip-stage-save-status {
  display: none !important;
}
.omnimux-clip-stage-body {
  flex: 1;
  min-height: 0;
  min-width: 0;
  position: relative;
  overflow: hidden;
  display: flex;
  flex-direction: column;
}
.omnimux-clip-stage-actions,
.omnimux-clip-stage[data-clip-mode="standalone"] .omnimux-clip-stage-actions {
  pointer-events: auto;
  flex: none;
  display: flex;
  align-items: center;
  gap: 8px;
  height: 32px;
}
.omnimux-clip-stage-close-btn {
  white-space: nowrap;
  -webkit-app-region: no-drag;
  pointer-events: auto;
}
.omnimux-clip-stage-save-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  height: 32px;
  padding: 0 12px;
  border-radius: 8px;
  font-size: 13px;
  font-weight: 500;
  line-height: 20px;
  box-sizing: border-box;
  cursor: pointer;
  background: var(--dsw-alias-bg-layer-1, rgba(255, 255, 255, 0.06));
  border: 1px solid var(--dsw-alias-border-l2, rgba(255, 255, 255, 0.14));
  color: var(--dsw-alias-label-primary, #ffffff);
  transition: background-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),
              border-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),
              opacity var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),
              transform var(--omnimux-motion-dur-press, 90ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
  user-select: none;
}
.omnimux-clip-stage-save-btn:hover:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-hover, rgba(255, 255, 255, 0.1));
  border-color: var(--dsw-alias-border-l3, rgba(255, 255, 255, 0.22));
}
.omnimux-clip-stage-save-btn:active:not(:disabled) {
  transform: scale(var(--omnimux-motion-press-scale, 0.96));
}
.omnimux-clip-stage-save-btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
@media (prefers-reduced-motion: reduce) {
  .omnimux-clip-stage-save-btn {
    transition: none;
  }
  .omnimux-clip-stage-save-btn:active:not(:disabled) {
    transform: none;
  }
}
.omnimux-clip-error-boundary {
  padding: 24px;
  color: var(--dsw-alias-label-primary);
  background: var(--dsw-alias-bg-base);
  height: 100%;
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  gap: 12px;
  align-items: flex-start;
  justify-content: center;
}
.omnimux-clip-error-title {
  margin: 0;
  font-size: 16px;
  color: var(--dsw-alias-state-error-primary);
}
.omnimux-clip-error-desc {
  margin: 0;
  font-size: 13px;
  color: var(--dsw-alias-label-secondary);
}
.omnimux-clip-error-details {
  max-width: 100%;
  font-size: 12px;
  color: var(--dsw-alias-label-secondary);
}
.omnimux-clip-error-summary {
  cursor: pointer;
}
.omnimux-clip-error-pre {
  margin-top: 8px;
  font-size: 12px;
  padding: 12px;
  border-radius: 8px;
  background: var(--dsw-alias-bg-mask-1);
  overflow: auto;
  white-space: pre-wrap;
  max-height: 180px;
}
`

export function injectClipStyles() {
  if (typeof document === 'undefined') return
  let style = document.getElementById(STYLES_ID)
  if (!(style instanceof HTMLStyleElement)) {
    style = document.createElement('style')
    style.id = STYLES_ID
    document.head.appendChild(style)
  }
  style.textContent = CLIP_CSS
}
