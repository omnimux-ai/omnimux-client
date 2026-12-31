/**
 * Pure downstream node planner for multi-image slideshow video export
 * with optional looping background music (`slideshow_export`).
 */

import {
  DEFAULT_IMAGE_SLIDESHOW_DRAFT,
  type ImageSlideshowDraft,
} from '../../../shared/videoTools/imageSlideshowContract.ts';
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

export const IMAGE_SLIDESHOW_ORIGIN = 'image_slideshow';

export interface ImageSlideshowOutputData {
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
  imageCount: number;
  transitionType: string;
  resolution: string;
  aspectRatio: string;
  degraded?: string[];
  title?: string;
}

export interface PlanImageSlideshowProvisioningInput {
  sourceImageNodeIds: readonly string[];
  sourceImagePaths: readonly string[];
  sourceAudioNodeId?: string;
  sourceAudioPath?: string;
  parentGroupId?: string;
  draft: ImageSlideshowDraft;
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

export interface ImageSlideshowProvisionPlan {
  mode: 'create' | 'update' | 'noop';
  targetNodeId: string;
  addNodes: DownstreamCreatedNode[];
  addEdges: DownstreamEdge[];
  nodePatches: DownstreamNodePatch[];
}

export interface PlanImageSlideshowSettlementInput {
  targetNodeId: string;
  label?: string;
  slideshowResult?: ImageSlideshowOutputData;
  error?: string;
}

export interface ImageSlideshowSettlementPlan {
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

export interface PlanImageSlideshowDraftInput {
  sourceImageNodeIds: readonly string[];
  sourceImagePaths: readonly string[];
  sourceAudioNodeId?: string;
  sourceAudioPath?: string;
  workspaceId?: string;
  parentGroupId?: string;
  draft?: ImageSlideshowDraft;
  label?: string;
  aspectWidth?: number;
  aspectHeight?: number;
  currentNodes: readonly DownstreamGraphNode[];
  createNodeId?: () => string;
}

export function planImageSlideshowDraft(
  input: PlanImageSlideshowDraftInput,
): ImageSlideshowProvisionPlan {
  const nodeLabel = sanitizeVideoToolLabel(input.label) || '多图合视频';
  const uniqueImageIds = dedupeIds(input.sourceImageNodeIds);
  const allSourceIds = dedupeIds([
    ...input.sourceImageNodeIds,
    ...(input.sourceAudioNodeId ? [input.sourceAudioNodeId] : []),
  ]);
  const newNodeId =
    input.createNodeId?.() ?? `node_slideshow_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const anchorNodes = uniqueImageIds
    .map((id) => input.currentNodes.find((n) => n.id === id))
    .filter((n): n is DownstreamGraphNode => Boolean(n));
  const positionedSources = input.parentGroupId
    ? anchorNodes
    : withAbsolutePositions(anchorNodes as any, input.currentNodes as any);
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
    sourceNodeId: uniqueImageIds[0] ?? '',
    sourcePosition: { x: bounds.x, y: bounds.y },
    sourceNodeWidth: bounds.width,
    parentGroupId: input.parentGroupId,
    slotHeight,
    currentNodes: input.currentNodes,
  });
  const draft = input.draft ? { ...input.draft } : { ...DEFAULT_IMAGE_SLIDESHOW_DRAFT };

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
      origin: IMAGE_SLIDESHOW_ORIGIN,
      ...(input.workspaceId ? { __workspaceId: input.workspaceId } : {}),
      sourceImageNodeIds: [...input.sourceImageNodeIds],
      sourceImagePaths: [...input.sourceImagePaths],
      ...(input.sourceAudioNodeId ? { sourceAudioNodeId: input.sourceAudioNodeId } : {}),
      ...(input.sourceAudioPath ? { sourceAudioPath: input.sourceAudioPath } : {}),
      slideshowDraft: draft,
      params: {},
    },
  };

  const parentPatch = buildDerivedGroupPatch(input.currentNodes, input.parentGroupId, [newNode]);
  const addEdges = allSourceIds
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

export function planImageSlideshowProvisioning(
  input: PlanImageSlideshowProvisioningInput,
): ImageSlideshowProvisionPlan {
  const nodeLabel = sanitizeVideoToolLabel(input.label) || '多图合视频';
  const runningMessage = input.runningMessage || undefined;
  const allSourceIds = dedupeIds([
    ...input.sourceImageNodeIds,
    ...(input.sourceAudioNodeId ? [input.sourceAudioNodeId] : []),
  ]);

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
      for (const srcId of allSourceIds) {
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
              slideshowImageCount: undefined,
              slideshowTransition: undefined,
              slideshowDegraded: undefined,
              origin: IMAGE_SLIDESHOW_ORIGIN,
              sourceImageNodeIds: [...input.sourceImageNodeIds],
              sourceImagePaths: [...input.sourceImagePaths],
              ...(input.sourceAudioNodeId ? { sourceAudioNodeId: input.sourceAudioNodeId } : { sourceAudioNodeId: undefined }),
              ...(input.sourceAudioPath ? { sourceAudioPath: input.sourceAudioPath } : { sourceAudioPath: undefined }),
              slideshowDraft: input.draft,
            },
          },
        ],
      };
    }
  }

  const newNodeId =
    input.createNodeId?.() ?? `node_slideshow_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const uniqueImageIds = dedupeIds(input.sourceImageNodeIds);
  const anchorNodes = uniqueImageIds
    .map((id) => input.currentNodes.find((n) => n.id === id))
    .filter((n): n is DownstreamGraphNode => Boolean(n));
  const positionedSources = input.parentGroupId
    ? anchorNodes
    : withAbsolutePositions(anchorNodes as any, input.currentNodes as any);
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
    sourceNodeId: uniqueImageIds[0] ?? '',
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
      origin: IMAGE_SLIDESHOW_ORIGIN,
      sourceImageNodeIds: [...input.sourceImageNodeIds],
      sourceImagePaths: [...input.sourceImagePaths],
      ...(input.sourceAudioNodeId ? { sourceAudioNodeId: input.sourceAudioNodeId } : {}),
      ...(input.sourceAudioPath ? { sourceAudioPath: input.sourceAudioPath } : {}),
      slideshowDraft: input.draft,
      params: {},
    },
  };

