/**
 * MediaViewerComposerData
 * 真实中枢模型目录投影与品牌映射（对齐中枢 serving/channel-groups.js 与 catalog/list.js）
 */

export const BRAND_NAME_MAP = {
  openai: 'OpenAI',
  bytedance: 'Seedance',
  seedance: 'Seedance',
  seedream: 'Seedream',
  minimax: 'MiniMax',
  kling: 'Kling',
  google: 'Google',
  midjourney: 'Midjourney',
  bfl: 'Black Forest Labs',
  anthropic: 'Claude',
  muse: 'Muse',
  wan: 'Wan',
  alibaba: 'Wan',
};

/** Client-side image task counts. This is not a gateway `n` parameter. */
export const IMAGE_BATCH_COUNTS = Object.freeze([1, 2, 4]);

/**
 * 将中枢原生列表转换为级联数据结构 (Brand -> Model -> Channel)
 *
 * @param {Array<object>} rawList
 * @returns {Array<{ brandId: string, brandName: string, models: Array<object> }>}
 */
export function parseCatalogToCascade(rawList = []) {
  const brandMap = new Map();

  for (const item of rawList || []) {
    if (!item || !item.id) continue;
    let fam = (item.family || 'common').toLowerCase();
    if (fam === 'bytedance') fam = 'seedance';
    if (fam === 'alibaba') fam = 'wan';
    const brandName = item.familyLabel || BRAND_NAME_MAP[fam] || item.family || '通用';

    if (!brandMap.has(fam)) {
      brandMap.set(fam, {
        brandId: fam,
        brandName,
        models: [],
      });
    }

    const brandEntry = brandMap.get(fam);
    const channels = (item.channelGroups || []).map((ch) => ({
      id: ch.id,
      wireGroup: ch.wireGroup,
      constraints: ch.constraints,
      enabled: ch.enabled !== false,
      default: ch.default === true,
      name: ch.label || ch.id,
      price: ch.pricing?.pointsEstimate ? `≈${ch.pricing.pointsEstimate} 积分` : '按量计费',
      points: (() => {
        const raw = ch.pricing?.pointsEstimate;
        if (raw === null || raw === undefined || raw === '') return null;
        const numeric = Number(raw);
        return Number.isFinite(numeric) && numeric >= 0 ? numeric : null;
      })(),
      tag: ch.badge || (ch.pricing?.billingMode === 'per_second' ? '按秒计费' : '按次专线'),
      billing: ch.pricing?.billingMode === 'per_second' ? '按秒计费' : '按条计费',
      ratio: ch.pricing?.discountRate && ch.pricing.discountRate > 1 ? `×${ch.pricing.discountRate.toFixed(2)}` : '',
      discount: ch.pricing?.discountRate && ch.pricing.discountRate < 1 ? `${Math.round(ch.pricing.discountRate * 10)} 折` : '',
    }));

    // 保证至少有一个默认渠道
    if (channels.length === 0) {
      channels.push({
        id: 'default',
        name: '标准版',
        price: '标准计费',
        tag: '官方默认通道',
        billing: '按条计费',
      });
    }

    const resolvedId = item.id;
    brandEntry.models.push({
      id: resolvedId,
      name: item.label || item.id,
      desc: item.subtitle || item.badge || '执行中枢精选模型',
      raw: item,
      channels,
    });
  }

  return Array.from(brandMap.values());
}

/**
 * Project image option domains from the model and the selected channel, keeping catalog order.
 * @param {{ raw?: { parameters?: Record<string, object> } }} [model]
 * @param {{ constraints?: { parameters?: Record<string, object> } }} [channel]
 * @returns {Record<'aspectRatio' | 'resolution' | 'n', { options: Array<{ value: string, label: string }>, defaultValue: string | undefined }>}
 */
export function imageParameterOptions(model, channel) {
  const parameters = model?.raw?.parameters || {};
  const constraints = channel?.constraints?.parameters || {};
  const domains = {};
  for (const field of ['aspectRatio', 'resolution']) {
    const definition = parameters[field];
    if (!definition || !Array.isArray(definition.options) || definition.options.length === 0) {
      domains[field] = { options: [], defaultValue: undefined };
      continue;
    }
    const constraint = constraints[field] || {};
    const options = definition.options
      .map((option) => {
        const value = String(option && typeof option === 'object' ? option.value : option);
        const label = option && typeof option === 'object' ? option.label : undefined;
        return { value, label: label || (value === 'auto' ? '自适应' : value) };
      })
      .filter(({ value }) => (
        (constraint.fixed === undefined || value === String(constraint.fixed))
        && (!Array.isArray(constraint.only) || constraint.only.some((allowed) => value === String(allowed)))
      ));
    const preferred = String(definition.defaultValue ?? definition.default ?? '');
    domains[field] = {
      options,
      defaultValue: options.find(({ value }) => value === preferred)?.value ?? options[0]?.value,
    };
  }
  // Batch is a client task-count policy, never a gateway parameter.
  domains.n = {
    options: IMAGE_BATCH_COUNTS.map((value) => ({ value: String(value), label: String(value) })),
    defaultValue: '1',
  };
  return domains;
}

