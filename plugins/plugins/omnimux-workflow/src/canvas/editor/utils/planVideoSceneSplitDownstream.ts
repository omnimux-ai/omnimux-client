/**
 * Pure downstream node planner for automatic scene-split batch extraction (`video_scene_split`).
 */

import {
  DEFAULT_SCENE_SPLIT_DETECT_DRAFT,
  buildSceneSplitNodeLabel,
  type VideoSceneSplitSensitivity,
} from '../../../shared/videoTools/videoSceneSplitContract.ts';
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

export const VIDEO_SCENE_SPLIT_ORIGIN = 'video_scene_split';
export const VIDEO_SCENE_SPLIT_DRAFT_ORIGIN = 'video_scene_split_draft';

export interface SceneSplitSavedSegment {
  index: number;
  startSeconds: number;
  endSeconds: number;
  keepAudio: boolean;
}

export interface VideoSceneSplitOutputClip {
  index: number;
  startSeconds: number;
  endSeconds: number;
  durationSeconds: number;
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
  hasAudio: boolean;
}

export interface PlanVideoSceneSplitProvisioningInput {
  videoNodeId: string;
  videoPosition: { x: number; y: number };
  videoNodeWidth: number;
  parentGroupId?: string;
  baseLabel?: string;
  shotPrefix?: string;
  runningMessage?: string;
  sourceVideoPath?: string;
  segments: ReadonlyArray<{ index: number; startSeconds: number; endSeconds: number }>;
  keepAudio: boolean;
  aspectWidth?: number;
  aspectHeight?: number;
  existingNodeId?: string;
  currentNodes: readonly DownstreamGraphNode[];
  currentEdges: readonly DownstreamEdge[];
  createNodeId?: (index: number) => string;
  isNodeActive?: (nodeId: string) => boolean;
}

export interface VideoSceneSplitProvisionPlan {
  mode: 'create' | 'update' | 'noop';
  targetNodeIds: string[];
  addNodes: DownstreamCreatedNode[];
  addEdges: DownstreamEdge[];
  nodePatches: DownstreamNodePatch[];
}

const STALE_MEDIA_CLEAR = {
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
  sceneSplitHasAudio: undefined,
} as const;

function hasDrawableEdge(edges: readonly DownstreamEdge[], source: string, target: string): boolean {
  return edges.some((edge) => edge.source === source && edge.target === target);
}

export interface PlanVideoSceneSplitDraftInput {
  videoNodeId: string;
  videoPosition: { x: number; y: number };
  videoNodeWidth: number;
  parentGroupId?: string;
  workspaceId?: string;
  label?: string;
  sourceBaseLabel?: string;
  sourceVideoPath: string;
  sourceDurationSeconds?: number;
  aspectWidth?: number;
  aspectHeight?: number;
  sensitivity?: VideoSceneSplitSensitivity;
  minShotSeconds?: number;
  keepAudio?: boolean;
  currentNodes: readonly DownstreamGraphNode[];
  createNodeId?: () => string;
}

