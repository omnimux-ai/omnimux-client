/**
 * 视频节点「内容拆解」下游表格节点规划工具。
 *
 * 统一工具栏派生规范：
 * - `planVideoDeconstructProvisioning`：
 *   - 工具栏点击（未传 existingNodeId）：始终新建独立拆解表节点（running + generating + out->in 连线），
 *     在源视频右侧查找无重叠空槽，支持父分组继承与扩张；
 *   - 卡片内重试（传 existingNodeId）：就地将该节点置回 running；活跃执行中则返回 noop 防抖。
 * - `planVideoDeconstructSettlement`：后端返回后就地收敛目标节点并清空进度文案。
 * - 保留 `planVideoDeconstructDownstream` 兼容直接传入结果的一步式调用。
 */

import { buildParentGroupExpansionPatch } from './planVideoExtractionDownstream.ts';
import { findDerivedDownstreamPosition } from './toolbarDerivedTaskContract.ts';

export const VIDEO_DECONSTRUCT_ORIGIN = 'video_deconstruct';
export const VIDEO_DECONSTRUCT_SOURCE_HANDLE = 'out';
export const VIDEO_DECONSTRUCT_TARGET_HANDLE = 'in';
export const VIDEO_DECONSTRUCT_DOWNSTREAM_GAP = 120;

export interface VideoDeconstructGraphNode {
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

export interface VideoDeconstructGraphEdge {
  id?: string;
  source: string;
  target: string;
  sourceHandle?: string | null;
  targetHandle?: string | null;
}

export interface DeconstructedTableOutputData {
  tableId: string;
  tablePath: string;
  title?: string;
  rowCount: number;
  columnCount: number;
  previewRows?: unknown[];
}

export interface PlanVideoDeconstructDownstreamInput {
  videoNodeId: string;
  videoPosition: { x: number; y: number };
  videoNodeWidth: number;
  tableResult: DeconstructedTableOutputData;
  /** 新节点标题（调用方传 i18n 文案），缺省「视频拆解表」。 */
  label?: string;
  currentNodes: VideoDeconstructGraphNode[];
  currentEdges: VideoDeconstructGraphEdge[];
  createNodeId?: () => string;
}

export interface VideoDeconstructNodePatch {
  nodeId: string;
  data: Record<string, unknown>;
  node?: Record<string, unknown>;
}

export interface VideoDeconstructCreatedNode {
  id: string;
  type: 'table';
  position: { x: number; y: number };
  selected: boolean;
  parentId?: string;
  extent?: 'parent';
  data: Record<string, unknown>;
}

export interface VideoDeconstructDownstreamPlan {
  mode: 'create' | 'update';
  targetNodeId: string;
  addNodes: VideoDeconstructCreatedNode[];
  addEdges: VideoDeconstructGraphEdge[];
  nodePatches: VideoDeconstructNodePatch[];
}

export function isVideoDeconstructDownstreamNode(
  node: VideoDeconstructGraphNode,
  videoNodeId: string,
): boolean {
  const data = node.data;
  if (!data) return false;
  if (data.origin !== VIDEO_DECONSTRUCT_ORIGIN) return false;
  if (node.type !== 'table') return false;
  return data.sourceVideoNodeId === videoNodeId;
}

// 别名保持向后兼容
export const isVideoDeconstructTableNode = isVideoDeconstructDownstreamNode;

function edgeBetween(source: string, target: string): VideoDeconstructGraphEdge {
  return {
    id: `edge_${source}_${target}`,
    source,
    target,
    sourceHandle: VIDEO_DECONSTRUCT_SOURCE_HANDLE,
    targetHandle: VIDEO_DECONSTRUCT_TARGET_HANDLE,
  };
}

function hasDrawableEdge(
  edges: VideoDeconstructGraphEdge[],
  source: string,
  target: string,
): boolean {
  return edges.some(
    (edge) =>
      edge.source === source &&
      edge.target === target &&
      (edge.sourceHandle === undefined ||
        edge.sourceHandle === null ||
        edge.sourceHandle === VIDEO_DECONSTRUCT_SOURCE_HANDLE) &&
      (edge.targetHandle === undefined ||
        edge.targetHandle === null ||
        edge.targetHandle === VIDEO_DECONSTRUCT_TARGET_HANDLE),
  );
}

/* -------------------------------------------------------------------------- */
/* 先建下游节点、隔离执行（provisioning / settlement）                           */
/* -------------------------------------------------------------------------- */

export interface PlanVideoDeconstructProvisioningInput {
  videoNodeId: string;
  videoPosition: { x: number; y: number };
  videoNodeWidth: number;
  parentGroupId?: string;
  /** 新节点标题（调用方传 i18n 文案），缺省「视频拆解表」。 */
  label?: string;
  runningMessage?: string;
  existingNodeId?: string;
  currentNodes: VideoDeconstructGraphNode[];
  currentEdges: VideoDeconstructGraphEdge[];
  createNodeId?: () => string;
  isNodeActive?: (nodeId: string) => boolean;
}

export interface VideoDeconstructProvisionPlan {
  mode: 'create' | 'update' | 'noop';
  targetNodeId: string;
  addNodes: VideoDeconstructCreatedNode[];
  addEdges: VideoDeconstructGraphEdge[];
  nodePatches: VideoDeconstructNodePatch[];
}

export interface PlanVideoDeconstructSettlementInput {
  targetNodeId: string;
  label?: string;
  tableResult?: DeconstructedTableOutputData;
  error?: string;
  /** 失败时的上游来源描述（渠道/接口名），原样写入 executionUpstream。 */
  upstream?: string;
  /** 由调用方传入并原样写入，用于在结算后仍保留节点来源标记。 */
  origin?: string;
  /** 由调用方传入并原样写入，用于在结算后仍保留源视频归属。 */
  sourceVideoNodeId?: string;
}

export interface VideoDeconstructSettlementPlan {
  targetNodeId: string;
  nodePatches: VideoDeconstructNodePatch[];
}

/**
 * 阶段一：乐观预建占位规划。
 * 未传 existingNodeId 时始终新建独立拆解表节点；传入 existingNodeId 时就地重试。
 */
export function planVideoDeconstructProvisioning(
  input: PlanVideoDeconstructProvisioningInput,
): VideoDeconstructProvisionPlan {
  const nodeLabel = input.label || '视频拆解表';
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
              origin: VIDEO_DECONSTRUCT_ORIGIN,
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
    rowStep: 320,
    overlapY: 260,
    parentGroupId: input.parentGroupId,
    currentNodes: input.currentNodes,
    horizontalGap: VIDEO_DECONSTRUCT_DOWNSTREAM_GAP,
  });

  const newNode: VideoDeconstructCreatedNode = {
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
      origin: VIDEO_DECONSTRUCT_ORIGIN,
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
    nodePatches: parentGroupPatch ? [parentGroupPatch as VideoDeconstructNodePatch] : [],
  };
}

