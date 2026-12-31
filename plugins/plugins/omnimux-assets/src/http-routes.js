/**
 * AssetsDispatcher: one request in, one result out — all stateful side
 * effects concentrate here behind `dispatch({ method, url, ... })`.
 *
 * JSON secret-emission and loopback-write guards stay local to this plugin;
 * domain plugins do not import hub internals.
 */
import { createHash } from 'node:crypto'
import { createImportSources } from './import-sources.js'
import { spawn } from 'node:child_process'
import { createReadStream, realpathSync } from 'node:fs'
import { stat } from 'node:fs/promises'
import { basename, join, resolve, sep } from 'node:path'
import { statStatus, scanDir, scanFile } from './scanner.js'
import { AssetsError } from './mappings.js'
import { createArtifactPromoter } from './artifact-promotion.js'
import { createTextVersionStore } from './text-versions.js'
import { moveLocalAssetToTrash } from './trash.js'
import {
  THUMB_MIN_SOURCE_BYTES,
  buildPreviewEtag,
  createMediaThumbnailCache,
  hostRequestRejection,
  HttpBodyError,
  isPreviewNotModified,
  isThumbnailableImageMime,
  parseByteRange,
  parseThumbWidth,
  readJsonBody as hostKitReadJsonBody,
  sendJson as hostKitSendJson,
} from '../lib/host-kit.js'

const safeEncodeHeaderValue = (value) => {
  const raw = String(value ?? '')
  const safe = typeof raw.toWellFormed === 'function' ? raw.toWellFormed() : raw
  return encodeURIComponent(safe)
}

const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]', '::1'])
const MAX_JSON_BODY_BYTES = 4 * 1024 * 1024

const STATUS_BY_CODE = {
  'invalid-json': 400,
  'path-not-found': 400,
  'path-not-dir': 400,
  'path-unsupported': 400,
  'path-denied': 400,
  'name-required': 400,
  'secret-detected': 400,
  'picker-invalid-kind': 400,
  'picker-unsupported': 501,
  'picker-failed': 500,
  'picker-unavailable': 503,
  'reveal-unsupported': 501,
  'reveal-failed': 500,
  'mapping-not-found': 404,
  'artifact-not-found': 404,
  'asset-not-found': 404,
  'version-not-found': 404,
  'catalog-not-found': 404,
  'catalog-unavailable': 503,
  'catalog-filter-invalid': 400,
  'cloud-media-unavailable': 404,
  'voice-preview-only': 403,
  'catalog-purpose-denied': 403,
  'catalog-version-conflict': 409,
  'remote-fetch-failed': 502,
  'name-conflict': 409,
  'category-name-invalid': 400,
  'category-name-conflict': 409,
  'category-not-found': 404,
  'category-limit-reached': 400,
  'confirmation-required': 400,
  'prompt-invalid': 400,
  'prompt-not-found': 404,
  'prompt-limit-reached': 400,
  'file-conflict': 409,
  'type-invalid': 400,
  'name-invalid': 400,
  'description-too-long': 400,
  'tags-invalid': 400,
  'files-invalid': 400,
  'file-not-text': 400,
  'file-too-large': 413,
  'payload-too-large': 413,
  'unsupported-media-type': 415,
  'aborted': 499,
  'not-local': 403,
  'disk-space-insufficient': 413,
  'invalid-path': 400,
  'not-a-file': 400,
  'blob-url-forbidden': 400,
  'internal': 500,
}

/**
 * Catalog metadata routes, with and without the `.json` suffix.
 *
 * The gateway serves the catalog straight off disk, so the client asks for the
 * on-disk names (`manifest.json`, `index.json`). Both spellings are accepted
 * here: the extension-less form is the one this route table advertised first,
 * and a request that misses every named route falls through to the page route
 * below, which would answer a valid metadata request as a malformed page path.
 */
const CLOUD_MANIFEST_PATHS = new Set([
  '/omnimux/assets/cloud/manifest',
  '/omnimux/assets/cloud/manifest.json',
])
const CLOUD_INDEX_PATHS = new Set([
  '/omnimux/assets/cloud/index',
  '/omnimux/assets/cloud/index.json',
])

/** A catalog page name is `page-NNNN` or `page-NNNN.json`; nothing else is read. */
const CATALOG_PAGE_RE = /^page-(\d{1,6})(?:\.json)?$/

function catalogShuffleSeed(params) {
  const seeds = params.getAll('shuffle_seed')
  if (seeds.length === 0) return undefined
  if (seeds.length !== 1 || !/^[a-zA-Z0-9_-]{1,64}$/.test(seeds[0])) {
    throw new AssetsError('catalog-filter-invalid', 'invalid asset shuffle seed')
  }
  return seeds[0]
}
/**
 * A catalog scope segment is a lowercase id: no `.`, `/`, or `%`. The digits,
 * underscores, and hyphens the taxonomy uses are part of it: a filtered scope
 * names its dimension values (`1female1youth0car…`), and the builder's slug
 * form turns multi-word ids into hyphenated ones (`style/live-action`).
 *
 * The leading `[a-z]` is what keeps a segment from being all punctuation, so a
 * traversal segment (`..`) never reaches the path join below.
 */
const CATALOG_SCOPE_SEGMENT_RE = /^[a-z][a-z0-9_-]*$/

/**
 * Resolve a catalog page request to a file path inside the catalog directory.
 *
 * The page path arrives as URL segments, so every segment is validated against a
 * strict pattern before a path is joined. `../`, absolute paths, and unknown
 * scopes are refused here rather than sanitized later.
 *
 * @param {string} catalogDir
 * @param {string[]} segments e.g. ['audio', 'bgm', 'page-0002.json']
 * @returns {string} absolute page file path
 */
export function resolveCatalogPagePath(catalogDir, segments) {
  const parts = segments.filter((segment) => segment !== '')
  if (parts.length < 2 || parts.length > 3) {
    throw new AssetsError('catalog-not-found', 'catalog page path must be <category>/[<sub_category>/]page-NNNN')
  }
  const match = CATALOG_PAGE_RE.exec(parts[parts.length - 1])
  if (!match) throw new AssetsError('catalog-not-found', 'invalid catalog page name')
  const scope = parts.slice(0, -1)
  for (const segment of scope) {
    if (!CATALOG_SCOPE_SEGMENT_RE.test(segment)) {
      throw new AssetsError('catalog-not-found', 'invalid catalog scope')
    }
  }
  const fileName = `page-${match[1].padStart(4, '0')}.json`
  return resolve(catalogDir, ...scope, fileName)
}

export { parseByteRange }

/**
 * @param {import('node:http').ServerResponse} res
 * @param {string} absolutePath
 * @param {{ start: number, end: number }} [range]
 */
function pipePreviewFile(res, absolutePath, range = undefined) {
  const fileStream = range
    ? createReadStream(absolutePath, { start: range.start, end: range.end })
    : createReadStream(absolutePath)
  fileStream.on('error', () => {
    if (!res.headersSent) {
      sendJson(res, 500, { error: 'internal', message: 'preview stream failed' })
      return
    }
    res.destroy()
  })
  res.on?.('close', () => {
    if (!res.writableEnded) fileStream.destroy()
  })
  fileStream.pipe(res)
}

/**
 * Read-only media stream with optional ETag/304, single-range (206), and HEAD support. Never writes user files.
 * @param {import('node:http').ServerResponse} res
 * @param {number} status
 * @param {{ absolutePath: string, mime: string, size?: number, mtimeMs?: number, etag?: string, cacheControl?: string }} stream
 * @param {{ method?: string, headers?: Record<string, string | string[] | undefined> }} [req]
 */
