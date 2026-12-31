/**
 * Pure downstream node planner for dual-video split compare and single-video
 * reveal slow-motion comparison (`video_compare`).
 */

import {
  DEFAULT_VIDEO_COMPARE_DUAL_DRAFT,
  buildDefaultRevealSlowmoDraft,
  type VideoCompareDraft,
  type VideoCompareDualDraft,
  type VideoCompareSlowmoDraft,
} from '../../../shared/videoTools/videoCompareContract.ts';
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

export const VIDEO_COMPARE_ORIGIN = 'video_compare';

export interface VideoCompareOutputData {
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
  hasAudio: boolean;
  mode: 'compare' | 'reveal_slowmo';
  layout?: 'side_by_side' | 'top_bottom';
  audioSource?: 'original' | 'remake' | 'none';
  durationMode?: 'shortest' | 'longest';
  labelsApplied?: boolean;
  degraded?: string[];
  title?: string;
}

export interface PlanVideoCompareProvisioningInput {
  sourceVideoNodeIds: readonly string[];
  sourceVideoPaths: readonly string[];
  sourceVideoDuration?: number;
  parentGroupId?: string;
  draft: VideoCompareDraft;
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

export interface VideoCompareProvisionPlan {
  mode: 'create' | 'update' | 'noop';
  targetNodeId: string;
  addNodes: DownstreamCreatedNode[];
  addEdges: DownstreamEdge[];
  nodePatches: DownstreamNodePatch[];
}

export interface PlanVideoCompareSettlementInput {
  targetNodeId: string;
  label?: string;
  compareResult?: VideoCompareOutputData;
  error?: string;
}

export interface VideoCompareSettlementPlan {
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

export interface PlanVideoCompareDualDraftInput {
  sourceVideoNodeIds: readonly string[];
  sourceVideoPaths: readonly string[];
  workspaceId?: string;
  parentGroupId?: string;
  label?: string;
  aspectWidth?: number;
  aspectHeight?: number;
  draft?: VideoCompareDualDraft;
  currentNodes: readonly DownstreamGraphNode[];
  createNodeId?: () => string;
}

export function planVideoCompareDualDraft(
  input: PlanVideoCompareDualDraftInput,
): VideoCompareProvisionPlan {
  const uniqueSourceIds = dedupeIds(input.sourceVideoNodeIds);
  const newNodeId =
    input.createNodeId?.() ?? `node_compare_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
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
  const nodeLabel = sanitizeVideoToolLabel(input.label) || '分屏对比';
  const draft: VideoCompareDualDraft = input.draft
    ? { ...input.draft }
    : { ...DEFAULT_VIDEO_COMPARE_DUAL_DRAFT };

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
      origin: VIDEO_COMPARE_ORIGIN,
      compareMode: 'compare',
      ...(input.workspaceId ? { __workspaceId: input.workspaceId } : {}),
      sourceVideoNodeIds: [...input.sourceVideoNodeIds],
      sourceVideoPaths: [...input.sourceVideoPaths],
      compareDraft: draft,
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

export interface PlanVideoSlowmoCompareDraftInput {
  videoNodeId: string;
  videoPosition: { x: number; y: number };
  videoNodeWidth: number;
  sourceVideoPath: string;
  sourceVideoDuration?: number;
  sourceBaseLabel?: string;
  workspaceId?: string;
  parentGroupId?: string;
  label?: string;
  aspectWidth?: number;
  aspectHeight?: number;
  draft?: VideoCompareSlowmoDraft;
  currentNodes: readonly DownstreamGraphNode[];
  createNodeId?: () => string;
}

export function planVideoSlowmoCompareDraft(
  input: PlanVideoSlowmoCompareDraftInput,
): VideoCompareProvisionPlan {
  const newNodeId =
    input.createNodeId?.() ?? `node_compare_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const validDuration =
    typeof input.sourceVideoDuration === 'number'
    && Number.isFinite(input.sourceVideoDuration)
    && input.sourceVideoDuration > 0
      ? input.sourceVideoDuration
      : undefined;
  const draft = input.draft
    ? { ...input.draft }
    : buildDefaultRevealSlowmoDraft(validDuration);
  const slotHeight = estimateDownstreamHeight(
    VIDEO_DOWNSTREAM_NODE_WIDTH,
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
  const nodeLabel = sanitizeVideoToolLabel(input.label) || '慢放对比';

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
      origin: VIDEO_COMPARE_ORIGIN,
      compareMode: 'reveal_slowmo',
      ...(input.workspaceId ? { __workspaceId: input.workspaceId } : {}),
      sourceVideoNodeIds: [input.videoNodeId],
      sourceVideoPaths: [input.sourceVideoPath],
      ...(input.sourceBaseLabel ? { sourceVideoLabel: input.sourceBaseLabel } : {}),
      ...(validDuration !== undefined ? { sourceVideoDuration: validDuration } : {}),
      ...(input.aspectWidth && input.aspectHeight
        ? { sourceVideoDimensions: { width: input.aspectWidth, height: input.aspectHeight } }
        : {}),
      compareDraft: draft,
      params: {},
    },
  };

