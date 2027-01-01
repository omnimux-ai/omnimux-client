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

export function getProductTopics(productId, signal) {
  return productsRequest(`/omnimux/products/${encodeURIComponent(productId)}/topics`, { signal })
}

export function writeProductTopics(productId, body, signal) {
  return productsRequest(`/omnimux/products/${encodeURIComponent(productId)}/topics`, { method: 'POST', body, signal })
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
 * the dialog stays the only writer. When `onStage` or `onPatch` is supplied,
 * requests `application/x-ndjson` for progressive updates while falling back
 * cleanly to plain JSON responses.
 * @param {string} url
 * @param {'physical' | 'digital'} [kind]
 * @param {{
 *   signal?: AbortSignal,
 *   onStage?: (stage: string) => void,
 *   onPatch?: (data: Record<string, unknown>, phase?: string) => void,
 * }} [opts]
 */
export async function importFromLink(url, kind, opts = {}) {
  const onStage = typeof opts?.onStage === 'function' ? opts.onStage : null
  const onPatch = typeof opts?.onPatch === 'function' ? opts.onPatch : null
  const body = kind === 'digital' || kind === 'physical' ? { url, kind } : { url }
  if (!onStage && !onPatch) {
    return productsRequest('/omnimux/products/import-from-link', {
      method: 'POST',
      body,
      signal: opts?.signal,
    })
  }
  const response = await fetch('/omnimux/products/import-from-link', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/x-ndjson, application/json',
    },
    body: JSON.stringify(body),
    ...(opts?.signal ? { signal: opts.signal } : {}),
  })
  const contentType = String(response.headers?.get?.('content-type') || '').toLowerCase()
  if (contentType.includes('application/x-ndjson') && response.body && typeof response.body.getReader === 'function') {
    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    let finalResult = null
    const handleLine = (rawLine) => {
      const trimmed = rawLine.trim()
      if (!trimmed) return
      let event
      try {
        event = JSON.parse(trimmed)
      } catch (err) {
        console.debug('[omnimux-products] skipped malformed import NDJSON line:', err instanceof Error ? err.message : String(err))
        return
      }
      if (event?.type === 'stage' && typeof event.stage === 'string') {
        onStage?.(event.stage)
      } else if (event?.type === 'patch' && event.data && typeof event.data === 'object') {
        onPatch?.(event.data, typeof event.phase === 'string' ? event.phase : undefined)
      } else if (event?.type === 'done') {
        finalResult = {
          ok: true,
          status: 200,
          body: { success: event.success !== false, data: event.data },
        }
      } else if (event?.type === 'error') {
        finalResult = {
          ok: false,
          status: Number(event.status) || 500,
          body: event,
        }
      }
    }
    try {
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        buffer += decoder.decode(value, { stream: true })
        const lines = buffer.split('\n')
        buffer = lines.pop() ?? ''
        for (const line of lines) handleLine(line)
      }
      buffer += decoder.decode()
      if (buffer.trim()) handleLine(buffer)
    } finally {
      reader.releaseLock()
    }
    if (finalResult) return finalResult
    const eofStatus = response.status >= 200 && response.status < 300 ? 502 : (response.status || 502)
    return { ok: false, status: eofStatus, body: { error: 'link-import-failed', message: 'import stream ended unexpectedly' } }
  }
  let json = {}
  try {
    json = await response.json()
  } catch (err) {
    console.debug('[omnimux-products] import response JSON parse failed:', err instanceof Error ? err.message : String(err))
    json = { error: `HTTP ${String(response.status)}` }
  }
  return { ok: response.ok, status: response.status, body: json }
}

/**
 * Optional image/video/audio preview (read-only stream). Card fallback is the first glyph.
 * @param {string} productId
 * @param {string} mediaId
 * @param {string} [subPath]
 */
export function previewUrl(productId, mediaId, subPath = '') {
  const query = new URLSearchParams({ preview: mediaId })
  if (subPath) query.set('path', subPath)
  return `/omnimux/products/${encodeURIComponent(productId)}?${query}`
}

/**
 * 草稿媒体只读预览：创建态下媒体已经写盘并带 id，但产品记录还不存在，
 * 走不了 `previewUrl`。这里只传 id，服务端按登记表解析绝对路径并做归属校验。
 * @param {string} mediaId
 * @param {string} [subPath]
 */
