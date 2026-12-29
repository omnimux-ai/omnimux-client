/**
 * Portal root for full-viewport modal image-tool overlays.
 * Mounts directly under `document.body` so overlays center across the whole
 * window instead of clipping inside a sidebar-offset canvas stacking context.
 * Pair with the `wf-canvas-root` class on the backdrop element to inherit
 * `--wb-*` and `--dsw-*` canvas tokens.
 */
export function getImageToolOverlayPortalRoot(): HTMLElement | null {
  return typeof document !== 'undefined' ? document.body : null;
}