export function sendPreview(res, status, stream, req = undefined) {
  const baseMime = String(stream.mime || '').split(';')[0].trim().toLowerCase()
  const etag = buildPreviewEtag(stream)
  const cacheControl = stream.cacheControl || 'private, max-age=300'
  const baseHeaders = {
    'Content-Type': stream.mime,
    'X-Content-Type-Options': 'nosniff',
    'Cross-Origin-Resource-Policy': 'same-origin',
    ...(stream.sandbox === true
      ? { 'Content-Security-Policy': "sandbox; default-src 'none'" }
      : baseMime === 'image/svg+xml'
        ? { 'Content-Security-Policy': "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:" } : {}),
    'Cache-Control': cacheControl,
    ...(etag ? { ETag: etag } : {}),
    ...(stream.headers ?? {}),
  }
  if (status === 200 && etag && isPreviewNotModified(req, etag)) {
    res.writeHead(304, {
      ETag: etag,
      'Cache-Control': cacheControl,
      'X-Content-Type-Options': 'nosniff',
      'Cross-Origin-Resource-Policy': 'same-origin',
    })
    res.end()
    return
  }
  if (status === 304) {
    res.writeHead(304, {
      ...(etag ? { ETag: etag } : {}),
      'Cache-Control': cacheControl,
      'X-Content-Type-Options': 'nosniff',
      'Cross-Origin-Resource-Policy': 'same-origin',
    })
    res.end()
    return
  }
  const size = Number.isFinite(stream.size) && stream.size >= 0 ? Number(stream.size) : null
  const isHead = String(req?.method || '').toUpperCase() === 'HEAD'

  if (status === 200 && size !== null) {
    const range = parseByteRange(header(req, 'range'), size)
    if (range && 'invalid' in range) {
      res.writeHead(416, {
        ...baseHeaders,
        'Accept-Ranges': 'bytes',
        'Content-Range': `bytes */${size}`,
      })
      res.end()
      return
    }
    if (range) {
      res.writeHead(206, {
        ...baseHeaders,
        'Accept-Ranges': 'bytes',
        'Content-Range': `bytes ${range.start}-${range.end}/${size}`,
        'Content-Length': String(range.end - range.start + 1),
      })
      if (isHead) {
        res.end()
        return
      }
      pipePreviewFile(res, stream.absolutePath, range)
      return
    }
  }

  res.writeHead(status, {
    ...baseHeaders,
    ...(size !== null ? { 'Accept-Ranges': 'bytes', 'Content-Length': String(size) } : {}),
  })
  if (isHead || size === 0) {
    res.end()
    return
  }
  pipePreviewFile(res, stream.absolutePath)
}

/**
 * @param {import('node:http').ServerResponse} res
 * @param {number} status
 * @param {unknown} body
 * @param {Record<string, string>} [headers]
 */
export function sendJson(res, status, body, headers = {}) {
  hostKitSendJson(res, status, body, {
    headers,
    secretGuard: serializedJsonContainsSecret,
  })
}

/**
 * Send JSON without running the secret-prefix prose regex on user-authored
 * prompt content (which legitimately references identifiers like `access_token`
 * or `sk-`). Callers still pass through Host auth and loopback write guards.
 * @param {import('node:http').ServerResponse} res
 * @param {number} status
 * @param {unknown} body
 * @param {Record<string, string>} [headers]
 */
function sendRawJson(res, status, body, headers = {}) {
  const payload = Buffer.from(JSON.stringify(body), 'utf8')
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': String(payload.length),
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'no-store',
    ...headers,
  })
  res.end(payload)
}

/**
 * Send raw UTF-8 text (used for managed document bodies and snapshot bodies so
 * technical prose mentioning words like `access_token` is never falsely blocked
 * by JSON response guards).
 * @param {import('node:http').ServerResponse} res
 * @param {number} status
 * @param {string} text
 * @param {Record<string, string>} [headers]
 */
export function sendText(res, status, text, headers = {}) {
  const payload = Buffer.from(String(text ?? ''), 'utf8')
  res.writeHead(status, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Content-Length': String(payload.length),
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'no-store',
    ...headers,
  })
  res.end(payload)
}

/**
 * Inspect JSON as it will appear to the client. This deliberately runs after
 * the single serialization above so getters, toJSON(), boxed strings, and
 * escaped characters cannot produce a different value for the guard.
 *
 * `sk-` is a token prefix only at a string start or after a character that
 * is not ASCII alphanumeric. A prefix embedded in an ASCII word (for example
 * `risk-taking`) remains ordinary product prose.
 *
 * @param {string} text
 */
function serializedJsonContainsSecret(text) {
  // 快速预检：常规 JSON 既不含目标字面子串也不含 \u 转义时，跳过整包二次 JSON.parse。
  if (!text.includes('access_token') && !text.includes('sk-') && !text.includes('\\u')) {
    return false
  }
  let found = false
  JSON.parse(text, (key, value) => {
    if (containsSecretText(key) || (typeof value === 'string' && containsSecretText(value))) {
      found = true
    }
    return value
  })
  return found
}

/** @param {string} value */
function containsSecretText(value) {
  return value.includes('access_token') || /(?:^|[^A-Za-z0-9])sk-[A-Za-z0-9]/.test(value)
}

/**
 * Parse a request body as JSON. Empty body = {}. Bad JSON = null.
 * @param {import('node:http').IncomingMessage} req
 */
export async function readJsonBody(req, maxBytes = MAX_JSON_BODY_BYTES) {
  try {
    return await hostKitReadJsonBody(req, { maxBytes })
  } catch (err) {
    if (err instanceof HttpBodyError && err.code === 'payload-too-large') {
      throw new AssetsError('payload-too-large', `request body exceeds ${maxBytes} bytes`)
    }
    throw err
  }
}

/**
 * POST routes only accept same-machine browser calls.
 * @param {{ origin?: string, referer?: string, secFetchSite?: string, host?: string, secure?: boolean }} headers
 */
export function assertLocalWrite(headers = {}) {
  const site = String(headers.secFetchSite || '').toLowerCase()
  if (site === 'cross-site' || site === 'same-site') throw new Error('cross-origin write refused')
  const origin = headers.origin || originFromReferer(headers.referer)
  if (!origin) return
  let parsed
  try {
    parsed = new URL(origin)
  } catch {
    throw new Error('cross-origin write refused')
  }
  if (!LOCAL_HOSTS.has(parsed.hostname)) throw new Error('cross-origin write refused')
  if (headers.host) {
    let expected
    try {
      expected = new URL(`${headers.secure === true ? 'https' : 'http'}://${headers.host}`).origin
    } catch {
      throw new Error('cross-origin write refused')
    }
    if (parsed.origin !== expected) throw new Error('cross-origin write refused')
  }
}

/**
 * @param {string | undefined} referer
 */
function originFromReferer(referer) {
  if (!referer) return ''
  try {
    return new URL(referer).origin
  } catch {
    return ''
  }
}

/**
 * @param {{ headers?: Record<string, string | string[] | undefined> } | undefined} req
 * @param {string} name
 */
function header(req, name) {
  const headers = req?.headers
  if (!headers) return undefined
  let value = headers[name] ?? headers[name.toLowerCase()]
  if (value === undefined) {
    const lower = name.toLowerCase()
    const matchKey = Object.keys(headers).find((key) => key.toLowerCase() === lower)
    if (matchKey) value = headers[matchKey]
  }
  return Array.isArray(value) ? value[0] : value
}

/**
 * @param {unknown} error
 */
function messageOf(error) {
  return error instanceof Error ? error.message : String(error)
}

/**
 * Launch a platform helper and resolve only on a clean exit. `shell: false`
 * keeps the resolved path a single argv entry, so a path can never become a
 * command.
 * @param {string} command
 * @param {string[]} args
 */
function runNative(command, args) {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(command, args, { shell: false, stdio: 'ignore', timeout: 10_000 })
    child.once('error', rejectPromise)
    child.once('close', (code) => (code === 0 ? resolvePromise() : rejectPromise(new Error('native-action-failed'))))
  })
}

const PICKER_PROMPTS = Object.freeze({
  file: '选择要添加的文件',
  directory: '选择要添加的文件夹',
})

/**
 * The shared macOS chooser lives in the hub (`nativeFilePicker`); assets only
 * supplies its own copy. Missing seam is an explicit 503, never a fake path.
 * @param {((name: string) => unknown) | undefined} getService
 */
function nativePickerFromSeam(getService) {
  return async (kind) => {
    const seam = getService?.('nativeFilePicker')
    if (!seam || typeof seam.pick !== 'function') {
      throw Object.assign(new Error('nativeFilePicker seam is unavailable'), { code: 'picker-unavailable' })
    }
    return seam.pick(kind, { prompt: PICKER_PROMPTS[kind] ?? PICKER_PROMPTS.file })
  }
}

