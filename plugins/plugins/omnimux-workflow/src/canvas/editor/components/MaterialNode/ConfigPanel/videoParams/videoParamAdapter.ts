/**
 * Contract-driven video parameter resolution and validation.
 *
 * Model declarations provide the base schema. The selected operation may
 * replace individual fields (for example Seedance edit requires adaptive / -1).
 */

import type {
  CapabilityCatalog,
  CapabilityModelItem,
  CatalogChannelGroupDto,
  ModelParameterSchema,
} from '../../../../../../shared/api.ts';
import type { LineConstraints } from '../../../../../../shared/validation/lineConstraints.ts';
import {
  applyEffectiveVideoDefaults,
  effectiveVideoOperations,
  formatRequiredParameterLabel,
  requiredEffectiveVideoParameter,
  resolveEffectiveVideoOperation,
} from '../../../../../../shared/validation/lineConstraints.ts';
import { resolveOperationLabel } from '../../../../../../shared/validation/operationLabels.ts';
import {
  buildEffectiveOpsUiState,
  buildUiUpstreamFingerprint,
  readPreferredOperationId,
  type EffectiveOpsUiState,
  type OperationUiOption,
  type UpstreamMediaSnapshot,
} from '../../../../../../shared/validation/operationUi.ts';
import { findDeclaredParameterFailure } from '../../../../../../shared/validation/declaredParameterValidation.ts';
import type { InputAssignment } from '../../../../../../shared/validation/inputAssignment.ts';
import { buildInputCapability } from '../../../../../../shared/validation/inputCapability.ts';
import { resolveGenerationPrompt } from '../../../../../../shared/graph/generationPrompt.ts';
import {
  isNumberedMediaType,
  measurePromptDisplayLength,
  type PromptRefLocale,
  type PromptRefResolveEntry,
} from '../../../../../../shared/graph/promptRefFormat.ts';
import { mergeVideoParameterSchema, normalizeVideoParamsForSchema } from '../../../../../../shared/validation/videoParamNormalization.ts';
import type { EffectiveVideoParams, VideoNodeParams } from './types.ts';

const BOOLEAN_FIELDS = [
  ['sound', '声音'],
  ['watermark', '水印'],
  ['returnLastFrame', '返回尾帧'],
  ['webSearch', '联网搜索'],
  ['nsfwCheck', '内容审核'],
] as const;

const ENUM_FIELDS = [
  ['outputFormat', '输出格式'],
  ['referenceTaskType', '参考任务类型'],
  ['generationType', '生成类型'],
] as const;

export interface ResolveEffectiveVideoParamsArgs {
  params: VideoNodeParams | undefined;
  schema: ModelParameterSchema | undefined;
  modelItem: CapabilityModelItem | undefined;
  catalog?: CapabilityCatalog | null;
  lineConstraints?: LineConstraints | null;
  /** Undefined uses the legacy catalog. Null denotes a managed video with no selected group. */
  effectiveVideoGroup?: CatalogChannelGroupDto | null;
  opsState?: EffectiveOpsUiState;
  assignment?: InputAssignment;
  upstreams?: UpstreamMediaSnapshot[];
  /** Released named pins are considered only when displaying alternate mode options. */
  parkedUpstreams?: UpstreamMediaSnapshot[];
  prompt?: string;
  /** Node-level provenance for a system-derived operation. */
  autoOperationId?: string | null;
}

function selectedOperation(state: EffectiveOpsUiState): OperationUiOption | undefined {
  const id = state.selectedOperationId ?? state.implicitOperationId;
  return id ? state.effectiveOps.find((operation) => operation.id === id) : undefined;
}

function buildOpsState(args: ResolveEffectiveVideoParamsArgs): EffectiveOpsUiState {
  const model = args.modelItem?.id
    ?? (typeof args.params?.model === 'string' ? args.params.model : '');
  const preferred = readPreferredOperationId((args.params ?? {}) as Record<string, unknown>,
    args.effectiveVideoGroup === undefined ? args.autoOperationId : undefined);
  return buildEffectiveOpsUiState({
    catalog: args.catalog ?? null,
    modelId: model,
    fingerprint: buildUiUpstreamFingerprint({
      prompt: args.prompt,
      upstreams: args.upstreams,
    }),
    ...(preferred ? { preferredOperationId: preferred } : {}),
    outputType: 'video',
  });
}

