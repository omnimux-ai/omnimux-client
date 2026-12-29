/**
 * Execution subgraph resolution — M3 port of Gxgen
 * `server/src/routes/canvas/executionSubgraph.ts` (pure algorithm, strict).
 *
 * full: the whole graph.
 * subset: the selected nodes plus their transitive upstream closure (induced subgraph) — Gxgen semantics.
 * single: only the selected nodes (inheriting existing upstream output artifacts without re-execution).
 */

import { resolveNodeKind } from '../../shared/graph/materialNode.ts';
import { isVideoDerivedLineageTarget } from '../../shared/videoTools/lineageOrigins.ts';
import { isAudioDerivedLineageTarget } from '../../shared/audioTools/audioLineageOrigins.ts';
import { materialTools } from '../../shared/specs/nodes/materialNodeSpec.ts';

export type ExecutionMode = 'full' | 'subset' | 'single';

const MEDIA_TYPES = new Set(['image', 'video', 'audio']);

/** Media generate (image/video/audio) requires a bound local project. Text generate does not. */
export function subgraphContainsMediaGenerate(
  nodes: Array<{ type?: string; data?: Record<string, unknown> }>,
): boolean {
  for (const node of nodes) {
    if (node.type !== 'material') continue;
    const data = node.data ?? {};
    const materialType = data.materialType;
    if (typeof materialType !== 'string' || !MEDIA_TYPES.has(materialType)) continue;
    const capabilityId = typeof data.outputCapabilityId === 'string' ? data.outputCapabilityId : '';
    if (capabilityId && materialTools[capabilityId]?.executorKey) continue;
    try {
      if (resolveNodeKind(data) === 'generate') return true;
    } catch {
      return true;
    }
  }
  return false;
}

const SUPPORTED_EXECUTION_MODES = new Set<string>(['full', 'subset', 'single']);

export function toExecutionMode(value: unknown): ExecutionMode {
  if (value === undefined || value === null) return 'full';
  if (typeof value !== 'string' || !SUPPORTED_EXECUTION_MODES.has(value)) {
    throw new Error('mode 必须是 full、subset 或 single');
  }
  return value as ExecutionMode;
}

export function normalizeNodeIds(nodeIds: unknown): string[] {
  if (!Array.isArray(nodeIds)) return [];
  const unique = new Set<string>();
  for (const nodeId of nodeIds) {
    if (typeof nodeId !== 'string') continue;
    const trimmed = nodeId.trim();
    if (trimmed) unique.add(trimmed);
  }
  return [...unique];
}

export interface SubgraphNodeLike {
  id: string;
  [key: string]: unknown;
}

export interface SubgraphEdgeLike {
  source: string;
  target: string;
  [key: string]: unknown;
}

export interface ResolvedExecutionSubgraph<TNode extends SubgraphNodeLike, TEdge extends SubgraphEdgeLike> {
  nodes: TNode[];
  edges: TEdge[];
  nodeIdSet: Set<string>;
  /** Explicit roots before expanding the upstream dependency closure. */
  requestedNodeIds?: string[];
}

/**
 * Video and audio toolbar tools link standalone derived import nodes back to
 * their source node for visual lineage only; they must not pull the source
 * into execution or block on it.
 */
export function isNonExecutingLineageEdge(
  edge: Pick<SubgraphEdgeLike, 'source' | 'target'>,
  nodeMap: ReadonlyMap<string, Pick<SubgraphNodeLike, 'id'> & { type?: unknown; data?: unknown }>,
): boolean {
  const targetNode = nodeMap.get(edge.target);
  if (!targetNode || targetNode.type !== 'material') return false;
  const rawData = targetNode.data;
  if (!rawData || typeof rawData !== 'object') return false;
  const data = rawData as Record<string, unknown>;
  const sourceNode = nodeMap.get(edge.source);
  if (!sourceNode || sourceNode.type !== 'material') return false;
  const sourceMaterialType = (sourceNode.data as Record<string, unknown> | undefined)?.materialType;
  const matchesVideo = sourceMaterialType === 'video' && isVideoDerivedLineageTarget(targetNode.type, data);
  const matchesAudio = sourceMaterialType === 'audio' && isAudioDerivedLineageTarget(targetNode.type, data);
  const matchesSlideshow =
    (sourceMaterialType === 'image' || sourceMaterialType === 'audio')
    && data.origin === 'image_slideshow'
    && data.materialType === 'video';
  if (!matchesVideo && !matchesAudio && !matchesSlideshow) return false;
  try {
    return resolveNodeKind(data) === 'import';
  } catch {
    return false;
  }
}