/** @param {unknown} error */
function isPickerCode(error) {
  const code = (/** @type {{ code?: unknown } | null} */ (error))?.code
  return typeof code === 'string' && code.startsWith('picker-')
}

/**
 * @param {{
 *   mappings: ReturnType<typeof import('./mappings.js').createMappingStore>,
 *   artifacts: ReturnType<typeof import('./artifacts.js').createArtifactStore>,
 *   library?: ReturnType<typeof import('./library.js').createLibraryStore>,
 *   importSources?: ReturnType<typeof createImportSources>,
 *   picker?: (kind: 'file' | 'directory', options?: { prompt?: string }) => Promise<{ path: string | null, paths?: string[] }>,
 *   getService?: (name: string) => unknown,
 *   platform?: NodeJS.Platform,
 *   run?: (command: string, args: string[]) => Promise<void>,
 * }} deps
 */
export function createAssetsDispatcher(deps) {
  const { mappings, artifacts, library, cloud, paths, quickPrompts } = deps
  const textVersions = deps.textVersions
    ?? ((paths || library?.paths?.dir) ? createTextVersionStore({ paths: paths ?? library.paths }) : null)
  const onAssetChanged = typeof deps.onAssetChanged === 'function' ? deps.onAssetChanged : null
  const sources = deps.importSources ?? createImportSources({ getService: deps.getService, paths: paths ?? library?.paths })
  const picker = deps.picker ?? nativePickerFromSeam(deps.getService)
  const promoter = deps.promoter ?? createArtifactPromoter({ artifacts, library, paths, onAssetChanged })
  const thumbCacheRoot = paths?.dir ?? library?.paths?.dir ?? ''
  const thumbCache = deps.thumbCache ?? (thumbCacheRoot
    ? createMediaThumbnailCache({ cacheDir: join(thumbCacheRoot, '.thumb-cache') })
    : null)

  async function maybeThumbnailStream(stream, url, signal, thumbCacheControl, thumbEtag) {
    if (signal?.aborted) return null
    const width = parseThumbWidth(url.searchParams.get('w'))
    if (width && thumbCache && isThumbnailableImageMime(stream.mime)) {
      let size = Number.isFinite(stream.size) ? Number(stream.size) : NaN
      let mtimeMs = Number.isFinite(stream.mtimeMs) ? Number(stream.mtimeMs) : NaN
      if (!Number.isFinite(size) || !Number.isFinite(mtimeMs)) {
        try {
          const info = await stat(stream.absolutePath)
          if (info.isFile()) {
            size = Number(info.size) || 0
            mtimeMs = Number(info.mtimeMs) || 0
          }
        } catch (err) {
          console.warn('[omnimux-assets] thumbnail stat failed:', err instanceof Error ? err.message : String(err))
        }
      }
      if (signal?.aborted) return null
      const thumb = await thumbCache.getThumbnail({
        sourcePath: stream.absolutePath,
        mime: stream.mime,
        size,
        mtimeMs,
        width,
        signal,
      })
      if (signal?.aborted) return null
      if (thumb) {
        return {
          absolutePath: thumb.absolutePath,
          mime: thumb.mime,
          size: thumb.size,
          mtimeMs: thumb.mtimeMs,
          etag: thumbEtag || thumb.etag,
          ...(thumbCacheControl ? { cacheControl: thumbCacheControl } : {}),
        }
      }
    }
    return stream
  }

  function assertCatalogVersion(version) {
    if (version && String(cloud.getManifest().version ?? '') !== version) {
      throw new AssetsError('catalog-version-conflict', 'asset catalog changed; reload the manifest')
    }
  }

  /**
   * `/omnimux/assets/cloud/<category>/[<sub_category>/]page-NNNN.json`
   *
   * Unseeded bundled pages are forwarded byte-for-byte. Seeded bundled
   * pages are assembled in the Host from a bounded set of existing shards.
   * @param {string} pathname
   */
  async function cloudPageRoute(pathname, params) {
    const version = params.get('version')
    const shuffleSeed = catalogShuffleSeed(params)
    if (!cloud) throw new AssetsError('catalog-unavailable', 'cloud catalog is not mounted')
    assertCatalogVersion(version)
    const rest = pathname.slice('/omnimux/assets/cloud/'.length)
    const segments = rest.split('/').map((segment) => decodeURIComponent(segment))
    const file = resolveCatalogPagePath(cloud.catalogDir, segments)
    const parts = segments.filter(Boolean)
    const page = Number(CATALOG_PAGE_RE.exec(parts.pop())[1])
    const scope = parts.join('/')
    const managed = cloud.gatewayPage?.(scope, page, version, shuffleSeed)
    if (managed) return { status: 200, body: managed, headers: { 'Cache-Control': 'no-cache' } }
    if (shuffleSeed && cloud.bundledPage) {
      const body = await cloud.bundledPage(scope, page, shuffleSeed)
      return { status: 200, body, headers: { 'Cache-Control': 'no-cache' } }
    }
    const status = statStatus(file, 'file')
    if (status !== 'ok') throw new AssetsError('catalog-not-found', 'catalog page not found')
    return {
      status: 200,
      stream: {
        absolutePath: file,
        mime: 'application/json; charset=utf-8',
        cacheControl: cloud.gatewayEnabled ? 'no-cache' : 'private, max-age=3600',
      },
    }
  }

  /**
   * `GET /omnimux/assets/cloud/index.json` — the flat index, one row per asset.
   *
   * Streamed like a page rather than rebuilt from the in-memory map: it is the
   * same file the catalog was built from, and a few thousand rows do not need
   * re-serializing per request.
   */
  function cloudIndexRoute() {
    if (!cloud) throw new AssetsError('catalog-unavailable', 'cloud catalog is not mounted')
    const managed = cloud.gatewayRows?.()
    if (managed) return { status: 200, body: managed, headers: { 'Cache-Control': 'no-cache' } }
    const file = resolve(cloud.catalogDir, 'index.json')
    const status = statStatus(file, 'file')
    if (status !== 'ok') throw new AssetsError('catalog-not-found', 'cloud catalog index not found')
    return {
      status: 200,
      stream: {
        absolutePath: file,
        mime: 'application/json; charset=utf-8',
        cacheControl: cloud.gatewayEnabled ? 'no-cache' : 'private, max-age=3600',
      },
    }
  }

  /** `GET /omnimux/assets/cloud/media?id=<row id>&which=media|cover` */
  function cloudMediaRoute(url) {
    if (!cloud) throw new AssetsError('catalog-unavailable', 'cloud catalog is not mounted')
    const id = url.searchParams.get('id') || ''
    const which = url.searchParams.get('which') === 'cover' ? 'cover' : 'media'
    const resolved = cloud.resolveRowMedia(id, which,
      url.searchParams.get('variant') || '', url.searchParams.get('revision') || '')
    if (!resolved) throw new AssetsError('cloud-media-unavailable', 'cloud asset media is not available')
    // Remote assets are already public CDN URLs; the browser loads them
    // directly instead of the Host proxying the bytes. Object keys keep the
    // library's original spelling (中文、空格、括号), which is not a legal
    // Location header value: the redirect must carry the percent-encoded form
    // or writeHead throws ERR_INVALID_CHAR and the route reports a fake 500.
    if (resolved.kind === 'remote') {
      let location
      try {
        location = new URL(resolved.url).href
      } catch {
        throw new AssetsError('cloud-media-unavailable', 'cloud asset media is not available')
      }
      return { status: 302, redirect: location,
        headers: cloud.gatewayRows?.() ? { 'Cache-Control': 'no-store' } : undefined }
    }
    return {
      status: 200,
      stream: { absolutePath: resolved.absolutePath, mime: resolved.mime, size: resolved.size },
    }
  }

  /** `POST /omnimux/assets/cloud/save` — copy one cloud asset into the local library. */
  async function cloudSaveRoute(req) {
    if (!cloud) throw new AssetsError('catalog-unavailable', 'cloud catalog is not mounted')
    if (!library) throw new AssetsError('catalog-unavailable', 'local library is not available')
    const problem = jsonBodyProblem(req)
    if (problem) return problem
    const body = /** @type {{ id?: string, name?: string, type?: string, variant?: string, revision?: string }} */ (req.body)
    let refusedForPurpose = false
    const prevRev = typeof library.revision === 'function' ? library.revision() : null
    try {
      const asset = await cloud.saveToLocal(String(body.id ?? ''), {
        name: body.name,
        type: body.type,
        variant: body.variant,
        revision: body.revision,
        signal: req.signal,
        onProgress: req.onProgress,
      })
      const nextRev = typeof library.revision === 'function' ? library.revision() : null
      if (asset && onAssetChanged && (prevRev === null || nextRev !== prevRev)) {
        onAssetChanged('create', asset)
      }
      return { status: 200, body: { asset, lrev: nextRev } }
    } catch (error) {
      if (error?.name === 'AbortError' || req.signal?.aborted) {
        return { status: 499, body: { error: 'aborted', message: 'download canceled' }, aborted: true }
      }
      // 用途拒绝发生在任何暂存动作之前：此时再跑一遍清扫毫无意义，而且会把
      // 别的在途保存当成「崩溃残留」扫掉。
      if (error instanceof AssetsError && (error.code === 'voice-preview-only' || error.code === 'catalog-purpose-denied')) refusedForPurpose = true
      throw error
    } finally {
      if (!refusedForPurpose) {
        // The save already dropped its own staging slice; this bare sweep only
        // collects what a crashed save left behind and never touches a live slice,
        // so a second save running at the same time keeps its staged files.
        cloud.clearStaging()
      }
    }
  }

  /**
   * Reject null (bad JSON) / non-object POST bodies.
   * @param {{ body?: unknown }} req
   * @returns {{ status: number, body: { error: string, message: string } } | null}
   */
  function jsonBodyProblem(req) {
    if (req.body === null) {
      return { status: 400, body: { error: 'invalid-json', message: 'request body is not valid JSON' } }
    }
    if (req.body === undefined || typeof req.body !== 'object' || Array.isArray(req.body)) {
      return { status: 400, body: { error: 'invalid-json', message: 'request body must be a JSON object' } }
    }
    return null
  }

  /**
   * GET /omnimux/assets/state?lrev=<n>&arev=<n>
   * Cheap polling: matching revisions answer `unchanged: true`.
   * `mrev` is accepted as a legacy alias of `lrev`.
   */
  function stateRoute(url) {
    const lrevParam = url.searchParams.has('lrev')
      ? url.searchParams.get('lrev')
      : url.searchParams.get('mrev')
    const hasBoth = lrevParam != null && url.searchParams.has('arev')
    const lrev = hasBoth ? Number(lrevParam) : NaN
    const arev = hasBoth ? Number(url.searchParams.get('arev')) : NaN
    const currentL = library ? library.revision() : mappings.revision()
    const currentA = artifacts.revision()
    if (Number.isFinite(lrev) && Number.isFinite(arev) && lrev === currentL && arev === currentA) {
      return { status: 200, body: { lrev: currentL, mrev: currentL, arev: currentA, unchanged: true } }
    }
    return {
      status: 200,
      body: {
        lrev: currentL,
        mrev: currentL,
        arev: currentA,
        unchanged: false,
        assets: library ? library.list() : [],
        categories: library?.listCategories ? library.listCategories() : [],
        custom_categories: library?.listCustomCategories ? library.listCustomCategories() : [],
        mappings: mappings.list(),
      },
    }
  }

  /**
   * Resolve a user-supplied sub path inside the mapping root, refusing any
   * escape. Both the lexical form and the realpath (symlink-resolved) form
   * must stay under the root — a `..` climb or an escaping symlink throws.
   * @param {string} rootPath mapping real_path (must exist)
   * @param {string} subPath relative path from the client (may be '')
   * @returns {string} absolute in-root directory to scan
   */
  function resolveSubPath(rootPath, subPath) {
    const cleaned = String(subPath ?? '').replace(/^\/+/, '')
    if (cleaned === '') return rootPath
    let rootReal
    try {
      rootReal = realpathSync(rootPath)
    } catch {
      throw new AssetsError('path-not-found', 'mapping root does not exist')
    }
    const resolved = resolve(rootReal, cleaned)
    if (resolved !== rootReal && !resolved.startsWith(rootReal + sep)) {
      throw new AssetsError('path-denied', 'sub path escapes the mapping root')
    }
    let real
    try {
      real = realpathSync(resolved)
    } catch {
      throw new AssetsError('path-not-found', 'sub path does not exist')
    }
    if (real !== rootReal && !real.startsWith(rootReal + sep)) {
      throw new AssetsError('path-denied', 'sub path escapes the mapping root')
    }
    return real
  }

  /**
   * Scan one mapping according to its kind: directories list one level,
   * file-kind mappings yield the file itself.
   * @param {{ id: string, real_path: string, kind?: string }} mapping
   * @param {string} [subPath]
   */
  function scanMapping(mapping, subPath = '') {
    if (mapping.kind === 'file') return scanFile(mapping.real_path)
    const target = resolveSubPath(mapping.real_path, subPath)
    return scanDir(target, { prefix: subPath === '' ? '' : subPath.replace(/^\/+|\/+$/g, '') })
  }

  /**
   * Shared mapping files loader: auto-scan once when no cache exists.
   * @param {string} id
   */
  function loadMappingFiles(id) {
    const mapping = mappings.get(id)
    if (!mapping) throw new AssetsError('mapping-not-found', 'mapping not found')
    const kind = mapping.kind === 'file' ? 'file' : 'directory'
    if (statStatus(mapping.real_path, kind) !== 'ok') {
      return { mapping: mappings.getView(id), files: [] }
    }
    let files = mappings.readScan(id)
    if (files === null) {
      files = scanMapping({ ...mapping, kind })
      mappings.writeScan(id, files)
      mappings.touchScan(id)
    }
    return { mapping: mappings.getView(id), files }
  }

  /**
   * `POST /omnimux/assets/library/reveal` — show one library entry in the
   * platform file manager.
   *
   * The path is resolved by the library store, which enforces the same
   * containment rules as the preview route, so a request can never point the
   * file manager at anything outside the asset's own file root. A file is
   * revealed in place (`-R` selects it); a directory is opened directly.
   * @param {{ id?: unknown, file?: unknown, path?: unknown }} body
   */
  async function revealRoute(body) {
    if (!library) throw new AssetsError('catalog-unavailable', 'local library is not available')
    const target = library.resolveEntryPath(
      String(body.id ?? ''),
      String(body.file ?? ''),
      String(body.path ?? ''),
    )
    if ((deps.platform ?? process.platform) !== 'darwin') {
      throw new AssetsError('reveal-unsupported', 'opening the file location is only supported on macOS')
    }
    try {
      await (deps.run ?? runNative)(
        '/usr/bin/open',
        target.isDirectory ? ['--', target.absolutePath] : ['-R', '--', target.absolutePath],
      )
    } catch {
      throw new AssetsError('reveal-failed', 'could not open the file location')
    }
    return { status: 200, body: { path: target.absolutePath, isDirectory: target.isDirectory } }
  }

  /**
   * @param {{ method: string, url: string, origin?: string, referer?: string, secFetchSite?: string, body?: unknown }} req
   * @returns {Promise<{ status: number, body: unknown }>}
   */
  async function dispatch(req) {
    try {
      const url = new URL(req.url, 'http://127.0.0.1')
      const method = (req.method || 'GET').toUpperCase()
      const path = url.pathname

      if (method === 'POST') {
        try {
          assertLocalWrite(req)
        } catch {
          return { status: 403, body: { error: 'not-local', message: 'cross-origin write refused' } }
        }
      }

      if (method === 'GET' && path === '/omnimux/assets/state') {
        return stateRoute(url)
      }

      // ---- cloud assets -------------------------------------------------
      if (cloud && path.startsWith('/omnimux/assets/cloud/')) await cloud.readyGatewayCache?.()
      if (cloud && method === 'GET' && CLOUD_MANIFEST_PATHS.has(path)) {
        return {
          status: 200,
          body: cloud.getManifest(),
          headers: { 'Cache-Control': cloud.gatewayEnabled ? 'no-cache' : 'private, max-age=3600' },
        }
      }

      if (cloud && method === 'GET' && CLOUD_INDEX_PATHS.has(path)) {
        return cloudIndexRoute()
      }

      // `/omnimux/assets/cloud/search?q=&category=character&dims=1female`
      //
      // A search is narrowed by the dimension chips as well as by the query
      // text: typing a name after picking 女性 must not surface a male row, so
      // the selection rides along with the needle.
      if (cloud && method === 'GET' && path === '/omnimux/assets/cloud/search') {
        assertCatalogVersion(url.searchParams.get('version'))
        return {
          status: 200,
          body: cloud.search({
            q: url.searchParams.get('q') || '',
            category: url.searchParams.get('category') || '',
            subCategory: url.searchParams.get('sub_category') || '',
            mediaType: url.searchParams.get('media_type') || '',
            usage: url.searchParams.get('usage') || '',
            includeFacets: url.searchParams.get('include_facets') === '1' || url.searchParams.get('include_facets') === 'true',
            dims: url.searchParams.getAll('dims'),
            limit: url.searchParams.get('limit'),
            offset: url.searchParams.get('offset'),
          }),
        }
      }

      // `/omnimux/assets/cloud/filter?dims=<token,token>&limit=&offset=`
      //
      // 角色's eight dimensions describe far more combinations than the catalog
      // should carry as files, so a filtered page is answered from the index the
      // Host already holds. The response is the same page envelope a shard file
      // is, so the client's pager does not know the difference.
      if (cloud && method === 'GET' && path === '/omnimux/assets/cloud/filter') {
        assertCatalogVersion(url.searchParams.get('version'))
        return {
          status: 200,
          body: cloud.filter({
            shuffleSeed: catalogShuffleSeed(url.searchParams),
            dims: url.searchParams.getAll('dims'),
            limit: url.searchParams.get('limit'),
            offset: url.searchParams.get('offset'),
          }),
        }
      }

      if (cloud && method === 'GET' && path === '/omnimux/assets/cloud/resolve') {
        const id = url.searchParams.get('id') || ''
        const variant = url.searchParams.get('variant') || ''
        const revision = url.searchParams.get('revision') || ''
        const usage = url.searchParams.get('usage') || ''
        const creativeUsages = ['scene', 'costume', 'style', 'hair', 'pose', 'portrait', 'animal', 'furniture', 'accessory']
        if (!revision || !creativeUsages.includes(usage)) {
          throw new AssetsError('catalog-purpose-denied', 'a catalog revision and an approved use are required')
        }
        const media = await cloud.resolveCloudMedia(id, 'media', variant, revision, usage)
        return { status: 200, body: media, headers: { 'Cache-Control': 'no-store' } }
      }

      if (cloud && method === 'GET' && path === '/omnimux/assets/cloud/style-prompt') {
        const id = url.searchParams.get('id') || ''
        const revision = url.searchParams.get('revision') || ''
        const variant = url.searchParams.get('variant') || ''
        const promptText = await cloud.readStylePrompt(id, revision, variant)
        return { status: 200, body: { promptText }, headers: { 'Cache-Control': 'no-store' } }
      }

      if (cloud && method === 'GET' && path === '/omnimux/assets/cloud/share') {
        const id = url.searchParams.get('id') || ''
        const variant = url.searchParams.get('variant') || ''
        const revision = url.searchParams.get('revision') || ''
        if (cloud.gatewayEnabled && !revision) {
          throw new AssetsError('catalog-purpose-denied', 'a catalog revision is required')
        }
        const media = await cloud.resolveCloudMedia(id, 'media', variant, revision, 'share')
        return { status: 200, body: media, headers: { 'Cache-Control': 'no-store' } }
      }

      if (cloud && method === 'POST' && path === '/omnimux/assets/cloud/share-local') {
        const problem = jsonBodyProblem(req)
        if (problem) return problem
        const body = /** @type {{ id?: string, variant?: string, revision?: string }} */ (req.body)
        try {
          const media = await cloud.materializeShareMedia(String(body.id ?? ''), {
            variant: typeof body.variant === 'string' ? body.variant : '',
            revision: typeof body.revision === 'string' ? body.revision : '',
            signal: req.signal,
          })
          return { status: 200, body: media, headers: { 'Cache-Control': 'no-store' } }
        } catch (error) {
          if (error?.name === 'AbortError' || req.signal?.aborted) {
            return { status: 499, body: { error: 'aborted', message: 'share download canceled' }, aborted: true }
          }
          throw error
        }
      }

      if (cloud && (method === 'GET' || method === 'HEAD') && path === '/omnimux/assets/cloud/share-local/file') {
        const key = url.searchParams.get('key') || ''
        const file = await cloud.readShareCacheEntry(key)
        return {
          status: 200,
          stream: {
            absolutePath: file.absolutePath,
            mime: file.mime,
            size: file.size,
            sandbox: true,
            cacheControl: 'private, max-age=300',
          },
        }
      }

      if (cloud && method === 'GET' && path === '/omnimux/assets/cloud/media') {
        return cloudMediaRoute(url)
      }

      if (cloud && method === 'GET' && path.startsWith('/omnimux/assets/cloud/')) {
        return await cloudPageRoute(path, url.searchParams)
      }

      if (method === 'POST' && path === '/omnimux/assets/cloud/save') {
        return await cloudSaveRoute(req)
      }

      // ---- quick prompts ------------------------------------------------
      if (quickPrompts && method === 'GET' && path === '/omnimux/assets/quick-prompts') {
        if (url.searchParams.get('format') === 'export') {
          const exported = await quickPrompts.exportData()
          return {
            status: 200,
            rawJson: exported,
            headers: {
              'Content-Disposition': 'attachment; filename="omnimux-quick-prompts.json"',
            },
          }
        }
        const data = await quickPrompts.load()
        return { status: 200, rawJson: data }
      }

      if (quickPrompts && method === 'POST' && path === '/omnimux/assets/quick-prompts') {
        const problem = jsonBodyProblem(req)
        if (problem) return problem
        const body = /** @type {Record<string, any>} */ (req.body)
        const action = String(body.action ?? '').trim()
        if (action === 'upsert') {
          const res = await quickPrompts.upsertItem({
            id: body.id,
            title: body.title,
            group: body.group,
            pinned: body.pinned,
            content: body.content,
          })
          return { status: 200, rawJson: { ok: true, ...res } }
        }
        if (action === 'delete') {
          if (body.confirm !== true) {
            throw new AssetsError('confirmation-required', 'deleting a quick prompt requires confirm=true')
          }
          const res = await quickPrompts.deleteItem(body.id)
          return { status: 200, rawJson: { ok: true, ...res } }
        }
        if (action === 'toggle_pin') {
          const res = await quickPrompts.togglePin(body.id, body.pinned)
          return { status: 200, rawJson: { ok: true, ...res } }
        }
        if (action === 'move') {
          const res = await quickPrompts.moveItem(body.id, body.direction)
          return { status: 200, rawJson: { ok: true, ...res } }
        }
        if (action === 'set_ui') {
          const res = await quickPrompts.setUiState({ collapsed: body.collapsed })
          return { status: 200, rawJson: { ok: true, ...res } }
        }
        if (action === 'import') {
          const mode = body.mode === 'replace' ? 'replace' : 'merge'
          if (mode === 'replace' && body.confirm !== true) {
            throw new AssetsError('confirmation-required', 'replace import requires confirm=true')
          }
          const res = await quickPrompts.importData(body.data, { mode })
          return { status: 200, rawJson: res }
        }
        throw new AssetsError('invalid-json', 'action must be upsert, delete, toggle_pin, move, set_ui, or import')
      }

      // ---- local library ------------------------------------------------
      if (library && method === 'GET' && path === '/omnimux/assets/categories') {
        return {
          status: 200,
          body: {
            lrev: library.revision(),
            categories: library.listCategories(),
            custom_categories: library.listCustomCategories(),
          },
        }
      }

      if (library && method === 'POST' && path === '/omnimux/assets/categories') {
        const problem = jsonBodyProblem(req)
        if (problem) return problem
        const body = /** @type {{ action?: string, id?: string, name?: string, confirm?: boolean }} */ (req.body)
        const action = String(body.action ?? '').trim()
        if (action === 'create') {
          const category = library.addCustomCategory(body.name)
          if (onAssetChanged) onAssetChanged('update', { id: category.id, type: category.id })
          return {
            status: 200,
            body: {
              category,
              categories: library.listCategories(),
              custom_categories: library.listCustomCategories(),
              lrev: library.revision(),
            },
          }
        }
        if (action === 'rename') {
          const category = library.renameCustomCategory(body.id, body.name)
          if (onAssetChanged) onAssetChanged('update', { id: category.id, type: category.id })
          return {
            status: 200,
            body: {
              category,
              categories: library.listCategories(),
              custom_categories: library.listCustomCategories(),
              lrev: library.revision(),
            },
          }
        }
        if (action === 'delete') {
          if (body.confirm !== true) {
            throw new AssetsError('confirmation-required', 'deleting a custom category requires confirm=true')
          }
          const deleted = library.removeCustomCategory(body.id)
          if (onAssetChanged) onAssetChanged('update', { id: deleted.id, type: 'custom' })
          return {
            status: 200,
            body: {
              id: deleted.id,
              reassignedCount: deleted.reassignedCount,
              categories: library.listCategories(),
              custom_categories: library.listCustomCategories(),
              lrev: library.revision(),
            },
          }
        }
        throw new AssetsError('invalid-json', 'action must be create, rename, or delete')
      }

      if (library && method === 'GET' && path === '/omnimux/assets/library') {
        const type = url.searchParams.get('type') || ''
        const query = url.searchParams.get('q') || ''
        return {
          status: 200,
          body: {
            lrev: library.revision(),
            assets: library.list({ type, query }),
            categories: library.listCategories ? library.listCategories() : [],
            custom_categories: library.listCustomCategories ? library.listCustomCategories() : [],
          },
        }
      }

      if (library && method === 'GET' && path === '/omnimux/assets/library/detail') {
        const id = url.searchParams.get('id') || ''
        const asset = library.getView(id)
        if (!asset) throw new AssetsError('asset-not-found', 'asset not found')
        return { status: 200, body: { asset } }
      }

      if (library && method === 'GET' && path === '/omnimux/assets/library/files') {
        const id = url.searchParams.get('id') || ''
        const fileId = url.searchParams.get('file') || ''
        const subPath = url.searchParams.get('path') || ''
        const listed = library.listFileEntries(id, fileId, subPath)
        return { status: 200, body: listed }
      }

      if (library && (method === 'GET' || method === 'HEAD') && path === '/omnimux/assets/library/preview') {
        const id = url.searchParams.get('id') || ''
        const fileId = url.searchParams.get('file') || ''
        const subPath = url.searchParams.get('path') || ''
        const preview = library.resolvePreview(id, fileId, subPath)
        const width = parseThumbWidth(url.searchParams.get('w'))
        if (width) {
          const stream = await maybeThumbnailStream(preview, url, req.signal, 'private, max-age=86400')
          if (stream === null || req.signal?.aborted) {
            return { status: 499, aborted: true }
          }
          return { status: 200, stream }
        }
        return { status: 200, stream: preview }
      }

      if (library && method === 'GET' && path === '/omnimux/assets/library/text') {
        const id = url.searchParams.get('id') || ''
        const fileId = url.searchParams.get('file') || ''
        const subPath = url.searchParams.get('path') || ''
        const doc = await library.readTextFile(id, fileId, subPath)
        return {
          status: 200,
          text: doc.content,
          headers: {
            'ETag': doc.etag,
            'X-Asset-Text-Editable': doc.editable ? 'true' : 'false',
            'X-Asset-Text-Mtime': doc.mtime,
            'X-Asset-Text-Size': String(doc.size),
            'X-Asset-Text-Name': safeEncodeHeaderValue(doc.name),
            'X-Asset-Text-Path': safeEncodeHeaderValue(doc.relativePath),
            'X-Asset-Text-Ext': doc.ext,
            'X-Asset-Text-Markdown': doc.isMarkdown ? 'true' : 'false',
          },
        }
      }

      if (library && method === 'POST' && path === '/omnimux/assets/library/text') {
        const problem = jsonBodyProblem(req)
        if (problem) return problem
        const body = /** @type {{ id?: unknown, file?: unknown, path?: unknown, content?: unknown, expectedEtag?: unknown, force?: unknown }} */ (req.body)
        const saved = await library.writeTextFile(
          String(body.id ?? ''),
          String(body.file ?? ''),
          String(body.path ?? ''),
          {
            content: body.content,
            expectedEtag: body.expectedEtag,
            force: body.force === true,
          },
        )
        if (saved.asset && onAssetChanged) onAssetChanged('update', saved.asset)
        return {
          status: 200,
          body: {
            ok: true,
            etag: saved.etag,
            size: saved.size,
            mtime: saved.mtime,
            lrev: saved.lrev,
          },
        }
      }

      if (library && method === 'GET' && path === '/omnimux/assets/library/text/versions') {
        if (!textVersions) throw new AssetsError('catalog-unavailable', 'text version store is not mounted')
        const id = url.searchParams.get('id') || ''
        const fileId = url.searchParams.get('file') || ''
        const subPath = url.searchParams.get('path') || ''
        const target = await library.resolveTextTarget(id, fileId, subPath)
        const versions = await textVersions.listSnapshots(target.stored.id, target.file.id, target.subPath)
        return { status: 200, body: { versions } }
      }

      if (library && method === 'GET' && path === '/omnimux/assets/library/text/version') {
        if (!textVersions) throw new AssetsError('catalog-unavailable', 'text version store is not mounted')
        const id = url.searchParams.get('id') || ''
        const fileId = url.searchParams.get('file') || ''
        const subPath = url.searchParams.get('path') || ''
        const versionId = url.searchParams.get('versionId') || ''
        const target = await library.resolveTextTarget(id, fileId, subPath)
        const snapshot = await textVersions.getSnapshot(target.stored.id, target.file.id, target.subPath, versionId)
        return {
          status: 200,
          text: snapshot.content,
          headers: {
            'X-Asset-Version-Id': snapshot.id,
            'X-Asset-Version-Name': safeEncodeHeaderValue(snapshot.name),
            'X-Asset-Version-Timestamp': String(snapshot.timestamp),
            'X-Asset-Version-Source': snapshot.source,
          },
        }
      }

      if (library && method === 'POST' && path === '/omnimux/assets/library/text/versions') {
        if (!textVersions) throw new AssetsError('catalog-unavailable', 'text version store is not mounted')
        const problem = jsonBodyProblem(req)
        if (problem) return problem
        const body = /** @type {{ id?: unknown, file?: unknown, path?: unknown, name?: unknown, content?: unknown, source?: unknown }} */ (req.body)
        const target = await library.resolveTextTarget(
          String(body.id ?? ''),
          String(body.file ?? ''),
          String(body.path ?? ''),
        )
        if (!target.editable) {
          throw new AssetsError('path-denied', 'cannot snapshot a read-only file outside managed vault')
        }
        const version = await textVersions.createSnapshot(target.stored.id, target.file.id, target.subPath, {
          name: body.name,
          content: body.content,
          source: body.source,
        })
        return { status: 200, body: { ok: true, version } }
      }

      if (library && method === 'POST' && path === '/omnimux/assets/library/text/versions/revert') {
        if (!textVersions) throw new AssetsError('catalog-unavailable', 'text version store is not mounted')
        const problem = jsonBodyProblem(req)
        if (problem) return problem
        const body = /** @type {{ id?: unknown, file?: unknown, path?: unknown, versionId?: unknown, expectedEtag?: unknown, force?: unknown }} */ (req.body)
        const target = await library.resolveTextTarget(
          String(body.id ?? ''),
          String(body.file ?? ''),
          String(body.path ?? ''),
        )
        if (!target.editable) {
          throw new AssetsError('path-denied', 'file is outside the managed assets vault and cannot be modified')
        }
        const snapshot = await textVersions.getSnapshot(
          target.stored.id,
          target.file.id,
          target.subPath,
          String(body.versionId ?? ''),
        )
        const saved = await library.writeTextFile(target.stored.id, target.file.id, target.subPath, {
          content: snapshot.content,
          expectedEtag: body.expectedEtag,
          force: body.force === true,
        })
        const revertRecord = await textVersions.createSnapshot(target.stored.id, target.file.id, target.subPath, {
          name: `回滚自「${snapshot.name}」`,
          content: snapshot.content,
          source: 'revert',
        })
        if (saved.asset && onAssetChanged) onAssetChanged('update', saved.asset)
        return {
          status: 200,
          body: {
            ok: true,
            version: revertRecord,
            etag: saved.etag,
            size: saved.size,
            mtime: saved.mtime,
            lrev: saved.lrev,
          },
        }
      }

      if (library && method === 'POST' && path === '/omnimux/assets/library/text/versions/delete') {
        if (!textVersions) throw new AssetsError('catalog-unavailable', 'text version store is not mounted')
        const problem = jsonBodyProblem(req)
        if (problem) return problem
        const body = /** @type {{ id?: unknown, file?: unknown, path?: unknown, versionId?: unknown }} */ (req.body)
        const target = await library.resolveTextTarget(
          String(body.id ?? ''),
          String(body.file ?? ''),
          String(body.path ?? ''),
        )
        if (!target.editable) {
          throw new AssetsError('path-denied', 'cannot delete snapshots for a read-only file outside managed vault')
        }
        const result = await textVersions.deleteSnapshot(
          target.stored.id,
          target.file.id,
          target.subPath,
          String(body.versionId ?? ''),
        )
        return { status: 200, body: result }
      }

      if (library && method === 'POST' && path === '/omnimux/assets/library/reveal') {
        const problem = jsonBodyProblem(req)
        if (problem) return problem
        const body = /** @type {{ id?: unknown, file?: unknown, path?: unknown }} */ (req.body)
        return await revealRoute(body)
      }

      if (library && method === 'POST' && path === '/omnimux/assets/library') {
        const problem = jsonBodyProblem(req)
        if (problem) return problem
        const body = /** @type {{ name?: string, type?: string, description?: string, tags?: unknown, files?: unknown, artifact_id?: unknown, source?: unknown }} */ (req.body)
        if (Object.hasOwn(body, 'artifact_id') && body.artifact_id !== undefined) {
          const promoted = await promoter.promoteArtifact(body)
          return {
            status: 200,
            body: {
              asset: promoted.asset,
              lrev: promoted.lrev,
              ...(promoted.alreadyPromoted ? { already_promoted: true } : {}),
            },
          }
        }
        const manualBody = typeof body.source === 'string' && body.source.trim().toLowerCase().startsWith('artifact:')
          ? { ...body, source: undefined }
          : body
        const asset = await library.add(manualBody, { prepareFiles: files => sources.prepare(files, req) })
        if (asset && onAssetChanged) onAssetChanged('create', asset)
        return { status: 200, body: { asset, lrev: library.revision() } }
      }

      if (library && method === 'POST' && path === '/omnimux/assets/library/update') {
        const problem = jsonBodyProblem(req)
        if (problem) return problem
        const body = /** @type {{ id?: string, name?: string, type?: string, description?: string, tags?: unknown, files?: unknown }} */ (req.body)
        const id = String(body.id ?? '')
        const asset = await library.update(id, body, { prepareFiles: files => sources.prepare(files, req) })
        if (asset && onAssetChanged) onAssetChanged('update', asset)
        return { status: 200, body: { asset, lrev: library.revision() } }
      }

      if (library && method === 'POST' && path === '/omnimux/assets/library/delete') {
        const problem = jsonBodyProblem(req)
        if (problem) return problem
        const body = /** @type {{ id?: string }} */ (req.body)
        const removedId = String(body.id ?? '')
        const existing = library.get?.(removedId)
        const { raw, trashedId } = await moveLocalAssetToTrash({
          assetTrash: deps.getService?.('assetTrash'),
          library,
          paths: paths ?? library?.paths,
          id: removedId,
        })
        library.remove(raw.id)
        promoter.notifyAssetDeleted(raw.id)
        if (existing && onAssetChanged) {
          onAssetChanged('delete', { id: existing.id || raw.id, type: existing.type || 'custom' })
        } else if (onAssetChanged) {
          onAssetChanged('delete', { id: raw.id, type: raw.type || 'custom' })
        }
        return { status: 200, body: { lrev: library.revision(), trashedId } }
      }

      if (method === 'POST' && path === '/omnimux/assets/mappings') {
        const problem = jsonBodyProblem(req)
        if (problem) return problem
        const body = /** @type {{ path?: string, name?: string }} */ (req.body)
        const mapping = mappings.add(body.path, body.name)
        return { status: 200, body: { mapping: mappings.getView(mapping.id) } }
      }

      if (method === 'POST' && path === '/omnimux/assets/mappings/rename') {
        const problem = jsonBodyProblem(req)
        if (problem) return problem
        const body = /** @type {{ id?: string, name?: string }} */ (req.body)
        mappings.rename(String(body.id ?? ''), body.name)
        return { status: 200, body: { mapping: mappings.getView(String(body.id ?? '')) } }
      }

      if (method === 'POST' && path === '/omnimux/assets/mappings/delete') {
        const problem = jsonBodyProblem(req)
        if (problem) return problem
        const body = /** @type {{ id?: string }} */ (req.body)
        // Only drops the registry record; never touches real files.
        mappings.remove(String(body.id ?? ''))
        return { status: 200, body: { mrev: mappings.revision() } }
      }

      if (method === 'POST' && path === '/omnimux/assets/mappings/rescan') {
        const problem = jsonBodyProblem(req)
        if (problem) return problem
        const body = /** @type {{ id?: string }} */ (req.body)
        const id = String(body.id ?? '')
        const mapping = mappings.get(id)
        if (!mapping) throw new AssetsError('mapping-not-found', 'mapping not found')
        const kind = mapping.kind === 'file' ? 'file' : 'directory'
        if (statStatus(mapping.real_path, kind) !== 'ok') {
          return { status: 200, body: { mapping: mappings.getView(id), files: [] } }
        }
        const files = scanMapping({ ...mapping, kind })
        mappings.writeScan(id, files)
        mappings.touchScan(id)
        return { status: 200, body: { mapping: mappings.getView(id), files } }
      }

      if (method === 'POST' && path === '/omnimux/assets/pick') {
        const problem = jsonBodyProblem(req)
        if (problem) return problem
        const body = /** @type {{ kind?: string }} */ (req.body)
        const kind = body.kind === 'file' ? 'file' : 'directory'
        const result = await picker(kind)
        const paths = Array.isArray(result?.paths)
          ? result.paths.filter((row) => typeof row === 'string' && row !== '')
          : (typeof result?.path === 'string' && result.path !== '' ? [result.path] : [])
        await sources.remember(paths, req)
        return { status: 200, body: { path: paths[0] ?? result?.path ?? null, paths } }
      }

      if (method === 'GET' && path === '/omnimux/assets/mappings/files') {
        const id = url.searchParams.get('id') || ''
        const subPath = url.searchParams.get('path') || ''
        if (subPath === '') {
          const result = loadMappingFiles(id)
          return { status: 200, body: result }
        }
        // Sub-directory drill-down: scanned live, never cached at top level.
        const mapping = mappings.get(id)
        if (!mapping) throw new AssetsError('mapping-not-found', 'mapping not found')
        if (mapping.kind === 'file') throw new AssetsError('path-not-dir', 'file mappings have no sub directories')
        // Root may have been deleted/moved after mounting: answer like the
        // top-level loader (invalid view + empty list) instead of a 500.
        if (statStatus(mapping.real_path, 'directory') !== 'ok') {
          return { status: 200, body: { mapping: mappings.getView(id), files: [] } }
        }
        const files = scanMapping({ ...mapping, kind: 'directory' }, subPath)
        return { status: 200, body: { mapping: mappings.getView(id), files, path: subPath } }
      }

      if (method === 'GET' && path === '/omnimux/assets/artifacts') {
        const type = url.searchParams.get('type') || ''
        const rawArev = url.searchParams.get('arev')
        const arev = rawArev !== null && rawArev.trim() !== '' ? Number(rawArev) : NaN
        const hasLrevParam = url.searchParams.has('lrev')
        const rawLrev = hasLrevParam ? url.searchParams.get('lrev') : null
        const lrev = rawLrev !== null && rawLrev.trim() !== '' ? Number(rawLrev) : NaN
        const currentA = artifacts.revision()
        const currentL = typeof library?.revision === 'function' ? library.revision() : 0
        const libraryUnchanged = hasLrevParam
          ? (Number.isFinite(lrev) && lrev === currentL)
          : currentL === 0
        if (Number.isFinite(arev) && arev === currentA && libraryUnchanged) {
          return { status: 200, body: { arev: currentA, lrev: currentL, unchanged: true } }
        }
        return {
          status: 200,
          body: {
            arev: currentA,
            lrev: currentL,
            artifacts: artifacts.list(type ? { type } : {}).map((row) => ({
              ...row,
              promoted: Boolean(promoter.findPromotedArtifact(row.id)),
            })),
          },
        }
      }

      if (method === 'GET' && path === '/omnimux/assets/artifacts/detail') {
        const id = url.searchParams.get('id') || ''
        const artifact = artifacts.get(id)
        if (!artifact) throw new AssetsError('artifact-not-found', 'artifact not found')
        return { status: 200, body: { artifact } }
      }

      if ((method === 'GET' || method === 'HEAD') && path === '/omnimux/assets/artifacts/preview') {
        const id = url.searchParams.get('id') || ''
        const artifact = artifacts.get(id)
        if (!artifact) throw new AssetsError('artifact-not-found', 'artifact not found')
        const absPath = paths?.dir ? resolve(paths.dir, artifact.content_ref) : ''
        const width = parseThumbWidth(url.searchParams.get('w'))
        const contentTag = createHash('sha256').update(String(artifact.content_ref)).digest('hex').slice(0, 24)
        const origEtag = `"art-${contentTag}"`
        const wantsThumb = Boolean(
          width
          && isThumbnailableImageMime(artifact.mime)
          && !(Number.isFinite(artifact.size) && artifact.size <= THUMB_MIN_SOURCE_BYTES),
        )
        const baseStream = {
          absolutePath: absPath,
          mime: artifact.mime,
          size: artifact.size,
          etag: origEtag,
          cacheControl: 'private, max-age=31536000, immutable',
        }
        if (!wantsThumb) {
          if (isPreviewNotModified(req, origEtag)) {
            return { status: 304, stream: baseStream }
          }
          return { status: 200, stream: baseStream }
        }
        const thumbEtag = `"art-${contentTag}-w${width}"`
        if (isPreviewNotModified(req, thumbEtag)) {
          return {
            status: 304,
            stream: {
              ...baseStream,
              etag: thumbEtag,
              cacheControl: 'private, max-age=31536000, immutable',
            },
          }
        }
        const fallbackStream = {
          ...baseStream,
          etag: origEtag,
          cacheControl: 'private, max-age=300',
        }
        const stream = await maybeThumbnailStream(
          fallbackStream,
          url,
          req.signal,
          'private, max-age=31536000, immutable',
          thumbEtag,
        )
        if (stream === null || req.signal?.aborted) {
          return { status: 499, aborted: true }
        }
        return { status: 200, stream }
      }

      return { status: 404, body: { error: 'not-found', message: 'unknown route' } }
    } catch (error) {
      if (error instanceof AssetsError || isPickerCode(error)) {
        const extra = error && typeof error === 'object' && typeof error.currentEtag === 'string'
          ? { currentEtag: error.currentEtag }
          : {}
        return {
          status: STATUS_BY_CODE[error.code] ?? 400,
          body: { error: error.code, message: error.message, ...extra },
        }
      }
      return { status: 500, body: { error: 'internal', message: messageOf(error) } }
    }
  }

  return { dispatch }
}

