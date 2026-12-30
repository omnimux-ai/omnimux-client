/**
 * Pure downstream table-node planner for the video node `逐帧拉片` tool.
 */

import type { VideoBreakdownDimension } from '../../../shared/videoTools/breakdownContract.ts';
import {
  buildDerivedGroupPatch,
  buildLineageEdge,
  findNextDownstreamSlot,
  sanitizeVideoToolLabel,
  type DownstreamCreatedNode,
  type DownstreamEdge,
  type DownstreamGraphNode,
  type DownstreamNodePatch,
} from './videoToolDownstreamPlanner.ts';

export const VIDEO_FRAME_BREAKDOWN_ORIGIN = 'video_frame_breakdown';
const BREAKDOWN_SLOT_HEIGHT = 280;

export interface PlanVideoBreakdownProvisioningInput {
  videoNodeId: string;
  videoPosition: { x: number; y: number };
  videoNodeWidth: number;
  parentGroupId?: string;
  label?: string;
  runningMessage?: string;
  sourceVideoPath?: string;
  dimensions: readonly VideoBreakdownDimension[];
  existingNodeId?: string;
  currentNodes: readonly DownstreamGraphNode[];
  currentEdges: readonly DownstreamEdge[];
  createNodeId?: () => string;
  isNodeActive?: (nodeId: string) => boolean;
}

export interface BreakdownCreatedTableNode {
  id: string;
  type: 'table';
  position: { x: number; y: number };
  selected: boolean;
  parentId?: string;
  extent?: 'parent';
  data: Record<string, unknown>;
}

export interface VideoBreakdownProvisionPlan {
  mode: 'create' | 'update' | 'noop';
  targetNodeId: string;
  addNodes: BreakdownCreatedTableNode[];
  addEdges: DownstreamEdge[];
  nodePatches: DownstreamNodePatch[];
}

export interface BreakdownTableOutputData {
  tableId: string;
  tablePath: string;
  title?: string;
  rowCount: number;
  columnCount: number;
  previewRows?: string[];
  dimensions?: readonly VideoBreakdownDimension[];
}

export interface PlanVideoBreakdownSettlementInput {
  targetNodeId: string;
  label?: string;
  tableResult?: BreakdownTableOutputData;
  error?: string;
}

export interface VideoBreakdownSettlementPlan {
  targetNodeId: string;
  nodePatches: DownstreamNodePatch[];
}

export function buildBreakdownNodeLabel(videoLabel: string | undefined, suffix: string): string {
  const base = sanitizeVideoToolLabel(videoLabel, 80);
  return base ? `${base} ${suffix}` : suffix;
}

function hasDrawableEdge(edges: readonly DownstreamEdge[], source: string, target: string): boolean {
  return edges.some((edge) => edge.source === source && edge.target === target);
}

export interface PlanVideoBreakdownDraftInput {
  videoNodeId: string;
  videoPosition: { x: number; y: number };
  videoNodeWidth: number;
  parentGroupId?: string;
  label?: string;
  sourceVideoPath?: string;
  dimensions: readonly VideoBreakdownDimension[];
  currentNodes: readonly DownstreamGraphNode[];
  createNodeId?: () => string;
}

/**
 * 新建下游「逐帧拉片」待拉片表格草稿节点（Paradigm A）。
 * 节点创建时为 empty + idle，由 TableNode 卡内 VideoBreakdownDraftCard 选择维度并触发执行。
 */
