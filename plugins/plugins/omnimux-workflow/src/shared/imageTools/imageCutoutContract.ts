/**
 * Pure contract for the image node `智能抠图` (`remove_background`) tool.
 *
 * Zero React/DOM/Node imports. Dynamically reads live catalog image models
 * declaring `image_to_image` or `multi_reference` with `output.type === 'image'`
 * whose background parameter admits `'transparent'`, and exposes only declared
 * `resolution` and `outputFormat` options. Never hardcodes model IDs.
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

const CONTROL_CHAR_RE = /[\x00-\x1f\x7f-\x9f\u2028\u2029]+/g;
const MAX_SUBJECT_HINT_CHARS = 120;

const BASE_CUTOUT_PROMPT =
  '完整保留主体轮廓、发丝、边缘与原始色彩光照，彻底移除背景并输出干净的透明背景，无白边、无杂色残留、无新增元素。';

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

function selectOfficialCutoutGroup(
  model: CatalogModelDto,
  op: OperationContractDto,
): { ok: true; group?: CatalogChannelGroupDto } | { ok: false } {
  const groups = Array.isArray(model.channelGroups) ? model.channelGroups : [];
  if (groups.length === 0) return { ok: true };
  const eligible = groups.filter(
    (group) => isChannelGroupAvailable(group)
      && !isByokGroup(group)
      && groupSupportsOp(group, op)
      && groupSupportsTransparentBackground(group),
  );
  if (eligible.length === 0) return { ok: false };
  const chosen = findDefaultChannelGroup(eligible) ?? eligible[0];
  return chosen ? { ok: true, group: chosen } : { ok: false };
}

/**
 * List all live catalog image editing models that declare `background: 'transparent'`
 * on a listed `image_to_image` or `multi_reference` operation.
 */
export function listImageCutoutModels(
  catalog: CapabilityCatalog | null | undefined,
): ResolvedImageCutoutModel[] {
  const models = Array.isArray(catalog?.models) ? catalog.models : [];
  const results: ResolvedImageCutoutModel[] = [];

  for (const model of models) {
    if (!model || !isSelectableCutoutModel(model)) continue;
    const ops = Array.isArray(model.operations) ? model.operations : [];
    const modelParams = model.parameters && typeof model.parameters === 'object'
      ? (model.parameters as Record<string, unknown>)
      : undefined;

    let resolved: ResolvedImageCutoutModel | null = null;
    for (const opId of CUTOUT_OP_PRIORITY) {
      const op = ops.find((candidate) => candidate.id === opId && candidate.listed !== false && candidate.output?.type === 'image');
      if (!op) continue;
      const opParams = op.parameters && typeof op.parameters === 'object'
        ? (op.parameters as Record<string, unknown>)
        : undefined;
      if (!supportsTransparentBackground(opParams, modelParams)) continue;

      const groupChoice = selectOfficialCutoutGroup(model, op);
      if (!groupChoice.ok) continue;

      const baseParamSource = opParams !== undefined ? opParams : modelParams;
      const group = groupChoice.group;
      const paramSource = baseParamSource && group?.constraints?.parameters
        ? (narrowModelByLineConstraints(
          { id: model.id, parameters: baseParamSource },
          model.id,
          group.constraints,
        ).parameters ?? baseParamSource)
        : baseParamSource;
      const resolution = readParamEnum(paramSource, 'resolution');
      const outputFormat = readParamEnum(paramSource, 'outputFormat');
      const pngOption = outputFormat.options.find((opt) => opt.value.toLowerCase() === 'png');
      const defaultOutputFormat = pngOption?.value ?? outputFormat.defaultValue;

      resolved = {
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
        outputFormatOptions: outputFormat.options,
        ...(defaultOutputFormat ? { defaultOutputFormat } : {}),
      };
      break;
    }

    if (resolved) results.push(resolved);
  }
  return results;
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