const DEFAULT_VIDEO_RATIOS = Object.freeze(['16:9', '9:16', '1:1', '4:3', '3:4', '21:9', 'auto']);
const DEFAULT_VIDEO_RESOLUTIONS = Object.freeze(['480p', '720p', '1080p', '4k']);
const DEFAULT_VIDEO_OPERATIONS = Object.freeze(['文生视频', '首帧', '首尾帧', '全能参考', '视频编辑']);

const VIDEO_OP_LABELS = Object.freeze({
  text_to_video: '文生视频',
  first_frame: '首帧',
  first_last_frame: '首尾帧',
  video_multi_ref: '全能参考',
  omnipotent_reference: '全能参考',
  reference: '全能参考',
  video_edit: '视频编辑',
  edit: '视频编辑',
});

/**
 * Clamp and snap a candidate duration to the projected domain (discrete options
 * or continuous `[min, max]` lattice stepped from `min` by `step`).
 */
export function normalizeVideoDuration(value, domain) {
  if (!domain) return undefined;
  const isUnset = value === undefined || value === null || value === '';
  if (Array.isArray(domain.options)) {
    if (domain.options.length === 0) return undefined;
    if (isUnset) return domain.defaultValue;
    const numeric = Number(value);
    if (domain.options.includes(numeric)) return numeric;
    if (domain.allowAuto && numeric === -1) return -1;
    return domain.defaultValue;
  }
  const min = Number(domain.min);
  const max = Number(domain.max);
  if (!Number.isFinite(min) || !Number.isFinite(max) || min > max) return undefined;
  if (isUnset) return domain.defaultValue ?? min;
  const step = Number(domain.step) > 0 ? Number(domain.step) : 1;
  const numeric = Number(value);
  if (domain.allowAuto && numeric === -1) return -1;
  if (!Number.isFinite(numeric)) return domain.defaultValue ?? min;
  const clamped = Math.min(max, Math.max(min, numeric));
  const steps = (clamped - min) / step;
  if (Math.abs(steps - Math.round(steps)) < 1e-9) return clamped;
  const snapped = min + Math.round(steps) * step;
  return Math.min(max, Math.max(min, snapped));
}

/**
 * Project video option domains from the model/channel contract, falling back cleanly when omitted.
 * @param {object} [model]
 * @param {object} [channel]
 */
