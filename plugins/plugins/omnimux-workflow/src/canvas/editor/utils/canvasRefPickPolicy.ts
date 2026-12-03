/**
 * 画布点选参考模式纯策略（无 React 依赖）。
 * 复用 validateCanvasConnectionStructure、isNodeConnectionValid 与 resourcePickerPolicy 单一真源，
 * 对候选节点分类并规划单步可撤销接线 mutation。
 */

import type { Edge } from '@xyflow/react';
import type { MaterialType } from '../../../shared/canvasTypes.ts';
import type { CapabilityCatalog } from '../../../shared/api.ts';
import type {
  CanvasInputMutation,
  CanvasNode,
} from '../../../shared/graph/canvasInputMutationGateway.ts';
import { planCanvasInputMutation } from '../../../shared/graph/canvasInputMutationGateway.ts';
import { validateCanvasConnectionStructure } from '../../../shared/graph/canvasConnectionStructure.ts';
import { isNodeConnectionValid } from '../../../shared/graph/connectionConfig.ts';

const ALL_MATERIAL_TYPES: readonly MaterialType[] = ['image', 'video', 'audio', 'text', 'document'];

function probeSourceNode(materialType: MaterialType): CanvasNode {
  return {
    id: `__ref_pick_probe_${materialType}`,
    type: 'material',
    position: { x: 0, y: 0 },
    data: {
      materialType,
      nodeKind: 'import',
      status: 'ready',
      mediaUrl: materialType === 'image' || materialType === 'video' || materialType === 'audio'
        ? `https://example.com/probe.${materialType === 'image' ? 'png' : materialType === 'video' ? 'mp4' : 'mp3'}`
        : undefined,
      content: materialType === 'text' ? 'probe text' : undefined,
      relativePath: materialType === 'document' ? 'probe.json' : undefined,
    },
  };
}

/**
 * 推导目标节点结构上允许作为上游连线的素材类型清单（委托 isNodeConnectionValid 单一真源）。
 */
export function resolveAllowedRefTypes(
  targetNode: CanvasNode | undefined,
  explicitTypes?: readonly MaterialType[],
): MaterialType[] {
  if (!targetNode) return [];
  const structurallyAllowed = ALL_MATERIAL_TYPES.filter((materialType) =>
    isNodeConnectionValid(probeSourceNode(materialType), targetNode),
  );
  if (!explicitTypes || explicitTypes.length === 0) {
    return structurallyAllowed;
  }
  const allowedSet = new Set(explicitTypes);
  return structurallyAllowed.filter((type) => allowedSet.has(type));
}

export interface CanvasRefPickClassification {
  eligibleIds: Set<string>;
  connectedIds: Set<string>;
  ineligibleIds: Set<string>;
}

function readCandidateSourceType(node: CanvasNode): MaterialType | null {
  if (node.type === 'video_composition') return 'video';
  if (node.type !== 'material') return null;
  const raw = node.data?.materialType;
  if (raw === 'text' || raw === 'image' || raw === 'video' || raw === 'audio' || raw === 'document') {
    return raw;
  }
  return null;
}

/**
 * 将当前画布节点分类为「可点选」、「已连接」与「不可选（淡化）」。
 * 与连线结构契约 validateCanvasConnectionStructure 保持一致（防御自环、重复边、环路及类型冲突）。
 */
export function classifyCanvasRefPickCandidates(params: {
  targetNodeId: string;
  nodes: CanvasNode[];
  edges: Edge[];
  allowedTypes: readonly MaterialType[];
}): CanvasRefPickClassification {
  const { targetNodeId, nodes, edges, allowedTypes } = params;
  const eligibleIds = new Set<string>();
  const connectedIds = new Set<string>();
  const ineligibleIds = new Set<string>();
  const allowedSet = new Set(allowedTypes);

  for (const node of nodes) {
    if (node.id === targetNodeId) continue;
    const isConnected = edges.some((edge) => edge.source === node.id && edge.target === targetNodeId);
    if (isConnected) {
      connectedIds.add(node.id);
      continue;
    }

    const srcType = readCandidateSourceType(node);
    if (!srcType || !allowedSet.has(srcType)) {
      ineligibleIds.add(node.id);
      continue;
    }

    const structure = validateCanvasConnectionStructure(
      { source: node.id, target: targetNodeId },
      nodes,
      edges,
    );
    if (structure.valid) {
      eligibleIds.add(node.id);
    } else {
      ineligibleIds.add(node.id);
    }
  }

  return { eligibleIds, connectedIds, ineligibleIds };
}

export interface CanvasRefPickCommitPlan {
  status: 'allowed' | 'rejected';
  reasonCode?: string;
  mutation?: CanvasInputMutation;
}

/**
 * 规划单次画布点选连线 mutation，按网关规则（含 Feed-Slot 兼容性）预检放行。
 */
export function planCanvasRefPickCommit(params: {
  targetNodeId: string;
  sourceNodeId: string;
  nodes: CanvasNode[];
  edges: Edge[];
  catalog?: CapabilityCatalog | null;
  targetSlot?: string;
}): CanvasRefPickCommitPlan {
  const { targetNodeId, sourceNodeId, nodes, edges, catalog } = params;
  const targetNode = nodes.find((n) => n.id === targetNodeId);
  const sourceNode = nodes.find((n) => n.id === sourceNodeId);
  if (!targetNode || !sourceNode) {
    return { status: 'rejected', reasonCode: 'missing_node' };
  }

  const structure = validateCanvasConnectionStructure(
    { source: sourceNodeId, target: targetNodeId },
    nodes,
    edges,
  );
  if (!structure.valid) {
    return { status: 'rejected', reasonCode: structure.reasonCode ?? 'type_contract' };
  }

  const mutation: CanvasInputMutation = {
    addEdges: [{ source: sourceNodeId, target: targetNodeId }],
  };

  const planned = planCanvasInputMutation({ nodes, edges }, mutation, { catalog: catalog ?? null });
  if (planned.status !== 'allowed') {
    return { status: 'rejected', reasonCode: planned.reasonCode ?? 'type_contract' };
  }

  return { status: 'allowed', mutation };
}
