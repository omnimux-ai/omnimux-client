import { lstat, open, realpath, stat } from 'node:fs/promises'
import { basename, dirname, isAbsolute, parse as parseFsPath, resolve } from 'node:path'
import {
  assertLocalWrite,
  readHeader as header,
  readJsonBody,
  readOriginHeaders,
  requestRejection,
  sendJson,
} from '../http/server.js'
import { detectImageMagic } from '../media/source-loader.js'
import {
  ComposerAttachmentError,
  instantiateAssets,
  statusForCode,
} from './composer-attachments.js'

const PICK_KINDS = new Set(['file', 'directory', 'file-or-directory'])
const MAX_WEB_PICKED_FILES = 256
const WEB_PICKED_TTL_MS = 15 * 60_000
const MAX_SELECTED_IMAGE_BYTES = 20 * 1024 * 1024
const SAFE_RASTER_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif'])
const SENSITIVE_PATH_SEGMENTS = new Set([
  '.ssh', '.aws', '.gnupg', '.kube', '.netrc', '.npmrc', '.pypirc', '.git-credentials',
])
const SENSITIVE_EXTENSIONS = ['.pem', '.p12', '.pfx', '.p8', '.jks', '.keystore', '.ppk', '.kdbx', '.key']
const SENSITIVE_BASENAMES = new Set(['id_rsa', 'id_dsa', 'id_ecdsa', 'id_ed25519', 'id_ed25519_sk', 'id_ecdsa_sk'])
const SAFE_ENV_BASENAMES = new Set(['.env.example', '.env.sample', '.env.template'])
const DSH_SENSITIVE_DIRS = new Set(['credentials', 'tokens', 'cookies', 'auth', 'secrets'])
const DSH_SENSITIVE_FILE_RE = /^(?:credentials?|tokens?|cookies?|auth|secrets?)(?:\.[a-z0-9_-]+)?$/i
const DSH_PROFILE_DIR_RE = /^\.(?:dsh|omnimux)(?:-[a-z0-9._-]+)?$/

function isValidAbsSelectionPath(raw) {
  return typeof raw === 'string' && raw.length > 0 && raw.length <= 4096 && !raw.includes('\0') && isAbsolute(raw)
}

function isSensitiveDshSubpath(subpath) {
  const segs = subpath.split('/').filter(Boolean)
  if (segs.some((seg) => DSH_SENSITIVE_DIRS.has(seg))) return true
  const fileBase = segs.at(-1) || ''
  return Boolean(fileBase && DSH_SENSITIVE_FILE_RE.test(fileBase))
}

