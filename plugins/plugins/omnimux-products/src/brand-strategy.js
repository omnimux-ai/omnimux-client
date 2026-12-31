/**
 * Brand-strategy helpers. Pure: no node:* imports (safe for the client bundle).
 */
import { ProductsError } from './errors.js'

const TEXT_MAX = 4000
const ANGLES_MAX = 10
const LIST_MAX = 20
const SEGMENTS_MAX = 10
const COMPETITORS_MAX = 10

export const BRAND_STRATEGY_MODULE_KEYS = Object.freeze([
  'brand_basic_info',
  'content_angles',
  'tone_and_voice',
  'identity_and_product',
  'mission_and_positioning',
  'market_and_competition',
])

const BRAND_STRATEGY_MODULE_SET = new Set(BRAND_STRATEGY_MODULE_KEYS)

/**
 * Empty draft for the form only. Callers must NOT persist this object as-is
 * (`normalizeBrandStrategy` turns it into null).
 */
export function emptyBrandStrategy() {
  return {
    brand_basic_info: {
      company: { name: '', website: '', locale: 'auto' },
      product: { name: '', category: '' },
    },
    content_angles: [],
    tone_and_voice: { dos: [], donts: [] },
    identity_and_product: {
      core_identity: '',
      product_offering: [],
      unique_advantage: [],
      problems_solved: [],
      solutions: [],
    },
    mission_and_positioning: {
      mission: '',
      differentiation: [],
      ownable_space: { statement: '', category: '', is_not: [] },
    },
    market_and_competition: {
      customer_segments: [],
      competitors: [],
    },
  }
}

/**
 * @param {unknown} value
 */
