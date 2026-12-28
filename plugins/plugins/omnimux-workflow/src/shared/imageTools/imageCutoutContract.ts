/**
 * Pure contract for the image node `智能抠图` (`remove_background`) tool.
 *
 * Zero React/DOM/Node imports. Dynamically reads live catalog image models
 * declaring `image_to_image` or `multi_reference` with `output.type === 'image'`
 * whose background parameter admits `'transparent'` and whose output contract
 * supports an alpha-capable format (`png` / `webp`). Exposes only declared
 * `resolution` and alpha-capable `outputFormat` options, and ranks lossless
 * PNG-capable models ahead of WebP-only or implicit-MIME models. Never
 * hardcodes model IDs.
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
import { narrowModelByLineConstraints } from '../validation/lineConstraints.ts';

export interface ImageCutoutOption {
  value: string;
  label: string;
}

export interface ImageCutoutRouting {
  strategy: 'auto';
  channelGroupId: string;
  allowedGroups: string[];
  sourceType: 'official';
}

export interface ResolvedImageCutoutModel {
  modelId: string;
  label: string;
  operationId: 'image_to_image' | 'multi_reference';
  routing?: ImageCutoutRouting;
  resolutionOptions: ImageCutoutOption[];
  defaultResolution?: string;
  outputFormatOptions: ImageCutoutOption[];
  defaultOutputFormat?: string;
}

export interface ImageCutoutDraft {
  resolution?: string;
  outputFormat?: string;
}

export type ImageCutoutValidationResult =
  | { ok: true; params: Record<string, string> }
  | {
    ok: false;
    field?: 'resolution' | 'outputFormat';
    reason: 'no_model' | 'invalid_option';
  };

const CUTOUT_OP_PRIORITY: readonly ('image_to_image' | 'multi_reference')[] = [
  'image_to_image',
  'multi_reference',
];

const ALPHA_OUTPUT_FORMATS = new Set(['png', 'webp']);
const ALPHA_OUTPUT_MIMES = new Set(['image/png', 'image/webp']);

const CONTROL_CHAR_RE = /[\x00-\x1f\x7f-\x9f\u2028\u2029]+/g;
const MAX_SUBJECT_HINT_CHARS = 120;

const BASE_CUTOUT_PROMPT =
  '完整保留主体轮廓、发丝、边缘与原始色彩光照，彻底移除背景并输出干净的透明背景，无白边、无杂色残留、无新增元素。';

function isAlphaOutputFormat(value: string): boolean {
  return ALPHA_OUTPUT_FORMATS.has(value.trim().toLowerCase());
}

function isAlphaOutputMime(value: string): boolean {
  const mime = value.split(';', 1)[0]?.trim().toLowerCase() ?? '';
  return ALPHA_OUTPUT_MIMES.has(mime);
}

function mergeCutoutBaseParams(
  opParams: Record<string, unknown> | undefined,
  modelParams: Record<string, unknown> | undefined,
): Record<string, unknown> | undefined {
  if (!opParams && !modelParams) return undefined;
  const merged: Record<string, unknown> = {
    ...(modelParams ?? {}),
    ...(opParams ?? {}),
  };
  if (opParams && !Object.hasOwn(opParams, 'background')) {
    delete merged.background;
  }
  return merged;
}

function resolveEffectiveParamSource(
  baseParamSource: Record<string, unknown> | undefined,
  modelId: string,
  group: CatalogChannelGroupDto | undefined,
): Record<string, unknown> | undefined {
  if (!baseParamSource || !group?.constraints?.parameters) return baseParamSource;
  return (narrowModelByLineConstraints(
    { id: modelId, parameters: baseParamSource },
    modelId,
    group.constraints,
  ).parameters as Record<string, unknown> | undefined) ?? baseParamSource;
}

type AlphaOutputFormatResult =
  | {
    ok: true;
    options: ImageCutoutOption[];
    defaultOutputFormat?: string;
    hasPng: boolean;
    explicit: boolean;
  }
  | { ok: false };

function resolveAlphaOutputFormat(
  paramSource: Record<string, unknown> | undefined,
  op: OperationContractDto,
): AlphaOutputFormatResult {
  const outputFormat = readParamEnum(paramSource, 'outputFormat');
  if (outputFormat.supported === false) return { ok: false };
  if (outputFormat.fixed !== undefined) {
    if (!isAlphaOutputFormat(outputFormat.fixed)) return { ok: false };
    if (outputFormat.options.length > 0) {
      const existing = outputFormat.options.find((opt) => opt.value === outputFormat.fixed);
      if (!existing) return { ok: false };
      return {
        ok: true,
        options: [existing],
        defaultOutputFormat: existing.value,
        hasPng: existing.value.toLowerCase() === 'png',
        explicit: true,
      };
    }
    return {
      ok: true,
      options: [{ value: outputFormat.fixed, label: outputFormat.fixed }],
      defaultOutputFormat: outputFormat.fixed,
      hasPng: outputFormat.fixed.toLowerCase() === 'png',
      explicit: true,
    };
  }
  if (outputFormat.options.length > 0) {
    const alphaOptions = outputFormat.options.filter((opt) => isAlphaOutputFormat(opt.value));
    if (alphaOptions.length === 0) return { ok: false };
    const pngOption = alphaOptions.find((opt) => opt.value.toLowerCase() === 'png');
    const defaultOutputFormat = pngOption?.value
      ?? (outputFormat.defaultValue && alphaOptions.some((opt) => opt.value === outputFormat.defaultValue)
        ? outputFormat.defaultValue
        : alphaOptions[0]?.value);
    return {
      ok: true,
      options: alphaOptions,
      ...(defaultOutputFormat ? { defaultOutputFormat } : {}),
      hasPng: Boolean(pngOption),
      explicit: true,
    };
  }
  const allowedMimes = op.output?.allowedMimes;
  if (!Array.isArray(allowedMimes) || allowedMimes.length === 0) return { ok: false };
  if (!allowedMimes.every((mime) => typeof mime === 'string' && isAlphaOutputMime(mime))) {
    return { ok: false };
  }
  return {
    ok: true,
    options: [],
    hasPng: allowedMimes.some((mime) => (mime.split(';', 1)[0]?.trim().toLowerCase() ?? '') === 'image/png'),
    explicit: false,
  };
}

function maxResolutionRank(options: readonly ImageCutoutOption[]): number {
  let best = 0;
  for (const opt of options) {
    const raw = opt.value.trim();
    const kMatch = /^(\d+(?:\.\d+)?)\s*k$/i.exec(raw);
    if (kMatch) {
      best = Math.max(best, Number(kMatch[1]) * 1024);
      continue;
    }
    const pMatch = /^(\d+)\s*p$/i.exec(raw);
    if (pMatch) {
      best = Math.max(best, Number(pMatch[1]));
      continue;
    }
    const whMatch = /^(\d+)\s*[x×]\s*(\d+)$/i.exec(raw);
    if (whMatch) {
      best = Math.max(best, Math.max(Number(whMatch[1]), Number(whMatch[2])));
    }
  }
  return best;
}

function readParamEnum(
  params: Record<string, unknown> | undefined,
  key: 'resolution' | 'outputFormat' | 'background',
): { options: ImageCutoutOption[]; defaultValue?: string; fixed?: string; supported?: boolean } {
  const raw = params?.[key] as
    | { options?: Array<{ value?: unknown; label?: unknown }>; defaultValue?: unknown; fixed?: unknown; supported?: unknown }
    | undefined;
  if (!raw || typeof raw !== 'object') return { options: [] };
  const supported = raw.supported === false ? false : undefined;
  const options: ImageCutoutOption[] = [];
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
  const fixed = typeof raw.fixed === 'string' && raw.fixed.trim() ? raw.fixed.trim() : undefined;
  return {
    options,
    ...(defaultValue ? { defaultValue } : {}),
    ...(fixed ? { fixed } : {}),
    ...(supported === false ? { supported: false } : {}),
  };
}

function isSelectableCutoutModel(model: CatalogModelDto): boolean {
  if (model.selectable === false) return false;
  if (model.visible === false) return false;
  if (model.executionStatus === 'unsupported') return false;
  return true;
}

function supportsTransparentBackground(
  opParams: Record<string, unknown> | undefined,
  modelParams: Record<string, unknown> | undefined,
): boolean {
  const source = opParams !== undefined ? opParams : modelParams;
  const bg = readParamEnum(source, 'background');
  if (bg.supported === false) return false;
  if (bg.fixed !== undefined && bg.fixed !== 'transparent') return false;
  return bg.options.some((opt) => opt.value === 'transparent');
}

function groupSupportsOp(group: CatalogChannelGroupDto, op: OperationContractDto): boolean {
  const allowed = group.constraints?.operations;
  if (!Array.isArray(allowed)) return true;
  if (allowed.includes(op.id)) return true;
  return Array.isArray(op.aliases) && op.aliases.some((alias) => allowed.includes(alias));
}

function groupSupportsTransparentBackground(group: CatalogChannelGroupDto): boolean {
  const constraint = group.constraints?.parameters?.background;
  if (!constraint || typeof constraint !== 'object') return true;
  if (constraint.supported === false) return false;
  if (constraint.fixed !== undefined && constraint.fixed !== 'transparent') return false;
  if (Array.isArray(constraint.only) && !constraint.only.includes('transparent')) return false;
  return true;
}

function groupSupportsAlphaOutputFormat(
  group: CatalogChannelGroupDto,
  baseParamSource: Record<string, unknown> | undefined,
): boolean {
  const constraint = group.constraints?.parameters?.outputFormat;
  if (!constraint || typeof constraint !== 'object') return true;
  if (constraint.supported === false) return false;
  const declared = readParamEnum(baseParamSource, 'outputFormat');
  const hasDeclaredOptions = declared.options.length > 0;
  if (declared.fixed !== undefined) {
    if (constraint.fixed !== undefined && !Object.is(constraint.fixed, declared.fixed)) return false;
    if (Array.isArray(constraint.only) && !constraint.only.some((allowed) => Object.is(allowed, declared.fixed))) {
      return false;
    }
  }
  if (constraint.fixed !== undefined) {
    if (typeof constraint.fixed !== 'string' || !isAlphaOutputFormat(constraint.fixed)) return false;
    if (hasDeclaredOptions && !declared.options.some((opt) => Object.is(opt.value, constraint.fixed))) {
      return false;
    }
  }
  if (Array.isArray(constraint.only)) {
    const matched = hasDeclaredOptions
      ? declared.options.filter((opt) => constraint.only!.some((allowed) => Object.is(allowed, opt.value)))
      : constraint.only.filter((v): v is string => typeof v === 'string').map((value) => ({ value, label: value }));
    if (!matched.some((opt) => isAlphaOutputFormat(opt.value))) return false;
  }
  return true;
}

function selectOfficialCutoutGroup(
  model: CatalogModelDto,
  op: OperationContractDto,
  baseParamSource: Record<string, unknown> | undefined,
): { ok: true; group?: CatalogChannelGroupDto; paramSource: Record<string, unknown> | undefined; alphaFormat: Extract<AlphaOutputFormatResult, { ok: true }> } | { ok: false } {
  const groups = Array.isArray(model.channelGroups) ? model.channelGroups : [];
  if (groups.length === 0) {
    const alphaFormat = resolveAlphaOutputFormat(baseParamSource, op);
    return alphaFormat.ok ? { ok: true, paramSource: baseParamSource, alphaFormat } : { ok: false };
  }
  const eligible: Array<{
    group: CatalogChannelGroupDto;
    paramSource: Record<string, unknown> | undefined;
    alphaFormat: Extract<AlphaOutputFormatResult, { ok: true }>;
  }> = [];
  for (const group of groups) {
    if (
      !isChannelGroupAvailable(group)
      || isByokGroup(group)
      || !groupSupportsOp(group, op)
      || !groupSupportsTransparentBackground(group)
      || !groupSupportsAlphaOutputFormat(group, baseParamSource)
    ) {
      continue;
    }
    const paramSource = resolveEffectiveParamSource(baseParamSource, model.id, group);
    const alphaFormat = resolveAlphaOutputFormat(paramSource, op);
    if (!alphaFormat.ok) continue;
    eligible.push({ group, paramSource, alphaFormat });
  }
  if (eligible.length === 0) return { ok: false };
  const pngEligible = eligible.filter((item) => item.alphaFormat.hasPng);
  const pool = pngEligible.length > 0 ? pngEligible : eligible;
  const preferredGroup = findDefaultChannelGroup(pool.map((item) => item.group));
  const chosen = pool.find((item) => item.group === preferredGroup) ?? pool[0];
  return chosen ? { ok: true, ...chosen } : { ok: false };
}

interface RankedCutoutCandidate {
  resolved: ResolvedImageCutoutModel;
  hasPng: boolean;
  explicitFormat: boolean;
  maxResolution: number;
  catalogIndex: number;
}

function compareCutoutCandidates(a: RankedCutoutCandidate, b: RankedCutoutCandidate): number {
  return (
    (Number(b.hasPng) - Number(a.hasPng))
    || (Number(a.resolved.operationId !== 'image_to_image') - Number(b.resolved.operationId !== 'image_to_image'))
    || (Number(b.explicitFormat) - Number(a.explicitFormat))
    || (b.maxResolution - a.maxResolution)
    || (a.catalogIndex - b.catalogIndex)
  );
}

/**
 * List all live catalog image editing models that declare `background: 'transparent'`
 * and an alpha-capable output format (`png` / `webp`) on a listed `image_to_image`
 * or `multi_reference` operation, ranked with lossless PNG models first.
 */
