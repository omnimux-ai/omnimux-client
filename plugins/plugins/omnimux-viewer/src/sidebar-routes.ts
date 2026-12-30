/**
 * Host HTTP routes backing right-sidebar full-format preview, streaming media,
 * read-only archive & SQLite inspectors, and optimistic-concurrency text editing.
 * Every route enforces `auth: 'required'`, shared `checkHostRequestRejection`,
 * same-origin POST CSRF checks, streaming JSON body limits, and session scope auth.
 * @module omnimux-viewer/sidebar-routes
 */

import { createHash } from 'node:crypto'
import { chmod, open, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { dirname, extname, join } from 'node:path'
import { checkHostRequestRejection, type HostConnection } from './asset-route.ts'
import { assetUrlFor } from './asset-token.ts'
import { convertDocument, resolveConverter } from './convert.ts'
import { inspectArchive } from './sidebar-archive.ts'
import { convertExtendedImageToPng } from './sidebar-image-convert.ts'
import { extractRtfText, RTF_MAX_BYTES } from './sidebar-rtf.ts'
import {
  authorizeSidebarFile,
  enforceSameOriginPost,
  MAX_SIDEBAR_JSON_BYTES,
  readBoundedJsonBody,
  type WorkspaceFilesServiceLike,
} from './sidebar-security.ts'
import { inspectSqliteSchema, querySqliteRows } from './sidebar-sqlite.ts'

export const SIDEBAR_MEDIA_ROUTE = '/omnimux-viewer/sidebar/media'
export const SIDEBAR_ARCHIVE_ROUTE = '/omnimux-viewer/sidebar/archive'
export const SIDEBAR_SQLITE_ROUTE = '/omnimux-viewer/sidebar/sqlite'
export const SIDEBAR_READ_TEXT_ROUTE = '/omnimux-viewer/sidebar/read-text'
export const SIDEBAR_WRITE_TEXT_ROUTE = '/omnimux-viewer/sidebar/write-text'

export const SIDEBAR_MAX_TEXT_BYTES = 4 * 1024 * 1024

const VIDEO_EXTS = new Set(['.mp4', '.mov', '.avi', '.mkv', '.webm', '.flv', '.wmv', '.m4v', '.ogv'])
const AUDIO_EXTS = new Set(['.mp3', '.wav', '.flac', '.ogg', '.oga', '.m4a', '.aac', '.wma', '.opus'])
const DIRECT_IMAGE_EXTS = new Set(['.avif', '.apng', '.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp', '.ico', '.svg'])
const CONVERT_IMAGE_EXTS = new Set(['.heic', '.heif', '.tif', '.tiff', '.psd'])
const FONT_EXTS = new Set(['.ttf', '.otf', '.woff', '.woff2'])
const OPENDOC_EXTS = new Set(['.odt', '.ods', '.odp'])

interface OfficeKitLike {
  convertTo?: (request: Record<string, unknown>, signal?: AbortSignal) => Promise<{ outputPath?: string; path?: string } | undefined>
}

export interface SidebarRoutesDeps {
  readonly secret: () => Buffer | undefined
  readonly cacheDir: string
  readonly dshHomeDir: string
  readonly getConnection: () => HostConnection | undefined
  readonly getWorkspaceFiles: () => WorkspaceFilesServiceLike | undefined
  readonly getOfficeKit?: () => OfficeKitLike | undefined
}

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'cross-origin-resource-policy': 'same-origin',
  }).end(body)
}

function sha256Hex(input: Buffer | string): string {
  return createHash('sha256').update(input).digest('hex')
}

async function readUtf8TextFile(filePath: string, size: number): Promise<
  | { ok: true; content: string; hash: string; bytes: number }
  | { ok: false; status: number; code: string; message: string }
> {
  if (size > SIDEBAR_MAX_TEXT_BYTES) {
    return { ok: false, status: 413, code: 'too-large', message: 'Text file exceeds 4 MB edit limit' }
  }
  const buf = await readFile(filePath)
  if (buf.byteLength > SIDEBAR_MAX_TEXT_BYTES) {
    return { ok: false, status: 413, code: 'too-large', message: 'Text file exceeds 4 MB edit limit' }
  }
  if (buf.includes(0)) {
    return { ok: false, status: 415, code: 'not-text', message: 'Binary file cannot be edited as text' }
  }
  let content: string
  try {
    content = new TextDecoder('utf-8', { fatal: true }).decode(buf)
  } catch {
    return { ok: false, status: 415, code: 'not-text', message: 'File is not valid UTF-8 text' }
  }
  return { ok: true, content, hash: sha256Hex(buf), bytes: buf.byteLength }
}

