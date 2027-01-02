/**
 * Pure viewport framing planner for inline node tools and newly spawned
 * downstream tool cards. Computes the minimal pan (and gentle zoom-out when
 * the active stack exceeds the safe viewport) without disturbing already-framed
 * content.
 */

import type { ImageToolMode } from '../../../shared/imageTools/types.ts';

export const DEFAULT_TOOL_PAN_DURATION = 260;
export const DEFAULT_SAFE_TOP_PX = 76;
export const DEFAULT_HEADER_CLEARANCE_PX = 32;
export const DEFAULT_SAFE_BOTTOM_INLINE_PX = 24;
export const DEFAULT_SAFE_BOTTOM_DOCK_PX = 92;
export const DEFAULT_SAFE_HORIZONTAL_PX = 16;
export const DEFAULT_MIN_FIT_ZOOM = 0.65;
export const DEFAULT_PAN_TOLERANCE_PX = 2;

const DEFAULT_FALLBACK_NODE_SIZE = 350;

export interface ViewportState {
  x: number;
  y: number;
  zoom: number;
}

export interface NodeBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface CanvasNodeLike {
  id: string;
  position: { x: number; y: number };
  parentId?: string | null;
  width?: number | null;
  height?: number | null;
  measured?: { width?: number | null; height?: number | null } | null;
  data?: Record<string, unknown>;
}

export interface ToolVerticalAllowances {
  topPx: number;
  bottomPx: number;
}

export interface ToolViewportPanInput {
  nodeBounds: NodeBounds;
  viewport: ViewportState;
  containerWidth: number;
  containerHeight: number;
  /** Extra screen-px clearance above the node card (inline top capsule / header). */
  topAllowancePx?: number;
  /** Extra screen-px clearance below the node card (inline panel / ConfigPanel). */
  bottomAllowancePx?: number;
  /** Preferred screen-px width of a centered bottom panel or ConfigPanel. */
  panelWidthPx?: number;
  /** Keep the bottom panel footer visible when the combined stack exceeds availH. */
  preferBottomVisible?: boolean;
  safeTopPx?: number;
  safeBottomPx?: number;
  safeHorizontalPx?: number;
  minFitZoom?: number;
  durationMs?: number;
  tolerancePx?: number;
}

export type ToolViewportPanPlan =
  | { pan: false }
  | {
      pan: true;
      viewport: ViewportState;
      duration: number;
    };

function positiveFinite(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null;
}

