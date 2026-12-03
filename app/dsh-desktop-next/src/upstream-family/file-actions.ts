/**
 * Trusted-window Chromium downloads and clipboard fallback reads, ported from upstream Desktop's `file-actions.ts`.
 * The Host bundle imports src/upstream-family.ts, which re-exports this module, so Electron arrives as an argument.
 */
import { randomUUID } from 'node:crypto'
import { lookup as dnsLookup } from 'node:dns/promises'
import { closeSync, mkdirSync, openSync, realpathSync, rmSync } from 'node:fs'
import * as http from 'node:http'
import * as https from 'node:https'
import { isIP } from 'node:net'
import { dirname, extname, join } from 'node:path'
import { Readable, type Transform } from 'node:stream'
import { createBrotliDecompress, createGunzip, createInflate } from 'node:zlib'
import type { FileSaveResult } from '@deepseek-ai/dsh-client-ui-file-actions/types'
import { resolveDragFileName } from '@deepseek-ai/dsh-util-file-drag'
import type { BrowserWindow, IpcMainInvokeEvent } from 'electron'
import { FILE_ACTIONS_IPC } from './file-actions-ipc.ts'

const MAX_IMAGE_REDIRECTS = 5

const BLOCKED_HOSTNAMES = new Set([
  'localhost',
  'localhost.localdomain',
  'ip6-localhost',
  'ip6-loopback',
  '0.0.0.0',
  'instance-data',
  'metadata',
  'metadata.google.internal',
  'metadata.goog',
])
const BLOCKED_HOST_SUFFIXES = ['.localhost', '.local', '.internal', '.home.arpa', '.localdomain'] as const

function isAlternativeNumericIpv4Host(hostname: string): boolean {
  if (/^\d+$/u.test(hostname) || /^0x[0-9a-f]+$/iu.test(hostname)) return true
  const parts = hostname.split('.')
  return parts.length >= 2 && parts.length <= 4 && parts.every(part => /^(?:0x[0-9a-f]+|0[0-7]*|[1-9]\d*)$/iu.test(part))
}

function isPrivateIpv4(address: string): boolean {
  const parts = address.split('.')
  if (parts.length !== 4 || !parts.every(part => /^\d{1,3}$/u.test(part))) return false
  const octets = parts.map(Number)
  if (octets.some(value => value > 255)) return false
  const [a, b, c] = octets as [number, number, number, number]
  if (a === 0 || a === 10 || a === 127) return true
  if (a === 100 && b >= 64 && b <= 127) return true
  if (a === 169 && b === 254) return true
  if (a === 172 && b >= 16 && b <= 31) return true
  if (a === 192 && b === 0 && c === 0) return true
  if (a === 192 && b === 0 && c === 2) return true
  if (a === 192 && b === 88 && c === 99) return true
  if (a === 192 && b === 168) return true
  if (a === 198 && (b === 18 || b === 19)) return true
  if (a === 198 && b === 51 && c === 100) return true
  if (a === 203 && b === 0 && c === 113) return true
  return a >= 224
}

const ALLOWED_IMAGE_MEDIA_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/jpg',
  'image/gif',
  'image/webp',
  'image/avif',
  'image/bmp',
  'image/x-icon',
  'image/vnd.microsoft.icon',
  'image/tiff',
  'image/heic',
  'image/heif',
  'image/apng',
])

function expandIpv6Words(bare: string): number[] | null {
  const halves = bare.split('::')
  if (halves.length > 2) return null
  const parsePart = (part: string): number[] | null => {
    if (part === '') return []
    const tokens = part.split(':')
    const words: number[] = []
    for (let i = 0; i < tokens.length; i++) {
      const token = tokens[i]!
      if (token.includes('.')) {
        if (i !== tokens.length - 1) return null
        const octets = token.split('.')
        if (octets.length !== 4 || !octets.every(o => /^\d{1,3}$/u.test(o))) return null
        const nums = octets.map(Number)
        if (nums.some(n => n > 255)) return null
        words.push((nums[0]! << 8) | nums[1]!, (nums[2]! << 8) | nums[3]!)
      } else {
        if (!/^[0-9a-f]{1,4}$/u.test(token)) return null
        words.push(Number.parseInt(token, 16))
      }
    }
    return words
  }
  const left = parsePart(halves[0] ?? '')
  const right = halves.length === 2 ? parsePart(halves[1] ?? '') : []
  if (left === null || right === null) return null
  if (halves.length === 1) return left.length === 8 ? left : null
  const fill = 8 - left.length - right.length
  if (fill < 1) return null
  return [...left, ...new Array<number>(fill).fill(0), ...right]
}

