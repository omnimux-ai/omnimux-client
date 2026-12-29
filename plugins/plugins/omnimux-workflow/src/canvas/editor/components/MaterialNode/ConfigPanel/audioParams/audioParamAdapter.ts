/**
 * AudioParamAdapter — 音频参数读侧适配器（2026-09-07 全模态收敛 / T05；Issue #763 精简）。
 *
 * 职责：只读清洗（schema-driven，废除现网抽屉的 1–60 硬编码滑块）。
 * - 时长：allowAuto && -1 合法；options 命中或 range+step 命中保留；
 *   否则展示回退 schema.duration.defaultValue（兜底 60）；字符串 '8s' 可 parse 后校验；
 * - voice / instrumental / outputFormat 显隐只看 schema，不把 operation id 当开关真源；
 * - 绝不在 resolve 时回写 nodeData.params；
 * - operation 语义委托共享内核 buildEffectiveOpsUiState（outputType: 'audio'）。
 *
 * Issue #763：朗读时长由文本长度决定，底栏时长摘要条与参数浮层已移除，
 * 摘要格式化与浮层写路径白名单随之下线；
 * 本适配器继续为底栏 VoiceTrigger / VoicePickerDialog 提供音色读侧真源。
 */

import type {
  CapabilityCatalog,
  CapabilityModelItem,
  ModelParameterSchema,
} from '../../../../../../shared/api.ts';
import { resolveOperationLabel } from '../../../../../../shared/validation/operationLabels.ts';
import {
  buildEffectiveOpsUiState,
  buildUiUpstreamFingerprint,
  readPreferredOperationId,
  shouldRenderModeUi,
  type EffectiveOpsUiState,
  type UpstreamMediaSnapshot,
} from '../../../../../../shared/validation/operationUi.ts';
import {
  measurePromptDisplayLength,
  type PromptRefLocale,
  type PromptRefResolveEntry,
} from '../../../../../../shared/graph/promptRefFormat.ts';
import { durationIsValid } from '../../../../../../shared/validation/videoParamNormalization.ts';
import type {
  AudioNodeParams,
  EffectiveAudioParams,
} from './types.ts';

export { durationIsValid };

export const DEFAULT_AUDIO_DURATION = 60;

/** T03：朗读正文长度上限（Unicode code point 计，与 schema.prompt 约定同单位） */
export const AUDIO_PROMPT_MAX_CHARS = 10000;

/**
 * T03：朗读正文字数闸门。Array.from 按 Unicode code point 准确统计；
 * exceeded 时宿主禁用 GenerateButton 并提示「朗读正文不能超过 10000 字符」。
 */
export function resolveAudioPromptGate(
  prompt: string | undefined | null,
  options?: {
    references?: readonly PromptRefResolveEntry[];
    locale?: PromptRefLocale;
  },
): {
  count: number;
  max: number;
  exceeded: boolean;
} {
  const count = measurePromptDisplayLength(prompt ?? '', options);
  return { count, max: AUDIO_PROMPT_MAX_CHARS, exceeded: count > AUDIO_PROMPT_MAX_CHARS };
}

export interface ResolveEffectiveAudioParamsArgs {
  params: AudioNodeParams | undefined;
  schema: ModelParameterSchema | undefined;
  modelItem: CapabilityModelItem | undefined;
  catalog?: CapabilityCatalog | null;
  opsState?: EffectiveOpsUiState;
  upstreams?: UpstreamMediaSnapshot[];
  prompt?: string;
}

/** 解析时长原始值：数字直用；'8s' / '30' 字符串 parse 后校验 */
function parseDurationRaw(value: unknown): number | undefined {
  if (typeof value === 'number') return value;
  if (typeof value === 'string') {
    const trimmed = value.trim().replace(/s$/i, '');
    if (!trimmed) return undefined;
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) ? parsed : undefined;
  }
  return undefined;
}

