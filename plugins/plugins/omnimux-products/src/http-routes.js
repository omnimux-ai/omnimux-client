/**
 * ProductsDispatcher: one request in, one result out.
 *
 * Writes (POST / PUT / DELETE) all run assertLocalWrite. Assets only
 * gated POST — do not copy that shortcut.
 */
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { lstat, realpath, stat } from 'node:fs/promises'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { createDraftMediaRegistry } from './draft-media.js'
import { SECRET_PATTERN } from './errors.js'
import { LinkImportError, importProductFromUrl } from './link-importer.js'
import { PRODUCT_KINDS, listViewOf, ProductsError } from './library.js'
import {
  cleanupRemovedManagedMedia,
  copyProductMediaList,
  ingestLocalMediaEntry,
  isAssetRefItem,
  isManagedMediaPath,
} from './local-media-ingest.js'
import { createTopicService } from './topic-service.js'
import { moveProductToTrash } from './trash.js'
import { normalizeImportUrl } from './page-source-fetcher.js'
import { mediaDirOf } from './paths.js'
import {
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

const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]', '::1'])
const PREFIX = '/omnimux/products'
const MAX_JSON_BODY_BYTES = 4 * 1024 * 1024

const STATUS_BY_CODE = {
  'invalid-json': 400,
  'path-not-found': 400,
  'path-unsupported': 400,
  'name-required': 400,
  'name-invalid': 400,
  'kind-invalid': 400,
  'text-too-long': 400,
  'categories-invalid': 400,
  'media-invalid': 400,
  'media-path-invalid': 400,
  'media-path-unavailable': 400,
  'media-too-large': 413,
  'disk-space-insufficient': 413,
  'payload-too-large': 413,
  'unsupported-media-type': 415,
  'path-denied': 403,
  'content-required': 400,
  'brand-strategy-invalid': 400,
  'invalid-url': 400,
  'link-import-empty': 422,
  'link-import-failed': 502,
  'link-import-aborted': 499,
  'library-corrupt': 500,
  'picker-invalid-kind': 400,
  'picker-unsupported': 501,
  'picker-failed': 500,
  'picker-unavailable': 503,
  'product-not-found': 404,
  'draft-media-not-found': 404,
  'asset-library-unavailable': 503,
  'asset-not-found': 404,
  'asset-file-not-found': 404,
  'file-not-text': 400,
  'file-too-large': 413,
  'path-not-dir': 400,
  'folder-too-large': 413,
  'name-conflict': 409,
  'topic-not-found': 404,
  'topic-conflict': 409,
  'topic-product-busy': 409,
  'topic-store-corrupt': 500,
  'topic-storage-failed': 500,
  'topic-unavailable': 503,
  'topic-model-failed': 502,
  'topic-search-failed': 502,
  'trash-unavailable': 503,
  'not-local': 403,
}

