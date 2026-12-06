/**
 * 多选 `+` 拖拽批量连线与空白落点创建规划纯逻辑模块。
 *
 * 职责：
 * 1. 将分组子节点（parentId）还原为画布绝对坐标，修复多选框与连线锚点偏移；
 * 2. 计算所有已选普通节点右侧输出句柄的流坐标，用于渲染汇聚贝塞尔预览线；
 * 3. 命中检测拖拽终点候选节点（卡片区域 + 左侧输入桩磁吸半径）并判定 batch 兼容性；
 * 4. 计算空白松手新建节点的流坐标落点（垂直居中对齐释放点）。
 */

import type { Edge } from '@xyflow/react';
import type { CanvasNode } from './canvasInputMutationGateway.ts';
import {
  resolveNodeDimensions,
  resolveSpawnNodeDimensions,
  type NodeSpatialInfo,
} from './nodeVisualMath.ts';
import {
  validateConnectionDetailed,
  type ConnectionRejectReasonCode,
} from './connectionValidator.ts';
import type {
  CanvasEdgeDraft,
  MultiSelectFanInTargetKind,
} from './planMultiSelectActions.ts';

export type MultiSelectDropCompatibility = 'valid' | 'partial' | 'invalid';

export interface MultiSelectHandleAnchor {
  nodeId: string;
  x: number;
  y: number;
}

export interface MultiSelectDropTargetHit {
  nodeId: string;
  compatibility: MultiSelectDropCompatibility;
  addEdges: CanvasEdgeDraft[];
  connectedCount: number;
  skippedCount: number;
  reasonCode?: ConnectionRejectReasonCode;
  snapPoint: { x: number; y: number };
}

type PositionedNodeLike = Pick<CanvasNode, 'id' | 'position' | 'parentId'>;

const DEFAULT_DROP_CARD_PADDING = 16;
const DEFAULT_HANDLE_SNAP_RADIUS = 64;

