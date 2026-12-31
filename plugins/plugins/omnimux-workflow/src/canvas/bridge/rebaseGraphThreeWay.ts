/**
 * General deterministic 3-way rebase for concurrent Agent + UI canvas edits.
 *
 * Strategy A:
 * - Disjoint node/edge additions, edits, and deletions from both sides survive.
 * - Same-node edits on distinct fields (including nested `data.params`) merge cleanly.
 * - `position`, `style`, and `extent` merge atomically so coordinates never split.
 * - Same-node same-field overlaps keep the visible local edit and flag `overlapped`
 *   so persistence requests a recoverable `before_merge` snapshot from the server.
 * - Cycle-creating edge combinations keep local edges, skip the conflicting remote
 *   edge, and flag `overlapped`.
 * - Durable host execution outcomes and Clip export receipts take precedence over
 *   stale local in-flight overlays without raising false overlaps.
 * - `replayHistory(frame)` projects the remote delta onto undo/redo frames so
 *   Cmd+Z never wipes concurrent Agent edits.
 */
import type { SerializedCanvasEdge, SerializedCanvasNode } from '../../shared/canvasTypes';
import { EXECUTION_OUTCOME_FIELDS } from '../../shared/executionOutcomePatch.ts';
import { validateCanvasConnectionStructure } from '../../shared/graph/canvasConnectionStructure.ts';
import { canonicalJson } from '../../shared/validation/compatKernel.ts';
import { sanitizeEdges, sanitizeNodes } from './persistSanitize.ts';

interface Graph {
  nodes: SerializedCanvasNode[];
  edges: SerializedCanvasEdge[];
}

export interface ThreeWayRebaseResult {
  graph: Graph;
  overlapped: boolean;
  overlapNodeIds: string[];
  replayHistory: (frame: Graph) => Graph | undefined;
}

const ATOMIC_NODE_KEYS = ['type', 'position', 'style', 'extent', 'parentId', 'draggable', 'selectable', 'deletable', 'zIndex'] as const;
const TRANSIENT_NODE_KEYS = ['selected', 'dragging', 'resizing', 'measured', 'positionAbsolute', 'width', 'height'] as const;
const TERMINAL_EXECUTION_STATUSES = new Set(['completed', 'error', 'skipped']);
const IN_FLIGHT_EXECUTION_STATUSES = new Set(['pending', 'running']);
const CLIP_PROTECTED_FIELDS = new Set([
  'clipExportReceipts',
  'draftRevision',
  'outputVideoUrl',
  'outputMediaHandle',
  'outputRevision',
  'outputDurationMs',
  'outputWidth',
  'outputHeight',
  'thumbnailUrl',
  'outputThumbnailUrl',
]);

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

function mergeDataRecord(
  base: Record<string, unknown>,
  local: Record<string, unknown>,
  remote: Record<string, unknown>,
  opts: { recurseKeys?: ReadonlySet<string>; protectedKeys?: ReadonlySet<string> },
  onOverlap: () => void,
): Record<string, unknown> {
  const keys = new Set([...Object.keys(base), ...Object.keys(local), ...Object.keys(remote)]);
  const merged: Record<string, unknown> = {};
  for (const key of keys) {
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
    const baseHas = Object.prototype.hasOwnProperty.call(base, key) && base[key] !== undefined;
    const localHas = Object.prototype.hasOwnProperty.call(local, key) && local[key] !== undefined;
    const remoteHas = Object.prototype.hasOwnProperty.call(remote, key) && remote[key] !== undefined;
    const baseVal = baseHas ? base[key] : undefined;
    const localVal = localHas ? local[key] : undefined;
    const remoteVal = remoteHas ? remote[key] : undefined;

    if (opts.protectedKeys?.has(key) && remoteHas && !sameValue(remoteVal, baseVal)) {
      merged[key] = cloneJson(remoteVal);
      continue;
    }
    if (sameValue(localVal, baseVal)) {
      if (remoteHas) merged[key] = cloneJson(remoteVal);
      continue;
    }
    if (sameValue(remoteVal, baseVal) || sameValue(localVal, remoteVal)) {
      if (localHas) merged[key] = cloneJson(localVal);
      continue;
    }
    if (opts.recurseKeys?.has(key) && isPlainObject(localVal) && isPlainObject(remoteVal)) {
      merged[key] = mergeDataRecord(isPlainObject(baseVal) ? baseVal : {}, localVal, remoteVal, {}, onOverlap);
      continue;
    }
    onOverlap();
    if (localHas) merged[key] = cloneJson(localVal);
  }
  return merged;
}

