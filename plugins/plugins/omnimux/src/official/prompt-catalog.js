/**
 * Public OmniMux cloud prompt catalog (`/inspiration-catalog/`) service.
 * Keeps outbound HTTP, origin lock, byte/time caps, URL sanitization, and SWR
 * caching inside the execution hub so vertical plugins never call the cloud directly.
 */

import { DEFAULT_SITE, resolveSiteBaseUrl } from '../auth/omnimux-auth.js'
import { OmnimuxError } from '../errors/omnimux-error.js'

export const CATALOG_BASE_PATH = '/inspiration-catalog'
export const DEFAULT_TIMEOUT_MS = 12_000
export const DEFAULT_MAX_BYTES = 4 * 1024 * 1024
export const DEFAULT_TTL_MS = 5 * 60 * 1000
export const DEFAULT_MAX_PAGE_ENTRIES = 48
const MAX_REDIRECT_HOPS = 3

const ZONE_ID_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/
const MEDIA_TYPES = new Set(['image', 'video'])
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]'])

/**
 * Validate a prompt catalog zone identifier. Rejects traversal segments and slashes.
 * @param {unknown} raw
 * @returns {string}
 */
export function validateZoneId(raw) {
  const value = String(raw ?? '').trim().toLowerCase()
  if (!value || value.includes('..') || !ZONE_ID_RE.test(value)) {
    throw new OmnimuxError('omnimux-invalid-request', 'invalid prompt catalog zone id', { status: 400 })
  }
  return value
}

/**
 * Validate a 1-based page number and return both numeric and 4-digit padded forms.
 * @param {unknown} raw
 * @returns {{ page: number, padded: string }}
 */
export function validatePageNumber(raw) {
  const text = String(raw ?? '').trim()
  if (!/^\d{1,4}$/.test(text)) {
    throw new OmnimuxError('omnimux-invalid-request', 'invalid prompt catalog page number', { status: 400 })
  }
  const page = Number.parseInt(text, 10)
  if (!Number.isInteger(page) || page < 1 || page > 9999) {
    throw new OmnimuxError('omnimux-invalid-request', 'prompt catalog page must be between 1 and 9999', { status: 400 })
  }
  return { page, padded: String(page).padStart(4, '0') }
}

/**
 * Determine whether a catalog zone maps to image or video generation.
 * Live web-code demo zones have no image/video generation target and are omitted.
 * @param {unknown} zone
 * @returns {boolean}
 */
export function isGenerationPromptZone(zone) {
  if (!zone || typeof zone !== 'object') return false
  const row = /** @type {Record<string, unknown>} */ (zone)
  const id = typeof row.id === 'string' ? row.id.trim().toLowerCase() : ''
  const mediaType = typeof row.mediaType === 'string' ? row.mediaType.trim().toLowerCase() : ''
  const count = Number(row.count)
  if (!id || !ZONE_ID_RE.test(id) || id.includes('..')) return false
  if (!MEDIA_TYPES.has(mediaType)) return false
  if (id.startsWith('claude-')) return false
  return Number.isFinite(count) && count > 0
}

/**
 * Allow only clean `https:` URLs (or loopback `http:` matching the configured
 * local test-harness origin). Rejects credentials, control chars, and unsafe schemes.
 * @param {unknown} raw
 * @param {string} siteBaseUrl
 * @returns {string}
 */
export function sanitizePublicMediaUrl(raw, siteBaseUrl = DEFAULT_SITE) {
  if (typeof raw !== 'string') return ''
  const value = raw.trim()
  if (!value || /[\u0000-\u001f\u007f\\]/.test(value)) return ''
  let base
  try {
    base = new URL(resolveSiteBaseUrl(siteBaseUrl))
  } catch {
    return ''
  }
  let parsed
  try {
    parsed = value.startsWith('/') ? new URL(value, base) : new URL(value)
  } catch {
    return ''
  }
  if (parsed.username || parsed.password) return ''
  const isHttps = parsed.protocol === 'https:'
  const isLoopbackSameOrigin = parsed.protocol === 'http:'
    && base.protocol === 'http:'
    && parsed.origin === base.origin
    && LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase())
  if (!isHttps && !isLoopbackSameOrigin) return ''
  return parsed.toString()
}

