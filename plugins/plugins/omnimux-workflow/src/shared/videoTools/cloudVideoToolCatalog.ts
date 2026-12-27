/**
 * Live CapabilityCatalog resolver for cloud video node tools (clip reshoot,
 * smart extend, element replace, motion transfer, and creative intro motion).
 *
 * Pure module (zero React/DOM/Node imports). Never hardcodes model IDs and never
 * silently falls back to an unsupported operation when no live model matches.
 */

import type {
  CapabilityCatalog,
  CatalogChannelGroupDto,
  CatalogModelDto,
  OperationContractDto,
} from '../api.ts';
import {
  applyEffectiveVideoDefaults,
  effectiveVideoOperations,
  groupMatchesEffectiveVideoVersion,
} from '../validation/lineConstraints.ts';
import {
  findDefaultChannelGroup,
  isByokGroup,
  isChannelGroupAvailable,
} from '../validation/channelRouting.ts';

export type CloudVideoToolOperationId =
  | 'video_edit'
  | 'video_multi_ref'
  | 'video_extend'
  | 'first_frame';

export interface CloudVideoToolOption<V extends string | number = string> {
  value: V;
  label: string;
}

export interface ResolvedCloudVideoModel {
  modelId: string;
  label: string;
  operationId: CloudVideoToolOperationId;
  routing?: { mode: 'gateway'; groupId: string };
  maxImageRefs: number | null;
  maxVideoRefs: number | null;
  aspectRatioOptions: CloudVideoToolOption<string>[];
  durationOptions: CloudVideoToolOption<string | number>[];
  resolutionOptions: CloudVideoToolOption<string>[];
  defaultParams: Record<string, unknown>;
}

function readOptions<V extends string | number>(
  source: Record<string, unknown> | undefined,
  key: string,
  allowNumeric: boolean,
): CloudVideoToolOption<V>[] {
  const raw = source?.[key] as
    | { options?: Array<{ value?: unknown; label?: unknown }> }
    | undefined;
  if (!raw || !Array.isArray(raw.options)) return [];
  const results: CloudVideoToolOption<V>[] = [];
  for (const item of raw.options) {
    if (!item) continue;
    const rawValue = item.value;
    if (typeof rawValue === 'string' && rawValue.trim()) {
      const value = rawValue.trim() as V;
      const label = typeof item.label === 'string' && item.label.trim() ? item.label.trim() : String(value);
      results.push({ value, label });
    } else if (allowNumeric && typeof rawValue === 'number' && Number.isFinite(rawValue)) {
      const value = rawValue as V;
      const label = typeof item.label === 'string' && item.label.trim() ? item.label.trim() : String(rawValue);
      results.push({ value, label });
    }
  }
  return results;
}

function readInputMax(
  op: OperationContractDto,
  group: CatalogChannelGroupDto | undefined,
  mediaType: 'image' | 'video',
): number | null {
  let max: number | null = 0;
  for (const slot of op.inputs ?? []) {
    if (slot.type !== mediaType) continue;
    if (slot.max === null) {
      max = null;
      break;
    }
    if (typeof slot.max === 'number' && Number.isFinite(slot.max)) {
      max = Math.max(max, slot.max);
    }
  }
  const lineLimit = group?.constraints?.inputs?.[mediaType]?.max;
  if (typeof lineLimit === 'number' && Number.isFinite(lineLimit)) {
    if (max === null) return lineLimit;
    return Math.min(max, lineLimit);
  }
  return max;
}

function matchesOperation(op: OperationContractDto, opId: CloudVideoToolOperationId): boolean {
  if (op.listed === false || op.output?.type !== 'video') return false;
  if (op.id === opId) return true;
  return Array.isArray(op.aliases) && op.aliases.includes(opId);
}

function isSelectableVideoModel(model: CatalogModelDto): boolean {
  if (model.selectable === false) return false;
  if (model.visible === false) return false;
  if (model.executionStatus === 'unsupported') return false;
  return true;
}

function buildResolvedModel(
  model: CatalogModelDto,
  op: OperationContractDto,
  opId: CloudVideoToolOperationId,
  group?: CatalogChannelGroupDto,
): ResolvedCloudVideoModel {
  const opParams = op.parameters && typeof op.parameters === 'object'
    ? (op.parameters as Record<string, unknown>)
    : undefined;
  const modelParams = model.parameters && typeof model.parameters === 'object'
    ? (model.parameters as Record<string, unknown>)
    : undefined;

  const opAspect = readOptions<string>(opParams, 'aspectRatio', false);
  const aspectRatioOptions = opAspect.length > 0 ? opAspect : readOptions<string>(modelParams, 'aspectRatio', false);

  const opDuration = readOptions<string | number>(opParams, 'duration', true);
  const durationOptions = opDuration.length > 0 ? opDuration : readOptions<string | number>(modelParams, 'duration', true);

  const opResolution = readOptions<string>(opParams, 'resolution', false);
  const resolutionOptions = opResolution.length > 0 ? opResolution : readOptions<string>(modelParams, 'resolution', false);

  const defaultParams = applyEffectiveVideoDefaults(op, {});
  const useGatewayRouting = Boolean(group && !isByokGroup(group));

  return {
    modelId: model.id,
    label: model.label || model.id,
    operationId: opId,
    ...(useGatewayRouting && group ? { routing: { mode: 'gateway' as const, groupId: group.id } } : {}),
    maxImageRefs: readInputMax(op, group, 'image'),
    maxVideoRefs: readInputMax(op, group, 'video'),
    aspectRatioOptions,
    durationOptions,
    resolutionOptions,
    defaultParams,
  };
}

