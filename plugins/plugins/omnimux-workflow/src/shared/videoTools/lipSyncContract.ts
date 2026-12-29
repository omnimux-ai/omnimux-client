/**
 * Pure contract for the cloud lip-sync (`digital_human`) shortcut entry points.
 *
 * Zero React/DOM/Node imports. Reads live catalog models serving `digital_human`
 * with both `image` and `audio` input slots and never fabricates undeclared params.
 */

import type { CapabilityCatalog } from '../api.ts';
import {
  listCloudVideoModelsForOperation,
  type ResolvedCloudVideoModel,
} from './cloudVideoToolCatalog.ts';

export interface LipSyncOption {
  value: string;
  label: string;
}

export interface LipSyncDurationRange {
  min?: number;
  max?: number;
  step?: number;
  defaultValue?: number;
  integer: boolean;
}

export interface LipSyncSchema {
  resolution: LipSyncOption[];
  aspectRatio: LipSyncOption[];
  durationOptions: Array<{ value: string; label: string; numeric?: number }>;
  durationRange: LipSyncDurationRange | null;
}

export interface LipSyncDraft {
  resolution?: string;
  aspectRatio?: string;
  duration?: string;
}

export interface LipSyncInputSlotSpec {
  slot: string;
  role: string;
}

export interface LipSyncCanvasCandidate {
  nodeId: string;
  materialType: 'image' | 'audio';
  label: string;
  previewUrl?: string;
  durationSeconds?: number;
  width?: number;
  height?: number;
}

export type LipSyncValidationResult =
  | { ok: true; params: Record<string, string | number> }
  | {
      ok: false;
      field?: 'resolution' | 'aspectRatio' | 'duration';
      reason: 'no_model' | 'invalid_option' | 'invalid_number' | 'not_integer' | 'out_of_range';
      min?: number;
      max?: number;
    };

function readEnumOptions(
  source: Record<string, unknown> | undefined,
  key: string,
): LipSyncOption[] {
  const raw = source?.[key] as
    | { options?: Array<{ value?: unknown; label?: unknown }> }
    | undefined;
  if (!raw || !Array.isArray(raw.options)) return [];
  const results: LipSyncOption[] = [];
  for (const item of raw.options) {
    if (!item || typeof item.value !== 'string' || !item.value.trim()) continue;
    const value = item.value.trim();
    const label = typeof item.label === 'string' && item.label.trim() ? item.label.trim() : value;
    results.push({ value, label });
  }
  return results;
}

function readDurationOptions(
  source: Record<string, unknown> | undefined,
): Array<{ value: string; label: string; numeric?: number }> {
  const raw = source?.duration as
    | { options?: Array<{ value?: unknown; label?: unknown }> }
    | undefined;
  if (!raw || !Array.isArray(raw.options)) return [];
  const results: Array<{ value: string; label: string; numeric?: number }> = [];
  for (const item of raw.options) {
    if (!item) continue;
    if (typeof item.value === 'number' && Number.isFinite(item.value)) {
      const value = String(item.value);
      const label = typeof item.label === 'string' && item.label.trim() ? item.label.trim() : `${value}s`;
      results.push({ value, label, numeric: item.value });
    } else if (typeof item.value === 'string' && item.value.trim()) {
      const value = item.value.trim();
      const num = Number(value);
      const label = typeof item.label === 'string' && item.label.trim() ? item.label.trim() : value;
      results.push({ value, label, ...(Number.isFinite(num) ? { numeric: num } : {}) });
    }
  }
  return results;
}

function readDurationRange(
  source: Record<string, unknown> | undefined,
): LipSyncDurationRange | null {
  const raw = source?.duration as
    | { type?: unknown; range?: { min?: unknown; max?: unknown; step?: unknown }; defaultValue?: unknown }
    | undefined;
  if (!raw || typeof raw !== 'object' || Array.isArray((raw as { options?: unknown }).options)) return null;
  const rawRange = raw.range && typeof raw.range === 'object' ? raw.range : undefined;
  const min = typeof rawRange?.min === 'number' && Number.isFinite(rawRange.min) ? rawRange.min : undefined;
  const max = typeof rawRange?.max === 'number' && Number.isFinite(rawRange.max) ? rawRange.max : undefined;
  const step = typeof rawRange?.step === 'number' && Number.isFinite(rawRange.step) && rawRange.step > 0
    ? rawRange.step
    : undefined;
  const defaultValue = typeof raw.defaultValue === 'number' && Number.isFinite(raw.defaultValue)
    ? raw.defaultValue
    : undefined;
  if (min === undefined && max === undefined && raw.type !== 'integer' && raw.type !== 'number') return null;
  return {
    ...(min !== undefined ? { min } : {}),
    ...(max !== undefined ? { max } : {}),
    ...(step !== undefined ? { step } : {}),
    ...(defaultValue !== undefined ? { defaultValue } : {}),
    integer: raw.type === 'integer' || (step !== undefined && Number.isInteger(step)),
  };
}

