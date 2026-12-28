/**
 * Pure contract for the image node `高清放大` (`hd_upscale`) tool.
 *
 * Zero React/DOM/Node imports. Reads only live catalog models declaring a listed
 * `image_upscale` operation with `output.type === 'image'`, and exposes strictly
 * operation-level `resolution` and `outputFormat` parameters without falling
 * back to model-level `parameters`.
 */

import type {
  CapabilityCatalog,
  CatalogChannelGroupDto,
  CatalogModelDto,
  OperationContractDto,
} from '../api.ts';
import {
  findDefaultChannelGroup,
  isByokGroup,
  isChannelGroupAvailable,
} from '../validation/channelRouting.ts';

export interface ImageUpscaleOption {
  value: string;
  label: string;
}

export interface ImageUpscaleRouting {
  strategy: 'auto';
  channelGroupId: string;
  allowedGroups: string[];
  sourceType: 'official';
}

export interface ResolvedImageUpscaleModel {
  modelId: string;
  label: string;
  operationId: 'image_upscale';
  routing?: ImageUpscaleRouting;
  resolutionOptions: ImageUpscaleOption[];
  defaultResolution?: string;
  outputFormatOptions: ImageUpscaleOption[];
  defaultOutputFormat?: string;
}

export interface ImageUpscaleDraft {
  resolution?: string;
  outputFormat?: string;
}

export type ImageUpscaleValidationResult =
  | { ok: true; params: Record<string, string> }
  | {
    ok: false;
    field?: 'resolution' | 'outputFormat';
    reason: 'no_model' | 'invalid_option';
  };

function readOpEnum(
  opParams: Record<string, unknown> | undefined,
  key: 'resolution' | 'outputFormat',
): { options: ImageUpscaleOption[]; defaultValue?: string } {
  const raw = opParams?.[key] as
    | { options?: Array<{ value?: unknown; label?: unknown }>; defaultValue?: unknown }
    | undefined;
  if (!raw || typeof raw !== 'object') return { options: [] };
  const options: ImageUpscaleOption[] = [];
  if (Array.isArray(raw.options)) {
    for (const item of raw.options) {
      if (!item || typeof item.value !== 'string' || !item.value.trim()) continue;
      const value = item.value.trim();
      const label = typeof item.label === 'string' && item.label.trim() ? item.label.trim() : value;
      options.push({ value, label });
    }
  }
  const rawDefault = typeof raw.defaultValue === 'string' ? raw.defaultValue.trim() : '';
  const defaultValue = rawDefault && options.some((opt) => opt.value === rawDefault)
    ? rawDefault
    : undefined;
  return { options, defaultValue };
}

function isSelectableImageUpscaleModel(model: CatalogModelDto): boolean {
  if (model.selectable === false) return false;
  if (model.visible === false) return false;
  if (model.executionStatus === 'unsupported') return false;
  return true;
}

function matchesImageUpscaleOp(op: OperationContractDto): boolean {
  if (op.listed === false || op.output?.type !== 'image') return false;
  return op.id === 'image_upscale' || (Array.isArray(op.aliases) && op.aliases.includes('image_upscale'));
}

function groupSupportsImageUpscale(
  group: CatalogChannelGroupDto,
  op: OperationContractDto,
): boolean {
  const allowed = group.constraints?.operations;
  if (!Array.isArray(allowed)) return true;
  if (allowed.includes('image_upscale') || allowed.includes(op.id)) return true;
  return Array.isArray(op.aliases) && op.aliases.some((alias) => allowed.includes(alias));
}

function selectOfficialGroup(
  model: CatalogModelDto,
  op: OperationContractDto,
): { ok: true; group?: CatalogChannelGroupDto } | { ok: false } {
  const groups = Array.isArray(model.channelGroups) ? model.channelGroups : [];
  if (groups.length === 0) return { ok: true };
  const eligible = groups.filter(
    (group) => isChannelGroupAvailable(group)
      && !isByokGroup(group)
      && groupSupportsImageUpscale(group, op),
  );
  if (eligible.length === 0) return { ok: false };
  const chosen = findDefaultChannelGroup(eligible) ?? eligible[0];
  return chosen ? { ok: true, group: chosen } : { ok: false };
}

