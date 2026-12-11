import { gatewayPricingBlock } from './pricing-calculator.js'
import { getModelChannelGroups } from './serving/channel-groups.js'
import { findSnapshotModel, snapshotGroupRatio, usableSnapshotModels } from './cloud/view.js'
import { resolveModelId } from './contract/index.js'
import { getRuntimeContractIndex } from './runtime-index.js'
import { projectRow, visibleOps } from './project.js'

/** Primary listed operation id for each generative catalog bucket. */
export const CATALOG_PRIMARY_OPS = Object.freeze({
  text: 'chat',
  image: 'text_to_image',
  video: 'text_to_video',
  audio: 'text_to_music',
})

/** @param {unknown} value */
function trimId(value) {
  return typeof value === 'string' && value.trim() ? value.trim() : ''
}

/** @param {unknown} value */
function normalizeSavedId(value) {
  const id = trimId(value)
  return id === 'auto' ? '' : id
}

/** Deterministic locale-independent ASCII ordering for tie-breaking model ids. */
function asciiCompare(left, right) {
  const a = String(left ?? '')
  const b = String(right ?? '')
  return a < b ? -1 : a > b ? 1 : 0
}

/**
 * Whether a catalog row publishes the requested listed operation.
 * When `operation` is omitted, any row in the bucket qualifies.
 *
 * @param {object | null | undefined} modelRow
 * @param {string | undefined} operation
 * @returns {boolean}
 */
export function supportsListedOperation(modelRow, operation) {
  const opId = trimId(operation)
  if (!opId) return true
  const ops = Array.isArray(modelRow?.operations) ? modelRow.operations : []
  return ops.some((op) => op && op.listed === true && op.id === opId)
}

/**
 * Whether the model can execute when the caller omits an explicit `group`.
 * Effective-video models always require an explicit line choice, and models
 * publishing `defaultGroup` / `groupOrder` require an enabled `default: true` line.
 *
 * @param {object | null | undefined} modelRow
 * @param {object | undefined} snapshot
 * @returns {boolean}
 */
export function hasUsableDefaultChannelLine(modelRow, snapshot) {
  if (!modelRow || typeof modelRow !== 'object') return false
  if (modelRow.source === 'custom') return true
  const snapModel = findSnapshotModel(snapshot, modelRow.id)
  if (snapModel?.effectiveVideo) return false
  const groups = Array.isArray(modelRow.channelGroups)
    ? modelRow.channelGroups
    : getModelChannelGroups(modelRow.id, snapshot)
  const hasPublishedDefault = Object.hasOwn(snapModel ?? {}, 'defaultGroup')
  const hasPublishedOrder = Object.hasOwn(snapModel ?? {}, 'groupOrder')
  if (hasPublishedDefault || hasPublishedOrder) {
    return groups.some((group) => group && group.enabled !== false && group.default === true)
  }
  return groups.length === 0 || groups.some((group) => group && group.enabled !== false)
}

/**
 * Extract a comparable baseline points estimate for default fallback ranking.
 * Returns `Infinity` when pricing cannot be compared deterministically.
 *
 * @param {object | null | undefined} modelRow
 * @param {object | undefined} snapshot
 * @returns {number}
 */
export function comparableBasePoints(modelRow, snapshot) {
  if (!modelRow || typeof modelRow !== 'object') return Number.POSITIVE_INFINITY
  const groups = Array.isArray(modelRow.channelGroups)
    ? modelRow.channelGroups
    : getModelChannelGroups(modelRow.id, snapshot)
  const enabled = groups.filter((group) => group && group.enabled !== false)
  const preferred = enabled.find((group) => group.default === true) ?? enabled[0]
  const groupPoints = preferred?.pricing?.pointsEstimate
  if (typeof groupPoints === 'number' && Number.isFinite(groupPoints) && groupPoints >= 0) {
    return groupPoints
  }
  const snapModel = findSnapshotModel(snapshot, modelRow.id)
  if (!snapModel) return Number.POSITIVE_INFINITY
  const wireGroup = trimId(preferred?.wireGroup || preferred?.id)
  const ratio = wireGroup ? snapshotGroupRatio(snapshot, wireGroup) : 1
  const block = gatewayPricingBlock(snapModel, ratio ?? 1, wireGroup ? { wireGroup } : undefined)
  return typeof block?.pointsEstimate === 'number' && Number.isFinite(block.pointsEstimate) && block.pointsEstimate >= 0
    ? block.pointsEstimate
    : Number.POSITIVE_INFINITY
}

/**
 * Capability- and line-aware deterministic fallback when neither user settings
 * nor gateway defaults specify a usable model.
 *
 * @param {{
 *   kind: 'text' | 'image' | 'video' | 'audio',
 *   operation?: string,
 *   selectableRows: Array<object>,
 *   snapshot?: object,
 * }} input
 * @returns {string}
 */
export function selectDeterministicFallbackModel({ kind, operation, selectableRows, snapshot }) {
  const pool = (Array.isArray(selectableRows) ? selectableRows : []).filter(
    (row) => row && typeof row.id === 'string' && row.id && row.selectable !== false && row.executionStatus === 'ready',
  )
  if (pool.length === 0) return ''

  let candidates = pool
  const targetOp = trimId(operation) || CATALOG_PRIMARY_OPS[kind]
  if (targetOp) {
    const opMatched = candidates.filter((row) => supportsListedOperation(row, targetOp))
    if (opMatched.length > 0) candidates = opMatched
  }

  const lineMatched = candidates.filter((row) => hasUsableDefaultChannelLine(row, snapshot))
  if (lineMatched.length > 0) candidates = lineMatched

  const ranked = candidates
    .map((row) => ({
      row,
      points: comparableBasePoints(row, snapshot),
      documented: row.gateway?.status === 'documented' ? 0 : 1,
    }))
    .sort((left, right) => {
      const leftFinite = Number.isFinite(left.points) ? 0 : 1
      const rightFinite = Number.isFinite(right.points) ? 0 : 1
      if (leftFinite !== rightFinite) return leftFinite - rightFinite
      if (leftFinite === 0 && left.points !== right.points) return left.points - right.points
      if (left.documented !== right.documented) return left.documented - right.documented
      return asciiCompare(left.row.id, right.row.id)
    })

  return ranked[0]?.row?.id || ''
}