async function atomicWriteUtf8(filePath: string, content: string): Promise<{ hash: string; bytes: number; version: string }> {
  const existingInfo = await stat(filePath)
  const preservedMode = existingInfo.mode & 0o777
  const buf = Buffer.from(content, 'utf8')
  const tmpPath = join(dirname(filePath), `.omnimux-edit-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}.tmp`)
  try {
    await writeFile(tmpPath, buf, { mode: preservedMode, flag: 'wx' })
    await chmod(tmpPath, preservedMode)
    await rename(tmpPath, filePath)
  } catch (err) {
    await rm(tmpPath, { force: true }).catch(() => {})
    throw err
  }
  const info = await stat(filePath)
  return {
    hash: sha256Hex(buf),
    bytes: buf.byteLength,
    version: `${Math.floor(info.mtimeMs)}:${info.size}`,
  }
}

async function convertOfficeOrRtf(
  deps: SidebarRoutesDeps,
  sessionId: string,
  processPath: string,
  ext: string,
  version: string,
): Promise<
  | { kind: 'pdf'; path: string; converter: string }
  | { kind: 'rtf-text'; text: string; truncated: boolean }
  | { kind: 'unavailable'; code: string; message: string }
> {
  // Prefer DSH built-in officeKit when available.
  const officeKit = deps.getOfficeKit?.()
  if (typeof officeKit?.convertTo === 'function' && (OPENDOC_EXTS.has(ext) || ext === '.rtf')) {
    try {
      const converted = await officeKit.convertTo({
        source: {
          id: `sidebar:${processPath}`,
          version,
          extension: ext.slice(1),
          read: () => readFile(processPath),
        },
        format: 'pdf',
        output: { owner: sessionId },
      })
      const pdfPath = converted?.outputPath ?? converted?.path
      if (typeof pdfPath === 'string' && pdfPath.length > 0) {
        const info = await stat(pdfPath).catch(() => undefined)
        if (info?.isFile()) return { kind: 'pdf', path: pdfPath, converter: 'officeKit' }
      }
    } catch (err) {
      console.warn('[omnimux-viewer/sidebar-routes] officeKit convertTo failed, falling back:', err)
    }
  }

  const converter = await resolveConverter()
  if (converter !== undefined) {
    try {
      const pdfPath = await convertDocument(processPath, deps.cacheDir)
      return { kind: 'pdf', path: pdfPath, converter: 'soffice' }
    } catch (err) {
      if (ext !== '.rtf') {
        return {
          kind: 'unavailable',
          code: 'convert-failed',
          message: err instanceof Error ? err.message : 'Document conversion failed',
        }
      }
    }
  }

  if (ext === '.rtf') {
    const handle = await open(processPath, 'r')
    try {
      const info = await handle.stat()
      const readLen = Math.min(info.size, RTF_MAX_BYTES + 1)
      const buf = Buffer.alloc(readLen)
      await handle.read(buf, 0, readLen, 0)
      const { text, truncated } = extractRtfText(buf)
      return { kind: 'rtf-text', text, truncated }
    } finally {
      await handle.close().catch(() => {})
    }
  }

  return {
    kind: 'unavailable',
    code: 'converter-unavailable',
    message: 'LibreOffice converter is unavailable for this document format',
  }
}

function wrapSidebarPost(
  deps: SidebarRoutesDeps,
  handler: (body: Record<string, unknown>, req: IncomingMessage, res: ServerResponse) => Promise<void>,
): (req: IncomingMessage, res: ServerResponse, peer?: unknown) => Promise<void> {
  return async (req, res, peer) => {
    const rejection = checkHostRequestRejection(req, deps.getConnection, peer)
    if (rejection !== undefined) {
      sendJson(res, rejection, { ok: false, code: rejection === 503 ? 'host-auth-unavailable' : 'unauthorized' })
      return
    }
    if (req.method !== 'POST') {
      res.writeHead(405, { allow: 'POST' }).end()
      return
    }
    const csrfError = enforceSameOriginPost(req)
    if (csrfError !== undefined) {
      sendJson(res, csrfError.status, csrfError)
      return
    }
    const parsed = await readBoundedJsonBody(req, MAX_SIDEBAR_JSON_BYTES)
    if (!parsed.ok) {
      sendJson(res, parsed.status, parsed)
      return
    }
    try {
      await handler(parsed.body, req, res)
    } catch (err) {
      console.error('[omnimux-viewer/sidebar-routes] unexpected error:', err)
      sendJson(res, 500, {
        ok: false,
        code: 'internal-error',
        message: 'Unexpected server error',
      })
    }
  }
}

function parseOptionalHostId(body: Record<string, unknown>, res: ServerResponse): { ok: true; hostId?: string } | { ok: false } {
  if (body.hostId === undefined) return { ok: true }
  if (typeof body.hostId !== 'string') {
    sendJson(res, 400, { ok: false, code: 'invalid-host-id', message: 'hostId must be a string' })
    return { ok: false }
  }
  return { ok: true, hostId: body.hostId }
}

