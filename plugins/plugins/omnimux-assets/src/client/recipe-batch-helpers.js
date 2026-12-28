/**
 * Pure HTTP helpers and recipe-detection predicates for single-recipe
 * multi-product batch replication inside omnimux-assets.
 */

export const BATCH_MAX_PRODUCTS = 20

/**
 * Determine whether a local asset record represents a Clip replication recipe.
 * @param {any} asset
 * @returns {boolean}
 */
export function isRecipeAsset(asset) {
  if (!asset || typeof asset !== 'object') return false
  if (asset.type !== 'knowledge') return false
  if (Array.isArray(asset.tags) && asset.tags.some((tag) => String(tag).trim() === '复刻配方')) {
    return true
  }
  const files = Array.isArray(asset.files) ? asset.files : []
  return files.some((file) => {
    const candidate = String(file?.original_name || file?.name || file?.relative_path || file?.real_path || '')
    return /(?:^|[\\/])recipe\.json$/i.test(candidate.trim())
  })
}

/**
 * @param {string | undefined} status
 * @returns {boolean}
 */
export function isBatchTerminalStatus(status) {
  return status === 'done' || status === 'partial' || status === 'failed' || status === 'canceled'
}

/**
 * @param {string} url
 * @param {{ method?: string, body?: unknown, signal?: AbortSignal, fetchImpl?: typeof fetch }} [opts]
 */
async function jsonHttpRequest(url, opts = {}) {
  const fetchFn = opts.fetchImpl ?? globalThis.fetch
  if (typeof fetchFn !== 'function') {
    return {
      ok: false,
      aborted: false,
      status: 0,
      body: { error: 'fetch-unavailable', message: 'HTTP client is unavailable.' },
    }
  }
  try {
    const response = await fetchFn(url, {
      method: opts.method ?? 'GET',
      headers: opts.body === undefined ? undefined : { 'Content-Type': 'application/json' },
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
      signal: opts.signal,
    })
    let parsed = {}
    try {
      parsed = await response.json()
    } catch (parseError) {
      console.warn('[omnimux-assets] Non-JSON response for recipe batch API:', url, response.status, parseError)
      parsed = {
        error: `HTTP ${String(response.status)}`,
        message: parseError instanceof Error ? parseError.message : String(parseError),
      }
    }
    return { ok: response.ok, aborted: false, status: response.status, body: parsed }
  } catch (error) {
    const aborted = error?.name === 'AbortError'
    if (!aborted) {
      console.warn('[omnimux-assets] Request failed for recipe batch API:', url, error)
    }
    return {
      ok: false,
      aborted,
      status: 0,
      body: {
        error: aborted ? 'aborted' : 'network-error',
        message: error instanceof Error ? error.message : String(error),
      },
    }
  }
}

function errorMessageFrom(res, fallback) {
  const msg = res?.body?.message || res?.body?.error
  return typeof msg === 'string' && msg.trim() ? msg.trim() : fallback
}

/**
 * Load all product summaries for batch replication selection.
 * @param {{ signal?: AbortSignal, fetchImpl?: typeof fetch }} [opts]
 */
export async function fetchProductsForBatch(opts = {}) {
  const res = await jsonHttpRequest('/omnimux/products/state', {
    signal: opts.signal,
    fetchImpl: opts.fetchImpl,
  })
  return {
    ok: res.ok,
    aborted: res.aborted,
    status: res.status,
    products: Array.isArray(res.body?.products) ? res.body.products : [],
    error: res.ok ? '' : errorMessageFrom(res, `HTTP ${String(res.status || 0)}`),
  }
}

/**
 * Create a sequential batch replication queue on omnimux-clip Host.
 * @param {{ recipeAssetId: string, productIds: string[], projectNamePrefix?: string, signal?: AbortSignal, fetchImpl?: typeof fetch }} params
 */
export async function createRecipeBatchRequest(params) {
  const prefix = typeof params?.projectNamePrefix === 'string' ? params.projectNamePrefix.trim() : ''
  const res = await jsonHttpRequest('/omnimux-clip/api/recipe-batches', {
    method: 'POST',
    body: {
      recipeAssetId: params.recipeAssetId,
      productIds: params.productIds,
      ...(prefix ? { projectNamePrefix: prefix } : {}),
    },
    signal: params?.signal,
    fetchImpl: params?.fetchImpl,
  })
  return {
    ok: res.ok,
    aborted: res.aborted,
    status: res.status,
    batch: res.ok ? res.body : null,
    error: res.ok ? '' : errorMessageFrom(res, `HTTP ${String(res.status || 0)}`),
  }
}

