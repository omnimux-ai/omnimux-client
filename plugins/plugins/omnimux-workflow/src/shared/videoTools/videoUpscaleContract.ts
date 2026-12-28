/**
 * Pure contract for the video node `高清放大` (`hd-upscale`) tool.
 *
 * Zero React/DOM/Node imports. Reads live catalog models serving `video_upscale`
 * and exposes only parameters explicitly declared in `operationParameters`.
 */

import type { CapabilityCatalog } from '../api.ts';
import {
  listCloudVideoModelsForOperation,
  type ResolvedCloudVideoModel,
} from './cloudVideoToolCatalog.ts';

export const VIDEO_UPSCALE_PARAM_KEYS = [
  'resolution',
  'resolutionLimit',
  'enhanceStyle',
  'scene',
  'bitrateLevel',
  'fps',
  'bitrate',
] as const;

export type VideoUpscaleParamKey = (typeof VIDEO_UPSCALE_PARAM_KEYS)[number];

export interface VideoUpscaleOption {
  value: string;
  label: string;
}

export interface VideoUpscaleNumericField {
  min?: number;
  max?: number;
  integer: boolean;
}

export interface VideoUpscaleSchema {
  resolution: VideoUpscaleOption[];
  resolutionLimit: VideoUpscaleNumericField | null;
  enhanceStyle: VideoUpscaleOption[];
  scene: VideoUpscaleOption[];
  bitrateLevel: VideoUpscaleOption[];
  fps: VideoUpscaleNumericField | null;
  bitrate: VideoUpscaleNumericField | null;
}

export interface VideoUpscaleDraft {
  resolution?: string;
  resolutionLimit?: string;
  enhanceStyle?: string;
  scene?: string;
  bitrateLevel?: string;
  fps?: string;
  bitrate?: string;
}

export type VideoUpscaleValidationResult =
  | { ok: true; params: Record<string, string | number> }
  | {
    ok: false;
    field?: VideoUpscaleParamKey;
    reason:
      | 'no_model'
      | 'resolution_conflict'
      | 'invalid_option'
      | 'invalid_number'
      | 'not_integer'
      | 'out_of_range';
    min?: number;
    max?: number;
  };

function readEnumOptions(
  source: Record<string, unknown> | undefined,
  key: string,
): VideoUpscaleOption[] {
  const raw = source?.[key] as
    | { options?: Array<{ value?: unknown; label?: unknown }> }
    | undefined;
  if (!raw || !Array.isArray(raw.options)) return [];
  const results: VideoUpscaleOption[] = [];
  for (const item of raw.options) {
    if (!item || typeof item.value !== 'string' || !item.value.trim()) continue;
    const value = item.value.trim();
    const label = typeof item.label === 'string' && item.label.trim() ? item.label.trim() : value;
    results.push({ value, label });
  }
  return results;
}

function readNumericField(
  source: Record<string, unknown> | undefined,
  key: string,
): VideoUpscaleNumericField | null {
  const raw = source?.[key] as
    | { type?: unknown; range?: { min?: unknown; max?: unknown } }
    | undefined;
  if (!raw || typeof raw !== 'object') return null;
  const hasNumericType = raw.type === 'integer' || raw.type === 'number';
  const rawRange = raw.range && typeof raw.range === 'object' ? raw.range : undefined;
  const min = typeof rawRange?.min === 'number' && Number.isFinite(rawRange.min)
    ? rawRange.min
    : undefined;
  const max = typeof rawRange?.max === 'number' && Number.isFinite(rawRange.max)
    ? rawRange.max
    : undefined;
  if (!hasNumericType && min === undefined && max === undefined) return null;
  return {
    ...(min !== undefined ? { min } : {}),
    ...(max !== undefined ? { max } : {}),
    integer: raw.type === 'integer',
  };
}

/**
 * List all live catalog models that currently serve `video_upscale`.
 */
export function listVideoUpscaleModels(
  catalog: CapabilityCatalog | null | undefined,
): ResolvedCloudVideoModel[] {
  return listCloudVideoModelsForOperation(catalog, 'video_upscale');
}

/**
 * Project declared-only parameter metadata for the selected `video_upscale` model.
 * Never fabricates fallback enum options or numeric bounds.
 */
export function extractVideoUpscaleSchema(
  model: ResolvedCloudVideoModel | null | undefined,
): VideoUpscaleSchema {
  const raw = model?.operationParameters && typeof model.operationParameters === 'object'
    ? model.operationParameters
    : undefined;
  return {
    resolution: readEnumOptions(raw, 'resolution'),
    resolutionLimit: readNumericField(raw, 'resolutionLimit'),
    enhanceStyle: readEnumOptions(raw, 'enhanceStyle'),
    scene: readEnumOptions(raw, 'scene'),
    bitrateLevel: readEnumOptions(raw, 'bitrateLevel'),
    fps: readNumericField(raw, 'fps'),
    bitrate: readNumericField(raw, 'bitrate'),
  };
}

