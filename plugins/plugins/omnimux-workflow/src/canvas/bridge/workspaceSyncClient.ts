/**
 * Client transport helpers for multi-agent canvas sync (PATCH incremental save,
 * pre-merge history list/restore, and real-time EventSource updates).
 *
 * Kept separate from `./apiClient` so isolated Node VM unit tests that mock
 * only `./apiClient` keep their exact existing boundary contract.
 */
import { request, type ApiResult } from '../../shared/httpRequest.ts';
import { WORKFLOW_API_ROUTES } from '../../shared/api.ts';
import type {
  WorkspaceEventPayload,
  WorkspaceHistoryRestoreResult,
  WorkspaceHistorySummary,
  WorkspacePatchPayload,
  WorkspacePatchResult,
} from '../../shared/canvasTypes.ts';

export interface WorkspacePatchErrorBody {
  error?: string;
  message?: string;
  current?: number;
  details?: Record<string, unknown>;
}

export function patchWorkspace(
  id: string,
  payload: WorkspacePatchPayload,
): Promise<ApiResult<WorkspacePatchResult & WorkspacePatchErrorBody>> {
  return request<WorkspacePatchResult & WorkspacePatchErrorBody>(
    WORKFLOW_API_ROUTES.workspace(encodeURIComponent(id)),
    { method: 'PATCH', body: payload },
  );
}

export function listWorkspaceHistory(
  id: string,
): Promise<ApiResult<{ snapshots: WorkspaceHistorySummary[]; currentVersion: number }>> {
  return request<{ snapshots: WorkspaceHistorySummary[]; currentVersion: number }>(
    WORKFLOW_API_ROUTES.workspaceHistory(encodeURIComponent(id)),
  );
}

export function restoreWorkspaceHistory(
  id: string,
  snapshotId: string,
): Promise<ApiResult<WorkspaceHistoryRestoreResult & WorkspacePatchErrorBody>> {
  return request<WorkspaceHistoryRestoreResult & WorkspacePatchErrorBody>(
    WORKFLOW_API_ROUTES.workspaceHistoryRestore(encodeURIComponent(id), encodeURIComponent(snapshotId)),
    { method: 'POST', body: {} },
  );
}

export interface WorkspaceEventsSubscriptionOptions {
  onConnectionChange?: (connected: boolean) => void;
}

export function subscribeWorkspaceEvents(
  workspaceId: string,
  onUpdate: (event: { version?: number; payload?: WorkspaceEventPayload }) => void,
  opts: WorkspaceEventsSubscriptionOptions = {},
): () => void {
  if (!workspaceId || typeof EventSource !== 'function') {
    opts.onConnectionChange?.(false);
    return () => {};
  }
  const url = WORKFLOW_API_ROUTES.workspaceEvents(encodeURIComponent(workspaceId));
  let source: EventSource;
  try {
    source = new EventSource(url);
  } catch (error) {
    console.debug(
      '[omnimux-workflow/sse] EventSource initialization failed:',
      error instanceof Error ? error.message : String(error),
    );
    opts.onConnectionChange?.(false);
    return () => {};
  }

  const parseVersion = (raw: string): { version?: number; payload?: WorkspaceEventPayload } => {
    try {
      const parsed = JSON.parse(raw) as Partial<WorkspaceEventPayload>;
      if (parsed && typeof parsed.version === 'number' && Number.isSafeInteger(parsed.version)) {
        return { version: parsed.version, payload: parsed as WorkspaceEventPayload };
      }
    } catch (error) {
      console.debug(
        '[omnimux-workflow/sse] failed to parse workspace event payload:',
        error instanceof Error ? error.message : String(error),
      );
    }
    return {};
  };

  const handleOpen = () => opts.onConnectionChange?.(true);
  const handleError = () => opts.onConnectionChange?.(false);
  const handleReady = (event: MessageEvent<string>) => {
    opts.onConnectionChange?.(true);
    const parsed = parseVersion(typeof event.data === 'string' ? event.data : '');
    if (parsed.version !== undefined) onUpdate(parsed);
  };
  const handleUpdated = (event: MessageEvent<string>) => {
    opts.onConnectionChange?.(true);
    onUpdate(parseVersion(typeof event.data === 'string' ? event.data : ''));
  };

  source.addEventListener('open', handleOpen);
  source.addEventListener('error', handleError);
  source.addEventListener('ready', handleReady as EventListener);
  source.addEventListener('workspace_updated', handleUpdated as EventListener);

  return () => {
    source.removeEventListener('open', handleOpen);
    source.removeEventListener('error', handleError);
    source.removeEventListener('ready', handleReady as EventListener);
    source.removeEventListener('workspace_updated', handleUpdated as EventListener);
    source.close();
    opts.onConnectionChange?.(false);
  };
}