function resolveForEffectiveGroupModel(
  model: CatalogModelDto,
  opId: CloudVideoToolOperationId,
): ResolvedCloudVideoModel | null {
  const version = model.effectiveVideoVersion;
  if (version === undefined) return null;
  const eligibleGroups = (model.channelGroups ?? []).filter(
    (group) =>
      groupMatchesEffectiveVideoVersion(group, version)
      && !isByokGroup(group)
      && effectiveVideoOperations(group).some((op) => matchesOperation(op, opId)),
  );
  if (eligibleGroups.length === 0) return null;
  const chosenGroup = findDefaultChannelGroup(eligibleGroups) ?? eligibleGroups[0]!;
  const variants = effectiveVideoOperations(chosenGroup).filter((op) => matchesOperation(op, opId));
  if (variants.length === 0) return null;
  let matchedOp = variants[0]!;
  let bestMax = readInputMax(matchedOp, chosenGroup, 'image') ?? Infinity;
  for (let i = 1; i < variants.length; i += 1) {
    const candidate = variants[i]!;
    const candidateMax = readInputMax(candidate, chosenGroup, 'image') ?? Infinity;
    if (candidateMax > bestMax) {
      matchedOp = candidate;
      bestMax = candidateMax;
    }
  }
  return buildResolvedModel(model, matchedOp, opId, chosenGroup);
}

function resolveForLegacyModel(
  model: CatalogModelDto,
  opId: CloudVideoToolOperationId,
): ResolvedCloudVideoModel | null {
  const ops = Array.isArray(model.operations) ? model.operations : [];
  const matchedOp = ops.find((op) => matchesOperation(op, opId));
  if (!matchedOp) return null;

  const groups = Array.isArray(model.channelGroups) ? model.channelGroups : [];
  if (groups.length === 0) {
    return buildResolvedModel(model, matchedOp, opId);
  }

  const availableGroups = groups.filter(
    (group) => isChannelGroupAvailable(group) && !isByokGroup(group),
  );
  if (availableGroups.length === 0) {
    return null;
  }

  const compatibleGroups = availableGroups.filter((group) => {
    const allowed = group.constraints?.operations;
    if (!Array.isArray(allowed)) return true;
    return allowed.includes(opId) || (Array.isArray(matchedOp.aliases) && matchedOp.aliases.some((alias) => allowed.includes(alias)));
  });
  if (compatibleGroups.length === 0) {
    return null;
  }

  const chosenGroup = findDefaultChannelGroup(compatibleGroups) ?? compatibleGroups[0]!;
  const lineVideoMax = chosenGroup.constraints?.inputs?.video?.max;
  if (lineVideoMax === 0 && (opId === 'video_edit' || opId === 'video_extend' || opId === 'video_multi_ref')) {
    return null;
  }
  return buildResolvedModel(model, matchedOp, opId, chosenGroup);
}

/**
 * List all live catalog video models that currently serve `opId`, honoring both
 * `effectiveOperations` channel groups and legacy flat `operations` with
 * line-level `constraints.operations` narrowing.
 */
export function listCloudVideoModelsForOperation(
  catalog: CapabilityCatalog | null | undefined,
  opId: CloudVideoToolOperationId,
): ResolvedCloudVideoModel[] {
  const models = Array.isArray(catalog?.models) ? catalog.models : [];
  const results: ResolvedCloudVideoModel[] = [];

  for (const model of models) {
    if (!model || !isSelectableVideoModel(model)) continue;
    const resolved = model.effectiveVideoVersion !== undefined
      ? resolveForEffectiveGroupModel(model, opId)
      : resolveForLegacyModel(model, opId);
    if (resolved) {
      results.push(resolved);
    }
  }
  return results;
}

/**
 * Resolve one live video model across `operationPriority`, honoring an optional
 * `preferredModelId` first, then `catalog.defaults.video`, then the first
 * matching model for each operation in priority order. Returns `null` when no
 * live model supports any requested operation.
 */
export function resolveCloudVideoToolModel(
  catalog: CapabilityCatalog | null | undefined,
  operationPriority: readonly CloudVideoToolOperationId[],
  preferredModelId?: string | null,
): ResolvedCloudVideoModel | null {
  const catalogDefault = catalog?.defaults?.video;
  const preferred = typeof preferredModelId === 'string' && preferredModelId.trim()
    ? preferredModelId.trim()
    : null;

  for (const opId of operationPriority) {
    const candidates = listCloudVideoModelsForOperation(catalog, opId);
    if (candidates.length === 0) continue;
    if (preferred) {
      const exact = candidates.find((item) => item.modelId === preferred);
      if (exact) return exact;
    }
    if (catalogDefault) {
      const def = candidates.find((item) => item.modelId === catalogDefault);
      if (def) return def;
    }
    return candidates[0] ?? null;
  }
  return null;
}