type DurationDefinition = NonNullable<ModelParameterSchema['duration']>;
type DurationRange = NonNullable<DurationDefinition['range']>;
type NormalizedDurationRange = { min: number; max: number; step: number };

const RANGE_STEP_EPS = 1e-9;
const MAX_RANGE_EXPANSION_STEPS = 120;

function roundDurationValue(value: number): number {
  return Number(value.toFixed(6));
}

function isStepAligned(delta: number, step: number): boolean {
  const ratio = delta / step;
  return Math.abs(ratio - Math.round(ratio)) <= RANGE_STEP_EPS;
}

function effectiveRangeMax(min: number, max: number, step: number): number {
  const steps = Math.floor((max - min + RANGE_STEP_EPS) / step);
  return roundDurationValue(min + Math.max(0, steps) * step);
}

function tryMergeContinuousRange(
  positiveRanges: readonly NormalizedDurationRange[],
  positiveOptionValues: readonly number[],
): DurationRange | null {
  if (positiveRanges.length === 0) return null;

  const firstStep = positiveRanges[0]!.step;
  if (positiveRanges.every(range => Math.abs(range.step - firstStep) <= RANGE_STEP_EPS)) {
    const sorted = [...positiveRanges].sort((left, right) => (left.min - right.min) || (left.max - right.max));
    let mergedMin = sorted[0]!.min;
    let mergedMax = sorted[0]!.max;
    let sameStepContiguous = true;

    for (let index = 1; index < sorted.length; index += 1) {
      const current = sorted[index]!;
      if (!isStepAligned(current.min - mergedMin, firstStep)
        || current.min > mergedMax + firstStep + RANGE_STEP_EPS) {
        sameStepContiguous = false;
        break;
      }
      mergedMax = Math.max(mergedMax, current.max);
    }

    if (sameStepContiguous) {
      let remaining = [...positiveOptionValues];
      let absorbed = true;
      while (absorbed && remaining.length > 0) {
        absorbed = false;
        const nextRemaining: number[] = [];
        for (const value of remaining) {
          if (value >= mergedMin - RANGE_STEP_EPS
            && value <= mergedMax + RANGE_STEP_EPS
            && isStepAligned(value - mergedMin, firstStep)) {
            absorbed = true;
          } else if (Math.abs((mergedMin - firstStep) - value) <= RANGE_STEP_EPS) {
            mergedMin = value;
            absorbed = true;
          } else if (Math.abs((mergedMax + firstStep) - value) <= RANGE_STEP_EPS) {
            mergedMax = value;
            absorbed = true;
          } else {
            nextRemaining.push(value);
          }
        }
        remaining = nextRemaining;
      }
      if (remaining.length === 0 && mergedMax > mergedMin + RANGE_STEP_EPS) {
        return { min: mergedMin, max: mergedMax, step: firstStep };
      }
    }
  }

  let minDeclaredStep = Infinity;
  const values = new Set<number>();
  for (const range of positiveRanges) {
    minDeclaredStep = Math.min(minDeclaredStep, range.step);
    const steps = Math.floor((range.max - range.min + RANGE_STEP_EPS) / range.step);
    if (!Number.isFinite(steps) || steps > MAX_RANGE_EXPANSION_STEPS) return null;
    for (let index = 0; index <= steps; index += 1) {
      values.add(roundDurationValue(range.min + index * range.step));
    }
  }
  for (const value of positiveOptionValues) {
    values.add(roundDurationValue(value));
  }

  const sortedValues = [...values].sort((left, right) => left - right);
  if (sortedValues.length < 2) return null;
  const step = roundDurationValue(sortedValues[1]! - sortedValues[0]!);
  if (step <= RANGE_STEP_EPS || step > minDeclaredStep + RANGE_STEP_EPS) return null;

  for (let index = 2; index < sortedValues.length; index += 1) {
    const diff = sortedValues[index]! - sortedValues[index - 1]!;
    if (Math.abs(diff - step) > RANGE_STEP_EPS) return null;
  }

  return {
    min: sortedValues[0]!,
    max: sortedValues[sortedValues.length - 1]!,
    step,
  };
}

