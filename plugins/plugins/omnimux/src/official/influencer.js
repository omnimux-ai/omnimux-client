import { lstatSync, realpathSync } from 'node:fs'
import { open as openFile, readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, parse as parseFsPath, relative, resolve, sep } from 'node:path'
import { REDIRECT_STATUSES, resolveDshHome } from '../../lib/host-kit.js'
import { OmnimuxError } from '../errors/omnimux-error.js'
import { readBoundedBody } from '../media/read-bounded-body.js'
import { fetchPublicRemoteMedia } from '../media/source-loader.js'

const INFLUENCER_API_ROOT = '/api/influencer/v1'
const INFLUENCER_PUBLIC_API_ROOT = '/api/influencer'
const DEFAULT_MAX_UPLOAD_BYTES = 100 * 1024 * 1024
const DEFAULT_MAX_DOWNLOAD_BYTES = 250 * 1024 * 1024
const MAX_SAME_ORIGIN_REDIRECTS = 5

const FORBIDDEN_PATH_SEGMENTS = new Set([
  '.ssh',
  '.aws',
  '.gnupg',
  '.kube',
  '.docker',
  '.npmrc',
  '.netrc',
  '.git-credentials',
])

const FORBIDDEN_SYSTEM_ROOTS = [
  '/etc',
  '/private/etc',
  '/proc',
  '/sys',
  '/dev',
]

// Matches managed media allowlists in omnimux-influencer/src/media-security.js
// and omnimux-browser/src/upload-security.ts so every resolved handle can upload.
const ALLOWED_MANAGED_MEDIA_SUBPATHS = Object.freeze([
  ['omnimux', 'assets', 'data', 'files'],
  ['omnimux', 'assets', 'artifacts'],
  ['omnimux', 'inspirations', 'media'],
  ['omnimux', 'products', 'media'],
  ['omnimux', 'clip', 'exports'],
  ['omnimux', 'clip', 'snapshots'],
  ['omnimux', 'workflow', 'media'],
  ['omnimux', 'influencer', 'cache'],
  ['omnimux', 'influencer', 'uploads'],
  ['omnimux', 'influencer', 'outputs'],
  ['omnimux', 'tiktok-selection', 'assets'],
  ['omnimux', 'social', 'media', 'objects'],
  ['omnimux', 'social', 'media', 'evidence'],
  ['omnimux', 'generations'],
])