function isPrivateIpv6(address: string): boolean {
  if (address.includes('%')) return true
  const words = expandIpv6Words(address)
  if (words === null) return true
  const [w0, w1, , , , w5, w6, w7] = words as [number, number, number, number, number, number, number, number]
  const allZeroPrefix = words[0] === 0 && words[1] === 0 && words[2] === 0 && words[3] === 0 && words[4] === 0
  // IPv4-mapped (::ffff:0:0/96): delegate embedded IPv4 check
  if (allZeroPrefix && w5 === 0xffff) {
    return isPrivateIpv4(`${w6 >> 8}.${w6 & 0xff}.${w7 >> 8}.${w7 & 0xff}`)
  }
  // Fail-closed: only allow global unicast 2000::/3 outside reserved sub-ranges
  if ((w0 & 0xe000) !== 0x2000) return true
  // 2001::/23 (Teredo, ORCHID, benchmarking, etc.)
  if (w0 === 0x2001 && w1 < 0x0200) return true
  // 2001:db8::/32 (documentation)
  if (w0 === 0x2001 && w1 === 0x0db8) return true
  // 2002::/16 (6to4)
  if (w0 === 0x2002) return true
  // 3fff::/20 (documentation, RFC 9637)
  if (w0 === 0x3fff && w1 < 0x1000) return true
  return false
}

export function isPrivateIpAddress(address: string): boolean {
  const normalized = address.trim().toLowerCase().replace(/^\[|\]$/gu, '')
  if (!normalized || normalized.includes('%')) return true
  const version = isIP(normalized)
  if (version === 4) return isPrivateIpv4(normalized)
  if (version === 6) return isPrivateIpv6(normalized)
  return true
}

export function isBlockedImageHost(hostname: string): boolean {
  const bare = hostname.trim().toLowerCase().replace(/\.+$/u, '').replace(/^\[|\]$/gu, '')
  if (!bare) return true
  if (BLOCKED_HOSTNAMES.has(bare)) return true
  if (BLOCKED_HOST_SUFFIXES.some(suffix => bare.endsWith(suffix))) return true
  if (bare.includes('%')) return true
  if (isIP(bare) !== 0) return isPrivateIpAddress(bare)
  if (isAlternativeNumericIpv4Host(bare)) return true
  return false
}

export function isAllowedImageMediaType(contentType: string): boolean {
  const trimmed = contentType.trim()
  if (trimmed === '') return true
  const mime = trimmed.split(';')[0]?.trim().toLowerCase() ?? ''
  return ALLOWED_IMAGE_MEDIA_TYPES.has(mime)
}

const VALID_BMP_DIB_SIZES = new Set([12, 16, 40, 52, 56, 64, 108, 124])

