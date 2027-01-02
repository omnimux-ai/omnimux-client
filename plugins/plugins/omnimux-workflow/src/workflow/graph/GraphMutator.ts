/**
 * GraphMutator — the single host-side entry for structural canvas mutations.
 *
 * Every agent write tool and future HTTP write route funnels through here:
 *
 *   get → (idempotency & entity fingerprint check) → planOnLatest /
 *   planCanvasInputMutation (shared validation core, same code the canvas
 *   island runs) → store.save with optimistic-lock CAS retry (up to 8 times).
 *
 * Errors are RETURNED as { error, message } envelopes (never thrown), so tool
 * authors cannot accidentally leak exceptions onto the wire.
 */
import { createHash } from 'node:crypto';
import {
  planCanvasInputMutation,
  type CanvasInputMutation,
  type CanvasMutationRuntimeContext,
  type CanvasNode,
} from '../../shared/graph/canvasInputMutationGateway.ts';
import type {
  CanvasWorkspaceSnapshot,
  SerializedCanvasEdge,
  SerializedCanvasNode,
} from '../../shared/canvasTypes.ts';
import { canonicalJson } from '../../shared/validation/compatKernel.ts';
import { hashOperationPayload } from '../workspace/WorkspaceHistoryStore.ts';
import { WorkflowStoreError, type WorkspaceStore } from '../workspace/WorkspaceStore.ts';

export type { CanvasMutationRuntimeContext } from '../../shared/graph/canvasInputMutationGateway.ts';

export const MAX_CAS_RETRIES = 8;

export interface GraphEntityConflict {
  nodeId: string;
  reason: string;
  expectedHash?: string;
  currentHash?: string;
  currentNode?: SerializedCanvasNode;
}

export interface GraphMutationSuccess {
  ok: true;
  snapshot: CanvasWorkspaceSnapshot;
  /** Post-mutation graph (== snapshot.nodes/edges after save cleaning). */
  nodes: CanvasWorkspaceSnapshot['nodes'];
  edges: SerializedCanvasEdge[];
  replayed?: boolean;
  meta?: Record<string, unknown>;
}

export interface GraphMutationError {
  ok: false;
  error: string;
  message: string;
  /** Validation reasonCode from the shared gateway, when rejected. */
  reasonCode?: string;
  /** Structured per-node conflicts when expectedNodeFingerprints fails. */
  conflicts?: GraphEntityConflict[];
  currentVersion?: number;
}

export type GraphMutationResult = GraphMutationSuccess | GraphMutationError;

export interface GraphMutationOptions {
  /** Caller-stable idempotency key for safe retries across multi-agent contention. */
  operationId?: string;
  /** Payload used for idempotency hash verification (defaults to mutation payload). */
  idempotencyPayload?: unknown;
  /** Optional logical writer identifier recorded on SSE broadcasts. */
  actor?: string;
  /** Optional per-node optimistic hashes checked on the freshly read snapshot. */
  expectedNodeFingerprints?: Record<string, string>;
  /**
   * Build the mutation synchronously from the freshest snapshot on every CAS
   * attempt (used for collision-free placement and partial `params` merges).
   */
  planOnLatest?: (latest: CanvasWorkspaceSnapshot) => CanvasInputMutation | GraphMutationError;
  /** Optional metadata persisted alongside the idempotency record for faithful replays. */
  buildResultMeta?: () => Record<string, unknown>;
}

function envelope(
  error: string,
  message: string,
  extra: Pick<GraphMutationError, 'reasonCode' | 'conflicts' | 'currentVersion'> = {},
): GraphMutationError {
  return {
    ok: false,
    error,
    message,
    ...(extra.reasonCode ? { reasonCode: extra.reasonCode } : {}),
    ...(extra.conflicts ? { conflicts: extra.conflicts } : {}),
    ...(extra.currentVersion !== undefined ? { currentVersion: extra.currentVersion } : {}),
  };
}

/** Deterministic short hash of a node's durable fields (ignores transient UI flags). */
export function computeNodeFingerprint(node: SerializedCanvasNode): string {
  const data = node.data && typeof node.data === 'object' ? { ...node.data } : {};
  delete data.__catalog;
  delete data.__workspaceId;
  delete data.executionErrorDetail;
  delete data.nodeHeight;
  const canonical = canonicalJson({
    id: node.id,
    type: node.type,
    position: node.position,
    ...(node.parentId !== undefined ? { parentId: node.parentId } : {}),
    ...(node.extent !== undefined ? { extent: node.extent } : {}),
    data,
  });
  return createHash('sha256').update(canonical).digest('hex').slice(0, 16);
}

