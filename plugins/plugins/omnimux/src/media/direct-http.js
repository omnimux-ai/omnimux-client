import fs from 'node:fs'
import fsp from 'node:fs/promises'
import crypto from 'node:crypto'
import path from 'node:path'
import { hubHomeDir } from '../host/paths.js'
import { readJsonBody, requestRejection, sendJson } from '../http/server.js'
import { resolveExecutionPlan } from './execution-plan.js'
import { detectImageMagic } from './source-loader.js'
import { assertCapabilityEnabled } from '../gate/guard.js'
import {
  getMediaTaskRecord,
  findMediaTaskByUpstreamId,
  findMediaTaskByRequestKey,
  isAmbiguousMediaTask,
  recordMediaCollectionFailure,
  updateMediaTaskRecord,
  canRecoverMediaTask,
} from './task-store.js'
import { appendMediaTaskLog } from './task-log.js'

export const DIRECT_MEDIA_GENERATE_ROUTE = '/omnimux/api/media/generate'
export const DIRECT_MEDIA_REFERENCES_ROUTE = '/omnimux/api/media/references'
export const DIRECT_MEDIA_FILE_ROUTE = '/omnimux/api/media/file'

const DIRECT_LEGACY_ORIGIN_PATHNAMES = new Set([
  DIRECT_MEDIA_FILE_ROUTE,
  '/omnimux-viewer/asset',
  '/omnimux-workflow/api/local-file',
  '/api/local-file',
])
const DIRECT_LEGACY_ORIGIN_RE = /^(?:dsh-app:\/\/app|https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?)(?=\/)/i
const DIRECT_CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/u

/**
 * Strip legacy desktop (`dsh-app://app`) or loopback origins only for the
 * known direct-media relative routes, preserving all other URLs unchanged.
 * @param {unknown} raw
 */
