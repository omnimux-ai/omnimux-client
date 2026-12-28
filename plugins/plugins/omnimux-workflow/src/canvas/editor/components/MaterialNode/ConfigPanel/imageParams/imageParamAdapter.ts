/**
 * ImageParamAdapter — 图像参数读侧适配器（2026-09-07 全模态收敛 / T04）。
 *
 * 职责：只读清洗与摘要格式化。
 * - 非法 aspectRatio / resolution 展示回退到 schema default；
 * - 绝不在 resolve 时回写 nodeData.params（避免无用户动作改提交载荷）；
 * - 绝不调用 buildVideoParamTransition / pending 调整（视频专属，冻结）；
 * - operation 语义委托共享内核 buildEffectiveOpsUiState（outputType: 'image'）。
 */

import type {
  CapabilityCatalog,
  CapabilityModelItem,
  ModelParameterSchema,
} from '../../../../../../shared/api.ts';
import { resolveOperationLabel, type OperationLabelLocale } from '../../../../../../shared/validation/operationLabels.ts';
import { getLocale } from '../../../../../i18n/index.ts';
import {
  buildEffectiveOpsUiState,
  buildUiUpstreamFingerprint,
  readPreferredOperationId,
  type EffectiveOpsUiState,
  type UpstreamMediaSnapshot,
} from '../../../../../../shared/validation/operationUi.ts';
import { narrowModelByLineConstraints } from '../../../../../../shared/validation/lineConstraints.ts';
import { estimateSegmentOverflow } from '../cfg/controlKind.ts';
import { directoryChannelGroups, resolveLineConstraints } from '../channelGroups.ts';
import type {
  EffectiveImageParams,
  ImageNodeParams,
  ImageSummaryFormatResult,
} from './types.ts';

export const DEFAULT_IMAGE_ASPECT_RATIO = '16:9';

/** 图像浮层允许写入的 key。禁止 generationMode 与未知 key。 */
export type ImageParamWriteKey =
  | 'operation'
  | 'aspectRatio'
  | 'resolution'
  | 'quality'
  | 'background'
  | 'outputFormat'
  | 'seed';

/** 运行期断言：禁止 generationMode 与未知 key 进入写入路径。 */
export function assertImageParamWriteKey(key: string): asserts key is ImageParamWriteKey {
  const allowed: readonly string[] = ['operation', 'aspectRatio', 'resolution', 'quality', 'background', 'outputFormat', 'seed'];
  if (key === 'generationMode') {
    throw new Error('UI must not write params.generationMode');
  }
  if (!allowed.includes(key)) {
    throw new Error(`UI must not write params.${key}`);
  }
}

export interface ResolveEffectiveImageParamsArgs {
  params: ImageNodeParams | undefined;
  schema: ModelParameterSchema | undefined;
  modelItem: CapabilityModelItem | undefined;
  catalog?: CapabilityCatalog | null;
  opsState?: EffectiveOpsUiState;
  upstreams?: UpstreamMediaSnapshot[];
  prompt?: string;
}