function hostProtectedKeys(
  baseClean: SerializedCanvasNode,
  localClean: SerializedCanvasNode,
  remoteClean: SerializedCanvasNode,
): ReadonlySet<string> {
  const keys = new Set<string>();
  const remoteStatus = remoteClean.data?.executionStatus;
  const localStatus = localClean.data?.executionStatus;
  const remoteExecId = typeof remoteClean.data?.lastExecutionId === 'string' ? remoteClean.data.lastExecutionId : '';
  const localExecId = typeof localClean.data?.lastExecutionId === 'string' ? localClean.data.lastExecutionId : '';
  const newerLocalRun = Boolean(
    localExecId
    && localExecId !== baseClean.data?.lastExecutionId
    && localExecId !== remoteExecId,
  );
  if (
    typeof remoteStatus === 'string'
    && TERMINAL_EXECUTION_STATUSES.has(remoteStatus)
    && !newerLocalRun
    && (localStatus === undefined || (typeof localStatus === 'string' && IN_FLIGHT_EXECUTION_STATUSES.has(localStatus)))
  ) {
    for (const key of EXECUTION_OUTCOME_FIELDS) keys.add(key);
  }
  if (remoteClean.type === 'video_composition') {
    const baseReceipts = Array.isArray(baseClean.data?.clipExportReceipts) ? baseClean.data.clipExportReceipts : [];
    const remoteReceipts = Array.isArray(remoteClean.data?.clipExportReceipts) ? remoteClean.data.clipExportReceipts : [];
    const clipAdvanced = remoteReceipts.length > baseReceipts.length
      && sameValue(baseReceipts, remoteReceipts.slice(0, baseReceipts.length));
    const revAdvanced = typeof remoteClean.data?.draftRevision === 'number'
      && (typeof baseClean.data?.draftRevision !== 'number' || remoteClean.data.draftRevision > baseClean.data.draftRevision);
    if (clipAdvanced || revAdvanced) {
      for (const key of CLIP_PROTECTED_FIELDS) keys.add(key);
    }
  }
  return keys;
}

function mergeNodeThreeWay(
  baseClean: SerializedCanvasNode,
  localRaw: SerializedCanvasNode,
  localClean: SerializedCanvasNode,
  remoteClean: SerializedCanvasNode,
  markOverlap: () => void,
): SerializedCanvasNode {
  const out: Record<string, unknown> = { id: localRaw.id };
  const baseRec = baseClean as SerializedCanvasNode & Record<string, unknown>;
  const localRec = localClean as SerializedCanvasNode & Record<string, unknown>;
  const remoteRec = remoteClean as SerializedCanvasNode & Record<string, unknown>;
  for (const key of ATOMIC_NODE_KEYS) {
    const baseHas = Object.prototype.hasOwnProperty.call(baseRec, key) && baseRec[key] !== undefined;
    const localHas = Object.prototype.hasOwnProperty.call(localRec, key) && localRec[key] !== undefined;
    const remoteHas = Object.prototype.hasOwnProperty.call(remoteRec, key) && remoteRec[key] !== undefined;
    const baseVal = baseHas ? baseRec[key] : undefined;
    const localVal = localHas ? localRec[key] : undefined;
    const remoteVal = remoteHas ? remoteRec[key] : undefined;
    if (sameValue(localVal, baseVal)) {
      if (remoteHas) out[key] = cloneJson(remoteVal);
    } else if (sameValue(remoteVal, baseVal) || sameValue(localVal, remoteVal)) {
      if (localHas) out[key] = cloneJson(localVal);
    } else {
      markOverlap();
      if (localHas) out[key] = cloneJson(localVal);
    }
  }
  // Preserve ephemeral React Flow selection/measure/drag fields from live local node.
  const rawRec = localRaw as SerializedCanvasNode & Record<string, unknown>;
  for (const key of TRANSIENT_NODE_KEYS) {
    if (Object.prototype.hasOwnProperty.call(rawRec, key) && rawRec[key] !== undefined) {
      out[key] = rawRec[key];
    }
  }
  const protectedKeys = hostProtectedKeys(baseClean, localClean, remoteClean);
  const localData = isPlainObject(localRaw.data) ? localRaw.data : {};
  const mergedData = mergeDataRecord(
    isPlainObject(baseClean.data) ? baseClean.data : {},
    isPlainObject(localClean.data) ? localClean.data : {},
    isPlainObject(remoteClean.data) ? remoteClean.data : {},
    { recurseKeys: new Set(['params']), protectedKeys },
    markOverlap,
  );
  // Restore runtime-only injected fields (`__catalog`, `__workspaceId`, `nodeHeight`).
  for (const runtimeKey of ['__catalog', '__workspaceId', 'nodeHeight'] as const) {
    if (Object.prototype.hasOwnProperty.call(localData, runtimeKey) && localData[runtimeKey] !== undefined) {
      mergedData[runtimeKey] = localData[runtimeKey];
    }
  }
  out.data = mergedData;
  return out as unknown as SerializedCanvasNode;
}

