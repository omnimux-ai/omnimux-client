/**
 * Pure downstream node planner for `元素替换与动作迁移`.
 *
 * Connects the source video node plus all deduplicated selected canvas image
 * nodes (bounded by `model.maxImageRefs`) to an unsubmitted `video-generation`
 * node (`status: 'empty'`, `executionStatus: 'idle'`).
 */

import type { ResolvedCloudVideoModel } from '../../../shared/videoTools/cloudVideoToolCatalog.ts';
import {
  selectAttachableReferenceImageIds,
  type ElementReplaceMode,
} from '../../../shared/videoTools/elementReplaceContract.ts';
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

export interface PlanVideoElementReplaceDraftInput {
  mode: ElementReplaceMode;
  sourceVideoNodeId: string;
  sourcePosition: { x: number; y: number };
  sourceNodeWidth: number;
  parentGroupId?: string;
  label: string;
  model: ResolvedCloudVideoModel | null;
  aspectWidth?: number;
  aspectHeight?: number;
  currentNodes: readonly DownstreamGraphNode[];
  createNodeId?: () => string;
}

/**
 * 新建下游「元素替换/动作迁移」待生成草稿视频节点（Paradigm A）。
 * 节点创建时为 empty + idle，由节点下方 VideoElementReplaceConfigPanel
 * 切换模式、动态增删参考图连线并触发生成。
 */
export function planVideoElementReplaceDraft(
  input: PlanVideoElementReplaceDraftInput,
): VideoElementReplacePlan {
  const origin = resolveElementReplaceOrigin(input.mode);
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

  const params: Record<string, unknown> = input.model
    ? {
        ...input.model.defaultParams,
        model: input.model.modelId,
        operation: input.model.operationId,
        ...(input.model.routing ? { routing: input.model.routing } : {}),
      }
    : {};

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
      prompt: '',
      status: 'empty',
      executionStatus: 'idle',
      origin,
      sourceVideoNodeId: input.sourceVideoNodeId,
      referenceImageNodeIds: [],
      nodeWidth: VIDEO_DOWNSTREAM_NODE_WIDTH,
      params,
    },
  };

  const addEdges: DownstreamEdge[] = [buildLineageEdge(input.sourceVideoNodeId, targetNodeId)];
  const parentPatch = buildDerivedGroupPatch(input.currentNodes, input.parentGroupId, [newNode]);

  return {
    targetNodeId,
    attachedImageNodeIds: [],
    addNodes: [newNode],
    addEdges,
    nodePatches: parentPatch ? [parentPatch] : [],
  };
}

export function planVideoElementReplaceNode(
  input: PlanVideoElementReplaceInput,
): VideoElementReplacePlan {
  const origin = resolveElementReplaceOrigin(input.mode);
  const cappedIds = selectAttachableReferenceImageIds(
    input.currentNodes,
    input.sourceVideoNodeId,
    input.selectedImageNodeIds,
    input.model.maxImageRefs,
  );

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