function assertCatalogOrigin(targetUrl, allowedOrigin) {
  let parsed
  try {
    parsed = new URL(targetUrl)
  } catch {
    throw new OmnimuxError('omnimux-invalid-response', 'invalid prompt catalog URL', { status: 502 })
  }
  if (parsed.username || parsed.password) {
    throw new OmnimuxError('omnimux-invalid-response', 'prompt catalog URL must not carry credentials', { status: 502 })
  }
  const allowed = new URL(allowedOrigin)
  const isLoopbackHttp = allowed.protocol === 'http:' && LOOPBACK_HOSTS.has(allowed.hostname.toLowerCase())
  if (parsed.protocol !== 'https:' && !isLoopbackHttp) {
    throw new OmnimuxError('omnimux-invalid-response', 'prompt catalog URL must use https', { status: 502 })
  }
  if (parsed.origin !== allowed.origin) {
    throw new OmnimuxError('omnimux-invalid-response', 'prompt catalog redirect left configured site origin', { status: 502 })
  }
}

async function readStreamLimited(stream, maxBytes) {
  const reader = stream.getReader()
  const chunks = []
  let size = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      const chunk = value == null ? Buffer.alloc(0) : Buffer.from(value)
      size += chunk.byteLength
      if (size > maxBytes) {
        await reader.cancel().catch((err) => {
          console.debug?.('[omnimux] prompt-catalog stream cancel ignored:', err?.message || err)
        })
        throw new OmnimuxError('omnimux-payload-too-large', 'prompt catalog response exceeded size limit', { status: 413 })
      }
      chunks.push(chunk)
    }
  } finally {
    reader.releaseLock()
  }
  return Buffer.concat(chunks).toString('utf8')
}

async function readBodyLimited(response, maxBytes) {
  const declared = Number(response.headers?.get?.('content-length'))
  if (Number.isFinite(declared) && declared > maxBytes) {
    await response.body?.cancel?.().catch((err) => {
      console.debug?.('[omnimux] prompt-catalog oversized stream cancel ignored:', err?.message || err)
    })
    throw new OmnimuxError('omnimux-payload-too-large', 'prompt catalog response exceeded size limit', { status: 413 })
  }
  const body = response.body
  if (body && typeof body.getReader === 'function') {
    return readStreamLimited(body, maxBytes)
  }
  if (body && typeof body[Symbol.asyncIterator] === 'function') {
    const chunks = []
    let size = 0
    for await (const chunk of body) {
      const buf = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : Buffer.from(chunk)
      size += buf.byteLength
      if (size > maxBytes) {
        throw new OmnimuxError('omnimux-payload-too-large', 'prompt catalog response exceeded size limit', { status: 413 })
      }
      chunks.push(buf)
    }
    return Buffer.concat(chunks).toString('utf8')
  }
  if (typeof response.text === 'function') {
    const raw = await response.text()
    if (Buffer.byteLength(raw, 'utf8') > maxBytes) {
      throw new OmnimuxError('omnimux-payload-too-large', 'prompt catalog response exceeded size limit', { status: 413 })
    }
    return raw
  }
  return ''
}

async function followSameOrigin(fetcher, url, allowedOrigin, signal, hops = 0) {
  if (hops > MAX_REDIRECT_HOPS) {
    throw new OmnimuxError('omnimux-invalid-response', 'too many prompt catalog redirects', { status: 502 })
  }
  assertCatalogOrigin(url, allowedOrigin)
  const response = await fetcher(url, {
    method: 'GET',
    redirect: 'manual',
    signal,
    headers: {
      accept: 'application/json',
    },
  })
  if (response.status >= 300 && response.status < 400 && response.status !== 304) {
    const location = response.headers?.get?.('location')
    if (!location) {
      throw new OmnimuxError('omnimux-invalid-response', 'prompt catalog redirect missing location', { status: 502 })
    }
    return followSameOrigin(fetcher, new URL(location, url).toString(), allowedOrigin, signal, hops + 1)
  }
  return response
}

