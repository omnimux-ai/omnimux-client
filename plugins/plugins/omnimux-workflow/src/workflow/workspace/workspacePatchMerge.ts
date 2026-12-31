/**
 * Pure entity- and field-level merge for `PATCH /api/workspaces/:id`.
 *
 * Strategy A:
 * - Untouched concurrent nodes/edges always survive.
 * - Disjoint field edits on the same node (including nested `data.params`) merge cleanly.
 * - `position`, `style`, and `extent` are merged atomically so coordinates never tear.
 * - When both server and incoming delta changed the same field differently, the
 *   incoming edit wins and `overlapped` is set so WorkspaceStore captures a
 *   recoverable `before_merge` history snapshot before writing.
 * - Terminal execution outcome fields and durable Clip export receipts are protected
 *   against stale in-flight client overlays.
 * - Every upserted edge is validated through `validateCanvasConnectionStructure`
 *   to preserve DAG acyclicity and port contracts.
 */
import type {
  CanvasSettings,
  CanvasWorkspaceSnapshot,
  SerializedCanvasEdge,
  SerializedCanvasNode,
  WorkspacePatchPayload,
} from '../../shared/canvasTypes.ts';
import { SNAPSHOT_SCHEMA_VERSION } from '../../shared/canvasTypes.ts';
import { CLIP_EXPORT_ORIGIN, isDrawableClipExportEdge } from '../../shared/clip/videoCompositionDownstream.ts';
import { EXECUTION_OUTCOME_FIELDS } from '../../shared/executionOutcomePatch.ts';
import { validateCanvasConnectionStructure } from '../../shared/graph/canvasConnectionStructure.ts';
import { canonicalJson } from '../../shared/validation/compatKernel.ts';
import { WorkflowStoreError } from './WorkflowStoreError.ts';

const TERMINAL_EXECUTION_STATUSES = new Set(['completed', 'error', 'skipped']);
const IN_FLIGHT_EXECUTION_STATUSES = new Set(['pending', 'running']);

const CLIP_RECEIPT_PROTECTED_FIELDS = new Set([
  'clipExportReceipts',
  'outputVideoUrl',
  'outputMediaHandle',
  'outputRevision',
  'outputDurationMs',
  'outputWidth',
  'outputHeight',
  'thumbnailUrl',
  'outputThumbnailUrl',
]);

const ATOMIC_TOP_LEVEL_NODE_FIELDS = ['type', 'position', 'style', 'extent', 'parentId', 'draggable', 'selectable', 'deletable', 'zIndex', 'width', 'height'] as const;

