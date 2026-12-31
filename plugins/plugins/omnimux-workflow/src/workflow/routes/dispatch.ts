/**
 * Shared dispatch DTOs for the workflow HTTP dispatcher.
 * Handlers return null when they do not own the request.
 */
import type { ExecutionManager, ExecutionEventLogEntry } from '../execution/ExecutionManager';
import type { HeadlessExecutionSeam } from '../execution/HeadlessExecutionSeam';
import type { ExecutionContext } from '../execution/ExecutionContext';
import type { GenerationGateway } from '../seam/gateway';
import type { WorkspaceStore } from '../workspace/WorkspaceStore';
import type { ProjectAssetsStore } from '../workspace/ProjectAssetsStore';
import type { TemplateStore } from '../templates/TemplateStore.ts';
import type { ProjectStore } from '../../projects/ProjectStore';
import type { SessionPageStore } from '../../projects/SessionPageStore';
import type { AssetTrashLike } from '../trash.ts';

import type { WorkflowImportSelection } from '../library/importSelection.ts';
import type { GenerationPreferencesStore } from '../workspace/GenerationPreferencesStore.ts';

export interface WorkflowDispatcherDeps {
  generationPreferences?: GenerationPreferencesStore;
  /** Lazy neutral seam lookup; no provider clients in workflow. */
  getSeam?: (name: string) => unknown;
  /** Injected fetcher for media downloads (tests). */
  fetcher?: typeof fetch;
  store: WorkspaceStore;
  directorOperations?: import('../director/directorOperations.ts').DirectorOperations;
  directorSessionFactory?: import('../director/directorSession.ts').DirectorSessionFactory;
  gateway: GenerationGateway;
  mediaDir: string;
  executionManager: ExecutionManager;
  /** Workflow-host app execution fallback when the omnimux-apps bridge is absent. */
  headlessSeam?: HeadlessExecutionSeam;
  /** Override the default videos library (tests). */
  libraryRoot?: string;
  /** Injected native picker (tests). Production: hub `nativeFilePicker` seam via `getSeam`. */
  picker?: (kind: string) => Promise<{ path: string | null; paths: string[] }>;
  templates?: TemplateStore;
  /** Caller override whose file resolver is authoritative. */
  assetsStore?: ProjectAssetsStore;
  /** Host-owned asset ledger with the default project and free-canvas roots. */
  builtInAssetsStore?: ProjectAssetsStore;
  /** Same ProjectStore as mountWorkflowHost — avoid a second libraryRoot. */
  projectStore?: ProjectStore;
  /** Host-owned per-session active creation page bindings. */
  sessionPageStore?: SessionPageStore;
  /** Optional Hub event emitter for broadcasting session page updates. */
  emitHubEvent?: (event: { type: string; payload: Record<string, unknown> }) => void;
  /** Optional Hub unified Asset Trash seam. */
  getAssetTrash?: () => AssetTrashLike | undefined;
  /** Project root for asset writes and a dispatcher-created store's media reads. */
  resolveAssetsRoot?: (workspaceId: string) => { path: string } | null;
  /**
   * 会话 id → 工作区目录（宿主 `agents` 服务的会话 `header.cwd`）。
   * 用于按会话解析/登记所属项目（Issue #2104）；不可用时路由降级为 unknown-session。
   */
  resolveSessionWorkspaceDir?: (sessionId: string) => string | undefined;
  /** ComfyUI 托管后端（Issue #3690 M2a）：安装/启动/状态。缺省即不挂该组路由。 */
  comfyBackend?: import('../comfyBackend/service.ts').ComfyBackendService;
}

export interface WorkflowDispatchRequest {
  method: string;
  url: string;
  origin?: string;
  referer?: string;
  secFetchSite?: string;
  host?: string;
  secure?: boolean;
  body?: unknown;
  range?: string;
  signal?: AbortSignal;
  /** The raw HTTP adapter verifies a media revision on the descriptor it streams. */
  streamFiles?: boolean;
  /** Authorization emitted by the native picker or trusted browser Host. */
  importSelection?: WorkflowImportSelection;
  /** Set only by the authenticated raw HTTP adapter, never an Agent argument. */
  browserOwner?: string;
  directorSession?: import('../director/directorSession.ts').DirectorSessionContext;
  directorTaskScope?: () => string | null;
  directorTaskOwner?: () => string | null;
}

export type DispatchResult =
  | { status: number; body?: unknown }
  | { status: number; body?: unknown; rawJson: Buffer; etag?: string; cacheControl?: string }
  | { status: number; file: string; name?: string; canonical?: boolean; mediaDigest?: string }
  | { status: number; sse: { context: ExecutionContext; eventLog: ExecutionEventLogEntry[] } }
  | {
    status: number;
    workspaceSse: {
      workspaceId: string;
      currentVersion: number;
      events: import('../workspace/WorkspaceEventBus.ts').WorkspaceEventBus;
    };
  };

export type RouteTry = (
  method: string,
  path: string,
  req: WorkflowDispatchRequest,
) => DispatchResult | null | Promise<DispatchResult | null>;

export const notFound = (): DispatchResult => ({
  status: 404,
  body: { error: 'not-found', message: 'unknown route' },
});
