/**
 * Pure downstream node planner for the video node `智能抠像` (`smart-matting`) tool.
 *
 * Follows the unified derived-task contract:
 * 1. Always creates a standalone downstream import video node with a visual
 *    lineage edge and zero mutation on the source video node.
 * 2. Retrying inside a failed/interrupted matted node passes `existingNodeId`
 *    to reuse that node in-place (debounced while active).
 */

import type { VideoMattingDraft } from '../../../shared/videoTools/videoMattingContract.ts';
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

export const VIDEO_MATTING_ORIGIN = 'video_matting';

export interface VideoMattingOutputData {
  videoPath: string;
  mediaUrl?: string;
  previewUrl?: string;
  relativePath?: string;
  relPath?: string;
  sha256?: string;
  assetId?: string;
  sizeBytes?: number;
  mimeType: string;
  engine: VideoMattingDraft['engine'];
  background: VideoMattingDraft['background'];
  format: 'webm' | 'mp4';
  audioPreserved: boolean;
  title?: string;
}

export interface PlanVideoMattingProvisioningInput {
  videoNodeId: string;
  videoPosition: { x: number; y: number };
  videoNodeWidth: number;
  parentGroupId?: string;
  draft: VideoMattingDraft;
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

export interface VideoMattingProvisionPlan {
  mode: 'create' | 'update' | 'noop';
  targetNodeId: string;
  addNodes: DownstreamCreatedNode[];
  addEdges: DownstreamEdge[];
  nodePatches: DownstreamNodePatch[];
}

export interface PlanVideoMattingSettlementInput {
  targetNodeId: string;
  label?: string;
  durationSeconds?: number;
  mattingResult?: VideoMattingOutputData;
  error?: string;
}

export interface VideoMattingSettlementPlan {
  targetNodeId: string;
  nodePatches: DownstreamNodePatch[];
}

function hasDrawableEdge(edges: readonly DownstreamEdge[], source: string, target: string): boolean {
  return edges.some((edge) => edge.source === source && edge.target === target);
}

export function planVideoMattingProvisioning(
  input: PlanVideoMattingProvisioningInput,
): VideoMattingProvisionPlan {
  const nodeLabel = sanitizeVideoToolLabel(input.label) || '抠像视频';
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
              mediaAssets: undefined,
              relativePath: undefined,
              relPath: undefined,
              sha256: undefined,
              assetId: undefined,
              sizeBytes: undefined,
              mimeType: undefined,
              origin: VIDEO_MATTING_ORIGIN,
              sourceVideoNodeId: input.videoNodeId,
              ...(input.sourceVideoPath ? { sourceVideoPath: input.sourceVideoPath } : {}),
              ...(input.sourceDurationSeconds !== undefined ? { duration: input.sourceDurationSeconds } : {}),
              mattingDraft: input.draft,
              mattingFormat: undefined,
              mattingEngine: undefined,
              mattingBackground: undefined,
              mattingAudioPreserved: undefined,
            },
          },
        ],
      };
    }
  }

  const newNodeId =
    input.createNodeId?.() ?? `node_matting_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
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
      origin: VIDEO_MATTING_ORIGIN,
      sourceVideoNodeId: input.videoNodeId,
      ...(input.sourceVideoPath ? { sourceVideoPath: input.sourceVideoPath } : {}),
      ...(input.sourceDurationSeconds !== undefined ? { duration: input.sourceDurationSeconds } : {}),
      mattingDraft: input.draft,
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

export function planVideoMattingSettlement(
  input: PlanVideoMattingSettlementInput,
): VideoMattingSettlementPlan {
  if (input.error || !input.mattingResult?.videoPath) {
    return {
      targetNodeId: input.targetNodeId,
      nodePatches: [
        {
          nodeId: input.targetNodeId,
          data: {
            executionStatus: 'error',
            executionError: input.error || '智能抠像失败',
            executionProgress: undefined,
            executionProgressMessage: undefined,
            realPath: undefined,
            mediaUrl: undefined,
            previewUrl: undefined,
            mediaAssets: undefined,
            relativePath: undefined,
            relPath: undefined,
            sha256: undefined,
            assetId: undefined,
            sizeBytes: undefined,
            mimeType: undefined,
            mattingFormat: undefined,
            mattingEngine: undefined,
            mattingBackground: undefined,
            mattingAudioPreserved: undefined,
            status: 'failed',
          },
        },
      ],
    };
  }

  const r = input.mattingResult;
  const rel = r.relativePath || r.relPath;
  const mediaUrl = r.mediaUrl || r.previewUrl;
  return {
    targetNodeId: input.targetNodeId,
    nodePatches: [
      {
        nodeId: input.targetNodeId,
        data: {
          label: r.title || input.label || '抠像视频',
          materialType: 'video',
          nodeKind: 'import',
          tool: 'import',
          selectedTool: 'import',
          status: 'completed',
          executionStatus: 'done',
          executionError: undefined,
          executionProgress: 100,
          executionProgressMessage: undefined,
          realPath: r.videoPath,
          ...(mediaUrl ? { mediaUrl, previewUrl: r.previewUrl || mediaUrl } : {}),
          ...(rel ? { relativePath: rel, relPath: rel } : {}),
          ...(r.sha256 ? { sha256: r.sha256 } : {}),
          ...(r.assetId ? { assetId: r.assetId } : {}),
          ...(typeof r.sizeBytes === 'number' ? { sizeBytes: r.sizeBytes } : {}),
          mimeType: r.mimeType,
          ...(input.durationSeconds !== undefined ? { duration: input.durationSeconds } : {}),
          ...(mediaUrl ? { mediaAssets: [{ type: 'video', url: mediaUrl, mimeType: r.mimeType }] } : {}),
          mattingFormat: r.format,
          mattingEngine: r.engine,
          mattingBackground: r.background,
          mattingAudioPreserved: r.audioPreserved,
        },
      },
    ],
  };
}