export interface WorkspacePatchMergeOutcome {
  next: CanvasWorkspaceSnapshot;
  changed: boolean;
  serverAdvanced: boolean;
  overlapped: boolean;
  overlapNodeIds: string[];
  changedNodeIds: string[];
  changedEdgeIds: string[];
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function sameValue(a: unknown, b: unknown): boolean {
  if (a === undefined || b === undefined) return a === b;
  return canonicalJson(a) === canonicalJson(b);
}

function cloneJson<T>(value: T): T {
  return value === undefined ? value : JSON.parse(JSON.stringify(value)) as T;
}

function mergeRecordThreeWay(
  expected: Record<string, unknown>,
  existing: Record<string, unknown>,
  incoming: Record<string, unknown>,
  opts: { recurseKeys?: ReadonlySet<string> },
  onOverlap: () => void,
): Record<string, unknown> {
  const keys = new Set([...Object.keys(expected), ...Object.keys(existing), ...Object.keys(incoming)]);
  const merged: Record<string, unknown> = {};
  for (const key of keys) {
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
    const expHas = Object.prototype.hasOwnProperty.call(expected, key) && expected[key] !== undefined;
    const curHas = Object.prototype.hasOwnProperty.call(existing, key) && existing[key] !== undefined;
    const incHas = Object.prototype.hasOwnProperty.call(incoming, key) && incoming[key] !== undefined;
    const expVal = expHas ? expected[key] : undefined;
    const curVal = curHas ? existing[key] : undefined;
    const incVal = incHas ? incoming[key] : undefined;

    if (sameValue(incVal, expVal)) {
      if (curHas) merged[key] = cloneJson(curVal);
      continue;
    }
    if (sameValue(curVal, expVal) || sameValue(curVal, incVal)) {
      if (incHas) merged[key] = cloneJson(incVal);
      continue;
    }
    if (opts.recurseKeys?.has(key) && isPlainObject(curVal) && isPlainObject(incVal)) {
      const baseNested = isPlainObject(expVal) ? expVal : {};
      merged[key] = mergeRecordThreeWay(baseNested, curVal, incVal, {}, onOverlap);
      continue;
    }
    onOverlap();
    if (incHas) merged[key] = cloneJson(incVal);
  }
  return merged;
}

function shouldProtectExecutionOutcome(
  existing: SerializedCanvasNode,
  incoming: SerializedCanvasNode,
  expected: SerializedCanvasNode | undefined,
  serverAdvanced: boolean,
): boolean {
  if (!serverAdvanced) return false;
  const curStatus = existing.data?.executionStatus;
  if (typeof curStatus !== 'string' || !TERMINAL_EXECUTION_STATUSES.has(curStatus)) return false;
  // If the client already observed this exact terminal execution outcome, an
  // intentional clear (media replacement, line switch) must be honored.
  if (
    expected
    && sameValue(existing.data?.executionStatus, expected.data?.executionStatus)
    && sameValue(existing.data?.lastExecutionId, expected.data?.lastExecutionId)
  ) {
    return false;
  }
  const incStatus = incoming.data?.executionStatus;
  const curExecId = typeof existing.data?.lastExecutionId === 'string' ? existing.data.lastExecutionId : '';
  const incExecId = typeof incoming.data?.lastExecutionId === 'string' ? incoming.data.lastExecutionId : '';
  const expExecId = typeof expected?.data?.lastExecutionId === 'string' ? expected.data.lastExecutionId : '';
  // Allow only a genuinely new run id (different from both existing and expected)
  // to supersede the previous terminal outcome.
  if (incExecId && curExecId && incExecId !== curExecId && incExecId !== expExecId) return false;
  if (incStatus === undefined || (typeof incStatus === 'string' && IN_FLIGHT_EXECUTION_STATUSES.has(incStatus))) {
    return true;
  }
  return false;
}

function shouldProtectClipReceipts(
  existing: SerializedCanvasNode,
  incoming: SerializedCanvasNode,
): boolean {
  if (existing.type !== 'video_composition' || incoming.type !== 'video_composition') return false;
  const curReceipts = Array.isArray(existing.data?.clipExportReceipts) ? existing.data.clipExportReceipts : [];
  const incReceipts = Array.isArray(incoming.data?.clipExportReceipts) ? incoming.data.clipExportReceipts : [];
  return curReceipts.length > incReceipts.length && sameValue(incReceipts, curReceipts.slice(0, incReceipts.length));
}

function shouldProtectDraftRevision(
  existing: SerializedCanvasNode,
  incoming: SerializedCanvasNode,
): boolean {
  if (existing.type !== 'video_composition' || incoming.type !== 'video_composition') return false;
  const curRev = existing.data?.draftRevision;
  const incRev = incoming.data?.draftRevision;
  return typeof curRev === 'number' && Number.isSafeInteger(curRev) && (typeof incRev !== 'number' || curRev > incRev);
}

function isRefreshedClipExportMaterial(
  existing: SerializedCanvasNode,
  expected: SerializedCanvasNode | undefined,
): boolean {
  if (
    !expected
    || existing.type !== 'material'
    || existing.data?.origin !== CLIP_EXPORT_ORIGIN
    || typeof existing.data?.sourceCompositionNodeId !== 'string'
  ) {
    return false;
  }
  return (
    !sameValue(existing.data?.outputRevision, expected.data?.outputRevision)
    || !sameValue(existing.data?.mediaUrl, expected.data?.mediaUrl)
  );
}

function mergeNodeWithExisting(
  existing: SerializedCanvasNode,
  incoming: SerializedCanvasNode,
  expected: SerializedCanvasNode | undefined,
  serverAdvanced: boolean,
  markOverlap: () => void,
): SerializedCanvasNode {
  let merged: SerializedCanvasNode;
  if (expected) {
    const base = expected as SerializedCanvasNode & Record<string, unknown>;
    const cur = existing as SerializedCanvasNode & Record<string, unknown>;
    const inc = incoming as SerializedCanvasNode & Record<string, unknown>;
    const out: Record<string, unknown> = { id: existing.id };
    for (const key of ATOMIC_TOP_LEVEL_NODE_FIELDS) {
      const expHas = Object.prototype.hasOwnProperty.call(base, key) && base[key] !== undefined;
      const curHas = Object.prototype.hasOwnProperty.call(cur, key) && cur[key] !== undefined;
      const incHas = Object.prototype.hasOwnProperty.call(inc, key) && inc[key] !== undefined;
      const expVal = expHas ? base[key] : undefined;
      const curVal = curHas ? cur[key] : undefined;
      const incVal = incHas ? inc[key] : undefined;
      if (sameValue(incVal, expVal)) {
        if (curHas) out[key] = cloneJson(curVal);
      } else if (sameValue(curVal, expVal) || sameValue(curVal, incVal)) {
        if (incHas) out[key] = cloneJson(incVal);
      } else {
        markOverlap();
        if (incHas) out[key] = cloneJson(incVal);
      }
    }
    const baseData = isPlainObject(base.data) ? base.data : {};
    const curData = isPlainObject(cur.data) ? cur.data : {};
    const incData = isPlainObject(inc.data) ? inc.data : {};
    out.data = mergeRecordThreeWay(baseData, curData, incData, { recurseKeys: new Set(['params']) }, markOverlap);
    merged = out as unknown as SerializedCanvasNode;
  } else {
    if (serverAdvanced && !sameValue(existing, incoming)) {
      markOverlap();
    }
    merged = cloneJson(incoming);
  }

  // Re-apply durable host-owned fields when incoming carries a stale overlay.
  if (shouldProtectExecutionOutcome(existing, incoming, expected, serverAdvanced)) {
    const nextData = { ...(merged.data ?? {}) };
    for (const key of EXECUTION_OUTCOME_FIELDS) {
      if (Object.prototype.hasOwnProperty.call(existing.data, key) && existing.data[key] !== undefined) {
        nextData[key] = cloneJson(existing.data[key]);
      } else {
        delete nextData[key];
      }
    }
    merged = { ...merged, data: nextData };
  }
  if (shouldProtectClipReceipts(existing, incoming)) {
    const nextData = { ...(merged.data ?? {}) };
    for (const key of CLIP_RECEIPT_PROTECTED_FIELDS) {
      if (Object.prototype.hasOwnProperty.call(existing.data, key) && existing.data[key] !== undefined) {
        nextData[key] = cloneJson(existing.data[key]);
      } else {
        delete nextData[key];
      }
    }
    merged = { ...merged, data: nextData };
  }
  if (shouldProtectDraftRevision(existing, incoming)) {
    merged = {
      ...merged,
      data: {
        ...(merged.data ?? {}),
        draftRevision: existing.data.draftRevision,
      },
    };
  }
  return merged;
}

function mergeEdgeWithExisting(
  existing: SerializedCanvasEdge,
  incoming: SerializedCanvasEdge,
  expected: SerializedCanvasEdge | undefined,
  serverAdvanced: boolean,
  markOverlap: () => void,
): SerializedCanvasEdge {
  if (!expected) {
    if (serverAdvanced && !sameValue(existing, incoming)) markOverlap();
    return cloneJson(incoming);
  }
  return mergeRecordThreeWay(
    expected as unknown as Record<string, unknown>,
    existing as unknown as Record<string, unknown>,
    incoming as unknown as Record<string, unknown>,
    { recurseKeys: new Set(['data', 'style']) },
    markOverlap,
  ) as unknown as SerializedCanvasEdge;
}

export function applyWorkspacePatch(
  current: CanvasWorkspaceSnapshot,
  patch: WorkspacePatchPayload,
): WorkspacePatchMergeOutcome {
  const serverAdvanced = current.version > patch.baseVersion;
  let overlapped = false;
  const overlapNodeIdSet = new Set<string>();
  const changedNodeIdSet = new Set<string>();
  const changedEdgeIdSet = new Set<string>();

  const deleteNodeIds = new Set((patch.deleteNodeIds ?? []).filter((id) => typeof id === 'string' && id.length > 0));
  const deleteEdgeIds = new Set((patch.deleteEdgeIds ?? []).filter((id) => typeof id === 'string' && id.length > 0));
  const expectedNodes = patch.expectedNodes ?? {};
  const expectedEdges = patch.expectedEdges ?? {};

  // 1. Nodes: preserve untouched server nodes in order, apply deletions and upserts.
  const currentNodesById = new Map<string, SerializedCanvasNode>();
  const orderedNodeIds: string[] = [];
  const nextNodesById = new Map<string, SerializedCanvasNode>();
  const protectedClipMaterialIds = new Set<string>();
  const actualDeletedNodeIds = new Set<string>();
  for (const node of current.nodes) {
    currentNodesById.set(node.id, node);
    if (deleteNodeIds.has(node.id)) {
      const expected = expectedNodes[node.id];
      if (isRefreshedClipExportMaterial(node, expected)) {
        protectedClipMaterialIds.add(node.id);
        orderedNodeIds.push(node.id);
        nextNodesById.set(node.id, node);
        continue;
      }
      if (expected && !sameValue(node, expected)) {
        overlapped = true;
        overlapNodeIdSet.add(node.id);
      }
      actualDeletedNodeIds.add(node.id);
      changedNodeIdSet.add(node.id);
      continue;
    }
    orderedNodeIds.push(node.id);
    nextNodesById.set(node.id, node);
  }

  for (const rawIncoming of patch.upsertNodes ?? []) {
    if (!rawIncoming || typeof rawIncoming.id !== 'string' || !rawIncoming.id) continue;
    if (deleteNodeIds.has(rawIncoming.id)) continue;
    const existing = nextNodesById.get(rawIncoming.id);
    if (!existing) {
      if (Object.prototype.hasOwnProperty.call(expectedNodes, rawIncoming.id)) {
        overlapped = true;
        overlapNodeIdSet.add(rawIncoming.id);
      }
      orderedNodeIds.push(rawIncoming.id);
      nextNodesById.set(rawIncoming.id, cloneJson(rawIncoming));
      changedNodeIdSet.add(rawIncoming.id);
      continue;
    }
    const mergedNode = mergeNodeWithExisting(
      existing,
      rawIncoming,
      expectedNodes[rawIncoming.id],
      serverAdvanced,
      () => {
        overlapped = true;
        overlapNodeIdSet.add(rawIncoming.id);
      },
    );
    if (!sameValue(existing, mergedNode)) {
      changedNodeIdSet.add(rawIncoming.id);
    }
    nextNodesById.set(rawIncoming.id, mergedNode);
  }

  const nextNodes: SerializedCanvasNode[] = [];
  for (const id of orderedNodeIds) {
    const node = nextNodesById.get(id);
    if (node) nextNodes.push(node);
  }

  // 2. Edges: drop deleted edges and edges dangling from deleted nodes, then upsert with DAG validation.
  const orderedEdgeIds: string[] = [];
  const nextEdgesById = new Map<string, SerializedCanvasEdge>();
  const currentEdgesById = new Map<string, SerializedCanvasEdge>();
  for (const edge of current.edges) {
    currentEdgesById.set(edge.id, edge);
    const targetNode = currentNodesById.get(edge.target);
    const isProtectedClipEdge = protectedClipMaterialIds.has(edge.target)
      && !actualDeletedNodeIds.has(edge.source)
      && !actualDeletedNodeIds.has(edge.target)
      && edge.source === targetNode?.data?.sourceCompositionNodeId
      && isDrawableClipExportEdge(edge);
    if (
      !isProtectedClipEdge
      && (deleteEdgeIds.has(edge.id) || actualDeletedNodeIds.has(edge.source) || actualDeletedNodeIds.has(edge.target))
    ) {
      const expected = expectedEdges[edge.id];
      if (expected && !sameValue(edge, expected)) {
        overlapped = true;
      }
      changedEdgeIdSet.add(edge.id);
      continue;
    }
    orderedEdgeIds.push(edge.id);
    nextEdgesById.set(edge.id, edge);
  }

  for (const rawEdge of patch.upsertEdges ?? []) {
    if (!rawEdge || typeof rawEdge.id !== 'string' || !rawEdge.id) continue;
    if (deleteEdgeIds.has(rawEdge.id)) continue;
    const existing = nextEdgesById.get(rawEdge.id);
    if (!existing) {
      if (Object.prototype.hasOwnProperty.call(expectedEdges, rawEdge.id)) {
        overlapped = true;
      }
      const candidateEdges = orderedEdgeIds.map((id) => nextEdgesById.get(id)!).filter(Boolean);
      const structure = validateCanvasConnectionStructure(rawEdge, nextNodes, candidateEdges);
      if (!structure.valid) {
        throw new WorkflowStoreError(
          'mutation-rejected',
          `edge ${rawEdge.id} rejected: ${structure.reasonCode ?? 'invalid_connection'}`,
          { reasonCode: structure.reasonCode ?? 'invalid_connection', edgeId: rawEdge.id },
        );
      }
      orderedEdgeIds.push(rawEdge.id);
      nextEdgesById.set(rawEdge.id, cloneJson(rawEdge));
      changedEdgeIdSet.add(rawEdge.id);
      continue;
    }
    const mergedEdge = mergeEdgeWithExisting(
      existing,
      rawEdge,
      expectedEdges[rawEdge.id],
      serverAdvanced,
      () => { overlapped = true; },
    );
    if (!sameValue(existing, mergedEdge)) {
      const otherEdges = orderedEdgeIds
        .filter((id) => id !== mergedEdge.id)
        .map((id) => nextEdgesById.get(id)!)
        .filter(Boolean);
      const structure = validateCanvasConnectionStructure(mergedEdge, nextNodes, otherEdges);
      if (!structure.valid) {
        throw new WorkflowStoreError(
          'mutation-rejected',
          `edge ${mergedEdge.id} rejected: ${structure.reasonCode ?? 'invalid_connection'}`,
          { reasonCode: structure.reasonCode ?? 'invalid_connection', edgeId: mergedEdge.id },
        );
      }
      changedEdgeIdSet.add(mergedEdge.id);
    }
    nextEdgesById.set(mergedEdge.id, mergedEdge);
  }

  const nextEdges: SerializedCanvasEdge[] = [];
  for (const id of orderedEdgeIds) {
    const edge = nextEdgesById.get(id);
    if (edge) nextEdges.push(edge);
  }

  // 3. Top-level name & settings.
  let nextName = current.name;
  if (typeof patch.name === 'string' && patch.name.trim()) {
    if (patch.expectedName !== undefined && current.name !== patch.expectedName && current.name !== patch.name) {
      overlapped = true;
    } else if (patch.expectedName === undefined && serverAdvanced && current.name !== patch.name) {
      overlapped = true;
    }
    nextName = patch.name;
  }

  const nextSettings: CanvasSettings = {
    maxParallel: current.settings.maxParallel,
    failStrategy: current.settings.failStrategy,
  };
  if (patch.settings) {
    if (patch.settings.maxParallel !== undefined) {
      const exp = patch.expectedSettings?.maxParallel;
      if (exp !== undefined && current.settings.maxParallel !== exp && current.settings.maxParallel !== patch.settings.maxParallel) {
        overlapped = true;
      }
      nextSettings.maxParallel = patch.settings.maxParallel;
    }
    if (patch.settings.failStrategy !== undefined) {
      const exp = patch.expectedSettings?.failStrategy;
      if (exp !== undefined && current.settings.failStrategy !== exp && current.settings.failStrategy !== patch.settings.failStrategy) {
        overlapped = true;
      }
      nextSettings.failStrategy = patch.settings.failStrategy;
    }
  }

  const changed = !sameValue(
    { name: current.name, settings: current.settings, nodes: current.nodes, edges: current.edges },
    { name: nextName, settings: nextSettings, nodes: nextNodes, edges: nextEdges },
  );

  if (!changed) {
    return {
      next: current,
      changed: false,
      serverAdvanced,
      overlapped,
      overlapNodeIds: [...overlapNodeIdSet],
      changedNodeIds: [],
      changedEdgeIds: [],
    };
  }

  const now = new Date().toISOString();
  const next: CanvasWorkspaceSnapshot = {
    schemaVersion: SNAPSHOT_SCHEMA_VERSION,
    id: current.id,
    name: nextName,
    version: current.version + 1,
    nodes: nextNodes,
    edges: nextEdges,
    settings: nextSettings,
    metadata: {
      createdAt: current.metadata.createdAt,
      updatedAt: now,
      nodeCount: nextNodes.length,
    },
  };

  return {
    next,
    changed: true,
    serverAdvanced,
    overlapped,
    overlapNodeIds: [...overlapNodeIdSet],
    changedNodeIds: [...changedNodeIdSet],
    changedEdgeIds: [...changedEdgeIdSet],
  };
}
