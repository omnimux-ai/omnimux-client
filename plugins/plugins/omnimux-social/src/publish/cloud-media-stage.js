import { request as httpsRequest } from 'node:https'
import { isIP } from 'node:net'
import { createPinnedLookup, isPrivateHostname, normalizeHostname, REDIRECT_STATUSES, resolvePublicHost } from '../../lib/host-kit.js'
import { SocialError } from '../errors.js'
import { MAX_UPLOAD_BYTES, sniffSafeMedia } from './media-store.js'

const REVIEWED_CLOUD_MEDIA_PROXY_HOSTS = new Set([
  'omnimux.ai',
  'media.aftermark.ai',
  'media.aftermark.workers.dev',
])

export function isReviewedCloudMediaProxyHost(hostname) {
  if (typeof hostname !== 'string') return false
  const raw = hostname.toLowerCase()
  if (!raw || /[\s[\]%]/.test(raw) || raw.startsWith('.') || raw.includes('..') || /\.{2,}$/.test(raw)) return false
  const clean = normalizeHostname(raw)
  if (!clean || isIP(clean) !== 0 || isPrivateHostname(clean, { allowPublicIpv6Literal: true })) return false
  return REVIEWED_CLOUD_MEDIA_PROXY_HOSTS.has(clean) || clean.endsWith('.omnimux.ai')
}

const MAX_REDIRECTS = 5
const DEFAULT_DOWNLOAD_TIMEOUT_MS = 60_000
const DNS_LOOKUP_TIMEOUT_MS = 10_000
const MAX_CLOUD_ID_CHARS = 128

function mapResolveHostError(err) {
  if (err instanceof SocialError) return err
  const code = err && typeof err === 'object' ? String(err.code || '') : ''
  const message = err instanceof Error ? err.message : String(err || 'Invalid remote media URL')
  if (code === 'private-host' || code === 'non-public-ip') {
    return new SocialError('forbidden', message)
  }
  if (
    code === 'invalid-url'
    || code === 'disallowed-protocol'
    || code === 'credentials-not-allowed'
    || code === 'disallowed-port'
  ) {
    return new SocialError('media-invalid', message)
  }
  return new SocialError('team-error', message)
}

function mapAssetCatalogError(err) {
  if (err instanceof SocialError) return err
  const code = err && typeof err === 'object' ? String(err.code || '') : ''
  const message = err instanceof Error ? err.message : String(err || 'Failed to resolve cloud asset')
  if (code === 'catalog-not-found' || code === 'cloud-media-unavailable') {
    return new SocialError('not-found', message)
  }
  if (code === 'voice-preview-only') {
    return new SocialError('forbidden', message)
  }
  if (code === 'catalog-unavailable') {
    return new SocialError('runtime-unavailable', message)
  }
  return new SocialError('team-error', message)
}

function buildPinnedHttpsUrl(rawUrl) {
  let parsed
  try {
    parsed = new URL(String(rawUrl || '').trim())
  } catch {
    throw new SocialError('media-invalid', 'Invalid cloud media URL')
  }
  if (parsed.protocol !== 'https:') {
    throw new SocialError('media-invalid', 'Cloud media URL must use https:')
  }
  if (parsed.username || parsed.password) {
    throw new SocialError('media-invalid', 'Cloud media URL must not contain embedded credentials')
  }
  if (parsed.port && parsed.port !== '443') {
    throw new SocialError('media-invalid', 'Cloud media URL must use standard HTTPS port 443')
  }
  return parsed.href
}

async function resolveWithTimeout(resolveHostImpl, targetUrl, timeoutMs) {
  let timer = null
  try {
    return await Promise.race([
      Promise.resolve().then(() => resolveHostImpl(targetUrl, {
        enforceStandardPort: true,
        requireDotInHostname: true,
        allowSyntheticProxy: isReviewedCloudMediaProxyHost,
      })),
      new Promise((_, reject) => {
        timer = setTimeout(() => {
          reject(new SocialError('ipc-timeout', `DNS resolution timed out for ${targetUrl}`))
        }, Math.max(200, Math.min(DNS_LOOKUP_TIMEOUT_MS, timeoutMs)))
      }),
    ])
  } catch (err) {
    throw mapResolveHostError(err)
  } finally {
    if (timer) clearTimeout(timer)
  }
}

