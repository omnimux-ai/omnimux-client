/**
 * Pure downstream planner for `图层分离` (`layer_separation`) transparent
 * PNG layer cards. Places layers in a clean vertical column (grouped inside a
 * storyboard container when 2+ layers are created) while leaving the source
 * image node untouched.
 */

import {
  IMAGE_TOOL_DEFAULT_WIDTH,
  createImageProvenanceEdge,
  estimateImageNodeHeight,
  findNextDownstreamSlot,
} from './derivedNodeLayout.ts';
import { LAYER_SEPARATION_ORIGIN } from './layerSeparationContract.ts';
import type { ImageToolGraphEdge, ImageToolGraphNode } from './types.ts';

export interface LayerSeparationLayerSpec {
  index: number;
  label: string;
  ok: boolean;
  mediaUrl?: string;
  relativePath?: string;
  sha256?: string;
  assetId?: string;
  mimeType?: string;
  sizeBytes?: number;
  width?: number;
  height?: number;
  error?: string;
}

export interface PlanLayerSeparationDownstreamInput {
  sourceNodeId: string;
  sourcePosition: { x: number; y: number };
  sourceNodeWidth: number;
  parentGroupId?: string;
  groupTitle: string;
  workspaceId?: string;
  aspectWidth?: number;
  aspectHeight?: number;
  layers: readonly LayerSeparationLayerSpec[];
  currentNodes: readonly ImageToolGraphNode[];
  defaultLayerError?: string;
  createId?: (prefix: string, index?: number) => string;
}

export interface LayerSeparationDownstreamPlan {
  groupNodeId: string | null;
  addNodes: ImageToolGraphNode[];
  addEdges: ImageToolGraphEdge[];
  layerNodeIds: string[];
}

const LAYER_GAP_Y = 64;
const GROUP_PAD_X = 24;
const GROUP_PAD_TOP = 52;
const GROUP_PAD_BOTTOM = 24;

export function planLayerSeparationDownstream(
  input: PlanLayerSeparationDownstreamInput,
): LayerSeparationDownstreamPlan {
  if (input.layers.length === 0) {
    return { groupNodeId: null, addNodes: [], addEdges: [], layerNodeIds: [] };
  }
  const nodeWidth = IMAGE_TOOL_DEFAULT_WIDTH;
  const nodeHeight = estimateImageNodeHeight(nodeWidth, input.aspectWidth, input.aspectHeight);
  const count = input.layers.length;
  const totalHeight = count * nodeHeight + Math.max(0, count - 1) * LAYER_GAP_Y;
  const useGroup = !input.parentGroupId && count >= 2;
  const makeId = input.createId
    ?? ((prefix: string, idx?: number) => `${prefix}_${Date.now()}${idx !== undefined ? `_${idx}` : ''}_${Math.random().toString(36).slice(2, 6)}`);

  const anchorPos = findNextDownstreamSlot({
    sourceNodeId: input.sourceNodeId,
    sourcePosition: input.sourcePosition,
    sourceNodeWidth: input.sourceNodeWidth,
    parentGroupId: input.parentGroupId,
    estimatedHeight: useGroup ? totalHeight + GROUP_PAD_TOP + GROUP_PAD_BOTTOM : totalHeight,
    nodeWidth: useGroup ? nodeWidth + GROUP_PAD_X * 2 : nodeWidth,
    currentNodes: input.currentNodes,
  });

  const addNodes: ImageToolGraphNode[] = [];
  const addEdges: ImageToolGraphEdge[] = [];
  const layerNodeIds: string[] = [];
  const groupNodeId = useGroup ? makeId('group_layers') : null;
  const childNodes: ImageToolGraphNode[] = [];

  for (let i = 0; i < input.layers.length; i += 1) {
    const layer = input.layers[i]!;
    const layerNodeId = makeId('node_layer', layer.index);
    layerNodeIds.push(layerNodeId);
    const position = groupNodeId
      ? { x: GROUP_PAD_X, y: GROUP_PAD_TOP + i * (nodeHeight + LAYER_GAP_Y) }
      : { x: anchorPos.x, y: anchorPos.y + i * (nodeHeight + LAYER_GAP_Y) };

    const parentId = groupNodeId ?? input.parentGroupId;
    const isOk = Boolean(layer.ok && layer.mediaUrl);

    childNodes.push({
      id: layerNodeId,
      type: 'material',
      position,
      selected: !groupNodeId && i === 0,
      ...(parentId ? { parentId, extent: 'parent' as const } : {}),
      data: {
        label: layer.label,
        materialType: 'image',
        nodeKind: 'import',
        selectedTool: 'import',
        origin: LAYER_SEPARATION_ORIGIN,
        sourceImageNodeId: input.sourceNodeId,
        layerIndex: layer.index,
        layerCount: count,
        nodeWidth,
        nodeHeight,
        ...(input.workspaceId ? { __workspaceId: input.workspaceId } : {}),
        ...(isOk
          ? {
            status: 'ready',
            executionStatus: 'completed',
            mediaUrl: layer.mediaUrl,
            ...(layer.relativePath ? { relativePath: layer.relativePath } : {}),
            ...(layer.sha256 ? { sha256: layer.sha256 } : {}),
            ...(layer.assetId ? { assetId: layer.assetId } : {}),
            ...(layer.mimeType ? { mimeType: layer.mimeType } : {}),
            ...(layer.sizeBytes !== undefined ? { sizeBytes: layer.sizeBytes } : {}),
            ...(layer.width && layer.height ? { dimensions: { width: layer.width, height: layer.height } } : {}),
          }
          : {
            status: 'failed',
            executionStatus: 'error',
            executionError: layer.error || input.defaultLayerError || 'Layer extraction failed',
          }),
      },
    });
    addEdges.push(createImageProvenanceEdge(input.sourceNodeId, layerNodeId, `layer_${layer.index}`));
  }

  if (groupNodeId) {
    const groupW = nodeWidth + GROUP_PAD_X * 2;
    const groupH = totalHeight + GROUP_PAD_TOP + GROUP_PAD_BOTTOM;
    addNodes.push({
      id: groupNodeId,
      type: 'group',
      position: anchorPos,
      width: groupW,
      height: groupH,
      selected: true,
      style: { width: groupW, height: groupH, zIndex: 0 },
      data: {
        title: input.groupTitle,
        label: input.groupTitle,
        color: '',
        isCollapsed: false,
        expandedBounds: { width: groupW, height: groupH },
        minWidth: groupW,
        minHeight: groupH,
        padding: GROUP_PAD_X,
        nodeIds: [...layerNodeIds],
        origin: LAYER_SEPARATION_ORIGIN,
        sourceImageNodeId: input.sourceNodeId,
      },
    });
  }
  addNodes.push(...childNodes);

  return { groupNodeId, addNodes, addEdges, layerNodeIds };
}
