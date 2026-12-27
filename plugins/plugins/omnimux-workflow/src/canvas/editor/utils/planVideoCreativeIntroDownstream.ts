/**
 * Pure multi-node chain planner for `创意片头`.
 *
 * Builds either a 2-node chain (captured frame -> poster image-edit node) or a
 * 3-node chain (+ optional first_frame motion video node) in one atomic graph
 * mutation. Never auto-submits paid generation requests.
 */

import { snapAspectRatioToModel } from '../../../shared/imageTools/catalogResolver.ts';
import type { ResolvedImageEditModel } from '../../../shared/imageTools/types.ts';
import type { ResolvedCloudVideoModel } from '../../../shared/videoTools/cloudVideoToolCatalog.ts';
import {
  VIDEO_DOWNSTREAM_GAP_X,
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

export const VIDEO_CREATIVE_INTRO_FRAME_ORIGIN = 'video_creative_intro_frame';
export const VIDEO_CREATIVE_INTRO_POSTER_ORIGIN = 'video_creative_intro_poster';
export const VIDEO_CREATIVE_INTRO_MOTION_ORIGIN = 'video_creative_intro_motion';

export interface CapturedIntroFrameData {
  imagePath: string;
  mediaUrl: string;
  previewUrl: string;
  relativePath?: string;
  width?: number;
  height?: number;
}

export interface PlanCreativeIntroChainInput {
  sourceVideoNodeId: string;
  sourcePosition: { x: number; y: number };
  sourceNodeWidth: number;
  parentGroupId?: string;
  frame: CapturedIntroFrameData;
  frameLabel: string;
  posterLabel: string;
  motionLabel: string;
  imagePrompt: string;
  motionPrompt: string;
  imageModel: ResolvedImageEditModel;
  videoModel: ResolvedCloudVideoModel | null;
  includeMotionVideo: boolean;
  currentNodes: readonly DownstreamGraphNode[];
  createIds?: () => { frameId: string; posterId: string; motionId: string };
}

export interface CreativeIntroChainPlan {
  frameNodeId: string;
  posterNodeId: string;
  motionNodeId?: string;
  addNodes: DownstreamCreatedNode[];
  addEdges: DownstreamEdge[];
  nodePatches: DownstreamNodePatch[];
}

function desiredAspectString(w?: number, h?: number): string | undefined {
  if (!Number.isFinite(w) || !Number.isFinite(h) || (w as number) <= 0 || (h as number) <= 0) {
    return undefined;
  }
  const ratio = (w as number) / (h as number);
  if (ratio > 1.55) return '16:9';
  if (ratio < 0.65) return '9:16';
  if (ratio > 1.18) return '4:3';
  if (ratio < 0.85) return '3:4';
  return '1:1';
}

export function planCreativeIntroChain(input: PlanCreativeIntroChainInput): CreativeIntroChainPlan {
  const stamp = Date.now();
  const rand = () => Math.random().toString(36).slice(2, 6);
  const ids = input.createIds?.() ?? {
    frameId: `node_intro_frame_${stamp}_${rand()}`,
    posterId: `node_intro_poster_${stamp}_${rand()}`,
    motionId: `node_intro_motion_${stamp}_${rand()}`,
  };

  const slotHeight = estimateDownstreamHeight(
    VIDEO_DOWNSTREAM_NODE_WIDTH,
    input.frame.width,
    input.frame.height,
    220,
  );
  const framePos = findNextDownstreamSlot({
    sourceNodeId: input.sourceVideoNodeId,
    sourcePosition: input.sourcePosition,
    sourceNodeWidth: input.sourceNodeWidth,
    parentGroupId: input.parentGroupId,
    slotHeight,
    currentNodes: input.currentNodes,
  });

  const frameNode: DownstreamCreatedNode = {
    id: ids.frameId,
    type: 'material',
    position: framePos,
    selected: false,
    ...(input.parentGroupId ? { parentId: input.parentGroupId, extent: 'parent' as const } : {}),
    data: {
      label: sanitizeVideoToolLabel(input.frameLabel) || '片头定格帧',
      materialType: 'image',
      nodeKind: 'import',
      selectedTool: 'import',
      status: 'ready',
      executionStatus: 'completed',
      origin: VIDEO_CREATIVE_INTRO_FRAME_ORIGIN,
      sourceVideoNodeId: input.sourceVideoNodeId,
      mediaUrl: input.frame.mediaUrl,
      previewUrl: input.frame.previewUrl,
      ...(input.frame.relativePath ? { relativePath: input.frame.relativePath } : {}),
      realPath: input.frame.imagePath,
      nodeWidth: VIDEO_DOWNSTREAM_NODE_WIDTH,
      ...(input.frame.width && input.frame.height
        ? { dimensions: { width: input.frame.width, height: input.frame.height } }
        : {}),
    },
  };

  const posterPos = {
    x: framePos.x + VIDEO_DOWNSTREAM_NODE_WIDTH + VIDEO_DOWNSTREAM_GAP_X,
    y: framePos.y,
  };
  const snappedAspect = input.imageModel.aspectRatioOptions.length > 0
    ? snapAspectRatioToModel(
      desiredAspectString(input.frame.width, input.frame.height),
      input.imageModel.aspectRatioOptions,
    )
    : undefined;
  const posterParams: Record<string, unknown> = {
    model: input.imageModel.modelId,
    operation: input.imageModel.operationId,
    ...(snappedAspect ? { aspectRatio: snappedAspect } : {}),
  };

  const posterNode: DownstreamCreatedNode = {
    id: ids.posterId,
    type: 'material',
    position: posterPos,
    selected: true,
    ...(input.parentGroupId ? { parentId: input.parentGroupId, extent: 'parent' as const } : {}),
    data: {
      label: sanitizeVideoToolLabel(input.posterLabel) || '片名海报',
      materialType: 'image',
      nodeKind: 'generate',
      tool: 'image-to-image',
      selectedTool: 'image-to-image',
      prompt: input.imagePrompt.trim(),
      status: 'empty',
      executionStatus: 'idle',
      origin: VIDEO_CREATIVE_INTRO_POSTER_ORIGIN,
      sourceVideoNodeId: input.sourceVideoNodeId,
      nodeWidth: VIDEO_DOWNSTREAM_NODE_WIDTH,
      params: posterParams,
    },
  };

  const addNodes: DownstreamCreatedNode[] = [frameNode, posterNode];
  const addEdges: DownstreamEdge[] = [
    buildLineageEdge(input.sourceVideoNodeId, ids.frameId),
    buildLineageEdge(ids.frameId, ids.posterId),
  ];
  let motionNodeId: string | undefined;

  if (input.includeMotionVideo && input.videoModel) {
    motionNodeId = ids.motionId;
    const motionPos = {
      x: posterPos.x + VIDEO_DOWNSTREAM_NODE_WIDTH + VIDEO_DOWNSTREAM_GAP_X,
      y: framePos.y,
    };
    const motionNode: DownstreamCreatedNode = {
      id: ids.motionId,
      type: 'material',
      position: motionPos,
      selected: false,
      ...(input.parentGroupId ? { parentId: input.parentGroupId, extent: 'parent' as const } : {}),
      data: {
        label: sanitizeVideoToolLabel(input.motionLabel) || '片头动效',
        materialType: 'video',
        nodeKind: 'generate',
        tool: 'video-generation',
        selectedTool: 'video-generation',
        prompt: input.motionPrompt.trim(),
        status: 'empty',
        executionStatus: 'idle',
        origin: VIDEO_CREATIVE_INTRO_MOTION_ORIGIN,
        sourceVideoNodeId: input.sourceVideoNodeId,
        nodeWidth: VIDEO_DOWNSTREAM_NODE_WIDTH,
        params: {
          ...input.videoModel.defaultParams,
          model: input.videoModel.modelId,
          operation: input.videoModel.operationId,
          ...(input.videoModel.routing ? { routing: input.videoModel.routing } : {}),
        },
      },
    };
    addNodes.push(motionNode);
    addEdges.push(buildLineageEdge(ids.posterId, ids.motionId));
  }

  const parentPatch = buildDerivedGroupPatch(input.currentNodes, input.parentGroupId, addNodes);
  return {
    frameNodeId: ids.frameId,
    posterNodeId: ids.posterId,
    ...(motionNodeId ? { motionNodeId } : {}),
    addNodes,
    addEdges,
    nodePatches: parentPatch ? [parentPatch] : [],
  };
}
