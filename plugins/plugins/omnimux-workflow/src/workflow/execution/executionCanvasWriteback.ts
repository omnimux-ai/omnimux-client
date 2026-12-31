/**
 * Authoritative Host writeback of terminal node execution outcomes into WorkspaceStore.
 *
 * Keeps `canvas.json` converged when the client SSE stream disconnects or the
 * tab unmounts before a run finishes, while guarding against deleted nodes,
 * stale older runs, and unnecessary version bumps.
 */
import {
  applyDataPatch,
  buildNodeCompletedPatch,
  buildNodeFailedPatch,
  buildNodeSkippedPatch,
  executionIdFromTaskId,
  type ExecutionNodeOutput,
} from '../../shared/executionOutcomePatch.ts';
import { canonicalJson } from '../../shared/validation/compatKernel.ts';
import { WorkflowStoreError } from '../workspace/WorkflowStoreError.ts';
import type { WorkspaceStore } from '../workspace/WorkspaceStore.ts';
import { loadExecutionRecord } from './executionStore.ts';
import type { ExecutionEntry } from './executionTypes.ts';
import { createWorkflowLogger } from './logger.ts';

const logger = createWorkflowLogger('ExecutionCanvasWriteback');

export type NodeOutcomeWriteback =
  | { nodeId: string; status: 'completed'; output: ExecutionNodeOutput }
  | { nodeId: string; status: 'error'; error: string }
  | { nodeId: string; status: 'skipped'; onlyIfInFlight: true };

export interface ExecutionCanvasWritebackDeps {
  workspaceStore?: Pick<WorkspaceStore, 'get'> & Partial<Pick<WorkspaceStore, 'save'>>;
  executionsDir: string;
  entries: Map<string, ExecutionEntry>;
}

export interface ExecutionCanvasWritebackResult {
  version: number;
  updatedNodeIds: string[];
}

function isNewerRun(
  candidate: { createdAt: string; startedAt: number | null },
  target: { createdAt: string; startedAt: number | null },
): boolean {
  if (candidate.createdAt !== target.createdAt) {
    return candidate.createdAt > target.createdAt;
  }
  return (candidate.startedAt ?? 0) > (target.startedAt ?? 0);
}

function hasNewerInMemoryRunForNode(
  entries: Map<string, ExecutionEntry>,
  entry: ExecutionEntry,
  nodeId: string,
): boolean {
  const workspaceId = entry.context.workflowId;
  const selfId = entry.context.id;
  for (const other of entries.values()) {
    if (other.context.id === selfId || other.context.workflowId !== workspaceId) continue;
    const touchesNode =
      other.nodes.some((candidate) => candidate.id === nodeId)
      || other.context.nodeStates.has(nodeId);
    if (!touchesNode) continue;
    if (
      isNewerRun(
        { createdAt: other.createdAt, startedAt: other.context.startedAt },
        { createdAt: entry.createdAt, startedAt: entry.context.startedAt },
      )
    ) {
      return true;
    }
  }
  return false;
}

function hasNewerPersistedRunOnNode(
  deps: ExecutionCanvasWritebackDeps,
  entry: ExecutionEntry,
  data: Record<string, unknown>,
): boolean {
  const existingExecId =
    (typeof data.lastExecutionId === 'string' && data.lastExecutionId ? data.lastExecutionId : undefined)
    ?? executionIdFromTaskId(data.taskId);
  if (!existingExecId || existingExecId === entry.context.id) return false;
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(existingExecId)) return false;
  const inMemory = deps.entries.get(existingExecId);
  const existingCreatedAt = inMemory?.createdAt
    ?? loadExecutionRecord(deps.executionsDir, existingExecId)?.createdAt;
  if (!existingCreatedAt) return false;
  return existingCreatedAt > entry.createdAt;
}

function buildWritebackPatch(
  executionId: string,
  outcome: NodeOutcomeWriteback,
): Record<string, unknown> {
  if (outcome.status === 'completed') {
    return buildNodeCompletedPatch(executionId, outcome.output, { forPersist: true }).patch;
  }
  if (outcome.status === 'error') {
    return buildNodeFailedPatch(executionId, outcome.error, { forPersist: true });
  }
  return buildNodeSkippedPatch(executionId, { forPersist: true });
}

/**
 * Persist terminal node outcomes onto the workspace canvas snapshot.
 * Retries once on `version_conflict`; never crashes the execution engine.
 */
export function persistExecutionNodeOutcomesToWorkspace(
  deps: ExecutionCanvasWritebackDeps,
  entry: ExecutionEntry,
  outcomes: readonly NodeOutcomeWriteback[],
): ExecutionCanvasWritebackResult | null {
  const save = deps.workspaceStore?.save;
  if (!save || outcomes.length === 0) return null;

  const workspaceId = entry.context.workflowId;
  const executionId = entry.context.id;
  const byNodeId = new Map<string, NodeOutcomeWriteback>();
  for (const outcome of outcomes) {
    if (outcome.nodeId) byNodeId.set(outcome.nodeId, outcome);
  }
  if (byNodeId.size === 0) return null;

  for (let attempt = 0; attempt < 2; attempt += 1) {
    let snapshot: ReturnType<WorkspaceStore['get']>;
    try {
      snapshot = deps.workspaceStore!.get(workspaceId);
    } catch (error) {
      logger.debug('skipping execution writeback: workspace unavailable', {
        executionId,
        workspaceId,
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    }

    const updatedNodeIds: string[] = [];
    const nextNodes = snapshot.nodes.map((node) => {
      const outcome = byNodeId.get(node.id);
      if (!outcome) return node;
      if (hasNewerInMemoryRunForNode(deps.entries, entry, node.id)) return node;
      const data = node.data as Record<string, unknown>;
      if (hasNewerPersistedRunOnNode(deps, entry, data)) return node;
      if (outcome.status === 'skipped' && outcome.onlyIfInFlight) {
        const execStatus = data.executionStatus;
        const isInFlight = execStatus === 'running' || execStatus === 'pending';
        const matchesOwner = !data.lastExecutionId || data.lastExecutionId === executionId;
        if (!isInFlight || !matchesOwner) return node;
      }
      const patch = buildWritebackPatch(executionId, outcome);
      const nextData = applyDataPatch(data, patch);
      if (canonicalJson(nextData) === canonicalJson(data)) return node;
      updatedNodeIds.push(node.id);
      return { ...node, data: nextData };
    });

    if (updatedNodeIds.length === 0) return null;

    try {
      const saved = save(workspaceId, {
        nodes: nextNodes,
        expectedVersion: snapshot.version,
      });
      return { version: saved.snapshot.version, updatedNodeIds };
    } catch (error) {
      if (error instanceof WorkflowStoreError && error.code === 'version_conflict' && attempt === 0) {
        continue;
      }
      logger.warn('failed to write back execution node outcomes to workspace', {
        executionId,
        workspaceId,
        nodeIds: updatedNodeIds,
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
  }
  return null;
}
