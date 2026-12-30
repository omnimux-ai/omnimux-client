/**
 * Pure downstream node planner for the image node `智能抠图` (`remove_background`) tool.
 *
 * Creates an unsubmitted image generation node (`status: 'empty'`,
 * `executionStatus: 'idle'`, `inputBindingVersion: 1`, `slotBindings: {}`,
 * `autoOperationId: null`, `params.background: 'transparent'`) connected from
 * the source image node. Never auto-submits or bills on creation.
 */

import {
  buildImageCutoutPrompt,
  type ResolvedImageCutoutModel,
} from './imageCutoutContract.ts';
import {
  IMAGE_TOOL_DEFAULT_WIDTH,
  createImageProvenanceEdge,
  estimateImageNodeHeight,
  findNextDownstreamSlot,
} from './derivedNodeLayout.ts';
import type { ImageToolGraphEdge, ImageToolGraphNode } from './types.ts';

export const IMAGE_CUTOUT_ORIGIN = 'image_remove_background';

const CONTROL_CHAR_RE = /[\x00-\x1f\x7f-\x9f\u2028\u2029]+/g;

function sanitizeLabel(raw?: string): string {
  if (typeof raw !== 'string') return '';
  const cleaned = raw.replace(CONTROL_CHAR_RE, ' ').replace(/\s+/g, ' ').trim();
  return cleaned ? cleaned.slice(0, 200).trimEnd() : '';
}

export interface PlanImageCutoutInput {
  sourceImageNodeId: string;
  sourcePosition: { x: number; y: number };
  sourceNodeWidth: number;
  parentGroupId?: string;
  label: string;
  model?: ResolvedImageCutoutModel | null;
  validatedParams: Readonly<Record<string, string>>;
  subjectHint?: string;
  aspectWidth?: number;
  aspectHeight?: number;
  currentNodes: readonly ImageToolGraphNode[];
  createNodeId?: () => string;
}

export interface ImageCutoutPlan {
  targetNodeId: string;
  addNodes: ImageToolGraphNode[];
  addEdges: ImageToolGraphEdge[];
}

export function planImageCutoutNode(input: PlanImageCutoutInput): ImageCutoutPlan {
  const targetNodeId =
    input.createNodeId?.() ?? `node_icut_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const nodeLabel = sanitizeLabel(input.label) || '智能抠图';
  const nodeWidth = IMAGE_TOOL_DEFAULT_WIDTH;
  const nodeHeight = estimateImageNodeHeight(nodeWidth, input.aspectWidth, input.aspectHeight);
  const position = findNextDownstreamSlot({
    sourceNodeId: input.sourceImageNodeId,
    sourcePosition: input.sourcePosition,
    sourceNodeWidth: input.sourceNodeWidth,
    parentGroupId: input.parentGroupId,
    estimatedHeight: nodeHeight,
    nodeWidth,
    currentNodes: input.currentNodes,
  });

  const params: Record<string, unknown> = {
    ...input.validatedParams,
    background: 'transparent',
    ...(input.model
      ? {
        model: input.model.modelId,
        operation: input.model.operationId,
      }
      : {}),
    ...(input.model?.routing ? { routing: input.model.routing } : {}),
  };

  const newNode: ImageToolGraphNode = {
    id: targetNodeId,
    type: 'material',
    position,
    selected: true,
    ...(input.parentGroupId ? { parentId: input.parentGroupId, extent: 'parent' as const } : {}),
    data: {
      label: nodeLabel,
      materialType: 'image',
      nodeKind: 'generate',
      tool: 'image-to-image',
      selectedTool: 'image-to-image',
      prompt: buildImageCutoutPrompt(input.subjectHint),
      cutoutSubjectHint: typeof input.subjectHint === 'string' ? input.subjectHint : '',
      status: 'empty',
      executionStatus: 'idle',
      inputBindingVersion: 1,
      slotBindings: {},
      autoOperationId: null,
      origin: IMAGE_CUTOUT_ORIGIN,
      sourceImageNodeId: input.sourceImageNodeId,
      nodeWidth,
      nodeHeight,
      params,
    },
  };

  return {
    targetNodeId,
    addNodes: [newNode],
    addEdges: [createImageProvenanceEdge(input.sourceImageNodeId, targetNodeId)],
  };
}
