/**
 * Decoded frame size for preview playback.
 *
 * The Program monitor paints into a canvas of at most PREVIEW_MAX_DIMENSION on its long edge, but a
 * mediabunny CanvasSink without a size hands back canvases at the SOURCE resolution: for 4K that is a
 * 33 MB canvas per pooled slot and another 33 MB ImageBitmap per layer per frame. Asking the sink for
 * the size the monitor can actually show cuts those 4x.
 *
 * `zoom` is the clip's own scale, so a clip scaled up 2x keeps twice the detail. Only one dimension is
 * returned: mediabunny derives the other from the aspect ratio (passing both would letterbox).
 *
 * `minZoom` (default 1: never decode below the monitor size) lets a layer shown small, such as a
 * picture-in-picture or split-screen panel at 25-50% scale, be decoded at a fraction of the monitor
 * size (a 0.5 floor uses 4x fewer pixels). Callers pass it only when `canDecodeBelowMonitorSize` holds.
 */
export function playbackSinkSize(
  displayWidth: number,
  displayHeight: number,
  previewLongEdge: number,
  zoom = 1,
  minZoom = 1,
): { width: number } | { height: number } | null {
  if (!(displayWidth > 0) || !(displayHeight > 0) || !(previewLongEdge > 0)) return null;
  const floor = Number.isFinite(minZoom) ? Math.min(1, Math.max(0.25, minZoom)) : 1;
  const safeZoom = Number.isFinite(zoom) ? Math.min(4, Math.max(floor, zoom)) : 1;
  const cap = Math.ceil(previewLongEdge * safeZoom);
  const long = Math.max(displayWidth, displayHeight);
  if (long <= cap) return null;
  return displayWidth >= displayHeight ? { width: cap } : { height: cap };
}

/** Never decode a layer below this fraction of the monitor size, however small it is shown. */
export const MIN_LAYER_DECODE_ZOOM = 0.5;

/**
 * True when a layer can be decoded below the monitor size without changing what it looks like: it is not animated
 * (a keyframed scale / crop would show detail the small decode no longer has), has no crop (a crop magnifies the
 * decoded region) and carries no effects (blur, glow, sharpen take radii in decoded pixels).
 */
export function canDecodeBelowMonitorSize(clip: {
  keyframes?: readonly unknown[];
  effects?: readonly unknown[];
  transform?: { crop?: unknown };
  emphasisAnimation?: { type?: string };
}): boolean {
  const hasEmphasis = Boolean(clip.emphasisAnimation?.type && clip.emphasisAnimation.type !== "none");
  return (clip.keyframes?.length ?? 0) === 0 && (clip.effects?.length ?? 0) === 0 && !clip.transform?.crop && !hasEmphasis;
}

/**
 * Resolves the concrete output sink dimensions matching mediabunny's single-axis scaling rule.
 * Used identically by `PlaybackCanvasStream` surface allocation and `estimatePlaybackDecoderBytes`.
 */
export function resolveSinkDimensions(
  displayWidth: number,
  displayHeight: number,
  sinkSize: { width: number } | { height: number } | null,
): { width: number; height: number } {
  if (!(displayWidth > 0) || !(displayHeight > 0)) {
    return { width: Math.max(1, Math.round(displayWidth || 1)), height: Math.max(1, Math.round(displayHeight || 1)) };
  }
  const aspect = displayWidth / displayHeight;
  if (!sinkSize) {
    return { width: Math.round(displayWidth), height: Math.round(displayHeight) };
  }
  if ("width" in sinkSize) {
    const width = Math.max(1, Math.round(sinkSize.width));
    return { width, height: Math.max(1, Math.round(width / aspect)) };
  }
  const height = Math.max(1, Math.round(sinkSize.height));
  return { width: Math.max(1, Math.round(height * aspect)), height };
}