export function sniffAllowedImageMime(bytes: Uint8Array): string | null {
  if (bytes.length < 3) return null
  // PNG / APNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    bytes.length >= 8
    && bytes[0] === 0x89
    && bytes[1] === 0x50
    && bytes[2] === 0x4e
    && bytes[3] === 0x47
    && bytes[4] === 0x0d
    && bytes[5] === 0x0a
    && bytes[6] === 0x1a
    && bytes[7] === 0x0a
  ) {
    return 'image/png'
  }
  // JPEG: FF D8 FF
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg'
  }
  // GIF: GIF87a / GIF89a
  if (
    bytes.length >= 6
    && bytes[0] === 0x47
    && bytes[1] === 0x49
    && bytes[2] === 0x46
    && bytes[3] === 0x38
    && (bytes[4] === 0x37 || bytes[4] === 0x39)
    && bytes[5] === 0x61
  ) {
    return 'image/gif'
  }
  // WebP: RIFF....WEBP
  if (
    bytes.length >= 12
    && bytes[0] === 0x52
    && bytes[1] === 0x49
    && bytes[2] === 0x46
    && bytes[3] === 0x46
    && bytes[8] === 0x57
    && bytes[9] === 0x45
    && bytes[10] === 0x42
    && bytes[11] === 0x50
  ) {
    return 'image/webp'
  }
  // BMP: 'BM', reserved zero bytes (6..9), data offset >= 26, standard DIB header size
  if (
    bytes.length >= 18
    && bytes[0] === 0x42
    && bytes[1] === 0x4d
    && bytes[6] === 0
    && bytes[7] === 0
    && bytes[8] === 0
    && bytes[9] === 0
  ) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    const dataOffset = view.getUint32(10, true)
    const dibSize = view.getUint32(14, true)
    if (dataOffset >= 26 && VALID_BMP_DIB_SIZES.has(dibSize)) {
      return 'image/bmp'
    }
  }
  // ICO: 00 00 01 00, image count >= 1, minimum 1 directory entry (22 bytes)
  if (
    bytes.length >= 22
    && bytes[0] === 0x00
    && bytes[1] === 0x00
    && bytes[2] === 0x01
    && bytes[3] === 0x00
  ) {
    const count = bytes[4]! | (bytes[5]! << 8)
    if (count >= 1) return 'image/x-icon'
  }
  // TIFF: II*\0 or MM\0*
  if (
    bytes.length >= 8
    && ((bytes[0] === 0x49 && bytes[1] === 0x49 && bytes[2] === 0x2a && bytes[3] === 0x00)
      || (bytes[0] === 0x4d && bytes[1] === 0x4d && bytes[2] === 0x00 && bytes[3] === 0x2a))
  ) {
    return 'image/tiff'
  }
  // AVIF / HEIC / HEIF via ISO BMFF 'ftyp'
  if (
    bytes.length >= 12
    && bytes[4] === 0x66
    && bytes[5] === 0x74
    && bytes[6] === 0x79
    && bytes[7] === 0x70
  ) {
    const brand = String.fromCharCode(bytes[8]!, bytes[9]!, bytes[10]!, bytes[11]!)
    if (brand === 'avif' || brand === 'avis') return 'image/avif'
    if (brand === 'heic' || brand === 'heix' || brand === 'hevc' || brand === 'hevx') return 'image/heic'
    if (brand === 'mif1' || brand === 'msf1' || brand === 'heif') return 'image/heif'
  }
  return null
}

/** The Electron main-process modules the file actions use. */
export type FileActionsElectron = Pick<typeof import('electron'), 'app' | 'ipcMain' | 'net' | 'session'>

/** HTTP statuses whose Response must be constructed without a body stream. */
const NULL_BODY_STATUSES = new Set([204, 205, 304])

/**
 * Read a duration that `setTimeout` accepts without clamping.
 * @param name - variable to read; the validation error names it.
 * @param fallback - value used when the variable is unset.
 * @returns integer milliseconds from 1000 through 2147483647.
 */
function resolveDurationMs(name: string, fallback: number): number {
  const value = Number(process.env[name] ?? fallback)
  if (!Number.isSafeInteger(value) || value < 1_000 || value > 2_147_483_647) {
    throw new Error(`${name} must be an integer from 1000 through 2147483647`)
  }
  return value
}

/**
 * The saved file as the client should name it: the Host reveals only a path it verifies as canonical, which one below
 * a linked Downloads directory is not.
 * @param path - completed destination.
 * @returns its real path, or the path itself if the file has gone already.
 */
function completedPath(path: string): string {
  try { return realpathSync.native(path) } catch { return path }
}

/** @param value - untrusted IPC input. @returns captured URL and destination policy. */
function saveRequest(value: unknown): { url: URL; name?: string; mediaType?: string; mode: 'download' | 'saveAs' } {
  if (typeof value !== 'object' || value === null
    || !('url' in value) || typeof value.url !== 'string'
    || ('name' in value && typeof value.name !== 'string')
    || ('mediaType' in value && typeof value.mediaType !== 'string')
    || !('mode' in value) || (value.mode !== 'download' && value.mode !== 'saveAs')) throw new Error('Invalid file save request')
  const url = new URL(value.url)
  if (!['https:', 'http:', 'blob:', 'data:'].includes(url.protocol) || url.username || url.password) throw new Error('Unsupported file source')
  return { url, mode: value.mode,
    ...'name' in value ? { name: value.name as string } : {},
    ...'mediaType' in value ? { mediaType: value.mediaType as string } : {},
  }
}

export type PinnedImageAddress = { address: string; family: 4 | 6 }
export type PinnedImageRequestFn = typeof https.request