function buildOpsState(args: ResolveEffectiveAudioParamsArgs): EffectiveOpsUiState {
  const model = args.modelItem?.id
    ?? (typeof args.params?.model === 'string' ? args.params.model : '');
  const preferred = readPreferredOperationId((args.params ?? {}) as Record<string, unknown>);
  return buildEffectiveOpsUiState({
    catalog: args.catalog ?? null,
    modelId: model,
    fingerprint: buildUiUpstreamFingerprint({
      prompt: args.prompt,
      upstreams: args.upstreams,
    }),
    ...(preferred ? { preferredOperationId: preferred } : {}),
    outputType: 'audio',
  });
}

function resolveOptionValue(
  raw: unknown,
  options: ReadonlyArray<{ value: string }>,
  fallback: string | undefined,
): string | undefined {
  const value = typeof raw === 'string' ? raw.trim() : '';
  if (value && options.some((option) => option.value === value)) {
    return value;
  }
  return fallback ?? options[0]?.value;
}

function resolveEmotionNumber(raw: unknown): number | undefined {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return undefined;
  if (raw < 0 || raw > 1) return undefined;
  return Number(raw.toFixed(1));
}

function readActiveOpParameters(
  catalog: CapabilityCatalog | null | undefined,
  modelId: string,
  operationId: string,
): Record<string, unknown> | undefined {
  if (!catalog?.models || !modelId || !operationId) return undefined;
  const model = catalog.models.find((m) => m?.id === modelId);
  const op = model?.operations?.find((o) => o?.id === operationId);
  return op?.parameters && typeof op.parameters === 'object'
    ? (op.parameters as Record<string, unknown>)
    : undefined;
}

/**
 * 解析节点上保存的音频参数。非法值只做展示回退（schema default），
 * 不在 mount 时回写 nodeData.params。
 */