/**
 * Build initial draft for a newly selected model without inventing optional values.
 * Picks a declared `defaultParams.resolution` when present, else leaves unset.
 */
export function createInitialVideoUpscaleDraft(
  model: ResolvedCloudVideoModel | null | undefined,
): VideoUpscaleDraft {
  if (!model) return {};
  const schema = extractVideoUpscaleSchema(model);
  const declaredDefault = typeof model.defaultParams.resolution === 'string'
    ? model.defaultParams.resolution.trim()
    : '';
  if (declaredDefault && schema.resolution.some((opt) => opt.value === declaredDefault)) {
    return { resolution: declaredDefault };
  }
  return {};
}

/**
 * Drop draft keys that are not declared by the target model's schema.
 */
export function pruneVideoUpscaleDraftForModel(
  draft: VideoUpscaleDraft,
  model: ResolvedCloudVideoModel | null | undefined,
): VideoUpscaleDraft {
  if (!model) return {};
  const schema = extractVideoUpscaleSchema(model);
  const next: VideoUpscaleDraft = {};
  if (draft.resolution && schema.resolution.some((o) => o.value === draft.resolution)) {
    next.resolution = draft.resolution;
  }
  if (draft.resolutionLimit && schema.resolutionLimit) {
    next.resolutionLimit = draft.resolutionLimit;
  }
  if (draft.enhanceStyle && schema.enhanceStyle.some((o) => o.value === draft.enhanceStyle)) {
    next.enhanceStyle = draft.enhanceStyle;
  }
  if (draft.scene && schema.scene.some((o) => o.value === draft.scene)) {
    next.scene = draft.scene;
  }
  if (draft.bitrateLevel && schema.bitrateLevel.some((o) => o.value === draft.bitrateLevel)) {
    next.bitrateLevel = draft.bitrateLevel;
  }
  if (draft.fps && schema.fps) {
    next.fps = draft.fps;
  }
  if (draft.bitrate && schema.bitrate) {
    next.bitrate = draft.bitrate;
  }
  if (next.resolution && next.resolutionLimit) {
    delete next.resolutionLimit;
  }
  return next;
}

/**
 * Validate user draft against the live model's declared `video_upscale` schema.
 * Unset/empty optional fields are omitted completely from the returned `params`.
 */
export function validateVideoUpscaleSelection(
  model: ResolvedCloudVideoModel | null | undefined,
  draft: VideoUpscaleDraft,
): VideoUpscaleValidationResult {
  if (!model) return { ok: false, reason: 'no_model' };
  const schema = extractVideoUpscaleSchema(model);
  const params: Record<string, string | number> = {};

  const rawRes = typeof draft.resolution === 'string' ? draft.resolution.trim() : '';
  const rawLimit = typeof draft.resolutionLimit === 'string' ? draft.resolutionLimit.trim() : '';
  if (rawRes && rawLimit) {
    return { ok: false, field: 'resolutionLimit', reason: 'resolution_conflict' };
  }

  const checkEnum = (key: 'resolution' | 'enhanceStyle' | 'scene' | 'bitrateLevel', raw: string | undefined): VideoUpscaleValidationResult | null => {
    const val = typeof raw === 'string' ? raw.trim() : '';
    if (!val) return null;
    const allowed = schema[key];
    if (!allowed.some((opt) => opt.value === val)) {
      return { ok: false, field: key, reason: 'invalid_option' };
    }
    params[key] = val;
    return null;
  };

  const checkNumber = (key: 'resolutionLimit' | 'fps' | 'bitrate', raw: string | undefined): VideoUpscaleValidationResult | null => {
    const text = typeof raw === 'string' ? raw.trim() : '';
    if (!text) return null;
    const spec = schema[key];
    if (!spec) return { ok: false, field: key, reason: 'invalid_option' };
    const parsed = Number(text);
    if (!Number.isFinite(parsed)) {
      return { ok: false, field: key, reason: 'invalid_number' };
    }
    if (spec.integer && !Number.isInteger(parsed)) {
      return { ok: false, field: key, reason: 'not_integer' };
    }
    if ((spec.min !== undefined && parsed < spec.min) || (spec.max !== undefined && parsed > spec.max)) {
      return {
        ok: false,
        field: key,
        reason: 'out_of_range',
        ...(spec.min !== undefined ? { min: spec.min } : {}),
        ...(spec.max !== undefined ? { max: spec.max } : {}),
      };
    }
    params[key] = parsed;
    return null;
  };

  const checks = [
    checkEnum('resolution', draft.resolution),
    checkNumber('resolutionLimit', draft.resolutionLimit),
    checkEnum('enhanceStyle', draft.enhanceStyle),
    checkEnum('scene', draft.scene),
    checkEnum('bitrateLevel', draft.bitrateLevel),
    checkNumber('fps', draft.fps),
    checkNumber('bitrate', draft.bitrate),
  ];
  for (const err of checks) {
    if (err) return err;
  }

  return { ok: true, params };
}
