import { WORKFLOW_API_ROUTES } from './api.ts';
import { request, type ApiResult } from './httpRequest.ts';
import type {
  IndexProjectAssetsPayload,
  MkdirProjectAssetsPayload,
  ProjectAssetsDocument,
  ProjectAssetsItem,
  SaveProjectAssetsPayload,
} from './projectAssets.ts';

export function getWorkspaceAssets(
  id: string,
  signal?: AbortSignal,
): Promise<ApiResult<{ assets: ProjectAssetsDocument }>> {
  return request<{ assets: ProjectAssetsDocument }>(
    WORKFLOW_API_ROUTES.workspaceAssets(encodeURIComponent(id)),
    { signal },
  );
}

export function saveWorkspaceAssets(
  id: string,
  payload: SaveProjectAssetsPayload,
): Promise<ApiResult<{ assets: ProjectAssetsDocument; current?: number }>> {
  return request<{ assets: ProjectAssetsDocument; current?: number }>(
    WORKFLOW_API_ROUTES.workspaceAssets(encodeURIComponent(id)),
    { method: 'PUT', body: payload },
  );
}

export function mkdirWorkspaceAsset(
  id: string,
  payload: MkdirProjectAssetsPayload,
): Promise<ApiResult<{ assets: ProjectAssetsDocument; current?: number }>> {
  return request<{ assets: ProjectAssetsDocument; current?: number }>(
    WORKFLOW_API_ROUTES.workspaceAssetsMkdir(encodeURIComponent(id)),
    { method: 'POST', body: payload },
  );
}

export function ingestWorkspaceAssets(
  id: string,
  payload: IndexProjectAssetsPayload,
): Promise<ApiResult<{ assets: ProjectAssetsDocument; ingested?: ProjectAssetsItem[]; current?: number; error?: string; message?: string }>> {
  return request<{ assets: ProjectAssetsDocument; ingested?: ProjectAssetsItem[]; current?: number; error?: string; message?: string }>(
    WORKFLOW_API_ROUTES.workspaceAssetsIngest(encodeURIComponent(id)),
    { method: 'POST', body: payload },
  );
}

export function indexWorkspaceAssets(
  id: string,
  payload: IndexProjectAssetsPayload,
): Promise<ApiResult<{ assets: ProjectAssetsDocument; ingested?: ProjectAssetsItem[]; current?: number; error?: string; message?: string }>> {
  return ingestWorkspaceAssets(id, payload);
}

export function instantiateWorkspaceAssets(
  id: string,
  payload: { globalSubjectId: string; fileIds?: string[]; parentId?: string | null; expectedRev?: number },
): Promise<ApiResult<{ assets: ProjectAssetsDocument; current?: number }>> {
  return request<{ assets: ProjectAssetsDocument; current?: number }>(
    WORKFLOW_API_ROUTES.workspaceAssetsInstantiate(encodeURIComponent(id)),
    { method: 'POST', body: payload },
  );
}

export function promoteWorkspaceAsset(
  id: string,
  payload: { relative_path: string; name: string; type?: string },
): Promise<ApiResult<{ asset: unknown }>> {
  return request<{ asset: unknown }>(
    WORKFLOW_API_ROUTES.workspaceAssetsPromote(encodeURIComponent(id)),
    { method: 'POST', body: payload },
  );
}
