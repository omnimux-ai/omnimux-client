/**
 * 视频节点「分镜表」下游表格节点规划纯函数。
 *
 * 与 planVideoDeconstructDownstream 同构（统一工具栏派生规范）：
 * - `planVideoStoryboardProvisioning`：
 *   - 工具栏点击（未传 existingNodeId）：始终新建独立分镜表节点（running + generating + out->in 连线），
 *     在视频右下方（preferredYOffset = 320）查找无重叠空槽并支持父分组继承与扩张；
 *   - 卡片内重试（传 existingNodeId）：就地将该节点置回 running；活跃执行中则返回 noop 防抖。
 * - `planVideoStoryboardSettlement`：后端返回后就地收敛目标节点并清空进度文案。
 */

import { buildParentGroupExpansionPatch } from './planVideoExtractionDownstream.ts';
import { findDerivedDownstreamPosition } from './toolbarDerivedTaskContract.ts';

export const VIDEO_STORYBOARD_ORIGIN = 'video_storyboard';
export const VIDEO_STORYBOARD_SOURCE_HANDLE = 'out';
export const VIDEO_STORYBOARD_TARGET_HANDLE = 'in';
export const VIDEO_STORYBOARD_DOWNSTREAM_GAP = 120;
export const VIDEO_STORYBOARD_DOWNSTREAM_Y_OFFSET = 320;

