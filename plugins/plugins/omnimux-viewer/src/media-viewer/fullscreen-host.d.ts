export function mountLazyFullscreenPreviewHost(
  ctx: {
    effect?: (cb: () => unknown, label?: string) => unknown
    locale?: { bind?: (ns: string) => (key: string) => string }
  },
  loadStageChunk: () => Promise<{ FullscreenImagePreview?: any }>,
): void