/**
 * Mount the assets prefix on the official webServer seat.
 * @param {{ register: (route: { kind: string, path: string, handler: Function }) => () => void }} webServer
 * @param {{ dispatch: (req: object) => Promise<{ status: number, body: unknown }> }} dispatcher
 * @returns {() => void} disposer
 */
export function registerAssetsRoutes(webServer, dispatcher, deps = {}) {
  const dispose = webServer.register({
    kind: 'prefix',
    path: '/omnimux/assets',
    auth: 'required',
    async handler(req, res, peer) {
      try {
        const rejection = hostRequestRejection(req, deps.getConnection, peer)
        if (rejection !== undefined) {
          sendJson(res, rejection, { error: 'request-denied', message: 'Host authentication required' })
          return
        }
        const method = (req.method || 'GET').toUpperCase()
        const body = method === 'POST' ? await readJsonBody(req) : undefined
        const reqUrl = req.url || '/omnimux/assets/state'
        const pathname = new URL(reqUrl, 'http://127.0.0.1').pathname
        const wantsProgress = method === 'POST'
          && pathname === '/omnimux/assets/cloud/save'
          && String(header(req, 'accept') || '').includes('application/x-ndjson')
        const abortController = new AbortController()
        const onAborted = () => {
          if (!abortController.signal.aborted) abortController.abort()
        }
        const onClose = () => {
          if (!res.writableEnded && !abortController.signal.aborted) abortController.abort()
        }
        req.on?.('aborted', onAborted)
        res.on?.('close', onClose)
        let ndjsonStarted = false
        const writeNdjsonLine = (payload) => {
          if (res.writableEnded || res.destroyed) return
          const line = JSON.stringify(payload)
          if (serializedJsonContainsSecret(line)) return
          if (!ndjsonStarted) {
            ndjsonStarted = true
            res.writeHead(200, {
              'Content-Type': 'application/x-ndjson; charset=utf-8',
              'X-Content-Type-Options': 'nosniff',
              'Cache-Control': 'no-store',
            })
          }
          res.write(`${line}\n`)
        }
        const result = await (() => dispatcher.dispatch({
          method,
          url: reqUrl,
          headers: {
            ...(header(req, 'if-none-match') ? { 'if-none-match': header(req, 'if-none-match') } : {}),
            ...(header(req, 'range') ? { range: header(req, 'range') } : {}),
          },
          origin: header(req, 'origin'),
          referer: header(req, 'referer'),
          secFetchSite: header(req, 'sec-fetch-site'),
          host: header(req, 'host'),
          secure: Boolean(req.socket?.encrypted),
          peer,
          signal: abortController.signal,
          onProgress: wantsProgress ? ({ loaded, total }) => {
            writeNdjsonLine({ type: 'progress', loaded, total })
          } : undefined,
          // The Host can assign several web sessions to the same browser peer.
          selectionScope: method === 'POST' ? createHash('sha256').update(header(req, 'cookie') ?? '').digest('hex') : undefined,
          takeSelectedFiles: paths => webServer.takeSelectedFiles?.(req, paths),
          body,
        }).finally(() => {
          req.off?.('aborted', onAborted)
          res.off?.('close', onClose)
        }))()
        if (res.writableEnded || res.destroyed) return
        if (result.aborted) return
        if (ndjsonStarted) {
          if (result.status >= 200 && result.status < 300) {
            writeNdjsonLine({ type: 'done', ...(result.body && typeof result.body === 'object' ? result.body : {}) })
          } else {
            writeNdjsonLine({ type: 'error', status: result.status, ...(result.body && typeof result.body === 'object' ? result.body : {}) })
          }
          if (!res.writableEnded && !res.destroyed) res.end()
          return
        }
        if (result.redirect) {
          res.writeHead(result.status ?? 302, {
            Location: result.redirect,
            'Cache-Control': 'private, max-age=3600',
            ...result.headers,
          })
          res.end()
          return
        }
        if (result.stream) {
          sendPreview(res, result.status, result.stream, req)
          return
        }
        if (typeof result.text === 'string') {
          sendText(res, result.status, result.text, result.headers)
          return
        }
        if (Object.hasOwn(result, 'rawJson')) {
          sendRawJson(res, result.status, result.rawJson, result.headers)
          return
        }
        sendJson(res, result.status, result.body, result.headers)
      } catch (error) {
        if (error instanceof AssetsError) {
          sendJson(res, STATUS_BY_CODE[error.code] ?? 400, { error: error.code, message: error.message })
          return
        }
        sendJson(res, 500, { error: 'internal', message: 'internal error' })
      }
    },
  })
  return () => {
    dispose()
  }
}
