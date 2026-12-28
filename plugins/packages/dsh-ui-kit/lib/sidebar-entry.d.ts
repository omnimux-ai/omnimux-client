interface StageBox {
  top: number;
  left: number;
  width: number;
  height: number;
}
interface StageStore {
  getSnapshot: () => boolean;
  subscribe: (listener: () => void) => () => void;
  open: () => void;
  close: () => void;
  set: (next: boolean) => void;
  readBox: () => StageBox;
}
interface WorkbenchStageStoreOptions {
  tabId: string;
  title: string | (() => string);
  path?: string;
}
declare function createWorkbenchStageStore(options: WorkbenchStageStoreOptions): StageStore;
interface SidebarCoordinatorApi {
  register: (row: {
    id: string;
    rank: number;
    styles?: string;
    styleId?: string;
    kind?: 'inline';
    create: () => HTMLElement;
  }) => () => void;
}
type PluginAccess = 'offline' | 'cloud' | 'local';
interface SidebarEntryOptions {
  id: string;
  rank: number;
  label: string | (() => string);
  iconSvg: string;
  stageStore: StageStore;
  locale?: {
    subscribe?: (fn: () => void) => () => void;
  };
  customClassName?: string;
  datasetKey?: string;
  /** Optional extra marker attributes (e.g. `data-omnimux-esc-entry`) set with empty value. */
  extraDatasetKeys?: string[];
  /** When true, mirrors the resolved label onto `button.title` for native tooltip parity. */
  titleAttr?: boolean;
  /**
   * Access classification (default 'offline'):
   * - 'offline' / 'local': always visible, clicks open stage directly without auth gating
   * - 'cloud': cloud-dependent; always visible in sidebar, clicks trigger explicit auth gating
   */
  access?: PluginAccess;
  /** @deprecated use access instead */
  requireAuth?: boolean;
  authReason?: string | (() => string);
}
interface WorkbenchSidebarEntryOptions extends Omit<SidebarEntryOptions, 'stageStore'> {
  tabId: string;
  /** Optional workbench tab title resolver; defaults to `label`. */
  title?: string | (() => string);
  /** Optional workbench sentinel path forwarded to `createSidebarStore`. */
  path?: string;
}
interface OmnimuxAuthGlobal {
  isLoggedIn?: () => boolean;
  peekCache?: () => {
    ok?: boolean;
    body?: {
      logged_in?: boolean;
    };
  } | null;
  getSnapshot?: () => {
    phase?: string;
  };
  ensureLogin?: (opts: {
    reason?: string;
    kind?: 'nav' | 'write' | 'explicit';
    onSuccess?: () => void;
  }) => void;
  subscribe?: (fn: () => void) => () => void;
}
/**
 * Creates and mounts a standardized sidebar entry under the 新会话 button.
 * Uses idempotent activation (stageStore.open()) to guarantee persistent selection.
 */
declare function createSidebarEntry(options: SidebarEntryOptions): () => void;
/**
 * Convenience helper for Workbench Tab sidebar entries.
 * Wires `createWorkbenchStageStore` directly into `createSidebarEntry` so plugins
 * do not copy-paste `window.__omnimuxWorkbench` polling boilerplate.
 */
declare function createWorkbenchSidebarEntry(options: WorkbenchSidebarEntryOptions): () => void;
export { OmnimuxAuthGlobal, PluginAccess, SidebarCoordinatorApi, SidebarEntryOptions, WorkbenchSidebarEntryOptions, type WorkbenchStageStoreOptions, createSidebarEntry, createWorkbenchSidebarEntry, createWorkbenchStageStore };
//# sourceMappingURL=sidebar-entry.d.ts.map