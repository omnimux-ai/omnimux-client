/**
 * Pure downstream node planner for the video node `智能续写` tool.
 *
 * Always creates a configure-before-run `video-generation` node (`status: 'empty'`,
 * `executionStatus: 'idle'`). Never auto-submits paid generation requests.
 */

import type { ResolvedCloudVideoModel } from '../../../shared/videoTools/cloudVideoToolCatalog.ts';
import {
  VIDEO_DOWNSTREAM_NODE_WIDTH,
  buildDerivedGroupPatch,
  buildLineageEdge,
  estimateDownstreamHeight,
  findNextDownstreamSlot,
  sanitizeVideoToolLabel,
  type DownstreamCreatedNode,
  type DownstreamEdge,
  type DownstreamGraphNode,
  type DownstreamNodePatch,
} from './videoToolDownstreamPlanner.ts';

export const VIDEO_SMART_EXTEND_ORIGIN = 'video_smart_extend';
export const FULL_RANGE_TOLERANCE_SECONDS = 0.05;

export function isFullRangeExtend(
  startSeconds: number,
  endSeconds: number,
  durationSeconds: number,
): boolean {
  if (!Number.isFinite(durationSeconds) || durationSeconds <= 0) return true;
  if (!Number.isFinite(startSeconds) || !Number.isFinite(endSeconds)) return true;
  return startSeconds <= FULL_RANGE_TOLERANCE_SECONDS
    && endSeconds >= durationSeconds - FULL_RANGE_TOLERANCE_SECONDS;
}

export function buildSmartExtendNodeLabel(videoLabel: string | undefined, suffix: string): string {
  const base = sanitizeVideoToolLabel(videoLabel, 80);
  return base ? `${base} ${suffix}` : suffix;
}

export interface PlanVideoSmartExtendNodeInput {
  sourceVideoNodeId: string;
  sourcePosition: { x: number; y: number };
  sourceNodeWidth: number;
  parentGroupId?: string;
  label: string;
  prompt: string;
  model: ResolvedCloudVideoModel;
  aspectWidth?: number;
  aspectHeight?: number;
  currentNodes: readonly DownstreamGraphNode[];
  currentEdges?: readonly DownstreamEdge[];
  createNodeId?: () => string;
}

export interface VideoSmartExtendNodePlan {
  targetNodeId: string;
  addNodes: DownstreamCreatedNode[];
  addEdges: DownstreamEdge[];
  nodePatches: DownstreamNodePatch[];
}

export function planVideoSmartExtendNode(input: PlanVideoSmartExtendNodeInput): VideoSmartExtendNodePlan {
  const targetNodeId =
    input.createNodeId?.() ?? `node_extend_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const nodeLabel = sanitizeVideoToolLabel(input.label) || '智能续写';
  const slotHeight = estimateDownstreamHeight(
    VIDEO_DOWNSTREAM_NODE_WIDTH,
    input.aspectWidth,
    input.aspectHeight,
    240,
  );
  const position = findNextDownstreamSlot({
    sourceNodeId: input.sourceVideoNodeId,
    sourcePosition: input.sourcePosition,
    sourceNodeWidth: input.sourceNodeWidth,
    parentGroupId: input.parentGroupId,
    slotHeight,
    currentNodes: input.currentNodes,
  });

  const params: Record<string, unknown> = {
    ...input.model.defaultParams,
    model: input.model.modelId,
    operation: input.model.operationId,
    ...(input.model.routing ? { routing: input.model.routing } : {}),
  };

  const newNode: DownstreamCreatedNode = {
    id: targetNodeId,
    type: 'material',
    position,
    selected: true,
    ...(input.parentGroupId ? { parentId: input.parentGroupId, extent: 'parent' as const } : {}),
    data: {
      label: nodeLabel,
      materialType: 'video',
      nodeKind: 'generate',
      tool: 'video-generation',
      selectedTool: 'video-generation',
      prompt: input.prompt.trim(),
      status: 'empty',
      executionStatus: 'idle',
      origin: VIDEO_SMART_EXTEND_ORIGIN,
      sourceVideoNodeId: input.sourceVideoNodeId,
      nodeWidth: VIDEO_DOWNSTREAM_NODE_WIDTH,
      params,
    },
  };

  const parentPatch = buildDerivedGroupPatch(input.currentNodes, input.parentGroupId, [newNode]);
  return {
    targetNodeId,
    addNodes: [newNode],
    addEdges: [buildLineageEdge(input.sourceVideoNodeId, targetNodeId)],
    nodePatches: parentPatch ? [parentPatch] : [],
  };
}