/**
 * List recent recipe batches for one recipe asset so the modal can resume an
 * active queue or offer quick access to the latest finished batch on reopen.
 * @param {string} recipeAssetId
 * @param {{ limit?: number, signal?: AbortSignal, fetchImpl?: typeof fetch }} [opts]
 */
export async function listRecipeBatchesRequest(recipeAssetId, opts = {}) {
  const id = typeof recipeAssetId === 'string' ? recipeAssetId.trim() : ''
  if (!id) {
    return { ok: false, aborted: false, status: 0, batches: [], error: 'missing-recipe-asset-id' }
  }
  const rawLimit = Number(opts.limit)
  const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(50, Math.floor(rawLimit)) : 5
  const params = new URLSearchParams({ recipeAssetId: id, limit: String(limit) })
  const res = await jsonHttpRequest(`/omnimux-clip/api/recipe-batches?${params}`, {
    signal: opts.signal,
    fetchImpl: opts.fetchImpl,
  })
  const batches = Array.isArray(res.body?.batches)
    ? res.body.batches
    : (Array.isArray(res.body?.items) ? res.body.items : (Array.isArray(res.body) ? res.body : []))
  return {
    ok: res.ok,
    aborted: res.aborted,
    status: res.status,
    batches: res.ok ? batches : [],
    error: res.ok ? '' : errorMessageFrom(res, `HTTP ${String(res.status || 0)}`),
  }
}

/**
 * Fetch current batch status and items.
 * @param {string} batchId
 * @param {{ signal?: AbortSignal, fetchImpl?: typeof fetch }} [opts]
 */
export async function getRecipeBatchRequest(batchId, opts = {}) {
  const res = await jsonHttpRequest(`/omnimux-clip/api/recipe-batches/${encodeURIComponent(batchId)}`, {
    signal: opts.signal,
    fetchImpl: opts.fetchImpl,
  })
  return {
    ok: res.ok,
    aborted: res.aborted,
    status: res.status,
    batch: res.ok ? res.body : null,
    error: res.ok ? '' : errorMessageFrom(res, `HTTP ${String(res.status || 0)}`),
  }
}

/**
 * Cancel remaining queued items in a batch.
 * @param {string} batchId
 * @param {{ fetchImpl?: typeof fetch }} [opts]
 */
export async function cancelRecipeBatchRequest(batchId, opts = {}) {
  const res = await jsonHttpRequest(`/omnimux-clip/api/recipe-batches/${encodeURIComponent(batchId)}/cancel`, {
    method: 'POST',
    body: {},
    fetchImpl: opts.fetchImpl,
  })
  return {
    ok: res.ok,
    aborted: res.aborted,
    status: res.status,
    batch: res.ok ? res.body : null,
    error: res.ok ? '' : errorMessageFrom(res, `HTTP ${String(res.status || 0)}`),
  }
}

/**
 * Retry failed or canceled items in a batch.
 * @param {string} batchId
 * @param {{ productIds?: string[], fetchImpl?: typeof fetch }} [opts]
 */
export async function retryRecipeBatchRequest(batchId, opts = {}) {
  const payload = Array.isArray(opts.productIds) && opts.productIds.length > 0
    ? { productIds: opts.productIds }
    : {}
  const res = await jsonHttpRequest(`/omnimux-clip/api/recipe-batches/${encodeURIComponent(batchId)}/retry`, {
    method: 'POST',
    body: payload,
    fetchImpl: opts.fetchImpl,
  })
  return {
    ok: res.ok,
    aborted: res.aborted,
    status: res.status,
    batch: res.ok ? res.body : null,
    error: res.ok ? '' : errorMessageFrom(res, `HTTP ${String(res.status || 0)}`),
  }
}

/**
 * Open a generated Clip project in the standalone Clip Studio workbench tab.
 * @param {string} projectId
 * @param {{ open?: Function } | null | undefined} [workbench]
 */
export async function openClipProjectInWorkbench(projectId, workbench) {
  const id = typeof projectId === 'string' ? projectId.trim() : ''
  if (!id) return { ok: false, error: 'missing-project-id' }
  const wb = workbench ?? (typeof window !== 'undefined' ? window.__omnimuxWorkbench : undefined)
  if (!wb || typeof wb.open !== 'function') {
    return { ok: false, error: 'workbench-unavailable' }
  }
  try {
    await wb.open({
      tabId: 'omnimux-clip:studio',
      path: 'omnimux-clip:studio',
      meta: {
        clip: {
          mode: 'standalone',
          projectId: id,
          requestId: `batch-open-${id}-${Date.now()}`,
        },
      },
      preserveLayout: true,
    })
    return { ok: true, error: '' }
  } catch (error) {
    console.warn('[omnimux-assets] Failed opening Clip Studio project:', id, error)
    return {
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    }
  }
}