/**
 * Single authoritative default-model resolution chain shared across catalog
 * projection, execution planning, and media route fallback.
 *
 * Priority:
 *   1. envModel (explicit environment override when usable)
 *   2. savedModel (user choice when usable; otherwise flagged savedUnavailable)
 *   3. gatewayDefault (live snapshot recommendation)
 *   4. configDefault (explicit non-empty provider config)
 *   5. selectDeterministicFallbackModel (capability + usable default line + lowest comparable price + ASCII id)
 *
 * @param {{
 *   kind: 'text' | 'image' | 'video' | 'audio',
 *   operation?: string,
 *   selectableRows: Array<object>,
 *   snapshot?: object,
 *   envModel?: string,
 *   savedModel?: string,
 *   gatewayDefault?: string,
 *   configDefault?: string,
 *   offlineDefault?: string,
 * }} input
 * @returns {{
 *   modelId: string,
 *   source: string,
 *   autoModelId?: string,
 *   needsConfirmation?: boolean,
 *   savedUnavailable?: boolean,
 *   savedModelId?: string,
 *   fallbackModelId?: string,
 * }}
 */
export function resolveCatalogDefaultModel(input) {
  const { kind, operation, selectableRows, snapshot } = input
  const rows = (Array.isArray(selectableRows) ? selectableRows : []).filter(
    (row) => row && typeof row.id === 'string' && row.id && row.selectable !== false && row.executionStatus === 'ready',
  )
  const rowById = new Map(rows.map((row) => [row.id, row]))
  const requestedOp = trimId(operation)
  const isUsable = (id) => {
    const clean = trimId(id)
    if (!clean) return false
    const row = rowById.get(clean)
    return Boolean(row) && (!requestedOp || supportsListedOperation(row, requestedOp))
  }

  const resolveNonUserDefault = () => {
    const gwId = trimId(input.gatewayDefault)
    if (isUsable(gwId)) {
      return { modelId: gwId, source: 'gateway-recommended' }
    }
    const cfgId = trimId(input.configDefault)
    if (isUsable(cfgId)) {
      return { modelId: cfgId, source: 'config' }
    }
    const fallbackId = selectDeterministicFallbackModel({
      kind,
      operation: requestedOp,
      selectableRows: rows,
      snapshot,
    })
    if (fallbackId) {
      return { modelId: fallbackId, source: 'capability-fallback' }
    }
    const offlineId = trimId(input.offlineDefault)
    if (isUsable(offlineId)) {
      return { modelId: offlineId, source: 'offline-floor' }
    }
    return { modelId: '', source: 'none' }
  }

  const autoDefault = resolveNonUserDefault()
  const autoMeta = autoDefault.modelId ? { autoModelId: autoDefault.modelId } : {}

  const envId = trimId(input.envModel)
  if (isUsable(envId)) {
    return { modelId: envId, source: 'env', ...autoMeta }
  }

  const savedId = normalizeSavedId(input.savedModel)
  if (savedId) {
    if (isUsable(savedId)) {
      return { modelId: savedId, source: 'user', ...autoMeta }
    }
    return {
      modelId: autoDefault.modelId,
      source: autoDefault.source,
      ...autoMeta,
      needsConfirmation: true,
      savedUnavailable: true,
      savedModelId: savedId,
      ...(autoDefault.modelId ? { fallbackModelId: autoDefault.modelId } : {}),
    }
  }

  return { ...autoDefault, ...autoMeta }
}

/**
 * Snapshot-level default model lookup for callers outside `buildModelCatalog`
 * (such as `resolveMediaRoute` when `model` is omitted).
 *
 * @param {'image' | 'video' | 'audio' | 'text'} kind
 * @param {{ snapshot?: object, operation?: string }} [opts]
 * @returns {string}
 */
export function resolveSnapshotDefaultModel(kind, opts = {}) {
  const snapshot = opts.snapshot
  const runtime = getRuntimeContractIndex({ snapshot })
  const gatewayIds = new Set(usableSnapshotModels(snapshot).keys())
  const selectableRows = []
  for (const model of runtime.index.all()) {
    if (!gatewayIds.has(model.id)) continue
    const ops = visibleOps(model).filter((op) => op.output?.type === kind)
    if (ops.length === 0) continue
    const row = projectRow(model, ops, snapshot)
    if (row.selectable !== false && row.executionStatus === 'ready') {
      selectableRows.push(row)
    }
  }
  const gatewayDefaults = snapshot && snapshot.defaults && typeof snapshot.defaults === 'object' ? snapshot.defaults : {}
  const primaryOp = CATALOG_PRIMARY_OPS[kind]
  const rawGatewayDefault = trimId(gatewayDefaults[kind] ?? (primaryOp ? gatewayDefaults[primaryOp] : ''))
  const gatewayDefault = rawGatewayDefault ? (resolveModelId(runtime.index, rawGatewayDefault) ?? rawGatewayDefault) : ''
  return resolveCatalogDefaultModel({
    kind,
    operation: opts.operation,
    selectableRows,
    snapshot,
    gatewayDefault,
  }).modelId
}