function checkExpectedFingerprints(
  snapshot: CanvasWorkspaceSnapshot,
  expected: Record<string, string> | undefined,
): GraphMutationError | null {
  if (!expected) return null;
  const entries = Object.entries(expected);
  if (entries.length === 0) return null;
  const byId = new Map(snapshot.nodes.map((node) => [node.id, node]));
  const conflicts: GraphEntityConflict[] = [];
  for (const [nodeId, expectedHash] of entries) {
    const currentNode = byId.get(nodeId);
    if (!currentNode) {
      conflicts.push({ nodeId, reason: 'node_missing', expectedHash });
      continue;
    }
    const currentHash = computeNodeFingerprint(currentNode);
    if (currentHash !== expectedHash) {
      conflicts.push({
        nodeId,
        reason: 'fingerprint_mismatch',
        expectedHash,
        currentHash,
        currentNode,
      });
    }
  }
  if (conflicts.length === 0) return null;
  return envelope(
    'entity_conflict',
    `entity conflict on node(s): ${conflicts.map((item) => item.nodeId).join(', ')}`,
    { conflicts, currentVersion: snapshot.version },
  );
}

/** Run get → guard → plan → save once. Throws WorkflowStoreError on store failures. */
function planAndSave(
  store: WorkspaceStore,
  workspaceId: string,
  mutationOrNull: CanvasInputMutation | null,
  context?: CanvasMutationRuntimeContext,
  options?: GraphMutationOptions,
): GraphMutationResult {
  const snapshot = store.get(workspaceId);
  const conflict = checkExpectedFingerprints(snapshot, options?.expectedNodeFingerprints);
  if (conflict) return conflict;

  const planned = options?.planOnLatest
    ? options.planOnLatest(snapshot)
    : mutationOrNull;
  if (!planned) {
    return envelope('invalid-args', 'mutation payload is required');
  }
  if ('ok' in planned && planned.ok === false) {
    return planned;
  }

  const mutation = planned as CanvasInputMutation;
  const plan = planCanvasInputMutation(
    { nodes: snapshot.nodes as CanvasNode[], edges: snapshot.edges },
    mutation,
    context,
  );
  if (plan.status !== 'allowed') {
    const detail = typeof plan.reasonMeta?.detail === 'string' && plan.reasonMeta.detail
      ? `: ${plan.reasonMeta.detail}`
      : '';
    return envelope(
      'mutation-rejected',
      `mutation rejected by canvas validation: ${plan.reasonCode ?? 'unknown'}${detail}`,
      { reasonCode: plan.reasonCode },
    );
  }
  const saved = store.save(
    workspaceId,
    {
      expectedVersion: snapshot.version,
      nodes: plan.nodes,
      edges: plan.edges,
    },
    options?.actor ? { actor: options.actor } : undefined,
  );
  const meta = options?.buildResultMeta?.();
  return {
    ok: true,
    snapshot: saved.snapshot,
    nodes: saved.snapshot.nodes,
    edges: saved.snapshot.edges,
    ...(meta ? { meta } : {}),
  };
}

/** Retry a complete read/plan/save when another writer wins the CAS. */
export function retryWorkspaceVersionConflict<T>(
  readPlanAndSave: () => T,
  maxRetries = MAX_CAS_RETRIES,
): T {
  let attempt = 0;
  for (;;) {
    try {
      return readPlanAndSave();
    } catch (error) {
      if (
        !(error instanceof WorkflowStoreError)
        || error.code !== 'version_conflict'
        || attempt >= maxRetries
      ) {
        throw error;
      }
      attempt += 1;
    }
  }
}

export function mutateWorkspaceGraph(
  store: WorkspaceStore,
  workspaceId: string,
  mutation: CanvasInputMutation | null,
  context?: CanvasMutationRuntimeContext,
  options?: GraphMutationOptions,
): GraphMutationResult {
  try {
    const operationId = typeof options?.operationId === 'string' && options.operationId.trim()
      ? options.operationId.trim()
      : undefined;
    let payloadHash: string | undefined;
    if (operationId && store.history) {
      payloadHash = hashOperationPayload(
        options?.idempotencyPayload ?? {
          mutation,
          expectedNodeFingerprints: options?.expectedNodeFingerprints,
        },
      );
      const prior = store.history.readIdempotency(workspaceId, operationId);
      if (prior) {
        if (prior.payloadHash !== payloadHash) {
          return envelope(
            'operation_id_conflict',
            `operationId ${operationId} was already used with a different payload`,
            { currentVersion: prior.version },
          );
        }
        const cached = prior.result as GraphMutationSuccess | undefined;
        if (cached?.ok && cached.snapshot) {
          return { ...cached, replayed: true };
        }
      }
    }

    const result = retryWorkspaceVersionConflict(() =>
      planAndSave(store, workspaceId, mutation, context, options),
    );
    if (result.ok && operationId && payloadHash && store.history) {
      store.history.recordIdempotency(workspaceId, {
        operationId,
        payloadHash,
        version: result.snapshot.version,
        createdAt: result.snapshot.metadata.updatedAt,
        result,
      });
    }
    return result;
  } catch (error) {
    if (error instanceof WorkflowStoreError) {
      return envelope(error.code, error.message, {
        currentVersion: error.current,
        ...(typeof error.details?.reasonCode === 'string' ? { reasonCode: error.details.reasonCode } : {}),
      });
    }
    return envelope('mutation-failed', error instanceof Error ? error.message : String(error));
  }
}