export function draftPreviewUrl(mediaId, subPath = '') {
  const base = `/omnimux/products/draft-media/${encodeURIComponent(mediaId)}`
  if (!subPath) return base
  const query = new URLSearchParams({ path: subPath })
  return `${base}?${query}`
}

/**
 * Read-only list of local asset library items (same-origin HTTP; zero cross-plugin package import).
 */
export function fetchAssetLibrary() {
  return productsRequest('/omnimux/assets/library')
}

/**
 * One-layer read-only listing of a linked asset file/folder entry.
 * @param {string} assetId
 * @param {string} fileId
 * @param {string} [subPath]
 */
export function listAssetLibraryFiles(assetId, fileId, subPath = '') {
  const query = new URLSearchParams({ id: assetId, file: fileId })
  if (subPath !== '') query.set('path', subPath)
  return productsRequest(`/omnimux/assets/library/files?${query}`)
}

/**
 * Read-only preview stream URL for a linked asset library media file.
 * @param {string} assetId
 * @param {string} fileId
 * @param {string} [subPath]
 */
export function assetLibraryPreviewUrl(assetId, fileId, subPath = '') {
  const query = new URLSearchParams({ id: assetId, file: fileId })
  if (subPath !== '') query.set('path', subPath)
  return `/omnimux/assets/library/preview?${query}`
}

/**
 * Read-only UTF-8 text fetch for a linked asset library text file.
 * @param {string} assetId
 * @param {string} fileId
 * @param {string} [subPath]
 */
export async function readAssetLibraryText(assetId, fileId, subPath = '') {
  const query = new URLSearchParams({ id: assetId, file: fileId })
  if (subPath !== '') query.set('path', subPath)
  const response = await fetch(`/omnimux/assets/library/text?${query}`, { method: 'GET' })
  if (!response.ok) {
    let body = {}
    try { body = await response.json() } catch { body = { error: `HTTP ${String(response.status)}` } }
    return { ok: false, status: response.status, text: '', body }
  }
  return { ok: true, status: response.status, text: await response.text(), body: null }
}

/**
 * One-layer directory listing for a product managed folder or linked asset folder.
 * @param {{ productId?: string | null, mediaId: string, subPath?: string }} params
 */
export function listProductMediaFiles({ productId, mediaId, subPath = '' }) {
  const query = new URLSearchParams()
  if (subPath !== '') query.set('path', subPath)
  const suffix = query.toString() ? `?${query}` : ''
  const base = productId
    ? `/omnimux/products/${encodeURIComponent(productId)}/media/${encodeURIComponent(mediaId)}/files`
    : `/omnimux/products/draft-media/${encodeURIComponent(mediaId)}/files`
  return productsRequest(`${base}${suffix}`)
}

/**
 * Read-only UTF-8 text fetch for a product managed text file or folder child.
 * @param {{ productId?: string | null, mediaId: string, subPath?: string }} params
 */
export async function readProductMediaText({ productId, mediaId, subPath = '' }) {
  const query = new URLSearchParams()
  if (subPath !== '') query.set('path', subPath)
  const suffix = query.toString() ? `?${query}` : ''
  const base = productId
    ? `/omnimux/products/${encodeURIComponent(productId)}/media/${encodeURIComponent(mediaId)}/text`
    : `/omnimux/products/draft-media/${encodeURIComponent(mediaId)}/text`
  const response = await fetch(`${base}${suffix}`, { method: 'GET' })
  if (!response.ok) {
    let body = {}
    try { body = await response.json() } catch { body = { error: `HTTP ${String(response.status)}` } }
    return { ok: false, status: response.status, text: '', body }
  }
  return { ok: true, status: response.status, text: await response.text(), body: null }
}

/**
 * 一个媒体行在新建态、编辑态、资产库关联态各自的预览地址。
 * @param {{ productId?: string | null, mediaId?: string | null, subPath?: string, file?: any }} params
 * @returns {string}
 */
export function mediaPreviewUrl({ productId, mediaId, subPath = '', file }) {
  if (file?.source === 'asset-ref' && file?.asset_ref?.asset_id && !productId) {
    const fileId = file.asset_ref.file_id || file.asset_ref.resolved_file_id
    if (!fileId) return ''
    const combinedSub = [file.asset_ref.sub_path, subPath].filter(Boolean).join('/')
    return assetLibraryPreviewUrl(file.asset_ref.asset_id, fileId, combinedSub)
  }
  if (!mediaId) return ''
  return productId ? previewUrl(productId, mediaId, subPath) : draftPreviewUrl(mediaId, subPath)
}
