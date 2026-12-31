/**
 * Rebase Host-authored terminal execution node writebacks onto concurrent local
 * canvas edits without masking real conflicts or clobbering user edits.
 */
import type { SerializedCanvasEdge, SerializedCanvasNode } from '../../shared/canvasTypes';
import {
  applyDataPatch,
  EXECUTION_OUTCOME_FIELDS,
  EXECUTION_PROGRESS_CLEAR_PATCH,
} from '../../shared/executionOutcomePatch.ts';
import { canonicalJson } from '../../shared/validation/compatKernel.ts';
import { planClipWriteRebase } from './rebaseClipWrite';
import { sanitizeEdges, sanitizeNodes } from './persistSanitize';

interface Graph {
  nodes: SerializedCanvasNode[];
  edges: SerializedCanvasEdge[];
}

export interface HostWriteRebase {
  apply: (local: Graph) => Graph | undefined;
  replayHistory: (snapshot: Graph) => Graph | undefined;
}

const TERMINAL_NODE_STATUSES = new Set(['completed', 'error', 'skipped']);
const IN_FLIGHT_NODE_STATUSES = new Set(['pending', 'running']);
const TRANSIENT_PROGRESS_FIELDS = new Set([
  'executionProgress',
  'executionProgressMessage',
  'executionPreviewUrl',
]);

const sameValue = (a: unknown, b: unknown): boolean => (
  a === undefined || b === undefined ? a === b : canonicalJson(a) === canonicalJson(b)
);

function changedExecutionFields(
  before: SerializedCanvasNode,
  after: SerializedCanvasNode,
): string[] {
  const keys = new Set([...Object.keys(before.data), ...Object.keys(after.data)]);
  const changed: string[] = [];
  for (const key of keys) {
    if (!EXECUTION_OUTCOME_FIELDS.has(key)) continue;
    if (!sameValue(before.data[key], after.data[key])) changed.push(key);
  }
  return changed;
}

function buildFieldPatch(
  after: SerializedCanvasNode,
  fields: readonly string[],
): Record<string, unknown> {
  const patch: Record<string, unknown> = {};
  for (const field of fields) {
    patch[field] = after.data[field];
  }
  return patch;
}

function isLocalNewerInFlightRun(
  current: SerializedCanvasNode,
  before: SerializedCanvasNode,
  after: SerializedCanvasNode,
): boolean {
  const currentExecStatus = current.data.executionStatus;
  if (typeof currentExecStatus !== 'string' || !IN_FLIGHT_NODE_STATUSES.has(currentExecStatus)) {
    return false;
  }
  const currentExecId = current.data.lastExecutionId;
  if (typeof currentExecId !== 'string' || !currentExecId) return false;
  return currentExecId !== before.data.lastExecutionId && currentExecId !== after.data.lastExecutionId;
}

function canSafelyOverwriteField(
  field: string,
  current: SerializedCanvasNode,
  before: SerializedCanvasNode,
  after: SerializedCanvasNode,
): boolean {
  if (sameValue(current.data[field], before.data[field])) return true;
  if (sameValue(current.data[field], after.data[field])) return true;
  if (TRANSIENT_PROGRESS_FIELDS.has(field)) return true;
  if (
    field === 'executionStatus'
    && typeof current.data.executionStatus === 'string'
    && IN_FLIGHT_NODE_STATUSES.has(current.data.executionStatus)
  ) {
    return true;
  }
  if (field === 'lastExecutionId') {
    const localExecId = current.data.lastExecutionId;
    return !localExecId
      || localExecId === before.data.lastExecutionId
      || localExecId === after.data.lastExecutionId;
  }
  return false;
}

/**
 * Plan a rebase for a remote advance authored by Host execution writeback.
 *
 * In `automatic` mode, rejects any remote advance that also touches fields
 * outside `EXECUTION_OUTCOME_FIELDS`, adds/removes nodes, or mutates edges.
 */
