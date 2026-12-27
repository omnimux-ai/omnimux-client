/**
 * Pure downstream node planner for the video node `画面裁切` (video crop) tool.
 *
 * Follows the unified derived-task contract:
 * 1. Always creates a standalone downstream import video node with a visual
 *    lineage edge and zero mutation on the source video node.
 * 2. Retrying inside a failed/interrupted cropped node passes `existingNodeId`
 *    to reuse that node in-place (debounced while active).
 */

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

export const VIDEO_CROP_ORIGIN = 'video_crop';

export interface CropNormalizedRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface VideoCropOutputData {
  videoPath: string;
  mediaUrl?: string;
  previewUrl?: string;
  relativePath?: string;
  relPath?: string;
  sha256?: string;
  assetId?: string;
  sizeBytes?: number;
  mimeType?: string;
  width?: number;
  height?: number;
  x?: number;
  y?: number;
  keepAudio: boolean;
  title?: string;
}

export interface PlanVideoCropProvisioningInput {
  videoNodeId: string;
  videoPosition: { x: number; y: number };
  videoNodeWidth: number;
  parentGroupId?: string;
  crop: CropNormalizedRect;
  keepAudio: boolean;
  label?: string;
  runningMessage?: string;
  sourceVideoPath?: string;
  sourceDurationSeconds?: number;
  aspectWidth?: number;
  aspectHeight?: number;
  existingNodeId?: string;
  currentNodes: readonly DownstreamGraphNode[];
  currentEdges: readonly DownstreamEdge[];
  createNodeId?: () => string;
  isNodeActive?: (nodeId: string) => boolean;
}

export interface VideoCropProvisionPlan {
  mode: 'create' | 'update' | 'noop';
  targetNodeId: string;
  addNodes: DownstreamCreatedNode[];
  addEdges: DownstreamEdge[];
  nodePatches: DownstreamNodePatch[];
}

export interface PlanVideoCropSettlementInput {
  targetNodeId: string;
  label?: string;
  durationSeconds?: number;
  cropResult?: VideoCropOutputData;
  error?: string;
}

export interface VideoCropSettlementPlan {
  targetNodeId: string;
  nodePatches: DownstreamNodePatch[];
}

export function buildCropNodeLabel(
  videoLabel: string | undefined,
  width: number | undefined,
  height: number | undefined,
  fallbackPrefix: string,
): string {
  const base = sanitizeVideoToolLabel(videoLabel, 140);
  if (typeof width === 'number' && typeof height === 'number' && width >= 2 && height >= 2) {
    return `${base || fallbackPrefix} ${width}x${height}`;
  }
  return base || fallbackPrefix;
}

function hasDrawableEdge(edges: readonly DownstreamEdge[], source: string, target: string): boolean {
  return edges.some((edge) => edge.source === source && edge.target === target);
}

