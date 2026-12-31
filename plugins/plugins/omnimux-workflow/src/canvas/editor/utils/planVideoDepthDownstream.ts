/**
 * 视频节点「深度视频」下游视频节点规划纯函数。
 *
 * 契约（统一工具栏派生规范）：
 * 1. 阶段一 planVideoDepthProvisioning：
 *    - 工具栏点击（未传 existingNodeId）：始终新建独立下游深度视频节点（running + generating + out->in 连线）；
 *    - 卡片内重试（传 existingNodeId）：就地置回 running；仍在活跃执行则返回 noop 防抖。
 * 2. 阶段二 planVideoDepthSettlement：
 *    - 成功回填持久化深度视频字段并清空进度文案；
 *    - 失败置为 error + failed 并清空进度文案。
 */

import { buildParentGroupExpansionPatch } from './planVideoExtractionDownstream.ts';
import { findDerivedDownstreamPosition } from './toolbarDerivedTaskContract.ts';
import type { VideoDepthMode } from '../../../workflow/videoDepth/schema.ts';

export const VIDEO_DEPTH_ORIGIN = 'video_depth';
export const VIDEO_DEPTH_SOURCE_HANDLE = 'out';
export const VIDEO_DEPTH_TARGET_HANDLE = 'in';
export const VIDEO_DEPTH_DOWNSTREAM_GAP = 120;

export interface VideoDepthGraphNode {
  id: string;
  type?: string;
  parentId?: string;
  width?: number;
  height?: number;
  style?: object;
  data?: Record<string, unknown>;
  position?: { x: number; y: number };
  selected?: boolean;
}

export interface VideoDepthGraphEdge {
  id?: string;
  source: string;
  target: string;
  sourceHandle?: string | null;
  targetHandle?: string | null;
}

export interface VideoDepthOutputData {
  depthPath: string;
  mediaUrl?: string;
  previewUrl?: string;
  relativePath?: string;
  relPath?: string;
  sha256?: string;
  assetId?: string;
  sizeBytes?: number;
  mimeType?: string;
  title?: string;
}

export interface VideoDepthNodePatch {
  nodeId: string;
  data: Record<string, unknown>;
  node?: Record<string, unknown>;
}

export interface VideoDepthCreatedNode {
  id: string;
  type: 'material';
  position: { x: number; y: number };
  selected: boolean;
  parentId?: string;
  extent?: 'parent';
  data: Record<string, unknown>;
}

export interface VideoDepthProvisionPlan {
  mode: 'create' | 'update' | 'noop';
  targetNodeId: string;
  addNodes: VideoDepthCreatedNode[];
  addEdges: VideoDepthGraphEdge[];
  nodePatches: VideoDepthNodePatch[];
}

export interface PlanVideoDepthProvisioningInput {
  videoNodeId: string;
  videoPosition: { x: number; y: number };
  videoNodeWidth: number;
  parentGroupId?: string;
  label?: string;
  runningMessage?: string;
  mode?: VideoDepthMode;
  invert?: boolean;
  sideBySide?: boolean;
  existingNodeId?: string;
  currentNodes: VideoDepthGraphNode[];
  currentEdges: VideoDepthGraphEdge[];
  createNodeId?: () => string;
  isNodeActive?: (nodeId: string) => boolean;
}

export interface PlanVideoDepthSettlementInput {
  targetNodeId: string;
  label?: string;
  depthResult?: VideoDepthOutputData;
  error?: string;
}

export interface VideoDepthSettlementPlan {
  targetNodeId: string;
  nodePatches: VideoDepthNodePatch[];
}

export function isVideoDepthDownstreamNode(
  node: VideoDepthGraphNode,
  videoNodeId: string,
): boolean {
  const data = node.data;
  if (!data) return false;
  if (data.origin !== VIDEO_DEPTH_ORIGIN) return false;
  if (data.materialType !== undefined && data.materialType !== 'video') return false;
  return data.sourceVideoNodeId === videoNodeId;
}

function edgeBetween(source: string, target: string): VideoDepthGraphEdge {
  return {
    id: `edge_${source}_${target}`,
    source,
    target,
    sourceHandle: VIDEO_DEPTH_SOURCE_HANDLE,
    targetHandle: VIDEO_DEPTH_TARGET_HANDLE,
  };
}

function hasDrawableEdge(
  edges: VideoDepthGraphEdge[],
  source: string,
  target: string,
): boolean {
  return edges.some(
    (edge) =>
      edge.source === source &&
      edge.target === target &&
      (edge.sourceHandle === undefined ||
        edge.sourceHandle === null ||
        edge.sourceHandle === VIDEO_DEPTH_SOURCE_HANDLE) &&
      (edge.targetHandle === undefined ||
        edge.targetHandle === null ||
        edge.targetHandle === VIDEO_DEPTH_TARGET_HANDLE),
  );
}

export interface PlanVideoDepthDraftInput {
  videoNodeId: string;
  videoPosition: { x: number; y: number };
  videoNodeWidth: number;
  parentGroupId?: string;
  label?: string;
  mode?: VideoDepthMode;
  invert?: boolean;
  sideBySide?: boolean;
  currentNodes: VideoDepthGraphNode[];
  createNodeId?: () => string;
}

/**
 * 新建下游「深度视频」待生成草稿节点（Paradigm A）。
 * 节点创建时为 empty + idle，由挂载在 ConfigPanelShell 的 VideoDepthConfigPanel 调整参数并触发执行。
 */
