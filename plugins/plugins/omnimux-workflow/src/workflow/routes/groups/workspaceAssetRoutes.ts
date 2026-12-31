import type { DispatchResult, WorkflowDispatcherDeps, WorkflowDispatchRequest } from '../dispatch.ts';
import type { WorkspaceStore } from '../../workspace/WorkspaceStore.ts';
import type { ProjectAssetsStore } from '../../workspace/ProjectAssetsStore.ts';
import type { ProjectStore } from '../../../projects/ProjectStore.ts';
import type { SessionPageStore } from '../../../projects/SessionPageStore.ts';
import type { AssetTrashLike } from '../../trash.ts';
import type { GenerationGateway } from '../../seam/gateway.ts';
import type { ExecutionManager } from '../../execution/ExecutionManager.ts';
import type { TemplateStore } from '../../templates/TemplateStore.ts';
import type { ResolveCanvasProject, ResolveProjectMedia } from '../../../projects/mediaRevision.ts';
import { createTableRoutes } from '../tableRoutes.ts';
import { createMediaRelinkRoutes } from '../mediaRelinkRoutes.ts';
import { createMediaRelinkService } from '../../media/mediaRelinkService.ts';
import { createWorkspaceRoutes } from '../workspaceRoutes.ts';
import { createProjectAssetsRoutes } from '../projectAssetsRoutes.ts';
import { createNodeFileRevealRoutes } from '../nodeFileRevealRoutes.ts';
import { createTemplateRoutes } from '../templateRoutes.ts';
import { createExecutionRoutes } from '../executionRoutes.ts';
import { createLocalFileRoutes } from '../localFileRoutes.ts';
import { createMediaRoutes } from '../mediaRoutes.ts';

export interface WorkspaceAssetRouteGroupDeps {
  store: WorkspaceStore;
  projectStore: ProjectStore;
  sessionPageStore?: SessionPageStore;
  emitHubEvent?: (event: { type: string; payload: Record<string, unknown> }) => void;
  getAssetTrash?: () => AssetTrashLike | undefined;
  assetsStore: ProjectAssetsStore;
  mediaDir: string;
  gateway: GenerationGateway;
  executionManager: ExecutionManager;
  picker?: WorkflowDispatcherDeps['picker'];
  templates?: TemplateStore;
  getSeam?: WorkflowDispatcherDeps['getSeam'];
  resolveAssetsRoot: (workspaceId: string) => { path: string } | null;
  ensureProjectRoot: (workspaceId: string) => Promise<void>;
  media?: {
    resolveFile: ResolveProjectMedia;
    resolveProject: ResolveCanvasProject;
  };
  tryCapabilities: (method: string, path: string, req: WorkflowDispatchRequest) => DispatchResult | null | Promise<DispatchResult | null>;
}

/**
 * Assemble workspace, assets, template, execution, capabilities, local-file,
 * and media routes in their original dispatch order.
 */
export function createWorkspaceAssetRouteGroup(deps: WorkspaceAssetRouteGroupDeps) {
  const tableRoutes = createTableRoutes(deps.store);
  const mediaRelinkService = createMediaRelinkService({
    store: deps.store,
    assetsStore: deps.assetsStore,
    resolveAssetsRoot: deps.resolveAssetsRoot,
  });
  const mediaRelinkRoutes = createMediaRelinkRoutes(mediaRelinkService);
  const workspaceRoutes = createWorkspaceRoutes(deps.store, deps.projectStore, {
    sessionPageStore: deps.sessionPageStore,
    emitHubEvent: deps.emitHubEvent,
    getAssetTrash: deps.getAssetTrash,
  });
  const projectAssetsRoutes = createProjectAssetsRoutes(
    deps.assetsStore,
    {},
    deps.ensureProjectRoot,
    deps.media,
  );
  const nodeFileRevealRoutes = createNodeFileRevealRoutes(deps.store, deps.assetsStore, { mediaDir: deps.mediaDir });
  const templateRoutes = createTemplateRoutes(deps.templates);
  const executionRoutes = createExecutionRoutes({
    store: deps.store,
    mediaDir: deps.mediaDir,
    resolveProjectFile: (workspaceId, relativePath) => deps.assetsStore.resolveProjectFile(workspaceId, relativePath),
    executionManager: deps.executionManager,
    resolveAssetsRoot: deps.resolveAssetsRoot,
    getCatalog: async () => (await deps.gateway.capabilities()) as import('../../../shared/api.ts').CapabilityCatalog,
  });
  const localFileRoutes = createLocalFileRoutes({
    ...(deps.picker ? { picker: deps.picker } : {}),
    getService: deps.getSeam,
  });
  const mediaRoutes = createMediaRoutes(deps.mediaDir);

  async function tryHandle(method: string, path: string, req: WorkflowDispatchRequest): Promise<DispatchResult | null> {
    const fromTable = await Promise.resolve(tableRoutes.tryHandle(method, path, req));
    if (fromTable) return fromTable;
    const fromMediaRelink = await Promise.resolve(mediaRelinkRoutes.tryHandle(method, path, req));
    if (fromMediaRelink) return fromMediaRelink;
    const fromWorkspace = await Promise.resolve(workspaceRoutes.tryHandle(method, path, req));
    if (fromWorkspace) return fromWorkspace;
    const fromProjectAssets = await Promise.resolve(projectAssetsRoutes.tryHandle(method, path, req));
    if (fromProjectAssets) return fromProjectAssets;
    const fromNodeFileReveal = await Promise.resolve(nodeFileRevealRoutes.tryHandle(method, path, req));
    if (fromNodeFileReveal) return fromNodeFileReveal;
    const fromTemplates = await Promise.resolve(templateRoutes.tryHandle(method, path, req));
    if (fromTemplates) return fromTemplates;
    const fromExecution = await Promise.resolve(executionRoutes.tryHandle(method, path, req));
    if (fromExecution) return fromExecution;
    const fromCapabilities = await Promise.resolve(deps.tryCapabilities(method, path, req));
    if (fromCapabilities) return fromCapabilities;
    const fromLocalFile = await Promise.resolve(localFileRoutes.tryHandle(method, path, req));
    if (fromLocalFile) return fromLocalFile;
    return await Promise.resolve(mediaRoutes.tryHandle(method, path, req));
  }

  return { tryHandle };
}