/**
 * 阶段二：结果结算规划（后端返回成功/失败时调用）
 * 仅 patch 下游拆解表节点自身，源视频不受影响；失败不伪造 tableId。
 */
export function planVideoDeconstructSettlement(
  input: PlanVideoDeconstructSettlementInput,
): VideoDeconstructSettlementPlan {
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
            executionError: input.error || '视频拆解失败',
            executionUpstream: input.upstream,
            executionProgress: undefined,
            executionProgressMessage: undefined,
          },
        },
      ],
    };
  }

  const label = tableResult.title || input.label || '视频拆解表';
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

export function planVideoDeconstructDownstream(
  input: PlanVideoDeconstructDownstreamInput,
): VideoDeconstructDownstreamPlan | null {
  const tableResult = input.tableResult;
  if (!input.videoNodeId || !tableResult || !tableResult.tableId || !tableResult.tablePath) {
    return null;
  }

  const connectedTableNodeIds = new Set(
    input.currentEdges
      .filter((edge) => edge.source === input.videoNodeId)
      .map((edge) => edge.target),
  );
  const existingNode = input.currentNodes.find((node) => {
    if (node.type !== 'table') return false;
    if (isVideoDeconstructDownstreamNode(node, input.videoNodeId)) return true;
    if (node.data?.origin === 'video_storyboard') return false;
    return !node.data?.origin && connectedTableNodeIds.has(node.id);
  });

  const nodeLabel = tableResult.title || input.label || '视频拆解表';

  if (existingNode) {
    return {
      mode: 'update',
      targetNodeId: existingNode.id,
      addNodes: [],
      addEdges: hasDrawableEdge(input.currentEdges, input.videoNodeId, existingNode.id)
        ? []
        : [edgeBetween(input.videoNodeId, existingNode.id)],
      nodePatches: [
        {
          nodeId: existingNode.id,
          data: {
            label: nodeLabel,
            title: nodeLabel,
            tableId: tableResult.tableId,
            tablePath: tableResult.tablePath,
            rowCount: tableResult.rowCount,
            columnCount: tableResult.columnCount,
            previewRows: tableResult.previewRows ?? [],
            status: 'ready',
            origin: VIDEO_DECONSTRUCT_ORIGIN,
            sourceVideoNodeId: input.videoNodeId,
          },
        },
      ],
    };
  }

  const newNodeId =
    input.createNodeId?.() ??
    input.tableResult.tableId;
  const width =
    Number.isFinite(input.videoNodeWidth) && input.videoNodeWidth > 0
      ? input.videoNodeWidth
      : 350;

  const hasStoryboardDownstream = input.currentNodes.some((n) => {
    const d = n.data as Record<string, unknown> | undefined;
    return d?.origin === 'video_storyboard' && d?.sourceVideoNodeId === input.videoNodeId;
  });
  const storyboardNode = hasStoryboardDownstream
    ? input.currentNodes.find((n) => (n.data as any)?.origin === 'video_storyboard' && (n.data as any)?.sourceVideoNodeId === input.videoNodeId)
    : undefined;
  const isStoryboardAtY = storyboardNode && Math.abs((storyboardNode.position?.y ?? 0) - input.videoPosition.y) < 50;

  const newNode: VideoDeconstructCreatedNode = {
    id: newNodeId,
    type: 'table',
    position: {
      x: input.videoPosition.x + width + VIDEO_DECONSTRUCT_DOWNSTREAM_GAP,
      y: isStoryboardAtY ? input.videoPosition.y - 320 : input.videoPosition.y,
    },
    selected: true,
    data: {
      label: nodeLabel,
      title: nodeLabel,
      tableId: tableResult.tableId,
      tablePath: tableResult.tablePath,
      columnCount: tableResult.columnCount,
      rowCount: tableResult.rowCount,
      previewRows: tableResult.previewRows ?? [],
      origin: VIDEO_DECONSTRUCT_ORIGIN,
      sourceVideoNodeId: input.videoNodeId,
      status: 'ready',
    },
  };

  return {
    mode: 'create',
    targetNodeId: newNodeId,
    addNodes: [newNode],
    addEdges: [edgeBetween(input.videoNodeId, newNodeId)],
    nodePatches: [],
  };
}