export function planVideoBreakdownDraft(
  input: PlanVideoBreakdownDraftInput,
): VideoBreakdownProvisionPlan {
  const nodeLabel = sanitizeVideoToolLabel(input.label) || '逐帧拉片';
  const newNodeId =
    input.createNodeId?.() ?? `tbl_brk_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const position = findNextDownstreamSlot({
    sourceNodeId: input.videoNodeId,
    sourcePosition: input.videoPosition,
    sourceNodeWidth: input.videoNodeWidth,
    parentGroupId: input.parentGroupId,
    slotHeight: BREAKDOWN_SLOT_HEIGHT,
    currentNodes: input.currentNodes,
  });

  const newNode: BreakdownCreatedTableNode = {
    id: newNodeId,
    type: 'table',
    position,
    selected: true,
    ...(input.parentGroupId ? { parentId: input.parentGroupId, extent: 'parent' as const } : {}),
    data: {
      label: nodeLabel,
      title: nodeLabel,
      materialType: 'table',
      status: 'empty',
      executionStatus: 'idle',
      tableId: '',
      tablePath: '',
      columnCount: 0,
      rowCount: 0,
      previewRows: [],
      origin: VIDEO_FRAME_BREAKDOWN_ORIGIN,
      sourceVideoNodeId: input.videoNodeId,
      breakdownDimensions: [...input.dimensions],
      ...(input.sourceVideoPath ? { sourceVideoPath: input.sourceVideoPath } : {}),
    },
  };

  const parentPatch = buildDerivedGroupPatch(input.currentNodes, input.parentGroupId, [newNode as unknown as DownstreamCreatedNode]);
  return {
    mode: 'create',
    targetNodeId: newNodeId,
    addNodes: [newNode],
    addEdges: [buildLineageEdge(input.videoNodeId, newNodeId)],
    nodePatches: parentPatch ? [parentPatch] : [],
  };
}

export function planVideoBreakdownProvisioning(
  input: PlanVideoBreakdownProvisioningInput,
): VideoBreakdownProvisionPlan {
  const nodeLabel = sanitizeVideoToolLabel(input.label) || '逐帧拉片';
  const runningMessage = input.runningMessage || undefined;
  const dims = [...input.dimensions];

  if (input.existingNodeId) {
    const existingNode = input.currentNodes.find((node) => node.id === input.existingNodeId && node.type === 'table');
    if (existingNode) {
      const stillActive = input.isNodeActive ? input.isNodeActive(existingNode.id) : true;
      if (
        (existingNode.data?.executionStatus === 'running' || existingNode.data?.status === 'generating')
        && stillActive
      ) {
        return { mode: 'noop', targetNodeId: existingNode.id, addNodes: [], addEdges: [], nodePatches: [] };
      }
      const sourceExists = Boolean(input.videoNodeId)
        && input.videoNodeId !== existingNode.id
        && input.currentNodes.some((node) => node.id === input.videoNodeId && node.type !== 'table');
      const safeSourceVideoNodeId =
        input.videoNodeId && input.videoNodeId !== existingNode.id
          ? input.videoNodeId
          : undefined;
      return {
        mode: 'update',
        targetNodeId: existingNode.id,
        addNodes: [],
        addEdges:
          sourceExists && !hasDrawableEdge(input.currentEdges, input.videoNodeId, existingNode.id)
            ? [buildLineageEdge(input.videoNodeId, existingNode.id)]
            : [],
        nodePatches: [
          {
            nodeId: existingNode.id,
            data: {
              label: nodeLabel,
              title: nodeLabel,
              materialType: 'table',
              status: 'generating',
              executionStatus: 'running',
              executionError: undefined,
              executionProgress: undefined,
              executionProgressMessage: runningMessage,
              origin: VIDEO_FRAME_BREAKDOWN_ORIGIN,
              ...(safeSourceVideoNodeId ? { sourceVideoNodeId: safeSourceVideoNodeId } : {}),
              breakdownDimensions: dims,
              ...(input.sourceVideoPath ? { sourceVideoPath: input.sourceVideoPath } : {}),
            },
          },
        ],
      };
    }
  }

  const newNodeId =
    input.createNodeId?.() ?? `tbl_brk_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const position = findNextDownstreamSlot({
    sourceNodeId: input.videoNodeId,
    sourcePosition: input.videoPosition,
    sourceNodeWidth: input.videoNodeWidth,
    parentGroupId: input.parentGroupId,
    slotHeight: BREAKDOWN_SLOT_HEIGHT,
    currentNodes: input.currentNodes,
  });

  const newNode: BreakdownCreatedTableNode = {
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
      origin: VIDEO_FRAME_BREAKDOWN_ORIGIN,
      sourceVideoNodeId: input.videoNodeId,
      breakdownDimensions: dims,
      ...(input.sourceVideoPath ? { sourceVideoPath: input.sourceVideoPath } : {}),
    },
  };

  const parentPatch = buildDerivedGroupPatch(input.currentNodes, input.parentGroupId, [newNode as unknown as DownstreamCreatedNode]);
  return {
    mode: 'create',
    targetNodeId: newNodeId,
    addNodes: [newNode],
    addEdges: [buildLineageEdge(input.videoNodeId, newNodeId)],
    nodePatches: parentPatch ? [parentPatch] : [],
  };
}

export function planVideoBreakdownSettlement(
  input: PlanVideoBreakdownSettlementInput,
): VideoBreakdownSettlementPlan {
  const result = input.tableResult;
  if (input.error || !result?.tableId || !result.tablePath) {
    return {
      targetNodeId: input.targetNodeId,
      nodePatches: [
        {
          nodeId: input.targetNodeId,
          data: {
            status: 'failed',
            executionStatus: 'error',
            executionError: input.error || '逐帧拉片失败',
            executionProgress: undefined,
            executionProgressMessage: undefined,
          },
        },
      ],
    };
  }

  const label = result.title || input.label || '逐帧拉片';
  return {
    targetNodeId: input.targetNodeId,
    nodePatches: [
      {
        nodeId: input.targetNodeId,
        data: {
          label,
          title: label,
          tableId: result.tableId,
          tablePath: result.tablePath,
          rowCount: result.rowCount,
          columnCount: result.columnCount,
          previewRows: result.previewRows ?? [],
          ...(result.dimensions ? { breakdownDimensions: [...result.dimensions] } : {}),
          status: 'ready',
          executionStatus: 'completed',
          executionError: undefined,
          executionProgress: undefined,
          executionProgressMessage: undefined,
        },
      },
    ],
  };
}
