/**
 * Compose the composer's text-model list from two authorities.
 *
 * The hub's listed text bucket decides **which** models are in play; the shipped
 * profile decides **what each model looks like**. The user's visibility setting
 * can only subtract from the hub's set — a model the hub does not serve can
 * never be put back by configuration, which is what makes "the hub unlisted it"
 * a fact no local setting can contradict.
 *
 * Pure by construction: no I/O, no context. Callers supply both authorities.
 */

const THINKING_LEVELS = new Set(['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']);

const LARGE_WINDOW_THRESHOLD = 500_000;
const LARGE_WINDOW_DEFAULT_MAX_TOKENS = 65_536;
const MEDIUM_WINDOW_DEFAULT_MAX_TOKENS = 32_768;
const MEDIUM_WINDOW_MAX_OUTPUT_RATIO = 0.2;

/**
 * Bound a gateway capability `maxOutputTokens` into a safe per-request default
 * `maxTokens` for `llm-pi-ai`, preventing large capability ceilings (e.g. 128K
 * on a 272K window) from over-reserving completion headroom inside compaction.
 *
 * @param {unknown} maxOutputTokens
 * @param {unknown} contextWindowTokens
 * @returns {number | undefined}
 */
export function resolveComposerMaxTokens(maxOutputTokens, contextWindowTokens) {
  if (typeof maxOutputTokens !== 'number' || !Number.isFinite(maxOutputTokens) || maxOutputTokens <= 0) {
    return undefined;
  }
  if (typeof contextWindowTokens === 'number' && Number.isFinite(contextWindowTokens) && contextWindowTokens > 0) {
    if (contextWindowTokens >= LARGE_WINDOW_THRESHOLD) {
      return Math.floor(Math.min(maxOutputTokens, LARGE_WINDOW_DEFAULT_MAX_TOKENS));
    }
    const ratioCap = Math.max(1, Math.floor(contextWindowTokens * MEDIUM_WINDOW_MAX_OUTPUT_RATIO));
    return Math.floor(Math.min(maxOutputTokens, MEDIUM_WINDOW_DEFAULT_MAX_TOKENS, ratioCap));
  }
  return Math.floor(Math.min(maxOutputTokens, MEDIUM_WINDOW_DEFAULT_MAX_TOKENS));
}

function nonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : '';
}

/**
 * Sanitize a gateway or profile `reasoningEfforts` map to the schema accepted by
 * `@deepseek-ai/dsh-llm-pi-ai`. Returns `undefined` when no non-`off` level
 * carries a non-empty wire spelling so empty `{}` or invalid entries are
 * omitted rather than rejected at route resolution.
 *
 * @param {unknown} value
 * @returns {Record<string, string | null> | undefined}
 */
export function sanitizeReasoningEfforts(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const input = /** @type {Record<string, unknown>} */ (value);
  /** @type {Record<string, string | null>} */
  const out = {};
  let hasThinkingLevel = false;
  for (const level of THINKING_LEVELS) {
    if (!Object.prototype.hasOwnProperty.call(input, level)) continue;
    const raw = input[level];
    if (level === 'off' && raw === null) {
      out.off = null;
      continue;
    }
    const wire = nonEmptyString(raw);
    if (!wire) continue;
    out[level] = wire;
    if (level !== 'off') hasThinkingLevel = true;
  }
  return hasThinkingLevel ? out : undefined;
}

/**
 * Whether one model row supports the given Harness reasoning effort at the
 * adapter level (`getSupportedThinkingLevels`). A model without
 * `reasoningEfforts` (or with `reasoningEfforts: false`) returns `true` only
 * for `'off'` because pi-ai treats `model.reasoning === false` as `['off']`.
 *
 * @param {unknown} modelRow
 * @param {unknown} effort
 * @returns {boolean}
 */
export function modelSupportsReasoningEffort(modelRow, effort) {
  const level = nonEmptyString(effort);
  if (!level) return true;
  if (!THINKING_LEVELS.has(level)) return false;
  const row = modelRow && typeof modelRow === 'object' ? /** @type {Record<string, unknown>} */ (modelRow) : null;
  const rawEfforts = row?.reasoningEfforts;
  if (!rawEfforts || rawEfforts === false || typeof rawEfforts !== 'object' || Array.isArray(rawEfforts)) {
    return level === 'off';
  }
  const efforts = /** @type {Record<string, unknown>} */ (rawEfforts);
  if (!Object.prototype.hasOwnProperty.call(efforts, level)) return false;
  const wire = efforts[level];
  return level === 'off' ? (wire === null || Boolean(nonEmptyString(wire))) : Boolean(nonEmptyString(wire));
}

