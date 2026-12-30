/**
 * Workflow canvas rewind checkpoint provider.
 *
 * Captures canvas snapshots linked to the current session (project pages,
 * workspace-path canvas, and session-hashed canvas) and restores them by
 * advancing the workspace snapshot version monotonically so open editors
 * reconcile cleanly without overwriting history.
 */

import type { CanvasWorkspaceSnapshot } from '../shared/canvasTypes.ts';
import { sessionToWorkspaceId, workspacePathToCanvasId } from '../shared/sessionWorkspaceId.ts';
import type { ProjectStore } from '../projects/ProjectStore.ts';
import type { WorkspaceStore } from './workspace/WorkspaceStore.ts';

export interface RewindCheckpointEntry {
  providerId: string;
  kind: string;
  artifactId: string;
  title: string;
  meta: {
    version: number;
    nodeCount: number;
    edgeCount: number;
    sessionHashed: boolean;
  };
  payload: {
    name: string;
    nodes: CanvasWorkspaceSnapshot['nodes'];
    edges: CanvasWorkspaceSnapshot['edges'];
    settings: CanvasWorkspaceSnapshot['settings'];
  };
}

export interface WorkflowRewindProviderDeps {
  store: Pick<WorkspaceStore, 'get' | 'save'>;
  projectStore: Pick<ProjectStore, 'findByRoot'>;
  readSessionWorkspaceDir?: (sessionId: string) => string | undefined;
  getHubEvents?: () => { emit?: (event: { type: string; payload?: unknown }) => void } | undefined;
}

function collectCandidateWorkspaceIds(
  deps: WorkflowRewindProviderDeps,
  sessionId: string,
  cwd?: string,
): { ids: string[]; sessionHashedId: string | undefined } {
  const effectiveCwd = (typeof cwd === 'string' && cwd.trim())
    ? cwd.trim()
    : deps.readSessionWorkspaceDir?.(sessionId);
  const sessionHashedId = sessionToWorkspaceId(sessionId);
  const candidates = new Set<string>();

  if (effectiveCwd) {
    try {
      const project = deps.projectStore.findByRoot(effectiveCwd);
      if (project?.pages) {
        for (const page of project.pages) {
          if (page?.canvasWorkspaceId) candidates.add(page.canvasWorkspaceId);
        }
      }
    } catch (error) {
      console.debug(
        '[omnimux-workflow/rewind] project lookup skipped:',
        error instanceof Error ? error.message : String(error),
      );
    }
    const pathWsId = workspacePathToCanvasId(effectiveCwd);
    if (pathWsId) candidates.add(pathWsId);
  }

  if (sessionHashedId) candidates.add(sessionHashedId);
  return { ids: [...candidates], sessionHashedId };
}

export function createWorkflowRewindProvider(deps: WorkflowRewindProviderDeps) {
  return {
    id: 'omnimux-workflow',
    kind: 'workflow-canvas',

    capture({ sessionId, cwd }: { sessionId: string; cwd?: string }) {
      const { ids, sessionHashedId } = collectCandidateWorkspaceIds(deps, sessionId, cwd);
      const captured: Array<{
        artifactId: string;
        title: string;
        meta: RewindCheckpointEntry['meta'];
        payload: RewindCheckpointEntry['payload'];
      }> = [];

      for (const workspaceId of ids) {
        let snapshot: CanvasWorkspaceSnapshot;
        try {
          snapshot = deps.store.get(workspaceId);
        } catch {
          continue;
        }
        captured.push({
          artifactId: workspaceId,
          title: snapshot.name,
          meta: {
            version: snapshot.version,
            nodeCount: snapshot.nodes.length,
            edgeCount: snapshot.edges.length,
            sessionHashed: workspaceId === sessionHashedId,
          },
          payload: {
            name: snapshot.name,
            nodes: structuredClone(snapshot.nodes),
            edges: structuredClone(snapshot.edges),
            settings: structuredClone(snapshot.settings),
          },
        });
      }

      return captured;
    },

    describeDiff(entry: RewindCheckpointEntry) {
      let current: CanvasWorkspaceSnapshot;
      try {
        current = deps.store.get(entry.artifactId);
      } catch {
        return {
          kind: 'workflow-canvas',
          id: entry.artifactId,
          title: entry.title,
          available: false,
          changed: false,
        };
      }
      const targetVersion = Number(entry.meta?.version ?? 0);
      const targetNodeCount = Number(entry.meta?.nodeCount ?? 0);
      const targetEdgeCount = Number(entry.meta?.edgeCount ?? 0);
      const changed = (
        current.version !== targetVersion
        || current.nodes.length !== targetNodeCount
        || current.edges.length !== targetEdgeCount
      );
      return {
        kind: 'workflow-canvas',
        id: entry.artifactId,
        title: current.name || entry.title,
        available: true,
        changed,
        fromVersion: current.version,
        toVersion: targetVersion,
        currentNodeCount: current.nodes.length,
        targetNodeCount,
        nodeDelta: current.nodes.length - targetNodeCount,
      };
    },

    restore(entry: RewindCheckpointEntry, ctx: { sessionId?: string; childSessionId?: string }) {
      const current = deps.store.get(entry.artifactId);
      const saved = deps.store.save(entry.artifactId, {
        name: entry.payload.name,
        nodes: structuredClone(entry.payload.nodes),
        edges: structuredClone(entry.payload.edges),
        settings: structuredClone(entry.payload.settings),
        expectedVersion: current.version,
      });
      deps.getHubEvents?.()?.emit?.({
        type: 'omnimux:workflow:workspace-restored',
        payload: {
          workspaceId: entry.artifactId,
          version: saved.snapshot.version,
          sessionId: ctx.childSessionId || ctx.sessionId,
        },
      });
      return {
        kind: 'workflow-canvas',
        id: entry.artifactId,
        title: saved.snapshot.name,
        newVersion: saved.snapshot.version,
        sessionHashed: Boolean(entry.meta?.sessionHashed),
      };
    },
  };
}