export function planExecutionWriteRebase(
  base: Graph,
  remote: Graph,
  workspaceId: string,
  mode: 'automatic' | 'keep-local' = 'automatic',
): HostWriteRebase | undefined {
  const keepLocal = mode === 'keep-local';
  const cleanBaseNodes = sanitizeNodes(base.nodes, { workspaceId });
  const cleanRemoteNodes = sanitizeNodes(remote.nodes, { workspaceId });
  const remoteById = new Map(cleanRemoteNodes.map((node) => [node.id, node]));

  if (!keepLocal && cleanBaseNodes.length !== cleanRemoteNodes.length) {
    return undefined;
  }

  const deltas = new Map<string, {
    before: SerializedCanvasNode;
    after: SerializedCanvasNode;
    fields: string[];
  }>();

  for (const before of cleanBaseNodes) {
    const after = remoteById.get(before.id);
    if (!after) {
      if (!keepLocal) return undefined;
      continue;
    }
    if (after.type !== before.type) {
      if (!keepLocal) return undefined;
      continue;
    }
    const execStatus = after.data.executionStatus;
    if (typeof execStatus !== 'string' || !TERMINAL_NODE_STATUSES.has(execStatus)) continue;
    const fields = changedExecutionFields(before, after);
    if (fields.length > 0) {
      deltas.set(before.id, { before, after, fields });
    }
  }

  if (deltas.size === 0) return undefined;

  if (!keepLocal) {
    const expectedNodes = cleanBaseNodes.map((node) => {
      const delta = deltas.get(node.id);
      if (!delta) return node;
      return { ...node, data: applyDataPatch(node.data, buildFieldPatch(delta.after, delta.fields)) };
    });
    const expectedCanonical = canonicalJson({
      nodes: sanitizeNodes(expectedNodes, { workspaceId }),
      edges: sanitizeEdges(base.edges),
    });
    const remoteCanonical = canonicalJson({
      nodes: sanitizeNodes(cleanRemoteNodes, { workspaceId }),
      edges: sanitizeEdges(remote.edges),
    });
    if (expectedCanonical !== remoteCanonical) {
      return undefined;
    }
  }

  function apply(local: Graph, replayingHistory = false): Graph | undefined {
    const sanitizedLocalById = new Map(
      sanitizeNodes(local.nodes, { workspaceId }).map((node) => [node.id, node]),
    );
    const mergedNodes: SerializedCanvasNode[] = [];
    for (const node of local.nodes) {
      const delta = deltas.get(node.id);
      if (!delta) {
        mergedNodes.push(node);
        continue;
      }
      if (node.type !== delta.before.type) {
        return undefined;
      }
      const cleanLocal = sanitizedLocalById.get(node.id) ?? node;
      if (!replayingHistory && isLocalNewerInFlightRun(cleanLocal, delta.before, delta.after)) {
        mergedNodes.push(node);
        continue;
      }
      if (!keepLocal && !replayingHistory) {
        const incompatible = delta.fields.some(
          (field) => !canSafelyOverwriteField(field, cleanLocal, delta.before, delta.after),
        );
        if (incompatible) return undefined;
      }
      const patch = buildFieldPatch(delta.after, delta.fields);
      if (delta.after.data.executionStatus === 'completed' || delta.after.data.executionStatus === 'skipped') {
        Object.assign(patch, EXECUTION_PROGRESS_CLEAR_PATCH);
        patch.executionErrorDetail = undefined;
      } else if (delta.after.data.executionStatus === 'error') {
        Object.assign(patch, EXECUTION_PROGRESS_CLEAR_PATCH);
        delete patch.executionErrorDetail;
      }
      mergedNodes.push({
        ...node,
        data: applyDataPatch(node.data, patch),
      });
    }
    return { nodes: mergedNodes, edges: local.edges };
  }

  return {
    apply: (local) => apply(local, false),
    replayHistory: (snapshot) => apply(snapshot, true),
  };
}

/** Compose Clip export rebase and execution outcome rebase for Host-authored advances. */
export function planHostWriteRebase(
  base: Graph,
  remote: Graph,
  workspaceId: string,
  mode: 'automatic' | 'keep-local' = 'automatic',
): HostWriteRebase | undefined {
  return planClipWriteRebase(base, remote, workspaceId, mode)
    ?? planExecutionWriteRebase(base, remote, workspaceId, mode);
}

/** Convenience single-shot helper for automatic Host-write rebasing. */
export function rebaseHostWrite(
  base: Graph,
  remote: Graph,
  local: Graph,
  workspaceId: string,
): Graph | undefined {
  return planHostWriteRebase(base, remote, workspaceId)?.apply(local);
}
