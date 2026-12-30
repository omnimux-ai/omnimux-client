/**
 * Pure downstream node planner for the video node `高清放大` (`hd-upscale`) tool.
 *
 * Creates an unsubmitted `video-generation` node (`status: 'empty'`,
 * `executionStatus: 'idle'`, `inputBindingVersion: 1`, `slotBindings: {}`,
 * `autoOperationId: null`, `prompt: ''`) wired from the source video node.
 */

import type { CapabilityCatalog } from '../../../shared/api.ts';
import { managedVideoLinePricingFingerprint } from '../../../shared/validation/managedVideoExecution.ts';
import type { ResolvedCloudVideoModel } from '../../../shared/videoTools/cloudVideoToolCatalog.ts';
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

export const VIDEO_HD_UPSCALE_ORIGIN = 'video_hd_upscale';

export function buildCanonicalUpscaleRouting(
  model: ResolvedCloudVideoModel,
  catalog?: CapabilityCatalog | null,
): Record<string, unknown> | undefined {
  const rawGroupId = typeof model.routing?.groupId === 'string' ? model.routing.groupId.trim() : '';
  if (!rawGroupId || rawGroupId === 'auto') return undefined;
  const routing: Record<string, unknown> = {
    strategy: 'auto',
    channelGroupId: rawGroupId,
    allowedGroups: [rawGroupId],
    sourceType: 'official',
  };
  const catalogModel = Array.isArray(catalog?.models)
    ? catalog.models.find((row) => row.id === model.modelId || row.aliases?.includes(model.modelId))
    : undefined;
  if (catalogModel && catalogModel.effectiveVideoVersion !== undefined) {
    const group = (catalogModel.channelGroups ?? []).find((item) => item.id === rawGroupId);
    if (group) {
      routing.videoLineQuote = managedVideoLinePricingFingerprint(group);
    }
  }
  return routing;
}

export interface PlanVideoUpscaleInput {
  sourceVideoNodeId: string;
  sourcePosition: { x: number; y: number };
  sourceNodeWidth: number;
  parentGroupId?: string;
  label: string;
  model: ResolvedCloudVideoModel;
  catalog?: CapabilityCatalog | null;
  validatedParams: Readonly<Record<string, string | number>>;
  aspectWidth?: number;
  aspectHeight?: number;
  currentNodes: readonly DownstreamGraphNode[];
  createNodeId?: () => string;
}

export interface VideoUpscalePlan {
  targetNodeId: string;
  addNodes: DownstreamCreatedNode[];
  addEdges: DownstreamEdge[];
  nodePatches: DownstreamNodePatch[];
}

export function planVideoUpscaleNode(input: PlanVideoUpscaleInput): VideoUpscalePlan {
  const targetNodeId =
    input.createNodeId?.() ?? `node_vup_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const nodeLabel = sanitizeVideoToolLabel(input.label) || '高清放大';
  const slotHeight = estimateDownstreamHeight(
    VIDEO_DOWNSTREAM_NODE_WIDTH,
    input.aspectWidth,
    input.aspectHeight,
    240,
  );
  const position = findNextDownstreamSlot({
    sourceNodeId: input.sourceVideoNodeId,
    sourcePosition: input.sourcePosition,
    sourceNodeWidth: input.sourceNodeWidth,
    parentGroupId: input.parentGroupId,
    slotHeight,
    currentNodes: input.currentNodes,
  });

  const canonicalRouting = buildCanonicalUpscaleRouting(input.model, input.catalog);
  const params: Record<string, unknown> = {
    ...input.validatedParams,
    model: input.model.modelId,
    operation: 'video_upscale',
    ...(canonicalRouting ? { routing: canonicalRouting } : {}),
  };

  const newNode: DownstreamCreatedNode = {
    id: targetNodeId,
    type: 'material',
    position,
    selected: true,
    ...(input.parentGroupId ? { parentId: input.parentGroupId, extent: 'parent' as const } : {}),
    data: {
      label: nodeLabel,
      materialType: 'video',
      nodeKind: 'generate',
      tool: 'video-generation',
      selectedTool: 'video-generation',
      prompt: '',
      status: 'empty',
      executionStatus: 'idle',
      inputBindingVersion: 1,
      slotBindings: {},
      autoOperationId: null,
      origin: VIDEO_HD_UPSCALE_ORIGIN,
      sourceVideoNodeId: input.sourceVideoNodeId,
      nodeWidth: VIDEO_DOWNSTREAM_NODE_WIDTH,
      params,
    },
  };

  const addEdges: DownstreamEdge[] = [buildLineageEdge(input.sourceVideoNodeId, targetNodeId)];
  const parentPatch = buildDerivedGroupPatch(input.currentNodes, input.parentGroupId, [newNode]);

  return {
    targetNodeId,
    addNodes: [newNode],
    addEdges,
    nodePatches: parentPatch ? [parentPatch] : [],
  };
}