/**
 * Fetch and parse a JSON payload from the configured cloud site origin with
 * redirect origin locking, timeout enforcement, and streaming byte limits.
 * @param {{
 *   url: string,
 *   siteBaseUrl?: string,
 *   fetcher?: typeof fetch,
 *   timeoutMs?: number,
 *   maxBytes?: number,
 * }} opts
 */
export async function fetchCatalogJson(opts) {
  const siteBaseUrl = resolveSiteBaseUrl(opts.siteBaseUrl || DEFAULT_SITE)
  const allowedOrigin = new URL(siteBaseUrl).origin
  const fetcher = opts.fetcher ?? fetch
  const timeoutMs = Math.max(500, Number(opts.timeoutMs) || DEFAULT_TIMEOUT_MS)
  const maxBytes = Math.max(1024, Number(opts.maxBytes) || DEFAULT_MAX_BYTES)
  assertCatalogOrigin(opts.url, allowedOrigin)

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const response = await followSameOrigin(fetcher, opts.url, allowedOrigin, controller.signal, 0)
    if (response.status === 404) {
      throw new OmnimuxError('omnimux-not-found', 'prompt catalog resource not found', { status: 404 })
    }
    if (!response.ok) {
      throw new OmnimuxError('omnimux-upstream-error', `prompt catalog request failed (HTTP ${response.status})`, { status: 502 })
    }
    const raw = await readBodyLimited(response, maxBytes)
    try {
      return JSON.parse(raw)
    } catch {
      throw new OmnimuxError('omnimux-invalid-response', 'prompt catalog returned invalid JSON', { status: 502 })
    }
  } catch (error) {
    if (error instanceof OmnimuxError) throw error
    if (error && /** @type {{ name?: string }} */ (error).name === 'AbortError') {
      throw new OmnimuxError('omnimux-timeout', 'prompt catalog request timed out', { status: 504 })
    }
    throw new OmnimuxError(
      'omnimux-upstream-error',
      error instanceof Error ? error.message : 'prompt catalog request failed',
      { status: 502 },
    )
  } finally {
    clearTimeout(timer)
  }
}

function normalizeManifest(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new OmnimuxError('omnimux-invalid-response', 'prompt catalog manifest must be an object', { status: 502 })
  }
  const row = /** @type {Record<string, unknown>} */ (payload)
  const pageSize = Number(row.pageSize)
  if (!Array.isArray(row.zones) || !Number.isFinite(pageSize) || pageSize < 1) {
    throw new OmnimuxError('omnimux-invalid-response', 'prompt catalog manifest is missing zones or pageSize', { status: 502 })
  }
  const zones = row.zones
    .filter(isGenerationPromptZone)
    .map((zone) => ({
      id: String(zone.id).trim().toLowerCase(),
      label: typeof zone.label === 'string' && zone.label.trim() ? zone.label.trim() : String(zone.id).trim(),
      mediaType: String(zone.mediaType).trim().toLowerCase(),
      count: Math.max(0, Math.floor(Number(zone.count) || 0)),
      pages: Math.max(1, Math.floor(Number(zone.pages) || Math.ceil((Number(zone.count) || 1) / pageSize))),
      styles: Array.isArray(zone.styles) ? zone.styles.filter((v) => typeof v === 'string' && v.trim()).slice(0, 64) : [],
      subjects: Array.isArray(zone.subjects) ? zone.subjects.filter((v) => typeof v === 'string' && v.trim()).slice(0, 64) : [],
      categories: Array.isArray(zone.categories) ? zone.categories.filter((v) => typeof v === 'string' && v.trim()).slice(0, 64) : [],
    }))
  return {
    version: Number(row.version) || 1,
    generatedAt: typeof row.generatedAt === 'string' ? row.generatedAt : '',
    pageSize: Math.floor(pageSize),
    total: zones.reduce((sum, z) => sum + z.count, 0),
    zones,
  }
}

