import { request } from 'node:https'
import { isIP } from 'node:net'
import { readFile, lstat } from 'node:fs/promises'
import { Readable } from 'node:stream'
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path'
import { atomicWriteFile, createPinnedLookup, isPrivateHostname, normalizeHostname, resolvePublicHost } from '../lib/host-kit.js'
import { AssetsError } from './mappings.js'

const REVIEWED_PUBLIC_ASSET_PROXY_HOSTS = new Set([
  'omnimux.ai',
  'media.aftermark.ai',
  'media.aftermark.workers.dev',
  'lf3-static.bytednsdoc.com',
])

export function isReviewedPublicAssetHost(hostname) {
  if (typeof hostname !== 'string') return false
  const raw = hostname.toLowerCase()
  if (!raw || /[\s[\]%]/.test(raw) || raw.startsWith('.') || raw.includes('..') || /\.{2,}$/.test(raw)) return false
  const clean = normalizeHostname(raw)
  if (!clean || isIP(clean) !== 0 || isPrivateHostname(clean, { allowPublicIpv6Literal: true })) return false
  return REVIEWED_PUBLIC_ASSET_PROXY_HOSTS.has(clean) || clean.endsWith('.omnimux.ai')
}

const MAX_BYTES = 64 * 1024 * 1024
const REFRESH_MS = 2 * 60_000
const VERSION = /^[0-9a-f]{64}$/
const KEY = /^[a-z0-9][a-z0-9_-]{0,63}$/
const LOCAL_TEMPLATE = /^\/api\/reference-templates\/[a-z0-9][a-z0-9_-]*\/asset(?:\/[a-z0-9][a-z0-9_-]*)?$/
const MEDIA_TYPES = new Set(['image', 'video', 'audio', 'other'])
const PAGE_SIZE = 24

function catalogURL(raw, origin) {
  if (typeof raw !== 'string' || !raw || raw.includes('\\')) return ''
  const url = URL.parse(raw, LOCAL_TEMPLATE.test(raw) ? origin : undefined)
  if (url?.protocol === 'https:' && !url.username && !url.password && !url.port && !url.search && !url.hash && !isPrivateHostname(url.hostname)) {
    return url.href
  }
  return ''
}

export async function checkCatalogFilePath(file, trustedRoot) {
  const root = resolve(trustedRoot || dirname(file))
  const sub = relative(root, resolve(file))
  if (!sub || sub === '..' || sub.startsWith('..' + sep) || isAbsolute(sub)) throw new Error('invalid asset cache path')
  const parts = sub.split(sep)
  let current = root
  for (const [index, part] of parts.entries()) {
    current = resolve(current, part)
    const stat = await lstat(current).catch((error) => {
      if (error.code === 'ENOENT') return null
      throw error
    })
    if (!stat) break
    if (index === parts.length - 1 ? !stat.isFile() : !stat.isDirectory()) {
      throw new Error('unsafe asset cache path')
    }
  }
}

export function resolveCatalogHost(url, signal, options = {}) {
  signal?.throwIfAborted()
  let abort
  const lookupOpt = typeof options.lookup === 'function' ? { lookup: options.lookup } : {}
  const pending = resolvePublicHost(url.href, {
    enforceStandardPort: true,
    requireDotInHostname: true,
    allowSyntheticProxy: isReviewedPublicAssetHost,
    ...lookupOpt,
  })
  if (!signal) return pending
  return Promise.race([
    pending,
    new Promise((_resolve, reject) => {
      abort = () => reject(signal.reason)
      signal.addEventListener('abort', abort, { once: true })
    }),
  ]).finally(() => signal.removeEventListener('abort', abort))
}

