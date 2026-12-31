/**
 * Pure downstream node planner for the video node `变速慢放` (`video-retime`) tool.
 */

import {
  DEFAULT_VIDEO_RETIME_DRAFT,
  type VideoRetimeDraft,
} from '../../../shared/videoTools/videoRetimeContract.ts';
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

export const VIDEO_RETIME_ORIGIN = 'video_retime';

export interface VideoRetimeOutputData {
  videoPath: string;
  mediaUrl?: string;
  previewUrl?: string;
  relativePath?: string;
  relPath?: string;
  sha256?: string;
  assetId?: string;
  sizeBytes?: number;
  mimeType: string;
  width?: number;
  height?: number;
  fps?: number;
  durationSeconds: number;
  sourceDurationSeconds: number;
  appliedSpeed: number;
  appliedMode: string;
  keepAudio: boolean;
  degraded: boolean;
  title?: string;
}

export interface PlanVideoRetimeProvisioningInput {
  videoNodeId: string;
  videoPosition: { x: number; y: number };
  videoNodeWidth: number;
  parentGroupId?: string;
  draft: VideoRetimeDraft;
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

export interface VideoRetimeProvisionPlan {
  mode: 'create' | 'update' | 'noop';
  targetNodeId: string;
  addNodes: DownstreamCreatedNode[];
  addEdges: DownstreamEdge[];
  nodePatches: DownstreamNodePatch[];
}

export interface PlanVideoRetimeSettlementInput {
  targetNodeId: string;
  label?: string;
  retimeResult?: VideoRetimeOutputData;
  error?: string;
}

export interface VideoRetimeSettlementPlan {
  targetNodeId: string;
  nodePatches: DownstreamNodePatch[];
}

function hasDrawableEdge(edges: readonly DownstreamEdge[], source: string, target: string): boolean {
  return edges.some((edge) => edge.source === source && edge.target === target);
}

export interface PlanVideoRetimeDraftInput {
  videoNodeId: string;
  videoPosition: { x: number; y: number };
  videoNodeWidth: number;
  parentGroupId?: string;
  label?: string;
  sourceBaseLabel?: string;
  sourceVideoPath: string;
  sourceDurationSeconds?: number;
  sourceFps?: number;
  aspectWidth?: number;
  aspectHeight?: number;
  draft?: VideoRetimeDraft;
  currentNodes: readonly DownstreamGraphNode[];
  createNodeId?: () => string;
}

export function planVideoRetimeDraft(
  input: PlanVideoRetimeDraftInput,
): VideoRetimeProvisionPlan {
  const draft = input.draft ? { ...input.draft } : { ...DEFAULT_VIDEO_RETIME_DRAFT };
  const nodeLabel = sanitizeVideoToolLabel(input.label) || '变速视频';
  const newNodeId =
    input.createNodeId?.() ?? `node_retime_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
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
      status: 'empty',
      executionStatus: 'idle',
      origin: VIDEO_RETIME_ORIGIN,
      sourceVideoNodeId: input.videoNodeId,
      sourceVideoPath: input.sourceVideoPath,
      ...(input.sourceBaseLabel ? { sourceVideoLabel: input.sourceBaseLabel } : {}),
      ...(input.sourceDurationSeconds !== undefined ? { sourceVideoDuration: input.sourceDurationSeconds } : {}),
      ...(input.sourceFps !== undefined ? { sourceVideoFps: input.sourceFps } : {}),
      ...(input.aspectWidth && input.aspectHeight
        ? { sourceVideoDimensions: { width: input.aspectWidth, height: input.aspectHeight } }
        : {}),
      retimeDraft: draft,
      retimeManualMode: false,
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

export function planVideoRetimeProvisioning(
  input: PlanVideoRetimeProvisioningInput,
): VideoRetimeProvisionPlan {
  const nodeLabel = sanitizeVideoToolLabel(input.label) || '变速视频';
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
              origin: VIDEO_RETIME_ORIGIN,
              sourceVideoNodeId: input.videoNodeId,
              ...(input.sourceVideoPath ? { sourceVideoPath: input.sourceVideoPath } : {}),
              ...(input.sourceDurationSeconds !== undefined ? { sourceVideoDuration: input.sourceDurationSeconds } : {}),
              retimeDraft: input.draft,
              duration: undefined,
              dimensions: undefined,
              retimeAppliedSpeed: undefined,
              retimeAppliedMode: undefined,
              retimeKeepAudio: undefined,
              retimeDegraded: undefined,
            },
          },
        ],
      };
    }
  }

  const newNodeId =
    input.createNodeId?.() ?? `node_retime_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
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
      origin: VIDEO_RETIME_ORIGIN,
      sourceVideoNodeId: input.videoNodeId,
      ...(input.sourceVideoPath ? { sourceVideoPath: input.sourceVideoPath } : {}),
      ...(input.sourceDurationSeconds !== undefined ? { sourceVideoDuration: input.sourceDurationSeconds } : {}),
      retimeDraft: input.draft,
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

export function planVideoRetimeSettlement(
  input: PlanVideoRetimeSettlementInput,
): VideoRetimeSettlementPlan {
  if (input.error || !input.retimeResult?.videoPath) {
    return {
      targetNodeId: input.targetNodeId,
      nodePatches: [
        {
          nodeId: input.targetNodeId,
          data: {
            executionStatus: 'error',
            executionError: input.error || '视频变速失败',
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
            duration: undefined,
            dimensions: undefined,
            retimeAppliedSpeed: undefined,
            retimeAppliedMode: undefined,
            retimeKeepAudio: undefined,
            retimeDegraded: undefined,
            status: 'failed',
          },
        },
      ],
    };
  }

  const r = input.retimeResult;
  const rel = r.relativePath || r.relPath;
  const mediaUrl = r.mediaUrl || r.previewUrl;
  return {
    targetNodeId: input.targetNodeId,
    nodePatches: [
      {
        nodeId: input.targetNodeId,
        data: {
          label: r.title || input.label || '变速视频',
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
          duration: r.durationSeconds,
          ...(r.width && r.height ? { dimensions: { width: r.width, height: r.height } } : {}),
          ...(mediaUrl ? { mediaAssets: [{ type: 'video', url: mediaUrl, mimeType: r.mimeType }] } : {}),
          retimeAppliedSpeed: r.appliedSpeed,
          retimeAppliedMode: r.appliedMode,
          retimeKeepAudio: r.keepAudio,
          retimeDegraded: r.degraded,
        },
      },
    ],
  };
}