function fetchSingleHttpsPinned({ resolved, requestImpl, maxBytes, timeoutMs }) {
  return new Promise((resolve, reject) => {
    let settled = false
    let activeRes = null
    let req = null

    const finishErr = (err) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (activeRes && !activeRes.destroyed) activeRes.destroy()
      if (req && !req.destroyed) req.destroy()
      reject(err)
    }

    const timer = setTimeout(() => {
      finishErr(new SocialError('ipc-timeout', `Cloud media download timed out after ${timeoutMs}ms`))
    }, timeoutMs)

    try {
      const lookup = createPinnedLookup(resolved.addresses)
      const targetHref = typeof resolved.url === 'string' ? resolved.url : resolved.url.href
      req = requestImpl(
        targetHref,
        {
          method: 'GET',
          agent: false,
          lookup,
          ...(isIP(resolved.host) === 0 ? { servername: resolved.host } : {}),
          headers: {
            Accept: '*/*',
          },
        },
        (res) => {
          activeRes = res
          const status = Number(res.statusCode || 0)

          if (REDIRECT_STATUSES.has(status)) {
            const location = res.headers?.location
            res.resume()
            clearTimeout(timer)
            settled = true
            resolve({
              redirect: true,
              status,
              location: Array.isArray(location) ? location[0] : String(location || ''),
            })
            return
          }

          if (status < 200 || status >= 300) {
            res.resume()
            finishErr(new SocialError('team-error', `Cloud media origin returned HTTP ${status}`, { status: 502, upstreamStatus: status }))
            return
          }

          const rawLength = res.headers?.['content-length']
          if (rawLength !== undefined) {
            const declaredStr = String(Array.isArray(rawLength) ? rawLength[0] : rawLength).trim()
            if (/^\d+$/.test(declaredStr)) {
              const declared = Number(declaredStr)
              if (Number.isFinite(declared) && declared > maxBytes) {
                finishErr(new SocialError('payload-too-large', `Cloud media exceeds ${maxBytes} bytes limit`))
                return
              }
            }
          }

          const chunks = []
          let totalBytes = 0
          res.on('data', (chunk) => {
            if (settled) return
            const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
            totalBytes += buf.length
            if (totalBytes > maxBytes) {
              finishErr(new SocialError('payload-too-large', `Cloud media stream exceeds ${maxBytes} bytes limit`))
              return
            }
            chunks.push(buf)
          })
          res.on('end', () => {
            if (settled) return
            settled = true
            clearTimeout(timer)
            resolve({
              redirect: false,
              status,
              bytes: Buffer.concat(chunks),
              contentType: String(res.headers?.['content-type'] || ''),
            })
          })
          res.on('error', (err) => {
            finishErr(new SocialError('team-error', err instanceof Error ? err.message : 'Cloud media stream failed', { status: 502 }))
          })
        },
      )

      req.on('error', (err) => {
        finishErr(mapResolveHostError(err))
      })
      req.end()
    } catch (err) {
      finishErr(mapResolveHostError(err))
    }
  })
}

/**
 * Download remote public media bytes via strict HTTPS, socket-level DNS IP pinning,
 * hop-by-hop manual redirect validation (stripping auth/cookie headers), and bounded stream accumulation.
 *
 * @param {string} rawUrl
 * @param {{
 *   resolveHostImpl?: typeof resolvePublicHost,
 *   requestImpl?: typeof httpsRequest,
 *   maxBytes?: number,
 *   timeoutMs?: number,
 *   maxRedirects?: number,
 * }} [opts]
 * @returns {Promise<{ bytes: Buffer, finalUrl: string, contentType: string }>}
 */