export function planVideoSceneSplitDraft(
  input: PlanVideoSceneSplitDraftInput,
): VideoSceneSplitProvisionPlan {
  const newNodeId =
    input.createNodeId?.()
    ?? `node_split_draft_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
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
  const nodeLabel = sanitizeVideoToolLabel(input.label) || '按镜头拆段';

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
      origin: VIDEO_SCENE_SPLIT_DRAFT_ORIGIN,
      ...(input.workspaceId ? { __workspaceId: input.workspaceId } : {}),
      sourceVideoNodeId: input.videoNodeId,
      sourceVideoPath: input.sourceVideoPath,
      ...(input.sourceBaseLabel ? { sourceVideoLabel: input.sourceBaseLabel } : {}),
      ...(typeof input.sourceDurationSeconds === 'number' && Number.isFinite(input.sourceDurationSeconds) && input.sourceDurationSeconds > 0
        ? { sourceVideoDuration: input.sourceDurationSeconds }
        : {}),
      ...(input.aspectWidth && input.aspectHeight
        ? { sourceVideoDimensions: { width: input.aspectWidth, height: input.aspectHeight } }
        : {}),
      sceneSplitSensitivity: input.sensitivity ?? DEFAULT_SCENE_SPLIT_DETECT_DRAFT.sensitivity,
      sceneSplitMinShotSeconds: input.minShotSeconds ?? DEFAULT_SCENE_SPLIT_DETECT_DRAFT.minShotSeconds,
      sceneSplitKeepAudio: input.keepAudio ?? true,
      params: {},
    },
  };

  const parentPatch = buildDerivedGroupPatch(input.currentNodes, input.parentGroupId, [newNode]);
  return {
    mode: 'create',
    targetNodeIds: [newNodeId],
    addNodes: [newNode],
    addEdges: [buildLineageEdge(input.videoNodeId, newNodeId)],
    nodePatches: parentPatch ? [parentPatch] : [],
  };
}

export function planVideoSceneSplitProvisioning(
  input: PlanVideoSceneSplitProvisioningInput,
): VideoSceneSplitProvisionPlan {
  const safeBase = sanitizeVideoToolLabel(input.baseLabel, 120) || undefined;
  const runningMessage = input.runningMessage || undefined;

  if (input.existingNodeId) {
    const existingNode = input.currentNodes.find((n) => n.id === input.existingNodeId);
    const seg = input.segments[0];
    if (existingNode && seg) {
      const stillActive = input.isNodeActive ? input.isNodeActive(existingNode.id) : true;
      if (
        (existingNode.data?.executionStatus === 'running' || existingNode.data?.status === 'generating')
        && stillActive
      ) {
        return { mode: 'noop', targetNodeIds: [existingNode.id], addNodes: [], addEdges: [], nodePatches: [] };
      }
      const nodeLabel = sanitizeVideoToolLabel(
        (typeof existingNode.data?.label === 'string' && existingNode.data.label)
        || buildSceneSplitNodeLabel(safeBase, seg.index, input.shotPrefix),
      );
      return {
        mode: 'update',
        targetNodeIds: [existingNode.id],
        addNodes: [],
        addEdges:
          input.videoNodeId
          && input.currentNodes.some((n) => n.id === input.videoNodeId)
          && !hasDrawableEdge(input.currentEdges, input.videoNodeId, existingNode.id)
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
              ...STALE_MEDIA_CLEAR,
              origin: VIDEO_SCENE_SPLIT_ORIGIN,
              sourceVideoNodeId: input.videoNodeId,
              ...(input.sourceVideoPath ? { sourceVideoPath: input.sourceVideoPath } : {}),
              sceneSplitSegment: {
                index: seg.index,
                startSeconds: seg.startSeconds,
                endSeconds: seg.endSeconds,
                keepAudio: input.keepAudio,
              } satisfies SceneSplitSavedSegment,
            },
          },
        ],
      };
    }
  }

  const slotHeight = estimateDownstreamHeight(
    input.videoNodeWidth || VIDEO_DOWNSTREAM_NODE_WIDTH,
    input.aspectWidth,
    input.aspectHeight,
    220,
  );
  const addNodes: DownstreamCreatedNode[] = [];
  const addEdges: DownstreamEdge[] = [];
  const occupiedExtra: Array<{ x: number; y: number }> = [];
  const targetNodeIds: string[] = [];
  let preferredYOffset = 0;

  for (let i = 0; i < input.segments.length; i += 1) {
    const seg = input.segments[i]!;
    const newNodeId =
      input.createNodeId?.(i)
      ?? `node_split_${Date.now()}_${i + 1}_${Math.random().toString(36).slice(2, 6)}`;
    const position = findNextDownstreamSlot({
      sourceNodeId: input.videoNodeId,
      sourcePosition: input.videoPosition,
      sourceNodeWidth: input.videoNodeWidth,
      parentGroupId: input.parentGroupId,
      slotHeight,
      preferredYOffset,
      currentNodes: input.currentNodes,
      occupiedExtra,
    });
    occupiedExtra.push(position);
    preferredYOffset = (position.y - input.videoPosition.y) + slotHeight + 48;

    const label = sanitizeVideoToolLabel(buildSceneSplitNodeLabel(safeBase, seg.index, input.shotPrefix));
    addNodes.push({
      id: newNodeId,
      type: 'material',
      position,
      selected: i === 0,
      ...(input.parentGroupId ? { parentId: input.parentGroupId, extent: 'parent' as const } : {}),
      data: {
        label,
        materialType: 'video',
        nodeKind: 'import',
        tool: 'import',
        selectedTool: 'import',
        status: 'generating',
        executionStatus: 'running',
        executionError: undefined,
        executionProgress: undefined,
        ...(runningMessage ? { executionProgressMessage: runningMessage } : {}),
        origin: VIDEO_SCENE_SPLIT_ORIGIN,
        sourceVideoNodeId: input.videoNodeId,
        ...(input.sourceVideoPath ? { sourceVideoPath: input.sourceVideoPath } : {}),
        sceneSplitSegment: {
          index: seg.index,
          startSeconds: seg.startSeconds,
          endSeconds: seg.endSeconds,
          keepAudio: input.keepAudio,
        } satisfies SceneSplitSavedSegment,
        params: {},
      },
    });
    if (input.currentNodes.some((n) => n.id === input.videoNodeId)) {
      addEdges.push(buildLineageEdge(input.videoNodeId, newNodeId));
    }
    targetNodeIds.push(newNodeId);
  }

  const parentPatch = buildDerivedGroupPatch(input.currentNodes, input.parentGroupId, addNodes);
  return {
    mode: 'create',
    targetNodeIds,
    addNodes,
    addEdges,
    nodePatches: parentPatch ? [parentPatch] : [],
  };
}

export function planVideoSceneSplitSingleSettlement(input: {
  targetNodeId: string;
  clip?: VideoSceneSplitOutputClip;
  error?: string;
  fallbackError?: string;
}): DownstreamNodePatch {
  if (input.error || !input.clip?.videoPath) {
    return {
      nodeId: input.targetNodeId,
      data: {
        executionStatus: 'error',
        executionError: input.error || input.fallbackError || 'split-failed',
        executionProgress: undefined,
        executionProgressMessage: undefined,
        ...STALE_MEDIA_CLEAR,
        status: 'failed',
      },
    };
  }
  const c = input.clip;
  const rel = c.relativePath || c.relPath;
  const mediaUrl = c.mediaUrl || c.previewUrl;
  return {
    nodeId: input.targetNodeId,
    data: {
      materialType: 'video',
      nodeKind: 'import',
      tool: 'import',
      selectedTool: 'import',
      status: 'completed',
      executionStatus: 'done',
      executionError: undefined,
      executionProgress: 100,
      executionProgressMessage: undefined,
      realPath: c.videoPath,
      ...(mediaUrl ? { mediaUrl, previewUrl: c.previewUrl || mediaUrl } : {}),
      ...(rel ? { relativePath: rel, relPath: rel } : {}),
      ...(c.sha256 ? { sha256: c.sha256 } : {}),
      ...(c.assetId ? { assetId: c.assetId } : {}),
      ...(typeof c.sizeBytes === 'number' ? { sizeBytes: c.sizeBytes } : {}),
      mimeType: c.mimeType,
      duration: c.durationSeconds,
      ...(c.width && c.height ? { dimensions: { width: c.width, height: c.height } } : {}),
      ...(mediaUrl ? { mediaAssets: [{ type: 'video', url: mediaUrl, mimeType: c.mimeType }] } : {}),
      sceneSplitHasAudio: c.hasAudio,
    },
  };
}

export function planVideoSceneSplitBatchSettlement(input: {
  targetNodeIds: readonly string[];
  clips?: readonly VideoSceneSplitOutputClip[];
  error?: string;
  fallbackError?: string;
  isNodeStillActive?: (nodeId: string) => boolean;
}): DownstreamNodePatch[] {
  const patches: DownstreamNodePatch[] = [];
  for (let i = 0; i < input.targetNodeIds.length; i += 1) {
    const nodeId = input.targetNodeIds[i]!;
    if (input.isNodeStillActive && !input.isNodeStillActive(nodeId)) continue;
    const clip = input.clips?.[i];
    patches.push(planVideoSceneSplitSingleSettlement({
      targetNodeId: nodeId,
      clip,
      error: input.error || (!clip ? (input.fallbackError || 'split-failed') : undefined),
      fallbackError: input.fallbackError,
    }));
  }
  return patches;
}
