/**
 * MediaViewerComposerData
 * 真实中枢模型目录投影与品牌映射（对齐中枢 serving/channel-groups.js 与 catalog/list.js）。
 * 参数域合并、线路约束收窄与分组视频变体协调统一委托 @omnimux/generation-capabilities；
 * 档位文案与结构化报价清洗统一委托 @omnimux/client-shared/model-contracts。
 */
import { getCanonicalBrandName, isValidBrandId } from 'dsh-ui-kit/model-brands';
import {
  formatBillingLabel,
  formatImageBackgroundLabel,
  formatImageQualityLabel,
  formatOutputFormatLabel,
  formatPriceLabel,
  mapLegacyOperation,
  sanitizeGenerationPricing,
} from '@omnimux/client-shared/model-contracts';
import {
  matchEffectiveVideoVariant,
  normalizeProjectedDuration,
  projectMediaParameterDomains,
} from '../../lib/generation-core.js';

const MEDIA_SUBFAMILY_LABELS = Object.freeze({
  seedance: 'Seedance',
  seedream: 'Seedream',
  wan: 'Wan',
  bfl: 'Black Forest Labs',
  anthropic: 'Claude',
});

/** Client-side image task counts. This is not a gateway `n` parameter. */
export const IMAGE_BATCH_COUNTS = Object.freeze([1, 2, 4]);

const VIDEO_OP_LABELS = Object.freeze({
  text_to_video: '文生视频',
  first_frame: '首帧',
  first_last_frame: '首尾帧',
  video_multi_ref: '全能参考',
  omnipotent_reference: '全能参考',
  video_edit: '视频编辑',
  edit: '视频编辑',
});

/**
 * 将中枢原生列表转换为级联数据结构 (Brand -> Model -> Channel)，
 * 完整保留结构化报价 `pricing` 与分组视频 `effectiveOperations`。
 *
 * @param {Array<object>} rawList
 * @returns {Array<{ brandId: string, brandName: string, models: Array<object> }>}
 */
export function parseCatalogToCascade(rawList = []) {
  const brandMap = new Map();

  for (const item of rawList || []) {
    if (!item || !item.id) continue;
    let fam = (item.family || (isValidBrandId(item.brandId) ? item.brandId : 'common')).toLowerCase();
    if (fam === 'bytedance') fam = 'seedance';
    if (fam === 'alibaba') fam = 'wan';
    const brandName =
      item.familyLabel
      || item.brandName
      || MEDIA_SUBFAMILY_LABELS[fam]
      || getCanonicalBrandName(fam)
      || (isValidBrandId(item.brandId) ? getCanonicalBrandName(item.brandId) : null)
      || item.family
      || item.brandId
      || '通用';

    if (!brandMap.has(fam)) {
      brandMap.set(fam, {
        brandId: fam,
        brandName,
        models: [],
      });
    }

    const brandEntry = brandMap.get(fam);
    const channels = (item.channelGroups || []).map((ch) => {
      const sanitizedPricing = sanitizeGenerationPricing(ch.pricing) ?? null;
      return {
        id: ch.id,
        wireGroup: ch.wireGroup,
        constraints: ch.constraints,
        enabled: ch.enabled !== false,
        default: ch.default === true,
        ...(ch.defaultOperationId ? { defaultOperationId: ch.defaultOperationId } : {}),
        ...(ch.effectiveVersion !== undefined ? { effectiveVersion: ch.effectiveVersion } : {}),
        ...(Array.isArray(ch.effectiveOperations) ? { effectiveOperations: ch.effectiveOperations } : {}),
        name: ch.label || ch.id,
        pricing: sanitizedPricing,
        price: formatPriceLabel(sanitizedPricing ?? ch.pricing, { emptyLabel: '按量计费' }),
        points: (() => {
          const raw = sanitizedPricing?.pointsEstimate ?? ch.pricing?.pointsEstimate;
          if (raw === null || raw === undefined || raw === '') return null;
          const numeric = Number(raw);
          return Number.isFinite(numeric) && numeric >= 0 ? numeric : null;
        })(),
        tag: ch.badge || '',
        billing: formatBillingLabel(sanitizedPricing?.billingMode ?? ch.pricing?.billingMode) || '按条计费',
        ratio: ch.pricing?.discountRate && ch.pricing.discountRate > 1 ? `×${ch.pricing.discountRate.toFixed(2)}` : '',
        discount: ch.pricing?.discountRate && ch.pricing.discountRate < 1 ? `${Math.round(ch.pricing.discountRate * 10)} 折` : '',
      };
    });

    if (channels.length === 0) {
      channels.push({
        id: 'default',
        name: '标准版',
        pricing: null,
        price: '标准计费',
        tag: '',
        billing: '按条计费',
      });
    }

    brandEntry.models.push({
      id: item.id,
      name: item.label || item.id,
      desc: item.subtitle || item.badge || '',
      ...(item.effectiveVideoVersion !== undefined ? { effectiveVideoVersion: item.effectiveVideoVersion } : {}),
      raw: item,
      channels,
    });
  }

  return Array.from(brandMap.values());
}