function pipePreviewStream(res, absolutePath, range = undefined) {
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
 * Read-only media stream with ETag/304, HTTP Range (206 / 416), and HEAD support. Never writes user files.
 * @param {import('node:http').ServerResponse} res
 * @param {number} status
 * @param {{ absolutePath: string, mime: string, size?: number, mtimeMs?: number, etag?: string, cacheControl?: string }} stream
 * @param {{ method?: string, headers?: Record<string, string | string[] | undefined> }} [req]
 */
export function sendPreview(res, status, stream, req = undefined) {
  const etag = buildPreviewEtag(stream)
  const cacheControl = stream.cacheControl || 'private, max-age=300'
  const baseHeaders = {
    'Content-Type': stream.mime,
    'X-Content-Type-Options': 'nosniff',
    'Cross-Origin-Resource-Policy': 'same-origin',
    'Content-Security-Policy': "sandbox; default-src 'none'",
    ...(stream.mime.split(';')[0].trim().toLowerCase() === 'image/svg+xml'
      ? { 'Content-Disposition': 'attachment' }
      : {}),
    'Cache-Control': cacheControl,
    ...(etag ? { ETag: etag } : {}),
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
      pipePreviewStream(res, stream.absolutePath, range)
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
  pipePreviewStream(res, stream.absolutePath)
}

/**
 * Send raw UTF-8 text preview safely (sandbox CSP, nosniff, no-store).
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
    'Cross-Origin-Resource-Policy': 'same-origin',
    'Content-Security-Policy': "sandbox; default-src 'none'",
    'Cache-Control': 'no-store',
    ...headers,
  })
  res.end(payload)
}

export { SECRET_PATTERN } from './errors.js'

export function sendJson(res, status, body) {
  hostKitSendJson(res, status, body, {
    secretGuard: (text) => SECRET_PATTERN.test(text),
  })
}

/**
 * Parse a request body as JSON. Empty body = {}. Bad JSON = null.
 * @param {import('node:http').IncomingMessage} req
 */
export async function readJsonBody(req) {
  try {
    return await hostKitReadJsonBody(req, {
      maxBytes: MAX_JSON_BODY_BYTES,
      checkContentLength: true,
      keepOpen: true,
    })
  } catch (err) {
    if (err instanceof HttpBodyError && err.code === 'payload-too-large') {
      throw new ProductsError('payload-too-large', `request body exceeds ${MAX_JSON_BODY_BYTES} bytes`)
    }
    throw err
  }
}

/**
 * Write routes only accept same-machine browser calls.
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
  const value = req?.headers?.[name] ?? req?.headers?.[name.toLowerCase()]
  return Array.isArray(value) ? value[0] : value
}

/**
 * @param {unknown} error
 */
function messageOf(error) {
  return error instanceof Error ? error.message : String(error)
}

/**
 * Read one seat off the host context. A seat that is absent, or that throws on
 * lookup, reads as "missing" — never as a request failure.
 *
 * @param {unknown} ctx
 * @param {string} name
 * @returns {unknown}
 */
function readSeat(ctx, name) {
  if (!ctx || typeof ctx !== 'object') return undefined
  const getter = /** @type {{ get?: Function }} */ (ctx).get
  if (typeof getter !== 'function') return undefined
  try {
    return getter.call(ctx, name)
  } catch {
    return undefined
  }
}

/**
 * Wrap the hub capabilities this vertical consumes, resolved lazily at call time
 * (load order between plugins is not this plugin's contract):
 *
 * - `headlessSkill` — the Hub shared headless skill runner (`ctx.get('headlessSkill')`);
 * - `pageFetch` — the Hub reader seam (`ctx.get('pageFetch')`, OmniMux Jina Reader);
 * - `socialData` — the Hub social-data seam (`ctx.get('socialData')`, incl. TikTok Shop).
 *
 * Tool definitions are never executed from this plugin: reading
 * `ctx.tools.get(name)` and calling `execute` would skip the tool pipeline
 * (pre-execute policy, guards, result audit). See
 * docs/contracts/headless-skill-execution.md.
 *
 * @param {unknown} ctx
 * @param {{ headlessSkill?: { run: Function, cancel?: Function, getJob?: Function, listJobs?: Function } }} [deps] test seam override
 * @returns {{ headlessSkill: { run: Function, cancel: Function, getJob: Function, listJobs: Function }, pageFetch: Function, socialData: Function } | null}
 */
export function createHubSeams(ctx, deps) {
  if (!ctx || typeof ctx !== 'object') return null
  const overrides = deps && typeof deps === 'object' ? deps : {}
  const injectedHeadless = overrides.headlessSkill && typeof overrides.headlessSkill.run === 'function'
    ? overrides.headlessSkill
    : null

  function resolveHeadlessSkill() {
    if (injectedHeadless) return injectedHeadless
    const service = /** @type {{ run?: Function, cancel?: Function, getJob?: Function, listJobs?: Function } | undefined} */ (readSeat(ctx, 'headlessSkill'))
    return service && typeof service.run === 'function' ? service : null
  }

  const seams = {
    headlessSkill: {
      /**
       * @param {Record<string, unknown>} request
       * @returns {Promise<unknown>}
       */
      async run(request) {
        const service = resolveHeadlessSkill()
        if (!service) {
          throw Object.assign(
            new Error('headlessSkill unavailable: hub is not loaded or headlessSkill seam is disabled'),
            { code: 'headless-skill-unavailable' },
          )
        }
        return service.run(request)
      },
      /**
       * @param {string} jobId
       * @param {string} [reason]
       */
      cancel(jobId, reason) {
        const service = resolveHeadlessSkill()
        return typeof service?.cancel === 'function' ? service.cancel(jobId, reason) : false
      },
      /**
       * @param {string} jobId
       */
      getJob(jobId) {
        const service = resolveHeadlessSkill()
        return typeof service?.getJob === 'function' ? service.getJob(jobId) : undefined
      },
      /**
       * @param {Record<string, unknown>} [filter]
       */
      listJobs(filter) {
        const service = resolveHeadlessSkill()
        return typeof service?.listJobs === 'function' ? service.listJobs(filter) : []
      },
    },

    /**
     * @param {string} url
     * @param {{ signal?: AbortSignal, timeoutMs?: number }} [exec]
     * @returns {Promise<unknown>}
     */
    async pageFetch(url, exec) {
      const seam = /** @type {{ fetch?: Function } | undefined} */ (readSeat(ctx, 'pageFetch'))
      if (!seam || typeof seam.fetch !== 'function') {
        throw new Error('omnimux_page_fetch unavailable: hub is not loaded or the reader is disabled')
      }
      return exec ? seam.fetch({ url }, exec) : seam.fetch({ url })
    },

    /**
     * Official social / shop data via the hub `socialData` seam (TikTok Shop models included).
     * @param {Record<string, unknown>} args
     * @param {{ signal?: AbortSignal }} [exec]
     */
    async socialData(args, exec) {
      const seam = /** @type {{ fetch?: Function } | undefined} */ (readSeat(ctx, 'socialData'))
      if (!seam || typeof seam.fetch !== 'function') {
        throw new Error('omnimux_social_data unavailable: hub is not loaded or the tool is disabled')
      }
      return seam.fetch(args, exec)
    },
  }
  return seams
}

/**
 * @param {string} pathname
 */
function parseProductPath(pathname) {
  if (pathname === PREFIX || pathname === `${PREFIX}/`) return { kind: 'collection' }
  if (pathname === `${PREFIX}/state`) return { kind: 'state' }
  if (pathname === `${PREFIX}/pick`) return { kind: 'pick' }
  if (pathname === `${PREFIX}/media/stage`) return { kind: 'media-stage' }
  if (pathname === `${PREFIX}/import-from-link`) return { kind: 'import-from-link' }
  if (pathname === `${PREFIX}/import-jobs`) return { kind: 'import-jobs' }
  if (!pathname.startsWith(`${PREFIX}/`)) return { kind: 'unknown' }
  const rest = pathname.slice(`${PREFIX}/`.length)
  const topicPath = rest.match(/^([^/]+)\/topics$/)
  if (topicPath) return { kind: 'topics', id: decodeURIComponent(topicPath[1]) }
  const retryImport = rest.match(/^([^/]+)\/retry-import$/)
  if (retryImport) return { kind: 'retry-import', id: decodeURIComponent(retryImport[1]) }
  const draftFiles = rest.match(/^draft-media\/([^/]+)\/files$/)
  if (draftFiles) return { kind: 'draft-media-files', id: decodeURIComponent(draftFiles[1]) }
  const draftText = rest.match(/^draft-media\/([^/]+)\/text$/)
  if (draftText) return { kind: 'draft-media-text', id: decodeURIComponent(draftText[1]) }
  const draft = rest.match(/^draft-media\/(.+)$/)
  if (draft) return { kind: 'draft-media', id: decodeURIComponent(draft[1]) }
  const mediaItemFiles = rest.match(/^([^/]+)\/media\/([^/]+)\/files$/)
  if (mediaItemFiles) {
    return { kind: 'media-item-files', id: decodeURIComponent(mediaItemFiles[1]), mediaId: decodeURIComponent(mediaItemFiles[2]) }
  }
  const mediaItemText = rest.match(/^([^/]+)\/media\/([^/]+)\/text$/)
  if (mediaItemText) {
    return { kind: 'media-item-text', id: decodeURIComponent(mediaItemText[1]), mediaId: decodeURIComponent(mediaItemText[2]) }
  }
  const mediaItem = rest.match(/^([^/]+)\/media\/([^/]+)$/)
  if (mediaItem) {
    return { kind: 'media-item', id: decodeURIComponent(mediaItem[1]), mediaId: decodeURIComponent(mediaItem[2]) }
  }
  const media = rest.match(/^([^/]+)\/media$/)
  if (media) return { kind: 'media', id: decodeURIComponent(media[1]) }
  if (!rest.includes('/')) return { kind: 'item', id: decodeURIComponent(rest) }
  return { kind: 'unknown' }
}

const PICKER_PROMPTS = Object.freeze({
  file: '选择要挂到产品的文件',
  directory: '选择要挂到产品的文件夹',
})

/**
 * The shared macOS chooser lives in the hub (`nativeFilePicker`); products only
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
 *   library: ReturnType<typeof import('./library.js').createLibraryStore>,
 *   ctx?: unknown,
 *   hub?: { headlessSkill?: { run: Function }, pageFetch?: Function, socialData?: Function } | null,
 *   picker?: (kind: 'file' | 'directory', options?: { prompt?: string }) => Promise<{ path: string | null, paths?: string[] }>,
 *   getService?: (name: string) => unknown,
 *   importFromUrl?: (args: { url: unknown, kind?: 'physical' | 'digital', model?: string, language?: string, hub?: object | null, signal?: AbortSignal }) => Promise<object>,
 *   headlessSkill?: { run: Function, cancel?: Function, getJob?: Function, listJobs?: Function },
 * }} deps
 */
const SELECTION_TTL_MS = 10 * 60 * 1000
const MAX_SELECTIONS = 256

function placeholderNameFromUrl(urlStr) {
  try {
    const host = new URL(urlStr).hostname.replace(/^www\./i, '')
    return (host || '导入商品').slice(0, 32)
  } catch {
    return '导入商品'
  }
}

export function createProductsDispatcher(deps) {
  const { library } = deps
  const topicService = deps.topicService ?? createTopicService({ library, ctx: deps.ctx })
  const picker = deps.picker ?? nativePickerFromSeam(deps.getService)
  const importFromUrl = deps.importFromUrl ?? importProductFromUrl
  const mediaDir = deps.mediaDir ?? mediaDirOf(deps.paths)
  const trustedRoot = deps.paths?.trustedRoot
  const thumbCacheRoot = deps.paths?.dir || (mediaDir ? dirname(mediaDir) : '')
  const thumbCache = deps.thumbCache ?? (thumbCacheRoot
    ? createMediaThumbnailCache({ cacheDir: join(thumbCacheRoot, '.thumb-cache') })
    : null)

  async function maybeThumbnailStream(stream, url, signal, thumbCacheControl) {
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
          console.warn('[omnimux-products] thumbnail stat failed:', err instanceof Error ? err.message : String(err))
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
          etag: thumb.etag,
          ...(thumbCacheControl ? { cacheControl: thumbCacheControl } : {}),
        }
      }
    }
    return stream
  }
  // 草稿媒体只读通路：导入写盘后登记 id → 路径，创建态就能看截图。
  const drafts = deps.draftMedia ?? createDraftMediaRegistry({
    mediaDir,
  })
  // Hub seams are optional: without a hub the importer still answers from its own
  // page read and the heuristics, and reports the degradation in-band.
  const hub = deps.hub ?? createHubSeams(deps.ctx, {
    headlessSkill: deps.headlessSkill,
  })

  /** @type {Set<{ path: string, dev: number | bigint, ino: number | bigint, owner: unknown, scope: unknown, expires: number }>} */
  const selected = new Set()
  /** @type {Map<string, AbortController>} */
  const activeImports = new Map()

  function selectionFor(filePath, req) {
    const now = performance.now()
    for (const record of [...selected]) {
      if (record.expires <= now) {
        selected.delete(record)
        continue
      }
      if (record.path === filePath && record.owner === req?.peer && record.scope === req?.selectionScope) {
        return record
      }
    }
    return null
  }

  async function rememberSelected(files, req) {
    if (!Array.isArray(files) || files.length > MAX_SELECTIONS) return
    for (const raw of files) {
      if (typeof raw !== 'string' || !raw.trim()) continue
      const key = resolve(raw)
      const info = await lstat(key).catch(() => null)
      if (!info || info.isSymbolicLink() || (!info.isFile() && !info.isDirectory())) continue
      const existing = selectionFor(key, req)
      if (existing) selected.delete(existing)
      selected.add({
        path: key,
        dev: info.dev,
        ino: info.ino,
        owner: req?.peer,
        scope: req?.selectionScope,
        expires: performance.now() + SELECTION_TTL_MS,
      })
      while (selected.size > MAX_SELECTIONS) {
        selected.delete(selected.values().next().value)
      }
    }
  }

  function uniquePlaceholderName(baseName) {
    const clean = String(baseName || '导入商品').replace(/[/\u0000-\u001f]/g, ' ').trim().slice(0, 32) || '导入商品'
    if (!library.get(clean)) return clean
    for (let i = 2; i < 1000; i += 1) {
      const suffix = ` ${i}`
      const candidate = `${clean.slice(0, 40 - suffix.length)}${suffix}`
      if (!library.get(candidate)) return candidate
    }
    return `导入 ${Date.now().toString(36).slice(-6)}`
  }

  function uniqueImportedName(rawName, currentId) {
    const clean = String(rawName || '').replace(/[/\u0000-\u001f]/g, ' ').trim().slice(0, 40)
    if (!clean) return undefined
    const existing = library.get(clean)
    if (!existing || existing.id === currentId) return clean
    for (let i = 2; i < 1000; i += 1) {
      const suffix = ` ${i}`
      const candidate = `${clean.slice(0, 40 - suffix.length)}${suffix}`
      const hit = library.get(candidate)
      if (!hit || hit.id === currentId) return candidate
    }
    return undefined
  }

  function runImportJob(productId, { url: targetUrl, kind, model, language }) {
    const controller = new AbortController()
    activeImports.set(productId, controller)
    void (async () => {
      try {
        const data = await importFromUrl({
          url: targetUrl,
          kind,
          model,
          language,
          hub,
          signal: controller.signal,
        })
        if (controller.signal.aborted) return
        if (!library.get(productId)) return
        drafts.register(data?.media)
        const patch = {
          status: 'active',
          import_error: '',
          import_started_at: null,
          link: typeof data?.link === 'string' && data.link.trim() ? data.link.trim() : targetUrl,
        }
        const safeName = uniqueImportedName(data?.name, productId)
        if (safeName) patch.name = safeName
        if (data?.kind === 'digital' || data?.kind === 'physical') patch.kind = data.kind
        for (const key of ['description', 'selling_points', 'target_audience', 'brand', 'features', 'price', 'sku', 'promotion']) {
          if (typeof data?.[key] === 'string' && data[key].trim()) patch[key] = data[key].trim()
        }
        if (Array.isArray(data?.categories) && data.categories.length > 0) {
          patch.categories = data.categories.filter((c) => typeof c === 'string' && c.trim())
        }
        if (Array.isArray(data?.media) && data.media.length > 0) {
          patch.media = await copyProductMediaList(data.media, { mediaDir, trustedRoot })
          const origCoverIdx = typeof data?.cover_media_id === 'string' && data.cover_media_id
            ? data.media.findIndex((m) => m?.id === data.cover_media_id)
            : -1
          if (origCoverIdx >= 0 && patch.media[origCoverIdx]?.id) {
            patch.cover_media_id = patch.media[origCoverIdx].id
          } else if (typeof data?.cover_media_id === 'string' && data.cover_media_id) {
            patch.cover_media_id = data.cover_media_id
          }
        }
        if (data?.brand_strategy && typeof data.brand_strategy === 'object') {
          patch.brand_strategy = data.brand_strategy
        }
        library.update(productId, patch)
      } catch (err) {
        if (controller.signal.aborted || !library.get(productId)) return
        try {
          library.update(productId, {
            status: 'import_failed',
            import_error: messageOf(err) || '导入失败，请重试',
            import_started_at: null,
          })
        } catch (updateErr) {
          console.warn('[omnimux-products] failed to persist import failure state:', updateErr)
        }
      } finally {
        if (activeImports.get(productId) === controller) {
          activeImports.delete(productId)
        }
      }
    })()
  }

  /**
   * @param {{ body?: unknown }} req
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
   * GET /omnimux/products/state?prev=<n>
   * Single revision. Matching prev answers `unchanged: true` with no products.
   */
  function stateRoute(url) {
    library.healOrphanImports?.(new Set(activeImports.keys()))
    const current = library.revision()
    const prevRaw = url.searchParams.get('prev')
    const prev = prevRaw == null || prevRaw === '' ? NaN : Number(prevRaw)
    if (Number.isFinite(prev) && prev === current) {
      return { status: 200, body: { revision: current, unchanged: true } }
    }
    return {
      status: 200,
      body: {
        revision: current,
        unchanged: false,
        products: library.list().map(listViewOf),
      },
    }
  }

  async function prepareApprovedWriteMedia(rawMedia, req, existingProduct) {
    if (rawMedia === undefined || rawMedia === null || !mediaDir || !Array.isArray(rawMedia)) {
      return { media: rawMedia, consumedGrants: [], newlyCopied: [] }
    }
    const canonicalMediaDir = await realpath(mediaDir).catch(() => resolve(mediaDir))
    const existingPaths = new Set(
      (Array.isArray(existingProduct?.media) ? existingProduct.media : [])
        .map((m) => (typeof m?.real_path === 'string' ? resolve(m.real_path) : ''))
        .filter(Boolean),
    )
    const beforeManaged = new Set()
    const approved = new Map()
    const missing = []
    const externalPaths = []
    for (const item of rawMedia) {
      if (isAssetRefItem(item)) continue
      const rawPath = typeof item === 'string'
        ? item.trim()
        : (typeof item?.real_path === 'string'
            ? item.real_path.trim()
            : (typeof item?.path === 'string' ? item.path.trim() : ''))
      if (!rawPath || !isAbsolute(rawPath) || rawPath.includes('\0')) {
        throw new ProductsError('media-path-invalid', 'media path must be absolute and contain no null bytes')
      }
      const resolvedPath = resolve(rawPath)
      if (isManagedMediaPath(resolvedPath, mediaDir) || isManagedMediaPath(resolvedPath, canonicalMediaDir)) {
        beforeManaged.add(resolvedPath)
        continue
      }
      if (existingPaths.has(resolvedPath)) continue
      externalPaths.push({ rawPath, resolvedPath })
      const grant = selectionFor(resolvedPath, req)
      if (grant) approved.set(resolvedPath, grant)
      else missing.push(resolvedPath)
    }
    if (missing.length > 0 && typeof req.takeSelectedFiles === 'function') {
      const rows = await req.takeSelectedFiles(missing)
      for (const row of Array.isArray(rows) ? rows : []) {
        if (row?.path) approved.set(resolve(row.path), row)
      }
    }
    for (const { resolvedPath } of externalPaths) {
      if (!approved.has(resolvedPath)) {
        throw new ProductsError('path-denied', 'select the local files again before saving product media')
      }
    }
    const expectedIdentities = new Map()
    for (const { rawPath, resolvedPath } of externalPaths) {
      const grant = approved.get(resolvedPath)
      if (grant && grant.dev != null && grant.ino != null) {
        const identity = { dev: grant.dev, ino: grant.ino }
        expectedIdentities.set(rawPath, identity)
        expectedIdentities.set(resolvedPath, identity)
      }
    }
    const copied = await copyProductMediaList(rawMedia, { mediaDir, trustedRoot, expectedIdentities })
    const newlyCopied = Array.isArray(copied)
      ? copied.filter((entry) => entry?.real_path && !beforeManaged.has(resolve(entry.real_path)))
      : []
    return {
      media: copied,
      consumedGrants: [...approved.values()],
      newlyCopied,
    }
  }

  /**
   * @param {{ method: string, url: string, origin?: string, referer?: string, secFetchSite?: string, body?: unknown }} req
   * @returns {Promise<{ status: number, body?: unknown, stream?: unknown }>}
   */
  async function dispatch(req) {
    let parsed
    try {
      const url = new URL(req.url, 'http://127.0.0.1')
      const method = (req.method || 'GET').toUpperCase()
      parsed = parseProductPath(url.pathname)

      if (method === 'POST' || method === 'PUT' || method === 'DELETE') {
        try {
          assertLocalWrite(req)
        } catch {
          return { status: 403, body: { error: 'not-local', message: 'cross-origin write refused' } }
        }
      }

      if (method === 'GET' && parsed.kind === 'topics') {
        return { status: 200, body: await topicService.fromPage(parsed.id, { action: 'list' }, req.signal) }
      }
      if (method === 'POST' && parsed.kind === 'topics') {
        const problem = jsonBodyProblem(req)
        if (problem) return problem
        return { status: 200, body: await topicService.fromPage(parsed.id, req.body, req.signal) }
      }
      if (method === 'GET' && parsed.kind === 'state') {
        return stateRoute(url)
      }

      if (method === 'POST' && parsed.kind === 'pick') {
        const problem = jsonBodyProblem(req)
        if (problem) return problem
        const body = /** @type {{ kind?: string }} */ (req.body)
        const kind = body.kind === 'directory' ? 'directory' : 'file'
        const result = await picker(kind)
        const paths = Array.isArray(result?.paths)
          ? result.paths.filter((row) => typeof row === 'string' && row !== '')
          : (typeof result?.path === 'string' && result.path !== '' ? [result.path] : [])
        await rememberSelected(paths, req)
        return { status: 200, body: { path: paths[0] ?? result?.path ?? null, paths } }
      }

      /**
       * POST /omnimux/products/media/stage
       * Attest selected local files, copy them into mediaDir with O_NOFOLLOW and
       * magic-byte verification, mint med_* ids, and register them in drafts so
       * previews render immediately before save.
       */
      if (method === 'POST' && parsed.kind === 'media-stage') {
        const problem = jsonBodyProblem(req)
        if (problem) return problem
        const rawPaths = Array.isArray(req.body?.paths)
          ? req.body.paths.filter((p) => typeof p === 'string' && p.trim() !== '')
          : []
        if (rawPaths.length === 0) {
          throw new ProductsError('media-invalid', 'paths must be a non-empty array of file paths')
        }
        const approved = new Map()
        const missing = []
        for (const raw of rawPaths) {
          const resolvedPath = resolve(raw)
          const grant = selectionFor(resolvedPath, req)
          if (grant) approved.set(resolvedPath, grant)
          else missing.push(resolvedPath)
        }
        if (missing.length > 0 && typeof req.takeSelectedFiles === 'function') {
          const rows = await req.takeSelectedFiles(missing)
          for (const row of Array.isArray(rows) ? rows : []) {
            if (row?.path) approved.set(resolve(row.path), row)
          }
        }
        for (const raw of rawPaths) {
          if (!approved.has(resolve(raw))) {
            throw new ProductsError('path-denied', 'select the local files again before staging')
          }
        }
        const staged = []
        try {
          for (const raw of rawPaths) {
            const resolvedPath = resolve(raw)
            const grant = approved.get(resolvedPath)
            const item = await ingestLocalMediaEntry(resolvedPath, {
              mediaDir,
              trustedRoot,
              expectedIdentity: grant && grant.dev != null && grant.ino != null
                ? { dev: grant.dev, ino: grant.ino }
                : undefined,
            })
            staged.push(item)
          }
        } catch (err) {
          if (staged.length > 0) {
            await cleanupRemovedManagedMedia(staged, { mediaDir, trustedRoot })
          }
          throw err
        }
        // Consume one-shot remembered grants after all files succeed.
        for (const grant of approved.values()) selected.delete(grant)
        drafts.register(staged)
        return {
          status: 200,
          body: {
            media: staged.map(({ id, real_path, original_name, kind, is_dir, size, entries_count }) => ({
              id,
              real_path,
              original_name,
              kind,
              is_dir: Boolean(is_dir),
              size: Number.isFinite(size) ? size : null,
              ...(Number.isFinite(entries_count) ? { entries_count } : {}),
            })),
          },
        }
      }

      /**
       * POST /omnimux/products/import-jobs
       * Non-blocking URL import: immediately creates an `importing` placeholder
       * product, responds HTTP 202, and populates it in the background.
       */
      if (method === 'POST' && parsed.kind === 'import-jobs') {
        const problem = jsonBodyProblem(req)
        if (problem) return problem
        const body = /** @type {{ url?: unknown, kind?: unknown, model?: unknown, language?: unknown }} */ (req.body)
        if (body.kind !== undefined && !PRODUCT_KINDS.includes(/** @type {'physical' | 'digital'} */ (body.kind))) {
          throw new ProductsError('kind-invalid', `kind must be one of ${PRODUCT_KINDS.join(', ')}`)
        }
        const normalizedUrl = normalizeImportUrl(body.url)
        if (!normalizedUrl) {
          throw new LinkImportError('invalid-url', 'url must be a valid http or https URL')
        }
        const kind = body.kind === 'digital' ? 'digital' : 'physical'
        const placeholder = library.add({
          name: uniquePlaceholderName(placeholderNameFromUrl(normalizedUrl)),
          kind,
          link: normalizedUrl,
          status: 'importing',
          import_error: '',
          import_started_at: new Date().toISOString(),
        })
        runImportJob(placeholder.id, {
          url: normalizedUrl,
          kind,
          model: typeof body.model === 'string' ? body.model : undefined,
          language: typeof body.language === 'string' ? body.language : undefined,
        })
        return {
          status: 202,
          body: {
            product: placeholder,
            jobId: placeholder.id,
            revision: library.revision(),
          },
        }
      }

      if (method === 'POST' && parsed.kind === 'retry-import') {
        const existing = library.get(parsed.id)
        if (!existing) throw new ProductsError('product-not-found', 'product not found')
        if (activeImports.has(existing.id)) {
          return {
            status: 202,
            body: {
              product: library.getView(existing.id),
              jobId: existing.id,
              alreadyRunning: true,
              revision: library.revision(),
            },
          }
        }
        const normalizedUrl = normalizeImportUrl(existing.link)
        if (!normalizedUrl) {
          throw new LinkImportError('invalid-url', 'product has no valid http or https URL to import')
        }
        const updated = library.update(existing.id, {
          status: 'importing',
          import_error: '',
          import_started_at: new Date().toISOString(),
        })
        runImportJob(existing.id, {
          url: normalizedUrl,
          kind: existing.kind === 'digital' ? 'digital' : 'physical',
        })
        return {
          status: 202,
          body: {
            product: updated,
            jobId: existing.id,
            revision: library.revision(),
          },
        }
      }

      /**
       * POST /omnimux/products/import-from-link
       * Read a landing page and answer a product draft. Local-only (the write
       * guard above), and the importer re-validates every url it fetches. The
       * vertical scrapes the page itself and borrows the hub only for the model
       * call and the reader: no OmniMux client, no credential.
       */
      if (method === 'POST' && parsed.kind === 'import-from-link') {
        const problem = jsonBodyProblem(req)
        if (problem) return problem
        const body = /** @type {{ url?: unknown, kind?: unknown, model?: unknown, language?: unknown }} */ (req.body)
        if (body.kind !== undefined && !PRODUCT_KINDS.includes(/** @type {'physical' | 'digital'} */ (body.kind))) {
          throw new ProductsError('kind-invalid', `kind must be one of ${PRODUCT_KINDS.join(', ')}`)
        }
        if (req.signal?.aborted) {
          throw new LinkImportError('link-import-aborted', 'product link import aborted')
        }
        const onImportEvent = typeof req.onImportEvent === 'function' ? req.onImportEvent : null
        const data = await importFromUrl({
          url: body.url,
          kind: body.kind === 'digital' ? 'digital' : 'physical',
          model: typeof body.model === 'string' ? body.model : undefined,
          language: typeof body.language === 'string' ? body.language : undefined,
          hub,
          signal: req.signal,
          ...(onImportEvent
            ? {
                onStage: (stage) => {
                  if (!req.signal?.aborted) onImportEvent({ type: 'stage', stage })
                },
                onPatch: (patchData, phase) => {
                  if (req.signal?.aborted) return
                  drafts.register(patchData?.media)
                  onImportEvent({ type: 'patch', phase, data: patchData })
                },
              }
            : {}),
        })
        if (req.signal?.aborted) {
          throw new LinkImportError('link-import-aborted', 'product link import aborted')
        }
        // 登记本次携带 id 的媒体行，让创建态在保存前也能取自截图。
        drafts.register(data?.media)
        return { status: 200, body: { success: true, data } }
      }

      if (method === 'GET' && parsed.kind === 'collection') {
        library.healOrphanImports?.(new Set(activeImports.keys()))
        const query = url.searchParams.get('q') || url.searchParams.get('query') || ''
        return {
          status: 200,
          body: {
            revision: library.revision(),
            products: library.list({ query }).map(listViewOf),
          },
        }
      }

      if (method === 'POST' && parsed.kind === 'collection') {
        const problem = jsonBodyProblem(req)
        if (problem) return problem
        const body = /** @type {Record<string, unknown>} */ (req.body)
        const prepared = body.media !== undefined && mediaDir
          ? await prepareApprovedWriteMedia(body.media, req, null)
          : null
        let product
        try {
          product = library.add(prepared ? { ...body, media: prepared.media } : body)
        } catch (err) {
          if (prepared?.newlyCopied.length) {
            await cleanupRemovedManagedMedia(prepared.newlyCopied, { mediaDir, trustedRoot })
          }
          throw err
        }
        if (prepared) {
          for (const grant of prepared.consumedGrants) selected.delete(grant)
        }
        return { status: 200, body: { product, revision: library.revision() } }
      }

      if (method === 'GET' && parsed.kind === 'media') {
        const product = library.getView(parsed.id)
        if (!product) throw new ProductsError('product-not-found', 'product not found')
        return { status: 200, body: { product, media: product.media } }
      }

      if (method === 'GET' && parsed.kind === 'media-item-files') {
        const subPath = url.searchParams.get('path') || ''
        return { status: 200, body: library.listMediaEntries(parsed.id, parsed.mediaId, subPath) }
      }

      if (method === 'GET' && parsed.kind === 'media-item-text') {
        const subPath = url.searchParams.get('path') || ''
        const doc = await library.readMediaText(parsed.id, parsed.mediaId, subPath)
        return {
          status: 200,
          text: doc.content,
          headers: {
            'X-Product-Text-Name': encodeURIComponent(String(doc.name || '')),
            'X-Product-Text-Size': String(doc.size ?? 0),
          },
        }
      }

      if ((method === 'GET' || method === 'HEAD') && parsed.kind === 'media-item') {
        const subPath = url.searchParams.get('path') || ''
        const resolved = library.resolvePreview(parsed.id, parsed.mediaId, subPath)
        const width = parseThumbWidth(url.searchParams.get('w'))
        if (width) {
          const stream = await maybeThumbnailStream(resolved, url, req.signal, 'private, max-age=86400')
          if (stream === null || req.signal?.aborted) return { status: 499, aborted: true }
          return { status: 200, stream }
        }
        return { status: 200, stream: resolved }
      }

      if (method === 'GET' && parsed.kind === 'draft-media-files') {
        const subPath = url.searchParams.get('path') || ''
        return { status: 200, body: drafts.listEntries(parsed.id, subPath) }
      }

      if (method === 'GET' && parsed.kind === 'draft-media-text') {
        const subPath = url.searchParams.get('path') || ''
        const doc = await drafts.readText(parsed.id, subPath)
        return {
          status: 200,
          text: doc.content,
          headers: {
            'X-Product-Text-Name': encodeURIComponent(String(doc.name || '')),
            'X-Product-Text-Size': String(doc.size ?? 0),
          },
        }
      }

      /**
       * GET/HEAD /omnimux/products/draft-media/{mediaId}?path=<subPath>
       * 只读，无副作用。创建态下产品记录还不存在，走不了 `?preview=`；
       * 这里按登记表解析路径，并且只放行本插件媒体目录内的文件。
       */
      if ((method === 'GET' || method === 'HEAD') && parsed.kind === 'draft-media') {
        const subPath = url.searchParams.get('path') || ''
        const resolved = drafts.resolvePreview(parsed.id, subPath)
        if (!resolved) throw new ProductsError('draft-media-not-found', 'draft media not found')
        const width = parseThumbWidth(url.searchParams.get('w'))
        if (width) {
          const stream = await maybeThumbnailStream(resolved, url, req.signal, 'private, max-age=86400')
          if (stream === null || req.signal?.aborted) return { status: 499, aborted: true }
          return { status: 200, stream }
        }
        return { status: 200, stream: resolved }
      }

      if ((method === 'GET' || method === 'HEAD') && parsed.kind === 'item') {
        const preview = url.searchParams.get('preview')
        if (preview) {
          const subPath = url.searchParams.get('path') || ''
          const resolved = library.resolvePreview(parsed.id, preview, subPath)
          const width = parseThumbWidth(url.searchParams.get('w'))
          if (width) {
            const stream = await maybeThumbnailStream(resolved, url, req.signal, 'private, max-age=86400')
            if (stream === null || req.signal?.aborted) return { status: 499, aborted: true }
            return { status: 200, stream }
          }
          return { status: 200, stream: resolved }
        }
        // Editing must retain persisted references even when files or linked assets are unavailable.
        const product = url.searchParams.get('view') === 'edit'
          ? (typeof library.getForEdit === 'function' ? library.getForEdit(parsed.id) : library.get(parsed.id))
          : library.getView(parsed.id)
        if (!product) throw new ProductsError('product-not-found', 'product not found')
        return { status: 200, body: { product } }
      }

      if (method === 'PUT' && parsed.kind === 'item') {
        const problem = jsonBodyProblem(req)
        if (problem) return problem
        const existingProduct = library.get(parsed.id)
        if (!existingProduct) throw new ProductsError('product-not-found', 'product not found')
        const body = /** @type {Record<string, unknown>} */ (req.body)
        const prepared = body.media !== undefined && mediaDir
          ? await prepareApprovedWriteMedia(body.media, req, existingProduct)
          : null
        let product
        try {
          product = library.update(parsed.id, prepared ? { ...body, media: prepared.media } : body)
        } catch (err) {
          if (prepared?.newlyCopied.length) {
            await cleanupRemovedManagedMedia(prepared.newlyCopied, { mediaDir, trustedRoot })
          }
          throw err
        }
        if (prepared) {
          for (const grant of prepared.consumedGrants) selected.delete(grant)
        }
        return { status: 200, body: { product, revision: library.revision() } }
      }

      if (method === 'DELETE' && parsed.kind === 'item') {
        const active = activeImports.get(parsed.id)
        if (active) {
          active.abort()
          activeImports.delete(parsed.id)
        }
        const { trashedId } = await moveProductToTrash({
          assetTrash: deps.getService?.('assetTrash'),
          library,
          paths: deps.paths ?? { mediaDir, trustedRoot },
          id: parsed.id,
        })
        return { status: 200, body: { revision: library.revision(), trashedId } }
      }

      return { status: 404, body: { error: 'not-found', message: 'unknown route' } }
    } catch (error) {
      if (error?.name === 'AbortError' || (error instanceof LinkImportError && error.code === 'link-import-aborted') || req.signal?.aborted) {
        if (parsed?.kind === 'topics') return { status: 499, body: { error: 'topic-aborted', message: '已取消选题操作。' } }
        return { status: 499, body: { error: 'link-import-aborted', message: 'product link import aborted' } }
      }
      if (error instanceof ProductsError || isPickerCode(error) || error instanceof LinkImportError) {
        return {
          status: STATUS_BY_CODE[error.code] ?? 400,
          body: {
            error: error.code,
            ...(error instanceof LinkImportError && error.reason ? { reason: error.reason } : {}),
            message: error.message,
          },
        }
      }
      return { status: 500, body: { error: 'internal', message: messageOf(error) } }
    }
  }

  return { dispatch }
}

