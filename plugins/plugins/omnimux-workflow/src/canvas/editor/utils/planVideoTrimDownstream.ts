/**
 * Pure downstream node planner for the video node `片段截取` (clip trim) tool.
 *
 * Follows the unified derived-task contract:
 * 1. Toolbar click always creates a standalone downstream import video node
 *    with an `out -> in` visual lineage edge and zero mutation on the source node.
 * 2. Retrying inside a failed/interrupted trimmed node passes `existingNodeId`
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

export const VIDEO_TRIM_ORIGIN = 'video_trim';

export interface VideoTrimOutputData {
  videoPath: string;
  mediaUrl?: string;
  previewUrl?: string;
  relativePath?: string;
  relPath?: string;
  sha256?: string;
  assetId?: string;
  sizeBytes?: number;
  mimeType?: string;
  startSeconds: number;
  endSeconds: number;
  durationSeconds: number;
  keepAudio: boolean;
  title?: string;
}

export interface PlanVideoTrimProvisioningInput {
  videoNodeId: string;
  videoPosition: { x: number; y: number };
  videoNodeWidth: number;
  parentGroupId?: string;
  startSeconds: number;
  endSeconds: number;
  keepAudio: boolean;
  label?: string;
  runningMessage?: string;
  sourceVideoPath?: string;
  aspectWidth?: number;
  aspectHeight?: number;
  existingNodeId?: string;
  currentNodes: readonly DownstreamGraphNode[];
  currentEdges: readonly DownstreamEdge[];
  createNodeId?: () => string;
  isNodeActive?: (nodeId: string) => boolean;
}

export interface VideoTrimProvisionPlan {
  mode: 'create' | 'update' | 'noop';
  targetNodeId: string;
  addNodes: DownstreamCreatedNode[];
  addEdges: DownstreamEdge[];
  nodePatches: DownstreamNodePatch[];
}

export interface PlanVideoTrimSettlementInput {
  targetNodeId: string;
  label?: string;
  trimResult?: VideoTrimOutputData;
  error?: string;
}

export interface VideoTrimSettlementPlan {
  targetNodeId: string;
  nodePatches: DownstreamNodePatch[];
}

export function formatTrimSeconds(seconds: number): string {
  const safe = Number.isFinite(seconds) && seconds >= 0 ? seconds : 0;
  const mins = Math.floor(safe / 60);
  const secs = safe - mins * 60;
  const whole = Math.floor(secs);
  const tenths = Math.floor((secs - whole) * 10 + 1e-6);
  return `${mins}:${String(whole).padStart(2, '0')}.${tenths}`;
}

export function buildTrimNodeLabel(
  videoLabel: string | undefined,
  startSeconds: number,
  endSeconds: number,
  fallbackPrefix: string,
): string {
  const base = sanitizeVideoToolLabel(videoLabel, 140) || fallbackPrefix;
  return `${base} ${formatTrimSeconds(startSeconds)}-${formatTrimSeconds(endSeconds)}`;
}

function hasDrawableEdge(edges: readonly DownstreamEdge[], source: string, target: string): boolean {
  return edges.some((edge) => edge.source === source && edge.target === target);
}

export function planVideoTrimProvisioning(
  input: PlanVideoTrimProvisioningInput,
): VideoTrimProvisionPlan {
  const nodeLabel = sanitizeVideoToolLabel(input.label) || '截取片段';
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
              origin: VIDEO_TRIM_ORIGIN,
              sourceVideoNodeId: input.videoNodeId,
              ...(input.sourceVideoPath ? { sourceVideoPath: input.sourceVideoPath } : {}),
              trimStartSeconds: input.startSeconds,
              trimEndSeconds: input.endSeconds,
              trimKeepAudio: input.keepAudio,
            },
          },
        ],
      };
    }
  }

  const newNodeId =
    input.createNodeId?.() ?? `node_trim_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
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
      origin: VIDEO_TRIM_ORIGIN,
      sourceVideoNodeId: input.videoNodeId,
      ...(input.sourceVideoPath ? { sourceVideoPath: input.sourceVideoPath } : {}),
      trimStartSeconds: input.startSeconds,
      trimEndSeconds: input.endSeconds,
      trimKeepAudio: input.keepAudio,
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

export function planVideoTrimSettlement(
  input: PlanVideoTrimSettlementInput,
): VideoTrimSettlementPlan {
  if (input.error || !input.trimResult?.videoPath) {
    return {
      targetNodeId: input.targetNodeId,
      nodePatches: [
        {
          nodeId: input.targetNodeId,
          data: {
            executionStatus: 'error',
            executionError: input.error || '片段截取失败',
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

  const r = input.trimResult;
  const rel = r.relativePath || r.relPath;
  return {
    targetNodeId: input.targetNodeId,
    nodePatches: [
      {
        nodeId: input.targetNodeId,
        data: {
          label: r.title || input.label || '截取片段',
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
          duration: r.durationSeconds,
          trimStartSeconds: r.startSeconds,
          trimEndSeconds: r.endSeconds,
          trimKeepAudio: r.keepAudio,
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