async function fetchPublicAsset(input, options = {}) {
  const parsed = new URL(input)
  if (parsed.protocol !== 'https:') throw new Error('public asset requests require HTTPS')
  const { url, host, addresses } = await resolveCatalogHost(parsed, options.signal, { lookup: options.lookup })
  return new Promise((resolveResponse, reject) => {
    const req = request(url, {
      method: options.method ?? 'GET',
      headers: { ...options.headers, 'Accept-Encoding': 'identity' },
      signal: options.signal,
      agent: false,
      lookup: createPinnedLookup(addresses),
      ...(isIP(host) === 0 ? { servername: host } : {}),
    }, (incoming) => {
      try {
        const status = incoming.statusCode
        if (status === 304 || status === 204 || status === 205 || (status >= 300 && status < 400)) {
          // Metadata requests never follow redirects. The caller may verify
          // a media redirect explicitly before starting another request.
          incoming.resume()
          resolveResponse(new Response(null, { status, headers: incoming.headers }))
          return
        }
        resolveResponse(new Response(Readable.toWeb(incoming), { status, headers: incoming.headers }))
      } catch (error) {
        incoming.destroy()
        reject(error)
      }
    })
    req.on('error', reject)
    req.end(options.body)
  })
}

export async function fetchPublishedMedia(input, options, fetchImpl = fetchPublicAsset) {
  let url = catalogURL(input)
  for (let redirects = 0; url && redirects <= 5; redirects += 1) {
    const response = await fetchImpl(url, { ...options, redirect: 'manual' })
    if (![301, 302, 303, 307, 308].includes(response.status)) return response
    await response.body?.cancel()
    const location = response.headers.get('location')
    url = location ? catalogURL(new URL(location, url).href) : ''
  }
  throw new Error('invalid public asset redirect')
}

