/**
 * Pure downstream node planner for the video node `片段重拍` tool.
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

export const VIDEO_RESHOOT_ORIGIN = 'video_reshoot';
export const FULL_RANGE_TOLERANCE_SECONDS = 0.05;

export interface VideoReshootParams {
  startSeconds: number;
  endSeconds: number;
  durationSeconds: number;
  prompt: string;
}

export function isFullRangeReshoot(
  startSeconds: number,
  endSeconds: number,
  durationSeconds: number,
): boolean {
  if (!Number.isFinite(durationSeconds) || durationSeconds <= 0) return true;
  if (!Number.isFinite(startSeconds) || !Number.isFinite(endSeconds)) return true;
  return startSeconds <= FULL_RANGE_TOLERANCE_SECONDS
    && endSeconds >= durationSeconds - FULL_RANGE_TOLERANCE_SECONDS;
}

export function buildReshootNodeLabel(videoLabel: string | undefined, suffix: string): string {
  const base = sanitizeVideoToolLabel(videoLabel, 80);
  return base ? `${base} ${suffix}` : suffix;
}

export interface PlanVideoReshootNodeInput {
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

export interface VideoReshootNodePlan {
  targetNodeId: string;
  addNodes: DownstreamCreatedNode[];
  addEdges: DownstreamEdge[];
  nodePatches: DownstreamNodePatch[];
}

export interface PlanVideoReshootDraftInput {
  sourceVideoNodeId: string;
  sourcePosition: { x: number; y: number };
  sourceNodeWidth: number;
  parentGroupId?: string;
  label: string;
  model: ResolvedCloudVideoModel | null;
  sourceVideoPath?: string;
  sourceVideoPreviewUrl?: string;
  sourceDurationSeconds?: number;
  aspectWidth?: number;
  aspectHeight?: number;
  currentNodes: readonly DownstreamGraphNode[];
  createNodeId?: () => string;
}

/**
 * 新建下游「片段重拍」待重拍草稿视频节点（Paradigm A）。
 * 卡内直接预览源视频，底部 VideoReshootConfigPanel 提供两层选段与重拍指令。
 */
export function planVideoReshootDraft(input: PlanVideoReshootDraftInput): VideoReshootNodePlan {
  const targetNodeId =
    input.createNodeId?.() ?? `node_reshoot_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const nodeLabel = sanitizeVideoToolLabel(input.label) || '片段重拍';
  const safeDuration =
    typeof input.sourceDurationSeconds === 'number' && Number.isFinite(input.sourceDurationSeconds) && input.sourceDurationSeconds >= 0.1
      ? Number(input.sourceDurationSeconds.toFixed(2))
      : 10;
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
      origin: VIDEO_RESHOOT_ORIGIN,
      sourceVideoNodeId: input.sourceVideoNodeId,
      ...(input.sourceVideoPath ? { sourceVideoPath: input.sourceVideoPath } : {}),
      ...(input.sourceVideoPreviewUrl ? { sourceVideoPreviewUrl: input.sourceVideoPreviewUrl } : {}),
      sourceDurationSeconds: safeDuration,
      reshootStartSeconds: 0,
      reshootEndSeconds: safeDuration,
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

export function planVideoReshootNode(input: PlanVideoReshootNodeInput): VideoReshootNodePlan {
  const targetNodeId =
    input.createNodeId?.() ?? `node_reshoot_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const nodeLabel = sanitizeVideoToolLabel(input.label) || '片段重拍';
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
      origin: VIDEO_RESHOOT_ORIGIN,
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
