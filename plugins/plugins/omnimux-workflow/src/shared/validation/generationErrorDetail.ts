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
import { mapLegacyOperation } from './compatKernel.ts';
import { isByokGroup, isChannelGroupAvailable, parseModelAndGroup } from './channelRouting.ts';
import { evaluateGroupOperationCompat } from './groupOperationCompat.ts';
import { resolveOperationLabel } from './operationLabels.ts';

const MAX_OPERATIONS = 20;
const MAX_SUGGESTED_GROUPS = 12;
const MAX_EXTRACT_DEPTH = 3;
const IGNORED_WRAPPER_CODES = new Set(['ADAPTER_FAILED', 'adapter-failed']);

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

function parseJsonIfString(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  const trimmed = value.trim();
  if (!trimmed || (trimmed[0] !== '{' && trimmed[0] !== '[')) return value;
  try {
    return JSON.parse(trimmed);
  } catch {
    return value;
  }
}

const ALLOWED_QUOTE_KINDS = new Set<NonNullable<CatalogChannelGroupPricingDto['quoteKind']>>([
  'fixed',
  'linear',
  'tiered',
  'token',
  'dynamic',
]);

function sanitizeNumericRange(raw: unknown): { min: number; max: number } | undefined {
  const row = asRecord(raw);
  if (!row) return undefined;
  if (typeof row.min === 'number' && Number.isFinite(row.min)
    && typeof row.max === 'number' && Number.isFinite(row.max)) {
    return { min: row.min, max: row.max };
  }
  return undefined;
}

function sanitizePricingTiers(
  raw: unknown,
): CatalogChannelGroupPricingDto['tiers'] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: NonNullable<CatalogChannelGroupPricingDto['tiers']> = [];
  for (const item of raw) {
    if (out.length >= 16) break;
    const rec = asRecord(item);
    const unitUsd = rec?.unitUsd ?? rec?.unit_usd;
    const points = rec?.points;
    if (!rec || typeof unitUsd !== 'number' || !Number.isFinite(unitUsd)
      || typeof points !== 'number' || !Number.isFinite(points)) continue;
    const whenRow = asRecord(rec.when);
    const when: Record<string, string> = {};
    if (whenRow) {
      for (const [k, v] of Object.entries(whenRow)) {
        if (typeof v === 'string' && v.trim()) when[k] = v.trim();
      }
    }
    const tier = readText(rec.tier);
    out.push({ ...(tier ? { tier } : {}), when, unitUsd, points });
  }
  return out.length > 0 ? out : undefined;
}

