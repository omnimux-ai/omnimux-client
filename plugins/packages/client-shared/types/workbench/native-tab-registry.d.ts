export interface NativeTabOverlayEntry {
  title?: string;
  meta?: Record<string, unknown>;
  navigationRevision: number;
}

export interface NativeTabNavigation {
  address?: string;
  params?: Record<string, unknown>;
  revision?: number;
}

export interface NativeTabOverlayStore {
  get(tabId: string | undefined, sessionId?: string): NativeTabOverlayEntry | undefined;
  getMetaRevision?(tabId: string | undefined, sessionId?: string): number;
  subscribe(listener: () => void): () => void;
  syncFromNavigation(tabId: string, navigation?: NativeTabNavigation, signal?: AbortSignal, sessionId?: string): boolean;
  updateTab(tabId: string, patch: { title?: string; meta?: Record<string, unknown> }, sessionId?: string): boolean;
  delete(tabId: string, sessionId?: string): boolean;
  clear(): void;
}

export interface NativeWorkbenchTabDescriptor {
  id: string;
  title: string | ((seed?: Record<string, unknown>) => string);
  icon?: ((size: number) => unknown) | unknown;
  order?: number;
  hidden?: boolean;
  single?: boolean;
  multiple?: boolean;
  dedupeKey?: (tab: { id?: string; meta?: Record<string, unknown> }) => string | undefined;
  /**
   * Keep the tab body mounted while hidden. Defaults to `false` so inactive
   * plugin tabs release DOM, canvas, and media memory; opt in with `true` only
   * when React unmount cannot safely interrupt active work.
   */
  keepMounted?: boolean;
  guide?: readonly Record<string, unknown>[];
  component: (props: Record<string, unknown>) => unknown;
}

export interface NativeWorkbenchTabContext {
  sidebarRightTabs: {
    register(definition: Record<string, unknown>): () => void;
  };
  slots: {
    inject(name: string, cb: () => () => void): () => void;
    register(opts: Record<string, unknown>, component: (props: Record<string, unknown>) => unknown): () => void;
  };
  locale?: {
    subscribe?(listener: () => void): () => void;
    getSnapshot?(): { active?: string } | undefined;
    getLocale?(): { active?: string } | undefined;
  };
}

export declare function createNativeTabOverlayStore(): NativeTabOverlayStore;
export declare function resolveNativeTabTitle(
  title: string | ((seed?: Record<string, unknown>) => string) | undefined,
  seed?: Record<string, unknown>,
  fallback?: string,
): string;
export declare function registerNativeWorkbenchTab(
  ctx: NativeWorkbenchTabContext,
  descriptor: NativeWorkbenchTabDescriptor,
): () => void;
