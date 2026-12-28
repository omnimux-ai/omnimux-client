/**
 * fetch wrapper over Host `/omnimux/products`. UI uses `{ ok, status, body }`.
 */
import { requestFilePicker } from 'dsh-ui-kit/native-file-picker'

/**
 * @param {string} path
 * @param {{ method?: string, body?: unknown, signal?: AbortSignal }} [opts]
 */
export async function productsRequest(path, opts = {}) {
  const response = await fetch(path, {
    method: opts.method ?? 'GET',
    headers: opts.body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
    ...(opts.signal ? { signal: opts.signal } : {}),
  })
  let json = {}
  try {
    json = await response.json()
  } catch {
    json = { error: `HTTP ${String(response.status)}` }
  }
  return { ok: response.ok, status: response.status, body: json }
}

/**
 * @param {number | undefined} [prev]
 */
export function getState(prev) {
  const suffix = Number.isFinite(/** @type {number} */ (prev)) ? `?prev=${String(prev)}` : ''
  return productsRequest(`/omnimux/products/state${suffix}`)
}

/**
 * @param {string} id
 */
export function getProductForEdit(id) {
  return productsRequest(`/omnimux/products/${encodeURIComponent(id)}?view=edit`)
}

/**
 * @param {Record<string, unknown>} body
 */
export function createProduct(body) {
  return productsRequest('/omnimux/products', { method: 'POST', body })
}

/**
 * @param {string} id
 * @param {Record<string, unknown>} patch
 */
export function updateProduct(id, patch) {
  return productsRequest(`/omnimux/products/${encodeURIComponent(id)}`, { method: 'PUT', body: patch })
}

/**
 * Only deletes the library record — real files stay untouched.
 * @param {string} id
 */
export function deleteProduct(id) {
  return productsRequest(`/omnimux/products/${encodeURIComponent(id)}`, { method: 'DELETE' })
}

/**
 * @param {'file' | 'directory'} kind
 */
export function pickPath(kind) {
  const prompt = kind === 'directory' ? '选择要挂到产品的文件夹' : '选择要挂到产品的文件'
  return requestFilePicker({ kind, multiple: true, prompt }, () =>
    productsRequest('/omnimux/products/pick', { method: 'POST', body: { kind } }))
}

/**
 * Cheap client-side check so a bad paste gets an instant message. The server
 * re-validates every link it is asked to fetch.
 * @param {unknown} value
 */
export function isHttpUrl(value) {
  const text = String(value ?? '').trim()
  if (!text) return false
  const candidate = /^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}`
  try {
    const parsed = new URL(candidate)
    return parsed.protocol === 'http:' || parsed.protocol === 'https:'
  } catch {
    return false
  }
}

/**
 * Map a link-import failure response body to its localized status message key.
 * @param {{ error?: unknown, reason?: unknown } | null | undefined} body
 * @returns {string}
 */
export function importErrorKeyOf(body) {
  const code = typeof body?.error === 'string' ? body.error : ''
  if (code === 'invalid-url') return 'add.urlImport.invalidUrl'
  if (code === 'link-import-empty') return 'add.urlImport.empty'
  const reason = typeof body?.reason === 'string' ? body.reason : ''
  switch (reason) {
    case 'proxy-blocked': return 'add.urlImport.failedProxy'
    case 'site-blocked': return 'add.urlImport.failedBlocked'
    case 'timeout': return 'add.urlImport.failedTimeout'
    case 'network-unreachable': return 'add.urlImport.failedNetwork'
    case 'cloud-unavailable': return 'add.urlImport.failedCloudUnavailable'
    default: return 'add.urlImport.failed'
  }
}

/**
 * Copy picked/dropped local files into the Host mediaDir and register them as
 * draft media so thumbnails render immediately before saving the product.
 * @param {string[]} paths
 */
export function stageProductMedia(paths) {
  return productsRequest('/omnimux/products/media/stage', {
    method: 'POST',
    body: { paths },
  })
}

/**
 * Enqueue a non-blocking URL import job (returns HTTP 202 with placeholder product).
 * @param {string} url
 * @param {'physical' | 'digital'} [kind]
 */
export function createImportJob(url, kind) {
  return productsRequest('/omnimux/products/import-jobs', {
    method: 'POST',
    body: kind === 'digital' || kind === 'physical' ? { url, kind } : { url },
  })
}

/**
 * Retry a failed URL import placeholder product.
 * @param {string} productId
 */
export function retryImportJob(productId) {
  return productsRequest(`/omnimux/products/${encodeURIComponent(productId)}/retry-import`, {
    method: 'POST',
    body: {},
  })
}

/**
 * Read a landing page into a product draft. Writes nothing to the library —
 * the dialog stays the only writer.
 * @param {string} url
 * @param {'physical' | 'digital'} [kind]
 * @param {{ signal?: AbortSignal }} [opts]
 */
export function importFromLink(url, kind, opts = {}) {
  return productsRequest('/omnimux/products/import-from-link', {
    method: 'POST',
    body: kind === 'digital' || kind === 'physical' ? { url, kind } : { url },
    signal: opts?.signal,
  })
}

/**
 * Optional image preview (read-only stream). Card fallback is the first glyph.
 * @param {string} productId
 * @param {string} mediaId
 */
export function previewUrl(productId, mediaId) {
  const query = new URLSearchParams({ preview: mediaId })
  return `/omnimux/products/${encodeURIComponent(productId)}?${query}`
}

/**
 * 草稿媒体只读预览：创建态下媒体已经写盘并带 id，但产品记录还不存在，
 * 走不了 `previewUrl`。这里只传 id，服务端按登记表解析绝对路径并做归属校验。
 * @param {string} mediaId
 */
export function draftPreviewUrl(mediaId) {
  return `/omnimux/products/draft-media/${encodeURIComponent(mediaId)}`
}

/**
 * 一个媒体行在两种形态下各自的预览地址。
 * @param {{ productId?: string | null, mediaId?: string | null }} params
 * @returns {string}
 */
export function mediaPreviewUrl({ productId, mediaId }) {
  if (!mediaId) return ''
  return productId ? previewUrl(productId, mediaId) : draftPreviewUrl(mediaId)
}