  const parentPatch = buildDerivedGroupPatch(input.currentNodes, input.parentGroupId, [newNode]);
  const addEdges = allSourceIds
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

export type SlideshowRetrySourceResolution =
  | { ok: true; path: string }
  | { ok: false; reason: 'remote_source' | 'source_not_ready' | 'source_missing' };

const REMOTE_OR_PROTOCOL_REL_RE = /^(?:[a-zA-Z][a-zA-Z0-9+.-]+:|\/\/)/;

function isLiveSourceNodeReady(data: Record<string, unknown>): boolean {
  const status = typeof data.status === 'string' ? data.status : '';
  const execStatus = typeof data.executionStatus === 'string' ? data.executionStatus : '';
  if (data.isMissing === true || status === 'offline' || status === 'generating' || status === 'failed') return false;
  if (execStatus === 'running' || execStatus === 'error') return false;
  return true;
}

/**
 * Resolves a local source path for slideshow retry without letting a stale
 * fallback or lower-priority preview URL bypass a live node's state.
 */
export function resolveSlideshowRetrySourcePath(args: {
  liveNodeData?: Record<string, unknown>;
  pathKeys: readonly string[];
  savedFallbackPath?: string;
}): SlideshowRetrySourceResolution {
  const { liveNodeData, pathKeys, savedFallbackPath } = args;
  if (liveNodeData) {
    if (!isLiveSourceNodeReady(liveNodeData)) {
      return { ok: false, reason: 'source_not_ready' };
    }
    for (const key of pathKeys) {
      const val = liveNodeData[key];
      if (typeof val !== 'string') continue;
      const trimmed = val.trim();
      if (!trimmed) continue;
      if (REMOTE_OR_PROTOCOL_REL_RE.test(trimmed)) {
        return { ok: false, reason: 'remote_source' };
      }
      return { ok: true, path: trimmed };
    }
    return { ok: false, reason: 'source_missing' };
  }
  const fallback = typeof savedFallbackPath === 'string' ? savedFallbackPath.trim() : '';
  if (!fallback) return { ok: false, reason: 'source_missing' };
  if (REMOTE_OR_PROTOCOL_REL_RE.test(fallback)) return { ok: false, reason: 'remote_source' };
  return { ok: true, path: fallback };
}

export function planImageSlideshowSettlement(
  input: PlanImageSlideshowSettlementInput,
): ImageSlideshowSettlementPlan {
  if (input.error || !input.slideshowResult?.videoPath) {
    return {
      targetNodeId: input.targetNodeId,
      nodePatches: [
        {
          nodeId: input.targetNodeId,
          data: {
            executionStatus: 'error',
            executionError: input.error || '多图合成视频失败',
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
            slideshowImageCount: undefined,
            slideshowTransition: undefined,
            slideshowDegraded: undefined,
            status: 'failed',
          },
        },
      ],
    };
  }

  const r = input.slideshowResult;
  const rel = r.relativePath || r.relPath;
  const mediaUrl = r.mediaUrl || r.previewUrl;
  return {
    targetNodeId: input.targetNodeId,
    nodePatches: [
      {
        nodeId: input.targetNodeId,
        data: {
          label: r.title || input.label || '多图合视频',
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
          slideshowImageCount: r.imageCount,
          slideshowTransition: r.transitionType,
          ...(r.degraded && r.degraded.length > 0 ? { slideshowDegraded: r.degraded } : { slideshowDegraded: undefined }),
        },
      },
    ],
  };
}