function isSensitiveSelectionPath(absPath) {
  const normalized = absPath.replace(/\\/g, '/').toLowerCase()
  if (normalized === '/etc' || normalized.startsWith('/etc/') || normalized === '/private/etc' || normalized.startsWith('/private/etc/')) {
    return true
  }
  const segments = normalized.split('/').filter(Boolean)
  for (const seg of segments) {
    if (SENSITIVE_PATH_SEGMENTS.has(seg)) return true
  }
  if (normalized.endsWith('/.docker/config.json') || normalized.includes('/library/keychains')) return true
  const base = segments.at(-1) || ''
  if (base === '.env' || (base.startsWith('.env.') && !SAFE_ENV_BASENAMES.has(base))) return true
  if (SENSITIVE_BASENAMES.has(base)) return true
  if (SENSITIVE_EXTENSIONS.some((ext) => base.endsWith(ext))) return true
  const envDshHome = (process.env.DSH_HOME || '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
  if (envDshHome && (normalized === envDshHome || normalized.startsWith(`${envDshHome}/`))) {
    if (isSensitiveDshSubpath(normalized.slice(envDshHome.length))) return true
  }
  for (let i = 0; i < segments.length - 1; i += 1) {
    if (DSH_PROFILE_DIR_RE.test(segments[i]) && isSensitiveDshSubpath(segments.slice(i + 1).join('/'))) {
      return true
    }
  }
  return false
}

async function assertNoSymlinkAncestorsAsync(absPath) {
  let targetStat
  try {
    targetStat = await lstat(absPath)
  } catch (error) {
    if (error?.code === 'ENOENT') throw new ComposerAttachmentError('not-found', 'file not found')
    throw new ComposerAttachmentError('path-denied', 'unable to inspect file')
  }
  if (targetStat.isSymbolicLink() || !targetStat.isFile()) {
    throw new ComposerAttachmentError('path-denied', 'symbolic links and non-files are not permitted')
  }
  const root = parseFsPath(absPath).root
  let cursor = dirname(absPath)
  for (;;) {
    const info = await lstat(cursor)
    if (info.isSymbolicLink()) {
      const isMacRootAlias = process.platform === 'darwin'
        && dirname(cursor) === '/'
        && (cursor === '/tmp' || cursor === '/var')
      if (!isMacRootAlias) {
        throw new ComposerAttachmentError('path-denied', 'symbolic link ancestors are not permitted')
      }
    }
    if (cursor === root || dirname(cursor) === cursor) break
    cursor = dirname(cursor)
  }
  const canonical = await realpath(absPath)
  const expected = process.platform === 'darwin' && (absPath.startsWith('/tmp/') || absPath.startsWith('/var/'))
    ? `/private${absPath}`
    : absPath
  if (canonical !== absPath && canonical !== expected) {
    throw new ComposerAttachmentError('path-denied', 'canonical path mismatch')
  }
  if (isSensitiveSelectionPath(canonical)) {
    throw new ComposerAttachmentError('path-denied', 'sensitive path refused')
  }
  return targetStat
}

function createWebPickedStore() {
  const entries = new Map()
  const prune = (now) => {
    for (const [key, row] of entries) {
      if (row.expiresAt <= now) entries.delete(key)
    }
  }
  return {
    async remember(paths) {
      const now = Date.now()
      prune(now)
      for (const raw of new Set(paths.map((item) => resolve(item)))) {
        try {
          const info = await lstat(raw)
          if (!info.isFile() || !Number.isSafeInteger(info.dev) || !Number.isSafeInteger(info.ino)) continue
          entries.delete(raw)
          entries.set(raw, { path: raw, dev: info.dev, ino: info.ino, expiresAt: now + WEB_PICKED_TTL_MS })
        } catch {
          // Skip transient/unreadable paths instead of authorizing them.
        }
      }
      for (const key of entries.keys()) {
        if (entries.size <= MAX_WEB_PICKED_FILES) break
        entries.delete(key)
      }
    },
    take(path) {
      const key = resolve(path)
      const now = Date.now()
      prune(now)
      const row = entries.get(key)
      if (!row || row.expiresAt <= now) return null
      entries.delete(key)
      return row
    },
  }
}

async function classifyPickedEntries(paths) {
  const out = []
  for (const raw of paths) {
    if (!isValidAbsSelectionPath(raw)) continue
    let kind = 'file'
    try {
      const info = await stat(raw)
      if (info.isDirectory()) kind = 'directory'
    } catch (error) {
      console.warn('[composer-attachments] failed to stat picked path:', error?.code || error?.message || error)
      continue
    }
    out.push({ path: raw, kind, name: basename(raw) || raw })
  }
  return out
}

function securityHeaders(mime, fileName) {
  return {
    'Content-Type': mime,
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "sandbox; default-src 'none'",
    'Cross-Origin-Resource-Policy': 'same-origin',
    'Cache-Control': 'no-store',
    'X-File-Name': encodeURIComponent(fileName),
  }
}

function pickerErrorStatus(code) {
  if (code === 'picker-unsupported') return 501
  if (code === 'picker-invalid-kind') return 400
  if (code === 'picker-unavailable') return 503
  return 500
}

function requestOrigin(req) {
  const origin = header(req, 'origin') || header(req, 'referer') || ''
  if (origin) {
    try {
      return new URL(origin).origin
    } catch (error) {
      console.warn('[composer-attachments] malformed origin header, falling back to host:', error?.message || error)
    }
  }
  const host = header(req, 'host')
  if (host) return `${req.socket?.encrypted ? 'https' : 'http'}://${host}`
  return 'http://127.0.0.1'
}

/**
 * @param {{
 *   sessionQuery?: { observeSession?: Function } | null,
 *   getSessionQuery?: () => { observeSession?: Function } | null,
 *   getNativeFilePicker?: () => { pick?: Function } | null,
 *   fetchAsset?: (id: string) => Promise<any>,
 *   fetchImpl?: typeof fetch,
 *   origin?: string,
 * }} [deps]
 */
export function createComposerAttachmentsDispatcher(deps = {}) {
  const webPicked = createWebPickedStore()

  /**
   * @param {{
   *   method: string,
   *   url: string,
   *   body?: unknown,
   *   origin?: string,
   *   referer?: string,
   *   secFetchSite?: string,
   *   host?: string,
   *   secure?: boolean,
   *   takeSelectedFiles?: (paths: string[]) => Promise<readonly { path: string, dev?: number, ino?: number }[] | null>,
   * }} req
   */
  async function dispatch(req) {
    const url = new URL(req.url, 'http://127.0.0.1')
    const method = (req.method || 'GET').toUpperCase()
    const path = url.pathname
    if (method !== 'POST') {
      return { status: 405, body: { error: 'method-not-allowed', message: 'method not allowed' } }
    }
    try {
      assertLocalWrite(req, { rejectSameSite: true })
    } catch {
      return { status: 403, body: { error: 'not-local', message: 'cross-origin write refused' } }
    }
    if (req.body === null) {
      return { status: 400, body: { error: 'invalid-json', message: 'invalid json' } }
    }
    const body = req.body && typeof req.body === 'object' ? req.body : {}
    const sessionId = typeof body.sessionId === 'string' ? body.sessionId : ''
    const sessionQuery = typeof deps.getSessionQuery === 'function'
      ? deps.getSessionQuery()
      : (deps.sessionQuery ?? null)
    const origin = deps.origin || req.origin || 'http://127.0.0.1'
    try {
      if (path === '/omnimux/composer/attachments/instantiate') {
        const { results } = await instantiateAssets({
          sessionId,
          assetIds: body.assetIds,
          sessionQuery,
          fetchAsset: deps.fetchAsset,
          fetchImpl: deps.fetchImpl,
          origin,
        })
        return { status: 200, body: { results } }
      }
      if (path === '/omnimux/composer/attachments/pick') {
        const kind = body.kind === undefined ? 'file-or-directory' : body.kind
        if (typeof kind !== 'string' || !PICK_KINDS.has(kind)) {
          return { status: 400, body: { error: 'picker-invalid-kind', message: 'invalid picker kind' } }
        }
        const multiple = body.multiple === undefined ? true : Boolean(body.multiple)
        const prompt = typeof body.prompt === 'string' && body.prompt.length <= 200 && !body.prompt.includes('\0')
          ? body.prompt
          : undefined
        const picker = deps.getNativeFilePicker?.()
        if (!picker || typeof picker.pick !== 'function') {
          return { status: 503, body: { error: 'picker-unavailable', message: 'native file picker is unavailable' } }
        }
        let picked
        try {
          picked = await picker.pick(kind, { multiple, ...(prompt ? { prompt } : {}) })
        } catch (error) {
          const code = typeof error?.code === 'string' ? error.code : 'picker-failed'
          console.warn('[composer-attachments] native pick failed:', code, error instanceof Error ? error.message : String(error))
          return { status: pickerErrorStatus(code), body: { error: code, message: error instanceof Error ? error.message : String(error) } }
        }
        const rawPaths = Array.isArray(picked?.paths) ? picked.paths : (picked?.path ? [picked.path] : [])
        const entries = await classifyPickedEntries(rawPaths)
        const validPaths = entries.map((entry) => entry.path)
        const filePaths = entries.filter((entry) => entry.kind === 'file').map((entry) => entry.path)
        if (filePaths.length > 0) await webPicked.remember(filePaths)
        return { status: 200, body: { path: validPaths[0] ?? null, paths: validPaths, entries } }
      }
      if (path === '/omnimux/composer/attachments/read-selected') {
        const targetPath = typeof body.path === 'string' ? body.path : ''
        if (!isValidAbsSelectionPath(targetPath)) {
          return { status: 400, body: { error: 'invalid-path', message: 'absolute path is required' } }
        }
        if (isSensitiveSelectionPath(targetPath)) {
          return { status: 403, body: { error: 'path-denied', message: 'sensitive path refused' } }
        }
        const desktopRows = await req.takeSelectedFiles?.([targetPath])
        const authorized = (Array.isArray(desktopRows) && desktopRows.length === 1 && desktopRows[0]?.path === resolve(targetPath))
          ? desktopRows[0]
          : webPicked.take(targetPath)
        if (!authorized) {
          return { status: 403, body: { error: 'selection-not-authorized', message: 'path was not authorized by file picker' } }
        }
        const resolvedPath = resolve(targetPath)
        let targetStat
        try {
          targetStat = await assertNoSymlinkAncestorsAsync(resolvedPath)
        } catch (error) {
          if (error instanceof ComposerAttachmentError) {
            const status = error.code === 'not-found' ? 404 : 403
            return { status, body: { error: error.code, message: error.message } }
          }
          throw error
        }
        if (authorized.dev !== undefined && authorized.ino !== undefined
          && (targetStat.dev !== authorized.dev || targetStat.ino !== authorized.ino)) {
          return { status: 403, body: { error: 'selection-changed', message: 'selected file changed before read' } }
        }
        if (targetStat.size > MAX_SELECTED_IMAGE_BYTES) {
          return { status: 413, body: { error: 'file-too-large', message: 'selected image exceeds 20 MB limit' } }
        }
        const handle = await open(resolvedPath, 'r')
        let bytes
        try {
          const openedStat = await handle.stat()
          if (!openedStat.isFile() || openedStat.dev !== targetStat.dev || openedStat.ino !== targetStat.ino) {
            return { status: 403, body: { error: 'selection-changed', message: 'selected file changed before read' } }
          }
          if (openedStat.size > MAX_SELECTED_IMAGE_BYTES) {
            return { status: 413, body: { error: 'file-too-large', message: 'selected image exceeds 20 MB limit' } }
          }
          bytes = await handle.readFile()
          if (bytes.byteLength > MAX_SELECTED_IMAGE_BYTES) {
            return { status: 413, body: { error: 'file-too-large', message: 'selected image exceeds 20 MB limit' } }
          }
        } finally {
          await handle.close()
        }
        const mime = detectImageMagic(bytes)
        if (!mime || !SAFE_RASTER_MIMES.has(mime)) {
          return { status: 415, body: { error: 'unsupported-media-type', message: 'only raster PNG, JPEG, WebP, and GIF images are allowed' } }
        }
        return {
          status: 200,
          rawBody: bytes,
          headers: securityHeaders(mime, basename(resolvedPath)),
        }
      }
      return { status: 404, body: { error: 'not-found', message: 'unknown route' } }
    } catch (error) {
      if (error instanceof ComposerAttachmentError) {
        return {
          status: statusForCode(error.code),
          body: { error: error.code, message: error.message },
        }
      }
      return { status: 500, body: { error: 'internal', message: error instanceof Error ? error.message : String(error) } }
    }
  }

  return { dispatch }
}

/**
 * @param {{ register: (route: { kind: string, path: string, handler: Function }) => () => void }} webServer
 * @param {ReturnType<typeof createComposerAttachmentsDispatcher>} dispatcher
 * @param {{ getConnection?: Function, takeSelectedFiles?: (req: any, paths: string[]) => Promise<any> }} [deps]
 */
export function registerComposerAttachmentRoutes(webServer, dispatcher, deps = {}) {
  return webServer.register({
    kind: 'prefix',
    path: '/omnimux/composer/attachments',
    auth: 'required',
    async handler(req, res, peer) {
      try {
        const rejection = requestRejection(req, deps.getConnection, peer)
        if (rejection !== undefined) {
          sendJson(res, rejection, { error: 'request-denied' })
          return
        }
        const body = req.method === 'POST' ? await readJsonBody(req) : undefined
        if (req.method === 'POST' && body === null) {
          sendJson(res, 400, { error: 'invalid-json', message: 'invalid json' })
          return
        }
        const originHeaders = readOriginHeaders(req)
        const result = await dispatcher.dispatch({
          method: req.method || 'GET',
          url: req.url || '/omnimux/composer/attachments',
          body,
          origin: originHeaders.origin || requestOrigin(req),
          referer: originHeaders.referer,
          secFetchSite: originHeaders.secFetchSite,
          host: header(req, 'host'),
          secure: Boolean(req.socket?.encrypted),
          ...(typeof deps.takeSelectedFiles === 'function'
            ? { takeSelectedFiles: (paths) => deps.takeSelectedFiles(req, paths) }
            : {}),
        })
        if (result.rawBody !== undefined) {
          res.writeHead(result.status, result.headers || {})
          res.end(result.rawBody)
          return
        }
        sendJson(res, result.status, result.body)
      } catch {
        sendJson(res, 500, { error: 'internal', message: 'internal error' })
      }
    },
  })
}