/**
 * Whether an explicit `options.reasoningEffort` (such as a persisted
 * `agentDefaultModel.reasoningEffort`) is accepted by `dsh-llm`'s
 * `resolveCallWithInfo` for the given model row.
 *
 * When a model declares no usable thinking efforts (`sanitizeReasoningEfforts`
 * returns `undefined`), `dsh-llm-pi-ai`'s `reasoningInfo` omits `reasoning`
 * completely, so `dsh-llm` rejects EVERY explicit `reasoningEffort` —
 * including `'off'` — with `UNSUPPORTED_REASONING_EFFORT`.
 *
 * @param {unknown} modelRow
 * @param {unknown} effort
 * @returns {boolean}
 */
export function modelSupportsRequestReasoningEffort(modelRow, effort) {
  const level = nonEmptyString(effort);
  if (!level) return true;
  const row = modelRow && typeof modelRow === 'object' ? /** @type {Record<string, unknown>} */ (modelRow) : null;
  if (!sanitizeReasoningEfforts(row?.reasoningEfforts)) {
    return false;
  }
  return modelSupportsReasoningEffort(modelRow, level);
}

/**
 * Whether every model row in a route supports the route-level `reasoning`
 * default. An absent/empty route-level default is compatible with any list.
 *
 * @param {unknown} models
 * @param {unknown} reasoning
 * @returns {boolean}
 */
export function isRouteReasoningCompatible(models, reasoning) {
  const level = nonEmptyString(reasoning);
  if (!level) return true;
  if (!Array.isArray(models) || models.length === 0) return true;
  return models.every((row) => modelSupportsReasoningEffort(row, level));
}

