export interface RendererSize {
  readonly width: number;
  readonly height: number;
}

/**
 * Resize the renderer only when its tracked backing size differs from the target
 * dimensions. React/layout effects update the DOM `<canvas>` before passive
 * effects run, so comparing `canvas.width` to `previewRes.width` always skips
 * the renderer resize.
 */
export function syncRendererDimensions(
  renderer: { resize(width: number, height: number): void } | null,
  currentSize: RendererSize | null,
  targetWidth: number,
  targetHeight: number,
): RendererSize | null {
  if (!renderer || !(targetWidth > 0) || !(targetHeight > 0)) {
    return currentSize;
  }
  if (
    currentSize &&
    currentSize.width === targetWidth &&
    currentSize.height === targetHeight
  ) {
    return currentSize;
  }
  renderer.resize(targetWidth, targetHeight);
  return { width: targetWidth, height: targetHeight };
}