export function createSidebarRoutes(deps: SidebarRoutesDeps): readonly {
  readonly path: string
  readonly handler: (req: IncomingMessage, res: ServerResponse, peer?: unknown) => Promise<void>
}[] {
  return [
    {
      path: SIDEBAR_MEDIA_ROUTE,
      handler: wrapSidebarPost(deps, async (body, _req, res) => {
        const hostIdArg = parseOptionalHostId(body, res)
        if (!hostIdArg.ok) return
        const auth = await authorizeSidebarFile({
          sessionId: String(body.sessionId ?? ''),
          path: String(body.path ?? ''),
          ...(hostIdArg.hostId !== undefined ? { hostId: hostIdArg.hostId } : {}),
          dshHomeDir: deps.dshHomeDir,
          getWorkspaceFiles: deps.getWorkspaceFiles,
        })
        if (!auth.ok) {
          sendJson(res, auth.status, auth)
          return
        }
        const key = deps.secret()
        if (key === undefined) {
          sendJson(res, 503, { ok: false, code: 'viewer-key-unavailable', message: 'Asset signing key not ready' })
          return
        }
        const ext = extname(auth.processPath).toLowerCase()
        const common = {
          bytes: auth.bytes,
          version: auth.version,
          ext: ext.replace(/^\./, ''),
          writable: auth.writable,
        }

        if (VIDEO_EXTS.has(ext)) {
          sendJson(res, 200, { ok: true, kind: 'video', url: assetUrlFor(key, auth.processPath), ...common })
          return
        }
        if (AUDIO_EXTS.has(ext)) {
          sendJson(res, 200, { ok: true, kind: 'audio', url: assetUrlFor(key, auth.processPath), ...common })
          return
        }
        if (FONT_EXTS.has(ext)) {
          sendJson(res, 200, { ok: true, kind: 'font', url: assetUrlFor(key, auth.processPath), ...common })
          return
        }
        if (DIRECT_IMAGE_EXTS.has(ext)) {
          sendJson(res, 200, { ok: true, kind: 'image', url: assetUrlFor(key, auth.processPath), converted: false, ...common })
          return
        }
        if (CONVERT_IMAGE_EXTS.has(ext)) {
          const conv = await convertExtendedImageToPng(auth.processPath, ext, auth.bytes, auth.mtimeMs, deps.cacheDir)
          if (!conv.ok) {
            sendJson(res, 200, { ok: false, code: conv.code, message: conv.message, ...common })
            return
          }
          sendJson(res, 200, {
            ok: true,
            kind: 'image',
            url: assetUrlFor(key, conv.outputPath),
            converted: true,
            cached: conv.cached,
            ...common,
          })
          return
        }
        if (OPENDOC_EXTS.has(ext) || ext === '.rtf') {
          const doc = await convertOfficeOrRtf(deps, String(body.sessionId ?? ''), auth.processPath, ext, auth.version)
          if (doc.kind === 'pdf') {
            sendJson(res, 200, {
              ok: true,
              kind: 'pdf',
              url: assetUrlFor(key, doc.path),
              converter: doc.converter,
              ...common,
            })
            return
          }
          if (doc.kind === 'rtf-text') {
            sendJson(res, 200, {
              ok: true,
              kind: 'rtf-text',
              text: doc.text,
              truncated: doc.truncated,
              ...common,
            })
            return
          }
          sendJson(res, 200, { ok: false, code: doc.code, message: doc.message, ...common })
          return
        }
        sendJson(res, 400, { ok: false, code: 'unsupported-format', message: `Unsupported sidebar media format: ${ext || 'none'}` })
      }),
    },
    {
      path: SIDEBAR_ARCHIVE_ROUTE,
      handler: wrapSidebarPost(deps, async (body, _req, res) => {
        const hostIdArg = parseOptionalHostId(body, res)
        if (!hostIdArg.ok) return
        const auth = await authorizeSidebarFile({
          sessionId: String(body.sessionId ?? ''),
          path: String(body.path ?? ''),
          ...(hostIdArg.hostId !== undefined ? { hostId: hostIdArg.hostId } : {}),
          dshHomeDir: deps.dshHomeDir,
          getWorkspaceFiles: deps.getWorkspaceFiles,
        })
        if (!auth.ok) {
          sendJson(res, auth.status, auth)
          return
        }
        const result = await inspectArchive(auth.processPath)
        sendJson(res, 200, { ok: result.supported, bytes: auth.bytes, version: auth.version, ...result })
      }),
    },
    {
      path: SIDEBAR_SQLITE_ROUTE,
      handler: wrapSidebarPost(deps, async (body, _req, res) => {
        const hostIdArg = parseOptionalHostId(body, res)
        if (!hostIdArg.ok) return
        const auth = await authorizeSidebarFile({
          sessionId: String(body.sessionId ?? ''),
          path: String(body.path ?? ''),
          ...(hostIdArg.hostId !== undefined ? { hostId: hostIdArg.hostId } : {}),
          dshHomeDir: deps.dshHomeDir,
          getWorkspaceFiles: deps.getWorkspaceFiles,
        })
        if (!auth.ok) {
          sendJson(res, auth.status, auth)
          return
        }
        const action = body.action === 'rows' ? 'rows' : 'schema'
        if (action === 'rows') {
          const table = typeof body.table === 'string' ? body.table : ''
          const rows = await querySqliteRows(auth.processPath, {
            table,
            ...(typeof body.offset === 'number' ? { offset: body.offset } : {}),
            ...(typeof body.limit === 'number' ? { limit: body.limit } : {}),
            ...(typeof body.search === 'string' ? { search: body.search } : {}),
          })
          sendJson(res, rows.isSqlite ? 200 : (rows.code === 'invalid-table' ? 400 : 200), { ok: rows.isSqlite, ...rows })
          return
        }
        const schema = await inspectSqliteSchema(auth.processPath)
        sendJson(res, 200, { ok: schema.isSqlite, ...schema })
      }),
    },
    {
      path: SIDEBAR_READ_TEXT_ROUTE,
      handler: wrapSidebarPost(deps, async (body, _req, res) => {
        const hostIdArg = parseOptionalHostId(body, res)
        if (!hostIdArg.ok) return
        const auth = await authorizeSidebarFile({
          sessionId: String(body.sessionId ?? ''),
          path: String(body.path ?? ''),
          ...(hostIdArg.hostId !== undefined ? { hostId: hostIdArg.hostId } : {}),
          dshHomeDir: deps.dshHomeDir,
          getWorkspaceFiles: deps.getWorkspaceFiles,
        })
        if (!auth.ok) {
          sendJson(res, auth.status, auth)
          return
        }
        const text = await readUtf8TextFile(auth.processPath, auth.bytes)
        if (!text.ok) {
          sendJson(res, text.status, text)
          return
        }
        sendJson(res, 200, {
          ok: true,
          content: text.content,
          hash: text.hash,
          bytes: text.bytes,
          version: auth.version,
          writable: auth.writable,
          encoding: 'utf-8',
        })
      }),
    },
    {
      path: SIDEBAR_WRITE_TEXT_ROUTE,
      handler: wrapSidebarPost(deps, async (body, _req, res) => {
        const hostIdArg = parseOptionalHostId(body, res)
        if (!hostIdArg.ok) return
        const auth = await authorizeSidebarFile({
          sessionId: String(body.sessionId ?? ''),
          path: String(body.path ?? ''),
          ...(hostIdArg.hostId !== undefined ? { hostId: hostIdArg.hostId } : {}),
          requireWritableRoot: true,
          dshHomeDir: deps.dshHomeDir,
          getWorkspaceFiles: deps.getWorkspaceFiles,
        })
        if (!auth.ok) {
          sendJson(res, auth.status, auth)
          return
        }
        if (typeof body.content !== 'string') {
          sendJson(res, 400, { ok: false, code: 'invalid-content', message: 'content must be a string' })
          return
        }
        const newBytes = Buffer.byteLength(body.content, 'utf8')
        if (newBytes > SIDEBAR_MAX_TEXT_BYTES) {
          sendJson(res, 413, { ok: false, code: 'too-large', message: 'Text exceeds 4 MB edit limit' })
          return
        }
        const current = await readUtf8TextFile(auth.processPath, auth.bytes)
        if (!current.ok) {
          sendJson(res, current.status, current)
          return
        }
        const expectedHash = typeof body.expectedHash === 'string' ? body.expectedHash : undefined
        const force = body.force === true
        if (!force && expectedHash === undefined) {
          sendJson(res, 400, {
            ok: false,
            code: 'missing-expected-hash',
            message: 'expectedHash is required unless force is true',
          })
          return
        }
        if (!force && expectedHash !== current.hash) {
          sendJson(res, 409, {
            ok: false,
            code: 'version-conflict',
            message: 'File changed on disk since it was opened',
            currentHash: current.hash,
            currentVersion: auth.version,
            currentContent: current.content,
          })
          return
        }
        const saved = await atomicWriteUtf8(auth.processPath, body.content)
        sendJson(res, 200, {
          ok: true,
          hash: saved.hash,
          bytes: saved.bytes,
          version: saved.version,
        })
      }),
    },
  ]
}