export function resolveExecutionSubgraph<TNode extends SubgraphNodeLike, TEdge extends SubgraphEdgeLike>(
  input: {
    nodes: TNode[];
    edges: TEdge[];
    executionMode: ExecutionMode;
    nodeIds: string[];
  },
): ResolvedExecutionSubgraph<TNode, TEdge> {
  const { nodes, edges, executionMode } = input;

  const nodeMap = new Map<string, TNode>();
  for (const node of nodes) {
    nodeMap.set(node.id, node);
  }

  if (executionMode === 'full') {
    const executableNodes = nodes.filter((n) => n.type !== 'group');
    return {
      nodes: executableNodes,
      edges: edges.filter((edge) => !isNonExecutingLineageEdge(edge, nodeMap)),
      nodeIdSet: new Set(executableNodes.map((node) => node.id)),
    };
  }

  const targetNodeIds = normalizeNodeIds(input.nodeIds);
  if (targetNodeIds.length === 0) {
    throw new Error(`${executionMode} 模式必须提供 nodeIds`);
  }

  const invalidNodeIds = targetNodeIds.filter((nodeId) => !nodeMap.has(nodeId));
  if (invalidNodeIds.length > 0) {
    throw new Error(`包含无效节点 ID: ${invalidNodeIds.join(', ')}`);
  }

  // single mode: only the selected target nodes; include incoming execution edges so upstream outputs can be wired
  if (executionMode === 'single') {
    const targetIdSet = new Set(targetNodeIds);
    const targetNodes = nodes.filter((node) => targetIdSet.has(node.id) && node.type !== 'group');
    return {
      nodes: targetNodes,
      edges: edges.filter(
        (edge) => targetIdSet.has(edge.target) && nodeMap.has(edge.source) && !isNonExecutingLineageEdge(edge, nodeMap),
      ),
      nodeIdSet: new Set(targetNodes.map((n) => n.id)),
      requestedNodeIds: targetNodeIds,
    };
  }

  // Incoming edge index (only execution edges between known nodes).
  const incomingMap = new Map<string, string[]>();
  for (const edge of edges) {
    if (!nodeMap.has(edge.source) || !nodeMap.has(edge.target) || isNonExecutingLineageEdge(edge, nodeMap)) continue;
    const incoming = incomingMap.get(edge.target) ?? [];
    incoming.push(edge.source);
    incomingMap.set(edge.target, incoming);
  }

  // Transitive upstream closure (DFS from the selected nodes).
  const closure = new Set<string>();
  const stack = [...targetNodeIds];
  while (stack.length > 0) {
    const current = stack.pop();
    if (!current || closure.has(current)) continue;
    closure.add(current);
    for (const upstream of incomingMap.get(current) ?? []) {
      if (!closure.has(upstream)) stack.push(upstream);
    }
  }

  const resultNodes = nodes.filter((node) => closure.has(node.id) && node.type !== 'group');

  return {
    nodes: resultNodes,
    edges: edges.filter(
      (edge) => closure.has(edge.source) && closure.has(edge.target) && !isNonExecutingLineageEdge(edge, nodeMap),
    ),
    nodeIdSet: new Set(resultNodes.map((n) => n.id)),
    requestedNodeIds: targetNodeIds,
  };
}