export function listImageCutoutModels(
  catalog: CapabilityCatalog | null | undefined,
): ResolvedImageCutoutModel[] {
  const models = Array.isArray(catalog?.models) ? catalog.models : [];
  const ranked: RankedCutoutCandidate[] = [];

  for (const [catalogIndex, model] of models.entries()) {
    if (!model || !isSelectableCutoutModel(model)) continue;
    const ops = Array.isArray(model.operations) ? model.operations : [];
    const modelParams = model.parameters && typeof model.parameters === 'object'
      ? (model.parameters as Record<string, unknown>)
      : undefined;

    let bestForModel: RankedCutoutCandidate | null = null;
    for (const opId of CUTOUT_OP_PRIORITY) {
      const op = ops.find((candidate) => candidate.id === opId && candidate.listed !== false && candidate.output?.type === 'image');
      if (!op) continue;
      const opParams = op.parameters && typeof op.parameters === 'object'
        ? (op.parameters as Record<string, unknown>)
        : undefined;
      if (!supportsTransparentBackground(opParams, modelParams)) continue;

      const baseParamSource = mergeCutoutBaseParams(opParams, modelParams);
      const groupChoice = selectOfficialCutoutGroup(model, op, baseParamSource);
      if (!groupChoice.ok) continue;

      const { group, paramSource, alphaFormat } = groupChoice;
      const resolution = readParamEnum(paramSource, 'resolution');

      const candidate: RankedCutoutCandidate = {
        resolved: {
          modelId: model.id,
          label: model.label || model.id,
          operationId: opId,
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
          outputFormatOptions: alphaFormat.options,
          ...(alphaFormat.defaultOutputFormat ? { defaultOutputFormat: alphaFormat.defaultOutputFormat } : {}),
        },
        hasPng: alphaFormat.hasPng,
        explicitFormat: alphaFormat.explicit,
        maxResolution: maxResolutionRank(resolution.options),
        catalogIndex,
      };
      if (!bestForModel || compareCutoutCandidates(candidate, bestForModel) < 0) {
        bestForModel = candidate;
      }
    }
    if (bestForModel) ranked.push(bestForModel);
  }

  ranked.sort(compareCutoutCandidates);
  return ranked.map((item) => item.resolved);
}

