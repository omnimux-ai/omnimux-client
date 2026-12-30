/**
 * Pure carrier taxonomy helpers for infinite-canvas image node tools.
 * Keeps modal exceptions explicit so inline canvas tools stay non-blocking.
 */

import type { ImageToolMode } from './types.ts';

export type ImageToolCarrier = 'idle' | 'modal' | 'inline';

/**
 * Only global toolbar customization and fullscreen read-only lightbox preview
 * belong in fullscreen modal backdrops; all creative tools render on-canvas.
 */
export const IMAGE_MODAL_TOOL_MODES: ReadonlySet<ImageToolMode> = new Set<ImageToolMode>([
  'customize',
  'lightbox',
]);

export function resolveImageToolCarrier(mode: ImageToolMode): ImageToolCarrier {
  if (mode === 'idle') return 'idle';
  return IMAGE_MODAL_TOOL_MODES.has(mode) ? 'modal' : 'inline';
}

export function isInlineImageToolMode(mode: ImageToolMode): boolean {
  return resolveImageToolCarrier(mode) === 'inline';
}

const MIN_INLINE_PANEL_WIDTH = 320;
const INLINE_VIEWPORT_GUTTER = 24;

/**
 * Clamps a preferred screen-pixel width for node-anchored inline panels and
 * capsules so narrow viewports never clip or scroll horizontally.
 */
export function resolveInlinePanelWidth(preferredWidth: number, viewportWidth?: number): number {
  const safePreferred = Number.isFinite(preferredWidth) && preferredWidth > 0 ? preferredWidth : MIN_INLINE_PANEL_WIDTH;
  if (typeof viewportWidth === 'number' && Number.isFinite(viewportWidth) && viewportWidth > 0) {
    return Math.min(safePreferred, Math.max(MIN_INLINE_PANEL_WIDTH, viewportWidth - INLINE_VIEWPORT_GUTTER));
  }
  return safePreferred;
}
