import type {
  CapabilityCatalog,
  CatalogChannelGroupDto,
  CatalogChannelGroupPricingDto,
  CatalogModelDto,
  GenerationErrorDetail,
  GenerationErrorOperationDto,
  GenerationErrorSuggestedGroupDto,
  OperationContractDto,
} from '../api.ts';
import {
  IGNORED_GENERATION_WRAPPER_CODES,
  MAX_GENERATION_ERROR_DEPTH,
  MAX_GENERATION_ERROR_OPERATIONS,
  MAX_GENERATION_ERROR_SUGGESTED_GROUPS,
  extractGenerationErrorRecord,
  parseGenerationOperationsList,
  parseJsonEnvelope,
  sanitizeGenerationPricing as sanitizeErrorPricing,
} from '../../../lib/model-contracts.js';
import { mapLegacyOperation } from './compatKernel.ts';
import { isByokGroup, isChannelGroupAvailable, parseModelAndGroup } from './channelRouting.ts';
import { evaluateGroupOperationCompat } from './groupOperationCompat.ts';
import { resolveOperationLabel } from './operationLabels.ts';

const MAX_OPERATIONS = MAX_GENERATION_ERROR_OPERATIONS;
const MAX_SUGGESTED_GROUPS = MAX_GENERATION_ERROR_SUGGESTED_GROUPS;
const MAX_EXTRACT_DEPTH = MAX_GENERATION_ERROR_DEPTH;
const IGNORED_WRAPPER_CODES = IGNORED_GENERATION_WRAPPER_CODES;

export { sanitizeErrorPricing };