export function resolveEffectiveAudioParams(
  args: ResolveEffectiveAudioParamsArgs,
): EffectiveAudioParams {
  const params = args.params;
  const model = args.modelItem?.id
    ?? (typeof params?.model === 'string' ? params.model : '');
  const opsState = args.opsState ?? buildOpsState(args);
  const preferredOperation = args.opsState?.selectedOperationId ?? readPreferredOperationId(params);
  const selectedId = opsState.selectedOperationId ?? opsState.implicitOperationId;
  const operationOption = preferredOperation
    ? opsState.effectiveOps.find((option) => option.id === preferredOperation)
    : opsState.effectiveOps.find((option) => option.id === selectedId);
  const operation = preferredOperation ?? operationOption?.id ?? '';
  const activeOpParams = readActiveOpParameters(args.catalog, model, operation);
  const schema: ModelParameterSchema = { ...(args.schema ?? {}) };

  const durationFallback = schema.duration?.defaultValue ?? DEFAULT_AUDIO_DURATION;
  const parsedDuration = parseDurationRaw(params?.duration);
  const duration = durationIsValid(parsedDuration, schema.duration)
    ? (parsedDuration as number)
    : durationFallback;

  const voiceOptions = schema.voice?.options ?? [];
  const hasVoiceOptions = voiceOptions.length > 0;
  const voice = hasVoiceOptions
    ? resolveOptionValue(params?.voice, voiceOptions, schema.voice?.defaultValue)
    : undefined;

  const opInstrumental = activeOpParams?.instrumental as { supported?: boolean; defaultValue?: boolean } | undefined;
  const instSchema = opInstrumental ?? schema.instrumental;
  const hasInstrumentalSupport = Boolean(instSchema?.supported);
  const instrumental = typeof params?.instrumental === 'boolean'
    ? params.instrumental
    : (instSchema?.defaultValue ?? false);

  const opOutputFormat = activeOpParams?.outputFormat as { options?: Array<{ value: string; label?: string }>; defaultValue?: string } | undefined;
  const opFormat = activeOpParams?.format as { options?: Array<{ value: string; label?: string }>; defaultValue?: string } | undefined;
  const hasOutputFormatDecl = Boolean((opOutputFormat?.options?.length ?? 0) > 0 || (schema.outputFormat?.options?.length ?? 0) > 0);
  const formatSource = hasOutputFormatDecl
    ? (opOutputFormat?.options?.length ? opOutputFormat : schema.outputFormat)
    : (opFormat?.options?.length ? opFormat : schema.format);
  const formatOptions = (formatSource?.options ?? []).map((opt) => ({
    value: opt.value,
    label: opt.label || opt.value.toUpperCase(),
  }));
  const formatWriteKey: 'format' | 'outputFormat' | undefined = formatOptions.length > 0
    ? (hasOutputFormatDecl ? 'outputFormat' : 'format')
    : undefined;
  const rawFormat = formatWriteKey === 'format'
    ? (params?.format ?? params?.outputFormat)
    : (params?.outputFormat ?? params?.format);
  const outputFormat = formatOptions.length > 0
    ? resolveOptionValue(rawFormat, formatOptions, formatSource?.defaultValue)
    : undefined;

  const opSpeed = activeOpParams?.speed as { range?: { min?: number; max?: number; step?: number }; defaultValue?: number } | undefined;
  const speedSchema = opSpeed ?? schema.speed;
  const hasSpeedSupport = Boolean(speedSchema && typeof speedSchema === 'object');
  const speedRange = speedSchema?.range;
  let speed: number | undefined;
  if (hasSpeedSupport) {
    const candidate = typeof params?.speed === 'number' && Number.isFinite(params.speed)
      ? params.speed
      : (typeof speedSchema?.defaultValue === 'number' && Number.isFinite(speedSchema.defaultValue)
          ? speedSchema.defaultValue
          : 1.0);
    const min = typeof speedRange?.min === 'number' && Number.isFinite(speedRange.min) ? speedRange.min : undefined;
    const max = typeof speedRange?.max === 'number' && Number.isFinite(speedRange.max) ? speedRange.max : undefined;
    speed = candidate;
    if (min !== undefined && speed < min) speed = min;
    if (max !== undefined && speed > max) speed = max;
  }

  // Strictly gate emotion vectors on the ACTIVE operation so text_to_speech never inherits voice_clone emo_*.
  const hasEmotionControls = Boolean(
    activeOpParams
    && (Object.hasOwn(activeOpParams, 'emo_happy')
      || Object.hasOwn(activeOpParams, 'emo_sad')
      || Object.hasOwn(activeOpParams, 'emo_angry')),
  );
  const emoHappy = hasEmotionControls ? resolveEmotionNumber(params?.emo_happy) : undefined;
  const emoSad = hasEmotionControls ? resolveEmotionNumber(params?.emo_sad) : undefined;
  const emoAngry = hasEmotionControls ? resolveEmotionNumber(params?.emo_angry) : undefined;
  const opEmoMethod = activeOpParams?.emo_control_method as { options?: Array<{ value: string; label?: string }>; defaultValue?: string } | undefined;
  const emoControlMethodOptions = opEmoMethod?.options?.length
    ? opEmoMethod.options.map((opt) => ({ value: opt.value, label: opt.label || opt.value }))
    : undefined;
  const emoControlMethod = emoControlMethodOptions?.length
    ? resolveOptionValue(params?.emo_control_method, emoControlMethodOptions, opEmoMethod?.defaultValue)
    : undefined;

  const result: EffectiveAudioParams = {
    model,
    operation,
    operationLabel: resolveOperationLabel({ id: operation, label: operationOption?.label }),
    effectiveOperations: opsState.effectiveOps,
    showModeUi: shouldRenderModeUi(opsState),
    schema,
    duration,
    hasVoiceOptions,
    instrumental,
    hasInstrumentalSupport,
    ...(hasSpeedSupport ? { hasSpeedSupport, speed, ...(speedRange ? { speedRange } : {}) } : {}),
    ...(formatOptions.length > 0 ? { formatOptions, formatWriteKey } : {}),
    ...(hasEmotionControls ? { hasEmotionControls } : {}),
  };
  if (voice !== undefined) result.voice = voice;
  if (outputFormat !== undefined) result.outputFormat = outputFormat;
  if (emoHappy !== undefined) result.emoHappy = emoHappy;
  if (emoSad !== undefined) result.emoSad = emoSad;
  if (emoAngry !== undefined) result.emoAngry = emoAngry;
  if (emoControlMethod !== undefined) result.emoControlMethod = emoControlMethod;
  if (emoControlMethodOptions !== undefined) result.emoControlMethodOptions = emoControlMethodOptions;
  if (typeof params?.seed === 'number') result.seed = params.seed;
  return result;
}
