/**
 * Pure downstream node planner for the video node `去字幕` (subtitle removal) tool.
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
  CleanRegionBox,
  SubtitleCleanMethod,
  SubtitleRemoveMode,
} from '../../../workflow/videoCleanRegion/schema.ts';

export const VIDEO_REMOVE_SUBTITLE_ORIGIN = 'video_remove_subtitle';

export interface VideoCleanRegionOutputData {
  videoPath: string;
  mediaUrl?: string;
  previewUrl?: string;
  relativePath?: string;
  relPath?: string;
  sha256?: string;
  assetId?: string;
  sizeBytes?: number;
  mimeType?: string;
  mode: SubtitleRemoveMode;
  method?: SubtitleCleanMethod;
  regionCount: number;
  keepAudio: boolean;
  title?: string;
}

export interface PlanVideoCleanRegionProvisioningInput {
  videoNodeId: string;
  videoPosition: { x: number; y: number };
  videoNodeWidth: number;
  parentGroupId?: string;
  mode: SubtitleRemoveMode;
  method?: SubtitleCleanMethod;
  regions?: CleanRegionBox[];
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

export interface VideoCleanRegionProvisionPlan {
  mode: 'create' | 'update' | 'noop';
  targetNodeId: string;
  addNodes: DownstreamCreatedNode[];
  addEdges: DownstreamEdge[];
  nodePatches: DownstreamNodePatch[];
}

export interface PlanVideoCleanRegionSettlementInput {
  targetNodeId: string;
  label?: string;
  durationSeconds?: number;
  cleanResult?: VideoCleanRegionOutputData;
  error?: string;
}

export interface VideoCleanRegionSettlementPlan {
  targetNodeId: string;
  nodePatches: DownstreamNodePatch[];
}

export function buildCleanSubtitleNodeLabel(
  videoLabel: string | undefined,
  suffix: string,
): string {
  const base = sanitizeVideoToolLabel(videoLabel, 140);
  return base ? `${base} ${suffix}` : suffix;
}

function hasDrawableEdge(edges: readonly DownstreamEdge[], source: string, target: string): boolean {
  return edges.some((edge) => edge.source === source && edge.target === target);
}

export function planVideoCleanRegionProvisioning(
  input: PlanVideoCleanRegionProvisioningInput,
): VideoCleanRegionProvisionPlan {
  const nodeLabel = sanitizeVideoToolLabel(input.label) || (input.mode === 'auto' ? '智能去字幕' : '框选去字幕');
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
              origin: VIDEO_REMOVE_SUBTITLE_ORIGIN,
              sourceVideoNodeId: input.videoNodeId,
              ...(input.sourceVideoPath ? { sourceVideoPath: input.sourceVideoPath } : {}),
              ...(input.sourceDurationSeconds !== undefined ? { duration: input.sourceDurationSeconds } : {}),
              subtitleRemoveMode: input.mode,
              ...(input.method ? { subtitleRemoveMethod: input.method } : {}),
              ...(input.regions ? { subtitleRemoveRegions: input.regions } : { subtitleRemoveRegions: undefined }),
              subtitleRemoveKeepAudio: input.keepAudio,
            },
          },
        ],
      };
    }
  }

  const newNodeId =
    input.createNodeId?.() ?? `node_clean_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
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
      origin: VIDEO_REMOVE_SUBTITLE_ORIGIN,
      sourceVideoNodeId: input.videoNodeId,
      ...(input.sourceVideoPath ? { sourceVideoPath: input.sourceVideoPath } : {}),
      ...(input.sourceDurationSeconds !== undefined ? { duration: input.sourceDurationSeconds } : {}),
      subtitleRemoveMode: input.mode,
      ...(input.method ? { subtitleRemoveMethod: input.method } : {}),
      ...(input.regions ? { subtitleRemoveRegions: input.regions } : {}),
      subtitleRemoveKeepAudio: input.keepAudio,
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

export function planVideoCleanRegionSettlement(
  input: PlanVideoCleanRegionSettlementInput,
): VideoCleanRegionSettlementPlan {
  if (input.error || !input.cleanResult?.videoPath) {
    return {
      targetNodeId: input.targetNodeId,
      nodePatches: [
        {
          nodeId: input.targetNodeId,
          data: {
            executionStatus: 'error',
            executionError: input.error || '去字幕失败',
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
            status: 'failed',
          },
        },
      ],
    };
  }

  const r = input.cleanResult;
  const rel = r.relativePath || r.relPath;
  return {
    targetNodeId: input.targetNodeId,
    nodePatches: [
      {
        nodeId: input.targetNodeId,
        data: {
          label: r.title || input.label || '去字幕视频',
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
          subtitleRemoveMode: r.mode,
          ...(r.method ? { subtitleRemoveMethod: r.method } : {}),
          subtitleRemoveKeepAudio: r.keepAudio,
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
