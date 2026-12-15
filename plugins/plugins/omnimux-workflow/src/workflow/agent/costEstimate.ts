/**
 * Subgraph pre-execution cost estimation for workflow_run dry_run & max_points gating.
 * Consumes only catalog pricing fields published by Hub; never invents prices.
 */

import type { CatalogChannelGroupDto, CapabilityCatalog } from '../../shared/api.ts';
import { readCanvasParams } from '../../shared/graph/canvasInputSources.ts';
import { resolveNodeKind } from '../../shared/graph/materialNode.ts';
import { materialTools } from '../../shared/specs/nodes/materialNodeSpec.ts';
import {
  findSelectedChannelGroup,
  isByokGroup,
  parseModelAndGroup,
  readChannelRouting,
} from '../../shared/validation/channelRouting.ts';
import { resolveEffectiveVideoGroup } from '../../shared/validation/lineConstraints.ts';

const MEDIA_GENERATE_NODE_TYPES = new Map<string, 'image' | 'video' | 'audio'>([
  ['imageGenerate', 'image'],
  ['videoGenerate', 'video'],
  ['audioGenerate', 'audio'],
]);
const MEDIA_KINDS = new Set(['image', 'video', 'audio']);
const POINTS_REFERENCE_SECONDS = 5;

export interface WorkflowNodeCostItem {
  nodeId: string;
  type: string;
  model: string | null;
  group: string | null;
  priceStatus: 'quoted' | 'unknown' | 'byok';
  pointsEstimate: number | null;
  pointsNote?: string;
}

export interface SubgraphCostEstimate {
  totalKnownPoints: number;
  unknownCostNodes: string[];
  items: WorkflowNodeCostItem[];
}

function resolveMediaKind(
  node: { type?: string; data?: Record<string, unknown> },
  data: Record<string, unknown>,
): 'image' | 'video' | 'audio' | null {
  const nodeType = String(node.type || '');
  const legacyKind = MEDIA_GENERATE_NODE_TYPES.get(nodeType);
  if (legacyKind) return legacyKind;
  if (nodeType !== 'material') return null;

  const materialType = typeof data.materialType === 'string' ? data.materialType : '';
  if (!MEDIA_KINDS.has(materialType)) return null;
  const outputCapabilityId = typeof data.outputCapabilityId === 'string' ? data.outputCapabilityId.trim() : '';
  if (outputCapabilityId && materialTools[outputCapabilityId]?.executorKey) return null;
  try {
    if (resolveNodeKind(data) !== 'generate') return null;
  } catch (err) {
    console.warn('[costEstimate] resolveNodeKind failed:', err instanceof Error ? err.message : String(err));
    return null;
  }
  return materialType as 'image' | 'video' | 'audio';
}

function scalePricingPoints(
  pricing: CatalogChannelGroupDto['pricing'] | undefined,
  mediaKind: 'image' | 'video' | 'audio',
  params: Record<string, unknown>,
  data: Record<string, unknown>,
): number | null {
  if (!pricing || typeof pricing.pointsEstimate !== 'number' || !Number.isFinite(pricing.pointsEstimate)) {
    return null;
  }
  let points = pricing.pointsEstimate;
  if (mediaKind === 'video' && pricing.billingMode === 'per_second') {
    const duration = Number(params.duration ?? data.duration);
    if (Number.isFinite(duration) && duration > 0) {
      points = Number(((pricing.pointsEstimate * duration) / POINTS_REFERENCE_SECONDS).toFixed(4));
    }
  } else if (mediaKind === 'image') {
    const count = Number(params.n ?? data.n);
    if (Number.isFinite(count) && count > 1) {
      points = Number((pricing.pointsEstimate * Math.floor(count)).toFixed(4));
    }
  }
  return Number(points.toFixed(4));
}

function resolveGroupPricing(
  catalog: CapabilityCatalog | null | undefined,
  requestedModel: string | null,
  modelId: string | null,
  routing: unknown,
  requestedGroups: string[],
  rawGroup: string | null,
  mediaKind: 'image' | 'video' | 'audio',
  params: Record<string, unknown>,
  data: Record<string, unknown>,
): { pricing?: CatalogChannelGroupDto['pricing']; groupId: string | null; scaledMaxPoints?: number | null; noteOverride?: string } {
  if (!catalog || !modelId) return { groupId: rawGroup };
  const model = (catalog.models || []).find((m) => m.id === modelId || m.aliases?.includes(modelId));
  if (!model) return { groupId: rawGroup };

  if (mediaKind === 'video') {
    const effectiveRouting = routing ?? (rawGroup ? { allowedGroups: [rawGroup] } : undefined);
    const resolved = resolveEffectiveVideoGroup(catalog, requestedModel || modelId, effectiveRouting);
    if (resolved?.group) {
      return {
        pricing: resolved.group.pricing,
        groupId: resolved.group.wireGroup || resolved.group.id || rawGroup,
      };
    }
  }

  const groups = Array.isArray(model.channelGroups) ? model.channelGroups : [];
  if (groups.length === 0) return { groupId: rawGroup };

  if (requestedGroups.length > 1 && !rawGroup) {
    const wanted = new Set(requestedGroups.map((g) => g.trim()).filter(Boolean));
    const matchedGroups = groups.filter(
      (g) => g.enabled !== false && (wanted.has(g.id) || (typeof g.wireGroup === 'string' && wanted.has(g.wireGroup))),
    );
    if (matchedGroups.length === 0) {
      return { groupId: null, scaledMaxPoints: null, noteOverride: 'allowed-groups-unmatched' };
    }
    let worstGroup: CatalogChannelGroupDto | null = null;
    let worstPoints = -1;
    for (const candidate of matchedGroups) {
      const scaled = scalePricingPoints(candidate.pricing, mediaKind, params, data);
      if (scaled === null) {
        return {
          pricing: candidate.pricing,
          groupId: candidate.wireGroup || candidate.id || null,
          scaledMaxPoints: null,
          noteOverride: 'multi-group-pool-has-unknown-pricing',
        };
      }
      if (scaled > worstPoints) {
        worstPoints = scaled;
        worstGroup = candidate;
      }
    }
    return {
      pricing: worstGroup?.pricing,
      groupId: worstGroup ? (worstGroup.wireGroup || worstGroup.id || null) : null,
      scaledMaxPoints: worstPoints >= 0 ? worstPoints : null,
    };
  }

  const selected = findSelectedChannelGroup(
    groups,
    routing ?? (rawGroup ? { allowedGroups: [rawGroup] } : undefined),
    rawGroup || undefined,
    true,
  );
  if (selected) {
    return {
      pricing: selected.pricing,
      groupId: selected.wireGroup || selected.id || rawGroup,
    };
  }
  const preferred = groups.find((g) => g.default && g.enabled !== false)
    ?? groups.find((g) => g.enabled !== false)
    ?? groups[0];
  return {
    pricing: preferred?.pricing,
    groupId: preferred ? (preferred.wireGroup || preferred.id || rawGroup) : rawGroup,
  };
}