function finiteOrZero(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

/**
 * Resolves a node's absolute flow-space bounding box across any nested
 * `parentId` chain while guarding against cyclic parent references.
 */
export function resolveAbsoluteNodeBounds(
  nodes: readonly CanvasNodeLike[] | undefined,
  nodeId: string,
): NodeBounds | null {
  if (!nodeId || !Array.isArray(nodes)) return null;
  const target = nodes.find((node) => node.id === nodeId);
  if (!target) return null;

  const byId = new Map<string, CanvasNodeLike>();
  for (const node of nodes) {
    byId.set(node.id, node);
  }

  let absX = finiteOrZero(target.position?.x);
  let absY = finiteOrZero(target.position?.y);
  const visited = new Set<string>([target.id]);
  let parentId = target.parentId;
  while (parentId && !visited.has(parentId)) {
    visited.add(parentId);
    const parent = byId.get(parentId);
    if (!parent) break;
    absX += finiteOrZero(parent.position?.x);
    absY += finiteOrZero(parent.position?.y);
    parentId = parent.parentId;
  }

  const width =
    positiveFinite(target.measured?.width)
    ?? positiveFinite(target.width)
    ?? positiveFinite(target.data?.nodeWidth)
    ?? DEFAULT_FALLBACK_NODE_SIZE;
  const height =
    positiveFinite(target.measured?.height)
    ?? positiveFinite(target.height)
    ?? positiveFinite(target.data?.nodeHeight)
    ?? DEFAULT_FALLBACK_NODE_SIZE;

  return { x: absX, y: absY, width, height };
}

/**
 * Fallback vertical screen-px allowances used before an inline image tool's
 * portal DOM has painted its final measured geometry.
 */
export function estimateInlineImageToolVerticalAllowances(
  mode: ImageToolMode | undefined,
): ToolVerticalAllowances {
  switch (mode) {
    case 'multi_angle':
    case 'relight':
      return { topPx: DEFAULT_HEADER_CLEARANCE_PX, bottomPx: 260 };
    case 'grid_split':
      return { topPx: DEFAULT_HEADER_CLEARANCE_PX, bottomPx: 84 };
    case 'crop':
    case 'annotate':
    case 'remove_watermark':
      return { topPx: 84, bottomPx: 0 };
    case 'emotion':
      return { topPx: 84, bottomPx: 300 };
    case 'element_edit':
    case 'erase':
    case 'inpaint':
    case 'outpaint':
    case 'layer_separation':
      return { topPx: 84, bottomPx: 260 };
    default:
      return { topPx: 0, bottomPx: 0 };
  }
}

export function planToolViewportPan(input: ToolViewportPanInput): ToolViewportPanPlan {
  const {
    nodeBounds,
    viewport,
    containerWidth,
    containerHeight,
    topAllowancePx = 0,
    bottomAllowancePx = 0,
    panelWidthPx = 0,
    preferBottomVisible = false,
    safeTopPx = DEFAULT_SAFE_TOP_PX,
    safeBottomPx = DEFAULT_SAFE_BOTTOM_INLINE_PX,
    safeHorizontalPx = DEFAULT_SAFE_HORIZONTAL_PX,
    minFitZoom = DEFAULT_MIN_FIT_ZOOM,
    durationMs = DEFAULT_TOOL_PAN_DURATION,
    tolerancePx = DEFAULT_PAN_TOLERANCE_PX,
  } = input;

  const z0 = positiveFinite(viewport.zoom);
  if (
    !z0
    || !Number.isFinite(viewport.x)
    || !Number.isFinite(viewport.y)
    || !Number.isFinite(containerWidth)
    || !Number.isFinite(containerHeight)
    || containerWidth <= 0
    || containerHeight <= 0
    || !Number.isFinite(nodeBounds.x)
    || !Number.isFinite(nodeBounds.y)
    || !Number.isFinite(nodeBounds.width)
    || !Number.isFinite(nodeBounds.height)
    || nodeBounds.width <= 0
    || nodeBounds.height <= 0
  ) {
    return { pan: false };
  }

  const safeTop = Math.max(0, safeTopPx);
  const safeBottomEdge = containerHeight - Math.max(0, safeBottomPx);
  const safeLeft = Math.max(0, safeHorizontalPx);
  const safeRight = containerWidth - Math.max(0, safeHorizontalPx);
  const availW = Math.max(1, safeRight - safeLeft);
  const availH = Math.max(1, safeBottomEdge - safeTop);

  const topAllowance = Math.max(0, finiteOrZero(topAllowancePx));
  const bottomAllowance = Math.max(0, finiteOrZero(bottomAllowancePx));
  const panelWidth = Math.max(0, finiteOrZero(panelWidthPx));

  // Never zoom in automatically, and never push zoom below the caller's floor
  // unless the user was already zoomed out further.
  const floorZoom = Math.min(z0, positiveFinite(minFitZoom) ?? DEFAULT_MIN_FIT_ZOOM);
  let targetZoom = z0;

  if (nodeBounds.height * z0 + topAllowance + bottomAllowance > availH + tolerancePx) {
    const remainingForNode = availH - topAllowance - bottomAllowance;
    const neededHZoom = remainingForNode > 0 ? remainingForNode / nodeBounds.height : floorZoom;
    targetZoom = Math.min(targetZoom, Math.max(floorZoom, neededHZoom));
  }

  if (nodeBounds.width * z0 > availW + tolerancePx) {
    const neededWZoom = availW / nodeBounds.width;
    targetZoom = Math.min(targetZoom, Math.max(floorZoom, neededWZoom));
  }

  // Anchor zoom adjustments on the node's current on-screen center before shifting.
  const nodeFlowCenterX = nodeBounds.x + nodeBounds.width / 2;
  const nodeFlowCenterY = nodeBounds.y + nodeBounds.height / 2;
  const baseTx =
    targetZoom === z0
      ? viewport.x
      : nodeFlowCenterX * z0 + viewport.x - nodeFlowCenterX * targetZoom;
  const baseTy =
    targetZoom === z0
      ? viewport.y
      : nodeFlowCenterY * z0 + viewport.y - nodeFlowCenterY * targetZoom;

  const nodeCenterScreenX = nodeFlowCenterX * targetZoom + baseTx;
  const effectiveW = Math.max(nodeBounds.width * targetZoom, panelWidth);
  const boxLeft = nodeCenterScreenX - effectiveW / 2;
  const boxRight = nodeCenterScreenX + effectiveW / 2;

  const nodeTopScreen = nodeBounds.y * targetZoom + baseTy;
  const nodeBottomScreen = (nodeBounds.y + nodeBounds.height) * targetZoom + baseTy;
  const boxTop = nodeTopScreen - topAllowance;
  const boxBottom = nodeBottomScreen + bottomAllowance;
  const boxHeight = boxBottom - boxTop;

  let dx = 0;
  if (effectiveW >= availW) {
    const targetCenterX = (safeLeft + safeRight) / 2;
    const shift = targetCenterX - nodeCenterScreenX;
    if (Math.abs(shift) > tolerancePx) dx = shift;
  } else if (boxLeft < safeLeft - tolerancePx) {
    dx = safeLeft - boxLeft;
  } else if (boxRight > safeRight + tolerancePx) {
    dx = safeRight - boxRight;
  }

  let dy = 0;
  if (boxHeight >= availH) {
    if (preferBottomVisible && bottomAllowance > 0 && bottomAllowance <= availH) {
      // Bottom-anchored ConfigPanel: keep the full bottom panel (and submit
      // footer) inside [safeTop, safeBottomEdge] instead of pushing it off-screen.
      const shift = safeBottomEdge - boxBottom;
      if (Math.abs(shift) > tolerancePx) dy = shift;
    } else {
      // When the combined stack still exceeds the viewport at floorZoom, keep
      // the top capsule / card header inside safeTop instead of clipping both ends.
      const shift = safeTop - boxTop;
      if (Math.abs(shift) > tolerancePx) dy = shift;
    }
  } else if (boxTop < safeTop - tolerancePx) {
    dy = safeTop - boxTop;
  } else if (boxBottom > safeBottomEdge + tolerancePx) {
    dy = safeBottomEdge - boxBottom;
  }

  const nextX = baseTx + dx;
  const nextY = baseTy + dy;

  if (
    Math.abs(targetZoom - z0) < 0.001
    && Math.abs(nextX - viewport.x) <= tolerancePx
    && Math.abs(nextY - viewport.y) <= tolerancePx
  ) {
    return { pan: false };
  }

  return {
    pan: true,
    viewport: { x: nextX, y: nextY, zoom: targetZoom },
    duration: Math.max(0, finiteOrZero(durationMs)),
  };
}