/** List all live catalog video models capable of `digital_human` with image + audio inputs. */
export function listLipSyncModels(
  catalog: CapabilityCatalog | null | undefined,
): ResolvedCloudVideoModel[] {
  return listCloudVideoModelsForOperation(catalog, 'digital_human');
}

/** Resolve declared image & audio slot names/roles for pinned `slotBindings`. */
export function resolveLipSyncInputSlots(
  model: ResolvedCloudVideoModel | null | undefined,
): { imageSlot: LipSyncInputSlotSpec; audioSlot: LipSyncInputSlotSpec } {
  const inputs = Array.isArray(model?.operationInputs) ? model!.operationInputs! : [];
  const img = inputs.find((s) => s.type === 'image');
  const aud = inputs.find((s) => s.type === 'audio');
  return {
    imageSlot: {
      slot: typeof img?.slot === 'string' && img.slot.trim() ? img.slot.trim() : 'reference_image',
      role: typeof img?.role === 'string' && img.role.trim() ? img.role.trim() : 'reference',
    },
    audioSlot: {
      slot: typeof aud?.slot === 'string' && aud.slot.trim() ? aud.slot.trim() : 'reference_audio',
      role: typeof aud?.role === 'string' && aud.role.trim() ? aud.role.trim() : 'reference',
    },
  };
}

/** Extract declared-only parameters for the selected lip-sync model. */
export function extractLipSyncSchema(
  model: ResolvedCloudVideoModel | null | undefined,
): LipSyncSchema {
  const raw = model?.operationParameters && typeof model.operationParameters === 'object'
    ? model.operationParameters
    : undefined;
  return {
    resolution: readEnumOptions(raw, 'resolution'),
    aspectRatio: readEnumOptions(raw, 'aspectRatio'),
    durationOptions: readDurationOptions(raw),
    durationRange: readDurationRange(raw),
  };
}

/** Pick a clamped duration string based on driving audio duration when available. */
export function suggestLipSyncDuration(
  schema: LipSyncSchema,
  audioDurationSeconds?: number,
  declaredDefault?: unknown,
): string | undefined {
  const hasAudioDur = typeof audioDurationSeconds === 'number' && Number.isFinite(audioDurationSeconds) && audioDurationSeconds > 0;
  if (schema.durationRange) {
    const { min, max, integer } = schema.durationRange;
    const rawTarget = hasAudioDur
      ? (integer ? Math.ceil(audioDurationSeconds!) : Number(audioDurationSeconds!.toFixed(1)))
      : (typeof declaredDefault === 'number' && Number.isFinite(declaredDefault)
          ? declaredDefault
          : schema.durationRange.defaultValue);
    if (rawTarget === undefined || !Number.isFinite(rawTarget)) return undefined;
    let clamped = rawTarget;
    if (min !== undefined) clamped = Math.max(min, clamped);
    if (max !== undefined) clamped = Math.min(max, clamped);
    return String(integer ? Math.round(clamped) : clamped);
  }
  if (schema.durationOptions.length > 0) {
    if (hasAudioDur) {
      const numericOpts = schema.durationOptions.filter((o) => typeof o.numeric === 'number');
      if (numericOpts.length > 0) {
        let best = numericOpts[0]!;
        let bestDiff = Math.abs(best.numeric! - audioDurationSeconds!);
        for (let i = 1; i < numericOpts.length; i += 1) {
          const cand = numericOpts[i]!;
          const diff = Math.abs(cand.numeric! - audioDurationSeconds!);
          if (diff < bestDiff) {
            best = cand;
            bestDiff = diff;
          }
        }
        return best.value;
      }
    }
    if (declaredDefault !== undefined) {
      const defStr = String(declaredDefault);
      if (schema.durationOptions.some((o) => o.value === defStr)) return defStr;
    }
    return schema.durationOptions[0]?.value;
  }
  return undefined;
}