function estimateSingleNodePoints(
  node: { id: string; type?: string; data?: Record<string, unknown> },
  catalog: CapabilityCatalog | null | undefined,
): WorkflowNodeCostItem | null {
  const data = (node.data && typeof node.data === 'object' ? node.data : {}) as Record<string, unknown>;
  const mediaKind = resolveMediaKind(node, data);
  if (!mediaKind) return null;

  const params = readCanvasParams(node);
  const routingRaw = params.routing ?? data.routing;
  const routingObj = routingRaw && typeof routingRaw === 'object' && !Array.isArray(routingRaw)
    ? routingRaw as Record<string, unknown>
    : null;

  const defaultModel = catalog?.defaults?.[mediaKind];
  const requestedModel = (typeof params.model === 'string' && params.model.trim()
    ? params.model.trim()
    : typeof data.model === 'string' && data.model.trim()
      ? data.model.trim()
      : typeof defaultModel === 'string' && defaultModel.trim()
        ? defaultModel.trim()
        : null);
  const parsedModel = parseModelAndGroup(requestedModel || '');
  const modelId = parsedModel.modelId || requestedModel;
  const routingInfo = readChannelRouting(routingRaw, parsedModel.group);

  const explicitGroup = typeof data.channelGroup === 'string' && data.channelGroup.trim()
    ? data.channelGroup.trim()
    : typeof params.group === 'string' && params.group.trim()
      ? params.group.trim()
      : routingInfo.requestedGroups.length === 1
        ? routingInfo.requestedGroups[0]!
        : null;

  const channelRaw = data.channel ?? params.channel ?? routingObj?.sourceType;
  const channel = typeof channelRaw === 'string' && channelRaw.trim() ? channelRaw.trim().toLowerCase() : null;
  const providerRaw = routingObj?.provider ?? params.provider;
  const provider = typeof providerRaw === 'string' && providerRaw.trim() ? providerRaw.trim().toLowerCase() : null;
  const isByok = channel === 'byok'
    || routingInfo.sourceType === 'byok'
    || (provider !== null && provider !== 'omnimux')
    || (explicitGroup !== null && isByokGroup(explicitGroup))
    || (routingInfo.requestedGroups.length > 0 && routingInfo.requestedGroups.every((g) => isByokGroup(g)));

  if (isByok) {
    return {
      nodeId: node.id,
      type: mediaKind,
      model: modelId,
      group: explicitGroup,
      priceStatus: 'byok',
      pointsEstimate: null,
      pointsNote: 'external-provider-billing',
    };
  }

  const { pricing, groupId, scaledMaxPoints, noteOverride } = resolveGroupPricing(
    catalog,
    requestedModel,
    modelId,
    routingRaw,
    routingInfo.requestedGroups,
    explicitGroup,
    mediaKind,
    params,
    data,
  );
  const resolvedPoints = scaledMaxPoints !== undefined
    ? scaledMaxPoints
    : scalePricingPoints(pricing, mediaKind, params, data);
  if (resolvedPoints === null) {
    return {
      nodeId: node.id,
      type: mediaKind,
      model: modelId,
      group: groupId,
      priceStatus: 'unknown',
      pointsEstimate: null,
      pointsNote: noteOverride || pricing?.pointsNote || 'catalog-pricing-unavailable',
    };
  }

  return {
    nodeId: node.id,
    type: mediaKind,
    model: modelId,
    group: groupId,
    priceStatus: 'quoted',
    pointsEstimate: resolvedPoints,
  };
}

/**
 * Estimate total points across all executable media-generation nodes in a workflow subgraph.
 */
export function estimateSubgraphCost(
  nodes: ReadonlyArray<{ id: string; type?: string; data?: Record<string, unknown> }>,
  catalog: CapabilityCatalog | null | undefined,
): SubgraphCostEstimate {
  const items: WorkflowNodeCostItem[] = [];
  const unknownCostNodes: string[] = [];
  let totalKnownPoints = 0;

  for (const node of nodes) {
    const item = estimateSingleNodePoints(node, catalog);
    if (!item) continue;
    items.push(item);
    if (item.priceStatus === 'quoted' && item.pointsEstimate !== null) {
      totalKnownPoints += item.pointsEstimate;
    } else if (item.priceStatus === 'unknown') {
      unknownCostNodes.push(item.nodeId);
    }
  }

  return {
    totalKnownPoints: Number(totalKnownPoints.toFixed(4)),
    unknownCostNodes,
    items,
  };
}
