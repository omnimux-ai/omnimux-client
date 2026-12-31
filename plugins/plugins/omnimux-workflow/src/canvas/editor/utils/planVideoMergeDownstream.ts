/**
 * Pure downstream node planner for multi-select local video merging (`video_merge`).
 */

import {
  DEFAULT_VIDEO_MERGE_DRAFT,
  type VideoMergeDraft,
} from '../../../shared/videoTools/videoMergeContract.ts';
import { calculateGroupBounds } from './nodeVisualMath.ts';
import { withAbsolutePositions } from './planMultiSelectDragConnect.ts';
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

export const VIDEO_MERGE_ORIGIN = 'video_merge';

export interface VideoMergeOutputData {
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
  appliedMode: 'copy' | 'reencode';
  normalized: boolean;
  clipCount: number;
  keepAudio: boolean;
  hasAudio: boolean;
  title?: string;
}

export interface PlanVideoMergeProvisioningInput {
  sourceVideoNodeIds: readonly string[];
  sourceVideoPaths: readonly string[];
  parentGroupId?: string;
  draft: VideoMergeDraft;
  label?: string;
  runningMessage?: string;
  aspectWidth?: number;
  aspectHeight?: number;
  existingNodeId?: string;
  currentNodes: readonly DownstreamGraphNode[];
  currentEdges: readonly DownstreamEdge[];
  createNodeId?: () => string;
  isNodeActive?: (nodeId: string) => boolean;
}

export interface VideoMergeProvisionPlan {
  mode: 'create' | 'update' | 'noop';
  targetNodeId: string;
  addNodes: DownstreamCreatedNode[];
  addEdges: DownstreamEdge[];
  nodePatches: DownstreamNodePatch[];
}

export interface PlanVideoMergeSettlementInput {
  targetNodeId: string;
  label?: string;
  mergeResult?: VideoMergeOutputData;
  error?: string;
}

export interface VideoMergeSettlementPlan {
  targetNodeId: string;
  nodePatches: DownstreamNodePatch[];
}

function hasDrawableEdge(edges: readonly DownstreamEdge[], source: string, target: string): boolean {
  return edges.some((edge) => edge.source === source && edge.target === target);
}