function readText(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

const ERROR_LABEL_OPTIONS = {
  resolveLabel: (id: string) => resolveOperationLabel(id, 'zh'),
  resolveLabelEn: (id: string, label: string) => resolveOperationLabel({ id, label }, 'en'),
  resolveOperationLabel: (id: string) => resolveOperationLabel(id, 'zh'),
};

/**
 * Normalize raw structured generation error metadata via strict field whitelist.
 */
export function normalizeGenerationErrorDetail(raw: unknown): GenerationErrorDetail | undefined {
  return extractGenerationErrorRecord(raw, ERROR_LABEL_OPTIONS);
}

/**
 * Extract structured generation error metadata from an Error / SeamGatewayError / cause chain.
 */
export function extractGenerationErrorDetail(
  error: unknown,
  seen = new Set<unknown>(),
  depth = 0,
): GenerationErrorDetail | undefined {
  if (error == null || depth > MAX_EXTRACT_DEPTH) return undefined;
  const value = parseJsonEnvelope(error);
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  if (seen.has(value)) return undefined;
  seen.add(value);

  const rec = value as Record<string, unknown>;
  for (const field of [rec.details, rec.errorDetail]) {
    const direct = normalizeGenerationErrorDetail(field);
    if (direct) return direct;
  }
  if (!(value instanceof Error)) {
    const errRec = asRecord(parseJsonEnvelope(rec.error));
    const nested = normalizeGenerationErrorDetail(errRec?.details ?? rec);
    if (nested) return nested;
  }
  for (const child of [rec.cause, rec.originalError]) {
    if (child !== undefined) {
      const found = extractGenerationErrorDetail(child, seen, depth + 1);
      if (found) return found;
    }
  }
  return undefined;
}

function groupOperationsFor(
  model: CatalogModelDto,
  group: CatalogChannelGroupDto,
  outputType?: string,
): { entries: GenerationErrorOperationDto[]; raw: OperationContractDto[] } {
  const sourceOps = group.effectiveOperations !== undefined
    ? group.effectiveOperations
    : (model.operations ?? []);
  const typedOps = sourceOps.filter((op) => op && op.listed !== false && (!outputType || op.output?.type === outputType));
  const allowedFilter = Array.isArray(group.constraints?.operations)
    ? new Set(group.constraints.operations.map((id) => mapLegacyOperation(id) || id))
    : null;
  const raw = allowedFilter
    ? typedOps.filter((op) =>
        allowedFilter.has(op.id)
        || (Array.isArray(op.aliases) && op.aliases.some((alias) => allowedFilter.has(mapLegacyOperation(alias) || alias))))
    : typedOps;

  const entries = parseGenerationOperationsList(raw, ERROR_LABEL_OPTIONS) ?? [];
  return { entries, raw };
}

function matchesGroupTarget(group: CatalogChannelGroupDto, target: string | undefined): boolean {
  const needle = readText(target)?.toLowerCase();
  if (!needle) return false;
  return group.id.toLowerCase() === needle || group.wireGroup?.toLowerCase() === needle;
}

export interface BuildGenerationErrorDetailArgs {
  catalog: CapabilityCatalog | null | undefined;
  outputType?: string;
  modelId?: string;
  groupId?: string;
  routing?: unknown;
  operationId?: string;
  code?: string;
  baseDetail?: GenerationErrorDetail;
}

/**
 * Enrich structured generation error metadata from real catalog channel groups and pricing.
 */
export function buildGenerationErrorDetailFromCatalog(
  args: BuildGenerationErrorDetailArgs,
): GenerationErrorDetail | undefined {
  const base = normalizeGenerationErrorDetail(args.baseDetail);
  const { modelId: parsedModelId, group: inlineGroup } = parseModelAndGroup(base?.model ?? args.modelId);
  const model = parsedModelId
    ? args.catalog?.models?.find((row) => row.id === parsedModelId || row.aliases?.includes(parsedModelId))
    : undefined;

  const requestedGroup = base?.group ?? args.groupId ?? inlineGroup ?? undefined;
  const effectiveRouting = requestedGroup
    ? { allowedGroups: [requestedGroup] }
    : (args.routing ?? undefined);

  const compat = model && args.catalog
    ? evaluateGroupOperationCompat({
        catalog: args.catalog,
        outputType: args.outputType,
        params: {
          model: model.id,
          ...(base?.operation ?? args.operationId ? { operation: base?.operation ?? args.operationId } : {}),
          ...(effectiveRouting ? { routing: effectiveRouting } : {}),
        },
      })
    : undefined;

  const canonicalModelId = base?.model ?? model?.id ?? parsedModelId;
  const effectiveGroupId = base?.group ?? compat?.groupId ?? requestedGroup;
  const rawOp = base?.operation ?? compat?.currentOperationId ?? args.operationId;
  const canonicalOp = rawOp ? (mapLegacyOperation(rawOp) || rawOp) : undefined;
  const code = base?.code ?? (args.code && !IGNORED_WRAPPER_CODES.has(args.code) ? args.code : compat?.reasonCode);

  const availableGroups = model && Array.isArray(model.channelGroups)
    ? model.channelGroups.filter((group) => isChannelGroupAvailable(group) && !isByokGroup(group))
    : [];
  const currentGroupRow = availableGroups.find((group) => matchesGroupTarget(group, effectiveGroupId));
  const noActiveGroup = code === 'line_selection_required' || code === 'unknown-group' || code === 'line_capability_changed';

  const supportedOperations = base?.supportedOperations?.length
    ? base.supportedOperations
    : (compat?.supportedOperations?.length
        ? compat.supportedOperations
        : (model && currentGroupRow ? groupOperationsFor(model, currentGroupRow, args.outputType).entries : undefined));

  let suggestedGroups: GenerationErrorSuggestedGroupDto[] | undefined;
  if (base?.suggestedGroups?.length) {
    suggestedGroups = base.suggestedGroups.map((entry) => {
      const matched = availableGroups.find((row) => matchesGroupTarget(row, entry.id) || matchesGroupTarget(row, entry.wireGroup));
      if (!matched || !model) return entry;
      const pricing = entry.pricing ?? sanitizeErrorPricing(matched.pricing);
      const ops = entry.supportedOperations?.length
        ? entry.supportedOperations
        : groupOperationsFor(model, matched, args.outputType).entries;
      return {
        ...entry,
        label: entry.label && entry.label !== entry.id ? entry.label : (matched.label || entry.label),
        ...(matched.wireGroup && !entry.wireGroup ? { wireGroup: matched.wireGroup } : {}),
        ...(matched.badge && !entry.badge ? { badge: matched.badge } : {}),
        ...(matched.default ? { default: true } : {}),
        ...(pricing ? { pricing } : {}),
        ...(ops.length > 0 ? { supportedOperations: ops } : {}),
      };
    });
  } else if (model && availableGroups.length > 0) {
    const nextSuggestions: GenerationErrorSuggestedGroupDto[] = [];
    for (const group of availableGroups) {
      if (nextSuggestions.length >= MAX_SUGGESTED_GROUPS) break;
      if (!noActiveGroup && currentGroupRow && group.id === currentGroupRow.id) continue;
      if (!noActiveGroup && !currentGroupRow && matchesGroupTarget(group, effectiveGroupId)) continue;
      const { entries, raw } = groupOperationsFor(model, group, args.outputType);
      if (canonicalOp) {
        const supportsOp = raw.some((op) =>
          op.id === canonicalOp || (Array.isArray(op.aliases) && op.aliases.includes(canonicalOp)));
        const hasDeclaredOps = group.effectiveOperations !== undefined || Array.isArray(group.constraints?.operations) || (model.operations?.length ?? 0) > 0;
        if (hasDeclaredOps && !supportsOp) continue;
      }
      const pricing = sanitizeErrorPricing(group.pricing);
      nextSuggestions.push({
        id: group.id,
        label: group.label || group.id,
        ...(group.wireGroup ? { wireGroup: group.wireGroup } : {}),
        ...(group.badge ? { badge: group.badge } : {}),
        ...(group.default ? { default: true } : {}),
        ...(pricing ? { pricing } : {}),
        ...(entries.length > 0 ? { supportedOperations: entries } : {}),
      });
    }
    if (nextSuggestions.length > 0) suggestedGroups = nextSuggestions;
  }

  return normalizeGenerationErrorDetail({
    ...(code ? { code } : {}),
    ...(canonicalModelId ? { model: canonicalModelId } : {}),
    ...(effectiveGroupId ? { group: effectiveGroupId } : {}),
    ...(base?.groupLabel ?? compat?.groupLabel ?? currentGroupRow?.label
      ? { groupLabel: base?.groupLabel ?? compat?.groupLabel ?? currentGroupRow?.label }
      : {}),
    ...(canonicalOp ? { operation: canonicalOp } : {}),
    ...(base?.operationLabel ?? compat?.currentOperationLabel
      ? { operationLabel: base?.operationLabel ?? compat?.currentOperationLabel }
      : {}),
    ...(supportedOperations?.length ? { supportedOperations } : {}),
    ...(suggestedGroups?.length ? { suggestedGroups } : {}),
    ...(base?.pricing ?? sanitizeErrorPricing(currentGroupRow?.pricing)
      ? { pricing: base?.pricing ?? sanitizeErrorPricing(currentGroupRow?.pricing) }
      : {}),
  });
}