/**
 * List all live catalog image models declaring `image_upscale`.
 * Strictly isolates `op.parameters` (never falls back to `model.parameters`).
 */
export function listImageUpscaleModels(
  catalog: CapabilityCatalog | null | undefined,
): ResolvedImageUpscaleModel[] {
  const models = Array.isArray(catalog?.models) ? catalog.models : [];
  const results: ResolvedImageUpscaleModel[] = [];

  for (const model of models) {
    if (!model || !isSelectableImageUpscaleModel(model)) continue;
    const ops = Array.isArray(model.operations) ? model.operations : [];
    const matchedOp = ops.find(matchesImageUpscaleOp);
    if (!matchedOp) continue;

    const groupChoice = selectOfficialGroup(model, matchedOp);
    if (!groupChoice.ok) continue;

    const opParams = matchedOp.parameters && typeof matchedOp.parameters === 'object'
      ? (matchedOp.parameters as Record<string, unknown>)
      : undefined;
    const resolution = readOpEnum(opParams, 'resolution');
    const outputFormat = readOpEnum(opParams, 'outputFormat');
    const group = groupChoice.group;

    results.push({
      modelId: model.id,
      label: model.label || model.id,
      operationId: 'image_upscale',
      ...(group
        ? {
          routing: {
            strategy: 'auto' as const,
            channelGroupId: group.id,
            allowedGroups: [group.id],
            sourceType: 'official' as const,
          },
        }
        : {}),
      resolutionOptions: resolution.options,
      ...(resolution.defaultValue ? { defaultResolution: resolution.defaultValue } : {}),
      outputFormatOptions: outputFormat.options,
      ...(outputFormat.defaultValue ? { defaultOutputFormat: outputFormat.defaultValue } : {}),
    });
  }
  return results;
}

/**
 * Build initial draft using only declared operation defaults.
 */
export function createInitialImageUpscaleDraft(
  model: ResolvedImageUpscaleModel | null | undefined,
): ImageUpscaleDraft {
  if (!model) return {};
  const draft: ImageUpscaleDraft = {};
  if (model.defaultResolution) draft.resolution = model.defaultResolution;
  if (model.defaultOutputFormat) draft.outputFormat = model.defaultOutputFormat;
  return draft;
}

/**
 * Drop draft values that are not declared by the target model's `image_upscale` schema.
 */
export function pruneImageUpscaleDraftForModel(
  draft: ImageUpscaleDraft,
  model: ResolvedImageUpscaleModel | null | undefined,
): ImageUpscaleDraft {
  if (!model) return {};
  const next: ImageUpscaleDraft = {};
  const res = typeof draft.resolution === 'string' ? draft.resolution.trim() : '';
  if (res && model.resolutionOptions.some((opt) => opt.value === res)) {
    next.resolution = res;
  }
  const fmt = typeof draft.outputFormat === 'string' ? draft.outputFormat.trim() : '';
  if (fmt && model.outputFormatOptions.some((opt) => opt.value === fmt)) {
    next.outputFormat = fmt;
  }
  return next;
}

/**
 * Validate user draft against declared `image_upscale` options.
 * Unset/empty optional fields are omitted completely from returned `params`.
 */
export function validateImageUpscaleSelection(
  model: ResolvedImageUpscaleModel | null | undefined,
  draft: ImageUpscaleDraft,
): ImageUpscaleValidationResult {
  if (!model) return { ok: false, reason: 'no_model' };
  const params: Record<string, string> = {};

  const res = typeof draft.resolution === 'string' ? draft.resolution.trim() : '';
  if (res) {
    if (!model.resolutionOptions.some((opt) => opt.value === res)) {
      return { ok: false, field: 'resolution', reason: 'invalid_option' };
    }
    params.resolution = res;
  }

  const fmt = typeof draft.outputFormat === 'string' ? draft.outputFormat.trim() : '';
  if (fmt) {
    if (!model.outputFormatOptions.some((opt) => opt.value === fmt)) {
      return { ok: false, field: 'outputFormat', reason: 'invalid_option' };
    }
    params.outputFormat = fmt;
  }

  return { ok: true, params };
}