function dedupeIds(ids: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const id of ids) {
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

export interface PlanVideoMergeDraftInput {
  sourceVideoNodeIds: readonly string[];
  sourceVideoPaths: readonly string[];
  workspaceId?: string;
  parentGroupId?: string;
  draft?: VideoMergeDraft;
  label?: string;
  aspectWidth?: number;
  aspectHeight?: number;
  currentNodes: readonly DownstreamGraphNode[];
  createNodeId?: () => string;
}

export function planVideoMergeDraft(
  input: PlanVideoMergeDraftInput,
): VideoMergeProvisionPlan {
  const uniqueSourceIds = dedupeIds(input.sourceVideoNodeIds);
  const newNodeId =
    input.createNodeId?.() ?? `node_merge_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const sourceNodes = uniqueSourceIds
    .map((id) => input.currentNodes.find((n) => n.id === id))
    .filter((n): n is DownstreamGraphNode => Boolean(n));
  const positionedSources = input.parentGroupId
    ? sourceNodes
    : withAbsolutePositions(sourceNodes as any, input.currentNodes as any);
  const bounds = positionedSources.length > 0
    ? calculateGroupBounds(positionedSources as any, 0, { includeHeaderOffset: false })
    : { x: 0, y: 0, width: VIDEO_DOWNSTREAM_NODE_WIDTH, height: 220 };
  const slotHeight = estimateDownstreamHeight(
    VIDEO_DOWNSTREAM_NODE_WIDTH,
    input.aspectWidth,
    input.aspectHeight,
    220,
  );
  const position = findNextDownstreamSlot({
    sourceNodeId: uniqueSourceIds[0] ?? '',
    sourcePosition: { x: bounds.x, y: bounds.y },
    sourceNodeWidth: bounds.width,
    parentGroupId: input.parentGroupId,
    slotHeight,
    currentNodes: input.currentNodes,
  });
  const nodeLabel = sanitizeVideoToolLabel(input.label) || '拼接视频';
  const draft = input.draft ? { ...input.draft } : { ...DEFAULT_VIDEO_MERGE_DRAFT };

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
      origin: VIDEO_MERGE_ORIGIN,
      ...(input.workspaceId ? { __workspaceId: input.workspaceId } : {}),
      sourceVideoNodeIds: [...input.sourceVideoNodeIds],
      sourceVideoPaths: [...input.sourceVideoPaths],
      mergeDraft: draft,
      params: {},
    },
  };

  const parentPatch = buildDerivedGroupPatch(input.currentNodes, input.parentGroupId, [newNode]);
  const addEdges = uniqueSourceIds
    .filter((srcId) => input.currentNodes.some((n) => n.id === srcId))
    .map((srcId) => buildLineageEdge(srcId, newNodeId));

  return {
    mode: 'create',
    targetNodeId: newNodeId,
    addNodes: [newNode],
    addEdges,
    nodePatches: parentPatch ? [parentPatch] : [],
  };
}

export function planVideoMergeProvisioning(
  input: PlanVideoMergeProvisioningInput,
): VideoMergeProvisionPlan {
  const nodeLabel = sanitizeVideoToolLabel(input.label) || '拼接视频';
  const runningMessage = input.runningMessage || undefined;
  const uniqueSourceIds = dedupeIds(input.sourceVideoNodeIds);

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
      const addEdges: DownstreamEdge[] = [];
      for (const srcId of uniqueSourceIds) {
        const exists = input.currentNodes.some((n) => n.id === srcId);
        if (exists && !hasDrawableEdge(input.currentEdges, srcId, existingNode.id)) {
          addEdges.push(buildLineageEdge(srcId, existingNode.id));
        }
      }
      return {
        mode: 'update',
        targetNodeId: existingNode.id,
        addNodes: [],
        addEdges,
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
              duration: undefined,
              dimensions: undefined,
              mergeAppliedMode: undefined,
              mergeNormalized: undefined,
              mergeClipCount: undefined,
              origin: VIDEO_MERGE_ORIGIN,
              sourceVideoNodeIds: [...input.sourceVideoNodeIds],
              sourceVideoPaths: [...input.sourceVideoPaths],
              mergeDraft: input.draft,
            },
          },
        ],
      };
    }
  }

  const newNodeId =
    input.createNodeId?.() ?? `node_merge_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const sourceNodes = uniqueSourceIds
    .map((id) => input.currentNodes.find((n) => n.id === id))
    .filter((n): n is DownstreamGraphNode => Boolean(n));
  const positionedSources = input.parentGroupId
    ? sourceNodes
    : withAbsolutePositions(sourceNodes as any, input.currentNodes as any);
  const bounds = positionedSources.length > 0
    ? calculateGroupBounds(positionedSources as any, 0, { includeHeaderOffset: false })
    : { x: 0, y: 0, width: VIDEO_DOWNSTREAM_NODE_WIDTH, height: 220 };
  const slotHeight = estimateDownstreamHeight(
    VIDEO_DOWNSTREAM_NODE_WIDTH,
    input.aspectWidth,
    input.aspectHeight,
    220,
  );
  const position = findNextDownstreamSlot({
    sourceNodeId: uniqueSourceIds[0] ?? '',
    sourcePosition: { x: bounds.x, y: bounds.y },
    sourceNodeWidth: bounds.width,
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
      origin: VIDEO_MERGE_ORIGIN,
      sourceVideoNodeIds: [...input.sourceVideoNodeIds],
      sourceVideoPaths: [...input.sourceVideoPaths],
      mergeDraft: input.draft,
      params: {},
    },
  };

  const parentPatch = buildDerivedGroupPatch(input.currentNodes, input.parentGroupId, [newNode]);
  const addEdges = uniqueSourceIds
    .filter((srcId) => input.currentNodes.some((n) => n.id === srcId))
    .map((srcId) => buildLineageEdge(srcId, newNodeId));

  return {
    mode: 'create',
    targetNodeId: newNodeId,
    addNodes: [newNode],
    addEdges,
    nodePatches: parentPatch ? [parentPatch] : [],
  };
}

export function planVideoMergeSettlement(
  input: PlanVideoMergeSettlementInput,
): VideoMergeSettlementPlan {
  if (input.error || !input.mergeResult?.videoPath) {
    return {
      targetNodeId: input.targetNodeId,
      nodePatches: [
        {
          nodeId: input.targetNodeId,
          data: {
            executionStatus: 'error',
            executionError: input.error || '视频拼接失败',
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
            mergeAppliedMode: undefined,
            mergeNormalized: undefined,
            mergeClipCount: undefined,
            status: 'failed',
          },
        },
      ],
    };
  }

  const r = input.mergeResult;
  const rel = r.relativePath || r.relPath;
  const mediaUrl = r.mediaUrl || r.previewUrl;
  return {
    targetNodeId: input.targetNodeId,
    nodePatches: [
      {
        nodeId: input.targetNodeId,
        data: {
          label: r.title || input.label || '拼接视频',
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
          mergeAppliedMode: r.appliedMode,
          mergeNormalized: r.normalized,
          mergeClipCount: r.clipCount,
        },
      },
    ],
  };
}