export function createInitialLipSyncDraft(
  model: ResolvedCloudVideoModel | null | undefined,
  audioDurationSeconds?: number,
): LipSyncDraft {
  if (!model) return {};
  const schema = extractLipSyncSchema(model);
  const draft: LipSyncDraft = {};

  const defRes = typeof model.defaultParams.resolution === 'string' ? model.defaultParams.resolution.trim() : '';
  if (defRes && schema.resolution.some((o) => o.value === defRes)) {
    draft.resolution = defRes;
  } else if (schema.resolution.some((o) => o.value === '768p')) {
    draft.resolution = '768p';
  } else if (schema.resolution[0]) {
    draft.resolution = schema.resolution[0].value;
  }

  const defAspect = typeof model.defaultParams.aspectRatio === 'string' ? model.defaultParams.aspectRatio.trim() : '';
  if (defAspect && schema.aspectRatio.some((o) => o.value === defAspect)) {
    draft.aspectRatio = defAspect;
  } else if (schema.aspectRatio.some((o) => o.value === '16:9')) {
    draft.aspectRatio = '16:9';
  } else if (schema.aspectRatio[0]) {
    draft.aspectRatio = schema.aspectRatio[0].value;
  }

  const dur = suggestLipSyncDuration(schema, audioDurationSeconds, model.defaultParams.duration);
  if (dur !== undefined) draft.duration = dur;

  return draft;
}

export function pruneLipSyncDraftForModel(
  draft: LipSyncDraft,
  model: ResolvedCloudVideoModel | null | undefined,
  audioDurationSeconds?: number,
  options?: { preserveDuration?: boolean },
): LipSyncDraft {
  if (!model) return {};
  const preserveDuration = options?.preserveDuration !== false;
  const schema = extractLipSyncSchema(model);
  const initial = createInitialLipSyncDraft(model, audioDurationSeconds);
  const next: LipSyncDraft = {};
  if (draft.resolution && schema.resolution.some((o) => o.value === draft.resolution)) {
    next.resolution = draft.resolution;
  } else if (initial.resolution) {
    next.resolution = initial.resolution;
  }
  if (draft.aspectRatio && schema.aspectRatio.some((o) => o.value === draft.aspectRatio)) {
    next.aspectRatio = draft.aspectRatio;
  } else if (initial.aspectRatio) {
    next.aspectRatio = initial.aspectRatio;
  }
  if (preserveDuration && draft.duration && schema.durationOptions.some((o) => o.value === draft.duration)) {
    next.duration = draft.duration;
  } else if (preserveDuration && draft.duration && schema.durationRange) {
    const parsed = Number(draft.duration.trim());
    const validNum = Number.isFinite(parsed);
    const validInt = !schema.durationRange.integer || Number.isInteger(parsed);
    const aboveMin = schema.durationRange.min === undefined || parsed >= schema.durationRange.min;
    const belowMax = schema.durationRange.max === undefined || parsed <= schema.durationRange.max;
    if (validNum && validInt && aboveMin && belowMax) {
      next.duration = draft.duration;
    } else if (initial.duration) {
      next.duration = initial.duration;
    }
  } else if (preserveDuration && draft.duration === '') {
    next.duration = '';
  } else if (initial.duration) {
    next.duration = initial.duration;
  }
  return next;
}

export function validateLipSyncSelection(
  model: ResolvedCloudVideoModel | null | undefined,
  draft: LipSyncDraft,
): LipSyncValidationResult {
  if (!model) return { ok: false, reason: 'no_model' };
  const schema = extractLipSyncSchema(model);
  const params: Record<string, string | number> = {};

  const res = typeof draft.resolution === 'string' ? draft.resolution.trim() : '';
  if (res) {
    if (!schema.resolution.some((o) => o.value === res)) {
      return { ok: false, field: 'resolution', reason: 'invalid_option' };
    }
    params.resolution = res;
  }

  const aspect = typeof draft.aspectRatio === 'string' ? draft.aspectRatio.trim() : '';
  if (aspect) {
    if (!schema.aspectRatio.some((o) => o.value === aspect)) {
      return { ok: false, field: 'aspectRatio', reason: 'invalid_option' };
    }
    params.aspectRatio = aspect;
  }

  const durText = typeof draft.duration === 'string' ? draft.duration.trim() : '';
  if (durText) {
    if (schema.durationOptions.length > 0) {
      const matched = schema.durationOptions.find((o) => o.value === durText);
      if (!matched) {
        return { ok: false, field: 'duration', reason: 'invalid_option' };
      }
      params.duration = matched.numeric !== undefined ? matched.numeric : matched.value;
    } else if (schema.durationRange) {
      const parsed = Number(durText);
      if (!Number.isFinite(parsed)) {
        return { ok: false, field: 'duration', reason: 'invalid_number' };
      }
      if (schema.durationRange.integer && !Number.isInteger(parsed)) {
        return { ok: false, field: 'duration', reason: 'not_integer' };
      }
      if (
        (schema.durationRange.min !== undefined && parsed < schema.durationRange.min)
        || (schema.durationRange.max !== undefined && parsed > schema.durationRange.max)
      ) {
        return {
          ok: false,
          field: 'duration',
          reason: 'out_of_range',
          ...(schema.durationRange.min !== undefined ? { min: schema.durationRange.min } : {}),
          ...(schema.durationRange.max !== undefined ? { max: schema.durationRange.max } : {}),
        };
      }
      params.duration = parsed;
    } else {
      return { ok: false, field: 'duration', reason: 'invalid_option' };
    }
  }

  return { ok: true, params };
}

