/**
 * Collision-free node placement computed against the freshly read workspace snapshot.
 *
 * Used by Agent write tools inside the CAS retry loop so parallel async
 * `workflow_node_add` / `workflow_graph_mutate` calls never stack nodes on top
 * of one another when media imports resolve out of order.
 */
import type { CanvasWorkspaceSnapshot, SerializedCanvasNode } from '../../shared/canvasTypes.ts';

export interface NodeSize {
  w: number;
  h: number;
}

export interface NodeRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface PlacementOptions {
  anchorNodeIds?: readonly string[];
  nodeSizes?: ReadonlyArray<NodeSize>;
  columns?: number;
  originX?: number;
  originY?: number;
  gapX?: number;
  colGap?: number;
  rowGap?: number;
  clearance?: number;
}

const DEFAULT_ORIGIN_X = 120;
const DEFAULT_ORIGIN_Y = 120;
const DEFAULT_GAP_X = 96;
const DEFAULT_COL_GAP = 96;
const DEFAULT_ROW_GAP = 64;
const DEFAULT_CLEARANCE = 36;

export function estimateNodeSize(node: Pick<SerializedCanvasNode, 'type' | 'width' | 'height' | 'data'>): NodeSize {
  const width = typeof node.width === 'number' && Number.isFinite(node.width) && node.width > 0
    ? node.width
    : undefined;
  const height = typeof node.height === 'number' && Number.isFinite(node.height) && node.height > 0
    ? node.height
    : undefined;
  if (width !== undefined && height !== undefined) {
    return { w: width, h: height };
  }
  const type = node.type;
  if (type === 'group') return { w: width ?? 600, h: height ?? 400 };
  if (type === 'table') return { w: width ?? 480, h: height ?? 320 };
  if (type === 'director') return { w: width ?? 420, h: height ?? 320 };
  if (type === 'material' && node.data?.materialType === 'text') {
    return { w: width ?? 320, h: height ?? 220 };
  }
  return { w: width ?? 340, h: height ?? 280 };
}

function rectsOverlap(a: NodeRect, b: NodeRect, padding: number): boolean {
  return (
    a.x < b.x + b.w + padding
    && a.x + a.w + padding > b.x
    && a.y < b.y + b.h + padding
    && a.y + a.h + padding > b.y
  );
}

function visibleObstacleRects(nodes: readonly SerializedCanvasNode[]): {
  rects: NodeRect[];
  byId: Map<string, NodeRect>;
} {
  const collapsedGroupIds = new Set<string>();
  const rawById = new Map<string, SerializedCanvasNode>();
  for (const node of nodes) {
    rawById.set(node.id, node);
    if (node.type === 'group' && node.data?.isCollapsed === true) {
      collapsedGroupIds.add(node.id);
    }
  }
  const rects: NodeRect[] = [];
  const byId = new Map<string, NodeRect>();
  for (const node of nodes) {
    const parentId = typeof node.parentId === 'string' ? node.parentId : undefined;
    const parent = parentId ? rawById.get(parentId) : undefined;
    const absX = (parent?.position.x ?? 0) + node.position.x;
    const absY = (parent?.position.y ?? 0) + node.position.y;
    const size = estimateNodeSize(node);
    const rect: NodeRect = { x: absX, y: absY, w: size.w, h: size.h };
    byId.set(node.id, rect);
    if (parentId && collapsedGroupIds.has(parentId)) continue;
    // Open group containers enclose children; skip the container body so children inside don't double-block unrelated rows unless collapsed.
    if (node.type === 'group' && node.data?.isCollapsed !== true) continue;
    rects.push(rect);
  }
  return { rects, byId };
}

function hasCollision(candidate: NodeRect, obstacles: readonly NodeRect[], clearance: number): boolean {
  for (const obs of obstacles) {
    if (rectsOverlap(candidate, obs, clearance)) return true;
  }
  return false;
}

/**
 * Plan `count` non-overlapping top-left coordinates given the current nodes.
 * Always checks against both existing obstacles and earlier nodes in the batch.
 */
export function planNonOverlappingPositions(
  existingNodes: readonly SerializedCanvasNode[],
  count: number,
  opts: PlacementOptions = {},
): Array<{ x: number; y: number }> {
  if (count <= 0) return [];
  const clearance = opts.clearance ?? DEFAULT_CLEARANCE;
  const gapX = opts.gapX ?? DEFAULT_GAP_X;
  const colGap = opts.colGap ?? DEFAULT_COL_GAP;
  const rowGap = opts.rowGap ?? DEFAULT_ROW_GAP;
  const originX = opts.originX ?? DEFAULT_ORIGIN_X;
  const originY = opts.originY ?? DEFAULT_ORIGIN_Y;
  const sizes: NodeSize[] = Array.from({ length: count }, (_, idx) => (
    opts.nodeSizes?.[idx] ?? { w: 340, h: 280 }
  ));

  const { rects: obstacles, byId } = visibleObstacleRects(existingNodes);
  let startX = originX;
  let startY = originY;

  const anchorRects = (opts.anchorNodeIds ?? [])
    .map((id) => byId.get(id))
    .filter((rect): rect is NodeRect => Boolean(rect));

  if (anchorRects.length > 0) {
    startX = Math.max(...anchorRects.map((rect) => rect.x + rect.w)) + gapX;
    startY = Math.min(...anchorRects.map((rect) => rect.y));
  } else if (obstacles.length > 0) {
    startX = Math.max(...obstacles.map((rect) => rect.x + rect.w)) + gapX;
    startY = Math.min(...obstacles.map((rect) => rect.y));
  }

  const columns = Math.max(1, opts.columns ?? Math.min(count, 4));
  const maxCellW = Math.max(...sizes.map((size) => size.w));
  const maxCellH = Math.max(...sizes.map((size) => size.h));
  const cellStepX = maxCellW + colGap;
  const cellStepY = maxCellH + rowGap;

  const occupied = obstacles.slice();
  const positions: Array<{ x: number; y: number }> = [];

  for (let idx = 0; idx < count; idx += 1) {
    const size = sizes[idx]!;
    const col = idx % columns;
    const row = Math.floor(idx / columns);
    let x = Math.round(startX + col * cellStepX);
    let y = Math.round(startY + row * cellStepY);

    let candidate: NodeRect = { x, y, w: size.w, h: size.h };
    let attempts = 0;
    while (hasCollision(candidate, occupied, clearance) && attempts < 1000) {
      attempts += 1;
      y = Math.round(y + cellStepY);
      candidate = { x, y, w: size.w, h: size.h };
      if (attempts % 12 === 0) {
        x = Math.round(x + cellStepX);
        y = Math.round(startY + row * cellStepY);
        candidate = { x, y, w: size.w, h: size.h };
      }
    }
    occupied.push(candidate);
    positions.push({ x: candidate.x, y: candidate.y });
  }

  return positions;
}

export function defaultNonOverlappingPosition(
  snapshot: Pick<CanvasWorkspaceSnapshot, 'nodes'>,
  opts: Omit<PlacementOptions, 'nodeSizes'> & { nodeSize?: NodeSize } = {},
): { x: number; y: number } {
  return planNonOverlappingPositions(snapshot.nodes, 1, {
    ...opts,
    ...(opts.nodeSize ? { nodeSizes: [opts.nodeSize] } : {}),
  })[0]!;
}
