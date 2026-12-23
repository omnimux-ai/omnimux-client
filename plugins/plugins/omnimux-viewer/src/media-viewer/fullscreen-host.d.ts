export function mountFullscreenPreviewHost(ctx: {
  effect?: (cb: () => unknown, label?: string) => unknown
  locale?: { bind?: (ns: string) => (key: string) => string }
}): void