export function normalizeDirectReferenceUrl(raw) {
  if (typeof raw !== 'string') return raw
  const value = raw.trim()
  if (!value || !DIRECT_LEGACY_ORIGIN_RE.test(value)) return raw
  try {
    const parsed = new URL(value)
    if (parsed.username || parsed.password) return raw
    const isDesktopApp = parsed.protocol === 'dsh-app:' && parsed.hostname.toLowerCase() === 'app' && !parsed.port
    const isLoopback = (parsed.protocol === 'http:' || parsed.protocol === 'https:')
      && ['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname.toLowerCase())
    if ((isDesktopApp || isLoopback) && DIRECT_LEGACY_ORIGIN_PATHNAMES.has(parsed.pathname)) {
      return `${parsed.pathname}${parsed.search}`
    }
  } catch (err) {
    console.debug?.('[direct-http] normalizeDirectReferenceUrl skipped malformed URL:', err?.message || err)
  }
  return raw
}

/**
 * Normalize legacy desktop/loopback prefixes on reference entries at the HTTP ingress boundary.
 * @param {unknown} references
 */
export function normalizeDirectReferences(references) {
  if (!Array.isArray(references)) return references
  return references.map((row) => {
    if (!row || typeof row !== 'object') return row
    const hasPathOrUrl = typeof row.pathOrUrl === 'string'
    const hasUrl = typeof row.url === 'string'
    if (!hasPathOrUrl && !hasUrl) return row
    const nextPathOrUrl = hasPathOrUrl ? normalizeDirectReferenceUrl(row.pathOrUrl) : row.pathOrUrl
    const nextUrl = hasUrl ? normalizeDirectReferenceUrl(row.url) : row.url
    if (nextPathOrUrl === row.pathOrUrl && nextUrl === row.url) return row
    return {
      ...row,
      ...(hasPathOrUrl ? { pathOrUrl: nextPathOrUrl } : {}),
      ...(hasUrl ? { url: nextUrl } : {}),
    }
  })
}

/**
 * Scope a Hub `mediaResolver` strictly to `hub-generation` managed references
 * (`/omnimux/api/media/file?...`) so unverified HTTP direct-media requests cannot
 * resolve other plugin scopes or virtual references.
 * @param {object | (() => object | undefined)} mediaResolverOrGetter
 */
export function createScopedDirectMediaResolver(mediaResolverOrGetter) {
  return {
    async resolveReference(rawRef, _auth = {}, signal) {
      if (typeof rawRef !== 'string') {
        return { ok: false, reason: 'invalid-ref', message: 'direct media reference is invalid' }
      }
      const trimmed = rawRef.trim()
      if (!trimmed || DIRECT_CONTROL_CHAR_RE.test(trimmed)) {
        return { ok: false, reason: 'invalid-ref', message: 'direct media reference is invalid' }
      }
      if (!trimmed.startsWith(`${DIRECT_MEDIA_FILE_ROUTE}?`)) {
        return {
          ok: false,
          reason: 'path-denied',
          message: 'direct media route only accepts hub-generation managed media references',
        }
      }
      const resolver = typeof mediaResolverOrGetter === 'function'
        ? mediaResolverOrGetter()
        : mediaResolverOrGetter
      if (!resolver || typeof resolver.resolveReference !== 'function') {
        return {
          ok: false,
          reason: 'needs-provider',
          message: 'hub-generation mediaResolver is unavailable',
        }
      }
      // Never forward unverified HTTP sessionId into the resolver.
      const res = await resolver.resolveReference(trimmed, {}, signal)
      if (!res?.ok) {
        return res ?? {
          ok: false,
          reason: 'path-denied',
          message: 'direct media reference could not be resolved',
        }
      }
      if (res.scope !== 'hub-generation' || typeof res.path !== 'string' || !res.path) {
        return {
          ok: false,
          reason: 'path-denied',
          message: 'direct media route only accepts hub-generation managed media references',
        }
      }
      return res
    },
  }
}

const MAX_REFERENCE_IMAGE_BYTES = 15 * 1024 * 1024
const MAX_REFERENCE_BODY_BYTES = 24 * 1024 * 1024

const REFERENCE_MIME_TO_EXT = Object.freeze({
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/bmp': 'bmp',
  'image/heic': 'heic',
  'image/heif': 'heif',
  'image/avif': 'avif',
  'image/tiff': 'tiff',
})

const DIRECT_MEDIA_CONTENT_TYPES = Object.freeze({
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.bmp': 'image/bmp',
  '.heic': 'image/heic',
  '.heif': 'image/heif',
  '.avif': 'image/avif',
  '.tif': 'image/tiff',
  '.tiff': 'image/tiff',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
})

const DIRECT_MEDIA_FILE_SECURITY_HEADERS = Object.freeze({
  'X-Content-Type-Options': 'nosniff',
  'Content-Security-Policy': "sandbox; default-src 'none'",
  'Cross-Origin-Resource-Policy': 'same-origin',
})

/**
 * Durable managed root directory for direct-media outputs and persisted reference images.
 * @param {string} [customHome]
 * @returns {string}
 */
export function defaultDirectMediaOutputDir(customHome) {
  return path.join(customHome || hubHomeDir(), 'omnimux', 'generations')
}

/**
 * Build a relative stream URL for a file residing inside the managed direct-media root.
 * Returns `null` when the file does not exist or lies outside the managed root.
 * @param {string | undefined} filePath
 * @param {string | undefined} baseDir
 * @returns {string | null}
 */
export function buildDirectMediaFileUrl(filePath, baseDir) {
  if (typeof filePath !== 'string' || !filePath.trim()) return null
  const rootInput = path.resolve(baseDir || defaultDirectMediaOutputDir())
  try {
    if (!fs.existsSync(rootInput) || !fs.existsSync(filePath)) return null
    const canonicalRoot = fs.realpathSync(rootInput)
    const canonicalFile = fs.realpathSync(filePath)
    const rel = path.relative(canonicalRoot, canonicalFile)
    if (!rel || rel === '.' || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
      return null
    }
    const posixRel = rel.split(path.sep).join('/')
    return `${DIRECT_MEDIA_FILE_ROUTE}?name=${encodeURIComponent(posixRel)}`
  } catch (err) {
    console.debug?.('[direct-http] buildDirectMediaFileUrl skipped:', err?.message || err)
    return null
  }
}

/**
 * Async variant of `buildDirectMediaFileUrl` using `fs/promises`.
 * @param {string | undefined} filePath
 * @param {string | undefined} baseDir
 * @returns {Promise<string | null>}
 */
export async function buildDirectMediaFileUrlAsync(filePath, baseDir) {
  if (typeof filePath !== 'string' || !filePath.trim()) return null
  const rootInput = path.resolve(baseDir || defaultDirectMediaOutputDir())
  try {
    const canonicalRoot = await fsp.realpath(rootInput)
    const canonicalFile = await fsp.realpath(filePath)
    const rel = path.relative(canonicalRoot, canonicalFile)
    if (!rel || rel === '.' || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
      return null
    }
    const posixRel = rel.split(path.sep).join('/')
    return `${DIRECT_MEDIA_FILE_ROUTE}?name=${encodeURIComponent(posixRel)}`
  } catch (err) {
    if (err?.code !== 'ENOENT') {
      console.debug?.('[direct-http] buildDirectMediaFileUrlAsync skipped:', err?.message || err)
    }
    return null
  }
}

/**
 * Resolve a managed direct-media relative path strictly inside the canonical output root,
 * rejecting traversal segments, symlinks along any ancestor/leaf, and non-regular files.
 * @param {unknown} rawName
 * @param {string | undefined} baseDir
 * @returns {{ ok: true, filePath: string, rel: string } | { ok: false, error: 'invalid-name' | 'not-found' | 'forbidden' }}
 */
export function resolveManagedDirectMediaFile(rawName, baseDir) {
  if (typeof rawName !== 'string') return { ok: false, error: 'invalid-name' }
  const cleaned = rawName.trim()
  if (
    !cleaned
    || cleaned.includes('\0')
    || cleaned.includes('\\')
    || cleaned.startsWith('/')
    || /^[a-zA-Z]:/.test(cleaned)
    || path.isAbsolute(cleaned)
  ) {
    return { ok: false, error: 'invalid-name' }
  }
  const segments = cleaned.split('/')
  if (segments.some((seg) => !seg || seg === '.' || seg === '..')) {
    return { ok: false, error: 'invalid-name' }
  }
  const rootInput = path.resolve(baseDir || defaultDirectMediaOutputDir())
  if (!fs.existsSync(rootInput)) return { ok: false, error: 'not-found' }
  let canonicalRoot
  try {
    canonicalRoot = fs.realpathSync(rootInput)
  } catch (err) {
    console.debug?.('[direct-http] canonicalRoot realpath failed:', err?.message || err)
    return { ok: false, error: 'not-found' }
  }
  const candidate = path.resolve(canonicalRoot, ...segments)
  const lexicalRel = path.relative(canonicalRoot, candidate)
  if (!lexicalRel || lexicalRel === '.' || lexicalRel === '..' || lexicalRel.startsWith(`..${path.sep}`) || path.isAbsolute(lexicalRel)) {
    return { ok: false, error: 'invalid-name' }
  }
  let cursor = canonicalRoot
  for (const segment of lexicalRel.split(path.sep)) {
    cursor = path.join(cursor, segment)
    let stat
    try {
      stat = fs.lstatSync(cursor)
    } catch (err) {
      if (err?.code === 'ENOENT') return { ok: false, error: 'not-found' }
      return { ok: false, error: 'forbidden' }
    }
    if (stat.isSymbolicLink()) return { ok: false, error: 'forbidden' }
  }
  let leafStat
  let realFile
  try {
    leafStat = fs.lstatSync(candidate)
    if (leafStat.isSymbolicLink()) return { ok: false, error: 'forbidden' }
    if (!leafStat.isFile()) return { ok: false, error: 'invalid-name' }
    realFile = fs.realpathSync(candidate)
  } catch (err) {
    if (err?.code === 'ENOENT') return { ok: false, error: 'not-found' }
    return { ok: false, error: 'forbidden' }
  }
  const realRel = path.relative(canonicalRoot, realFile)
  if (!realRel || realRel === '.' || realRel === '..' || realRel.startsWith(`..${path.sep}`) || path.isAbsolute(realRel)) {
    return { ok: false, error: 'forbidden' }
  }
  return { ok: true, filePath: realFile, rel: realRel.split(path.sep).join('/') }
}

/**
 * Async variant of `resolveManagedDirectMediaFile` using `fs/promises` to avoid
 * blocking the Host main thread on HTTP requests and async upload resolution.
 * @param {unknown} rawName
 * @param {string | undefined} baseDir
 * @returns {Promise<{ ok: true, filePath: string, rel: string } | { ok: false, error: 'invalid-name' | 'not-found' | 'forbidden' }>}
 */
export async function resolveManagedDirectMediaFileAsync(rawName, baseDir) {
  if (typeof rawName !== 'string') return { ok: false, error: 'invalid-name' }
  const cleaned = rawName.trim()
  if (
    !cleaned
    || cleaned.includes('\0')
    || cleaned.includes('\\')
    || cleaned.startsWith('/')
    || /^[a-zA-Z]:/.test(cleaned)
    || path.isAbsolute(cleaned)
  ) {
    return { ok: false, error: 'invalid-name' }
  }
  const segments = cleaned.split('/')
  if (segments.some((seg) => !seg || seg === '.' || seg === '..')) {
    return { ok: false, error: 'invalid-name' }
  }
  const rootInput = path.resolve(baseDir || defaultDirectMediaOutputDir())
  let canonicalRoot
  try {
    canonicalRoot = await fsp.realpath(rootInput)
  } catch (err) {
    if (err?.code === 'ENOENT') return { ok: false, error: 'not-found' }
    console.debug?.('[direct-http] canonicalRoot async realpath failed:', err?.message || err)
    return { ok: false, error: 'forbidden' }
  }
  const candidate = path.resolve(canonicalRoot, ...segments)
  const lexicalRel = path.relative(canonicalRoot, candidate)
  if (!lexicalRel || lexicalRel === '.' || lexicalRel === '..' || lexicalRel.startsWith(`..${path.sep}`) || path.isAbsolute(lexicalRel)) {
    return { ok: false, error: 'invalid-name' }
  }
  let cursor = canonicalRoot
  for (const segment of lexicalRel.split(path.sep)) {
    cursor = path.join(cursor, segment)
    let stat
    try {
      stat = await fsp.lstat(cursor)
    } catch (err) {
      if (err?.code === 'ENOENT') return { ok: false, error: 'not-found' }
      return { ok: false, error: 'forbidden' }
    }
    if (stat.isSymbolicLink()) return { ok: false, error: 'forbidden' }
  }
  let realFile
  try {
    const leafStat = await fsp.lstat(candidate)
    if (leafStat.isSymbolicLink()) return { ok: false, error: 'forbidden' }
    if (!leafStat.isFile()) return { ok: false, error: 'invalid-name' }
    realFile = await fsp.realpath(candidate)
  } catch (err) {
    if (err?.code === 'ENOENT') return { ok: false, error: 'not-found' }
    return { ok: false, error: 'forbidden' }
  }
  const realRel = path.relative(canonicalRoot, realFile)
  if (!realRel || realRel === '.' || realRel === '..' || realRel.startsWith(`..${path.sep}`) || path.isAbsolute(realRel)) {
    return { ok: false, error: 'forbidden' }
  }
  return { ok: true, filePath: realFile, rel: realRel.split(path.sep).join('/') }
}

/**
 * Resolve and confine a direct-media output path under the managed output root,
 * rejecting path traversal, outside absolute paths, directories, and symlinks.
 *
 * @param {unknown} rawDest
 * @param {string | undefined} baseDir
 * @param {'image' | 'video'} kind
 * @returns {{ ok: true, dest: string } | { ok: false, error: 'invalid-dest' }}
 */
export function resolveDirectMediaDest(rawDest, baseDir, kind) {
  const ext = kind === 'video' ? 'mp4' : 'png'
  const rootInput = path.resolve(baseDir || defaultDirectMediaOutputDir())
  fs.mkdirSync(rootInput, { recursive: true })
  const canonicalRoot = fs.realpathSync(rootInput)

  if (rawDest === undefined || rawDest === null || rawDest === '') {
    return {
      ok: true,
      dest: path.join(canonicalRoot, `direct_${kind}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}.${ext}`),
    }
  }
  if (typeof rawDest !== 'string' || rawDest.includes('\0') || !rawDest.trim()) {
    return { ok: false, error: 'invalid-dest' }
  }

  const unresolved = path.resolve(canonicalRoot, rawDest)
  let ancestor = unresolved
  const tail = []
  while (!fs.existsSync(ancestor)) {
    const parent = path.dirname(ancestor)
    if (parent === ancestor) return { ok: false, error: 'invalid-dest' }
    tail.unshift(path.basename(ancestor))
    ancestor = parent
  }

  let realAncestor
  try {
    realAncestor = fs.realpathSync(ancestor)
  } catch {
    return { ok: false, error: 'invalid-dest' }
  }

  const resolvedCandidate = tail.length > 0 ? path.join(realAncestor, ...tail) : realAncestor
  const rel = path.relative(canonicalRoot, resolvedCandidate)
  if (!rel || rel === '.' || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
    return { ok: false, error: 'invalid-dest' }
  }

  let cursor = canonicalRoot
  for (const segment of rel.split(path.sep)) {
    cursor = path.join(cursor, segment)
    try {
      const stat = fs.lstatSync(cursor)
      if (stat.isSymbolicLink()) return { ok: false, error: 'invalid-dest' }
    } catch (err) {
      if (err?.code === 'ENOENT') break
      return { ok: false, error: 'invalid-dest' }
    }
  }

  try {
    const leafStat = fs.lstatSync(resolvedCandidate)
    if (leafStat.isSymbolicLink() || leafStat.isDirectory()) {
      return { ok: false, error: 'invalid-dest' }
    }
  } catch (err) {
    if (err?.code !== 'ENOENT') return { ok: false, error: 'invalid-dest' }
  }

  return { ok: true, dest: resolvedCandidate }
}

/**
 * Direct Media Generation HTTP Route.
 * Bypasses LLM Agent conversation loops, directly dispatching to the hub's media execution engines.
 *
 * @param {{ register: (route: { kind: string, path: string, handler: Function }) => () => void }} webServer
 * @param {{
 *   executeImage: (req: object) => Promise<any>,
 *   executeVideo: (req: object) => Promise<any>,
 *   runtimeSettings?: object,
 *   storageDir?: string,
 *   outputDir?: string,
 *   getConnection?: () => { requestRejection: (req: import('node:http').IncomingMessage) => number | undefined } | undefined,
 * }} deps
 */
function parseReferenceDataUrl(rawDataUrl, fallbackMime) {
  if (typeof rawDataUrl !== 'string') return { ok: false, error: 'invalid-data-url' }
  const match = /^data:([^;,]+)?;base64,([A-Za-z0-9+/=\s]+)$/i.exec(rawDataUrl.trim())
  if (!match) return { ok: false, error: 'invalid-data-url' }
  let declaredMime = (match[1] || '').trim().toLowerCase()
  if ((!declaredMime || declaredMime === 'application/octet-stream') && typeof fallbackMime === 'string') {
    declaredMime = fallbackMime.trim().toLowerCase()
  }
  if (declaredMime && declaredMime !== 'application/octet-stream' && !REFERENCE_MIME_TO_EXT[declaredMime]) {
    return { ok: false, error: 'unsupported-image-mime' }
  }
  const base64Body = match[2].replace(/\s+/g, '')
  const buffer = Buffer.from(base64Body, 'base64')
  if (buffer.length === 0) return { ok: false, error: 'empty-image' }
  if (buffer.length > MAX_REFERENCE_IMAGE_BYTES) return { ok: false, error: 'image-too-large' }
  const sniffed = detectImageMagic(buffer)
  if (!sniffed || !REFERENCE_MIME_TO_EXT[sniffed]) {
    return { ok: false, error: 'unsupported-image-mime' }
  }
  if (declaredMime && declaredMime !== 'application/octet-stream' && declaredMime !== sniffed) {
    return { ok: false, error: 'unsupported-image-mime' }
  }
  return { ok: true, mime: sniffed, ext: REFERENCE_MIME_TO_EXT[sniffed], buffer }
}

function pipeStreamSafely(req, res, filePath, rangeOpts) {
  const stream = rangeOpts ? fs.createReadStream(filePath, rangeOpts) : fs.createReadStream(filePath)
  const cleanup = () => {
    if (!stream.destroyed) stream.destroy()
  }
  res.once?.('close', cleanup)
  req.once?.('aborted', cleanup)
  stream.on('error', (err) => {
    console.warn('[direct-http] read stream error:', err?.message || err)
    res.off?.('close', cleanup)
    req.off?.('aborted', cleanup)
    if (!res.headersSent) {
      sendJson(res, err?.code === 'ENOENT' ? 404 : 500, { ok: false, error: 'file-stream-failed' })
    } else if (!res.writableEnded) {
      res.end()
    }
  })
  stream.once('end', () => {
    res.off?.('close', cleanup)
    req.off?.('aborted', cleanup)
  })
  stream.pipe(res)
}

async function streamDirectMediaFile(req, res, filePath) {
  const stat = await fsp.stat(filePath)
  const fileSize = stat.size
  const ext = path.extname(filePath).toLowerCase()
  const contentType = DIRECT_MEDIA_CONTENT_TYPES[ext] || 'application/octet-stream'
  const mtimeMs = Math.floor(stat.mtimeMs || (stat.mtime ? stat.mtime.getTime() : 0))
  const etag = `W/"${fileSize.toString(16)}-${mtimeMs.toString(16)}"`
  const headersBase = {
    ...DIRECT_MEDIA_FILE_SECURITY_HEADERS,
    'Content-Type': contentType,
    ...(contentType === 'application/octet-stream' ? { 'Content-Disposition': 'attachment' } : {}),
    'Accept-Ranges': 'bytes',
    ETag: etag,
    'Cache-Control': 'private, max-age=31536000, immutable',
  }
  const ifNoneMatch = req.headers?.['if-none-match'] || req.headers?.['If-None-Match']
  if (ifNoneMatch && ifNoneMatch === etag) {
    res.writeHead(304, headersBase)
    res.end()
    return
  }
  const method = (req.method || 'GET').toUpperCase()
  const range = req.headers?.range || req.headers?.Range
  if (typeof range === 'string') {
    const match = /^bytes=(\d*)-(\d*)$/i.exec(range.trim())
    if (!match || fileSize <= 0) {
      res.writeHead(416, { ...DIRECT_MEDIA_FILE_SECURITY_HEADERS, 'Content-Range': `bytes */${fileSize}` })
      res.end()
      return
    }
    const start = match[1] ? parseInt(match[1], 10) : Math.max(0, fileSize - parseInt(match[2] || '0', 10))
    const end = match[2] && match[1] ? Math.min(parseInt(match[2], 10), fileSize - 1) : fileSize - 1
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start > end || start >= fileSize) {
      res.writeHead(416, { ...DIRECT_MEDIA_FILE_SECURITY_HEADERS, 'Content-Range': `bytes */${fileSize}` })
      res.end()
      return
    }
    res.writeHead(206, {
      ...headersBase,
      'Content-Range': `bytes ${start}-${end}/${fileSize}`,
      'Content-Length': (end - start) + 1,
    })
    if (method === 'HEAD') {
      res.end()
      return
    }
    pipeStreamSafely(req, res, filePath, { start, end })
    return
  }
  res.writeHead(200, { ...headersBase, 'Content-Length': fileSize })
  if (method === 'HEAD') {
    res.end()
    return
  }
  pipeStreamSafely(req, res, filePath, null)
}

