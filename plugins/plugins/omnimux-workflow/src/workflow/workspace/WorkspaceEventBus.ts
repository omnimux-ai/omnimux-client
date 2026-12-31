/**
 * Per-workspace in-process event bus broadcasting committed canvas mutations
 * to live SSE subscribers without failing or slowing store writes.
 */
import type { WorkspaceEventPayload } from '../../shared/canvasTypes.ts';

export type WorkspaceEventListener = (event: WorkspaceEventPayload) => void;

export interface WorkspaceEventBus {
  subscribe(workspaceId: string, listener: WorkspaceEventListener): () => void;
  emit(event: WorkspaceEventPayload): void;
  listenerCount(workspaceId?: string): number;
}

export function createWorkspaceEventBus(): WorkspaceEventBus {
  const byWorkspace = new Map<string, Set<WorkspaceEventListener>>();

  return {
    subscribe(workspaceId: string, listener: WorkspaceEventListener): () => void {
      let listeners = byWorkspace.get(workspaceId);
      if (!listeners) {
        listeners = new Set();
        byWorkspace.set(workspaceId, listeners);
      }
      listeners.add(listener);
      return () => {
        const current = byWorkspace.get(workspaceId);
        if (!current) return;
        current.delete(listener);
        if (current.size === 0) {
          byWorkspace.delete(workspaceId);
        }
      };
    },

    emit(event: WorkspaceEventPayload): void {
      const listeners = byWorkspace.get(event.workspaceId);
      if (!listeners || listeners.size === 0) return;
      for (const listener of [...listeners]) {
        try {
          listener(event);
        } catch (error) {
          console.debug(
            '[omnimux-workflow/events] workspace listener failed:',
            error instanceof Error ? error.message : String(error),
          );
        }
      }
    },

    listenerCount(workspaceId?: string): number {
      if (workspaceId !== undefined) {
        return byWorkspace.get(workspaceId)?.size ?? 0;
      }
      let total = 0;
      for (const listeners of byWorkspace.values()) {
        total += listeners.size;
      }
      return total;
    },
  };
}
