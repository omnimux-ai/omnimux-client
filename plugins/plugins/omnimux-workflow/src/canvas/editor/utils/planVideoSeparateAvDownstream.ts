/**
 * Pure downstream node planner for the video node `分离音视频` tool.
 *
 * - `mode: 'av'` provisions 2 stacked non-overlapping downstream nodes
 *   (muted video `video_separate_video` + audio `video_separate_audio`).
 * - `mode: 'vocals' | 'music'` provisions 1 audio node (`video_separate_audio`).
 * - Retry / error settlement clears stale media metadata on the targeted card.
 * - Source video node is never mutated.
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
import type {
  SeparateAvAudioFormat,
  SeparateAvMode,
  SeparatedMediaAsset,
} from '../../../workflow/videoSeparateAv/schema.ts';

export const VIDEO_SEPARATE_VIDEO_ORIGIN = 'video_separate_video';
export const VIDEO_SEPARATE_AUDIO_ORIGIN = 'video_separate_audio';

export interface PlanVideoSeparateAvProvisioningInput {
  videoNodeId: string;
  videoPosition: { x: number; y: number };
  videoNodeWidth: number;
  parentGroupId?: string;
  mode: SeparateAvMode;
  videoLabel?: string;
  audioLabel?: string;
  runningMessage?: string;
  sourceVideoPath?: string;
  sourceDurationSeconds?: number;
  outputFormat?: SeparateAvAudioFormat;
  aspectWidth?: number;
  aspectHeight?: number;
  existingNodeId?: string;
  existingOrigin?: typeof VIDEO_SEPARATE_VIDEO_ORIGIN | typeof VIDEO_SEPARATE_AUDIO_ORIGIN;
  currentNodes: readonly DownstreamGraphNode[];
  currentEdges: readonly DownstreamEdge[];
  createNodeId?: (kind: 'video' | 'audio') => string;
  isNodeActive?: (nodeId: string) => boolean;
}

export interface VideoSeparateAvProvisionPlan {
  mode: 'create' | 'update' | 'noop';
  videoNodeId?: string;
  audioNodeId?: string;
  addNodes: DownstreamCreatedNode[];
  addEdges: DownstreamEdge[];
  nodePatches: DownstreamNodePatch[];
}

export interface PlanVideoSeparateAvSettlementInput {
  targetNodeId: string;
  materialType: 'video' | 'audio';
  label?: string;
  durationSeconds?: number;
  asset?: SeparatedMediaAsset;
  error?: string;
}

export interface VideoSeparateAvSettlementPlan {
  targetNodeId: string;
  nodePatches: DownstreamNodePatch[];
}

export function buildSeparateAvNodeLabel(
  videoLabel: string | undefined,
  suffix: string,
): string {
  const base = sanitizeVideoToolLabel(videoLabel, 140);
  return base ? `${base} ${suffix}` : suffix;
}

function hasDrawableEdge(edges: readonly DownstreamEdge[], source: string, target: string): boolean {
  return edges.some((edge) => edge.source === source && edge.target === target);
}

const STALE_MEDIA_CLEAR = {
  realPath: undefined,
  real_path: undefined,
  mediaUrl: undefined,
  previewUrl: undefined,
  mediaAssets: undefined,
  relativePath: undefined,
  relPath: undefined,
  sha256: undefined,
  assetId: undefined,
  sizeBytes: undefined,
  mimeType: undefined,
} as const;

export function planVideoSeparateAvProvisioning(
  input: PlanVideoSeparateAvProvisioningInput,
): VideoSeparateAvProvisionPlan {
  const runningMessage = input.runningMessage || undefined;
  const fallbackAudioLabel = input.mode === 'vocals' ? '人声' : input.mode === 'music' ? '伴奏' : '分离音频';
  const videoLabel = sanitizeVideoToolLabel(input.videoLabel) || '无声视频';
  const audioLabel = sanitizeVideoToolLabel(input.audioLabel) || fallbackAudioLabel;

  // Retry path: update a single existing failed/interrupted node in place.
  if (input.existingNodeId) {
    const existingNode = input.currentNodes.find((node) => node.id === input.existingNodeId);
    if (existingNode) {
      const stillActive = input.isNodeActive ? input.isNodeActive(existingNode.id) : true;
      if (
        (existingNode.data?.executionStatus === 'running' || existingNode.data?.status === 'generating')
        && stillActive
      ) {
        return { mode: 'noop', addNodes: [], addEdges: [], nodePatches: [] };
      }
      const origin = input.existingOrigin
        ?? (existingNode.data?.origin === VIDEO_SEPARATE_VIDEO_ORIGIN
          ? VIDEO_SEPARATE_VIDEO_ORIGIN
          : VIDEO_SEPARATE_AUDIO_ORIGIN);
      const isVideo = origin === VIDEO_SEPARATE_VIDEO_ORIGIN;
      return {
        mode: 'update',
        ...(isVideo ? { videoNodeId: existingNode.id } : { audioNodeId: existingNode.id }),
        addNodes: [],
        addEdges:
          input.videoNodeId && !hasDrawableEdge(input.currentEdges, input.videoNodeId, existingNode.id)
            ? [buildLineageEdge(input.videoNodeId, existingNode.id)]
            : [],
        nodePatches: [
          {
            nodeId: existingNode.id,
            data: {
              label: isVideo ? videoLabel : audioLabel,
              materialType: isVideo ? 'video' : 'audio',
              nodeKind: 'import',
              tool: 'import',
              selectedTool: 'import',
              status: 'generating',
              executionStatus: 'running',
              executionError: undefined,
              executionProgress: undefined,
              executionProgressMessage: runningMessage,
              ...STALE_MEDIA_CLEAR,
              origin,
              sourceVideoNodeId: input.videoNodeId,
              separateAvMode: input.mode,
              ...(input.sourceVideoPath ? { sourceVideoPath: input.sourceVideoPath } : {}),
              ...(input.sourceDurationSeconds !== undefined ? { duration: input.sourceDurationSeconds } : {}),
              ...(input.outputFormat ? { separateAvFormat: input.outputFormat } : {}),
            },
          },
        ],
      };
    }
  }

  const addNodes: DownstreamCreatedNode[] = [];
  const addEdges: DownstreamEdge[] = [];
  const occupiedExtra: Array<{ x: number; y: number }> = [];
  let videoNodeId: string | undefined;
  let audioNodeId: string | undefined;
  let audioPreferredYOffset = 0;

  if (input.mode === 'av') {
    videoNodeId = input.createNodeId?.('video') ?? `node_sep_v_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const videoHeight = estimateDownstreamHeight(
      input.videoNodeWidth || VIDEO_DOWNSTREAM_NODE_WIDTH,
      input.aspectWidth,
      input.aspectHeight,
      220,
    );
    const videoPos = findNextDownstreamSlot({
      sourceNodeId: input.videoNodeId,
      sourcePosition: input.videoPosition,
      sourceNodeWidth: input.videoNodeWidth,
      parentGroupId: input.parentGroupId,
      slotHeight: videoHeight,
      currentNodes: input.currentNodes,
    });
    occupiedExtra.push(videoPos);
    audioPreferredYOffset = (videoPos.y - input.videoPosition.y) + videoHeight + 48;
    addNodes.push({
      id: videoNodeId,
      type: 'material',
      position: videoPos,
      selected: true,
      ...(input.parentGroupId ? { parentId: input.parentGroupId, extent: 'parent' as const } : {}),
      data: {
        label: videoLabel,
        materialType: 'video',
        nodeKind: 'import',
        tool: 'import',
        selectedTool: 'import',
        status: 'generating',
        executionStatus: 'running',
        executionError: undefined,
        executionProgress: undefined,
        ...(runningMessage ? { executionProgressMessage: runningMessage } : {}),
        origin: VIDEO_SEPARATE_VIDEO_ORIGIN,
        sourceVideoNodeId: input.videoNodeId,
        separateAvMode: 'av',
        ...(input.sourceVideoPath ? { sourceVideoPath: input.sourceVideoPath } : {}),
        ...(input.sourceDurationSeconds !== undefined ? { duration: input.sourceDurationSeconds } : {}),
        params: {},
      },
    });
    addEdges.push(buildLineageEdge(input.videoNodeId, videoNodeId));
  }

  audioNodeId = input.createNodeId?.('audio') ?? `node_sep_a_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const audioPos = findNextDownstreamSlot({
    sourceNodeId: input.videoNodeId,
    sourcePosition: input.videoPosition,
    sourceNodeWidth: input.videoNodeWidth,
    parentGroupId: input.parentGroupId,
    slotHeight: 160,
    preferredYOffset: audioPreferredYOffset,
    currentNodes: input.currentNodes,
    occupiedExtra,
  });
  addNodes.push({
    id: audioNodeId,
    type: 'material',
    position: audioPos,
    selected: input.mode !== 'av',
    ...(input.parentGroupId ? { parentId: input.parentGroupId, extent: 'parent' as const } : {}),
    data: {
      label: audioLabel,
      materialType: 'audio',
      nodeKind: 'import',
      tool: 'import',
      selectedTool: 'import',
      status: 'generating',
      executionStatus: 'running',
      executionError: undefined,
      executionProgress: undefined,
      ...(runningMessage ? { executionProgressMessage: runningMessage } : {}),
      origin: VIDEO_SEPARATE_AUDIO_ORIGIN,
      sourceVideoNodeId: input.videoNodeId,
      separateAvMode: input.mode,
      ...(input.sourceVideoPath ? { sourceVideoPath: input.sourceVideoPath } : {}),
      ...(input.sourceDurationSeconds !== undefined ? { duration: input.sourceDurationSeconds } : {}),
      ...(input.outputFormat ? { separateAvFormat: input.outputFormat } : {}),
      params: {},
    },
  });
  addEdges.push(buildLineageEdge(input.videoNodeId, audioNodeId));

  const parentPatch = buildDerivedGroupPatch(input.currentNodes, input.parentGroupId, addNodes);

  return {
    mode: 'create',
    ...(videoNodeId ? { videoNodeId } : {}),
    audioNodeId,
    addNodes,
    addEdges,
    nodePatches: parentPatch ? [parentPatch] : [],
  };
}

export function planVideoSeparateAvSettlement(
  input: PlanVideoSeparateAvSettlementInput,
): VideoSeparateAvSettlementPlan {
  if (input.error || !input.asset?.path) {
    return {
      targetNodeId: input.targetNodeId,
      nodePatches: [
        {
          nodeId: input.targetNodeId,
          data: {
            executionStatus: 'error',
            executionError: input.error || '音视频分离失败',
            executionProgress: undefined,
            executionProgressMessage: undefined,
            ...STALE_MEDIA_CLEAR,
            status: 'failed',
          },
        },
      ],
    };
  }

  const asset = input.asset;
  const rel = asset.relativePath || asset.relPath;
  const duration = asset.duration ?? input.durationSeconds;
  return {
    targetNodeId: input.targetNodeId,
    nodePatches: [
      {
        nodeId: input.targetNodeId,
        data: {
          label: sanitizeVideoToolLabel(input.label) || (input.materialType === 'video' ? '无声视频' : '分离音频'),
          materialType: input.materialType,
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
          ...(duration !== undefined ? { duration } : {}),
          ...(asset.format ? { format: asset.format } : {}),
          ...(rel
            ? {
                realPath: undefined,
                real_path: undefined,
                relativePath: rel,
                relPath: rel,
                ...(asset.sha256 ? { sha256: asset.sha256 } : { sha256: undefined }),
                ...(asset.assetId ? { assetId: asset.assetId } : { assetId: undefined }),
                ...(asset.sizeBytes !== undefined ? { sizeBytes: asset.sizeBytes } : {}),
                ...(asset.mimeType ? { mimeType: asset.mimeType } : {}),
              }
            : { realPath: asset.path }),
          mediaUrl: asset.mediaUrl,
          previewUrl: asset.previewUrl || asset.mediaUrl,
          ...(asset.mediaUrl
            ? {
                mediaAssets: [
                  {
                    type: input.materialType,
                    url: asset.mediaUrl,
                    ...(rel ? { relativePath: rel, relPath: rel } : { path: asset.path }),
                    ...(asset.sha256 ? { sha256: asset.sha256 } : {}),
                    ...(asset.assetId ? { assetId: asset.assetId } : {}),
                    ...(asset.mimeType ? { mimeType: asset.mimeType } : {}),
                    ...(asset.sizeBytes !== undefined ? { sizeBytes: asset.sizeBytes } : {}),
                    ...(typeof duration === 'number' ? { durationSec: duration } : {}),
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