export interface VideoStoryboardGraphNode {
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

export interface VideoStoryboardGraphEdge {
  id?: string;
  source: string;
  target: string;
  sourceHandle?: string | null;
  targetHandle?: string | null;
}

export interface StoryboardTableOutputData {
  tableId: string;
  tablePath: string;
  title?: string;
  rowCount: number;
  columnCount: number;
  previewRows?: unknown[];
}

export interface VideoStoryboardNodePatch {
  nodeId: string;
  data: Record<string, unknown>;
  node?: Record<string, unknown>;
}

export interface VideoStoryboardCreatedNode {
  id: string;
  type: 'table';
  position: { x: number; y: number };
  selected: boolean;
  parentId?: string;
  extent?: 'parent';
  data: Record<string, unknown>;
}

export interface VideoStoryboardProvisionPlan {
  mode: 'create' | 'update' | 'noop';
  targetNodeId: string;
  addNodes: VideoStoryboardCreatedNode[];
  addEdges: VideoStoryboardGraphEdge[];
  nodePatches: VideoStoryboardNodePatch[];
}

export interface PlanVideoStoryboardProvisioningInput {
  videoNodeId: string;
  videoPosition: { x: number; y: number };
  videoNodeWidth: number;
  parentGroupId?: string;
  /** 新节点标题（调用方传 i18n 文案），缺省「视频分镜表」。 */
  label?: string;
  runningMessage?: string;
  existingNodeId?: string;
  currentNodes: VideoStoryboardGraphNode[];
  currentEdges: VideoStoryboardGraphEdge[];
  createNodeId?: () => string;
  isNodeActive?: (nodeId: string) => boolean;
}

export interface PlanVideoStoryboardSettlementInput {
  targetNodeId: string;
  label?: string;
  tableResult?: StoryboardTableOutputData;
  error?: string;
  /** 失败时的上游来源描述（渠道/接口名），原样写入 executionUpstream。 */
  upstream?: string;
  /** 由调用方传入并原样写入，用于在结算后仍保留节点来源标记。 */
  origin?: string;
  /** 由调用方传入并原样写入，用于在结算后仍保留源视频归属。 */
  sourceVideoNodeId?: string;
}

export interface VideoStoryboardSettlementPlan {
  targetNodeId: string;
  nodePatches: VideoStoryboardNodePatch[];
}

export function isVideoStoryboardDownstreamNode(
  node: VideoStoryboardGraphNode,
  videoNodeId: string,
): boolean {
  const data = node.data;
  if (!data) return false;
  if (data.origin !== VIDEO_STORYBOARD_ORIGIN) return false;
  if (node.type !== 'table') return false;
  return data.sourceVideoNodeId === videoNodeId;
}

function edgeBetween(source: string, target: string): VideoStoryboardGraphEdge {
  return {
    id: `edge_${source}_${target}`,
    source,
    target,
    sourceHandle: VIDEO_STORYBOARD_SOURCE_HANDLE,
    targetHandle: VIDEO_STORYBOARD_TARGET_HANDLE,
  };
}

function hasDrawableEdge(
  edges: VideoStoryboardGraphEdge[],
  source: string,
  target: string,
): boolean {
  return edges.some(
    (edge) =>
      edge.source === source &&
      edge.target === target &&
      (edge.sourceHandle === undefined ||
        edge.sourceHandle === null ||
        edge.sourceHandle === VIDEO_STORYBOARD_SOURCE_HANDLE) &&
      (edge.targetHandle === undefined ||
        edge.targetHandle === null ||
        edge.targetHandle === VIDEO_STORYBOARD_TARGET_HANDLE),
  );
}

/**
 * 阶段一：乐观预建占位规划。
 * 未传 existingNodeId 时始终新建独立分镜表节点；传入 existingNodeId 时就地重试。
 */
export function planVideoStoryboardProvisioning(
  input: PlanVideoStoryboardProvisioningInput,
): VideoStoryboardProvisionPlan {
  const nodeLabel = input.label || '视频分镜表';
  const runningMessage = input.runningMessage || undefined;

  if (input.existingNodeId) {
    const existingNode = input.currentNodes.find((node) => node.id === input.existingNodeId && node.type === 'table');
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
            // 只写运行态字段；不写 tableId/tablePath 等结果字段，重试期间保留旧产物可用
            data: {
              label: nodeLabel,
              title: nodeLabel,
              materialType: 'table',
              status: 'generating',
              executionStatus: 'running',
              executionError: undefined,
              executionProgress: undefined,
              executionProgressMessage: runningMessage,
              origin: VIDEO_STORYBOARD_ORIGIN,
              sourceVideoNodeId: input.videoNodeId,
            },
          },
        ],
      };
    }
  }

  const newNodeId =
    input.createNodeId?.() ??
    `node_table_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const position = findDerivedDownstreamPosition({
    sourceNodeId: input.videoNodeId,
    sourcePosition: input.videoPosition,
    sourceNodeWidth: input.videoNodeWidth,
    estimatedHeight: 280,
    preferredYOffset: VIDEO_STORYBOARD_DOWNSTREAM_Y_OFFSET,
    rowStep: 320,
    overlapY: 260,
    parentGroupId: input.parentGroupId,
    currentNodes: input.currentNodes,
    horizontalGap: VIDEO_STORYBOARD_DOWNSTREAM_GAP,
  });

  const newNode: VideoStoryboardCreatedNode = {
    id: newNodeId,
    type: 'table',
    position,
    selected: true,
    ...(input.parentGroupId ? { parentId: input.parentGroupId, extent: 'parent' as const } : {}),
    data: {
      label: nodeLabel,
      title: nodeLabel,
      materialType: 'table',
      status: 'generating',
      executionStatus: 'running',
      ...(runningMessage ? { executionProgressMessage: runningMessage } : {}),
      tableId: '',
      tablePath: '',
      columnCount: 0,
      rowCount: 0,
      previewRows: [],
      origin: VIDEO_STORYBOARD_ORIGIN,
      sourceVideoNodeId: input.videoNodeId,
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
    nodePatches: parentGroupPatch ? [parentGroupPatch as VideoStoryboardNodePatch] : [],
  };
}

/**
 * 阶段二：结果结算规划（后端返回成功/失败时调用）
 * 仅 patch 下游分镜表节点自身，源视频不受影响；失败不伪造 tableId。
 */
export function planVideoStoryboardSettlement(
  input: PlanVideoStoryboardSettlementInput,
): VideoStoryboardSettlementPlan {
  const tableResult = input.tableResult;
  if (input.error || !tableResult?.tableId || !tableResult.tablePath) {
    return {
      targetNodeId: input.targetNodeId,
      nodePatches: [
        {
          nodeId: input.targetNodeId,
          data: {
            status: 'failed',
            executionStatus: 'error',
            executionError: input.error || '分镜表生成失败',
            executionUpstream: input.upstream,
            executionProgress: undefined,
            executionProgressMessage: undefined,
          },
        },
      ],
    };
  }

  const label = tableResult.title || input.label || '视频分镜表';
  const data: Record<string, unknown> = {
    label,
    title: label,
    tableId: tableResult.tableId,
    tablePath: tableResult.tablePath,
    rowCount: tableResult.rowCount,
    columnCount: tableResult.columnCount,
    previewRows: tableResult.previewRows ?? [],
    status: 'ready',
    executionStatus: 'completed',
    executionError: undefined,
    executionUpstream: undefined,
    executionProgress: undefined,
    executionProgressMessage: undefined,
  };
  if (input.origin !== undefined) data.origin = input.origin;
  if (input.sourceVideoNodeId !== undefined) {
    data.sourceVideoNodeId = input.sourceVideoNodeId;
  }

  return {
    targetNodeId: input.targetNodeId,
    nodePatches: [{ nodeId: input.targetNodeId, data }],
  };
}
