/**
 * Compute minimal entity-level incremental PATCH payload between the last
 * confirmed server graph and the current live canvas graph.
 *
 * Reuses `persistSanitize.ts` so selection/measure/blob URLs never create
 * spurious patches or dirty the workspace.
 */
import type {
  SerializedCanvasEdge,
  SerializedCanvasNode,
  WorkspacePatchPayload,
} from '../../shared/canvasTypes';
import { canonicalJson } from '../../shared/validation/compatKernel.ts';
import { sanitizeEdges, sanitizeNodes } from './persistSanitize.ts';

export interface GraphCapture {
  nodes: SerializedCanvasNode[];
  edges: SerializedCanvasEdge[];
}

function stripLayoutDerived(node: SerializedCanvasNode): SerializedCanvasNode {
  const data = node.data && typeof node.data === 'object' ? { ...node.data } : {};
  delete data.nodeHeight;
  const { width: _w, height: _h, ...rest } = node as SerializedCanvasNode & Record<string, unknown>;
  return { ...rest, data } as SerializedCanvasNode;
}

function canonicalEntity(value: unknown): string {
  return canonicalJson(value);
}

export interface BuildWorkspacePatchOptions {
  workspaceId: string;
  baseVersion: number;
  operationId?: string;
  actor?: string;
  name?: string;
  expectedName?: string;
  forceHistorySnapshot?: boolean;
}

export function buildWorkspacePatch(
  base: GraphCapture,
  live: GraphCapture,
  opts: BuildWorkspacePatchOptions,
): WorkspacePatchPayload | null {
  const baseNodes = sanitizeNodes(base.nodes, { workspaceId: opts.workspaceId });
  const liveNodes = sanitizeNodes(live.nodes, { workspaceId: opts.workspaceId });
  const baseEdges = sanitizeEdges(base.edges);
  const liveEdges = sanitizeEdges(live.edges);

  const baseNodesById = new Map(baseNodes.map((node) => [node.id, node]));
  const liveNodesById = new Map(liveNodes.map((node) => [node.id, node]));
  const upsertNodes: SerializedCanvasNode[] = [];
  const deleteNodeIds: string[] = [];
  const expectedNodes: Record<string, SerializedCanvasNode> = {};

  for (const node of liveNodes) {
    const prev = baseNodesById.get(node.id);
    if (!prev) {
      upsertNodes.push(node);
      continue;
    }
    if (canonicalEntity(stripLayoutDerived(prev)) !== canonicalEntity(stripLayoutDerived(node))) {
      upsertNodes.push(node);
      expectedNodes[node.id] = prev;
    }
  }
  for (const [id, prev] of baseNodesById) {
    if (!liveNodesById.has(id)) {
      deleteNodeIds.push(id);
      expectedNodes[id] = prev;
    }
  }

  const baseEdgesById = new Map(baseEdges.map((edge) => [edge.id, edge]));
  const liveEdgesById = new Map(liveEdges.map((edge) => [edge.id, edge]));
  const upsertEdges: SerializedCanvasEdge[] = [];
  const deleteEdgeIds: string[] = [];
  const expectedEdges: Record<string, SerializedCanvasEdge> = {};

  for (const edge of liveEdges) {
    const prev = baseEdgesById.get(edge.id);
    if (!prev) {
      upsertEdges.push(edge);
      continue;
    }
    if (canonicalEntity(prev) !== canonicalEntity(edge)) {
      upsertEdges.push(edge);
      expectedEdges[edge.id] = prev;
    }
  }
  for (const [id, prev] of baseEdgesById) {
    if (!liveEdgesById.has(id)) {
      deleteEdgeIds.push(id);
      expectedEdges[id] = prev;
    }
  }

  const nameChanged = opts.name !== undefined && opts.expectedName !== undefined && opts.name !== opts.expectedName;
  const hasChanges = (
    upsertNodes.length > 0
    || deleteNodeIds.length > 0
    || upsertEdges.length > 0
    || deleteEdgeIds.length > 0
    || nameChanged
  );
  if (!hasChanges) return null;

  return {
    baseVersion: opts.baseVersion,
    ...(opts.operationId ? { operationId: opts.operationId } : {}),
    ...(opts.actor ? { actor: opts.actor } : {}),
    ...(nameChanged ? { name: opts.name, expectedName: opts.expectedName } : {}),
    ...(upsertNodes.length > 0 ? { upsertNodes } : {}),
    ...(deleteNodeIds.length > 0 ? { deleteNodeIds } : {}),
    ...(upsertEdges.length > 0 ? { upsertEdges } : {}),
    ...(deleteEdgeIds.length > 0 ? { deleteEdgeIds } : {}),
    ...(Object.keys(expectedNodes).length > 0 ? { expectedNodes } : {}),
    ...(Object.keys(expectedEdges).length > 0 ? { expectedEdges } : {}),
    ...(opts.forceHistorySnapshot ? { forceHistorySnapshot: true } : {}),
  };
}
