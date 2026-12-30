/**
 * Pure downstream node planner for cloud lip-sync (`digital_human`) shortcuts.
 *
 * Creates an unsubmitted `video-generation` node (`status: 'empty'`,
 * `executionStatus: 'idle'`, `prompt: ''`, `autoOperationId: null`) with
 * explicit pinned `slotBindings` matching the model's declared input slots.
 * Never auto-submits or bills on creation.
 */

import type { CapabilityCatalog } from '../../../shared/api.ts';
import type { SlotBindings } from '../../../shared/graph/feedSlot/types.ts';
import { managedVideoLinePricingFingerprint } from '../../../shared/validation/managedVideoExecution.ts';
import type { ResolvedCloudVideoModel } from '../../../shared/videoTools/cloudVideoToolCatalog.ts';
import { resolveLipSyncInputSlots } from '../../../shared/videoTools/lipSyncContract.ts';
import { withAbsolutePositions } from './planMultiSelectDragConnect.ts';
import {
  VIDEO_DOWNSTREAM_NODE_WIDTH,
  buildDerivedGroupPatch,
  estimateDownstreamHeight,
  findNextDownstreamSlot,
  sanitizeVideoToolLabel,
  type DownstreamCreatedNode,
  type DownstreamEdge,
  type DownstreamGraphNode,
  type DownstreamNodePatch,
} from './videoToolDownstreamPlanner.ts';

export const LIP_SYNC_ORIGIN = 'video_lip_sync';

export interface LipSyncSourceRef {
  nodeId: string;
  position?: { x: number; y: number };
  width?: number;
  parentId?: string;
}

export interface PlanLipSyncDownstreamInput {
  imageSource?: LipSyncSourceRef;
  audioSource?: LipSyncSourceRef;
  label: string;
  model?: ResolvedCloudVideoModel | null;
  catalog?: CapabilityCatalog | null;
  validatedParams: Readonly<Record<string, string | number>>;
  currentNodes: readonly DownstreamGraphNode[];
  createNodeId?: () => string;
  createEdgeId?: (kind: 'image' | 'audio') => string;
}

export interface LipSyncDownstreamPlan {
  targetNodeId: string;
  addNodes: DownstreamCreatedNode[];
  addEdges: DownstreamEdge[];
  nodePatches: DownstreamNodePatch[];
}

