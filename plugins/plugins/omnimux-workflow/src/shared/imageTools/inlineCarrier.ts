/**
 * Pure carrier taxonomy helpers for infinite-canvas image node tools.
 * Keeps modal exceptions explicit so inline canvas tools stay non-blocking.
 */

import type { ImageToolMode } from './types.ts';

export type ImageToolCarrier = 'idle' | 'modal' | 'inline';

export const IMAGE_TOOL_CARRIER_MAP: Readonly<Record<ImageToolMode, ImageToolCarrier>> = {
  idle: 'idle',
  customize: 'modal',
  lightbox: 'modal',
  crop: 'inline',
  annotate: 'inline',
  multi_angle: 'inline',
  relight: 'inline',
  emotion: 'inline',
  erase: 'inline',
  inpaint: 'inline',
  element_edit: 'inline',
  outpaint: 'inline',
  grid_split: 'inline',
  layer_separation: 'inline',
  hd_upscale: 'inline',
  remove_background: 'inline',
  remove_watermark: 'inline',
  lip_sync: 'inline',
};

/**
 * Modes whose UI has migrated off `ImageToolsOverlayHost` modal portals into
 * node-local `ImageNodeInlineToolHost` slots. Unmigrated modes keep using their
 * existing overlay until their dedicated PR flips them on.
 */
export const INLINE_MIGRATED_IMAGE_TOOL_MODES: ReadonlySet<ImageToolMode> = new Set<ImageToolMode>([
  'crop',
  'annotate',
  'grid_split',
  'element_edit',
  'erase',
  'inpaint',
  'remove_watermark',
  'outpaint',
  'multi_angle',
  'relight',
  'emotion',
  'layer_separation',
]);

export function isMigratedInlineImageToolMode(mode: ImageToolMode): boolean {
  return INLINE_MIGRATED_IMAGE_TOOL_MODES.has(mode);
}

export const INLINE_BOTTOM_PANEL_WIDTHS: Readonly<Partial<Record<ImageToolMode, number>>> = {
  element_edit: 480,
  inpaint: 480,
  outpaint: 480,
  multi_angle: 480,
  relight: 460,
  emotion: 528,
  layer_separation: 480,
};

export function resolveInlineBottomPanelWidth(mode: ImageToolMode): number | undefined {
  const width = INLINE_BOTTOM_PANEL_WIDTHS[mode];
  return typeof width === 'number' && Number.isFinite(width) && width > 0 ? width : undefined;
}

/**
 * Only global toolbar customization and fullscreen read-only lightbox preview
 * belong in fullscreen modal backdrops; all creative tools render on-canvas.
 */
export const IMAGE_MODAL_TOOL_MODES: ReadonlySet<ImageToolMode> = new Set<ImageToolMode>(
  (Object.keys(IMAGE_TOOL_CARRIER_MAP) as ImageToolMode[]).filter(
    (mode) => IMAGE_TOOL_CARRIER_MAP[mode] === 'modal',
  ),
);

export function resolveImageToolCarrier(mode: ImageToolMode): ImageToolCarrier {
  return IMAGE_TOOL_CARRIER_MAP[mode] ?? 'inline';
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