export function createInitialImageCutoutDraft(
  model: ResolvedImageCutoutModel | null | undefined,
): ImageCutoutDraft {
  if (!model) return {};
  const draft: ImageCutoutDraft = {};
  if (model.defaultResolution) draft.resolution = model.defaultResolution;
  if (model.defaultOutputFormat) draft.outputFormat = model.defaultOutputFormat;
  return draft;
}

export function pruneImageCutoutDraftForModel(
  draft: ImageCutoutDraft,
  model: ResolvedImageCutoutModel | null | undefined,
): ImageCutoutDraft {
  if (!model) return {};
  const next: ImageCutoutDraft = {};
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

export function validateImageCutoutSelection(
  model: ResolvedImageCutoutModel | null | undefined,
  draft: ImageCutoutDraft,
): ImageCutoutValidationResult {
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

export function sanitizeCutoutSubjectHint(raw: string | undefined): string {
  if (typeof raw !== 'string') return '';
  return raw.replace(CONTROL_CHAR_RE, ' ').replace(/\s+/g, ' ').trim().slice(0, MAX_SUBJECT_HINT_CHARS);
}

export function buildImageCutoutPrompt(subjectHint?: string): string {
  const clean = sanitizeCutoutSubjectHint(subjectHint);
  if (!clean) return BASE_CUTOUT_PROMPT;
  return `主体重点：${clean}。${BASE_CUTOUT_PROMPT}`;
}