export function planVideoDepthDraft(
  input: PlanVideoDepthDraftInput,
): VideoDepthProvisionPlan {
  const newNodeId =
    input.createNodeId?.() ??
    `node_depth_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const nodeLabel = input.label || '深度视频';
  const position = findDerivedDownstreamPosition({
    sourceNodeId: input.videoNodeId,
    sourcePosition: input.videoPosition,
    sourceNodeWidth: input.videoNodeWidth,
    parentGroupId: input.parentGroupId,
    currentNodes: input.currentNodes,
    horizontalGap: VIDEO_DEPTH_DOWNSTREAM_GAP,
  });

  const newNode: VideoDepthCreatedNode = {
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
      origin: VIDEO_DEPTH_ORIGIN,
      sourceVideoNodeId: input.videoNodeId,
      depthMode: input.mode ?? 'fast',
      depthInvert: input.invert ?? false,
      depthSideBySide: input.sideBySide ?? false,
      params: {},
    },
  };

  const parentGroupPatch = buildParentGroupExpansionPatch(
    input.currentNodes,
    input.parentGroupId,
    [newNode as any],
    [],
  );

  return {
    mode: 'create',
    targetNodeId: newNodeId,
    addNodes: [newNode],
    addEdges: [edgeBetween(input.videoNodeId, newNodeId)],
    nodePatches: parentGroupPatch ? [parentGroupPatch as VideoDepthNodePatch] : [],
  };
}

export function planVideoDepthProvisioning(
  input: PlanVideoDepthProvisioningInput,
): VideoDepthProvisionPlan {
  const nodeLabel = input.label || '深度视频';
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
        addEdges: input.videoNodeId && !hasDrawableEdge(input.currentEdges, input.videoNodeId, existingNode.id)
          ? [edgeBetween(input.videoNodeId, existingNode.id)]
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
              origin: VIDEO_DEPTH_ORIGIN,
              sourceVideoNodeId: input.videoNodeId,
              ...(input.mode ? { depthMode: input.mode } : {}),
              ...(input.invert !== undefined ? { depthInvert: input.invert } : {}),
              ...(input.sideBySide !== undefined ? { depthSideBySide: input.sideBySide } : {}),
            },
          },
        ],
      };
    }
  }

  const newNodeId =
    input.createNodeId?.() ??
    `node_depth_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const position = findDerivedDownstreamPosition({
    sourceNodeId: input.videoNodeId,
    sourcePosition: input.videoPosition,
    sourceNodeWidth: input.videoNodeWidth,
    parentGroupId: input.parentGroupId,
    currentNodes: input.currentNodes,
    horizontalGap: VIDEO_DEPTH_DOWNSTREAM_GAP,
  });

  const newNode: VideoDepthCreatedNode = {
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
      origin: VIDEO_DEPTH_ORIGIN,
      sourceVideoNodeId: input.videoNodeId,
      ...(input.mode ? { depthMode: input.mode } : {}),
      ...(input.invert !== undefined ? { depthInvert: input.invert } : {}),
      ...(input.sideBySide !== undefined ? { depthSideBySide: input.sideBySide } : {}),
      params: {},
    },
  };

  const parentGroupPatch = buildParentGroupExpansionPatch(
    input.currentNodes,
    input.parentGroupId,
    [newNode as any],
    [],
  );

  return {
    mode: 'create',
    targetNodeId: newNodeId,
    addNodes: [newNode],
    addEdges: [edgeBetween(input.videoNodeId, newNodeId)],
    nodePatches: parentGroupPatch ? [parentGroupPatch as VideoDepthNodePatch] : [],
  };
}

export function planVideoDepthSettlement(
  input: PlanVideoDepthSettlementInput,
): VideoDepthSettlementPlan {
  if (input.error || !input.depthResult?.depthPath) {
    return {
      targetNodeId: input.targetNodeId,
      nodePatches: [
        {
          nodeId: input.targetNodeId,
          data: {
            executionStatus: 'error',
            executionError: input.error || '深度视频生成失败',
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

  const result = input.depthResult;
  const rel = result.relativePath || result.relPath;
  return {
    targetNodeId: input.targetNodeId,
    nodePatches: [
      {
        nodeId: input.targetNodeId,
        data: {
          label: result.title || input.label || '深度视频',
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
          ...(rel
            ? {
                realPath: undefined,
                real_path: undefined,
                relativePath: rel,
                relPath: rel,
                ...(result.sha256 ? { sha256: result.sha256 } : { sha256: undefined }),
                ...(result.assetId ? { assetId: result.assetId } : { assetId: undefined }),
                ...(result.sizeBytes !== undefined ? { sizeBytes: result.sizeBytes } : {}),
                ...(result.mimeType ? { mimeType: result.mimeType } : {}),
              }
            : { realPath: result.depthPath }),
          mediaUrl: result.mediaUrl,
          previewUrl: result.previewUrl || result.mediaUrl,
          ...(result.mediaUrl
            ? {
                mediaAssets: [
                  {
                    type: 'video',
                    url: result.mediaUrl,
                    ...(rel ? { relativePath: rel, relPath: rel } : { path: result.depthPath }),
                    ...(result.sha256 ? { sha256: result.sha256 } : {}),
                    ...(result.assetId ? { assetId: result.assetId } : {}),
                    ...(result.mimeType ? { mimeType: result.mimeType } : {}),
                    ...(result.sizeBytes !== undefined ? { sizeBytes: result.sizeBytes } : {}),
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
