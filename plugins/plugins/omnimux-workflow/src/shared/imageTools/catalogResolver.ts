import type {
  CapabilityCatalog,
  CatalogModelDto,
  OperationContractDto,
} from '../api.ts';
import type { ResolvedImageEditModel } from './types.ts';

const IMAGE_EDIT_OP_PRIORITY: readonly ('image_to_image' | 'multi_reference')[] = [
  'image_to_image',
  'multi_reference',
];

function readParamOptions(
  source: Record<string, unknown> | undefined,
  key: string,
): { options: Array<{ value: string; label: string }>; defaultValue?: string } {
  const raw = source?.[key] as
    | { options?: Array<{ value?: unknown; label?: unknown }>; defaultValue?: unknown }
    | undefined;
  if (!raw || !Array.isArray(raw.options)) return { options: [] };
  const options: Array<{ value: string; label: string }> = [];
  for (const item of raw.options) {
    if (!item || typeof item.value !== 'string' || !item.value.trim()) continue;
    const value = item.value.trim();
    const label = typeof item.label === 'string' && item.label.trim() ? item.label.trim() : value;
    options.push({ value, label });
  }
  const defaultValue = typeof raw.defaultValue === 'string' && raw.defaultValue.trim()
    ? raw.defaultValue.trim()
    : undefined;
  return { options, defaultValue };
}

function readMaxReferences(op: OperationContractDto): number | null {
  let max: number | null = 0;
  for (const slot of op.inputs ?? []) {
    if (slot.type !== 'image') continue;
    if (slot.max === null) return null;
    if (typeof slot.max === 'number' && Number.isFinite(slot.max)) {
      max = max === null ? null : Math.max(max, slot.max);
    }
  }
  return max;
}

function buildCandidate(model: CatalogModelDto, op: OperationContractDto): ResolvedImageEditModel {
  const opParams = op.parameters && typeof op.parameters === 'object'
    ? (op.parameters as Record<string, unknown>)
    : undefined;
  const modelParams = model.parameters && typeof model.parameters === 'object'
    ? (model.parameters as Record<string, unknown>)
    : undefined;

  const opAspect = readParamOptions(opParams, 'aspectRatio');
  const modelAspect = readParamOptions(modelParams, 'aspectRatio');
  const aspect = opAspect.options.length > 0 ? opAspect : modelAspect;

  const opRes = readParamOptions(opParams, 'resolution');
  const modelRes = readParamOptions(modelParams, 'resolution');
  const opSize = readParamOptions(opParams, 'size');
  const res = opRes.options.length > 0
    ? opRes
    : modelRes.options.length > 0
      ? modelRes
      : opSize;

  return {
    modelId: model.id,
    label: model.label || model.id,
    operationId: op.id as 'image_to_image' | 'multi_reference',
    maxReferences: readMaxReferences(op),
    aspectRatioOptions: aspect.options,
    ...(aspect.defaultValue ? { defaultAspectRatio: aspect.defaultValue } : {}),
    resolutionOptions: res.options,
    ...(res.defaultValue ? { defaultResolution: res.defaultValue } : {}),
  };
}

function isSelectableImageModel(model: CatalogModelDto): boolean {
  if (model.selectable === false) return false;
  if (model.executionStatus === 'unsupported') return false;
  return true;
}

/**
 * List all live catalog image models that declare image_to_image or
 * multi_reference. Never hardcodes model IDs or invents unsupported options.
 */
export function listImageEditModels(
  catalog: CapabilityCatalog | null | undefined,
): ResolvedImageEditModel[] {
  const models = Array.isArray(catalog?.models) ? catalog.models : [];
  const results: ResolvedImageEditModel[] = [];

  for (const model of models) {
    if (!model || !isSelectableImageModel(model)) continue;
    const ops = Array.isArray(model.operations) ? model.operations : [];
    const matchedOp = IMAGE_EDIT_OP_PRIORITY
      .map((opId) => ops.find((op) => op.id === opId && op.listed !== false && op.output?.type === 'image'))
      .find(Boolean);
    if (!matchedOp) continue;
    results.push(buildCandidate(model, matchedOp));
  }
  return results;
}

/**
 * Resolve one live image editing model from the catalog, honoring an optional
 * preferred modelId and falling back to the catalog's default image model.
 */
export function resolveImageEditModel(
  catalog: CapabilityCatalog | null | undefined,
  preferredModelId?: string | null,
): ResolvedImageEditModel | null {
  const candidates = listImageEditModels(catalog);
  if (candidates.length === 0) return null;
  if (preferredModelId) {
    const exact = candidates.find((item) => item.modelId === preferredModelId);
    if (exact) return exact;
  }
  const catalogDefault = catalog?.defaults?.image;
  if (catalogDefault) {
    const def = candidates.find((item) => item.modelId === catalogDefault);
    if (def) return def;
  }
  return candidates[0] ?? null;
}

/**
 * Snap a desired aspect ratio string to a value actually declared by the model.
 * Returns undefined when the model declares no matching option.
 */
export function snapAspectRatioToModel(
  desired: string | undefined,
  options: ReadonlyArray<{ value: string }>,
): string | undefined {
  if (options.length === 0) return undefined;
  if (desired) {
    const exact = options.find((opt) => opt.value === desired);
    if (exact) return exact.value;
    const ratio = parseRatio(desired);
    if (ratio !== null) {
      let best: { value: string; diff: number } | null = null;
      for (const opt of options) {
        const candidate = parseRatio(opt.value);
        if (candidate === null) continue;
        const diff = Math.abs(candidate - ratio);
        if (!best || diff < best.diff) {
          best = { value: opt.value, diff };
        }
      }
      if (best) return best.value;
    }
  }
  return options[0]?.value;
}

function parseRatio(raw: string): number | null {
  const parts = raw.split(':');
  if (parts.length !== 2) return null;
  const w = Number(parts[0]);
  const h = Number(parts[1]);
  if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) return null;
  return w / h;
}