export function registerDirectMediaRoutes(webServer, deps) {
  if (!webServer || typeof webServer.register !== 'function') return () => {}
  const { executeImage, executeVideo } = deps || {}

  return webServer.register({
    kind: 'exact',
    path: DIRECT_MEDIA_GENERATE_ROUTE,
    auth: 'required',
    async handler(req, res, peer) {
      const method = (req.method || 'GET').toUpperCase()
      if (method !== 'POST') {
        sendJson(res, 405, { ok: false, error: 'method-not-allowed' })
        return
      }

      const rejected = requestRejection(req, deps?.getConnection, peer)
      if (rejected !== undefined) { sendJson(res, rejected, { ok: false, error: 'request-not-authorized' }); return }
      let body
      try {
        body = await readJsonBody(req)
      } catch (err) {
        sendJson(res, 400, { ok: false, error: 'invalid-json' })
        return
      }

      if (!body || typeof body !== 'object') {
        sendJson(res, 400, { ok: false, error: 'body-required' })
        return
      }

      const prompt = typeof body.prompt === 'string' ? body.prompt.trim() : ''
      const hasTaskHandle = Boolean(
        (typeof body.taskId === 'string' && body.taskId.trim())
        || (typeof body.task_id === 'string' && body.task_id.trim())
        || (typeof body.taskRef === 'string' && body.taskRef.trim())
        || (typeof body.task_ref === 'string' && body.task_ref.trim())
      )
      const kind = body.kind === 'video' ? 'video' : 'image'
      const operation = typeof body.operation === 'string' && /^[a-z][a-z0-9_]{0,63}$/.test(body.operation)
        ? body.operation
        : undefined
      const executor = kind === 'video' ? executeVideo : executeImage
      if (typeof executor !== 'function') {
        sendJson(res, 503, { ok: false, error: `${kind}-generator-unavailable` })
        return
      }

      const resolvedDest = resolveDirectMediaDest(body.dest, deps?.outputDir, kind)
      if (!resolvedDest.ok) {
        sendJson(res, 400, { ok: false, error: resolvedDest.error, code: resolvedDest.error })
        return
      }
      const dest = resolvedDest.dest

      // 账本引用需提升到 try 外：catch 分支要按记录回写 failed 状态（#3011, #3062）
      const ledgerOpts = deps?.storageDir ? { storageDir: deps.storageDir } : {}
      let ledgerRecord = null
      let normalizedRequestKey = undefined

      try {
        if (deps.gate) assertCapabilityEnabled(deps.gate, kind, 'media')
        const requestedGroup = (typeof body.group === 'string' && body.group.trim())
          || (typeof body.channel === 'string' && body.channel.trim())
          || undefined
        const rawTaskId = body.taskId ?? body.task_id
        const normalizedTaskId = typeof rawTaskId === 'string' && rawTaskId.trim() ? rawTaskId.trim() : undefined
        const rawTaskRef = body.taskRef ?? body.task_ref
        const normalizedTaskRef = typeof rawTaskRef === 'string' && rawTaskRef.trim() ? rawTaskRef.trim() : undefined
        normalizedRequestKey = typeof body.requestKey === 'string' && body.requestKey.trim() ? body.requestKey.trim() : undefined

        // 账本短路（Issue #3011）：取回请求先读任务记录，ready/failed/中断
        // 状态在路由层直接裁决，不再把已终结的任务交给执行器轮询。
        if (normalizedTaskRef) {
          ledgerRecord = getMediaTaskRecord(normalizedTaskRef, ledgerOpts)
        } else if (normalizedTaskId) {
          ledgerRecord = findMediaTaskByUpstreamId(normalizedTaskId, ledgerOpts)
        } else if (normalizedRequestKey) {
          ledgerRecord = findMediaTaskByRequestKey(normalizedRequestKey, ledgerOpts)
        } else {
          ledgerRecord = null
        }

        if (ledgerRecord && ledgerRecord.capability !== kind) {
          sendJson(res, 409, { ok: false, error: '任务媒体类型与请求不一致', code: 'omnimux-task-conflict' })
          return
        }
        if (!normalizedTaskRef && !normalizedTaskId && ledgerRecord && body.model && ledgerRecord.model !== body.model.split('@')[0]) {
          sendJson(res, 409, { ok: false, error: '请求标识已绑定其他模型', code: 'omnimux-task-conflict' })
          return
        }
        if (normalizedTaskRef && !ledgerRecord && !normalizedTaskId) {
          sendJson(res, 500, {
            ok: false,
            error: '未找到对应的媒体任务记录，请重新提交生成',
            code: 'omnimux-task-not-found',
          })
          return
        }
        if (ledgerRecord && ledgerRecord.status === 'ready' && ledgerRecord.artifact?.cachePath
          && fs.existsSync(ledgerRecord.artifact.cachePath)) {
          const localUrl = await buildDirectMediaFileUrlAsync(ledgerRecord.artifact.cachePath, deps?.outputDir)
          sendJson(res, 200, {
            ok: true,
            mode: 'live',
            taskId: ledgerRecord.upstreamTaskId || ledgerRecord.taskRef,
            taskRef: ledgerRecord.taskRef,
            url: ledgerRecord.artifact.cachePath,
            dest: ledgerRecord.artifact.cachePath,
            ...(localUrl ? { localUrl } : {}),
            kind,
          })
          return
        }
        if (ledgerRecord && isAmbiguousMediaTask(ledgerRecord)) {
          sendJson(res, 409, {
            ok: false,
            taskRef: ledgerRecord.taskRef,
            ambiguous: true,
            recoverable: false,
            code: 'omnimux-task-ambiguous',
            error: '原提交结果不明确（可能已在网关受理或扣费），禁止以相同请求标识重复提交，请先核实任务状态',
          })
          return
        }
        if (ledgerRecord && ledgerRecord.status === 'failed' && !canRecoverMediaTask(ledgerRecord)) {
          sendJson(res, 500, {
            ok: false,
            taskRef: ledgerRecord.taskRef,
            recoverable: false,
            error: typeof ledgerRecord.error === 'string' && ledgerRecord.error.trim()
              ? ledgerRecord.error
              : '生成失败，请稍后重试',
            code: typeof ledgerRecord.errorCode === 'string' && ledgerRecord.errorCode.trim()
              ? ledgerRecord.errorCode
              : 'omnimux-failed',
          })
          return
        }
        if (normalizedTaskRef && ledgerRecord && (ledgerRecord.status === 'submitting' || ledgerRecord.status === 'submitted')
          && !ledgerRecord.upstreamTaskId && !ledgerRecord.artifact?.sourceUrl) {
          sendJson(res, 500, {
            ok: false,
            error: '任务已中断，请重新提交',
            code: 'omnimux-task-interrupted',
          })
          return
        }

        // 与 mount 同一条放行链：官方/BYOK 判定、凭据注入、requireListed
        // 全部由 resolveExecutionPlan 决定（BYOK → requireListed false 保持可用）。
        const plan = resolveExecutionPlan({
          kind,
          req: {
            prompt,
            model: body.model,
            operation,
            group: requestedGroup,
            channel: requestedGroup,
            allowedGroups: body.allowedGroups,
            strategy: body.strategy,
            provider: body.provider,
            taskId: normalizedTaskId,
            taskRef: normalizedTaskRef,
          },
          current: deps?.getRuntimeSettings?.() ?? deps?.runtimeSettings,
          media: deps.media,
        })
        if (!prompt && !hasTaskHandle && plan.isByok) {
          sendJson(res, 400, { ok: false, error: 'prompt-required' })
          return
        }
        const recoveredHandle = (ledgerRecord?.upstreamTaskId || ledgerRecord?.artifact?.sourceUrl) && canRecoverMediaTask(ledgerRecord)
        const executePayload = {
          ...plan.finalReq,
          ...(plan.catalogView ? { catalogView: plan.catalogView } : {}),
          ...(plan.snapshot !== undefined ? { snapshot: plan.snapshot } : {}),
          ...(!plan.isTaskCollect && !plan.finalReq.model && plan.modelId ? { model: plan.modelId } : {}),
          prompt,
          dest,
          operation,
          aspectRatio: body.aspectRatio,
          resolution: body.resolution,
          size: body.size,
          quality: body.quality,
          n: body.n,
          version: body.version,
          complexity: body.complexity,
          background: body.background,
          outputFormat: body.outputFormat ?? body.output_format,
          duration: body.duration,
          sound: typeof body.sound === 'boolean' ? body.sound : undefined,
          seed: body.seed,
          requireListed: plan.requireListed,
          ...(deps?.mediaResolver ? { mediaResolver: deps.mediaResolver } : {}),
          references: Array.isArray(body.references) ? normalizeDirectReferences(body.references) : undefined,
          taskId: recoveredHandle ? ledgerRecord.upstreamTaskId : normalizedTaskId,
          taskRef: recoveredHandle ? ledgerRecord.taskRef : normalizedTaskRef,
          requestKey: normalizedRequestKey,
          wait: recoveredHandle ? true : body.wait !== false,
        }

        const result = await executor(executePayload)
        // 只要带了 requestKey，响应必须能找回对应任务（Issue #3011）：
        // 执行器漏回 taskRef 时按 requestKey 从账本补捞同一记录。
        let responseTaskRef = result?.taskRef || null
        if (!responseTaskRef && normalizedRequestKey) {
          const keyed = findMediaTaskByRequestKey(normalizedRequestKey, ledgerOpts)
          if (keyed) responseTaskRef = keyed.taskRef
        }
        const localUrl = await buildDirectMediaFileUrlAsync(dest, deps?.outputDir)
        sendJson(res, 200, {
          ok: true,
          mode: result?.mode || 'live',
          taskId: result?.taskId || null,
          taskRef: responseTaskRef,
          url: result?.url || null,
          dest,
          ...(localUrl ? { localUrl } : {}),
          kind,
        })
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        let targetRecord = ledgerRecord
        if (!targetRecord && normalizedRequestKey) {
          try {
            targetRecord = findMediaTaskByRequestKey(normalizedRequestKey, ledgerOpts)
          } catch (ledgerErr) {
            console.debug?.('[direct-http] findMediaTaskByRequestKey skipped:', ledgerErr?.message || ledgerErr)
          }
        }
        if (targetRecord?.upstreamTaskId || targetRecord?.artifact?.sourceUrl) {
          try {
            recordMediaCollectionFailure(targetRecord.taskRef, err, ledgerOpts)
          } catch (ledgerError) {
            void appendMediaTaskLog({
              event: 'request.failed',
              taskRef: targetRecord?.taskRef,
              message: `collection diagnostic could not be persisted: ${ledgerError.message}`,
            })
          }
        } else if (
          targetRecord
          && (targetRecord.status === 'submitting' || targetRecord.status === 'submitted')
          && err?.code !== 'omnimux-task-ambiguous'
          && err?.ambiguous !== true
        ) {
          try {
            const failCode = err?.code || (err?.status ? `HTTP_${err.status}` : 'omnimux-failed')
            updateMediaTaskRecord(targetRecord.taskRef, {
              status: 'failed',
              error: message,
              errorCode: failCode,
            }, ledgerOpts)
          } catch (upErr) {
            void appendMediaTaskLog({
              event: 'request.failed',
              taskRef: targetRecord?.taskRef,
              message: `updateMediaTaskRecord failed: ${upErr instanceof Error ? upErr.message : String(upErr)}`,
            })
          }
        }
        const latest = targetRecord ? getMediaTaskRecord(targetRecord.taskRef, ledgerOpts) : null
        void appendMediaTaskLog({
          event: 'request.failed',
          taskRef: latest?.taskRef || targetRecord?.taskRef,
          requestKey: normalizedRequestKey,
          capability: kind,
          model: latest?.model,
          channel: latest?.group,
          httpStatus: typeof err?.status === 'number' ? err.status : undefined,
          upstreamCode: typeof err?.code === 'string' ? err.code : undefined,
          message,
        })
        // The shared guard decides which official operations require a prompt.
        // Preserve the direct API's original error for a missing required prompt.
        if (err?.code === 'omnimux-invalid-request' && err.details?.guardCode === 'prompt_required') {
          sendJson(res, 400, { ok: false, error: 'prompt-required' })
          return
        }
        if (err?.code === 'omnimux-task-ambiguous') {
          const ambigTaskRef = err.taskRef ?? err.details?.taskRef ?? latest?.taskRef
          const ambigIdempotencyKey = err.idempotencyKey ?? err.details?.idempotencyKey ?? latest?.idempotencyKey
          sendJson(res, 409, {
            ok: false,
            code: 'omnimux-task-ambiguous',
            error: message,
            ambiguous: true,
            recoverable: false,
            ...(ambigTaskRef ? { taskRef: ambigTaskRef } : {}),
            ...(ambigIdempotencyKey ? { idempotencyKey: ambigIdempotencyKey } : {}),
          })
          return
        }
        const failure = { ok: false, error: message }
        if (err?.ambiguous === true) {
          failure.ambiguous = true
          failure.recoverable = false
        }
        if (latest) {
          failure.taskRef = latest.taskRef
          failure.recoverable = err?.ambiguous === true ? false : canRecoverMediaTask(latest)
        }
        if (typeof err?.code === 'string' && err.code.trim()) failure.code = err.code
        if ((err?.code === 'omnimux-model-unavailable' || err?.code === 'client-version-too-old') && err.details) {
          failure.details = err.details
        }
        if (err?.code === 'client-version-too-old') failure.retryable = false
        if (typeof err?.status === 'number' && Number.isFinite(err.status)) failure.status = err.status
        const status = ['unknown-group', 'omnimux-invalid-request', 'omnimux-model-unavailable'].includes(err?.code) ? 400 : 500
        sendJson(res, status, failure)
      }
    },
  })
}