function buildCanonicalLipSyncRouting(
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

export function planLipSyncDownstreamNode(
  input: PlanLipSyncDownstreamInput,
): LipSyncDownstreamPlan | null {
  const providedSources: Array<{ kind: 'image' | 'audio'; ref: LipSyncSourceRef }> = [];
  if (input.imageSource) providedSources.push({ kind: 'image', ref: input.imageSource });
  if (input.audioSource) providedSources.push({ kind: 'audio', ref: input.audioSource });
  if (providedSources.length === 0) return null;

  const targetNodeId =
    input.createNodeId?.() ?? `node_lip_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const nodeLabel = sanitizeVideoToolLabel(input.label) || '对口型';
  const slotHeight = estimateDownstreamHeight(VIDEO_DOWNSTREAM_NODE_WIDTH, 16, 9, 240);

  // Only inherit a parent group when every provided source lives in the same group.
  const parentIds = providedSources.map((s) => s.ref.parentId || undefined);
  const commonParentGroupId =
    parentIds.every((pid) => pid && pid === parentIds[0]) ? parentIds[0] : undefined;

  let anchorPos: { x: number; y: number };
  let anchorWidth = VIDEO_DOWNSTREAM_NODE_WIDTH;
  if (commonParentGroupId) {
    const primary = providedSources[0]!.ref;
    anchorPos = {
      x: Math.max(...providedSources.map((s) => s.ref.position?.x ?? 0)),
      y: Math.round(
        providedSources.reduce((acc, s) => acc + (s.ref.position?.y ?? 0), 0) / providedSources.length,
      ),
    };
    anchorWidth = primary.width && primary.width > 0 ? primary.width : VIDEO_DOWNSTREAM_NODE_WIDTH;
  } else {
    const absNodes = withAbsolutePositions(
      providedSources.map((s) => ({
        id: s.ref.nodeId,
        type: 'material',
        parentId: s.ref.parentId,
        position: s.ref.position ?? { x: 0, y: 0 },
        data: {},
      })) as unknown as Parameters<typeof withAbsolutePositions>[0],
      input.currentNodes as unknown as Parameters<typeof withAbsolutePositions>[1],
    );
    anchorPos = {
      x: Math.max(...absNodes.map((n) => n.position?.x ?? 0)),
      y: Math.round(absNodes.reduce((acc, n) => acc + (n.position?.y ?? 0), 0) / absNodes.length),
    };
    const rightmost = providedSources.reduce((best, cur) =>
      ((cur.ref.width ?? 0) > (best.ref.width ?? 0) ? cur : best), providedSources[0]!);
    anchorWidth = rightmost.ref.width && rightmost.ref.width > 0 ? rightmost.ref.width : VIDEO_DOWNSTREAM_NODE_WIDTH;
  }

  const position = findNextDownstreamSlot({
    sourceNodeId: providedSources[0]!.ref.nodeId,
    sourcePosition: anchorPos,
    sourceNodeWidth: anchorWidth,
    parentGroupId: commonParentGroupId,
    slotHeight,
    currentNodes: input.currentNodes,
  });

  const slots = resolveLipSyncInputSlots(input.model);
  const addEdges: DownstreamEdge[] = [];
  const slotBindings: SlotBindings = {};
  let ordinal = 0;

  if (input.imageSource) {
    const edgeId = input.createEdgeId?.('image') ?? `edge_${input.imageSource.nodeId}_${targetNodeId}_img`;
    addEdges.push({
      id: edgeId,
      source: input.imageSource.nodeId,
      target: targetNodeId,
      sourceHandle: 'out',
      targetHandle: 'in',
    });
    slotBindings[slots.imageSlot.slot] = [
      {
        edgeId,
        sourceNodeId: input.imageSource.nodeId,
        use: 'active',
        role: slots.imageSlot.role,
        pinned: true,
        ordinal,
      },
    ];
    ordinal += 1;
  }

  if (input.audioSource) {
    const edgeId = input.createEdgeId?.('audio') ?? `edge_${input.audioSource.nodeId}_${targetNodeId}_aud`;
    addEdges.push({
      id: edgeId,
      source: input.audioSource.nodeId,
      target: targetNodeId,
      sourceHandle: 'out',
      targetHandle: 'in',
    });
    slotBindings[slots.audioSlot.slot] = [
      {
        edgeId,
        sourceNodeId: input.audioSource.nodeId,
        use: 'active',
        role: slots.audioSlot.role,
        pinned: true,
        ordinal,
      },
    ];
  }

  const routing = input.model ? buildCanonicalLipSyncRouting(input.model, input.catalog) : undefined;
  const params: Record<string, unknown> = {
    ...input.validatedParams,
    operation: 'digital_human',
    ...(input.model ? { model: input.model.modelId } : {}),
    ...(routing ? { routing } : {}),
  };

  const newNode: DownstreamCreatedNode = {
    id: targetNodeId,
    type: 'material',
    position,
    selected: true,
    ...(commonParentGroupId ? { parentId: commonParentGroupId, extent: 'parent' as const } : {}),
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
      slotBindings,
      autoOperationId: null,
      origin: LIP_SYNC_ORIGIN,
      ...(input.imageSource ? { sourceImageNodeId: input.imageSource.nodeId } : {}),
      ...(input.audioSource ? { sourceAudioNodeId: input.audioSource.nodeId } : {}),
      nodeWidth: VIDEO_DOWNSTREAM_NODE_WIDTH,
      params,
    },
  };

  const parentPatch = buildDerivedGroupPatch(input.currentNodes, commonParentGroupId, [newNode]);

  return {
    targetNodeId,
    addNodes: [newNode],
    addEdges,
    nodePatches: parentPatch ? [parentPatch] : [],
  };
}