export async function downloadPublicMediaBytes(rawUrl, opts = {}) {
  const resolveHostImpl = opts.resolveHostImpl ?? resolvePublicHost
  const requestImpl = opts.requestImpl ?? httpsRequest
  const maxBytes = Number.isFinite(opts.maxBytes) && opts.maxBytes > 0 ? opts.maxBytes : MAX_UPLOAD_BYTES
  const timeoutMs = Number.isFinite(opts.timeoutMs) && opts.timeoutMs > 0 ? opts.timeoutMs : DEFAULT_DOWNLOAD_TIMEOUT_MS
  const maxRedirects = Number.isFinite(opts.maxRedirects) && opts.maxRedirects >= 0 ? opts.maxRedirects : MAX_REDIRECTS

  let currentUrl = buildPinnedHttpsUrl(rawUrl)
  const startedAt = Date.now()

  for (let hop = 0; hop <= maxRedirects; hop += 1) {
    const remainingMs = timeoutMs - (Date.now() - startedAt)
    if (remainingMs <= 0) {
      throw new SocialError('ipc-timeout', `Cloud media download timed out after ${timeoutMs}ms`)
    }
    const resolved = await resolveWithTimeout(resolveHostImpl, currentUrl, remainingMs)
    if (!resolved?.url || !Array.isArray(resolved.addresses) || resolved.addresses.length === 0) {
      throw new SocialError('forbidden', 'Cloud media host did not resolve to any valid public address')
    }

    const remainingAfterDns = timeoutMs - (Date.now() - startedAt)
    if (remainingAfterDns <= 0) {
      throw new SocialError('ipc-timeout', `Cloud media download timed out after ${timeoutMs}ms`)
    }

    const res = await fetchSingleHttpsPinned({
      resolved,
      requestImpl,
      maxBytes,
      timeoutMs: remainingAfterDns,
    })

    if (!res.redirect) {
      return {
        bytes: res.bytes,
        finalUrl: resolved.url.href,
        contentType: res.contentType,
      }
    }

    if (hop >= maxRedirects) {
      throw new SocialError('team-error', `Cloud media exceeded maximum ${maxRedirects} redirects`, { status: 502 })
    }
    if (!res.location) {
      throw new SocialError('team-error', 'Cloud media redirect response missing Location header', { status: 502 })
    }
    let nextHref
    try {
      nextHref = new URL(res.location, resolved.url.href).href
    } catch {
      throw new SocialError('media-invalid', 'Cloud media redirect target is not a valid URL')
    }
    currentUrl = buildPinnedHttpsUrl(nextHref)
  }

  throw new SocialError('team-error', 'Cloud media redirect loop aborted', { status: 502 })
}

function buildCloudFileName(resolved, finalUrl) {
  const safeName = String(resolved?.name || resolved?.id || 'cloud-media')
    .replace(/[\0\r\n/\\:]+/g, '_')
    .trim()
    .slice(0, 80) || 'cloud-media'
  let ext = typeof resolved?.ext === 'string' ? resolved.ext.trim().toLowerCase() : ''
  if (!ext || ext === '.bin') {
    try {
      const pathPart = new URL(finalUrl).pathname
      const dot = pathPart.lastIndexOf('.')
      if (dot > 0 && pathPart.length - dot <= 6) {
        ext = pathPart.slice(dot).toLowerCase()
      }
    } catch {
      ext = ''
    }
  }
  if (!ext || ext === '.bin' || safeName.toLowerCase().endsWith(ext)) {
    return safeName
  }
  return `${safeName}${ext}`
}