function isLoopbackUrl(parsed) {
  return parsed.protocol === 'http:'
    && (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost' || parsed.hostname === '[::1]')
}

function normalizeSiteOrigin(rawUrl) {
  const cleaned = String(rawUrl || 'https://omnimux.ai').trim().replace(/\/+$/, '')
  const parsed = new URL(cleaned)
  if (parsed.username || parsed.password) {
    throw new OmnimuxError('invalid-input', 'siteBaseUrl must not contain credentials', { status: 400 })
  }
  if (parsed.protocol !== 'https:' && !isLoopbackUrl(parsed)) {
    throw new OmnimuxError('invalid-input', 'siteBaseUrl must use HTTPS', { status: 400 })
  }
  return parsed.origin
}

/**
 * Inspect leading magic bytes for safe raster image or video formats.
 * Rejects SVG, HTML, scripts, and unrecognized payloads.
 * @param {Buffer | Uint8Array} buf
 * @returns {{ ext: string, mime: string, kind: 'image' | 'video' } | null}
 */
export function sniffUploadMediaFormat(buf) {
  if (!Buffer.isBuffer(buf) && !(buf instanceof Uint8Array)) return null
  const bytes = Buffer.isBuffer(buf) ? buf : Buffer.from(buf)
  if (bytes.length < 4) return null
  const headText = bytes.subarray(0, 64).toString('utf8').trimStart().slice(0, 24).toLowerCase()
  if (
    headText.startsWith('<svg')
    || headText.startsWith('<!doctype')
    || headText.startsWith('<html')
    || headText.startsWith('<?xml')
    || headText.startsWith('-----begin')
  ) {
    return null
  }
  if (
    bytes.length >= 8
    && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47
    && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a
  ) {
    return { ext: '.png', mime: 'image/png', kind: 'image' }
  }
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return { ext: '.jpg', mime: 'image/jpeg', kind: 'image' }
  }
  if (bytes[0] === 0x42 && bytes[1] === 0x4d) {
    return { ext: '.bmp', mime: 'image/bmp', kind: 'image' }
  }
  if (
    (bytes[0] === 0x49 && bytes[1] === 0x49 && bytes[2] === 0x2a && bytes[3] === 0x00)
    || (bytes[0] === 0x4d && bytes[1] === 0x4d && bytes[2] === 0x00 && bytes[3] === 0x2a)
  ) {
    return { ext: '.tif', mime: 'image/tiff', kind: 'image' }
  }
  if (bytes.length >= 6) {
    const hdr6 = bytes.subarray(0, 6).toString('ascii')
    if (hdr6 === 'GIF87a' || hdr6 === 'GIF89a') {
      return { ext: '.gif', mime: 'image/gif', kind: 'image' }
    }
  }
  if (bytes.length >= 12) {
    const riff = bytes.subarray(0, 4).toString('ascii')
    const webp = bytes.subarray(8, 12).toString('ascii')
    if (riff === 'RIFF' && webp === 'WEBP') {
      return { ext: '.webp', mime: 'image/webp', kind: 'image' }
    }
    if (bytes.subarray(4, 8).toString('ascii') === 'ftyp') {
      const majorBrand = bytes.subarray(8, 12).toString('ascii').toLowerCase()
      const compatLimit = Math.min(bytes.length, 64)
      const brands = [majorBrand]
      for (let off = 16; off + 4 <= compatLimit; off += 4) {
        brands.push(bytes.subarray(off, off + 4).toString('ascii').toLowerCase())
      }
      if (brands.some((b) => b === 'avif' || b === 'avis')) {
        return { ext: '.avif', mime: 'image/avif', kind: 'image' }
      }
      if (brands.some((b) => b === 'heic' || b === 'heix' || b === 'hevc' || b === 'hevx')) {
        return { ext: '.heic', mime: 'image/heic', kind: 'image' }
      }
      if (brands.some((b) => b === 'heif' || b === 'mif1' || b === 'msf1')) {
        return { ext: '.heif', mime: 'image/heif', kind: 'image' }
      }
      if (majorBrand === 'qt  ') {
        return { ext: '.mov', mime: 'video/quicktime', kind: 'video' }
      }
      return { ext: '.mp4', mime: 'video/mp4', kind: 'video' }
    }
  }
  if (bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3) {
    return { ext: '.webm', mime: 'video/webm', kind: 'video' }
  }
  return null
}

function isUnderDir(candidatePath, baseDir) {
  const rel = relative(baseDir.toLowerCase(), candidatePath.toLowerCase())
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}