function buildPinnedImageLookup(addresses: readonly PinnedImageAddress[]): NonNullable<https.RequestOptions['lookup']> {
  const normalized = addresses.map(entry => ({ address: entry.address, family: entry.family }))
  return ((_hostname, opts, cb) => {
    const callback = typeof opts === 'function' ? opts : cb
    if (typeof callback !== 'function') return
    if (opts && typeof opts === 'object' && 'all' in opts && opts.all) {
      ;(callback as (err: NodeJS.ErrnoException | null, addresses: PinnedImageAddress[]) => void)(null, normalized)
      return
    }
    const requestedFamily = opts && typeof opts === 'object' && 'family' in opts ? opts.family : undefined
    const picked = requestedFamily === 4 || requestedFamily === 6
      ? normalized.find(entry => entry.family === requestedFamily)
      : normalized[0]
    if (!picked) {
      const err = Object.assign(new Error('Pinned address family mismatch'), { code: 'ENOTFOUND' })
      ;(callback as (err: NodeJS.ErrnoException | null, address: string, family: number) => void)(err, '', 0)
      return
    }
    ;(callback as (err: NodeJS.ErrnoException | null, address: string, family: number) => void)(
      null,
      picked.address,
      picked.family,
    )
  }) as NonNullable<https.RequestOptions['lookup']>
}

function decodeImageBodyStream(incoming: http.IncomingMessage): { stream: Readable; decoded: boolean } {
  const encoding = String(incoming.headers['content-encoding'] ?? '').trim().toLowerCase()
  let decoder: Transform | null = null
  if (encoding === 'gzip' || encoding === 'x-gzip') decoder = createGunzip()
  else if (encoding === 'deflate') decoder = createInflate()
  else if (encoding === 'br') decoder = createBrotliDecompress()
  if (decoder === null) return { stream: incoming, decoded: false }
  incoming.on('error', (error) => {
    decoder!.destroy(error)
  })
  return { stream: incoming.pipe(decoder), decoded: true }
}

/**
 * Request one hop of an original image using Node `http(s).request` pinned to the pre-validated IP addresses,
 * preventing DNS rebinding and omitting cookies, credentials, and referrer headers.
 * @param url - validated hop target.
 * @param pinnedAddresses - validated public IP addresses from DNS or literal URL.
 * @param signal - stops the request and its body.
 * @param requestImpl - optional Node `http(s).request` override for deterministic tests.
 * @returns the hop's response.
 */