export function planVideoCropProvisioning(
  input: PlanVideoCropProvisioningInput,
): VideoCropProvisionPlan {
  const nodeLabel = sanitizeVideoToolLabel(input.label) || '裁切视频';
  const runningMessage = input.runningMessage || undefined;

  if (input.existingNodeId) {
    const existingNode = input.currentNodes.find((node) => node.id === input.existingNodeId);
    if (existingNode) {
      const stillActive = input.isNodeActive ? input.isNodeActive(existingNode.id) : true;
      if (
        (existingNode.data?.executionStatus === 'running' || existingNode.data?.status === 'generating')
        && stillActive
      ) {
        return {
          mode: 'noop',
          targetNodeId: existingNode.id,
          addNodes: [],
          addEdges: [],
          nodePatches: [],
        };
      }
      return {
        mode: 'update',
        targetNodeId: existingNode.id,
        addNodes: [],
        addEdges:
          input.videoNodeId && !hasDrawableEdge(input.currentEdges, input.videoNodeId, existingNode.id)
            ? [buildLineageEdge(input.videoNodeId, existingNode.id)]
            : [],
        nodePatches: [
          {
            nodeId: existingNode.id,
            data: {
              label: nodeLabel,
              materialType: 'video',
              nodeKind: 'import',
              tool: 'import',
              selectedTool: 'import',
              status: 'generating',
              executionStatus: 'running',
              executionError: undefined,
              executionProgress: undefined,
              executionProgressMessage: runningMessage,
              realPath: undefined,
              mediaUrl: undefined,
              previewUrl: undefined,
              origin: VIDEO_CROP_ORIGIN,
              sourceVideoNodeId: input.videoNodeId,
              ...(input.sourceVideoPath ? { sourceVideoPath: input.sourceVideoPath } : {}),
              ...(input.sourceDurationSeconds !== undefined ? { duration: input.sourceDurationSeconds } : {}),
              cropRect: input.crop,
              cropKeepAudio: input.keepAudio,
            },
          },
        ],
      };
    }
  }

  const newNodeId =
    input.createNodeId?.() ?? `node_crop_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const slotHeight = estimateDownstreamHeight(
    input.videoNodeWidth || VIDEO_DOWNSTREAM_NODE_WIDTH,
    input.aspectWidth,
    input.aspectHeight,
    220,
  );
  const position = findNextDownstreamSlot({
    sourceNodeId: input.videoNodeId,
    sourcePosition: input.videoPosition,
    sourceNodeWidth: input.videoNodeWidth,
    parentGroupId: input.parentGroupId,
    slotHeight,
    currentNodes: input.currentNodes,
  });

  const newNode: DownstreamCreatedNode = {
    id: newNodeId,
    type: 'material',
    position,
    selected: true,
    ...(input.parentGroupId ? { parentId: input.parentGroupId, extent: 'parent' as const } : {}),
    data: {
      label: nodeLabel,
      materialType: 'video',
      nodeKind: 'import',
      tool: 'import',
      selectedTool: 'import',
      status: 'generating',
      executionStatus: 'running',
      executionError: undefined,
      executionProgress: undefined,
      ...(runningMessage ? { executionProgressMessage: runningMessage } : {}),
      origin: VIDEO_CROP_ORIGIN,
      sourceVideoNodeId: input.videoNodeId,
      ...(input.sourceVideoPath ? { sourceVideoPath: input.sourceVideoPath } : {}),
      ...(input.sourceDurationSeconds !== undefined ? { duration: input.sourceDurationSeconds } : {}),
      cropRect: input.crop,
      cropKeepAudio: input.keepAudio,
      params: {},
    },
  };

  const parentPatch = buildDerivedGroupPatch(input.currentNodes, input.parentGroupId, [newNode]);

  return {
    mode: 'create',
    targetNodeId: newNodeId,
    addNodes: [newNode],
    addEdges: [buildLineageEdge(input.videoNodeId, newNodeId)],
    nodePatches: parentPatch ? [parentPatch] : [],
  };
}

export function planVideoCropSettlement(
  input: PlanVideoCropSettlementInput,
): VideoCropSettlementPlan {
  if (input.error || !input.cropResult?.videoPath) {
    return {
      targetNodeId: input.targetNodeId,
      nodePatches: [
        {
          nodeId: input.targetNodeId,
          data: {
            executionStatus: 'error',
            executionError: input.error || '画面裁切失败',
            executionProgress: undefined,
            executionProgressMessage: undefined,
            realPath: undefined,
            mediaUrl: undefined,
            previewUrl: undefined,
            status: 'failed',
          },
        },
      ],
    };
  }

  const r = input.cropResult;
  const rel = r.relativePath || r.relPath;
  return {
    targetNodeId: input.targetNodeId,
    nodePatches: [
      {
        nodeId: input.targetNodeId,
        data: {
          label: r.title || input.label || '裁切视频',
          materialType: 'video',
          nodeKind: 'import',
          tool: 'import',
          selectedTool: 'import',
          status: 'ready',
          executionStatus: 'completed',
          executionError: undefined,
          executionProgress: undefined,
          executionProgressMessage: undefined,
          isMissing: false,
          fileMissing: undefined,
          isOffline: undefined,
          probeStatus: undefined,
          ...(input.durationSeconds !== undefined ? { duration: input.durationSeconds } : {}),
          ...(r.width !== undefined ? { width: r.width } : {}),
          ...(r.height !== undefined ? { height: r.height } : {}),
          cropKeepAudio: r.keepAudio,
          ...(rel
            ? {
                realPath: undefined,
                real_path: undefined,
                relativePath: rel,
                relPath: rel,
                ...(r.sha256 ? { sha256: r.sha256 } : { sha256: undefined }),
                ...(r.assetId ? { assetId: r.assetId } : { assetId: undefined }),
                ...(r.sizeBytes !== undefined ? { sizeBytes: r.sizeBytes } : {}),
                ...(r.mimeType ? { mimeType: r.mimeType } : {}),
              }
            : { realPath: r.videoPath }),
          mediaUrl: r.mediaUrl,
          previewUrl: r.previewUrl || r.mediaUrl,
          ...(r.mediaUrl
            ? {
                mediaAssets: [
                  {
                    type: 'video',
                    url: r.mediaUrl,
                    ...(rel ? { relativePath: rel, relPath: rel } : { path: r.videoPath }),
                    ...(r.sha256 ? { sha256: r.sha256 } : {}),
                    ...(r.assetId ? { assetId: r.assetId } : {}),
                    ...(r.mimeType ? { mimeType: r.mimeType } : {}),
                    ...(r.sizeBytes !== undefined ? { sizeBytes: r.sizeBytes } : {}),
                  },
                ],
              }
            : {}),
          params: {},
        },
      },
    ],
  };
}