function projectSnapshot(data, origin, bundledManifest) {
  if (!VERSION.test(data?.version ?? '') || !Array.isArray(data?.items) ||
      !Array.isArray(data.categories) || !Array.isArray(data.collections)) {
    throw new Error('invalid or unmanaged public asset snapshot')
  }
  const scopes = new Map([['all', []]])
  const metadata = new Map()
  for (const category of data.categories) {
    if (!KEY.test(category?.id ?? '') || scopes.has(category.id) ||
        typeof category.zh !== 'string' || typeof category.en !== 'string') {
      throw new Error('invalid asset category')
    }
    scopes.set(category.id, [])
    const children = category.sub_categories ?? []
    if (!Array.isArray(children)) throw new Error('invalid asset subcategories')
    for (const child of children) {
      const scope = category.id + '/' + child?.id
      if (!KEY.test(child?.id ?? '') || scopes.has(scope) ||
          typeof child.zh !== 'string' || typeof child.en !== 'string') {
        throw new Error('invalid asset subcategory')
      }
      scopes.set(scope, [])
    }
    metadata.set(category.id, category)
  }

  const aliases = new Map()
  const index = new Map()
  for (const item of data.items) {
    if (!KEY.test(item?.id ?? '') || !KEY.test(item?.revision ?? '') || index.has(item.id) ||
        !item.surfaces?.includes?.('desktop') || !Array.isArray(item.surfaces) ||
        !Array.isArray(item.usages) || !Array.isArray(item.variants) || !MEDIA_TYPES.has(item.media_type) ||
        !metadata.has(item.category)) {
      throw new Error('invalid asset snapshot item')
    }
    const loc = (value) => {
      if (!value) return ''
      const url = catalogURL(value, origin)
      if (!url) throw new Error('invalid asset locator')
      return url
    }
    const variants = item.variants.map((v) => {
      if (!KEY.test(v?.key ?? '') || !v.url) throw new Error('invalid asset variant')
      return { ...v, url: loc(v.url) }
    })
    if (variants.length && !variants.some((v) => v.key === item.default_variant)) {
      throw new Error('missing asset default variant')
    }
    const defaults = variants.find((v) => v.key === item.default_variant)
    const meta = { ...item.meta }
    for (const field of ['source_cover_url', 'source_media_url']) {
      if (meta[field]) meta[field] = loc(meta[field])
    }
    const shelves = item.sub_categories?.length ? item.sub_categories : [item.sub_category].filter(Boolean)
    if (!Array.isArray(shelves) || shelves.some((id) => !scopes.has(item.category + '/' + id))) {
      throw new Error('invalid asset scope')
    }
    const row = {
      id: item.id, revision: item.revision, category: item.category,
      sub_category: item.sub_category ?? '', sub_categories: shelves,
      name: item.title_zh || item.title || item.title_key || item.id,
      description: item.description || '',
      tags: Array.isArray(item.tags) ? item.tags : [],
      media_type: item.media_type, media_url: loc(item.media_url) || defaults?.url || '',
      cover_url: loc(item.cover_url), thumb_url: loc(item.thumb_url),
      usages: item.usages, variants,
      ...(item.default_variant !== undefined ? { default_variant: item.default_variant } : {}),
      ...(item.aliases !== undefined ? { aliases: item.aliases } : {}),
      meta,
    }
    index.set(row.id, row)
    if (item.aliases != null && !Array.isArray(item.aliases)) throw new Error('invalid asset aliases')
    for (const alias of item.aliases ?? []) {
      if (!KEY.test(alias) || aliases.has(alias)) throw new Error('duplicate or invalid asset alias')
      aliases.set(alias, row.id)
    }
    scopes.get('all').push(row)
    scopes.get(row.category).push(row)
    for (const shelf of new Set(shelves)) scopes.get(row.category + '/' + shelf).push(row)
  }
  for (const alias of aliases.keys()) {
    if (index.has(alias)) throw new Error('invalid asset alias overlap')
  }

  const counts = (scope) => {
    const total = scopes.get(scope).length
    return { total, pages: Math.ceil(total / PAGE_SIZE) }
  }
  const dimensions = bundledManifest?.categories?.find((item) => item.id === 'character')?.dimensions ?? []
  const characters = scopes.get('character') ?? []
  const categories = data.categories.map((category) => ({
    id: category.id, zh: category.zh, en: category.en, ...counts(category.id),
    sub_categories: (category.sub_categories ?? []).map((sub) => ({
      id: sub.id, zh: sub.zh, en: sub.en, ...counts(category.id + '/' + sub.id),
    })),
    ...(category.id === 'character' && dimensions.length ? {
      dimensions: dimensions.map(({ id, zh, en, options: canonicalOptions = [] }) => {
        const byValue = new Map()
        for (const row of characters) {
          const value = row.meta?.dims?.[id]
          if (typeof value === 'string' && value) byValue.set(value, (byValue.get(value) ?? 0) + 1)
        }
        const order = new Map(canonicalOptions.map((option, index) => [option?.value, index]))
        const options = [...byValue]
          .map(([value, total]) => ({ value, total }))
          .sort((a, b) => (order.get(a.value) ?? Number.MAX_SAFE_INTEGER) - (order.get(b.value) ?? Number.MAX_SAFE_INTEGER))
        return {
          id, zh, en, total: characters.length,
          options,
        }
      }),
    } : {}),
  }))
  const manifest = {
    version: data.version, pageSize: PAGE_SIZE, totalAssets: index.size,
    source: 'gateway', categories, collections: data.collections,
  }
  return { manifest, scopes, index, aliases }
}

export async function readPublishedBody(response, maxBytes, options = {}) {
  const { signal, onProgress } = options
  const tooLarge = () => new AssetsError('file-too-large', `public asset response exceeds ${maxBytes} bytes`)
  const declared = Number(response.headers.get('content-length'))
  const total = Number.isFinite(declared) && declared > 0 ? declared : 0
  if (declared > maxBytes) {
    await response.body?.cancel()
    throw tooLarge()
  }
  if (!response.body) throw new Error('empty public asset response')
  const reader = response.body.getReader()
  const chunks = []
  let bytes = 0
  try {
    for (;;) {
      signal?.throwIfAborted()
      const { done, value } = await reader.read()
      if (done) break
      bytes += value.byteLength
      if (bytes > maxBytes) {
        await reader.cancel()
        throw tooLarge()
      }
      chunks.push(value)
      if (typeof onProgress === 'function') {
        onProgress({ loaded: bytes, total })
      }
    }
    return Buffer.concat(chunks, bytes)
  } catch (error) {
    if (signal?.aborted || error?.name === 'AbortError') {
      await reader.cancel().catch(() => {})
    }
    throw error
  } finally {
    reader.releaseLock()
  }
}