/**
 * Create a Host-side stager that resolves curated cloud asset IDs read-only via `omnimux-assets`
 * (`assetLibrary.resolveCloudMedia`), downloads safely with DNS pinning, and writes directly to
 * `omnimux-social`'s content-addressed `mediaStore` without mutating the user's local asset library.
 *
 * @param {{
 *   mediaStore: { stageMediaBytes: (input: { bytes: Buffer, fileName?: string }) => Promise<object> },
 *   getAssetLibraryService?: () => { resolveCloudMedia?: (id: string, which?: string) => unknown } | null,
 *   resolveHostImpl?: typeof resolvePublicHost,
 *   requestImpl?: typeof httpsRequest,
 *   maxBytes?: number,
 *   timeoutMs?: number,
 * }} opts
 */
export function createCloudMediaStager(opts) {
  const {
    mediaStore,
    getAssetLibraryService,
    resolveHostImpl,
    requestImpl,
    maxBytes = MAX_UPLOAD_BYTES,
    timeoutMs = DEFAULT_DOWNLOAD_TIMEOUT_MS,
  } = opts

  async function stageCloudMedia({ cloudAssetId, kind, revision, variant } = {}) {
    const id = typeof cloudAssetId === 'string' ? cloudAssetId.trim() : ''
    if (!id || id.length > MAX_CLOUD_ID_CHARS) {
      throw new SocialError('invalid-input', 'Valid cloudAssetId is required')
    }

    const safeKey = /^[a-z0-9][a-z0-9_-]{0,63}$/
    if ((revision !== undefined && (typeof revision !== 'string' || !safeKey.test(revision)))
      || (variant !== undefined && variant !== '' && (!revision || typeof variant !== 'string' || !safeKey.test(variant)))) {
      throw new SocialError('invalid-input', 'Invalid catalog revision or variant')
    }
    const expectedKind = kind === 'video' || kind === 'image' ? kind : ''
    if (kind !== undefined && kind !== null && kind !== '' && !expectedKind) {
      throw new SocialError('media-invalid', 'Unsupported media kind for cloud staging; expected video or image')
    }

    const service = typeof getAssetLibraryService === 'function' ? getAssetLibraryService() : getAssetLibraryService
    if (!service || typeof service.resolveCloudMedia !== 'function') {
      throw new SocialError('runtime-unavailable', 'Cloud asset catalog service is not available')
    }

    let resolved
    try {
      resolved = revision
        ? await service.resolveCloudMedia(id, 'media', variant || '', revision)
        : await service.resolveCloudMedia(id, 'media')
    } catch (err) {
      throw mapAssetCatalogError(err)
    }
    if (!resolved || typeof resolved.url !== 'string' || !resolved.url.trim()) {
      throw new SocialError('not-found', 'Cloud asset media URL is unavailable')
    }

    const declaredType = typeof resolved.mediaType === 'string' ? resolved.mediaType.trim().toLowerCase() : ''
    if (expectedKind && declaredType && declaredType !== expectedKind) {
      throw new SocialError('media-invalid', `Cloud asset "${id}" is "${declaredType}", expected "${expectedKind}"`)
    }

    const downloaded = await downloadPublicMediaBytes(resolved.url, {
      resolveHostImpl,
      requestImpl,
      maxBytes,
      timeoutMs,
    })

    const sniffed = sniffSafeMedia(downloaded.bytes)
    if (!sniffed) {
      throw new SocialError('media-unsupported', 'Unsupported or unsafe cloud media file format')
    }
    if (expectedKind && sniffed.kind !== expectedKind) {
      throw new SocialError('media-invalid', `Staged cloud asset "${id}" sniffed as "${sniffed.kind}", expected "${expectedKind}"`)
    }

    const fileName = buildCloudFileName(resolved, downloaded.finalUrl)
    const staged = await mediaStore.stageMediaBytes({
      bytes: downloaded.bytes,
      fileName,
    })

    if (expectedKind && staged.kind !== expectedKind) {
      throw new SocialError('media-invalid', `Staged cloud asset "${id}" sniffed as "${staged.kind}", expected "${expectedKind}"`)
    }

    return {
      ...staged,
      cloudAssetId: resolved.id || id,
    }
  }

  return {
    stageCloudMedia,
  }
}
