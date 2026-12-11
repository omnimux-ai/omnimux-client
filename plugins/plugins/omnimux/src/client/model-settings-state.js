/** Sentinel the hub stores for "no explicit choice"; the picker shows the resolved value instead. */
export const DEFAULT_OPERATION_AUTO = 'auto'

const MODEL_CATALOG_BUCKETS = ['text', 'image', 'video', 'audio']

/**
 * Whether a bucket row represents a currently selectable model.
 * Minimal test rows omitting `selectable` / `executionStatus` stay selectable.
 *
 * @param {unknown} row
 * @returns {boolean}
 */
export function isSelectableCatalogRow(row) {
  if (!row || typeof row !== 'object') return false
  const candidate = /** @type {{ id?: unknown, selectable?: unknown, executionStatus?: unknown }} */ (row)
  if (typeof candidate.id !== 'string' || !candidate.id) return false
  if (candidate.selectable === false) return false
  return candidate.executionStatus === undefined || candidate.executionStatus === 'ready'
}

/**
 * Locate a model entry in `catalog.models` (matching id or aliases) or bucket lists.
 *
 * @param {object | null | undefined} catalog
 * @param {string} modelId
 * @returns {object | undefined}
 */
export function findCatalogModel(catalog, modelId) {
  if (!catalog || typeof modelId !== 'string' || !modelId) return undefined
  const models = Array.isArray(catalog.models) ? catalog.models : []
  const byId = models.find((row) => row && row.id === modelId)
  if (byId) return byId
  const byAlias = models.find((row) => row && Array.isArray(row.aliases) && row.aliases.includes(modelId))
  if (byAlias) return byAlias
  for (const kind of MODEL_CATALOG_BUCKETS) {
    const bucket = Array.isArray(catalog[kind]) ? catalog[kind] : []
    const hit = bucket.find((row) => row && row.id === modelId)
    if (hit) return hit
  }
  return undefined
}

/**
 * Resolve the user-facing label for a model id, falling back to the raw id when unknown.
 *
 * @param {object | null | undefined} catalog
 * @param {string} modelId
 * @returns {string}
 */
export function displayModelLabel(catalog, modelId) {
  const model = findCatalogModel(catalog, modelId)
  return (typeof model?.label === 'string' && model.label.trim()) ? model.label.trim() : modelId
}

/**
 * Resolve the user-facing label for an operation id, falling back to the raw id when unknown.
 *
 * @param {object | null | undefined} catalog
 * @param {string} kind
 * @param {string} modelId
 * @param {string} operationId
 * @returns {string}
 */
export function displayOperationLabel(catalog, kind, modelId, operationId) {
  if (!operationId) return ''
  const model = findCatalogModel(catalog, modelId)
  const fromModel = (model?.operations ?? []).find((op) => op && op.id === operationId && (!op.output?.type || op.output.type === kind))
  if (typeof fromModel?.label === 'string' && fromModel.label.trim()) return fromModel.label.trim()
  const models = Array.isArray(catalog?.models) ? catalog.models : []
  for (const candidate of models) {
    const hit = (candidate?.operations ?? []).find((op) => op && op.id === operationId && (!op.output?.type || op.output.type === kind))
    if (typeof hit?.label === 'string' && hit.label.trim()) return hit.label.trim()
  }
  return operationId
}

/**
 * Modes the given model publishes for the given output type, in contract order.
 *
 * @param {object | null | undefined} catalog
 * @param {string} kind
 * @param {string} modelId
 * @returns {Array<object>}
 */
export function listedOperationsForModel(catalog, kind, modelId) {
  const model = findCatalogModel(catalog, modelId)
  return (model?.operations ?? [])
    .filter((op) => op && op.listed === true && op.output?.type === kind)
}

function hasNonTextModality(item) {
  const modalities = item?.inputCapability?.modalities ?? item?.input ?? []
  return Array.isArray(modalities) && modalities.some((modality) => modality !== 'text')
}

function selectableModelsForKind(catalog, kind, analysisOnly = false) {
  const rows = Array.isArray(catalog?.[kind]) ? catalog[kind] : []
  const selectable = rows.filter((item) => isSelectableCatalogRow(item))
  return analysisOnly ? selectable.filter(hasNonTextModality) : selectable
}

function isStoredModelSelectable(catalog, kind, storedModel, analysisOnly = false) {
  if (!storedModel || storedModel === DEFAULT_OPERATION_AUTO) return true
  return selectableModelsForKind(catalog, kind, analysisOnly).some((item) => item.id === storedModel)
}

/**
 * Derive dropdown options, disabled state, placeholder, and fallback notice for a default-model row.
 *
 * @param {{
 *   catalog: object | null | undefined,
 *   catalogStatus: 'loading' | 'error' | 'ready',
 *   kind: 'text' | 'image' | 'video' | 'audio',
 *   analysisOnly?: boolean,
 *   stored?: string,
 *   t: (key: string, params?: Record<string, string>) => string,
 * }} params
 */
