export const MEDIA_VIEWER_TAB_ID: string
export function mountLazyMediaViewerTab(
  ctx: {
    inject?: (deps: string[], cb: (inner: any) => void) => unknown
    get?: (name: string) => unknown
    effect?: (cb: () => unknown, label?: string) => unknown
    locale?: { bind?: (ns: string) => (key: string) => string }
  },
  loadStageChunk: () => Promise<{ MediaViewerTab?: any }>,
  getCachedStage: () => { MediaViewerTab?: any } | null,
): void