function finiteCoord(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

/**
 * 沿 `parentId` 链累加祖先分组坐标，返回节点在画布上的绝对坐标（含环检测防御）。
 */
export function resolveAbsoluteNodePosition(
  node: PositionedNodeLike,
  nodeById: ReadonlyMap<string, PositionedNodeLike>,
): { x: number; y: number } {
  let x = finiteCoord(node.position?.x);
  let y = finiteCoord(node.position?.y);
  const visited = new Set<string>([node.id]);
  let parentId = node.parentId;

  while (parentId && !visited.has(parentId)) {
    visited.add(parentId);
    const parent = nodeById.get(parentId);
    if (!parent) break;
    x += finiteCoord(parent.position?.x);
    y += finiteCoord(parent.position?.y);
    parentId = parent.parentId;
  }

  return { x, y };
}

/**
 * 将节点列表投射为绝对画布坐标，便于多选包围盒、下游默认落点与确定性排序计算。
 */
export function withAbsolutePositions<T extends PositionedNodeLike>(
  nodes: readonly T[],
  allNodes: readonly PositionedNodeLike[] = nodes,
): T[] {
  if (nodes.length === 0) return [];
  const nodeById = new Map<string, PositionedNodeLike>();
  for (const item of allNodes) {
    if (item?.id) nodeById.set(item.id, item);
  }
  for (const item of nodes) {
    if (item?.id && !nodeById.has(item.id)) {
      nodeById.set(item.id, item);
    }
  }

  return nodes.map((node) => {
    if (!node.parentId) return node;
    const abs = resolveAbsoluteNodePosition(node, nodeById);
    if (abs.x === node.position?.x && abs.y === node.position?.y) {
      return node;
    }
    return {
      ...node,
      position: abs,
    };
  });
}

function buildNodeLookup(
  selectedNodes: readonly CanvasNode[],
  allNodes: readonly CanvasNode[],
): Map<string, CanvasNode> {
  const byId = new Map<string, CanvasNode>();
  for (const node of allNodes) {
    if (node?.id) byId.set(node.id, node);
  }
  for (const node of selectedNodes) {
    if (node?.id && !byId.has(node.id)) {
      byId.set(node.id, node);
    }
  }
  return byId;
}

/**
 * 计算所有已选普通节点右侧输出句柄的画布流坐标。
 */
export function resolveSelectedRightHandleAnchors(
  selectedNodes: readonly CanvasNode[],
  allNodes: readonly CanvasNode[] = selectedNodes,
): MultiSelectHandleAnchor[] {
  const byId = buildNodeLookup(selectedNodes, allNodes);
  const anchors: MultiSelectHandleAnchor[] = [];

  for (const node of selectedNodes) {
    if (!node || node.type === 'group' || node.type === 'comfy-page') continue;
    const abs = resolveAbsoluteNodePosition(node, byId);
    const dims = resolveNodeDimensions(node as unknown as NodeSpatialInfo);
    anchors.push({
      nodeId: node.id,
      x: abs.x + dims.width,
      y: abs.y + dims.height / 2,
    });
  }

  return anchors;
}

/**
 * 计算单个目标节点左侧输入句柄的画布流坐标。
 */
export function resolveNodeLeftHandleAnchor(
  node: CanvasNode,
  allNodes: readonly CanvasNode[] = [node],
): { x: number; y: number } {
  const byId = buildNodeLookup([node], allNodes);
  const abs = resolveAbsoluteNodePosition(node, byId);
  const dims = resolveNodeDimensions(node as unknown as NodeSpatialInfo);
  return {
    x: abs.x,
    y: abs.y + dims.height / 2,
  };
}

function sortSelectedByAbsolutePosition(
  nodes: readonly CanvasNode[],
  allNodes: readonly CanvasNode[],
): CanvasNode[] {
  return [...withAbsolutePositions(nodes, allNodes)].sort((a, b) => {
    const ay = finiteCoord(a.position?.y);
    const by = finiteCoord(b.position?.y);
    if (Math.abs(ay - by) > 24) return ay - by;
    const ax = finiteCoord(a.position?.x);
    const bx = finiteCoord(b.position?.x);
    if (ax !== bx) return ax - bx;
    return a.id.localeCompare(b.id);
  });
}

/**
 * 为已选多节点批量连接到指定目标节点做顺序校验与边草案规划。
 */
export function planMultiSelectBatchConnectToTarget(args: {
  selectedNodes: readonly CanvasNode[];
  targetNodeId: string;
  allNodes: readonly CanvasNode[];
  allEdges: readonly Edge[];
}): Omit<MultiSelectDropTargetHit, 'nodeId' | 'snapPoint'> {
  const regular = sortSelectedByAbsolutePosition(
    args.selectedNodes.filter((node) => node.type !== 'group' && node.type !== 'comfy-page'),
    args.allNodes,
  );
  if (regular.length === 0) {
    return {
      compatibility: 'invalid',
      addEdges: [],
      connectedCount: 0,
      skippedCount: 0,
      reasonCode: 'missing_node',
    };
  }

  const targetNode = args.allNodes.find((node) => node.id === args.targetNodeId);
  if (!targetNode) {
    return {
      compatibility: 'invalid',
      addEdges: [],
      connectedCount: 0,
      skippedCount: regular.length,
      reasonCode: 'missing_node',
    };
  }
  if (targetNode.type === 'group' || targetNode.type === 'comfy-page') {
    return {
      compatibility: 'invalid',
      addEdges: [],
      connectedCount: 0,
      skippedCount: regular.length,
      reasonCode: 'type_contract',
    };
  }

  const workingEdges: Edge[] = [...args.allEdges];
  const addEdges: CanvasEdgeDraft[] = [];
  let firstRejectReason: ConnectionRejectReasonCode | undefined;

  for (const src of regular) {
    const check = validateConnectionDetailed(
      {
        source: src.id,
        target: args.targetNodeId,
        sourceHandle: 'out',
        targetHandle: 'in',
      },
      args.allNodes as any,
      workingEdges,
    );
    if (!check.valid) {
      if (!firstRejectReason && check.reasonCode) {
        firstRejectReason = check.reasonCode;
      }
      continue;
    }

    const draft: CanvasEdgeDraft = {
      source: src.id,
      sourceHandle: 'out',
      target: args.targetNodeId,
      targetHandle: 'in',
    };
    addEdges.push(draft);
    workingEdges.push({
      id: `multi_${src.id}_${args.targetNodeId}`,
      source: src.id,
      target: args.targetNodeId,
      sourceHandle: 'out',
      targetHandle: 'in',
    } as Edge);
  }

  const connectedCount = addEdges.length;
  const skippedCount = regular.length - connectedCount;
  const compatibility: MultiSelectDropCompatibility =
    connectedCount === 0
      ? 'invalid'
      : connectedCount === regular.length
        ? 'valid'
        : 'partial';

  return {
    compatibility,
    addEdges,
    connectedCount,
    skippedCount,
    ...(firstRejectReason ? { reasonCode: firstRejectReason } : {}),
  };
}

/**
 * 在拖拽过程中根据当前画布流坐标命中检测可接入或拦截反馈的候选目标节点。
 */
export function resolveMultiSelectDropTarget(args: {
  cursorFlowPos: { x: number; y: number };
  selectedNodes: readonly CanvasNode[];
  allNodes: readonly CanvasNode[];
  allEdges: readonly Edge[];
  hiddenNodeIds?: ReadonlySet<string>;
  cardPadding?: number;
  handleSnapRadius?: number;
}): MultiSelectDropTargetHit | null {
  const px = args.cursorFlowPos?.x;
  const py = args.cursorFlowPos?.y;
  if (!Number.isFinite(px) || !Number.isFinite(py)) return null;

  const cardPadding =
    typeof args.cardPadding === 'number' && Number.isFinite(args.cardPadding) && args.cardPadding >= 0
      ? args.cardPadding
      : DEFAULT_DROP_CARD_PADDING;
  const handleSnapRadius =
    typeof args.handleSnapRadius === 'number'
    && Number.isFinite(args.handleSnapRadius)
    && args.handleSnapRadius >= 0
      ? args.handleSnapRadius
      : DEFAULT_HANDLE_SNAP_RADIUS;

  const selectedIds = new Set(args.selectedNodes.map((n) => n.id));
  const byId = buildNodeLookup(args.selectedNodes, args.allNodes);

  let winner: {
    node: CanvasNode;
    snapPoint: { x: number; y: number };
    insideCard: boolean;
    handleDist: number;
  } | null = null;

  for (const node of args.allNodes) {
    if (!node || selectedIds.has(node.id)) continue;
    if (node.hidden || args.hiddenNodeIds?.has(node.id)) continue;
    if (node.type === 'group' || node.type === 'comfy-page') continue;

    const abs = resolveAbsoluteNodePosition(node, byId);
    const dims = resolveNodeDimensions(node as unknown as NodeSpatialInfo);
    const snapPoint = {
      x: abs.x,
      y: abs.y + dims.height / 2,
    };

    const insideCard =
      px >= abs.x - cardPadding
      && px <= abs.x + dims.width + cardPadding
      && py >= abs.y - cardPadding
      && py <= abs.y + dims.height + cardPadding;
    const handleDist = Math.hypot(px - snapPoint.x, py - snapPoint.y);

    if (!insideCard && handleDist > handleSnapRadius) continue;

    if (!winner) {
      winner = { node, snapPoint, insideCard, handleDist };
      continue;
    }

    if (insideCard !== winner.insideCard) {
      if (insideCard) {
        winner = { node, snapPoint, insideCard, handleDist };
      }
      continue;
    }

    if (handleDist < winner.handleDist - 0.5) {
      winner = { node, snapPoint, insideCard, handleDist };
      continue;
    }

    if (Math.abs(handleDist - winner.handleDist) <= 0.5 && node.id.localeCompare(winner.node.id) < 0) {
      winner = { node, snapPoint, insideCard, handleDist };
    }
  }

  if (!winner) return null;

  const batchPlan = planMultiSelectBatchConnectToTarget({
    selectedNodes: args.selectedNodes,
    targetNodeId: winner.node.id,
    allNodes: args.allNodes,
    allEdges: args.allEdges,
  });

  return {
    nodeId: winner.node.id,
    snapPoint: winner.snapPoint,
    ...batchPlan,
  };
}

/**
 * 空白画布松手后选择新建节点类型时，将新节点左侧输入句柄垂直居中对齐至释放点。
 */
export function resolveMultiSelectDropSpawnPosition(args: {
  dropFlowPos: { x: number; y: number };
  targetKind: MultiSelectFanInTargetKind;
}): { x: number; y: number } {
  const targetDims = resolveSpawnNodeDimensions(args.targetKind);
  return {
    x: Math.round(finiteCoord(args.dropFlowPos?.x)),
    y: Math.round(finiteCoord(args.dropFlowPos?.y) - targetDims.height / 2),
  };
}
