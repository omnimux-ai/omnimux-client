/**
 * Pure slot-finding, lineage-edge, and group-expansion helpers shared by all
 * video-node downstream tool planners (trim, crop, subtitle removal, separate
 * A/V, reverse prompt, breakdown, reshoot, smart extend, element replace).
 */

import { buildParentGroupExpansionPatch } from './planVideoExtractionDownstream.ts';
import { findDerivedDownstreamPosition } from './toolbarDerivedTaskContract.ts';

export const VIDEO_DOWNSTREAM_GAP_X = 120;
export const VIDEO_DOWNSTREAM_NODE_WIDTH = 350;
export const MAX_VIDEO_TOOL_LABEL_LEN = 200;

const CONTROL_CHAR_RE = /[\x00-\x1f\x7f-\x9f\u2028\u2029]+/g;

export interface DownstreamGraphNode {
  id: string;
  type?: string;
  parentId?: string;
  width?: number;
  height?: number;
  style?: object;
  position?: { x: number; y: number };
  data?: Record<string, unknown>;
}

export interface DownstreamEdge {
  id: string;
  source: string;
  target: string;
  sourceHandle: string;
  targetHandle: string;
}

export interface DownstreamNodePatch {
  nodeId: string;
  data: Record<string, unknown>;
  node?: Record<string, unknown>;
}

export interface DownstreamCreatedNode {
  id: string;
  type: 'material';
  position: { x: number; y: number };
  selected: boolean;
  parentId?: string;
  extent?: 'parent';
  data: Record<string, unknown>;
}

export function sanitizeVideoToolLabel(
  raw?: string,
  maxLen: number = MAX_VIDEO_TOOL_LABEL_LEN,
): string {
  if (typeof raw !== 'string') return '';
  const cleaned = raw.replace(CONTROL_CHAR_RE, ' ').replace(/\s+/g, ' ').trim();
  if (!cleaned) return '';
  return cleaned.length <= maxLen ? cleaned : cleaned.slice(0, maxLen).trimEnd();
}

export function estimateDownstreamHeight(
  nodeWidth: number,
  aspectWidth?: number,
  aspectHeight?: number,
  fallbackHeight = 220,
): number {
  const w = Number.isFinite(nodeWidth) && nodeWidth > 0 ? nodeWidth : VIDEO_DOWNSTREAM_NODE_WIDTH;
  if (
    Number.isFinite(aspectWidth) &&
    Number.isFinite(aspectHeight) &&
    (aspectWidth as number) > 0 &&
    (aspectHeight as number) > 0
  ) {
    return Math.max(80, Math.min(800, Math.round(w / ((aspectWidth as number) / (aspectHeight as number)))));
  }
  return fallbackHeight;
}

/**
 * Find the first non-overlapping Y slot in the right-hand column adjacent to
 * the source video node, delegating collision resolution to the canonical
 * `findDerivedDownstreamPosition` helper while supporting `occupiedExtra`.
 */
export function findNextDownstreamSlot(input: {
  sourceNodeId: string;
  sourcePosition: { x: number; y: number };
  sourceNodeWidth: number;
  parentGroupId?: string;
  slotHeight: number;
  preferredYOffset?: number;
  currentNodes: readonly DownstreamGraphNode[];
  occupiedExtra?: ReadonlyArray<{ x: number; y: number }>;
  gapX?: number;
}): { x: number; y: number } {
  const extraNodes = (input.occupiedExtra ?? []).map((pt, index) => ({
    id: `__extra_slot_${index}`,
    parentId: input.parentGroupId,
    position: pt,
  }));
  return findDerivedDownstreamPosition({
    sourceNodeId: input.sourceNodeId,
    sourcePosition: input.sourcePosition,
    sourceNodeWidth: input.sourceNodeWidth,
    estimatedHeight: input.slotHeight,
    preferredYOffset: input.preferredYOffset,
    parentGroupId: input.parentGroupId,
    currentNodes: [...input.currentNodes, ...extraNodes],
    horizontalGap: input.gapX ?? VIDEO_DOWNSTREAM_GAP_X,
    rowStep: Math.max(input.slotHeight + 48, 320),
    overlapX: 420,
    overlapY: Math.max(input.slotHeight, 240),
    maxSteps: 50,
  });
}

export function buildLineageEdge(sourceId: string, targetId: string): DownstreamEdge {
  return {
    id: `edge_${sourceId}_${targetId}`,
    source: sourceId,
    target: targetId,
    sourceHandle: 'out',
    targetHandle: 'in',
  };
}

export function buildDerivedGroupPatch(
  currentNodes: readonly DownstreamGraphNode[],
  parentGroupId: string | undefined,
  createdNodes: readonly DownstreamCreatedNode[],
): DownstreamNodePatch | null {
  if (!parentGroupId || createdNodes.length === 0) return null;
  const patch = buildParentGroupExpansionPatch(
    currentNodes as any,
    parentGroupId,
    createdNodes as any,
    [],
  );
  return (patch as DownstreamNodePatch | null) ?? null;
}