function requestPinnedImageHop(
  url: URL,
  pinnedAddresses: readonly PinnedImageAddress[],
  signal: AbortSignal,
  requestImpl?: PinnedImageRequestFn,
): Promise<Response> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted()
    if (pinnedAddresses.length === 0) {
      reject(new Error('Invalid image URL'))
      return
    }
    const isHttps = url.protocol === 'https:'
    const bareHost = url.hostname.trim().toLowerCase().replace(/\.+$/u, '').replace(/^\[|\]$/gu, '')
    const requestFn = requestImpl ?? (isHttps ? https.request : http.request)
    let body: Readable | undefined
    let incomingStream: http.IncomingMessage | undefined
    let settled = false
    let request: http.ClientRequest | undefined
    let destroyOnAssign = false
    const abort = (): void => {
      const reason = signal.reason instanceof Error ? signal.reason : new Error('Aborted')
      if (body) body.destroy(reason)
      else incomingStream?.destroy(reason)
      request?.destroy(reason)
      if (!settled) {
        settled = true
        reject(reason)
      }
    }
    request = requestFn({
      hostname: bareHost,
      port: url.port ? Number(url.port) : isHttps ? 443 : 80,
      path: `${url.pathname}${url.search}`,
      method: 'GET',
      headers: { 'accept-encoding': 'identity' },
      agent: false,
      lookup: buildPinnedImageLookup(pinnedAddresses),
      ...(isHttps && isIP(bareHost) === 0 ? { servername: bareHost } : {}),
    }, (incoming) => {
      if (settled) {
        incoming.on('error', () => {})
        incoming.resume()
        return
      }
      settled = true
      incomingStream = incoming
      try {
        const status = incoming.statusCode ?? 500
        if (!Number.isInteger(status) || status < 200 || status > 599) {
          throw new Error('Original image unavailable')
        }
        const headers = new Headers()
        for (const [name, value] of Object.entries(incoming.headers)) {
          for (const item of Array.isArray(value) ? value : [value]) {
            if (typeof item === 'string') headers.append(name, item)
          }
        }
        if ([301, 302, 303, 307, 308].includes(status)) {
          signal.removeEventListener('abort', abort)
          incoming.on('error', () => {})
          incoming.destroy()
          if (request) request.destroy()
          else destroyOnAssign = true
          resolve(new Response(null, { status, headers }))
          return
        }
        if (NULL_BODY_STATUSES.has(status)) {
          signal.removeEventListener('abort', abort)
          incoming.on('error', () => {})
          incoming.resume()
          if (request) request.destroy()
          else destroyOnAssign = true
          resolve(new Response(null, { status, headers }))
          return
        }
        const { stream, decoded } = decodeImageBodyStream(incoming)
        body = stream
        if (decoded) {
          headers.delete('content-encoding')
          headers.delete('content-length')
        }
        const originalDestroy = body.destroy.bind(body)
        body.destroy = ((error?: Error) => {
          signal.removeEventListener('abort', abort)
          if (body !== incoming) incoming.destroy(error)
          request?.destroy(error)
          return originalDestroy(error)
        }) as typeof body.destroy
        body.once('close', () => {
          signal.removeEventListener('abort', abort)
          request?.destroy()
        })
        body.once('end', () => {
          signal.removeEventListener('abort', abort)
        })
        resolve(new Response(
          Readable.toWeb(body) as unknown as ReadableStream<Uint8Array>,
          { status, headers },
        ))
      } catch (error) {
        signal.removeEventListener('abort', abort)
        incoming.on('error', () => {})
        if (body) body.destroy(error as Error)
        else incoming.destroy(error as Error)
        if (request) request.destroy(error as Error)
        else destroyOnAssign = true
        reject(error as Error)
      }
    })
    if (destroyOnAssign) {
      request.destroy()
    } else {
      signal.addEventListener('abort', abort, { once: true })
    }
    request.on('error', (error) => {
      signal.removeEventListener('abort', abort)
      if (!settled) {
        settled = true
        reject(error)
      }
    })
    request.end()
  })
}

/**
 * Install trusted-window original-file operations.
 * @param electron - Electron main-process modules.
 * @param assertOwner - rejects shell pages, subframes, and unowned windows.
 * @param hostUrl - current application Host excluded from image reads.
 * @param resolveHost - optional DNS host resolver override for tests.
 * @param requestImpl - optional Node `http(s).request` override for tests.
 */
export type ImageHostResolver = (hostname: string) => Promise<readonly { address: string; family?: number }[]>

const defaultImageHostResolver: ImageHostResolver = (hostname) => dnsLookup(hostname, { all: true, verbatim: true })