function sanitizeNumberMap(raw: unknown): Record<string, number> | undefined {
  const row = asRecord(raw);
  if (!row) return undefined;
  const out: Record<string, number> = {};
  for (const [key, val] of Object.entries(row)) {
    if (Object.keys(out).length >= 16) break;
    if (typeof val === 'number' && Number.isFinite(val)) out[key] = val;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/**
 * Sanitize a gateway pricing block without fabricating missing numbers.
 */
export function sanitizeErrorPricing(raw: unknown): CatalogChannelGroupPricingDto | undefined {
  const row = asRecord(raw);
  if (!row) return undefined;
  const out: CatalogChannelGroupPricingDto = {};
  const billingMode = readText(row.billingMode ?? row.billing_mode);
  if (billingMode) out.billingMode = billingMode;

  const numericKeys: Array<[keyof CatalogChannelGroupPricingDto, string]> = [
    ['unitPriceUsd', 'unit_price_usd'],
    ['groupRatio', 'group_ratio'],
    ['pointsEstimate', 'points_estimate'],
    ['effectiveUnitPriceUsd', 'effective_unit_price_usd'],
    ['discountRate', 'discount_rate'],
    ['priceRatio', 'price_ratio'],
    ['sortWeight', 'sort_weight'],
  ];
  for (const [camel, snake] of numericKeys) {
    const val = (camel as string) in row ? row[camel as string] : row[snake];
    if (val === null) {
      (out as Record<string, unknown>)[camel as string] = null;
    } else if (typeof val === 'number' && Number.isFinite(val)) {
      (out as Record<string, unknown>)[camel as string] = val;
    }
  }

  const pointsNote = readText(row.pointsNote ?? row.points_note);
  if (pointsNote) out.pointsNote = pointsNote;

  const quoteKind = readText(row.quoteKind ?? row.quote_kind);
  if (quoteKind && ALLOWED_QUOTE_KINDS.has(quoteKind as NonNullable<CatalogChannelGroupPricingDto['quoteKind']>)) {
    out.quoteKind = quoteKind as CatalogChannelGroupPricingDto['quoteKind'];
  }

  const quoteUnit = readText(row.quoteUnit ?? row.quote_unit);
  if (quoteUnit) out.quoteUnit = quoteUnit;

  const pointsRange = sanitizeNumericRange(row.pointsRange ?? row.points_range);
  if (pointsRange) out.pointsRange = pointsRange;

  const unitPriceRangeUsd = sanitizeNumericRange(row.unitPriceRangeUsd ?? row.unit_price_range_usd);
  if (unitPriceRangeUsd) out.unitPriceRangeUsd = unitPriceRangeUsd;

  const tiers = sanitizePricingTiers(row.tiers);
  if (tiers) out.tiers = tiers;

  const tokenRates = sanitizeNumberMap(row.tokenRates ?? row.token_rates);
  if (tokenRates) out.tokenRates = tokenRates;

  return Object.keys(out).length > 0 ? out : undefined;
}

function normalizeOperationEntry(
  id: string,
  rawLabel?: string,
  rawLabelEn?: string,
): GenerationErrorOperationDto {
  const label = rawLabel || resolveOperationLabel(id, 'zh') || id;
  const resolvedEn = rawLabelEn || resolveOperationLabel({ id, label }, 'en');
  return {
    id,
    label,
    ...(resolvedEn && resolvedEn !== label ? { labelEn: resolvedEn } : {}),
  };
}

function normalizeOperationList(raw: unknown): GenerationErrorOperationDto[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const seen = new Set<string>();
  const out: GenerationErrorOperationDto[] = [];
  for (const item of raw) {
    if (out.length >= MAX_OPERATIONS) break;
    if (typeof item === 'string') {
      const id = readText(item);
      if (!id || seen.has(id)) continue;
      seen.add(id);
      out.push(normalizeOperationEntry(id));
      continue;
    }
    const rec = asRecord(item);
    if (!rec) continue;
    const id = readText(rec.id ?? rec.operation ?? rec.operation_id);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(normalizeOperationEntry(id, readText(rec.label), readText(rec.labelEn ?? rec.label_en)));
  }
  return out.length > 0 ? out : undefined;
}

function normalizeSuggestedGroups(raw: unknown): GenerationErrorSuggestedGroupDto[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const seen = new Set<string>();
  const out: GenerationErrorSuggestedGroupDto[] = [];
  for (const item of raw) {
    if (out.length >= MAX_SUGGESTED_GROUPS) break;
    if (typeof item === 'string') {
      const id = readText(item);
      if (!id || seen.has(id)) continue;
      seen.add(id);
      out.push({ id, label: id });
      continue;
    }
    const rec = asRecord(item);
    if (!rec) continue;
    const id = readText(rec.id ?? rec.group ?? rec.groupId ?? rec.group_id ?? rec.wireGroup ?? rec.wire_group);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const label = readText(rec.label ?? rec.groupLabel ?? rec.group_label) || id;
    const wireGroup = readText(rec.wireGroup ?? rec.wire_group);
    const badge = readText(rec.badge);
    const pricing = sanitizeErrorPricing(rec.pricing);
    const supportedOperations = normalizeOperationList(rec.supportedOperations ?? rec.supported_operations);
    out.push({
      id,
      label,
      ...(wireGroup ? { wireGroup } : {}),
      ...(badge ? { badge } : {}),
      ...(rec.default === true ? { default: true } : {}),
      ...(pricing ? { pricing } : {}),
      ...(supportedOperations ? { supportedOperations } : {}),
    });
  }
  return out.length > 0 ? out : undefined;
}

/**
 * Normalize raw structured generation error metadata via strict field whitelist.
 */
export function normalizeGenerationErrorDetail(raw: unknown): GenerationErrorDetail | undefined {
  const parsed = parseJsonIfString(raw);
  const src = asRecord(parsed);
  if (!src || src instanceof Error) return undefined;

  const rawCode = readText(src.code ?? src.errorCode ?? src.error_code);
  const code = rawCode && !IGNORED_WRAPPER_CODES.has(rawCode) && !/\s/.test(rawCode)
    ? rawCode.slice(0, 80)
    : undefined;
  const model = readText(src.model ?? src.modelId ?? src.model_id);
  const group = readText(src.group ?? src.groupId ?? src.group_id ?? src.channelGroup ?? src.channel_group);
  const groupLabel = readText(src.groupLabel ?? src.group_label);
  const rawOp = readText(src.operation ?? src.operationId ?? src.operation_id);
  const operation = rawOp ? (mapLegacyOperation(rawOp) || rawOp) : undefined;
  const operationLabel = readText(src.operationLabel ?? src.operation_label)
    ?? (operation ? resolveOperationLabel(operation, 'zh') : undefined);
  const supportedOperations = normalizeOperationList(src.supportedOperations ?? src.supported_operations);
  const suggestedGroups = normalizeSuggestedGroups(src.suggestedGroups ?? src.suggested_groups);
  const pricing = sanitizeErrorPricing(src.pricing);

  if (
    !model && !group && !groupLabel && !operation && !operationLabel
    && !supportedOperations && !suggestedGroups && !pricing
  ) {
    return undefined;
  }

  return {
    ...(code ? { code } : {}),
    ...(model ? { model } : {}),
    ...(group ? { group } : {}),
    ...(groupLabel ? { groupLabel } : {}),
    ...(operation ? { operation } : {}),
    ...(operationLabel ? { operationLabel } : {}),
    ...(supportedOperations ? { supportedOperations } : {}),
    ...(suggestedGroups ? { suggestedGroups } : {}),
    ...(pricing ? { pricing } : {}),
  };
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
  const value = parseJsonIfString(error);
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  if (seen.has(value)) return undefined;
  seen.add(value);

  const rec = value as Record<string, unknown>;
  for (const field of [rec.details, rec.errorDetail]) {
    const direct = normalizeGenerationErrorDetail(field);
    if (direct) return direct;
  }
  if (!(value instanceof Error)) {
    const errRec = asRecord(parseJsonIfString(rec.error));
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

  const seen = new Set<string>();
  const entries: GenerationErrorOperationDto[] = [];
  for (const op of raw) {
    if (!op.id || seen.has(op.id)) continue;
    seen.add(op.id);
    entries.push(normalizeOperationEntry(op.id, readText(op.label), readText(op.labelEn)));
    if (entries.length >= MAX_OPERATIONS) break;
  }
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