export function videoParameterOptions(model, channel) {
  const parameters = model?.raw?.parameters || {};
  const constraints = channel?.constraints?.parameters || {};

  const readField = (field, fallbackValues) => {
    const def = parameters[field];
    const rawOptions = Array.isArray(def?.options) && def.options.length > 0 ? def.options : fallbackValues;
    const constraint = constraints[field] || {};
    const options = rawOptions
      .map((option) => {
        const rawVal = String(option && typeof option === 'object' ? option.value : option);
        const value = rawVal === 'auto' ? '自适应' : rawVal;
        const label = (option && typeof option === 'object' && option.label) || value;
        return { value, rawVal, label };
      })
      .filter(({ value, rawVal }) => (
        (constraint.fixed === undefined || rawVal === String(constraint.fixed) || value === String(constraint.fixed))
        && (!Array.isArray(constraint.only) || constraint.only.some((a) => rawVal === String(a) || value === String(a)))
      ));
    const preferredRaw = String(def?.defaultValue ?? def?.default ?? '');
    const preferred = preferredRaw === 'auto' ? '自适应' : preferredRaw;
    return {
      options,
      defaultValue: options.find((o) => o.value === preferred || o.rawVal === preferredRaw)?.value ?? options[0]?.value,
    };
  };

  const aspectRatio = readField('aspectRatio', DEFAULT_VIDEO_RATIOS);
  const resolution = readField('resolution', DEFAULT_VIDEO_RESOLUTIONS);

  const durDef = parameters.duration || {};
  const durConstraint = constraints.duration || {};
  const modelMin = Number(durDef.range?.min ?? durDef.min);
  const modelMax = Number(durDef.range?.max ?? durDef.max);
  const constraintMin = Number(durConstraint.min);
  const constraintMax = Number(durConstraint.max);
  const hasModelMin = Number.isFinite(modelMin);
  const hasModelMax = Number.isFinite(modelMax);
  const hasConstraintMin = Number.isFinite(constraintMin);
  const hasConstraintMax = Number.isFinite(constraintMax);
  const minBound = hasModelMin && hasConstraintMin
    ? Math.max(modelMin, constraintMin)
    : (hasConstraintMin ? constraintMin : (hasModelMin ? modelMin : NaN));
  const maxBound = hasModelMax && hasConstraintMax
    ? Math.min(modelMax, constraintMax)
    : (hasConstraintMax ? constraintMax : (hasModelMax ? modelMax : NaN));
  const hasMinBound = Number.isFinite(minBound);
  const hasMaxBound = Number.isFinite(maxBound);

  const modelStep = Number(durDef.range?.step ?? durDef.step);
  const stepDur = Number.isFinite(modelStep) && modelStep > 0 ? modelStep : 1;

  const rawOptions = Array.isArray(durDef.options)
    ? durDef.options.map((opt) => Number(opt && typeof opt === 'object' ? opt.value : opt))
    : [];
  const positiveDeclaredOptions = [...new Set(
    rawOptions.filter((n) => Number.isFinite(n) && n > 0),
  )].sort((a, b) => a - b);

  const hasRangeStep = Boolean(
    durDef.range && typeof durDef.range === 'object'
    && Number.isFinite(Number(durDef.range.step)) && Number(durDef.range.step) > 0,
  );
  const hasDeclaredRange = Boolean(hasModelMin || hasModelMax || hasRangeStep);
  const hasPositiveOptions = positiveDeclaredOptions.length > 0;
  const modelAllowsAuto = durDef.allowAuto === true || rawOptions.includes(-1);
  const isAutoOnlyWithoutRange = !hasDeclaredRange && !hasMinBound && !hasMaxBound
    && !hasPositiveOptions && (rawOptions.length > 0 || durDef.allowAuto === true);

  const fixedNum = durConstraint.fixed === undefined || durConstraint.fixed === null || durConstraint.fixed === ''
    ? NaN
    : Number(durConstraint.fixed);
  const hasFixed = Number.isFinite(fixedNum);
  const hasOnly = Array.isArray(durConstraint.only);
  const allowAuto = Boolean(
    modelAllowsAuto
    && (!hasFixed || fixedNum === -1)
    && (!hasOnly || durConstraint.only.some((a) => Number(a) === -1)),
  );

  const matchesRangeStep = (n) => {
    if (!hasModelMin || !(stepDur > 0)) return true;
    const steps = (n - modelMin) / stepDur;
    return Math.abs(steps - Math.round(steps)) < 1e-9;
  };
  const inModelRange = (n) => (
    hasDeclaredRange
    && (!hasModelMin || n >= modelMin)
    && (!hasModelMax || n <= modelMax)
    && matchesRangeStep(n)
  );
  const inModelOptions = (n) => hasPositiveOptions && positiveDeclaredOptions.includes(n);
  const isModelAdmitted = (n) => {
    if (!Number.isFinite(n)) return false;
    if (n === -1) return modelAllowsAuto;
    if (n <= 0) return false;
    if (!hasDeclaredRange && !hasPositiveOptions) return !isAutoOnlyWithoutRange;
    return inModelRange(n) || inModelOptions(n);
  };

  const hasOffLatticePositiveOption = hasDeclaredRange
    && positiveDeclaredOptions.some((n) => !inModelRange(n));
  const isDiscreteDuration = hasFixed
    || hasOnly
    || isAutoOnlyWithoutRange
    || (hasPositiveOptions && !hasDeclaredRange)
    || hasOffLatticePositiveOption;

  const preferredDur = Number(durDef.defaultValue ?? durDef.default);
  const admittedPreferredDur = (
    Number.isFinite(preferredDur)
    && preferredDur > 0
    && isModelAdmitted(preferredDur)
    && (!hasConstraintMin || preferredDur >= constraintMin)
    && (!hasConstraintMax || preferredDur <= constraintMax)
  ) ? preferredDur : 0;

  let rawCandidates = [];
  if (isDiscreteDuration) {
    if (hasFixed) {
      rawCandidates = [fixedNum];
    } else if (hasOnly) {
      rawCandidates = durConstraint.only.map((opt) => Number(opt));
    } else if (hasOffLatticePositiveOption) {
      const enumMin = hasMinBound ? minBound : (hasMaxBound ? Math.min(4, Math.max(1, maxBound)) : 4);
      const enumMax = hasMaxBound
        ? maxBound
        : Math.max(15, enumMin, admittedPreferredDur, ...positiveDeclaredOptions);
      const latticeStart = hasModelMin
        ? modelMin + Math.ceil((enumMin - modelMin - 1e-9) / stepDur) * stepDur
        : enumMin;
      const rangeVals = [];
      if (latticeStart <= enumMax + 1e-9) {
        const count = Math.min(1000, Math.floor((enumMax - latticeStart + 1e-9) / stepDur));
        for (let i = 0; i <= count; i += 1) {
          rangeVals.push(latticeStart + i * stepDur);
        }
      }
      rawCandidates = [...(allowAuto ? [-1] : []), ...rangeVals, ...positiveDeclaredOptions];
    } else if (hasPositiveOptions && !hasDeclaredRange) {
      rawCandidates = [...(allowAuto ? [-1] : []), ...positiveDeclaredOptions];
    } else if (isAutoOnlyWithoutRange && allowAuto) {
      rawCandidates = [-1];
    }
  }

  const durationOptions = isDiscreteDuration
    ? [...new Set(
        rawCandidates
          .filter((n) => isModelAdmitted(n))
          .filter((n) => (
            (!hasFixed || n === fixedNum)
            && (!hasOnly || durConstraint.only.some((a) => Number(a) === n))
            && (n === -1 || ((!hasConstraintMin || n >= constraintMin) && (!hasConstraintMax || n <= constraintMax)))
          )),
      )].sort((a, b) => a - b)
    : [];

  const rawEffectiveMin = hasMinBound ? minBound : (hasMaxBound ? Math.min(4, Math.max(1, maxBound)) : 4);
  const rawEffectiveMax = hasMaxBound ? maxBound : Math.max(15, rawEffectiveMin, admittedPreferredDur);
  const effectiveMin = !isDiscreteDuration && hasModelMin && stepDur > 0
    ? modelMin + Math.ceil((rawEffectiveMin - modelMin - 1e-9) / stepDur) * stepDur
    : rawEffectiveMin;
  const effectiveMax = !isDiscreteDuration && hasModelMin && stepDur > 0
    ? modelMin + Math.floor((rawEffectiveMax - modelMin + 1e-9) / stepDur) * stepDur
    : rawEffectiveMax;
  const impossibleContinuousRange = !isDiscreteDuration && effectiveMin > effectiveMax;
  const useDiscreteOutput = isDiscreteDuration || impossibleContinuousRange;
  const effectiveDiscreteOptions = isDiscreteDuration
    ? durationOptions
    : (impossibleContinuousRange && allowAuto ? [-1] : []);

  const minDur = useDiscreteOutput
    ? (effectiveDiscreteOptions.length > 0 ? effectiveDiscreteOptions[0] : null)
    : effectiveMin;
  const maxDur = useDiscreteOutput
    ? (effectiveDiscreteOptions.length > 0 ? effectiveDiscreteOptions[effectiveDiscreteOptions.length - 1] : null)
    : effectiveMax;
  let defaultDuration;
  if (useDiscreteOutput) {
    defaultDuration = effectiveDiscreteOptions.length > 0
      ? (effectiveDiscreteOptions.includes(preferredDur) ? preferredDur : effectiveDiscreteOptions[0])
      : null;
  } else {
    const continuousDomain = { min: effectiveMin, max: effectiveMax, step: stepDur, options: null, allowAuto };
    const candidate = (allowAuto && preferredDur === -1)
      ? -1
      : (Number.isFinite(preferredDur) && preferredDur > 0 ? preferredDur : 5);
    defaultDuration = normalizeVideoDuration(candidate, continuousDomain);
  }

  const rawOps = Array.isArray(model?.raw?.operations) && model.raw.operations.length > 0
    ? model.raw.operations.map((op) => VIDEO_OP_LABELS[op?.id || op] || op?.label || String(op?.id || op)).filter(Boolean)
    : [];
  const operations = rawOps.length > 0 ? [...new Set(rawOps)] : DEFAULT_VIDEO_OPERATIONS;

  return {
    aspectRatio,
    resolution,
    duration: {
      min: minDur,
      max: maxDur,
      step: stepDur,
      defaultValue: defaultDuration,
      allowAuto,
      options: useDiscreteOutput ? effectiveDiscreteOptions : null,
    },
    operations,
  };
}

/** Prefer the catalog's declared default without changing channel identity or order. */
export function defaultMediaChannel(model) {
  const channels = (model?.channels || []).filter((channel) => channel.enabled !== false);
  return channels.find((channel) => channel.default) || channels[0];
}
