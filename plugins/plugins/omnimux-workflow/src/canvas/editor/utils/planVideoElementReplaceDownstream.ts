/**
 * Pure downstream node planner for `元素替换与动作迁移`.
 *
 * Connects the source video node plus all deduplicated selected canvas image
 * nodes (bounded by `model.maxImageRefs`) to an unsubmitted `video-generation`
 * node (`status: 'empty'`, `executionStatus: 'idle'`).
 */

import type { ResolvedCloudVideoModel } from '../../../shared/videoTools/cloudVideoToolCatalog.ts';
import type { ElementReplaceMode } from '../../../shared/videoTools/elementReplaceContract.ts';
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

export const VIDEO_ELEMENT_REPLACE_ORIGIN = 'video_element_replace';
export const VIDEO_MOTION_TRANSFER_ORIGIN = 'video_motion_transfer';

export function resolveElementReplaceOrigin(mode: ElementReplaceMode): string {
  return mode === 'motion_transfer' ? VIDEO_MOTION_TRANSFER_ORIGIN : VIDEO_ELEMENT_REPLACE_ORIGIN;
}

export interface PlanVideoElementReplaceInput {
  mode: ElementReplaceMode;
  sourceVideoNodeId: string;
  sourcePosition: { x: number; y: number };
  sourceNodeWidth: number;
  parentGroupId?: string;
  selectedImageNodeIds: readonly string[];
  label: string;
  prompt: string;
  model: ResolvedCloudVideoModel;
  aspectWidth?: number;
  aspectHeight?: number;
  currentNodes: readonly DownstreamGraphNode[];
  createNodeId?: () => string;
}

export interface VideoElementReplacePlan {
  targetNodeId: string;
  attachedImageNodeIds: string[];
  addNodes: DownstreamCreatedNode[];
  addEdges: DownstreamEdge[];
  nodePatches: DownstreamNodePatch[];
}

export function planVideoElementReplaceNode(
  input: PlanVideoElementReplaceInput,
): VideoElementReplacePlan {
  const origin = resolveElementReplaceOrigin(input.mode);
  const liveImageIds = new Set(
    input.currentNodes
      .filter((n) => n.type === 'material' && n.data?.materialType === 'image' && n.id !== input.sourceVideoNodeId)
      .map((n) => n.id),
  );
  const uniqueIds: string[] = [];
  for (const rawId of input.selectedImageNodeIds) {
    if (!rawId || !liveImageIds.has(rawId) || uniqueIds.includes(rawId)) continue;
    uniqueIds.push(rawId);
  }
  const cappedIds =
    input.model.maxImageRefs !== null && Number.isFinite(input.model.maxImageRefs) && input.model.maxImageRefs >= 0
      ? uniqueIds.slice(0, input.model.maxImageRefs)
      : uniqueIds;

  const targetNodeId =
    input.createNodeId?.() ?? `node_elrep_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const nodeLabel = sanitizeVideoToolLabel(input.label) || (input.mode === 'motion_transfer' ? '动作迁移' : '元素替换');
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
      origin,
      sourceVideoNodeId: input.sourceVideoNodeId,
      referenceImageNodeIds: cappedIds,
      nodeWidth: VIDEO_DOWNSTREAM_NODE_WIDTH,
      params,
    },
  };

  const addEdges: DownstreamEdge[] = [
    buildLineageEdge(input.sourceVideoNodeId, targetNodeId),
    ...cappedIds.map((imgId) => buildLineageEdge(imgId, targetNodeId)),
  ];
  const parentPatch = buildDerivedGroupPatch(input.currentNodes, input.parentGroupId, [newNode]);

  return {
    targetNodeId,
    attachedImageNodeIds: cappedIds,
    addNodes: [newNode],
    addEdges,
    nodePatches: parentPatch ? [parentPatch] : [],
  };
}