export function isPlainStrategy(value) {
  if (value == null || typeof value !== 'object' || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

/**
 * Digital-goods copy/default-expand: kind AND a persisted strategy object.
 * The kind badge looks at `kind` only.
 * @param {unknown} product
 */
export function isDigitalProduct(product) {
  if (!product || typeof product !== 'object') return false
  return product.kind === 'digital' && isPlainStrategy(product.brand_strategy)
}

/**
 * @param {unknown} value
 */
function clipStr(value) {
  if (typeof value !== 'string') return ''
  return value.length > TEXT_MAX ? value.slice(0, TEXT_MAX) : value
}

/**
 * @param {unknown} value
 * @param {number} max
 * @returns {string[]}
 */
function clipStringList(value, max) {
  if (!Array.isArray(value)) return []
  const out = []
  for (const item of value) {
    if (typeof item !== 'string') continue
    const text = item.length > TEXT_MAX ? item.slice(0, TEXT_MAX) : item
    if (!text.trim()) continue
    out.push(text)
    if (out.length >= max) break
  }
  return out
}

/**
 * @param {unknown} value
 */
function asPlain(value) {
  return isPlainStrategy(value) ? value : null
}

function newAngleId() {
  const uuid = globalThis.crypto?.randomUUID?.()
  const hex = uuid
    ? uuid.replace(/-/g, '').slice(0, 8)
    : Math.random().toString(16).slice(2, 10).padEnd(8, '0')
  return `ang_${hex}`
}

/**
 * @param {unknown} value
 */
function normalizePriority(value) {
  const n = typeof value === 'string' && value.trim() !== '' ? Number(value) : value
  return n === 1 || n === 2 || n === 3 ? n : 3
}

/**
 * @param {unknown} value
 */
function clampPercent(value) {
  const n = Number(value)
  if (!Number.isFinite(n)) return 0
  if (n < 0) return 0
  if (n > 100) return 100
  return n
}

/**
 * @param {unknown} value
 */
function normalizeAngles(value) {
  if (!Array.isArray(value)) return []
  const out = []
  for (const row of value) {
    const item = asPlain(row)
    if (!item) continue
    const title = clipStr(item.title)
    const description = clipStr(item.description)
    const target_audience = clipStr(item.target_audience)
    if (!title.trim() && !description.trim() && !target_audience.trim()) continue
    const id = typeof item.id === 'string' && item.id.trim() ? item.id.trim() : newAngleId()
    out.push({
      id,
      title,
      description,
      target_audience,
      priority: normalizePriority(item.priority),
    })
    if (out.length >= ANGLES_MAX) break
  }
  return out
}

/**
 * @param {unknown} value
 */
function normalizeSegments(value) {
  if (!Array.isArray(value)) return []
  const out = []
  for (const row of value) {
    const item = asPlain(row)
    if (!item) continue
    const name = clipStr(item.name)
    if (!name.trim()) continue
    out.push({ name, percentage: clampPercent(item.percentage) })
    if (out.length >= SEGMENTS_MAX) break
  }
  return out
}

/**
 * @param {unknown} value
 */
function normalizeCompetitors(value) {
  if (!Array.isArray(value)) return []
  const out = []
  for (const row of value) {
    const item = asPlain(row)
    if (!item) continue
    const name = clipStr(item.name)
    const website = clipStr(item.website)
    if (!name.trim() && !website.trim()) continue
    out.push({ name, website })
    if (out.length >= COMPETITORS_MAX) break
  }
  return out
}

/**
 * @param {ReturnType<typeof emptyBrandStrategy>} strategy
 */
function isEmptyStrategy(strategy) {
  const company = strategy.brand_basic_info.company
  const product = strategy.brand_basic_info.product
  if (company.name.trim() || company.website.trim()) return false
  if (company.locale.trim() && company.locale !== 'auto') return false
  if (product.name.trim() || product.category.trim()) return false
  if (strategy.content_angles.length) return false
  if (strategy.tone_and_voice.dos.length || strategy.tone_and_voice.donts.length) return false
  const identity = strategy.identity_and_product
  if (identity.core_identity.trim()) return false
  if (identity.product_offering.length || identity.unique_advantage.length) return false
  if (identity.problems_solved.length || identity.solutions.length) return false
  const mission = strategy.mission_and_positioning
  if (mission.mission.trim() || mission.differentiation.length) return false
  const space = mission.ownable_space
  if (space.statement.trim() || space.category.trim() || space.is_not.length) return false
  const market = strategy.market_and_competition
  if (market.customer_segments.length || market.competitors.length) return false
  return true
}

/**
 * Namespaces models have been seen to wrap the report in, though the playbook
 * asks for the bare modules at the top level.
 */
const STRATEGY_WRAPPERS = ['brand_strategy', 'brand_report', 'strategy', 'data']

/** Modules that prove a node holds the report itself. */
const STRATEGY_ROOT_MARKERS = ['brand_basic_info', 'identity_and_product']

/** Unwrap is bounded: a report nested deeper than this is not this report. */
const UNWRAP_MAX_DEPTH = 3

/**
 * @param {unknown} node
 */
function isStrategyRoot(node) {
  const record = asPlain(node)
  if (!record) return false
  return STRATEGY_ROOT_MARKERS.some((key) => isPlainStrategy(record[key]))
}

/**
 * Child keys in the order worth descending: the known namespaces first, then
 * everything else (a model may key the report by the product name).
 * @param {Record<string, unknown>} record
 */
function unwrapOrder(record) {
  const keys = Object.keys(record)
  const known = STRATEGY_WRAPPERS.filter((key) => keys.includes(key))
  return [...known, ...keys.filter((key) => !STRATEGY_WRAPPERS.includes(key))]
}

/**
 * The report inside `node`, however many namespaces it was wrapped in, or null
 * when none surfaces within `depth`. Only plain maps are searched, so a report
 * is never read out of a list item.
 * @param {unknown} node
 * @param {number} depth
 * @returns {Record<string, unknown> | null}
 */
function findStrategyRoot(node, depth) {
  if (depth <= 0) return null
  const record = asPlain(node)
  if (!record) return null
  if (isStrategyRoot(record)) return record
  for (const key of unwrapOrder(record)) {
    const found = findStrategyRoot(record[key], depth - 1)
    if (found) return found
  }
  return null
}

/**
 * Peel the namespaces a report may arrive in. A wrapped report reads as an empty
 * strategy, which callers then report as a missing one. A payload that holds no
 * report anywhere within reach is returned as given, so callers keep seeing the
 * empty result they saw before.
 * @param {Record<string, unknown>} value
 * @returns {Record<string, unknown>}
 */
function unwrapStrategyNamespaces(value) {
  return findStrategyRoot(value, UNWRAP_MAX_DEPTH) ?? value
}

/**
 * Write-path normalizer. Hydrate must catch `brand-strategy-invalid` and fall to null.
 * @param {unknown} value
 * @returns {ReturnType<typeof emptyBrandStrategy> | null}
 */
export function normalizeBrandStrategy(value) {
  if (value == null || value === '') return null
  if (typeof value !== 'object' || Array.isArray(value)) {
    throw new ProductsError('brand-strategy-invalid', 'brand_strategy must be an object or null')
  }

  const root = unwrapStrategyNamespaces(/** @type {Record<string, unknown>} */ (value))
  const basic = asPlain(root.brand_basic_info) ?? {}
  const companyIn = asPlain(basic.company) ?? {}
  const productIn = asPlain(basic.product) ?? {}
  const tone = asPlain(root.tone_and_voice) ?? {}
  const identityIn = asPlain(root.identity_and_product) ?? {}
  const missionIn = asPlain(root.mission_and_positioning) ?? {}
  const spaceIn = asPlain(missionIn.ownable_space) ?? {}
  const marketIn = asPlain(root.market_and_competition) ?? {}

  const localeRaw = clipStr(companyIn.locale).trim()
  const out = {
    brand_basic_info: {
      company: {
        name: clipStr(companyIn.name),
        website: clipStr(companyIn.website),
        locale: localeRaw || 'auto',
      },
      product: {
        name: clipStr(productIn.name),
        category: clipStr(productIn.category),
      },
    },
    content_angles: normalizeAngles(root.content_angles),
    tone_and_voice: {
      dos: clipStringList(tone.dos, LIST_MAX),
      donts: clipStringList(tone.donts, LIST_MAX),
    },
    identity_and_product: {
      core_identity: clipStr(identityIn.core_identity),
      product_offering: clipStringList(identityIn.product_offering, LIST_MAX),
      unique_advantage: clipStringList(identityIn.unique_advantage, LIST_MAX),
      problems_solved: clipStringList(identityIn.problems_solved, LIST_MAX),
      solutions: clipStringList(identityIn.solutions, LIST_MAX),
    },
    mission_and_positioning: {
      mission: clipStr(missionIn.mission),
      differentiation: clipStringList(missionIn.differentiation, LIST_MAX),
      ownable_space: {
        statement: clipStr(spaceIn.statement),
        category: clipStr(spaceIn.category),
        is_not: clipStringList(spaceIn.is_not, LIST_MAX),
      },
    },
    market_and_competition: {
      customer_segments: normalizeSegments(marketIn.customer_segments),
      competitors: normalizeCompetitors(marketIn.competitors),
    },
  }

  if (isEmptyStrategy(out)) return null
  return out
}

/**
 * Strict Agent-tool boundary check: reject unknown top-level module keys
 * (never peel wrapper namespaces to hide sibling unknown keys) and reject
 * malformed module container types, while preserving `normalizeBrandStrategy`
 * permissiveness for legacy/hydrated records.
 * @param {unknown} value
 */
export function assertKnownBrandStrategyKeys(value) {
  if (value == null || value === '') return
  if (!isPlainStrategy(value)) {
    throw new ProductsError('brand-strategy-invalid', 'brand_strategy must be a plain object or null')
  }
  const root = /** @type {Record<string, unknown>} */ (value)
  const unknown = Object.keys(root).filter((key) => !BRAND_STRATEGY_MODULE_SET.has(key))
  if (unknown.length > 0) {
    throw new ProductsError(
      'brand-strategy-invalid',
      `unknown brand_strategy module key(s): ${unknown.join(', ')}; valid keys are: ${BRAND_STRATEGY_MODULE_KEYS.join(', ')}`,
    )
  }
  for (const key of ['brand_basic_info', 'tone_and_voice', 'identity_and_product', 'mission_and_positioning', 'market_and_competition']) {
    if (ownDefined(root, key) && !isPlainStrategy(root[key])) {
      throw new ProductsError('brand-strategy-invalid', `${key} must be a plain object`)
    }
  }
  if (ownDefined(root, 'content_angles') && !Array.isArray(root.content_angles)) {
    throw new ProductsError('brand-strategy-invalid', 'content_angles must be an array')
  }
  if (ownDefined(root, 'brand_basic_info')) {
    const basic = /** @type {Record<string, unknown>} */ (root.brand_basic_info)
    if (ownDefined(basic, 'company') && !isPlainStrategy(basic.company)) {
      throw new ProductsError('brand-strategy-invalid', 'brand_basic_info.company must be a plain object')
    }
    if (ownDefined(basic, 'product') && !isPlainStrategy(basic.product)) {
      throw new ProductsError('brand-strategy-invalid', 'brand_basic_info.product must be a plain object')
    }
  }
  if (ownDefined(root, 'mission_and_positioning')) {
    const mission = /** @type {Record<string, unknown>} */ (root.mission_and_positioning)
    if (ownDefined(mission, 'ownable_space') && !isPlainStrategy(mission.ownable_space)) {
      throw new ProductsError('brand-strategy-invalid', 'mission_and_positioning.ownable_space must be a plain object')
    }
  }
}

function ownDefined(obj, key) {
  return isPlainStrategy(obj) && Object.hasOwn(obj, key) && obj[key] !== undefined
}

function hasNonEmptyText(value) {
  return typeof value === 'string' && value.trim() !== ''
}

function fillText(existingVal, incomingVal) {
  return hasNonEmptyText(existingVal) ? existingVal : (hasNonEmptyText(incomingVal) ? incomingVal : '')
}

function fillLocale(existingVal, incomingVal) {
  const cur = typeof existingVal === 'string' ? existingVal.trim() : ''
  if (cur && cur !== 'auto') return existingVal
  const next = typeof incomingVal === 'string' ? incomingVal.trim() : ''
  return next && next !== 'auto' ? incomingVal : (cur || 'auto')
}

function fillList(existingVal, incomingVal) {
  if (Array.isArray(existingVal) && existingVal.length > 0) return existingVal
  return Array.isArray(incomingVal) && incomingVal.length > 0 ? incomingVal : []
}

/**
 * Field-level fill-empty merge for `brand_strategy`: preserves every populated
 * scalar/array in `existing` and only fills blank strings, `'auto'` locale, or
 * empty arrays from `incoming` (safe for materialized drafts produced by
 * `normalizeBrandStrategy`).
 * @param {unknown} existing
 * @param {unknown} incoming
 * @returns {ReturnType<typeof emptyBrandStrategy> | null}
 */
export function fillEmptyBrandStrategy(existing, incoming) {
  const base = normalizeBrandStrategy(existing) ?? emptyBrandStrategy()
  const parsed = normalizeBrandStrategy(incoming)
  if (!parsed) return normalizeBrandStrategy(existing)

  return normalizeBrandStrategy({
    brand_basic_info: {
      company: {
        name: fillText(base.brand_basic_info.company.name, parsed.brand_basic_info.company.name),
        website: fillText(base.brand_basic_info.company.website, parsed.brand_basic_info.company.website),
        locale: fillLocale(base.brand_basic_info.company.locale, parsed.brand_basic_info.company.locale),
      },
      product: {
        name: fillText(base.brand_basic_info.product.name, parsed.brand_basic_info.product.name),
        category: fillText(base.brand_basic_info.product.category, parsed.brand_basic_info.product.category),
      },
    },
    content_angles: fillList(base.content_angles, parsed.content_angles),
    tone_and_voice: {
      dos: fillList(base.tone_and_voice.dos, parsed.tone_and_voice.dos),
      donts: fillList(base.tone_and_voice.donts, parsed.tone_and_voice.donts),
    },
    identity_and_product: {
      core_identity: fillText(base.identity_and_product.core_identity, parsed.identity_and_product.core_identity),
      product_offering: fillList(base.identity_and_product.product_offering, parsed.identity_and_product.product_offering),
      unique_advantage: fillList(base.identity_and_product.unique_advantage, parsed.identity_and_product.unique_advantage),
      problems_solved: fillList(base.identity_and_product.problems_solved, parsed.identity_and_product.problems_solved),
      solutions: fillList(base.identity_and_product.solutions, parsed.identity_and_product.solutions),
    },
    mission_and_positioning: {
      mission: fillText(base.mission_and_positioning.mission, parsed.mission_and_positioning.mission),
      differentiation: fillList(base.mission_and_positioning.differentiation, parsed.mission_and_positioning.differentiation),
      ownable_space: {
        statement: fillText(base.mission_and_positioning.ownable_space.statement, parsed.mission_and_positioning.ownable_space.statement),
        category: fillText(base.mission_and_positioning.ownable_space.category, parsed.mission_and_positioning.ownable_space.category),
        is_not: fillList(base.mission_and_positioning.ownable_space.is_not, parsed.mission_and_positioning.ownable_space.is_not),
      },
    },
    market_and_competition: {
      customer_segments: fillList(base.market_and_competition.customer_segments, parsed.market_and_competition.customer_segments),
      competitors: fillList(base.market_and_competition.competitors, parsed.market_and_competition.competitors),
    },
  })
}

/**
 * Module-level partial merge for `brand_strategy`. Explicit `null` clears the
 * whole strategy; omitted modules and sub-fields preserve stored values.
 * @param {unknown} existing
 * @param {unknown} patch
 * @returns {ReturnType<typeof emptyBrandStrategy> | null}
 */
export function mergeBrandStrategy(existing, patch) {
  if (patch === null) return null
  assertKnownBrandStrategyKeys(patch)
  if (patch === undefined || patch === '') return normalizeBrandStrategy(existing)
  const base = normalizeBrandStrategy(existing) ?? emptyBrandStrategy()
  const root = /** @type {Record<string, unknown>} */ (patch)

  if (ownDefined(root, 'brand_basic_info')) {
    const incoming = /** @type {Record<string, unknown>} */ (root.brand_basic_info)
    if (isPlainStrategy(incoming.company)) {
      for (const k of ['name', 'website', 'locale']) {
        if (ownDefined(incoming.company, k)) base.brand_basic_info.company[k] = incoming.company[k]
      }
    }
    if (isPlainStrategy(incoming.product)) {
      for (const k of ['name', 'category']) {
        if (ownDefined(incoming.product, k)) base.brand_basic_info.product[k] = incoming.product[k]
      }
    }
  }
  if (ownDefined(root, 'content_angles')) {
    base.content_angles = root.content_angles
  }
  if (ownDefined(root, 'tone_and_voice')) {
    const incoming = /** @type {Record<string, unknown>} */ (root.tone_and_voice)
    if (ownDefined(incoming, 'dos')) base.tone_and_voice.dos = incoming.dos
    if (ownDefined(incoming, 'donts')) base.tone_and_voice.donts = incoming.donts
  }
  if (ownDefined(root, 'identity_and_product')) {
    const incoming = /** @type {Record<string, unknown>} */ (root.identity_and_product)
    for (const k of ['core_identity', 'product_offering', 'unique_advantage', 'problems_solved', 'solutions']) {
      if (ownDefined(incoming, k)) base.identity_and_product[k] = incoming[k]
    }
  }
  if (ownDefined(root, 'mission_and_positioning')) {
    const incoming = /** @type {Record<string, unknown>} */ (root.mission_and_positioning)
    if (ownDefined(incoming, 'mission')) base.mission_and_positioning.mission = incoming.mission
    if (ownDefined(incoming, 'differentiation')) base.mission_and_positioning.differentiation = incoming.differentiation
    if (isPlainStrategy(incoming.ownable_space)) {
      for (const k of ['statement', 'category', 'is_not']) {
        if (ownDefined(incoming.ownable_space, k)) base.mission_and_positioning.ownable_space[k] = incoming.ownable_space[k]
      }
    }
  }
  if (ownDefined(root, 'market_and_competition')) {
    const incoming = /** @type {Record<string, unknown>} */ (root.market_and_competition)
    if (ownDefined(incoming, 'customer_segments')) base.market_and_competition.customer_segments = incoming.customer_segments
    if (ownDefined(incoming, 'competitors')) base.market_and_competition.competitors = incoming.competitors
  }

  return normalizeBrandStrategy(base)
}

/**
 * Compact presence summary for Agent list/search responses (avoids dumping full
 * nested strategy blobs into every list row).
 * @param {unknown} strategy
 * @returns {{ has_brand_strategy: boolean, brand_strategy_modules: string[] }}
 */
export function summarizeBrandStrategy(strategy) {
  let normalized = null
  try {
    normalized = normalizeBrandStrategy(strategy)
  } catch {
    normalized = null
  }
  if (!normalized) return { has_brand_strategy: false, brand_strategy_modules: [] }
  const modules = []
  const { company, product } = normalized.brand_basic_info
  if (company.name.trim() || company.website.trim() || (company.locale.trim() && company.locale !== 'auto') || product.name.trim() || product.category.trim()) {
    modules.push('brand_basic_info')
  }
  if (normalized.content_angles.length > 0) modules.push('content_angles')
  if (normalized.tone_and_voice.dos.length > 0 || normalized.tone_and_voice.donts.length > 0) {
    modules.push('tone_and_voice')
  }
  const id = normalized.identity_and_product
  if (id.core_identity.trim() || id.product_offering.length > 0 || id.unique_advantage.length > 0 || id.problems_solved.length > 0 || id.solutions.length > 0) {
    modules.push('identity_and_product')
  }
  const mission = normalized.mission_and_positioning
  const space = mission.ownable_space
  if (mission.mission.trim() || mission.differentiation.length > 0 || space.statement.trim() || space.category.trim() || space.is_not.length > 0) {
    modules.push('mission_and_positioning')
  }
  const market = normalized.market_and_competition
  if (market.customer_segments.length > 0 || market.competitors.length > 0) {
    modules.push('market_and_competition')
  }
  return { has_brand_strategy: modules.length > 0, brand_strategy_modules: modules }
}
