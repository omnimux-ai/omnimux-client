/**
 * MediaViewerComposerData
 * 真实中枢模型目录投影与品牌映射（对齐中枢 serving/channel-groups.js 与 catalog/list.js）。
 * 参数域合并、线路约束收窄与分组视频变体协调统一委托 @omnimux/generation-capabilities；
 * 档位文案与结构化报价清洗统一委托 @omnimux/client-shared/model-contracts。
 */
import { getCanonicalBrandName, isValidBrandId } from 'dsh-ui-kit/model-brands';
import {
  formatBillingLabel,
  formatChannelGroupDisplayLabel,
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

const RESOLUTION_RANK = Object.freeze({
  '360p': 1,
  '480p': 2,
  '540p': 3,
  '720p': 4,
  '768p': 5,
  '1080p': 6,
  '1k': 6,
  '1.5k': 7,
  '2k': 8,
  '4k': 9,
});

function resolutionSortKey(label) {
  const key = String(label || '').trim().toLowerCase();
  return Object.prototype.hasOwnProperty.call(RESOLUTION_RANK, key) ? RESOLUTION_RANK[key] : Number.POSITIVE_INFINITY;
}

/**
 * Strip middot separators from legacy catalog subtitles/badges for UI display.
 *
 * @param {unknown} text
 * @returns {string}
 */
export function sanitizeCascadeCopy(text) {
  if (typeof text !== 'string') return '';
  return text
    .replace(/\s*·\s*/g, ' / ')
    .replace(/\s+\/\s+(?:\/\s*)+/g, ' / ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^(?:\/\s*)+|(?:\s*\/)+$/g, '')
    .trim();
}

function inferCatalogItemKind(item, channels, explicitKind) {
  if (explicitKind === 'image' || explicitKind === 'video') return explicitKind;
  if (item?.effectiveImageVersion !== undefined) return 'image';
  if (item?.effectiveVideoVersion !== undefined) return 'video';
  if ((channels || []).some((ch) => Array.isArray(ch?.effectiveOperations)
    && ch.effectiveOperations.some((op) => op?.output?.type === 'video'))) {
    return 'video';
  }
  const ops = Array.isArray(item?.operations) ? item.operations : [];
  if (ops.some((op) => op?.output?.type === 'video' || /video|first_frame|first_last_frame/i.test(String(op?.id || '')))) {
    return 'video';
  }
  return 'image';
}

/**
 * Derive model card capability copy from the projected active/default line contract
 * so video cards never display stale static middots or unsupported `有声` flags.
 *
 * @param {{ kind?: string, model?: object, channel?: object }} [input]
 * @returns {string}
 */
export function formatModelCapabilityDesc({ kind, model, channel, operationId } = {}) {
  const fallback = sanitizeCascadeCopy(
    model?.raw?.subtitle || model?.subtitle || model?.raw?.badge || model?.badge || '',
  );
  const resolvedKind = inferCatalogItemKind(
    model?.raw ?? model,
    channel ? [channel] : (model?.channels || []),
    kind,
  );

  if (resolvedKind !== 'video') {
    return fallback;
  }

  const projected = projectMediaParameterDomains({
    kind: 'video',
    model,
    channel,
    operationId,
  });

  const parts = [];
  const resOptions = projected.resolution?.options || [];
  if (resOptions.length === 1) {
    const single = String(resOptions[0].label || resOptions[0].value || '').trim();
    if (single) parts.push(single);
  } else if (resOptions.length >= 2) {
    const labels = resOptions
      .map((opt) => String(opt.label || opt.value || '').trim())
      .filter(Boolean);
    const ranked = labels.map((label, index) => ({ label, index, rank: resolutionSortKey(label) }));
    const allRanked = ranked.every((entry) => Number.isFinite(entry.rank));
    if (allRanked) {
      ranked.sort((a, b) => a.rank - b.rank || a.index - b.index);
      const first = ranked[0].label;
      const last = ranked[ranked.length - 1].label;
      parts.push(first === last ? first : `${first}–${last}`);
    } else if (labels.length > 0) {
      parts.push(labels.join('/'));
    }
  }

  const dur = projected.duration;
  if (dur && dur.declared !== false) {
    let durText = '';
    if (Array.isArray(dur.options) && dur.options.length > 0) {
      const nums = dur.options
        .map((opt) => (typeof opt === 'object' && opt !== null ? Number(opt.value) : Number(opt)))
        .filter((val) => Number.isFinite(val) && val > 0)
        .sort((a, b) => a - b);
      if (nums.length === 1) durText = `${nums[0]}s`;
      else if (nums.length >= 2) durText = nums[0] === nums[nums.length - 1] ? `${nums[0]}s` : `${nums[0]}–${nums[nums.length - 1]}s`;
    } else if (Number.isFinite(dur.min) && Number.isFinite(dur.max)) {
      durText = dur.min === dur.max ? `${dur.min}s` : `${dur.min}–${dur.max}s`;
    }
    if (dur.allowAuto) {
      durText = durText ? `${durText} 自动` : '自动';
    }
    if (durText) parts.push(durText);
  }

  if (projected.sound?.supported === true) {
    parts.push('有声');
  }

  return parts.length > 0 ? parts.join(' / ') : fallback;
}

/**
 * 将中枢原生列表转换为级联数据结构 (Brand -> Model -> Channel)，
 * 完整保留结构化报价 `pricing` 与分组视频 `effectiveOperations`。
 *
 * @param {Array<object>} rawList
 * @param {'image' | 'video'} [kind]
 * @returns {Array<{ brandId: string, brandName: string, models: Array<object> }>}
 */
export function parseCatalogToCascade(rawList = [], kind) {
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
      const rawName = ch.label || ch.id;
      const displayName = formatChannelGroupDisplayLabel(rawName, {
        modelId: item.id,
        modelName: item.label || item.id,
      });
      const fullName = (typeof ch.fullLabel === 'string' && ch.fullLabel.trim() && ch.fullLabel.trim() !== displayName)
        ? ch.fullLabel.trim()
        : (rawName !== displayName ? rawName : '');
      return {
        id: ch.id,
        wireGroup: ch.wireGroup,
        constraints: ch.constraints,
        enabled: ch.enabled !== false,
        default: ch.default === true,
        ...(ch.defaultOperationId ? { defaultOperationId: ch.defaultOperationId } : {}),
        ...(ch.effectiveVersion !== undefined ? { effectiveVersion: ch.effectiveVersion } : {}),
        ...(Array.isArray(ch.effectiveOperations) ? { effectiveOperations: ch.effectiveOperations } : {}),
        name: displayName,
        ...(fullName ? { fullName } : {}),
        pricing: sanitizedPricing,
        price: formatPriceLabel(sanitizedPricing ?? ch.pricing, { emptyLabel: '按量计费' }),
        points: (() => {
          const raw = sanitizedPricing?.pointsEstimate ?? ch.pricing?.pointsEstimate;
          if (raw === null || raw === undefined || raw === '') return null;
          const numeric = Number(raw);
          return Number.isFinite(numeric) && numeric >= 0 ? numeric : null;
        })(),
        tag: sanitizeCascadeCopy(ch.badge || ''),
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

    const modelEntry = {
      id: item.id,
      name: item.label || item.id,
      desc: '',
      ...(item.effectiveVideoVersion !== undefined ? { effectiveVideoVersion: item.effectiveVideoVersion } : {}),
      ...(item.effectiveImageVersion !== undefined ? { effectiveImageVersion: item.effectiveImageVersion } : {}),
      raw: item,
      channels,
    };
    const defaultCh = defaultMediaChannel(modelEntry);
    modelEntry.desc = formatModelCapabilityDesc({
      kind: inferCatalogItemKind(item, channels, kind),
      model: modelEntry,
      channel: defaultCh,
    });
    brandEntry.models.push(modelEntry);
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