/**
 * Project image curated option domains from model, active operation, and selected channel.
 * @param {object} [model]
 * @param {object} [channel]
 * @param {string} [operationId]
 */
export function imageParameterOptions(model, channel, operationId) {
  const projected = projectMediaParameterDomains({
    kind: 'image',
    model,
    channel,
    operationId,
  });

  const formatDomain = (field, domain) => {
    const options = (domain?.options || []).map((opt) => {
      if (field === 'quality') {
        return { ...opt, label: formatImageQualityLabel(opt.value, opt.label, 'popover') };
      }
      if (field === 'background') {
        return { ...opt, label: formatImageBackgroundLabel(opt.value, opt.label) };
      }
      if (field === 'outputFormat') {
        return { ...opt, label: formatOutputFormatLabel(opt.value) };
      }
      return opt;
    });
    return {
      options,
      defaultValue: domain?.defaultValue,
      readOnly: options.length === 1,
      declared: options.length > 0,
    };
  };

  return {
    aspectRatio: formatDomain('aspectRatio', projected.aspectRatio),
    resolution: formatDomain('resolution', projected.resolution),
    quality: formatDomain('quality', projected.quality),
    background: formatDomain('background', projected.background),
    outputFormat: formatDomain('outputFormat', projected.outputFormat),
    // Batch is a client task-count policy, never a gateway parameter.
    n: {
      options: IMAGE_BATCH_COUNTS.map((value) => ({ value: String(value), label: String(value) })),
      defaultValue: '1',
      readOnly: false,
      declared: true,
    },
  };
}

/**
 * Clamp and snap a candidate duration to the projected domain (discrete options
 * or continuous `[min, max]` lattice stepped from `min` by `step`).
 */
export function normalizeVideoDuration(value, domain) {
  return normalizeProjectedDuration(value, domain);
}

/**
 * Reconcile a single video parameter edit against grouped `effectiveOperations`
 * so the resulting parameter set always belongs to one coherent variant.
 *
 * @param {object} [channel]
 * @param {string} [operationId]
 * @param {Record<string, unknown>} [candidateParams]
 * @param {string} [changedKey]
 */
export function reconcileVideoParamsForChange(channel, operationId, candidateParams, changedKey) {
  const variants = Array.isArray(channel?.effectiveOperations) ? channel.effectiveOperations : [];
  if (variants.length === 0) {
    return { variant: null, reconciledParams: { ...(candidateParams || {}) } };
  }
  return matchEffectiveVideoVariant(variants, operationId, candidateParams, changedKey);
}

/**
 * Project video option domains strictly from the model/operation/channel contract.
 * Never fabricates fallback ratios, resolutions, sound flags, or durations.
 * @param {object} [model]
 * @param {object} [channel]
 * @param {string} [operationId]
 * @param {Record<string, unknown>} [currentParams]
 */
export function videoParameterOptions(model, channel, operationId, currentParams) {
  const projected = projectMediaParameterDomains({
    kind: 'video',
    model,
    channel,
    operationId,
    currentParams,
  });

  const formatOutputDomain = (domain) => {
    const options = (domain?.options || []).map((opt) => ({
      ...opt,
      label: formatOutputFormatLabel(opt.value),
    }));
    return {
      options,
      defaultValue: domain?.defaultValue,
      readOnly: options.length === 1,
      declared: options.length > 0,
    };
  };

  const operations = [...new Set(
    (projected.operations || [])
      .map((rawOpId) => {
        const canonicalId = typeof rawOpId === 'string' ? (mapLegacyOperation(rawOpId) || rawOpId) : '';
        return VIDEO_OP_LABELS[canonicalId] || VIDEO_OP_LABELS[rawOpId] || String(rawOpId || '');
      })
      .filter(Boolean),
  )];

  return {
    isGrouped: projected.isGrouped,
    operationId: projected.operationId,
    effectiveVariant: projected.effectiveVariant,
    aspectRatio: projected.aspectRatio,
    resolution: projected.resolution,
    sound: projected.sound,
    duration: projected.duration,
    outputFormat: formatOutputDomain(projected.outputFormat),
    operations,
  };
}

/** Prefer the catalog's declared default without changing channel identity or order. */
export function defaultMediaChannel(model) {
  const channels = (model?.channels || []).filter((channel) => channel.enabled !== false);
  return channels.find((channel) => channel.default) || channels[0];
}