function assertNotForbiddenSensitivePath(targetPath) {
  const normalized = targetPath.replace(/\\/g, '/')
  const parts = normalized.split('/').filter(Boolean).map((p) => p.toLowerCase())
  for (const part of parts) {
    if (FORBIDDEN_PATH_SEGMENTS.has(part)) {
      throw new OmnimuxError('forbidden-path', 'Upload path targets a protected directory', { status: 403 })
    }
  }
  const baseLower = basename(normalized).toLowerCase()
  if (
    baseLower === '.env'
    || baseLower.startsWith('.env.')
    || baseLower.endsWith('.pem')
    || baseLower.endsWith('.key')
    || baseLower.endsWith('.p12')
    || /^id_(?:rsa|ed25519|ecdsa|dsa)(?:\.pub)?$/i.test(baseLower)
  ) {
    throw new OmnimuxError('forbidden-path', 'Upload path targets a protected credential file', { status: 403 })
  }
  const lowerAbs = normalized.toLowerCase()
  for (const root of FORBIDDEN_SYSTEM_ROOTS) {
    if (lowerAbs === root || lowerAbs.startsWith(`${root}/`)) {
      throw new OmnimuxError('forbidden-path', 'Upload path targets a protected system directory', { status: 403 })
    }
  }
  if (/^[a-z]:\/windows(?:\/|$)/i.test(lowerAbs)) {
    throw new OmnimuxError('forbidden-path', 'Upload path targets a protected system directory', { status: 403 })
  }
  try {
    const rawDshHome = resolveDshHome()
    const dshHomes = new Set([resolve(rawDshHome)])
    const userHome = homedir()
    if (userHome) {
      dshHomes.add(resolve(userHome, '.dsh'))
      dshHomes.add(resolve(userHome, '.omnimux'))
    }
    for (const candidate of [...dshHomes]) {
      try {
        dshHomes.add(realpathSync(candidate))
      } catch (err) {
        if (err?.code !== 'ENOENT') {
          console.debug('[omnimux] dshHome realpath failed:', err?.code ?? 'unknown')
        }
      }
    }
    if (process.platform === 'darwin') {
      for (const h of [...dshHomes]) {
        if (h.startsWith('/private/var/') || h.startsWith('/private/tmp/')) dshHomes.add(h.slice('/private'.length))
        else if (h.startsWith('/var/') || h.startsWith('/tmp/')) dshHomes.add(`/private${h}`)
      }
    }
    const matchingHome = [...dshHomes].find((h) => isUnderDir(targetPath, h))
    if (matchingHome) {
      const allowedMediaRoots = ALLOWED_MANAGED_MEDIA_SUBPATHS.map((segments) => resolve(matchingHome, ...segments))
      if (!allowedMediaRoots.some((root) => isUnderDir(targetPath, root))) {
        throw new OmnimuxError('forbidden-path', 'Upload path inside DSH home must reside in managed media storage', { status: 403 })
      }
    } else if (parts.some((p) => p === '.dsh' || p.startsWith('.omnimux'))) {
      throw new OmnimuxError('forbidden-path', 'Upload path inside DSH home must reside in managed media storage', { status: 403 })
    }
  } catch (err) {
    if (err instanceof OmnimuxError) throw err
    console.warn('[omnimux] DSH home verification failed:', err?.code ?? err?.message ?? 'unknown')
    throw new OmnimuxError('forbidden-path', 'Unable to verify managed media root policy', { status: 403 })
  }
}

function assertNoSymlinkAncestors(absPath) {
  let targetStat
  try {
    targetStat = lstatSync(absPath)
  } catch (err) {
    if (err?.code === 'ENOENT') {
      throw new OmnimuxError('not-found', 'Local file does not exist', { status: 404 })
    }
    throw new OmnimuxError('invalid-input', `Unable to inspect local file: ${err?.message || 'error'}`, { status: 400 })
  }
  if (targetStat.isSymbolicLink()) {
    throw new OmnimuxError('forbidden-path', 'Symbolic links are not permitted for upload', { status: 403 })
  }
  if (!targetStat.isFile()) {
    throw new OmnimuxError('invalid-input', 'upload target must be a regular file', { status: 400 })
  }

  const parsedRoot = parseFsPath(absPath).root
  let cursor = absPath
  for (;;) {
    const st = lstatSync(cursor)
    if (st.isSymbolicLink()) {
      // Allow canonical OS root aliases like /tmp -> /private/tmp or /var -> /private/var on macOS
      // only when cursor is an immediate top-level system alias, while rejecting user-dir symlinks.
      const parentDir = dirname(cursor)
      const isMacRootAlias = process.platform === 'darwin'
        && parentDir === '/'
        && (cursor === '/tmp' || cursor === '/var' || cursor === '/etc')
      if (!isMacRootAlias) {
        throw new OmnimuxError('forbidden-path', 'Symbolic link ancestors are not permitted for upload', { status: 403 })
      }
    }
    if (cursor === parsedRoot || dirname(cursor) === cursor) break
    cursor = dirname(cursor)
  }
}