  const parentPatch = buildDerivedGroupPatch(input.currentNodes, input.parentGroupId, [newNode]);
  const addEdges = input.currentNodes.some((n) => n.id === input.videoNodeId)
    ? [buildLineageEdge(input.videoNodeId, newNodeId)]
    : [];

  return {
    mode: 'create',
    targetNodeId: newNodeId,
    addNodes: [newNode],
    addEdges,
    nodePatches: parentPatch ? [parentPatch] : [],
  };
}

export function planVideoCompareProvisioning(
  input: PlanVideoCompareProvisioningInput,
): VideoCompareProvisionPlan {
  const fallbackLabel = input.draft.mode === 'compare' ? '分屏对比' : '慢放对比';
  const nodeLabel = sanitizeVideoToolLabel(input.label) || fallbackLabel;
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
              duration: undefined,
              dimensions: undefined,
              compareMode: input.draft.mode,
              compareLayout: undefined,
              compareDegraded: undefined,
              origin: VIDEO_COMPARE_ORIGIN,
              sourceVideoNodeIds: [...input.sourceVideoNodeIds],
              sourceVideoPaths: [...input.sourceVideoPaths],
              ...(typeof input.sourceVideoDuration === 'number' && Number.isFinite(input.sourceVideoDuration)
                ? { sourceVideoDuration: input.sourceVideoDuration }
                : {}),
              compareDraft: input.draft,
            },
          },
        ],
      };
    }
  }

  const newNodeId =
    input.createNodeId?.() ?? `node_compare_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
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
      origin: VIDEO_COMPARE_ORIGIN,
      compareMode: input.draft.mode,
      sourceVideoNodeIds: [...input.sourceVideoNodeIds],
      sourceVideoPaths: [...input.sourceVideoPaths],
      ...(typeof input.sourceVideoDuration === 'number' && Number.isFinite(input.sourceVideoDuration)
        ? { sourceVideoDuration: input.sourceVideoDuration }
        : {}),
      compareDraft: input.draft,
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

export function planVideoCompareSettlement(
  input: PlanVideoCompareSettlementInput,
): VideoCompareSettlementPlan {
  if (input.error || !input.compareResult?.videoPath) {
    return {
      targetNodeId: input.targetNodeId,
      nodePatches: [
        {
          nodeId: input.targetNodeId,
          data: {
            executionStatus: 'error',
            executionError: input.error || '视频对比生成失败',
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
            duration: undefined,
            dimensions: undefined,
            compareLayout: undefined,
            compareDegraded: undefined,
            status: 'failed',
          },
        },
      ],
    };
  }

  const r = input.compareResult;
  const rel = r.relativePath || r.relPath;
  const mediaUrl = r.mediaUrl || r.previewUrl;
  return {
    targetNodeId: input.targetNodeId,
    nodePatches: [
      {
        nodeId: input.targetNodeId,
        data: {
          label: r.title || input.label || (r.mode === 'compare' ? '分屏对比' : '慢放对比'),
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
          real_path: r.videoPath,
          ...(mediaUrl ? { mediaUrl, previewUrl: r.previewUrl || mediaUrl } : {}),
          ...(rel ? { relativePath: rel, relPath: rel } : {}),
          ...(r.sha256 ? { sha256: r.sha256 } : {}),
          ...(r.assetId ? { assetId: r.assetId } : {}),
          ...(typeof r.sizeBytes === 'number' ? { sizeBytes: r.sizeBytes } : {}),
          mimeType: r.mimeType,
          duration: r.durationSeconds,
          ...(r.width && r.height ? { dimensions: { width: r.width, height: r.height } } : {}),
          ...(mediaUrl ? { mediaAssets: [{ type: 'video', url: mediaUrl, mimeType: r.mimeType }] } : {}),
          compareMode: r.mode,
          ...(r.layout ? { compareLayout: r.layout } : {}),
          ...(r.degraded && r.degraded.length > 0 ? { compareDegraded: r.degraded } : { compareDegraded: undefined }),
        },
      },
    ],
  };
}
