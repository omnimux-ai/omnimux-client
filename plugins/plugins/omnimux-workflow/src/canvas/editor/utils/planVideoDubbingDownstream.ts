/**
 * Pure downstream node planner for the video node `多语种翻配` (`multilingual-dub`) tool.
 *
 * Follows the unified derived-task contract:
 * 1. Provisions one standalone downstream import video node per selected language
 *    in non-overlapping vertical slots inheriting parent group, with zero mutation
 *    on the source video node.
 * 2. Retrying inside a failed/interrupted dubbed node passes `existingNodeId`
 *    to reuse that node in-place (clearing stale file/dubbing metadata).
 */

import type { DubVoiceMode } from '../../../shared/videoTools/videoDubbingContract.ts';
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

export const VIDEO_DUBBING_ORIGIN = 'video_dubbing';

export interface DubbingSavedParams {
  targetLang: string;
  translatedText: string;
  voiceMode: DubVoiceMode;
  modelId: string;
  voice?: string;
  requiresReferenceAudio: boolean;
  routingGroupId?: string;
  preserveBgm: boolean;
  bgmVolume: number;
  stemToken?: string;
  speechStartSeconds: number;
  fitDuration: boolean;
}

export interface VideoDubbingOutputData {
  videoPath: string;
  mediaUrl: string;
  previewUrl: string;
  relativePath?: string;
  relPath?: string;
  sha256?: string;
  assetId?: string;
  sizeBytes?: number;
  mimeType: string;
  durationSeconds?: number;
  speechTempo?: number;
  hasBgm: boolean;
  voiceMode: DubVoiceMode;
  modelId: string;
  targetLang: string;
}

export interface PlanVideoDubbingProvisioningInput {
  videoNodeId: string;
  videoPosition: { x: number; y: number };
  videoNodeWidth: number;
  parentGroupId?: string;
  label?: string;
  runningMessage?: string;
  sourceVideoPath?: string;
  sourceDurationSeconds?: number;
  aspectWidth?: number;
  aspectHeight?: number;
  params: DubbingSavedParams;
  existingNodeId?: string;
  currentNodes: readonly DownstreamGraphNode[];
  currentEdges: readonly DownstreamEdge[];
  createNodeId?: () => string;
  isNodeActive?: (nodeId: string) => boolean;
}

export interface VideoDubbingProvisionPlan {
  mode: 'create' | 'update' | 'noop';
  targetNodeId: string;
  addNodes: DownstreamCreatedNode[];
  addEdges: DownstreamEdge[];
  nodePatches: DownstreamNodePatch[];
}

export interface PlanVideoDubbingSettlementInput {
  targetNodeId: string;
  label?: string;
  dubbingResult?: VideoDubbingOutputData;
  error?: string;
}

export interface VideoDubbingSettlementPlan {
  targetNodeId: string;
  nodePatches: DownstreamNodePatch[];
}

function hasDrawableEdge(edges: readonly DownstreamEdge[], source: string, target: string): boolean {
  return edges.some((edge) => edge.source === source && edge.target === target);
}

export function planVideoDubbingProvisioning(
  input: PlanVideoDubbingProvisioningInput,
): VideoDubbingProvisionPlan {
  const nodeLabel = sanitizeVideoToolLabel(input.label) || '配音视频';
  const runningMessage = input.runningMessage || undefined;

  if (input.existingNodeId) {
    const existingNode = input.currentNodes.find((node) => node.id === input.existingNodeId);
    if (existingNode) {
      const stillActive = input.isNodeActive ? input.isNodeActive(existingNode.id) : true;
      if (
        (existingNode.data?.executionStatus === 'running' || existingNode.data?.status === 'generating')
        && stillActive
      ) {
        return { mode: 'noop', targetNodeId: existingNode.id, addNodes: [], addEdges: [], nodePatches: [] };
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
              origin: VIDEO_DUBBING_ORIGIN,
              sourceVideoNodeId: input.videoNodeId,
              ...(input.sourceVideoPath ? { sourceVideoPath: input.sourceVideoPath } : {}),
              ...(input.sourceDurationSeconds !== undefined ? { duration: input.sourceDurationSeconds } : {}),
              dubbingParams: input.params,
              dubbingLang: input.params.targetLang,
              dubbingHasBgm: undefined,
              dubbingSpeechTempo: undefined,
            },
          },
        ],
      };
    }
  }

  const newNodeId =
    input.createNodeId?.() ?? `node_dub_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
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
      origin: VIDEO_DUBBING_ORIGIN,
      sourceVideoNodeId: input.videoNodeId,
      ...(input.sourceVideoPath ? { sourceVideoPath: input.sourceVideoPath } : {}),
      ...(input.sourceDurationSeconds !== undefined ? { duration: input.sourceDurationSeconds } : {}),
      dubbingParams: input.params,
      dubbingLang: input.params.targetLang,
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

export function planVideoDubbingSettlement(
  input: PlanVideoDubbingSettlementInput,
): VideoDubbingSettlementPlan {
  if (input.error || !input.dubbingResult?.videoPath) {
    return {
      targetNodeId: input.targetNodeId,
      nodePatches: [
        {
          nodeId: input.targetNodeId,
          data: {
            executionStatus: 'error',
            executionError: input.error || '多语种配音失败',
            executionProgress: undefined,
            executionProgressMessage: undefined,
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
            dubbingHasBgm: undefined,
            dubbingSpeechTempo: undefined,
            status: 'failed',
          },
        },
      ],
    };
  }

  const out = input.dubbingResult;
  const rel = out.relativePath || out.relPath;
  const mediaUrl = out.mediaUrl || out.previewUrl;
  return {
    targetNodeId: input.targetNodeId,
    nodePatches: [
      {
        nodeId: input.targetNodeId,
        data: {
          ...(input.label ? { label: sanitizeVideoToolLabel(input.label) } : {}),
          materialType: 'video',
          nodeKind: 'import',
          tool: 'import',
          selectedTool: 'import',
          status: 'completed',
          executionStatus: 'done',
          executionError: undefined,
          executionProgress: 100,
          executionProgressMessage: undefined,
          realPath: out.videoPath,
          ...(mediaUrl ? { mediaUrl, previewUrl: out.previewUrl || mediaUrl } : {}),
          ...(rel ? { relativePath: rel, relPath: rel } : {}),
          ...(out.sha256 ? { sha256: out.sha256 } : {}),
          ...(out.assetId ? { assetId: out.assetId } : {}),
          ...(typeof out.sizeBytes === 'number' ? { sizeBytes: out.sizeBytes } : {}),
          mimeType: out.mimeType,
          ...(out.durationSeconds !== undefined ? { duration: out.durationSeconds } : {}),
          ...(mediaUrl ? { mediaAssets: [{ type: 'video', url: mediaUrl, mimeType: out.mimeType }] } : {}),
          dubbingLang: out.targetLang,
          dubbingHasBgm: out.hasBgm,
          dubbingSpeechTempo: out.speechTempo,
        },
      },
    ],
  };
}