/**
 * Conditional background refresh. One cache file stores its source, ETag, and
 * complete validated snapshot, so partial downloads can't mix with cached rows.
 */
export function createGatewayCatalog({ gateway, cacheFile, getBundledManifest, trustedRoot, warn, fetchImpl = fetchPublicAsset }) {
  const endpoint = URL.parse(gateway)
  if (endpoint?.protocol !== 'https:' || endpoint.port || endpoint.username || endpoint.password || isPrivateHostname(endpoint.hostname)) return null

  const origin = endpoint.origin
  let current = null
  let etag = ''
  let pending
  let stopped = false
  let lastWarning = ''

  async function loadCache() {
    try {
      await checkCatalogFilePath(cacheFile, trustedRoot)
      const info = await lstat(cacheFile)
      if (!info.isFile() || info.size > MAX_BYTES) return
      const cached = JSON.parse(await readFile(cacheFile, 'utf8'))
      if (cached?.origin !== origin) return
      const snapshot = projectSnapshot(cached.data, origin, await getBundledManifest())
      if (stopped) return
      current = snapshot
      etag = typeof cached.etag === 'string' ? cached.etag : ''
    } catch (error) {
      // A missing cache is expected on first launch. An unreadable cache falls back as well.
      if (error?.code !== 'ENOENT' && !stopped) report('invalid-cache')
    }
  }

  function report(reason, status) {
    const key = reason + ':' + (status ?? '')
    if (lastWarning === key) return
    lastWarning = key
    warn?.('Public asset catalog refresh failed', {
      reason, ...(status ? { status } : {}), usingCachedSnapshot: current !== null,
    })
  }

  async function refreshNow() {
    const response = await fetchImpl(new URL('/api/assets/v1/snapshot?surface=desktop', origin), {
      headers: etag ? { 'If-None-Match': etag } : {},
      redirect: 'error',
      signal: AbortSignal.timeout(25_000),
    })
    if (response.status === 304 && current) {
      lastWarning = ''
      return
    }
    if (!response.ok) {
      await response.body?.cancel()
      report('http-status', response.status)
      return
    }
    let payload, snapshot
    try {
      payload = JSON.parse((await readPublishedBody(response, MAX_BYTES)).toString('utf8'))
      if (payload?.success !== true) throw new Error('invalid response')
      if (!VERSION.test(payload.data?.version ?? '')) {
        report('unmanaged-snapshot')
        return
      }
      snapshot = projectSnapshot(payload.data, origin, await getBundledManifest())
    } catch {
      report('invalid-snapshot')
      return
    }
    if (stopped) return
    const nextETag = response.headers.get('etag') ?? ''
    try {
      await checkCatalogFilePath(cacheFile, trustedRoot)
      await atomicWriteFile(cacheFile, JSON.stringify({ origin, etag: nextETag, data: payload.data }), {
        mode: 0o600, dirMode: 0o700,
      })
    } catch {
      report('cache-write')
      return
    }
    if (stopped) return
    current = snapshot
    etag = nextETag
    lastWarning = ''
  }

  const ready = loadCache()
  function refresh() {
    if (stopped) return Promise.resolve()
    if (!pending) {
      pending = ready.then(refreshNow).catch(() => { if (!stopped) report('network') }).finally(() => { pending = undefined })
    }
    return pending
  }

  async function readStylePrompt(id, revision, variant) {
    if (!KEY.test(id) || !KEY.test(revision) || (variant && !KEY.test(variant))) {
      throw new AssetsError('catalog-purpose-denied', 'invalid style reference')
    }
    try {
      const response = await fetchImpl(new URL(`/api/assets/v1/items/${id}?surface=desktop`, origin), {
        method: 'GET',
        headers: { 'Cache-Control': 'no-cache' },
        signal: AbortSignal.timeout(10_000),
      })
      if (!response.ok) {
        await response.body?.cancel()
        if (response.status === 403 || response.status === 404 || response.status === 410) {
          throw new AssetsError('catalog-purpose-denied', 'style is unavailable')
        }
        throw new Error('style lookup failed')
      }
      const payload = JSON.parse((await readPublishedBody(response, MAX_BYTES)).toString('utf8'))
      const item = payload?.data?.item
      if (payload?.success !== true || item?.id !== id || item?.category !== 'style' ||
          !Array.isArray(item.usages) || !item.surfaces?.includes('desktop')) {
        throw new AssetsError('catalog-purpose-denied', 'style is unavailable')
      }
      if (item.revision !== revision || (item.default_variant ?? '') !== variant) {
        throw new AssetsError('catalog-version-conflict', 'style has changed; select it again')
      }
      const text = typeof item.meta?.prompt_text === 'string' ? item.meta.prompt_text.trim() : ''
      const existingTextStyle = item.origin === 'legacy-desktop' && item.media_type !== 'image' && text &&
        item.usages.includes('preview')
      if (!existingTextStyle && !item.usages.includes('style')) {
        throw new AssetsError('catalog-purpose-denied', 'style is unavailable')
      }
      return text || String(item.description || item.title_zh || item.title || item.title_key || '').trim()
    } catch (error) {
      if (error instanceof AssetsError) throw error
      throw new AssetsError('catalog-unavailable', 'public style authorization could not be verified')
    }
  }

  async function resolve(row, purpose, variant = row.default_variant, revision = row.revision) {
    if (!KEY.test(row.id) || !KEY.test(revision) || (variant && !KEY.test(variant))) {
      throw new AssetsError('catalog-purpose-denied', 'invalid catalog reference')
    }
    if (row.revision === revision && !row.usages.includes(purpose)) throw new AssetsError('catalog-purpose-denied', 'asset is unavailable for this purpose')
    try {
      const response = await fetchImpl(new URL('/api/assets/v1/resolve', origin), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ surface: 'desktop', items: [{
          asset_id: row.id, revision, variant, usage: purpose,
        }] }),
        redirect: 'error',
        signal: AbortSignal.timeout(10_000),
      })
      if (!response.ok) {
        await response.body?.cancel()
        if (response.status === 403 || response.status === 404 || response.status === 410 || response.status === 422) {
          void refresh()
          throw new AssetsError('catalog-purpose-denied', 'asset is unavailable for this purpose')
        }
        throw new Error('asset resolve request failed')
      }
      const payload = JSON.parse((await readPublishedBody(response, MAX_BYTES)).toString('utf8'))
      const result = payload?.data?.items?.[0]
      if (payload?.success !== true || !KEY.test(result?.asset_id ?? '') || result?.revision !== revision ||
          (row.revision === revision && result.asset_id !== row.id) ||
          (variant && result?.variant !== variant) || !Object.hasOwn(result, 'url')) {
        throw new Error('invalid asset resolve response')
      }
      if (result.url === '' && purpose === 'save' && row.media_type === 'other') return ''
      const url = catalogURL(result.url, origin)
      if (!url) throw new Error('invalid asset resolve locator')
      return url
    } catch (error) {
      if (error instanceof AssetsError) throw error
      throw new AssetsError('catalog-unavailable', 'public asset authorization could not be verified')
    }
  }

  return {
    current: () => current,
    ready,
    refresh,
    readStylePrompt,
    resolve,
    start() {
      void refresh()
      const timer = setInterval(refresh, REFRESH_MS)
      timer.unref?.()
      return () => { stopped = true; clearInterval(timer) }
    },
  }
}