function mergeEffectiveDuration(
  durations: readonly DurationDefinition[],
  fallback: DurationDefinition,
): DurationDefinition {
  const base: DurationDefinition = { ...fallback };
  delete base.range;
  delete base.options;
  delete base.allowAuto;

  let hasAuto = false;
  let autoOption: NonNullable<DurationDefinition['options']>[number] | undefined;
  const positiveRanges: NormalizedDurationRange[] = [];
  const positiveOptions = new Map<number, NonNullable<DurationDefinition['options']>[number]>();

  for (const definition of durations) {
    if (definition.allowAuto === true) hasAuto = true;
    for (const option of definition.options ?? []) {
      if (typeof option?.value !== 'number' || !Number.isFinite(option.value)) continue;
      if (option.value === -1) {
        hasAuto = true;
        autoOption ??= option;
      } else if (option.value > 0 && !positiveOptions.has(option.value)) {
        positiveOptions.set(option.value, option);
      }
    }
    const range = definition.range;
    if (!range) continue;
    if (range.min === -1 && range.max === -1) {
      hasAuto = true;
      autoOption ??= { value: -1, label: '自动' };
      continue;
    }
    const step = range.step ?? 1;
    if (Number.isFinite(range.min)
      && range.min > 0
      && Number.isFinite(step)
      && step > 0
      && Number.isFinite(range.max)
      && range.max >= range.min) {
      positiveRanges.push({
        min: range.min,
        max: effectiveRangeMax(range.min, range.max, step),
        step,
      });
    }
  }

  const sortedPositiveOptions = () => [...positiveOptions.values()].sort((left, right) => left.value - right.value);

  if (positiveRanges.length === 0) {
    const options = sortedPositiveOptions();
    if (options.length > 0) {
      return {
        ...base,
        options,
        ...(hasAuto ? { allowAuto: true } : {}),
      };
    }
    if (hasAuto) {
      return {
        ...base,
        options: [autoOption ?? { value: -1, label: '自动' }],
      };
    }
    return fallback;
  }

  const mergedRange = tryMergeContinuousRange(positiveRanges, [...positiveOptions.keys()]);
  if (mergedRange) {
    return {
      ...base,
      range: mergedRange,
      ...(hasAuto ? { allowAuto: true } : {}),
    };
  }

  for (const range of positiveRanges) {
    const steps = Math.floor((range.max - range.min + RANGE_STEP_EPS) / range.step);
    if (!Number.isFinite(steps) || steps > MAX_RANGE_EXPANSION_STEPS) continue;
    for (let index = 0; index <= steps; index += 1) {
      const value = roundDurationValue(range.min + index * range.step);
      if (!positiveOptions.has(value)) {
        positiveOptions.set(value, { value, label: `${value}s` });
      }
    }
  }

  const expandedOptions = sortedPositiveOptions();
  if (expandedOptions.length > 0) {
    return {
      ...base,
      options: expandedOptions,
      ...(hasAuto ? { allowAuto: true } : {}),
    };
  }
  return fallback;
}

function effectiveVideoChoices(group: CatalogChannelGroupDto, operationId: string, schema: ModelParameterSchema): ModelParameterSchema {
  const variants = effectiveVideoOperations(group).filter(variant => variant.id === operationId);
  if (variants.length < 2) return schema;
  const choices: ModelParameterSchema = { ...schema };
  for (const key of ['aspectRatio', 'resolution'] as const) {
    const definitions = variants.map(item => item.parameters?.[key] as ModelParameterSchema[typeof key]).filter(item => item?.options?.length);
    const options = [...new Map(definitions.flatMap(definition => (definition?.options ?? []).map(option => [option.value, option]))).values()];
    if (options.length) choices[key] = { ...(schema[key] ?? definitions[0]), options };
  }
  const durations = variants
    .map(item => item.parameters?.duration as ModelParameterSchema['duration'])
    .filter((definition): definition is DurationDefinition => Boolean(definition));
  if (!durations.length) return choices;
  choices.duration = mergeEffectiveDuration(durations, schema.duration ?? durations[0]!);
  return choices;
}