function stripNodeHeight(node: SerializedCanvasNode): SerializedCanvasNode {
  const data = isPlainObject(node.data) ? { ...node.data } : {};
  delete data.nodeHeight;
  const { width: _w, height: _h, ...rest } = node as SerializedCanvasNode & Record<string, unknown>;
  return { ...rest, data } as SerializedCanvasNode;
}

export function rebaseGraphThreeWay(input: {
  base: Graph;
  local: Graph;
  remote: Graph;
  workspaceId: string;
}): ThreeWayRebaseResult {
  const cleanBaseNodes = sanitizeNodes(input.base.nodes, { workspaceId: input.workspaceId });
  const cleanRemoteNodes = sanitizeNodes(input.remote.nodes, { workspaceId: input.workspaceId });
  const cleanBaseEdges = sanitizeEdges(input.base.edges);
  const cleanRemoteEdges = sanitizeEdges(input.remote.edges);

  const baseNodesById = new Map(cleanBaseNodes.map((node) => [node.id, node]));
  const remoteNodesById = new Map(cleanRemoteNodes.map((node) => [node.id, node]));
  const baseEdgesById = new Map(cleanBaseEdges.map((edge) => [edge.id, edge]));
  const remoteEdgesById = new Map(cleanRemoteEdges.map((edge) => [edge.id, edge]));

  function apply(target: Graph, isHistoryReplay: boolean): { graph: Graph; overlapped: boolean; overlapNodeIds: string[] } {
    let overlapped = false;
    const overlapNodeIds = new Set<string>();
    const cleanTargetNodes = sanitizeNodes(target.nodes, { workspaceId: input.workspaceId });
    const cleanTargetEdges = sanitizeEdges(target.edges);
    const localRawById = new Map(target.nodes.map((node) => [node.id, node]));
    const localCleanById = new Map(cleanTargetNodes.map((node) => [node.id, node]));
    const localEdgeRawById = new Map(target.edges.map((edge) => [edge.id, edge]));
    const localEdgeCleanById = new Map(cleanTargetEdges.map((edge) => [edge.id, edge]));

    const mergedNodes: SerializedCanvasNode[] = [];
    const seenNodeIds = new Set<string>();

    // Preserve local ordering first, then append remote-only additions.
    for (const localRaw of target.nodes) {
      const id = localRaw.id;
      seenNodeIds.add(id);
      const baseNode = baseNodesById.get(id);
      const remoteNode = remoteNodesById.get(id);
      const localClean = localCleanById.get(id)!;

      if (baseNode && !remoteNode) {
        // Remote deleted this node: drop if local didn't edit it; otherwise keep local & flag overlap.
        if (!sameValue(stripNodeHeight(localClean), stripNodeHeight(baseNode))) {
          if (!isHistoryReplay) {
            overlapped = true;
            overlapNodeIds.add(id);
          }
          mergedNodes.push(localRaw);
        }
        continue;
      }
      if (!baseNode && !remoteNode) {
        mergedNodes.push(localRaw);
        continue;
      }
      if (!baseNode && remoteNode) {
        // Both added the same ID concurrently.
        if (sameValue(stripNodeHeight(localClean), stripNodeHeight(remoteNode))) {
          mergedNodes.push(localRaw);
        } else {
          if (!isHistoryReplay) {
            overlapped = true;
            overlapNodeIds.add(id);
          }
          mergedNodes.push(localRaw);
        }
        continue;
      }
      if (baseNode && remoteNode) {
        if (sameValue(stripNodeHeight(remoteNode), stripNodeHeight(baseNode))) {
          mergedNodes.push(localRaw);
        } else {
          mergedNodes.push(mergeNodeThreeWay(
            baseNode,
            localRaw,
            localClean,
            remoteNode,
            () => {
              if (!isHistoryReplay) {
                overlapped = true;
                overlapNodeIds.add(id);
              }
            },
          ));
        }
      }
    }

    for (const remoteNode of cleanRemoteNodes) {
      if (seenNodeIds.has(remoteNode.id)) continue;
      const baseNode = baseNodesById.get(remoteNode.id);
      if (!baseNode) {
        mergedNodes.push(cloneJson(remoteNode));
        continue;
      }
      // Local deleted a node that remote also changed.
      if (!sameValue(stripNodeHeight(remoteNode), stripNodeHeight(baseNode))) {
        if (!isHistoryReplay) {
          overlapped = true;
          overlapNodeIds.add(remoteNode.id);
        }
      }
    }

    const survivingNodeIds = new Set(mergedNodes.map((node) => node.id));
    const mergedEdges: SerializedCanvasEdge[] = [];
    const seenEdgeIds = new Set<string>();

    for (const localRawEdge of target.edges) {
      const id = localRawEdge.id;
      seenEdgeIds.add(id);
      if (!survivingNodeIds.has(localRawEdge.source) || !survivingNodeIds.has(localRawEdge.target)) {
        continue;
      }
      const baseEdge = baseEdgesById.get(id);
      const remoteEdge = remoteEdgesById.get(id);
      const localClean = localEdgeCleanById.get(id)!;

      if (baseEdge && !remoteEdge) {
        if (!sameValue(localClean, baseEdge)) {
          if (!isHistoryReplay) overlapped = true;
          mergedEdges.push(localRawEdge);
        }
        continue;
      }
      if (!baseEdge && !remoteEdge) {
        mergedEdges.push(localRawEdge);
        continue;
      }
      if (!baseEdge && remoteEdge) {
        if (!sameValue(localClean, remoteEdge) && !isHistoryReplay) overlapped = true;
        mergedEdges.push(localRawEdge);
        continue;
      }
      if (baseEdge && remoteEdge) {
        if (sameValue(remoteEdge, baseEdge) || sameValue(localClean, remoteEdge)) {
          mergedEdges.push(localRawEdge);
        } else if (sameValue(localClean, baseEdge)) {
          mergedEdges.push(cloneJson(remoteEdge));
        } else {
          if (!isHistoryReplay) overlapped = true;
          mergedEdges.push(localRawEdge);
        }
      }
    }

    for (const remoteEdge of cleanRemoteEdges) {
      if (seenEdgeIds.has(remoteEdge.id)) continue;
      if (!survivingNodeIds.has(remoteEdge.source) || !survivingNodeIds.has(remoteEdge.target)) {
        continue;
      }
      const baseEdge = baseEdgesById.get(remoteEdge.id);
      if (baseEdge) {
        // Local deleted this edge.
        if (!sameValue(remoteEdge, baseEdge) && !isHistoryReplay) {
          overlapped = true;
        }
        continue;
      }
      // Remote added a new edge: verify DAG acyclicity & port structure before accepting.
      const structure = validateCanvasConnectionStructure(remoteEdge, mergedNodes, mergedEdges);
      if (!structure.valid) {
        if (!isHistoryReplay) {
          overlapped = true;
          overlapNodeIds.add(remoteEdge.target);
        }
        continue;
      }
      mergedEdges.push(cloneJson(remoteEdge));
    }

    void localRawById;
    void localEdgeRawById;
    return {
      graph: { nodes: mergedNodes, edges: mergedEdges },
      overlapped,
      overlapNodeIds: [...overlapNodeIds],
    };
  }

  const live = apply(input.local, false);
  return {
    graph: live.graph,
    overlapped: live.overlapped,
    overlapNodeIds: live.overlapNodeIds,
    replayHistory: (frame: Graph) => apply(frame, true).graph,
  };
}
