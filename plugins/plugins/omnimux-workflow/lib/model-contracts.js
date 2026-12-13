// Generated from @omnimux/client-shared; source-sha256: 2f7589a5b1c9798f6b16cd2b367f0c785705b3431ebbdacabd7af6abf51ea0c5

// src/model-contracts.js
var LEGACY_OPERATION_MAP = Object.freeze({
  reference: "video_multi_ref",
  first_last_frame: "first_last_frame",
  first_frame: "first_frame",
  end_frame: "end_frame",
  endframe: "end_frame",
  "end-frame": "end_frame",
  text_to_video: "text_to_video",
  i2v: "first_frame",
  t2v: "text_to_video",
  flf: "first_last_frame",
  avatar: "digital_human",
  digital_human: "digital_human",
  tts: "text_to_speech",
  asr: "speech_to_text",
  stt: "speech_to_text",
  music: "text_to_music",
  t2i: "text_to_image",
  i2i: "image_to_image",
  image_edit: "multi_reference"
});
function mapLegacyOperation(raw) {
  const key = String(raw ?? "").trim();
  if (!key) return "";
  return Object.prototype.hasOwnProperty.call(LEGACY_OPERATION_MAP, key) ? LEGACY_OPERATION_MAP[key] : key;
}
var BYOK_DEFAULT_BADGE = "\u81EA\u5907 API Key / \u76F4\u8FDE\u4E13\u7EBF";
var BYOK_PROVIDER_DISPLAY_MAP = Object.freeze({
  fal: Object.freeze({
    id: "byok-fal",
    label: "\u6211\u7684 fal.ai",
    badge: BYOK_DEFAULT_BADGE,
    chipLabel: "\u6309\u9700\u81EA\u4ED8",
    provider: "fal-ai"
  }),
  openai: Object.freeze({
    id: "byok-openai",
    label: "\u6211\u7684 OpenAI",
    badge: BYOK_DEFAULT_BADGE,
    chipLabel: "\u6309\u9700\u81EA\u4ED8",
    provider: "openai"
  }),
  openrouter: Object.freeze({
    id: "byok-openrouter",
    label: "\u6211\u7684 OpenRouter",
    badge: BYOK_DEFAULT_BADGE,
    chipLabel: "\u6309\u9700\u81EA\u4ED8",
    provider: "custom-http"
  }),
  siliconflow: Object.freeze({
    id: "byok-siliconflow",
    label: "\u6211\u7684 SiliconFlow",
    badge: BYOK_DEFAULT_BADGE,
    chipLabel: "\u6309\u9700\u81EA\u4ED8",
    provider: "custom-http"
  }),
  custom: Object.freeze({
    id: "byok-custom",
    label: "\u6211\u7684 \u81EA\u5EFA\u7AEF\u70B9",
    badge: BYOK_DEFAULT_BADGE,
    chipLabel: "\u5185\u90E8\u4E13\u7EBF",
    provider: "custom-http"
  })
});
function parseModelAndGroup(input, options = {}) {
  if (typeof input !== "string") return { modelId: "", group: null };
  const trimmed = input.trim();
  if (!trimmed) return { modelId: "", group: null };
  const normalize = typeof options?.normalizeModelId === "function" ? options.normalizeModelId : (id) => id;
  const strictSingleAt = options?.strictSingleAt === true;
  const atIndex = trimmed.indexOf("@");
  if (atIndex < 0) {
    return { modelId: normalize(trimmed), group: null };
  }
  if (strictSingleAt && atIndex !== trimmed.lastIndexOf("@")) {
    return { modelId: "", group: null };
  }
  const rawModel = trimmed.slice(0, atIndex).trim();
  const rawGroup = trimmed.slice(atIndex + 1).trim();
  const modelId = rawModel ? normalize(rawModel) : "";
  if (strictSingleAt && !modelId) {
    return { modelId: "", group: null };
  }
  return {
    modelId,
    group: rawGroup || null
  };
}
function normalizedGroupId(value) {
  const id = typeof value === "string" ? value.trim() : "";
  return id && id !== "auto" ? id : void 0;
}
function readChannelRouting(routing, inlineGroup) {
  const row = routing && typeof routing === "object" && !Array.isArray(routing) ? routing : void 0;
  const channelGroupId = normalizedGroupId(row?.channelGroupId);
  const legacyGroup = normalizedGroupId(row?.group);
  const modelGroup = normalizedGroupId(inlineGroup);
  const allowedGroups = (Array.isArray(row?.allowedGroups) ? row.allowedGroups : []).map(normalizedGroupId).filter((id) => id !== void 0);
  const requestedGroups = [
    ...new Set(
      [channelGroupId, ...allowedGroups, legacyGroup, modelGroup].filter((id) => id !== void 0)
    )
  ];
  const rawStrategy = row?.strategy;
  const strategy = rawStrategy === "auto" || rawStrategy === "cost_first" || rawStrategy === "stability_first" ? rawStrategy : void 0;
  return {
    channelGroupId,
    allowedGroups,
    requestedGroups,
    strategy,
    sourceType: row?.sourceType,
    pinnedGroup: channelGroupId ?? legacyGroup ?? modelGroup
  };
}
function isByokGroup(groupOrId) {
  if (typeof groupOrId === "string") return groupOrId.startsWith("byok-");
  return Boolean(
    groupOrId && (groupOrId.category === "byok" || groupOrId.sourceType === "byok" || groupOrId.id?.startsWith("byok-"))
  );
}
function isChannelGroupAvailable(group) {
  return group.enabled !== false && group.isAvailable !== false;
}
function findDefaultChannelGroup(groups) {
  const defaults = groups.filter(
    (group) => group.default === true && isChannelGroupAvailable(group) && !isByokGroup(group)
  );
  return defaults.length === 1 ? defaults[0] : void 0;
}
function findSelectedChannelGroup(groups, routing, inlineGroup, requireConsistentSelection = false) {
  const { requestedGroups, sourceType } = readChannelRouting(routing, inlineGroup);
  if (!requestedGroups.length) return void 0;
  const available = groups.filter(
    (group) => isChannelGroupAvailable(group) && (sourceType !== "byok" || isByokGroup(group))
  );
  const matches = requestedGroups.map((id) => {
    const exact = groups.find((group) => group.id === id);
    return exact ? available.filter((group) => group === exact) : available.filter((group) => group.wireGroup === id);
  });
  if (!requireConsistentSelection) {
    return matches.find((candidates) => candidates.length)?.[0];
  }
  const consistent = available.filter(
    (group) => matches.every((candidates) => candidates.includes(group))
  );
  return consistent.length === 1 ? consistent[0] : void 0;
}
var MAX_GENERATION_ERROR_OPERATIONS = 20;
var MAX_GENERATION_ERROR_SUGGESTED_GROUPS = 12;
var MAX_GENERATION_ERROR_DEPTH = 3;
var IGNORED_GENERATION_WRAPPER_CODES = /* @__PURE__ */ new Set(["ADAPTER_FAILED", "adapter-failed"]);
var ALLOWED_QUOTE_KINDS = /* @__PURE__ */ new Set(["fixed", "linear", "tiered", "token", "dynamic"]);
function readTrimmedText(value) {
  if (typeof value !== "string") return void 0;
  const trimmed = value.trim();
  return trimmed ? trimmed : void 0;
}
function asPlainRecord(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : void 0;
}
function parseJsonEnvelope(value) {
  if (typeof value !== "string") return value;
  const trimmed = value.trim();
  if (!trimmed || trimmed[0] !== "{" && trimmed[0] !== "[") return value;
  try {
    return JSON.parse(trimmed);
  } catch {
    return value;
  }
}
function sanitizeNumericRange(raw) {
  const row = asPlainRecord(raw);
  if (!row) return void 0;
  if (typeof row.min === "number" && Number.isFinite(row.min) && typeof row.max === "number" && Number.isFinite(row.max)) {
    return { min: row.min, max: row.max };
  }
  return void 0;
}
function sanitizePricingTiers(raw) {
  if (!Array.isArray(raw)) return void 0;
  const out = [];
  for (const item of raw) {
    if (out.length >= 16) break;
    const rec = asPlainRecord(item);
    const unitUsd = rec?.unitUsd ?? rec?.unit_usd;
    const points = rec?.points;
    if (!rec || typeof unitUsd !== "number" || !Number.isFinite(unitUsd) || typeof points !== "number" || !Number.isFinite(points)) {
      continue;
    }
    const whenRow = asPlainRecord(rec.when);
    const when = {};
    if (whenRow) {
      for (const [k, v] of Object.entries(whenRow)) {
        if (typeof v === "string" && v.trim()) when[k] = v.trim();
      }
    }
    const tier = readTrimmedText(rec.tier);
    out.push({ ...tier ? { tier } : {}, when, unitUsd, points });
  }
  return out.length > 0 ? out : void 0;
}
function sanitizeNumberMap(raw) {
  const row = asPlainRecord(raw);
  if (!row) return void 0;
  const out = {};
  for (const [key, val] of Object.entries(row)) {
    if (Object.keys(out).length >= 16) break;
    if (typeof val === "number" && Number.isFinite(val)) out[key] = val;
  }
  return Object.keys(out).length > 0 ? out : void 0;
}
var PRICING_NUMERIC_KEYS = Object.freeze([
  ["unitPriceUsd", "unit_price_usd"],
  ["groupRatio", "group_ratio"],
  ["pointsEstimate", "points_estimate"],
  ["effectiveUnitPriceUsd", "effective_unit_price_usd"],
  ["discountRate", "discount_rate"],
  ["priceRatio", "price_ratio"],
  ["sortWeight", "sort_weight"]
]);
function sanitizeGenerationPricing(raw) {
  const row = asPlainRecord(raw);
  if (!row) return void 0;
  const out = {};
  const billingMode = readTrimmedText(row.billingMode ?? row.billing_mode);
  if (billingMode) out.billingMode = billingMode;
  for (const [camel, snake] of PRICING_NUMERIC_KEYS) {
    const val = Object.prototype.hasOwnProperty.call(row, camel) ? row[camel] : row[snake];
    if (val === null) {
      out[camel] = null;
    } else if (typeof val === "number" && Number.isFinite(val)) {
      out[camel] = val;
    }
  }
  const pointsNote = readTrimmedText(row.pointsNote ?? row.points_note);
  if (pointsNote) out.pointsNote = pointsNote;
  const quoteKind = readTrimmedText(row.quoteKind ?? row.quote_kind);
  if (quoteKind && ALLOWED_QUOTE_KINDS.has(quoteKind)) out.quoteKind = quoteKind;
  const quoteUnit = readTrimmedText(row.quoteUnit ?? row.quote_unit);
  if (quoteUnit) out.quoteUnit = quoteUnit;
  const pointsRange = sanitizeNumericRange(row.pointsRange ?? row.points_range);
  if (pointsRange) out.pointsRange = pointsRange;
  const unitPriceRangeUsd = sanitizeNumericRange(row.unitPriceRangeUsd ?? row.unit_price_range_usd);
  if (unitPriceRangeUsd) out.unitPriceRangeUsd = unitPriceRangeUsd;
  const tiers = sanitizePricingTiers(row.tiers);
  if (tiers) out.tiers = tiers;
  const tokenRates = sanitizeNumberMap(row.tokenRates ?? row.token_rates);
  if (tokenRates) out.tokenRates = tokenRates;
  return Object.keys(out).length > 0 ? out : void 0;
}
function buildOperationEntry(id, rawLabel, rawLabelEn, options) {
  const approved = typeof options?.resolveLabel === "function" ? options.resolveLabel(id) : void 0;
  const label = rawLabel || approved || id;
  const resolvedEn = rawLabelEn || (typeof options?.resolveLabelEn === "function" ? options.resolveLabelEn(id, label) : void 0);
  return {
    id,
    label,
    ...resolvedEn && resolvedEn !== label ? { labelEn: resolvedEn } : {}
  };
}
function parseGenerationOperationsList(raw, options) {
  if (!Array.isArray(raw)) return void 0;
  const seen = /* @__PURE__ */ new Set();
  const out = [];
  for (const item of raw) {
    if (out.length >= MAX_GENERATION_ERROR_OPERATIONS) break;
    if (typeof item === "string") {
      const id2 = readTrimmedText(item);
      if (!id2 || seen.has(id2)) continue;
      seen.add(id2);
      out.push(buildOperationEntry(id2, void 0, void 0, options));
      continue;
    }
    const row = asPlainRecord(item);
    if (!row) continue;
    const id = readTrimmedText(row.id ?? row.operation ?? row.operation_id);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(
      buildOperationEntry(
        id,
        readTrimmedText(row.label),
        readTrimmedText(row.labelEn ?? row.label_en),
        options
      )
    );
  }
  return out.length > 0 ? out : void 0;
}
function parseGenerationSuggestedGroups(raw, options) {
  if (!Array.isArray(raw)) return void 0;
  const seen = /* @__PURE__ */ new Set();
  const out = [];
  for (const item of raw) {
    if (out.length >= MAX_GENERATION_ERROR_SUGGESTED_GROUPS) break;
    if (typeof item === "string") {
      const id2 = readTrimmedText(item);
      if (!id2 || seen.has(id2)) continue;
      seen.add(id2);
      out.push({ id: id2, label: id2 });
      continue;
    }
    const row = asPlainRecord(item);
    if (!row) continue;
    const id = readTrimmedText(
      row.id ?? row.group ?? row.groupId ?? row.group_id ?? row.wireGroup ?? row.wire_group
    );
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const label = readTrimmedText(row.label ?? row.groupLabel ?? row.group_label) || id;
    const wireGroup = readTrimmedText(row.wireGroup ?? row.wire_group);
    const badge = readTrimmedText(row.badge);
    const pricing = sanitizeGenerationPricing(row.pricing);
    const supportedOperations = parseGenerationOperationsList(
      row.supportedOperations ?? row.supported_operations,
      options
    );
    out.push({
      id,
      label,
      ...wireGroup ? { wireGroup } : {},
      ...badge ? { badge } : {},
      ...row.default === true ? { default: true } : {},
      ...pricing ? { pricing } : {},
      ...supportedOperations ? { supportedOperations } : {}
    });
  }
  return out.length > 0 ? out : void 0;
}
function extractGenerationErrorRecord(raw, options) {
  const parsed = parseJsonEnvelope(raw);
  const src = asPlainRecord(parsed);
  if (!src || src instanceof Error) return void 0;
  const rawCode = readTrimmedText(src.code ?? src.errorCode ?? src.error_code);
  const code = rawCode && !IGNORED_GENERATION_WRAPPER_CODES.has(rawCode) && !/\s/.test(rawCode) ? rawCode.slice(0, 80) : void 0;
  const model = readTrimmedText(src.model ?? src.modelId ?? src.model_id);
  const group = readTrimmedText(
    src.group ?? src.groupId ?? src.group_id ?? src.channelGroup ?? src.channel_group
  );
  const groupLabel = readTrimmedText(src.groupLabel ?? src.group_label);
  const rawOperation = readTrimmedText(src.operation ?? src.operationId ?? src.operation_id);
  const operation = rawOperation ? mapLegacyOperation(rawOperation) || rawOperation : void 0;
  const opLabelLookup = options?.resolveOperationLabel ?? options?.resolveLabel;
  const operationLabel = readTrimmedText(src.operationLabel ?? src.operation_label) ?? (operation && typeof opLabelLookup === "function" ? opLabelLookup(operation) : void 0);
  const supportedOperations = parseGenerationOperationsList(
    src.supportedOperations ?? src.supported_operations,
    options
  );
  const suggestedGroups = parseGenerationSuggestedGroups(
    src.suggestedGroups ?? src.suggested_groups,
    options
  );
  const pricing = sanitizeGenerationPricing(src.pricing);
  const hasStructuredSignal = Boolean(
    model || group || groupLabel || operation || operationLabel || supportedOperations || suggestedGroups || pricing
  );
  if (!hasStructuredSignal) return void 0;
  return {
    ...code ? { code } : {},
    ...model ? { model } : {},
    ...group ? { group } : {},
    ...groupLabel ? { groupLabel } : {},
    ...operation ? { operation } : {},
    ...operationLabel ? { operationLabel } : {},
    ...supportedOperations ? { supportedOperations } : {},
    ...suggestedGroups ? { suggestedGroups } : {},
    ...pricing ? { pricing } : {}
  };
}
function formatOptionLabel(name, value) {
  if (name === "aspectRatio") {
    return value === "adaptive" || value === "auto" ? "\u81EA\u9002\u5E94" : String(value);
  }
  if (name === "duration") {
    if (value === -1 || value === "-1" || value === "auto") return "\u81EA\u52A8";
    const raw = String(value).trim();
    return /s$/i.test(raw) ? raw : `${raw}s`;
  }
  if (typeof value === "boolean") return value ? "\u5F00\u542F" : "\u5173\u95ED";
  return String(value);
}
function formatPriceChip(rate) {
  if (typeof rate !== "number" || !Number.isFinite(rate) || rate === 1) return "";
  if (rate < 1) return `${Math.round(rate * 100) / 10}\u6298`;
  return `\xD7${Math.round(rate * 100) / 100}`;
}
function formatPriceLabel(pricing, options) {
  const emptyLabel = typeof options?.emptyLabel === "string" ? options.emptyLabel : "\u5F53\u524D\u53C2\u6570\u4E0D\u652F\u6301\u62A5\u4EF7";
  const value = pricing?.pointsEstimate;
  if (typeof value === "number" && Number.isFinite(value)) return `\u2248${value} \u79EF\u5206`;
  const bounds = pricing?.pointsRange;
  if (bounds && typeof bounds.min === "number" && Number.isFinite(bounds.min) && typeof bounds.max === "number" && Number.isFinite(bounds.max)) {
    return bounds.min === bounds.max ? `\u2248${bounds.min} \u79EF\u5206` : `\u2248${bounds.min}\u2013${bounds.max} \u79EF\u5206`;
  }
  const note = pricing?.pointsNote;
  if (typeof note === "string" && note.trim()) return note.trim();
  const ratio = pricing?.priceRatio;
  if (typeof ratio === "number" && Number.isFinite(ratio)) {
    return `\xD7${Math.round(ratio * 100) / 100} \u500D\u7387`;
  }
  return emptyLabel;
}
function formatBillingLabel(billingMode) {
  if (billingMode === "per_second") return "\u6309\u79D2\u8BA1\u8D39";
  if (billingMode === "per_task") return "\u6309\u6761\u8BA1\u8D39";
  if (billingMode === "per_token") return "\u6309\u91CF\u8BA1\u8D39";
  return "";
}
function formatPointsLabel(pointsEstimate) {
  return typeof pointsEstimate === "number" && Number.isFinite(pointsEstimate) ? `\u2248${pointsEstimate} \u79EF\u5206` : "\u5F53\u524D\u53C2\u6570\u4E0D\u652F\u6301\u62A5\u4EF7";
}
export {
  ALLOWED_QUOTE_KINDS,
  BYOK_DEFAULT_BADGE,
  BYOK_PROVIDER_DISPLAY_MAP,
  IGNORED_GENERATION_WRAPPER_CODES,
  LEGACY_OPERATION_MAP,
  MAX_GENERATION_ERROR_DEPTH,
  MAX_GENERATION_ERROR_OPERATIONS,
  MAX_GENERATION_ERROR_SUGGESTED_GROUPS,
  extractGenerationErrorRecord,
  findDefaultChannelGroup,
  findSelectedChannelGroup,
  formatBillingLabel,
  formatOptionLabel,
  formatPointsLabel,
  formatPriceChip,
  formatPriceLabel,
  isByokGroup,
  isChannelGroupAvailable,
  mapLegacyOperation,
  parseGenerationOperationsList,
  parseGenerationSuggestedGroups,
  parseJsonEnvelope,
  parseModelAndGroup,
  readChannelRouting,
  sanitizeGenerationPricing
};
