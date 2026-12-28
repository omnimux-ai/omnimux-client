import type { DispatchResult, WorkflowDispatcherDeps, WorkflowDispatchRequest } from '../dispatch.ts';
import type { WorkspaceStore } from '../../workspace/WorkspaceStore.ts';
import type { ProjectAssetsStore } from '../../workspace/ProjectAssetsStore.ts';
import { createDirectorRoutes } from '../directorRoutes.ts';
import { createDirectorAssistantRoutes } from '../directorAssistantRoutes.ts';
import { createDirectorOperationRoutes } from '../directorOperationRoutes.ts';

export interface DirectorRouteGroupDeps {
  store: WorkspaceStore;
  assetsStore: ProjectAssetsStore;
  getSeam?: WorkflowDispatcherDeps['getSeam'];
  directorOperations?: WorkflowDispatcherDeps['directorOperations'];
}

/**
 * Assemble director operation, assistant, and document routes in their
 * original dispatch order.
 */
export function createDirectorRouteGroup(deps: DirectorRouteGroupDeps) {
  const directorOperationRoutes = createDirectorOperationRoutes(deps.directorOperations);
  const directorAssistant = createDirectorAssistantRoutes({
    store: deps.store,
    assetsStore: deps.assetsStore,
    getSeam: deps.getSeam,
  });
  const directorRoutes = createDirectorRoutes(deps.store);

  async function tryHandle(method: string, path: string, req: WorkflowDispatchRequest): Promise<DispatchResult | null> {
    const fromOperation = await directorOperationRoutes.tryHandle(method, path, req);
    if (fromOperation) return fromOperation;
    const fromAssistant = await directorAssistant.tryHandle(method, path, req);
    if (fromAssistant) return fromAssistant;
    return await Promise.resolve(directorRoutes.tryHandle(method, path, req));
  }

  return { tryHandle };
}