async function validateLocalUploadFile(filePath, opts = {}) {
  const raw = typeof filePath === 'string' ? filePath.trim() : ''
  if (!raw || raw.includes('\0') || !isAbsolute(raw)) {
    throw new OmnimuxError('invalid-input', 'filePath must be an absolute path', { status: 400 })
  }
  const segments = raw.split(/[\\/]+/)
  if (segments.includes('..')) {
    throw new OmnimuxError('invalid-input', 'filePath must not contain path traversal segments', { status: 400 })
  }
  const absPath = resolve(raw)
  assertNotForbiddenSensitivePath(absPath)
  assertNoSymlinkAncestors(absPath)
  const physicalPath = realpathSync(absPath)
  assertNotForbiddenSensitivePath(physicalPath)

  const st = lstatSync(physicalPath)
  if (!st.isFile()) {
    throw new OmnimuxError('invalid-input', 'upload target must be a regular file', { status: 400 })
  }
  const maxBytes = typeof opts.maxBytes === 'number' && opts.maxBytes > 0 ? opts.maxBytes : DEFAULT_MAX_UPLOAD_BYTES
  if (st.size <= 0 || st.size > maxBytes) {
    throw new OmnimuxError('payload-too-large', `file size exceeds limit (${maxBytes} bytes)`, { status: 413 })
  }

  const head = Buffer.alloc(64)
  const fh = await openFile(physicalPath, 'r')
  let bytesRead = 0
  try {
    const res = await fh.read(head, 0, head.length, 0)
    bytesRead = res.bytesRead
  } finally {
    await fh.close()
  }
  const sniffed = sniffUploadMediaFormat(head.subarray(0, bytesRead))
  if (!sniffed) {
    throw new OmnimuxError('unsupported-media-type', 'Unsupported media file signature', { status: 415 })
  }
  if (opts.uploadPath === 'videos' && sniffed.kind !== 'video') {
    throw new OmnimuxError('unsupported-media-type', 'Expected a valid video file signature', { status: 415 })
  }
  if (opts.uploadPath === 'photos' && sniffed.kind !== 'image') {
    throw new OmnimuxError('unsupported-media-type', 'Expected a valid image file signature', { status: 415 })
  }
  return { physicalPath, fileName: basename(physicalPath), mimeType: sniffed.mime, ext: sniffed.ext, kind: sniffed.kind, size: st.size }
}

function unwrapGatewayEnvelope(json, fallbackMessage = 'OmniMux influencer request failed') {
  if (json && typeof json === 'object' && 'success' in json) {
    if (json.success === true) return json.data
    const message = typeof json.message === 'string' && json.message
      ? json.message
      : typeof json.error === 'string' && json.error
        ? json.error
        : fallbackMessage
    throw new OmnimuxError('omnimux-request-failed', message, { status: 502 })
  }
  return json
}

function buildQuery(query) {
  if (!query || typeof query !== 'object') return ''
  const params = new URLSearchParams()
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === null || value === '') continue
    if (Array.isArray(value)) {
      for (const item of value) {
        if (item !== undefined && item !== null && item !== '') {
          params.append(key, String(item))
        }
      }
      continue
    }
    params.set(key, String(value))
  }
  const encoded = params.toString()
  return encoded ? `?${encoded}` : ''
}