export function resolveModelRowState({ catalog, catalogStatus, kind, analysisOnly = false, stored = '', t }) {
  if (catalogStatus === 'loading' || (!catalog && catalogStatus !== 'error')) {
    return {
      options: [],
      disabled: true,
      placeholder: t('models.loading'),
      unavailable: false,
      fallbackModelId: '',
      note: '',
    }
  }
  if (catalogStatus === 'error' || !catalog) {
    const hasStored = Boolean(stored && stored !== DEFAULT_OPERATION_AUTO)
    return {
      options: hasStored ? [{ value: stored, label: stored, disabled: true }] : [],
      disabled: true,
      placeholder: t('models.loadFailed'),
      unavailable: false,
      fallbackModelId: '',
      note: '',
    }
  }

  const filtered = selectableModelsForKind(catalog, kind, analysisOnly)
  const metaKey = analysisOnly ? 'analysis' : kind
  const meta = catalog?.defaultsMeta?.[metaKey]
  const activeAutoId = meta?.autoModelId
    || meta?.fallbackModelId
    || (meta?.source && meta.source !== 'user' ? meta.modelId : '')
    || (!meta?.source ? (catalog?.defaults?.[metaKey] || '') : '')
  const activeAutoLabel = activeAutoId ? displayModelLabel(catalog, activeAutoId) : ''
  const autoOptionLabel = activeAutoLabel
    ? t('models.operationAutoResolved', { model: activeAutoLabel })
    : t('models.operationAutoBare')
  const options = [{ value: 'auto', label: autoOptionLabel }]
  for (const item of filtered) {
    options.push({ value: item.id, label: item.label || item.id })
  }

  const unavailable = Boolean(stored && !options.some((option) => option.value === stored))
  let fallbackModelId = ''
  let note = ''
  if (unavailable) {
    const label = displayModelLabel(catalog, stored)
    options.push({ value: stored, label: `${label} (${t('models.unavailable')})`, disabled: true })
    fallbackModelId = catalog?.defaultsMeta?.[metaKey]?.modelId || catalog?.defaults?.[metaKey] || ''
    const fallbackLabel = fallbackModelId ? displayModelLabel(catalog, fallbackModelId) : ''
    note = fallbackLabel
      ? t('models.unavailableFallback', { model: fallbackLabel })
      : t('models.unavailableHint')
  }

  return {
    options,
    disabled: !options.some((option) => !option.disabled),
    placeholder: t('models.loading'),
    unavailable,
    fallbackModelId,
    note,
  }
}

/**
 * Derive dropdown options, disabled state, and placeholder for a default-mode row.
 *
 * @param {{
 *   catalog: object | null | undefined,
 *   catalogStatus: 'loading' | 'error' | 'ready',
 *   kind: 'image' | 'video',
 *   storedModel?: string,
 *   storedOperation?: string,
 *   t: (key: string, params?: Record<string, string>) => string,
 * }} params
 */
export function resolveModeRowState({ catalog, catalogStatus, kind, storedModel = '', storedOperation = '', t }) {
  if (catalogStatus === 'loading' || (!catalog && catalogStatus !== 'error')) {
    return {
      options: [],
      disabled: true,
      placeholder: t('models.loading'),
      unavailable: false,
    }
  }
  if (catalogStatus === 'error' || !catalog) {
    const hasStored = Boolean(storedOperation && storedOperation !== DEFAULT_OPERATION_AUTO)
    return {
      options: hasStored ? [{ value: storedOperation, label: storedOperation, disabled: true }] : [],
      disabled: true,
      placeholder: t('models.loadFailed'),
      unavailable: false,
    }
  }

  const modelUnavailable = !isStoredModelSelectable(catalog, kind, storedModel)
  const effectiveModelId = (storedModel && storedModel !== DEFAULT_OPERATION_AUTO)
    ? storedModel
    : (catalog?.defaults?.[kind] || '')
  const options = modelUnavailable
    ? []
    : listedOperationsForModel(catalog, kind, effectiveModelId)
        .map((op) => ({ value: op.id, label: op.label || op.id }))

  let unavailable = false
  if (storedOperation && storedOperation !== DEFAULT_OPERATION_AUTO
    && !options.some((option) => option.value === storedOperation)) {
    const label = displayOperationLabel(catalog, kind, effectiveModelId, storedOperation)
    options.push({ value: storedOperation, label: `${label} (${t('models.unavailable')})`, disabled: true })
    unavailable = true
  }

  return {
    options,
    disabled: !options.some((option) => !option.disabled),
    placeholder: t('models.modeUnavailable'),
    unavailable,
  }
}

/**
 * Derive dropdown options, disabled state, placeholder, and notice for the toolModel row.
 *
 * @param {{
 *   catalog: object | null | undefined,
 *   catalogStatus: 'loading' | 'error' | 'ready',
 *   stored?: string,
 *   t: (key: string, params?: Record<string, string>) => string,
 * }} params
 */
export function resolveToolRowState({ catalog, catalogStatus, stored = '', t }) {
  const trimmed = typeof stored === 'string' ? stored.trim() : ''
  if (catalogStatus === 'loading' || (!catalog && catalogStatus !== 'error')) {
    return {
      options: [],
      disabled: true,
      placeholder: t('models.loading'),
      unavailable: false,
      note: '',
    }
  }
  if (catalogStatus === 'error' || !catalog) {
    const hasStored = Boolean(trimmed && trimmed !== DEFAULT_OPERATION_AUTO)
    return {
      options: hasStored ? [{ value: trimmed, label: trimmed, disabled: true }] : [],
      disabled: true,
      placeholder: t('models.loadFailed'),
      unavailable: false,
      note: '',
    }
  }

  const tools = Array.isArray(catalog?.tools) ? catalog.tools : []
  const options = [{ value: 'auto', label: t('models.toolAuto') }]
  for (const item of tools) {
    if (item && item.id) options.push({ value: item.id, label: item.label || item.id })
  }

  const unavailable = Boolean(trimmed && trimmed !== DEFAULT_OPERATION_AUTO && !tools.some((item) => item && item.id === trimmed))
  const note = unavailable ? t('models.unavailableHint') : ''
  if (unavailable) {
    options.push({ value: trimmed, label: `${trimmed} (${t('models.unavailable')})`, disabled: true })
  }

  return {
    options,
    disabled: !options.some((option) => !option.disabled),
    placeholder: t('models.loading'),
    unavailable,
    note,
  }
}