export function installFileActions(
  electron: FileActionsElectron,
  assertOwner: (event: IpcMainInvokeEvent) => BrowserWindow,
  hostUrl: () => string | undefined = () => undefined,
  resolveHost: ImageHostResolver = defaultImageHostResolver,
  requestImpl?: PinnedImageRequestFn,
): void {
  const { app, ipcMain, session } = electron
  const timeoutMs = resolveDurationMs('DSH_DESKTOP_IMAGE_READ_TIMEOUT_MS', 30_000)
  const maxBytes = Number(process.env.DSH_DESKTOP_IMAGE_READ_MAX_BYTES ?? 64 * 1024 * 1024)
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) throw new Error('DSH_DESKTOP_IMAGE_READ_MAX_BYTES must be a positive integer')
  // Keyed by the URL fragment: Chromium reports a URL in its own canonical form (`|` in a path becomes `%7C`), but keeps the fragment.
  const pending = new Map<string, {
    event: IpcMainInvokeEvent
    owner: BrowserWindow
    request: ReturnType<typeof saveRequest>
    finish: (result: FileSaveResult | Error) => void
    started: () => void
    item?: Electron.DownloadItem
  }>()
  session.defaultSession.on('will-download', (_event, item, contents) => {
    const url = item.getURLChain()[0]
    const hash = url === undefined ? '' : new URL(url).hash
    if (!hash.startsWith('#dsh-download=')) return
    const entry = pending.get(hash)
    if (entry === undefined || entry.owner.webContents !== contents) { item.cancel(); return }
    entry.started()
    entry.item = item
    let reserved: string | undefined
    try {
      assertOwner(entry.event)
      const name = resolveDragFileName({
        name: entry.request.name ?? item.getFilename(),
        mediaType: item.getMimeType() || entry.request.mediaType || '',
      })
      let destination = join(app.getPath('downloads'), name)
      // A Linux home need not have a Downloads directory yet.
      mkdirSync(dirname(destination), { recursive: true })
      if (entry.request.mode === 'saveAs') {
        // Without a title, Windows and Linux dialogs show the whole URL, with its fragment or `data:` payload.
        item.setSaveDialogOptions({ title: name, defaultPath: destination, properties: ['showOverwriteConfirmation', 'createDirectory'] })
      } else {
        const extension = extname(destination)
        const stem = destination.slice(0, destination.length - extension.length)
        for (let index = 0; ; index++) {
          destination = index === 0 ? `${stem}${extension}` : `${stem} (${index})${extension}`
          try { closeSync(openSync(destination, 'wx')); break }
          catch (error) {
            if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'EEXIST') continue
            throw error
          }
        }
        reserved = destination
        item.setSavePath(destination)
      }
      // A network failure only pauses the item for a resume that nothing here offers; it would never finish on its own.
      let interrupted = false
      item.on('updated', (_event, state) => {
        if (state !== 'interrupted' || interrupted) return
        interrupted = true
        setImmediate(() => { item.cancel() })
      })
      item.once('done', (_event, state) => {
        try {
          if (state !== 'completed') {
            if (reserved !== undefined) rmSync(reserved, { force: true })
            entry.finish(state === 'cancelled' && !interrupted ? { status: 'cancelled' } : new Error('File download interrupted'))
            return
          }
          if (!pending.has(hash)) return
          assertOwner(entry.event)
          entry.finish({ status: 'saved', path: completedPath(item.getSavePath()) })
        } catch (error) { entry.finish(error instanceof Error ? error : new Error('File download unavailable')) }
      })
    } catch (error) {
      item.cancel()
      try { if (reserved !== undefined) rmSync(reserved, { force: true }) }
      catch (cleanupError) {
        entry.finish(new AggregateError([error, cleanupError], 'File download failed and its partial file could not be removed'))
        return
      }
      entry.finish(error instanceof Error ? error : new Error('File download unavailable'))
    }
  })
  const downloadTimeoutMs = resolveDurationMs('DSH_DESKTOP_FILE_DOWNLOAD_TIMEOUT_MS', 300_000)
  ipcMain.handle(FILE_ACTIONS_IPC.save, (event, value: unknown): Promise<FileSaveResult> => {
    const owner = assertOwner(event)
    const request = saveRequest(value)
    // Fragments do not change the fetched resource; each native request has its own completion identity.
    request.url.hash = `dsh-download=${randomUUID()}`
    const { hash } = request.url
    return new Promise((resolve, reject) => {
      const contents = owner.webContents
      const finish = (result: FileSaveResult | Error): void => {
        if (!pending.delete(hash)) return
        clearTimeout(timer)
        owner.removeListener('closed', cancel)
        contents.removeListener('did-start-navigation', navigate)
        if (result instanceof Error) reject(result)
        else resolve(result)
      }
      const cancel = (): void => {
        const item = pending.get(hash)?.item
        finish({ status: 'cancelled' })
        item?.cancel()
      }
      const navigate = (_event: Electron.Event, _url: string, inPlace: boolean, mainFrame: boolean): void => {
        if (mainFrame && !inPlace) cancel()
      }
      const timer = setTimeout(() => {
        const item = pending.get(hash)?.item
        finish(new Error('File download timed out'))
        item?.cancel()
      }, downloadTimeoutMs)
      pending.set(hash, { event, owner, request, finish, started: () => { clearTimeout(timer) } })
      owner.once('closed', cancel)
      contents.on('did-start-navigation', navigate)
      try { contents.downloadURL(request.url.href) }
      catch (error) { finish(error instanceof Error ? error : new Error('File download unavailable')) }
    })
  })
  ipcMain.handle(FILE_ACTIONS_IPC.clipboardImageRead, async (event, value: unknown) => {
    const owner = assertOwner(event)
    if (typeof value !== 'string') throw new Error('Invalid image URL')
    const parseAndCheckLiteralUrl = (rawValue: string): URL => {
      const url = new URL(rawValue)
      const host = hostUrl()
      const application = host === undefined ? undefined : new URL(host)
      if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password
        || isBlockedImageHost(url.hostname)
        || application !== undefined && url.port === application.port
        && (url.hostname === application.hostname || ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))) {
        throw new Error('Invalid image URL')
      }
      return url
    }
    const verifyResolvedAddress = async (url: URL, signal: AbortSignal): Promise<PinnedImageAddress[]> => {
      const bareHost = url.hostname.trim().toLowerCase().replace(/\.+$/u, '').replace(/^\[|\]$/gu, '')
      const literalFamily = isIP(bareHost)
      if (literalFamily === 4 || literalFamily === 6) {
        return [{ address: bareHost, family: literalFamily }]
      }
      const resolved = await new Promise<readonly { address: string; family?: number }[]>((resolve, reject) => {
        if (signal.aborted) { reject(signal.reason); return }
        const onAbort = (): void => { reject(signal.reason) }
        signal.addEventListener('abort', onAbort, { once: true })
        resolveHost(bareHost).then(
          value => { signal.removeEventListener('abort', onAbort); resolve(value) },
          error => { signal.removeEventListener('abort', onAbort); reject(error) },
        )
      }).catch((error: unknown) => {
        if (signal.aborted) throw signal.reason
        throw new Error('Original image unavailable', { cause: error })
      })
      signal.throwIfAborted()
      if (resolved.length === 0) throw new Error('Invalid image URL')
      const pinned: PinnedImageAddress[] = []
      for (const entry of resolved) {
        if (typeof entry.address !== 'string') throw new Error('Invalid image URL')
        const normalized = entry.address.trim().toLowerCase().replace(/^\[|\]$/gu, '')
        const detected = isIP(normalized)
        if (detected !== 4 && detected !== 6) throw new Error('Invalid image URL')
        if (entry.family !== undefined && entry.family !== detected) throw new Error('Invalid image URL')
        if (isPrivateIpAddress(normalized)) {
          throw new Error('Invalid image URL')
        }
        pinned.push({ address: normalized, family: detected })
      }
      return pinned
    }
    let url = parseAndCheckLiteralUrl(value)
    const contents = owner.webContents
    const lifetime = new AbortController()
    const abort = (): void => { lifetime.abort() }
    owner.once('closed', abort)
    const navigate = (_event: Electron.Event, _url: string, inPlace: boolean, mainFrame: boolean): void => {
      if (mainFrame && !inPlace) abort()
    }
    contents.on('did-start-navigation', navigate)
    try {
      const signal = AbortSignal.any([lifetime.signal, AbortSignal.timeout(timeoutMs)])
      let response: Response
      for (let redirects = 0; ; redirects++) {
        const pinnedAddresses = await verifyResolvedAddress(url, signal)
        response = await requestPinnedImageHop(url, pinnedAddresses, signal, requestImpl)
        if (![301, 302, 303, 307, 308].includes(response.status)) break
        await response.body?.cancel()
        const location = response.headers.get('location')
        if (redirects >= MAX_IMAGE_REDIRECTS || location === null) throw new Error('Invalid image redirect')
        url = parseAndCheckLiteralUrl(new URL(location, url).href)
      }
      if (!response.ok) {
        await response.body?.cancel()
        throw new Error('Original image unavailable')
      }
      const mediaType = response.headers.get('content-type') ?? ''
      if (!isAllowedImageMediaType(mediaType)) {
        await response.body?.cancel()
        throw new Error('Unsupported image media type')
      }
      const reader = response.body?.getReader()
      if (reader === undefined) throw new Error('Original image unavailable')
      const chunks: Uint8Array[] = []
      let size = 0
      try {
        for (;;) {
          const chunk = await reader.read()
          if (chunk.done) break
          size += chunk.value.byteLength
          if (size > maxBytes) throw new Error('Original image exceeds the download limit')
          chunks.push(chunk.value)
        }
      } finally { await reader.cancel(); reader.releaseLock() }
      assertOwner(event)
      lifetime.signal.throwIfAborted()
      const bytes = new Uint8Array(Buffer.concat(chunks))
      if (sniffAllowedImageMime(bytes) === null) throw new Error('Unsupported image media type')
      return { bytes, mediaType }
    } finally {
      owner.removeListener('closed', abort)
      contents.removeListener('did-start-navigation', navigate)
    }
  })
}