function buildOpsState(args: ResolveEffectiveImageParamsArgs): EffectiveOpsUiState {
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
    outputType: 'image',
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

/**
 * 解析节点上保存的图像参数。非法值只做展示回退（schema default），
 * 不在 mount 时回写 nodeData.params。
 */
export function resolveEffectiveImageParams(
  args: ResolveEffectiveImageParamsArgs,
): EffectiveImageParams {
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
  const lineConstraints = model
    ? resolveLineConstraints(model, params?.routing, directoryChannelGroups(args.catalog, model))
    : undefined;
  const rawBaseSchema: ModelParameterSchema = operation === 'image_upscale'
    ? ((operationOption?.parameters as ModelParameterSchema | undefined) ?? {})
    : (args.schema ?? {});
  const opParams = operationOption?.parameters && typeof operationOption.parameters === 'object'
    ? (operationOption.parameters as ModelParameterSchema)
    : undefined;
  const catalogModelDef = Array.isArray(args.catalog?.models)
    ? args.catalog.models.find((m) => m.id === model)
    : undefined;
  const modelDeclaresAnyOpParams = Boolean(
    catalogModelDef && Array.isArray(catalogModelDef.operations)
      && catalogModelDef.operations.some((op) => op?.parameters && typeof op.parameters === 'object'),
  );
  let baseSchema: ModelParameterSchema = rawBaseSchema;
  if (operation !== 'image_upscale' && operationOption) {
    if (opParams && Object.hasOwn(opParams, 'background')) {
      baseSchema = { ...rawBaseSchema, background: opParams.background };
    } else if ((opParams || modelDeclaresAnyOpParams) && Object.hasOwn(rawBaseSchema, 'background')) {
      const next = { ...rawBaseSchema };
      delete next.background;
      baseSchema = next;
    }
  }
  let schema: ModelParameterSchema = lineConstraints?.parameters && Object.keys(lineConstraints.parameters).length > 0
    ? narrowModelByLineConstraints({ id: model, parameters: baseSchema }, model, lineConstraints).parameters ?? baseSchema
    : baseSchema;
  if (schema.background) {
    if (schema.background.supported === false) {
      const next = { ...schema };
      next.background = { ...schema.background, options: [] };
      schema = next;
    } else if (typeof schema.background.fixed === 'string' && schema.background.fixed.trim()) {
      const fixedVal = schema.background.fixed.trim();
      const next = { ...schema };
      next.background = {
        ...schema.background,
        options: [{ value: fixedVal, label: fixedVal }],
        defaultValue: fixedVal,
      };
      schema = next;
    }
  }

  const ratioOptions = schema.aspectRatio?.options ?? [];
  const aspectRatio = operation === 'image_upscale' && ratioOptions.length === 0
    ? ''
    : (resolveOptionValue(
      params?.aspectRatio,
      ratioOptions,
      schema.aspectRatio?.defaultValue ?? DEFAULT_IMAGE_ASPECT_RATIO,
    ) ?? DEFAULT_IMAGE_ASPECT_RATIO);

  // resolution: 当存在 resolution.options 时解析
  const resolutionOptions = schema.resolution?.options ?? [];
  const resolution = resolutionOptions.length > 0
    ? resolveOptionValue(params?.resolution, resolutionOptions, schema.resolution?.defaultValue)
    : undefined;

  // quality: 当存在 quality.options 时解析（独立质量槽支持）
  const qualityOptions = schema.quality?.options ?? [];
  const quality = qualityOptions.length > 0
    ? resolveOptionValue(params?.quality, qualityOptions, schema.quality?.defaultValue)
    : undefined;

  const backgroundOptions = schema.background?.options ?? [];
  const background = backgroundOptions.length > 0
    ? resolveOptionValue(params?.background, backgroundOptions, schema.background?.defaultValue)
    : undefined;

  const outputFormatOptions = schema.outputFormat?.options ?? [];
  const outputFormat = outputFormatOptions.length > 0
    ? resolveOptionValue(params?.outputFormat, outputFormatOptions, schema.outputFormat?.defaultValue)
    : undefined;

  const result: EffectiveImageParams = {
    model,
    operation,
    operationLabel: resolveOperationLabel({ id: operation, label: operationOption?.label }),
    effectiveOperations: opsState.effectiveOps,
    // Picture generation has one derived mode; the reference well is the only
    // input that decides text_to_image vs the model's reference operation.
    showModeUi: false,
    schema,
    aspectRatio,
  };
  if (resolution !== undefined) result.resolution = resolution;
  if (quality !== undefined) result.quality = quality;
  if (background !== undefined) result.background = background;
  if (outputFormat !== undefined) result.outputFormat = outputFormat;
  if (typeof params?.seed === 'number') result.seed = params.seed;
  return result;
}

/**
 * 将生效的 EffectiveImageParams 转换为摘要触发条展示用的结构化摘要。
 * fullText 为空格拼接（禁止中点 `·`）。
 */
/** 浮层生成方式选项（#4113 M1）：纯函数，行为可直接单测。 */
export function buildImageModeOptions(
  effectiveOperations: ReadonlyArray<{ id: string; label?: string }> | null | undefined,
  locale: OperationLabelLocale = 'zh',
): Array<{ value: string; label: string }> {
  return (effectiveOperations ?? []).map((op) => ({
    value: op.id,
    label: resolveOperationLabel({ id: op.id, label: op.label }, locale),
  }));
}

const IMAGE_QUALITY_POPOVER_LABELS: Readonly<Record<string, string>> = Object.freeze({
  auto: '自动',
  low: '低',
  medium: '中',
  standard: '标准',
  high: '高',
  hd: '高清',
  xhigh: '超高',
  ultra: '超高',
  max: '极致',
});

const IMAGE_QUALITY_SUMMARY_LABELS: Readonly<Record<string, string>> = Object.freeze({
  ...IMAGE_QUALITY_POPOVER_LABELS,
  hd: '高',
});

/**
 * 将图像 quality 枚举映射为简短中文展示文案；保留非原始自定义模型标签，
 * 未知枚举值原样透传，不影响底层写入或提交字段。
 */
export function formatImageQualityLabel(
  value: string,
  rawLabel?: string,
  mode: 'popover' | 'summary' = 'popover',
): string {
  const val = value.trim();
  const valKey = val.toLowerCase();
  const lbl = (rawLabel ?? '').trim();
  const lblKey = lbl.toLowerCase();
  const dict = mode === 'summary' ? IMAGE_QUALITY_SUMMARY_LABELS : IMAGE_QUALITY_POPOVER_LABELS;

  if (!lbl || lblKey === valKey) {
    return dict[valKey] ?? (lbl || val);
  }
  if (dict[lblKey]) {
    return dict[lblKey];
  }
  if (mode === 'summary') {
    if (dict[valKey]) return dict[valKey];
    if (/高清|hd/i.test(lbl)) return '高';
    if (/标准|standard/i.test(lbl)) return '标准';
  }
  return lbl;
}

const IMAGE_BACKGROUND_LABELS: Readonly<Record<string, string>> = Object.freeze({
  opaque: '不透明',
  transparent: '透明',
});

/**
 * 将图像 background 枚举映射为简短中文文案；保留未知值或自定义标签。
 */
export function formatImageBackgroundLabel(value: string, rawLabel?: string): string {
  const val = value.trim();
  const valKey = val.toLowerCase();
  const lbl = (rawLabel ?? '').trim();
  const lblKey = lbl.toLowerCase();
  if (!lbl || lblKey === valKey) {
    return IMAGE_BACKGROUND_LABELS[valKey] ?? (lbl || val);
  }
  return IMAGE_BACKGROUND_LABELS[lblKey] ?? lbl;
}

/**
 * 决定浮层中的质量 / 清晰度选项是否从分段控件升级为对称多行选择块。
 */
export function shouldUseQualityChoiceTile(
  options: ReadonlyArray<{ label: string }>,
  containerPx = 362,
): boolean {
  if (options.length >= 5) return true;
  if (options.some((opt) => [...opt.label].length > 4)) return true;
  return estimateSegmentOverflow(options.map((opt) => opt.label), containerPx);
}

export function formatImageSummary(
  params: EffectiveImageParams,
  locale: OperationLabelLocale = getLocale(),
): ImageSummaryFormatResult {
  // Issue #4113（F1）：与视频摘要 / SegmentControls 一致按当前 locale 解析模式名，
  // 否则英文界面图片节点的模式名会停在中文。
  const modeText = params.showModeUi
    ? resolveOperationLabel({ id: params.operation, label: params.operationLabel }, locale)
    : '';
  const isUpscaleWithoutRatio = params.operation === 'image_upscale' && (params.schema.aspectRatio?.options?.length ?? 0) === 0;
  const ratioText = isUpscaleWithoutRatio
    ? ''
    : (params.aspectRatio === 'auto' || params.aspectRatio === 'adaptive'
      ? '自适应'
      : (params.aspectRatio.trim() || DEFAULT_IMAGE_ASPECT_RATIO));
  const resolutionText = params.resolution ? params.resolution.trim().toUpperCase() : null;

  let qualityText: string | null = null;
  if (params.quality) {
    const option = params.schema.quality?.options?.find((opt) => opt.value === params.quality);
    qualityText = formatImageQualityLabel(params.quality, option?.label, 'summary');
  }
  const backgroundText = params.background === 'transparent' ? '透明背景' : null;
  const outputFormatText = params.outputFormat ? params.outputFormat.trim().toUpperCase() : null;

  const segments: string[] = [];
  if (ratioText) segments.push(ratioText);
  if (resolutionText) segments.push(resolutionText);
  if (qualityText) segments.push(qualityText);
  if (backgroundText) segments.push(backgroundText);
  if (outputFormatText) segments.push(outputFormatText);
  if (modeText) segments.push(modeText);

  return {
    modeText,
    ratioText,
    resolutionText,
    qualityText,
    backgroundText,
    ...(outputFormatText ? { outputFormatText } : {}),
    fullText: segments.join(' '),
  };
}