function readReadyMediaUrl(data: Record<string, unknown>): string {
  for (const key of ['previewUrl', 'mediaUrl', 'realPath', 'relativePath', 'audioPath'] as const) {
    const val = data[key];
    if (typeof val === 'string' && val.trim()) return val.trim();
  }
  const assets = Array.isArray(data.mediaAssets) ? data.mediaAssets : [];
  const firstUrl = assets[0] && typeof assets[0] === 'object' ? (assets[0] as { url?: unknown }).url : undefined;
  return typeof firstUrl === 'string' && firstUrl.trim() ? firstUrl.trim() : '';
}

export function isReadyLipSyncMediaNode(
  node: { type?: string; data?: Record<string, unknown> } | null | undefined,
  kind: 'image' | 'audio',
): boolean {
  if (!node || node.type !== 'material') return false;
  const data = node.data;
  if (!data || data.materialType !== kind) return false;
  const status = typeof data.status === 'string' ? data.status : '';
  const execStatus = typeof data.executionStatus === 'string' ? data.executionStatus : '';
  if (data.isMissing === true || status === 'offline' || status === 'generating' || status === 'failed') return false;
  if (execStatus === 'running' || execStatus === 'error') return false;
  return Boolean(readReadyMediaUrl(data));
}

export function toLipSyncCandidate(
  node: { id: string; type?: string; data?: Record<string, unknown> },
  kind: 'image' | 'audio',
): LipSyncCanvasCandidate | null {
  if (!isReadyLipSyncMediaNode(node, kind)) return null;
  const data = node.data ?? {};
  const label =
    (typeof data.label === 'string' && data.label.trim())
    || (typeof data.title === 'string' && data.title.trim())
    || node.id;
  const mediaUrl = readReadyMediaUrl(data);
  const previewUrl =
    kind === 'image'
      ? (typeof data.previewUrl === 'string' && data.previewUrl.trim() ? data.previewUrl.trim() : mediaUrl)
      : undefined;
  const rawDur = Number(data.duration ?? data.durationSeconds ?? data.durationSec);
  const durationSeconds = Number.isFinite(rawDur) && rawDur > 0 ? rawDur : undefined;
  const dims = data.dimensions && typeof data.dimensions === 'object'
    ? (data.dimensions as { width?: unknown; height?: unknown })
    : undefined;
  const width = typeof dims?.width === 'number' && Number.isFinite(dims.width) && dims.width > 0 ? dims.width : undefined;
  const height = typeof dims?.height === 'number' && Number.isFinite(dims.height) && dims.height > 0 ? dims.height : undefined;

  return {
    nodeId: node.id,
    materialType: kind,
    label,
    ...(previewUrl ? { previewUrl } : {}),
    ...(durationSeconds !== undefined ? { durationSeconds } : {}),
    ...(width !== undefined ? { width } : {}),
    ...(height !== undefined ? { height } : {}),
  };
}

export function listCanvasLipSyncCandidates(
  nodes: ReadonlyArray<{ id: string; type?: string; position?: { x: number; y: number }; data?: Record<string, unknown> }>,
  kind: 'image' | 'audio',
): LipSyncCanvasCandidate[] {
  const ready = nodes.filter((node) => isReadyLipSyncMediaNode(node, kind));
  ready.sort((a, b) => {
    const ay = Number.isFinite(a.position?.y) ? a.position!.y : 0;
    const by = Number.isFinite(b.position?.y) ? b.position!.y : 0;
    if (Math.abs(ay - by) > 24) return ay - by;
    const ax = Number.isFinite(a.position?.x) ? a.position!.x : 0;
    const bx = Number.isFinite(b.position?.x) ? b.position!.x : 0;
    if (ax !== bx) return ax - bx;
    return a.id.localeCompare(b.id);
  });
  return ready.map((node) => toLipSyncCandidate(node, kind)!).filter(Boolean);
}
