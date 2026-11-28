/**
 * The card's own stylesheet, injected for exactly this plugin's lifetime.
 *
 * Plain prefixed class names rather than CSS Modules: the repository's module
 * pipeline is not published, so an out-of-tree package that wants a hashed class
 * map has to reproduce it. Colors come from `--dsw-alias-*` semantic tokens, so
 * the card follows the active palette with no theme branch of its own.
 */

import type { Context } from '@deepseek-ai/cordis'

const PLUGIN_ID = 'omnimux-viewer'

const SHEET = `
.dshview-card { display: flex; flex-direction: column; gap: 6px; margin: 2px 0; min-width: 0; }

.dshview-head {
  display: flex; align-items: center; gap: 6px; min-width: 0;
  padding: 2px 0; border: 0; background: transparent; text-align: left;
  color: var(--dsw-alias-label-secondary); font: inherit; font-size: 12px; line-height: 20px;
  cursor: pointer;
  transition: color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
}
.dshview-head:hover { color: var(--dsw-alias-label-primary); }
.dshview-headStatic { cursor: default; }
.dshview-headStatic:hover { color: var(--dsw-alias-label-secondary); }
.dshview-icon { flex: none; display: inline-flex; color: var(--dsw-alias-label-secondary); }
.dshview-kind { flex: none; color: var(--dsw-alias-label-primary); font-weight: 500; }
.dshview-path {
  min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  direction: rtl; text-align: left;
}
.dshview-meta { flex: none; color: var(--dsw-alias-label-tertiary, var(--dsw-alias-label-secondary)); }
.dshview-badge {
  flex: none; padding: 0 6px; border-radius: 999px; font-size: 11px; line-height: 16px;
  background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-secondary);
}

.dshview-body {
  display: flex; flex-direction: column; gap: 6px;
  padding: 8px; border-radius: 10px;
  border: 1px solid var(--dsw-alias-border-l1);
  background: var(--dsw-alias-bg-layer-1);
  min-width: 0; overflow: hidden;
  animation: dshview-enter var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)) forwards;
}

.dshview-imageButton {
  display: block; padding: 0; border: 0; background: transparent; cursor: zoom-in;
  line-height: 0; max-width: 100%;
  transition: transform var(--omnimux-motion-dur-press, 90ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
}
.dshview-imageButton:active {
  transform: scale(var(--omnimux-motion-press-scale-subtle, 0.985));
}
.dshview-image {
  display: block; max-width: 100%; max-height: 420px; width: auto; height: auto;
  border-radius: 6px; object-fit: contain;
  /* A transparent PNG on a themed panel is unreadable without a backdrop; the
     checkerboard is the conventional one and reads in both palettes. It is a
     device-independent pattern, not a brand colour. */
  --dshview-checker: rgb(128 128 128 / .16); /* exempt-ui03 neutral transparency checkerboard, palette-independent */
  background-color: var(--dsw-alias-bg-layer-2);
  background-image:
    linear-gradient(45deg, var(--dshview-checker) 25%, transparent 25%),
    linear-gradient(-45deg, var(--dshview-checker) 25%, transparent 25%),
    linear-gradient(45deg, transparent 75%, var(--dshview-checker) 75%),
    linear-gradient(-45deg, transparent 75%, var(--dshview-checker) 75%);
  background-size: 16px 16px;
  background-position: 0 0, 0 8px, 8px -8px, -8px 0;
}
.dshview-video {
  display: block; max-width: 100%; max-height: 420px; border-radius: 6px;
  /* Letterbox behind video is black by intent, in both palettes. */
  --dshview-video-backdrop: #000; /* exempt-ui03 video letterbox */
  background: var(--dshview-video-backdrop);
}
.dshview-audio { display: block; width: 100%; }
.dshview-frame {
  display: block; width: 100%; height: 460px; border: 0; border-radius: 6px;
  background: var(--dsw-alias-bg-layer-2);
}

.dshview-note { font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-secondary); }
.dshview-error { color: var(--dsw-alias-state-error-primary); }
.dshview-retry {
  align-self: flex-start; padding: 4px 10px; cursor: pointer; font: inherit; font-size: 12px;
  border: 1px solid var(--dsw-alias-border-l1); border-radius: 8px;
  background: transparent; color: var(--dsw-alias-state-error-primary);
  transition: background-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),
              border-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),
              transform var(--omnimux-motion-dur-press, 90ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
}
.dshview-retry:hover { background: var(--dsw-alias-bg-layer-2); }
.dshview-retry:active { transform: scale(var(--omnimux-motion-press-scale, 0.96)); }
.dshview-link {
  align-self: flex-start; font-size: 12px; color: var(--dsw-alias-brand-primary);
  text-decoration: none;
  transition: opacity var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
}
.dshview-link:hover { text-decoration: underline; }

.dshview-lightbox {
  position: fixed; inset: 0; z-index: 2000; display: flex;
  align-items: center; justify-content: center;
  padding: 32px; background: var(--dsw-alias-bg-mask-1); cursor: zoom-out;
  animation: dshview-enter var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)) forwards;
}
.dshview-lightboxImage {
  max-width: 100%; max-height: 100%; object-fit: contain; border-radius: 4px;
  animation: dshview-zoom var(--omnimux-motion-dur-base, 200ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)) forwards;
}
.dshview-lightboxClose {
  position: fixed; top: 16px; right: 16px; z-index: 2001;
  display: inline-flex; align-items: center; justify-content: center;
  width: 32px; height: 32px; padding: 0; border-radius: 999px;
  border: 1px solid var(--dsw-alias-border-l2); background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-primary); font-size: 18px; line-height: 1; cursor: pointer;
}
.dshview-lightboxClose:hover { background: var(--dsw-alias-bg-layer-3, var(--dsw-alias-bg-layer-2)); }

@keyframes dshview-enter {
  from { opacity: 0; }
  to { opacity: 1; }
}
@keyframes dshview-zoom {
  from { opacity: 0.94; transform: scale(0.975); }
  to { opacity: 1; transform: scale(1); }
}

@media (prefers-reduced-motion: reduce) {
  .dshview-body,
  .dshview-lightbox,
  .dshview-lightboxImage {
    animation: none;
  }
  .dshview-head,
  .dshview-imageButton,
  .dshview-retry,
  .dshview-link {
    transition: none;
  }
  .dshview-imageButton:active,
  .dshview-retry:active {
    transform: none;
  }
}
`

/**
 * Mount the card stylesheet for the owning plugin lifetime.
 * @param ctx - owning plugin context.
 */
export function installViewerStyles(ctx: Context): void {
  if (typeof document === 'undefined') return
  ctx.effect(() => {
    const tag = document.createElement('style')
    tag.dataset.plugin = PLUGIN_ID
    tag.dataset.pluginCss = `${PLUGIN_ID}/viewer-card.css`
    tag.textContent = SHEET
    document.head.appendChild(tag)
    return () => { tag.remove() }
  }, 'omnimux-viewer: card stylesheet')
}