/** Trimmed, de-duplicated ids of catalog rows, in row order. */
export function catalogIds(rows) {
  const out = [];
  const seen = new Set();
  for (const row of Array.isArray(rows) ? rows : []) {
    const id = row && typeof row.id === 'string' ? row.id.trim() : '';
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

/**
 * The ids a user has hidden from the composer list.
 * @param {unknown} value
 * @returns {Set<string>}
 */
export function hiddenIdSet(value) {
  const out = new Set();
  for (const entry of Array.isArray(value) ? value : []) {
    const id = typeof entry === 'string' ? entry.trim() : '';
    if (id) out.add(id);
  }
  return out;
}

/**
 * A hub-listed model the shipped profile does not describe.
 *
 * Only what the hub itself declares travels: the id, its display label and the
 * optional `executionProfile` fields. Values the gateway leaves unknown stay
 * absent; the route's own defaults apply for those fields. An invented context
 * window fails mid-conversation, and an over-declared modality drops the
 * request upstream, so neither is guessed here.
 *
 * @param {string} id
 * @param {unknown} hubRow
 * @returns {Record<string, unknown>}
 */
function hubOnlyModelRow(id, hubRow) {
  const row = hubRow && typeof hubRow === 'object' ? /** @type {Record<string, unknown>} */ (hubRow) : null;
  const label = typeof row?.label === 'string' && row.label.trim() ? row.label.trim() : id;
  return { id, name: label, ...profileFields(row) };
}

/**
 * Map the gateway execution profile onto the fields `llm-pi-ai` understands.
 * Values the gateway did not declare are omitted; pi-ai's route defaults still
 * apply, and the catalog row keeps its `unverified` status for UI decisions.
 *
 * @param {unknown} hubRow
 * @param {unknown} [fallbackContextWindow]
 * @returns {Record<string, unknown>}
 */
function profileFields(hubRow, fallbackContextWindow) {
  const row = hubRow && typeof hubRow === 'object' ? /** @type {Record<string, unknown>} */ (hubRow) : null;
  const profile = row?.executionProfile;
  if (!profile || typeof profile !== 'object' || Array.isArray(profile)) return {};
  const input = /** @type {Record<string, unknown>} */ (profile);
  const out = {};
  if (typeof input.contextWindowTokens === 'number' && Number.isFinite(input.contextWindowTokens)) {
    out.contextWindow = input.contextWindowTokens;
  }
  const effectiveContextWindow = out.contextWindow ?? fallbackContextWindow;
  const resolvedMaxTokens = resolveComposerMaxTokens(input.maxOutputTokens, effectiveContextWindow);
  if (resolvedMaxTokens !== undefined) {
    out.maxTokens = resolvedMaxTokens;
  }
  if (Array.isArray(input.inputModalities)) {
    const modalities = [...new Set(input.inputModalities.filter((item) => item === 'text' || item === 'image'))];
    if (modalities.length > 0) out.input = modalities;
  }
  const sanitizedEfforts = sanitizeReasoningEfforts(input.reasoningEfforts);
  if (sanitizedEfforts) {
    out.reasoningEfforts = sanitizedEfforts;
  }
  return out;
}

/**
 * Whether a catalog text row belongs in the OmniMux composer chat model list.
 * Excludes BYOK (`custom`), unselectable/unverified rows, and non-streaming
 * routes (e.g. decision models), while keeping bare test fixtures eligible.
 *
 * @param {unknown} row
 * @returns {boolean}
 */
export function isComposerEligibleRow(row) {
  if (!row || typeof row !== 'object') return false;
  const record = /** @type {Record<string, unknown>} */ (row);
  if (record.source === 'custom') return false;
  if (record.selectable === false) return false;
  const profile = record.executionProfile;
  if (profile && typeof profile === 'object' && !Array.isArray(profile) && profile.streaming === false) {
    return false;
  }
  return true;
}

/**
 * Filter catalog text rows down to eligible OmniMux composer chat models.
 *
 * @param {unknown} rows
 * @returns {Array<Record<string, unknown>>}
 */
export function filterComposerHubRows(rows) {
  return (Array.isArray(rows) ? rows : []).filter(isComposerEligibleRow);
}

/**
 * The composer's text-model list: hub-listed models, minus the user's hidden
 * set, described by the shipped profile where it has a row.
 *
 * Order: shipped rows keep their familiar order first, so an unchanged list
 * does not reshuffle under the user; hub-only rows follow in hub order.
 *
 * @param {{
 *   hubText?: unknown,
 *   shippedModels?: unknown,
 *   hiddenIds?: unknown,
 * }} input
 * @returns {Array<Record<string, unknown>>}
 */
export function composeComposerModels(input) {
  const hubRows = filterComposerHubRows(input?.hubText);
  const hubIds = catalogIds(hubRows);
  const hidden = hiddenIdSet(input?.hiddenIds);
  const shipped = Array.isArray(input?.shippedModels) ? input.shippedModels : [];

  const inHub = new Set(hubIds);
  /** @type {Array<Record<string, unknown>>} */
  const out = [];
  const emitted = new Set();

  const byId = new Map();
  for (const row of hubRows) {
    const id = row && typeof row === 'object' && typeof row.id === 'string' ? row.id.trim() : '';
    if (id && !byId.has(id)) byId.set(id, row);
  }
  for (const row of shipped) {
    if (!row || typeof row !== 'object') continue;
    const record = /** @type {Record<string, unknown>} */ (row);
    const id = typeof record.id === 'string' ? record.id.trim() : '';
    if (!id || emitted.has(id) || !inHub.has(id) || hidden.has(id)) continue;
    emitted.add(id);
    const hubRow = byId.get(id);
    const fallbackContextWindow = typeof record.contextWindow === 'number' ? record.contextWindow : undefined;
    const nextRow = { ...structuredClone(record), ...profileFields(hubRow, fallbackContextWindow) };
    if (hubRow?.executionProfile?.source === 'gateway' && !sanitizeReasoningEfforts(hubRow.executionProfile.reasoningEfforts)) {
      delete nextRow.reasoningEfforts;
    }
    out.push(nextRow);
  }

  for (const id of hubIds) {
    if (emitted.has(id) || hidden.has(id)) continue;
    emitted.add(id);
    out.push(hubOnlyModelRow(id, byId.get(id)));
  }

  return out;
}

/** Stable JSON for any JSON-shaped value: object key order is normalized. */
function stableJson(value) {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  if (value && typeof value === 'object') {
    const record = /** @type {Record<string, unknown>} */ (value);
    return `{${Object.keys(record).sort().map((key) => `${JSON.stringify(key)}:${stableJson(record[key])}`).join(',')}}`;
  }
  return JSON.stringify(value === undefined ? null : value);
}

/**
 * Whether two model lists are the same list, compared by content rather than by
 * serialization: an unchanged list must not be rewritten, or every sync would
 * persist a no-op and churn the settings document.
 *
 * @param {unknown} left
 * @param {unknown} right
 * @returns {boolean}
 */
export function sameModelList(left, right) {
  return stableJson(Array.isArray(left) ? left : []) === stableJson(Array.isArray(right) ? right : []);
}