function normalizePage(payload, fallbackZone, fallbackPage, siteBaseUrl) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new OmnimuxError('omnimux-invalid-response', 'prompt catalog page must be an object', { status: 502 })
  }
  const row = /** @type {Record<string, unknown>} */ (payload)
  if (!Array.isArray(row.items)) {
    throw new OmnimuxError('omnimux-invalid-response', 'prompt catalog page is missing items', { status: 502 })
  }
  const items = []
  for (const rawItem of row.items) {
    if (!rawItem || typeof rawItem !== 'object' || Array.isArray(rawItem)) continue
    const item = /** @type {Record<string, unknown>} */ (rawItem)
    const mediaType = typeof item.mediaType === 'string' ? item.mediaType.trim().toLowerCase() : ''
    const prompt = typeof item.prompt === 'string' ? item.prompt.trim() : ''
    const demoUrl = typeof item.demoUrl === 'string' ? item.demoUrl.trim() : ''
    const modelKey = typeof item.modelKey === 'string' ? item.modelKey.trim().toLowerCase() : fallbackZone
    if (!prompt || demoUrl || !MEDIA_TYPES.has(mediaType)) continue
    if (modelKey.startsWith('claude-')) continue
    const previewImageUrl = sanitizePublicMediaUrl(item.previewImageUrl, siteBaseUrl)
    const posterUrl = sanitizePublicMediaUrl(item.posterUrl, siteBaseUrl)
    const previewVideoUrl = sanitizePublicMediaUrl(item.previewVideoUrl, siteBaseUrl)
    const sourceUrl = sanitizePublicMediaUrl(item.sourceUrl, siteBaseUrl)
    const coverUrl = posterUrl || previewImageUrl
    if (!coverUrl) continue
    items.push({
      id: typeof item.id === 'string' && item.id.trim() ? item.id.trim() : `${fallbackZone}:${fallbackPage}:${items.length}`,
      modelKey,
      modelLabel: typeof item.modelLabel === 'string' && item.modelLabel.trim() ? item.modelLabel.trim() : modelKey,
      mediaType,
      title: typeof item.title === 'string' ? item.title.trim() : '',
      titleEn: typeof item.titleEn === 'string' ? item.titleEn.trim() : '',
      description: typeof item.description === 'string' ? item.description.trim() : '',
      descriptionEn: typeof item.descriptionEn === 'string' ? item.descriptionEn.trim() : '',
      prompt,
      category: typeof item.category === 'string' ? item.category.trim() : '',
      styles: Array.isArray(item.styles) ? item.styles.filter((v) => typeof v === 'string' && v.trim()) : [],
      tags: Array.isArray(item.tags) ? item.tags.filter((v) => typeof v === 'string' && v.trim()) : [],
      previewImageUrl: previewImageUrl || coverUrl,
      posterUrl: posterUrl || coverUrl,
      previewVideoUrl,
      aspectRatio: typeof item.aspectRatio === 'string' ? item.aspectRatio.trim() : '',
      sourceUrl,
      publishedAt: typeof item.publishedAt === 'string' ? item.publishedAt.trim() : '',
      viewCount: Number.isFinite(Number(item.viewCount)) ? Number(item.viewCount) : 0,
    })
  }
  const total = Number(row.total)
  const pageSize = Number(row.pageSize)
  const totalPages = Number(row.totalPages)
  return {
    zone: typeof row.zone === 'string' && row.zone.trim() ? row.zone.trim().toLowerCase() : fallbackZone,
    page: Number.isFinite(Number(row.page)) && Number(row.page) >= 1 ? Math.floor(Number(row.page)) : fallbackPage,
    pageSize: Number.isFinite(pageSize) && pageSize >= 1 ? Math.floor(pageSize) : items.length,
    total: Number.isFinite(total) && total >= 0 ? Math.floor(total) : items.length,
    totalPages: Number.isFinite(totalPages) && totalPages >= 1 ? Math.floor(totalPages) : 1,
    items,
  }
}