function parseFilenameFromDisposition(disposition) {
  if (!disposition || typeof disposition !== 'string') return ''
  const extMatch = /filename\*\s*=\s*([^']*)'[^']*'([^;]+)/iu.exec(disposition)
  if (extMatch && /^utf-8$/iu.test(extMatch[1].trim())) {
    try {
      return basename(decodeURIComponent(extMatch[2].trim()))
    } catch {
      return ''
    }
  }
  const plainMatch = /(?:^|;)\s*filename\s*=\s*(?:"((?:[^"\\]|\\.)*)"|([^;]+))/iu.exec(disposition)
  if (plainMatch) {
    const raw = (plainMatch[1] ? plainMatch[1].replace(/\\(["\\])/gu, '$1') : plainMatch[2]).trim()
    return basename(raw)
  }
  return ''
}

function assertSafeId(value, label = 'taskId') {
  const text = typeof value === 'string' ? value.trim() : ''
  if (!text || text.length > 128 || !/^[A-Za-z0-9._:-]+$/u.test(text)) {
    throw new OmnimuxError('invalid-input', `invalid ${label}`, { status: 400 })
  }
  return text
}

async function readBoundedResponseBuffer(response, maxBytes, signal) {
  const declared = Number(response.headers?.get?.('content-length') || 0)
  if (Number.isFinite(declared) && declared > maxBytes) {
    await response.body?.cancel?.().catch(() => {})
    throw new OmnimuxError('payload-too-large', `artifact exceeds maximum size (${maxBytes} bytes)`, { status: 413 })
  }
  try {
    if (response.body?.getReader) {
      const bytes = await readBoundedBody(response, maxBytes, {
        signal,
        message: `artifact exceeds maximum size (${maxBytes} bytes)`,
      })
      return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    }
    if (typeof response.arrayBuffer === 'function') {
      const buf = Buffer.from(await response.arrayBuffer())
      if (buf.byteLength > maxBytes) {
        throw new OmnimuxError('payload-too-large', `artifact exceeds maximum size (${maxBytes} bytes)`, { status: 413 })
      }
      return buf
    }
  } catch (err) {
    if (err instanceof OmnimuxError) throw err
    if (String(err?.message || '').includes('exceeds')) {
      throw new OmnimuxError('payload-too-large', err.message, { status: 413, cause: err })
    }
    throw new OmnimuxError('omnimux-request-failed', err?.message || 'failed to read artifact response', { status: 502, cause: err })
  }
  throw new OmnimuxError('omnimux-request-failed', 'artifact response has no readable body', { status: 502 })
}

/**
 * Official Hub service seam wrapping gateway `/api/influencer/v1/*`, hardened
 * local file upload, SSRF/DNS-pinned artifact download (stripping PAT headers on
 * any cross-origin redirect or third-party host), and desktop embed SSO tickets.
 *
 * @param {{
 *   client: { withPat: Function, withPatRaw: Function },
 *   siteBaseUrl?: string,
 *   fetcher?: typeof fetch,
 *   lookup?: Function,
 *   requestImpl?: Function,
 * }} deps
 */
export function createInfluencerApi({ client, siteBaseUrl = 'https://omnimux.ai', fetcher, lookup, requestImpl }) {
  const siteOrigin = normalizeSiteOrigin(siteBaseUrl)

  async function requestJson(method, suffix, opts = {}, root = INFLUENCER_API_ROOT) {
    const { body, signal, query } = opts
    const path = `${root}${suffix}${buildQuery(query)}`
    const json = await client.withPat(path, {
      method,
      ...(body !== undefined ? { body } : {}),
      ...(signal ? { signal } : {}),
    })
    return unwrapGatewayEnvelope(json)
  }

  async function downloadPublicHttps(targetUrl, maxBytes, signal) {
    const parsed = new URL(targetUrl)
    if (parsed.protocol !== 'https:') {
      throw new OmnimuxError('ssrf-blocked', 'Third-party artifact URL must use HTTPS', { status: 400 })
    }
    if (parsed.port && parsed.port !== '443') {
      throw new OmnimuxError('ssrf-blocked', 'Third-party artifact URL must use standard HTTPS port 443', { status: 400 })
    }
    try {
      const res = await fetchPublicRemoteMedia(parsed.href, {
        maxBytes,
        label: 'artifact',
        fetcher,
        lookup,
        requestImpl,
        signal,
        errorCode: 'ssrf-blocked',
        overflowMessage: `artifact exceeds maximum size (${maxBytes} bytes)`,
        formatHttpError: (status) => `artifact download failed (HTTP ${status})`,
        resolveHeaders: (hopUrl) => {
          if (hopUrl.protocol !== 'https:') {
            throw new OmnimuxError('ssrf-blocked', 'Third-party artifact URL must use HTTPS', { status: 400 })
          }
          if (hopUrl.port && hopUrl.port !== '443') {
            throw new OmnimuxError('ssrf-blocked', 'Third-party artifact URL must use standard HTTPS port 443', { status: 400 })
          }
          return {}
        },
      })
      const fileName = parseFilenameFromDisposition(res.headers?.get?.('content-disposition'))
        || basename(new URL(res.url).pathname)
        || ''
      return {
        buffer: res.data,
        contentType: res.contentType || '',
        fileName,
      }
    } catch (err) {
      if (err instanceof OmnimuxError) {
        if (String(err.message || '').includes('exceeds')) {
          throw new OmnimuxError('payload-too-large', err.message, { status: 413, cause: err })
        }
        if (err.code === 'omnimux-invalid-request') {
          throw new OmnimuxError('ssrf-blocked', err.message, { status: 400, cause: err })
        }
        throw err
      }
      throw new OmnimuxError('ssrf-blocked', err?.message || 'Artifact download blocked', { status: 400, cause: err })
    }
  }

  return {
    getSiteBaseUrl() {
      return siteOrigin
    },

    getOptions(opts = {}) {
      return requestJson('GET', '/options', opts)
    },

    getTaxonomy(query = {}, opts = {}) {
      return requestJson('GET', '/taxonomy', { ...opts, query }, INFLUENCER_PUBLIC_API_ROOT)
    },

    listPresets(query = {}, opts = {}) {
      return requestJson('GET', '/presets', { ...opts, query }, INFLUENCER_PUBLIC_API_ROOT)
    },

    getStyles(query = {}, opts = {}) {
      return requestJson('GET', '/styles', { ...opts, query }, INFLUENCER_PUBLIC_API_ROOT)
    },

    getExplore(query = {}, opts = {}) {
      return requestJson('GET', '/explore', { ...opts, query }, INFLUENCER_PUBLIC_API_ROOT)
    },

    listCharacters(query = {}, opts = {}) {
      return requestJson('GET', '/characters', { ...opts, query })
    },

    getCharacter(taskId, opts = {}) {
      const safeId = assertSafeId(taskId, 'characterTaskId')
      return requestJson('GET', `/characters/${encodeURIComponent(safeId)}`, opts)
    },

    listTasks(query = {}, opts = {}) {
      return requestJson('GET', '/tasks', { ...opts, query })
    },

    getTask(taskId, opts = {}) {
      const safeId = assertSafeId(taskId, 'taskId')
      return requestJson('GET', `/tasks/${encodeURIComponent(safeId)}`, opts)
    },

    getTaskArtifacts(taskId, opts = {}) {
      const safeId = assertSafeId(taskId, 'taskId')
      return requestJson('GET', `/tasks/${encodeURIComponent(safeId)}/artifacts`, opts)
    },

    getRequest(requestId, opts = {}) {
      const safeId = assertSafeId(requestId, 'requestId')
      return requestJson('GET', `/requests/${encodeURIComponent(safeId)}`, opts)
    },

    createCharacter(body, opts = {}) {
      return requestJson('POST', '/characters', { ...opts, body })
    },

    createMultiView(taskId, body = {}, opts = {}) {
      const safeId = assertSafeId(taskId, 'parentTaskId')
      return requestJson('POST', `/characters/${encodeURIComponent(safeId)}/multiview`, { ...opts, body })
    },

    createStyling(body, opts = {}) {
      return requestJson('POST', '/styling', { ...opts, body })
    },

    createVideo(body, opts = {}) {
      return requestJson('POST', '/videos', { ...opts, body })
    },

    inspectVideo(body, opts = {}) {
      return requestJson('POST', '/videos/inspect', { ...opts, body })
    },

    createUpscale(body, opts = {}) {
      return requestJson('POST', '/upscales', { ...opts, body })
    },

    analyzeRecreate(body, opts = {}) {
      return requestJson('POST', '/recreations/analyze', { ...opts, body })
    },

    getRecreateAnalysis(taskId, opts = {}) {
      const safeId = assertSafeId(taskId, 'taskId')
      return requestJson('GET', `/recreations/${encodeURIComponent(safeId)}`, opts)
    },

    async mintDesktopEmbedTicket(opts = {}) {
      const json = await client.withPat('/api/user/auth/desktop-embed/ticket', {
        method: 'POST',
        body: {},
        ...(opts.signal ? { signal: opts.signal } : {}),
      })
      return unwrapGatewayEnvelope(json, 'failed to mint desktop embed ticket')
    },

    async uploadLocalFile(filePath, opts = {}) {
      const checked = await validateLocalUploadFile(filePath, opts)
      const uploadPath = opts.uploadPath === 'videos' ? 'videos' : 'photos'
      const bytes = await readFile(checked.physicalPath)
      const formData = new FormData()
      formData.append('file', new Blob([bytes], { type: checked.mimeType }), checked.fileName)
      formData.append('upload_path', uploadPath)
      formData.append('file_name', checked.fileName)

      const json = await client.withPat('/api/v1/files/upload/stream', {
        method: 'POST',
        body: formData,
        ...(opts.signal ? { signal: opts.signal } : {}),
      })
      const data = unwrapGatewayEnvelope(json, 'file upload failed')
      const fileUrl = data?.file_url
      if (typeof fileUrl !== 'string' || !fileUrl) {
        throw new OmnimuxError('omnimux-invalid-response', 'file upload returned no file_url', { status: 502 })
      }
      const parsed = new URL(fileUrl)
      if (parsed.username || parsed.password || (parsed.protocol !== 'https:' && parsed.origin !== siteOrigin)) {
        throw new OmnimuxError('omnimux-invalid-response', 'file upload returned unsafe file_url', { status: 502 })
      }
      return data
    },

    async downloadArtifact(urlOrPath, opts = {}) {
      const raw = typeof urlOrPath === 'string' ? urlOrPath.trim() : ''
      if (!raw) throw new OmnimuxError('invalid-input', 'artifact urlOrPath is required', { status: 400 })
      const maxBytes = typeof opts.maxBytes === 'number' && opts.maxBytes > 0 ? opts.maxBytes : DEFAULT_MAX_DOWNLOAD_BYTES

      let currentUrl
      if (raw.startsWith('/') && !raw.startsWith('//')) {
        currentUrl = new URL(raw, siteOrigin)
      } else {
        try {
          currentUrl = new URL(raw)
        } catch {
          throw new OmnimuxError('invalid-input', 'invalid artifact URL', { status: 400 })
        }
      }

      if (currentUrl.username || currentUrl.password) {
        throw new OmnimuxError('ssrf-blocked', 'artifact URL must not contain credentials', { status: 400 })
      }

      if (currentUrl.origin !== siteOrigin) {
        return await downloadPublicHttps(currentUrl.href, maxBytes, opts.signal)
      }

      // Same-origin download sends PAT headers with manual redirect handling so any
      // cross-origin redirect strips Authorization/New-Api-User and enters public SSRF checks.
      let hopUrl = currentUrl
      for (let hop = 0; hop <= MAX_SAME_ORIGIN_REDIRECTS; hop += 1) {
        if (hopUrl.origin !== siteOrigin) {
          return await downloadPublicHttps(hopUrl.href, maxBytes, opts.signal)
        }
        const response = await client.withPatRaw(`${hopUrl.pathname}${hopUrl.search}`, {
          method: 'GET',
          ...(opts.signal ? { signal: opts.signal } : {}),
        })
        if (REDIRECT_STATUSES.has(response.status)) {
          await response.body?.cancel?.().catch(() => {})
          const location = response.headers?.get?.('location')
          if (!location) {
            throw new OmnimuxError('omnimux-request-failed', 'redirect response missing location', { status: 502 })
          }
          if (hop >= MAX_SAME_ORIGIN_REDIRECTS) {
            throw new OmnimuxError('ssrf-blocked', 'artifact download exceeded redirect limit', { status: 400 })
          }
          try {
            hopUrl = new URL(location, hopUrl)
          } catch {
            throw new OmnimuxError('ssrf-blocked', 'invalid redirect target', { status: 400 })
          }
          if (hopUrl.username || hopUrl.password) {
            throw new OmnimuxError('ssrf-blocked', 'redirect URL must not contain credentials', { status: 400 })
          }
          continue
        }
        if (!response.ok) {
          await response.body?.cancel?.().catch(() => {})
          throw new OmnimuxError('omnimux-request-failed', `artifact download failed (HTTP ${response.status})`, {
            status: response.status,
          })
        }
        const buffer = await readBoundedResponseBuffer(response, maxBytes, opts.signal)
        const contentType = String(response.headers?.get?.('content-type') || '').split(';')[0].trim().toLowerCase()
        const fileName = parseFilenameFromDisposition(response.headers?.get?.('content-disposition'))
          || basename(hopUrl.pathname || '')
          || ''
        return { buffer, contentType, fileName }
      }
      throw new OmnimuxError('ssrf-blocked', 'artifact download exceeded redirect limit', { status: 400 })
    },
  }
}