/**
 * Resolve the values saved on the node. It defaults only fields that were
 * never set; an unsupported saved value remains visible until the user either
 * accepts an adjustment or explicitly keeps it.
 */
export function resolveEffectiveVideoParams(
  args: ResolveEffectiveVideoParamsArgs,
): EffectiveVideoParams {
  const params = args.params;
  const managed = args.effectiveVideoGroup !== undefined;
  const model = args.modelItem?.id
    ?? (typeof params?.model === 'string' ? params.model : '');
  const opsState = args.opsState ?? buildOpsState(args);
  const preferredOperation = readPreferredOperationId((params ?? {}) as Record<string, unknown>, managed ? undefined : args.autoOperationId);
  const capabilityArgs = {
    catalog: args.catalog ?? null,
    modelId: model,
    outputType: 'video',
    ...(preferredOperation ? { preferredOperationId: preferredOperation } : {}),
    autoOperationId: args.autoOperationId,
    params: (params ?? {}) as Record<string, unknown>,
  };
  const capability = managed || args.assignment ? undefined : buildInputCapability({ ...capabilityArgs,
    fingerprint: buildUiUpstreamFingerprint({ prompt: args.prompt, upstreams: args.upstreams }),
  });
  const modeOptions = args.assignment?.operationStates ?? (!managed && args.parkedUpstreams?.length
    ? buildInputCapability({ ...capabilityArgs, fingerprint: buildUiUpstreamFingerprint({
      prompt: args.prompt, upstreams: [...(args.upstreams ?? []), ...args.parkedUpstreams],
    }) }).operationStates
    : capability?.operationStates ?? []);
  const selectedOperationId = args.assignment?.operationId ?? capability?.selectedOperationId ?? preferredOperation ?? '';
  const effectiveOperations = opsState.effectiveOps.map((operation) => {
    const state = modeOptions.find(item => item.id === operation.id);
    return { ...operation, disabled: !managed && !state };
  });
  const defaultFallbackOp = effectiveOperations.find((op) => op.id === 'text_to_video')
    ?? effectiveOperations.find((op) => op.ready)
    ?? effectiveOperations[0];
  const baseOperationOption = selectedOperationId
    ? effectiveOperations.find((option) => option.id === selectedOperationId)
    : (selectedOperation(opsState) ?? defaultFallbackOp);
  const requestedOperation = managed ? selectedOperationId : baseOperationOption?.id ?? selectedOperationId;
  const variant = managed ? resolveEffectiveVideoOperation(args.effectiveVideoGroup ?? undefined, requestedOperation, (params ?? {}) as Record<string, unknown>) : undefined;
  const managedParams = managed && variant
    ? applyEffectiveVideoDefaults(variant, (params ?? {}) as Record<string, unknown>)
    : (params ?? {}) as Record<string, unknown>;
  const missing = variant ? requiredEffectiveVideoParameter(variant, managedParams) : undefined;
  const normalized = managed ? {
    params: managedParams,
    blocked: missing ? [{ field: missing, message: `请设置参数「${formatRequiredParameterLabel(missing)}」`, required: true }] : [],
  } : args.assignment?.videoNormalization ?? normalizeVideoParamsForSchema({
    params: (args.assignment?.paramsProjection?.params ?? capability?.paramsProjection?.params ?? params ?? {}) as Record<string, unknown>,
    modelItem: args.modelItem,
    operationId: requestedOperation || undefined,
    catalog: args.catalog ?? null,
    lineConstraints: args.lineConstraints,
  });
  const normalizedParams = normalized.params;
  const operation = typeof normalizedParams.operation === 'string' && normalizedParams.operation.trim()
    ? normalizedParams.operation.trim()
    : requestedOperation;
  const operationOption = operation
    ? effectiveOperations.find((option) => option.id === operation)
    : (managed ? undefined : baseOperationOption);
  const schema = mergeVideoParameterSchema(managed ? undefined : args.schema, operationOption?.parameters);
  const choiceSchema = args.effectiveVideoGroup ? effectiveVideoChoices(args.effectiveVideoGroup, operation, schema) : undefined;
  const aspectRatio = typeof normalizedParams.aspectRatio === 'string' ? normalizedParams.aspectRatio : '';
  const resolution = typeof normalizedParams.resolution === 'string' ? normalizedParams.resolution : undefined;
  const duration = normalizedParams.duration !== undefined && normalizedParams.duration !== null
    ? normalizedParams.duration as number | string
    : '';
  const sound = typeof normalizedParams.sound === 'boolean' ? normalizedParams.sound : false;

  const result: EffectiveVideoParams = {
    model: typeof normalizedParams.model === 'string' ? normalizedParams.model : model,
    operation,
    operationLabel: operation ? resolveOperationLabel({ id: operation, label: operationOption?.label }) : '',
    effectiveOperations,
    showModeUi: effectiveOperations.length >= 2,
    schema,
    ...(choiceSchema ? { choiceSchema } : {}),
    aspectRatio,
    duration,
    sound,
    hasSoundSupport: Boolean(schema.sound?.supported),
    blocked: normalized.blocked,
  };

  if (resolution !== undefined) result.resolution = resolution;
  if (typeof normalizedParams.resolutionLimit === 'number') result.resolutionLimit = normalizedParams.resolutionLimit;
  if (typeof normalizedParams.fps === 'number') result.fps = normalizedParams.fps;
  if (typeof normalizedParams.bitrateLevel === 'string' && normalizedParams.bitrateLevel.trim()) {
    result.bitrateLevel = normalizedParams.bitrateLevel;
  }
  if (typeof normalizedParams.bitrate === 'number') result.bitrate = normalizedParams.bitrate;
  if (typeof normalizedParams.scene === 'string' && normalizedParams.scene.trim()) {
    result.scene = normalizedParams.scene;
  }
  if (typeof normalizedParams.enhanceStyle === 'string' && normalizedParams.enhanceStyle.trim()) {
    result.enhanceStyle = normalizedParams.enhanceStyle;
  }
  if (typeof normalizedParams.seed === 'number') result.seed = normalizedParams.seed;
  for (const [field] of BOOLEAN_FIELDS) {
    if (field === 'sound') continue;
    const definition = schema[field];
    if (definition?.supported) {
      result[field] = typeof normalizedParams[field] === 'boolean'
        ? normalizedParams[field] as boolean
        : false;
    }
  }
  for (const [field] of ENUM_FIELDS) {
    const definition = schema[field];
    if (definition?.options?.length) {
      const value = normalizedParams[field];
      result[field] = typeof value === 'string' && value.trim()
        ? value
        : definition.defaultValue;
    }
  }
  for (const field of ['fileUrl', 'linkUrl', 'firstFrameUrl', 'lastFrameUrl'] as const) {
    const value = normalizedParams[field];
    if (typeof value === 'string') result[field] = value;
  }
  return result;
}
function urlIsHttp(value: string): boolean {
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

/**
 * APIMart Wan3.0 `file_url` document formats. Keep this list identical to
 * `plugins/omnimux/src/text/document.js` and the Catalog `allowedMimes`;
 * `application/json` is intentionally absent (JSON parameter files use the
 * upstream document-input route from #27).
 */
export const DOCUMENT_MIME_BY_EXTENSION: Readonly<Record<string, string>> = Object.freeze({
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  doc: 'application/msword',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  xls: 'application/vnd.ms-excel',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  ppt: 'application/vnd.ms-powerpoint',
  pdf: 'application/pdf',
  txt: 'text/plain',
  key: 'application/vnd.apple.keynote',
  pages: 'application/vnd.apple.pages',
  numbers: 'application/vnd.apple.numbers',
  md: 'text/markdown',
});

export const SUPPORTED_DOCUMENT_EXTENSIONS: readonly string[] = Object.freeze(
  Object.keys(DOCUMENT_MIME_BY_EXTENSION),
);

export interface DocumentUrlInfo {
  /** Trimmed URL supplied by the user. */
  url: string;
  /** File name derived from the URL path; never from Content-Disposition. */
  fileName: string;
  /** Lower-case extension without the dot. */
  extension: string;
  /** MIME associated with the extension in the current document table. */
  mimeType: string;
  /** URL host (including a non-default port when present). */
  sourceHost: string;
}

export interface DocumentUrlInspection {
  ok: boolean;
  /** Present when the URL was a valid http(s) URL with a known document extension. */
  info?: DocumentUrlInfo;
  /** User-facing inline error for this URL/slot combination. */
  error?: string;
}

function documentExtensionFromPath(pathname: string): string {
  const cleanPath = pathname.replace(/\/+$/, '');
  const segment = cleanPath.split('/').pop() ?? '';
  const dot = segment.lastIndexOf('.');
  if (dot < 0 || dot === segment.length - 1) return '';
  return segment.slice(dot + 1).toLowerCase();
}

function documentFileNameFromUrl(parsed: URL): string {
  const segment = parsed.pathname.split('/').filter(Boolean).pop() || parsed.hostname;
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

/**
 * Inspect a remote document URL against one `file_url` slot.
 * All checks are client-side and intentionally duplicate the hub's authoritative
 * URL/MIME validation; no document body is fetched here.
 */
export function inspectDocumentUrl(
  value: string | undefined,
  allowedMimes: string[] | undefined,
): DocumentUrlInspection {
  const raw = String(value ?? '').trim();
  if (!raw) return { ok: false, error: '请输入文档地址' };

  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return { ok: false, error: '请输入有效的文档 URL（仅支持 http/https）' };
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return { ok: false, error: '请输入有效的文档 URL（仅支持 http/https）' };
  }

  const extension = documentExtensionFromPath(parsed.pathname);
  const mimeType = DOCUMENT_MIME_BY_EXTENSION[extension];
  if (!mimeType) {
    return {
      ok: false,
      error: `不支持该文档格式：支持 ${SUPPORTED_DOCUMENT_EXTENSIONS.join('、')}`,
    };
  }

  const info: DocumentUrlInfo = {
    url: raw,
    fileName: documentFileNameFromUrl(parsed),
    extension,
    mimeType,
    sourceHost: parsed.host,
  };
  if (allowedMimes?.length && !allowedMimes.includes(mimeType)) {
    return { ok: false, info, error: '当前模型不支持该文档格式' };
  }
  return { ok: true, info };
}

/** Immediate client-side validation; the hub repeats authoritative checks. */
export function validateVideoParamsForUi(input: {
  prompt?: string;
  /** Raw persisted values are required to validate kept incompatible fields. */
  rawParams?: Record<string, unknown>;
  params: EffectiveVideoParams;
  upstreams?: UpstreamMediaSnapshot[];
  references?: readonly PromptRefResolveEntry[];
  locale?: PromptRefLocale;
}): string[] {
  const { params } = input;
  const errors: string[] = [];
  // Only normalized effective values may be validated. Never read raw
  // params.aspectRatio here: an operation-level restriction would otherwise be
  // reported as a model-level contract error.
  const effectiveValues: Record<string, unknown> = {
    model: params.model,
    operation: params.operation,
  };
  for (const field of [
    'aspectRatio', 'resolution', 'resolutionLimit', 'fps', 'bitrateLevel', 'bitrate',
    'scene', 'enhanceStyle', 'duration', 'sound', 'seed', 'watermark',
    'outputFormat', 'referenceTaskType', 'generationType', 'returnLastFrame',
    'webSearch', 'nsfwCheck', 'fileUrl', 'linkUrl', 'firstFrameUrl', 'lastFrameUrl',
  ] as const) {
    const value = (params as unknown as Record<string, unknown>)[field];
    if (value !== undefined && value !== '') effectiveValues[field] = value;
  }
  const declaredFailure = findDeclaredParameterFailure(
    effectiveValues,
    params.schema as Record<string, unknown>,
    undefined,
  );
  if (declaredFailure) errors.push(declaredFailure.message);
  const prompt = resolveGenerationPrompt(input, (input.upstreams ?? []).filter((item) => item.materialType === 'text').map((item) => item.textContent));
  const operation = params.effectiveOperations.find((entry) => entry.id === params.operation);
  const derivedReferences: PromptRefResolveEntry[] = input.references ? [...input.references] : (() => {
    let mediaIndex = 0;
    const list: PromptRefResolveEntry[] = [];
    for (const item of input.upstreams ?? []) {
      const mType = item.materialType;
      if (!item.nodeId || !isNumberedMediaType(mType)) continue;
      list.push({ nodeId: item.nodeId, materialType: mType, slotIndex: mediaIndex });
      mediaIndex += 1;
    }
    return list;
  })();
  const promptLength = measurePromptDisplayLength(prompt, {
    references: derivedReferences,
    locale: input.locale ?? 'zh',
  });
  if (
    promptLength > 0
    && typeof params.schema.prompt?.minLength === 'number'
    && promptLength < params.schema.prompt.minLength
  ) {
    errors.push(`提示词至少 ${params.schema.prompt.minLength} 个字符`);
  }
  if (typeof params.schema.prompt?.maxLength === 'number' && promptLength > params.schema.prompt.maxLength) {
    errors.push(`提示词最多 ${params.schema.prompt.maxLength} 个字符`);
  }

  const requiredUpstreamSlots = operation?.slots.filter(
    (slot) => slot.source === 'upstream_edge' && slot.min > 0,
  ) ?? [];
  if (operation && !operation.ready && requiredUpstreamSlots.length > 0
    && (operation.pending.length === 0 || operation.pending.some(item => item.code !== 'prompt_required'))) {
    errors.push(`请补齐当前方式的必填素材：${requiredUpstreamSlots.map((slot) => slot.role || slot.slot).join('、')}`);
  }
  const fileSlot = operation?.slots.find((slot) => slot.slot === 'file_url');
  if (fileSlot?.min) {
    const documentCheck = inspectDocumentUrl(params.fileUrl, fileSlot.allowedMimes);
    if (!documentCheck.ok && documentCheck.error) errors.push(documentCheck.error);
  }
  const linkSlot = operation?.slots.find((slot) => slot.slot === 'link_url');
  if (linkSlot?.min && (!params.linkUrl?.trim() || !urlIsHttp(params.linkUrl.trim()))) {
    errors.push('请输入有效的网页 URL');
  }

  if (operation && typeof params.duration === 'number' && params.duration >= 0) {
    for (const slot of operation.slots) {
      if (!Number.isFinite(slot.combinedOutputMaxDurationSec)) continue;
      const bindings = operation.bindings.filter((binding) => binding.slot === slot.slot);
      const durations = bindings.map((binding) => {
        const upstream = (input.upstreams ?? []).find((candidate) =>
          binding.edgeId
            ? candidate.edgeId === binding.edgeId
            : candidate.nodeId === binding.sourceNodeId,
        );
        const duration = upstream?.durationSec ?? upstream?.duration;
        return typeof duration === 'number' && Number.isFinite(duration) ? duration : undefined;
      });
      if (durations.some((duration) => duration === undefined)) continue;
      const totalInputDuration = durations.reduce<number>((sum, duration) => sum + (duration ?? 0), 0);
      const max = slot.combinedOutputMaxDurationSec as number;
      if (totalInputDuration + params.duration > max) {
        errors.push(`参考视频与输出时长合计不能超过 ${max} 秒`);
      }
    }
  }
  return [...new Set(errors)];
}