/**
 * Create a cached, deduplicated read-only service over `/inspiration-catalog/`.
 * Cold failures throw so callers surface recoverable errors instead of empty 200s.
 * @param {{
 *   siteBaseUrl?: string,
 *   fetcher?: typeof fetch,
 *   now?: () => number,
 *   ttlMs?: number,
 *   timeoutMs?: number,
 *   maxBytes?: number,
 *   maxPageEntries?: number,
 * }} [deps]
 */
export function createPromptCatalogService(deps = {}) {
  const siteBaseUrl = resolveSiteBaseUrl(deps.siteBaseUrl || DEFAULT_SITE)
  const now = typeof deps.now === 'function' ? deps.now : () => Date.now()
  const ttlMs = Math.max(0, Number(deps.ttlMs ?? DEFAULT_TTL_MS))
  const maxPageEntries = Math.max(1, Number(deps.maxPageEntries) || DEFAULT_MAX_PAGE_ENTRIES)

  /** @type {{ data: object, at: number } | null} */
  let manifestEntry = null
  /** @type {Promise<object> | null} */
  let manifestInflight = null

  /** @type {Map<string, { data: object, at: number }>} */
  const pageCache = new Map()
  /** @type {Map<string, Promise<object>>} */
  const pageInflight = new Map()

  function refreshManifest() {
    if (manifestInflight) return manifestInflight
    const url = `${siteBaseUrl}${CATALOG_BASE_PATH}/manifest.json`
    const task = fetchCatalogJson({
      url,
      siteBaseUrl,
      fetcher: deps.fetcher,
      timeoutMs: deps.timeoutMs,
      maxBytes: deps.maxBytes,
    })
      .then((raw) => {
        const data = normalizeManifest(raw)
        manifestEntry = { data, at: now() }
        return data
      })
      .finally(() => {
        if (manifestInflight === task) manifestInflight = null
      })
    manifestInflight = task
    return task
  }

  function touchPageCache(key, value) {
    if (pageCache.has(key)) pageCache.delete(key)
    pageCache.set(key, { data: value, at: now() })
    while (pageCache.size > maxPageEntries) {
      const oldestKey = pageCache.keys().next().value
      if (oldestKey === undefined) break
      pageCache.delete(oldestKey)
    }
  }

  function refreshPage(zoneId, page, padded) {
    const key = `${zoneId}:${padded}`
    const existing = pageInflight.get(key)
    if (existing) return existing
    const url = `${siteBaseUrl}${CATALOG_BASE_PATH}/${encodeURIComponent(zoneId)}/page-${padded}.json`
    const task = fetchCatalogJson({
      url,
      siteBaseUrl,
      fetcher: deps.fetcher,
      timeoutMs: deps.timeoutMs,
      maxBytes: deps.maxBytes,
    })
      .then((raw) => {
        const data = normalizePage(raw, zoneId, page, siteBaseUrl)
        touchPageCache(key, data)
        return data
      })
      .finally(() => {
        if (pageInflight.get(key) === task) pageInflight.delete(key)
      })
    pageInflight.set(key, task)
    return task
  }

  return {
    async getManifest() {
      if (manifestEntry) {
        const stale = now() - manifestEntry.at > ttlMs
        if (stale) {
          void refreshManifest().catch((err) => {
            console.debug?.('[omnimux] prompt-catalog manifest SWR refresh failed:', err?.message || err)
          })
        }
        return manifestEntry.data
      }
      return refreshManifest()
    },
    async getZonePage(rawZone, rawPage) {
      const zoneId = validateZoneId(rawZone)
      const { page, padded } = validatePageNumber(rawPage)
      const key = `${zoneId}:${padded}`
      const cached = pageCache.get(key)
      if (cached) {
        pageCache.delete(key)
        pageCache.set(key, cached)
        if (now() - cached.at > ttlMs) {
          void refreshPage(zoneId, page, padded).catch((err) => {
            console.debug?.('[omnimux] prompt-catalog page SWR refresh failed:', zoneId, padded, err?.message || err)
          })
        }
        return cached.data
      }
      return refreshPage(zoneId, page, padded)
    },
  }
}