/**
 * Mount the products prefix on the official webServer seat.
 * @param {{ register: (route: { kind: string, path: string, handler: Function }) => () => void }} webServer
 * @param {{ dispatch: (req: object) => Promise<{ status: number, body?: unknown, stream?: unknown }> }} dispatcher
 * @returns {() => void} disposer
 */
export function registerProductsRoutes(webServer, dispatcher, deps = {}) {
  const dispose = webServer.register({
    kind: 'prefix',
    path: PREFIX,
    auth: 'required',
    async handler(req, res, peer) {
      const abortController = new AbortController()
      const onAbort = () => {
        if (!res.writableEnded) abortController.abort()
      }
      req.on?.('aborted', onAbort)
      res.on?.('close', onAbort)
      try {
        const rejection = hostRequestRejection(req, deps.getConnection, peer)
        if (rejection !== undefined) {
          sendJson(res, rejection, { error: 'request-denied', message: 'Host authentication required' })
          return
        }
        const method = (req.method || 'GET').toUpperCase()
        const reqUrl = req.url || `${PREFIX}/state`
        const pathname = new URL(reqUrl, 'http://127.0.0.1').pathname
        const wantsNdjson = method === 'POST'
          && pathname === `${PREFIX}/import-from-link`
          && String(header(req, 'accept') || '').includes('application/x-ndjson')
        let ndjsonStarted = false
        const writeNdjsonLine = (payload, { terminal = false } = {}) => {
          if (res.writableEnded || res.destroyed) return
          let line = JSON.stringify(payload)
          if (SECRET_PATTERN.test(line)) {
            console.warn('[omnimux-products] dropped NDJSON line matching secret pattern')
            if (!terminal) return
            line = JSON.stringify({
              type: 'error',
              status: 500,
              error: 'internal',
              message: 'response withheld',
            })
          }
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
        const body = method === 'POST' || method === 'PUT' ? await readJsonBody(req) : undefined
        const result = await dispatcher.dispatch({
          method,
          url: reqUrl,
          origin: header(req, 'origin'),
          referer: header(req, 'referer'),
          secFetchSite: header(req, 'sec-fetch-site'),
          host: header(req, 'host'),
          secure: Boolean(req.socket?.encrypted),
          peer,
          selectionScope: method === 'POST' || method === 'PUT'
            ? createHash('sha256').update(header(req, 'cookie') ?? '').digest('hex')
            : undefined,
          takeSelectedFiles: (paths) => webServer.takeSelectedFiles?.(req, paths),
          body,
          signal: abortController.signal,
          onImportEvent: wantsNdjson ? writeNdjsonLine : undefined,
        })
        if (res.writableEnded || res.destroyed) return
        if (ndjsonStarted) {
          if (result.status >= 200 && result.status < 300) {
            writeNdjsonLine({ type: 'done', ...(result.body && typeof result.body === 'object' ? result.body : {}) }, { terminal: true })
          } else {
            writeNdjsonLine({ type: 'error', status: result.status, ...(result.body && typeof result.body === 'object' ? result.body : {}) }, { terminal: true })
          }
          if (!res.writableEnded && !res.destroyed) res.end()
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
        sendJson(res, result.status, result.body)
      } catch (error) {
        if (!res.writableEnded && !res.destroyed) {
          if (error instanceof ProductsError && error.code === 'payload-too-large') {
            res.setHeader('Connection', 'close')
            sendJson(res, 413, { error: error.code, message: error.message })
          } else {
            sendJson(res, 500, { error: 'internal', message: 'internal error' })
          }
        } else {
          console.warn('[omnimux-products] request failed after close:', error?.message || error)
        }
      } finally {
        if (typeof req.off === 'function') req.off('aborted', onAbort)
        else req.removeListener?.('aborted', onAbort)
        if (typeof res.off === 'function') res.off('close', onAbort)
        else res.removeListener?.('close', onAbort)
      }
    },
  })
  return () => {
    dispose()
  }
}