/**
 * Register durable direct-media reference upload (`POST /omnimux/api/media/references`)
 * and confined Range-capable file streaming (`GET /omnimux/api/media/file`) routes.
 * Kept separate from `registerDirectMediaRoutes` so single-route callers remain compatible.
 * @param {{ register: (route: object) => () => void }} webServer
 * @param {{ outputDir?: string, getConnection?: Function }} deps
 */
export function registerDirectMediaAssetRoutes(webServer, deps) {
  if (!webServer || typeof webServer.register !== 'function') return () => {}

  const disposeReferences = webServer.register({
    kind: 'exact',
    path: DIRECT_MEDIA_REFERENCES_ROUTE,
    auth: 'required',
    async handler(req, res, peer) {
      const method = (req.method || 'GET').toUpperCase()
      if (method !== 'POST') {
        sendJson(res, 405, { ok: false, error: 'method-not-allowed' })
        return
      }
      const rejected = requestRejection(req, deps?.getConnection, peer)
      if (rejected !== undefined) { sendJson(res, rejected, { ok: false, error: 'request-not-authorized' }); return }
      let body
      try {
        body = await readJsonBody(req, MAX_REFERENCE_BODY_BYTES)
      } catch (err) {
        if (err?.code === 'request_too_large') {
          sendJson(res, 413, { ok: false, error: 'image-too-large' })
          return
        }
        sendJson(res, 400, { ok: false, error: 'invalid-json' })
        return
      }
      if (!body || typeof body !== 'object') {
        sendJson(res, 400, { ok: false, error: 'body-required' })
        return
      }
      const parsed = parseReferenceDataUrl(body.dataUrl, body.mimeType)
      if (!parsed.ok) {
        const status = parsed.error === 'image-too-large'
          ? 413
          : (parsed.error === 'unsupported-image-mime' ? 415 : 400)
        sendJson(res, status, { ok: false, error: parsed.error })
        return
      }
      try {
        const rootInput = path.resolve(deps?.outputDir || defaultDirectMediaOutputDir())
        const refsDir = path.join(rootInput, 'refs')
        await fsp.mkdir(rootInput, { recursive: true })
        try {
          const preStat = await fsp.lstat(refsDir)
          if (preStat.isSymbolicLink() || !preStat.isDirectory()) {
            sendJson(res, 403, { ok: false, error: 'forbidden' })
            return
          }
        } catch (preErr) {
          if (preErr?.code !== 'ENOENT') throw preErr
          await fsp.mkdir(refsDir, { recursive: true })
        }
        const postStat = await fsp.lstat(refsDir)
        if (postStat.isSymbolicLink() || !postStat.isDirectory()) {
          sendJson(res, 403, { ok: false, error: 'forbidden' })
          return
        }
        const canonicalRoot = await fsp.realpath(rootInput)
        const canonicalRefsDir = await fsp.realpath(refsDir)
        const relRefs = path.relative(canonicalRoot, canonicalRefsDir)
        if (!relRefs || relRefs === '..' || relRefs.startsWith(`..${path.sep}`) || path.isAbsolute(relRefs)) {
          sendJson(res, 403, { ok: false, error: 'forbidden' })
          return
        }
        const hash = crypto.createHash('sha256').update(parsed.buffer).digest('hex')
        const fileName = `${hash}.${parsed.ext}`
        const finalPath = path.join(canonicalRefsDir, fileName)
        let exists = false
        try {
          const stat = await fsp.lstat(finalPath)
          if (stat.isSymbolicLink() || !stat.isFile()) {
            sendJson(res, 403, { ok: false, error: 'forbidden' })
            return
          }
          exists = true
        } catch (err) {
          if (err?.code !== 'ENOENT') throw err
        }
        if (!exists) {
          const tempPath = path.join(canonicalRefsDir, `.tmp_${hash}_${crypto.randomUUID()}`)
          await fsp.writeFile(tempPath, parsed.buffer)
          try {
            await fsp.rename(tempPath, finalPath)
          } catch (renameErr) {
            await fsp.unlink(tempPath).catch((unlinkErr) => {
              console.debug?.('[direct-http] temp reference cleanup skipped:', unlinkErr?.message || unlinkErr)
            })
            throw renameErr
          }
        }
        const relName = `refs/${fileName}`
        sendJson(res, 200, {
          ok: true,
          name: relName,
          path: finalPath,
          mimeType: parsed.mime,
          size: parsed.buffer.length,
          url: `${DIRECT_MEDIA_FILE_ROUTE}?name=${encodeURIComponent(relName)}`,
        })
      } catch (err) {
        console.warn('[direct-http] reference persistence failed:', err?.message || err)
        sendJson(res, 500, { ok: false, error: 'reference-persist-failed' })
      }
    },
  })

  const disposeFile = webServer.register({
    kind: 'exact',
    path: DIRECT_MEDIA_FILE_ROUTE,
    auth: 'required',
    async handler(req, res, peer) {
      const method = (req.method || 'GET').toUpperCase()
      if (method !== 'GET' && method !== 'HEAD') {
        sendJson(res, 405, { ok: false, error: 'method-not-allowed' })
        return
      }
      const rejected = requestRejection(req, deps?.getConnection, peer)
      if (rejected !== undefined) { sendJson(res, rejected, { ok: false, error: 'request-not-authorized' }); return }
      let parsedUrl
      try {
        parsedUrl = new URL(req.url || DIRECT_MEDIA_FILE_ROUTE, 'http://127.0.0.1')
      } catch {
        sendJson(res, 400, { ok: false, error: 'invalid-url' })
        return
      }
      const resolved = await resolveManagedDirectMediaFileAsync(parsedUrl.searchParams.get('name'), deps?.outputDir)
      if (!resolved.ok) {
        const status = resolved.error === 'not-found' ? 404 : (resolved.error === 'forbidden' ? 403 : 400)
        sendJson(res, status, { ok: false, error: resolved.error })
        return
      }
      try {
        await streamDirectMediaFile(req, res, resolved.filePath)
      } catch (err) {
        console.warn('[direct-http] file stream failed:', err?.message || err)
        if (!res.headersSent) {
          sendJson(res, err?.code === 'ENOENT' ? 404 : 500, { ok: false, error: 'file-stream-failed' })
        }
      }
    },
  })

  return () => {
    disposeReferences?.()
    disposeFile?.()
  }
}
