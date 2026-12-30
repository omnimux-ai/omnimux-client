/**
 * `product-media` provider for the Hub `mediaResolver` seam and managed media
 * reference resolver for `omnimux-products`.
 *
 * Security invariants:
 * - Every file must belong to a registered product media entry in `library`.
 * - Every path segment beneath the product media directory must be non-symlink
 *   (allowing only macOS root OS aliases `/var -> /private/var` and `/tmp -> /private/tmp`
 *   when canonicalized), and the leaf must be a regular non-empty file.
 * - Leading bytes are checked with a strict magic-byte allowlist (blocking SVG,
 *   HTML, scripts, padded comments, `<iframe>` fragments, and non-media payloads).
 * - Error messages never leak host filesystem paths.
 */
import { createHash } from 'node:crypto'
import { constants as fsConstants, lstatSync, realpathSync } from 'node:fs'
import { open, stat } from 'node:fs/promises'
import { basename, extname, isAbsolute, join, parse as parsePath, relative, resolve, sep } from 'node:path'
import { sniffProductMediaType } from './local-media-ingest.js'
import { mediaDirOf } from './paths.js'

const BLOCK_BYTES = 256 * 1024
const INTEGRITY_CACHE_CAPACITY = 128
const CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/u
const VIRTUAL_PREFIXES = ['@product/', '@products/', '@产品/', '@materials/products/']
const METADATA_EXTS = new Set(['.json', '.prd'])
const DARWIN_OS_ROOT_SYMLINKS = new Map([
  ['/var', '/private/var'],
  ['/tmp', '/private/tmp'],
])

const ALLOWED_MEDIA_MIME_BY_EXT = Object.freeze({
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.avif': 'image/avif',
  '.bmp': 'image/bmp',
  '.heic': 'image/heic',
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.mov': 'video/quicktime',
  '.webm': 'video/webm',
  '.mkv': 'video/x-matroska',
  '.avi': 'video/x-msvideo',
  '.flv': 'video/x-flv',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.wav': 'audio/wav',
  '.flac': 'audio/flac',
  '.ogg': 'audio/ogg',
  '.opus': 'audio/ogg',
  '.aiff': 'audio/aiff',
})

function mediaError(code, message) {
  const error = new Error(message)
  error.code = code
  return error
}

function sha256Hex(buffer) {
  return createHash('sha256').update(buffer).digest('hex')
}

function fileIdentity(info) {
  return `${info.dev}:${info.ino}:${info.size}:${info.mtimeNs}`
}

function extOf(filePath) {
  return extname(String(filePath || '')).toLowerCase()
}

function isStrictlyInside(root, target) {
  const rel = relative(root, target)
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)
}

function isOutside(rel) {
  return !rel || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)
}

function sniffVerifiedProductMime(head, fileName) {
  if (!Buffer.isBuffer(head) || head.length < 4) return null
  const ext = extOf(fileName)
  if (!Object.hasOwn(ALLOWED_MEDIA_MIME_BY_EXT, ext)) return null
  const expectedMime = ALLOWED_MEDIA_MIME_BY_EXT[ext]

  const detected = sniffProductMediaType(head)
  if (detected?.mime) {
    // Reject short 2-byte `BM` prefix payloads (e.g. `BM<script>`) by verifying BMP reserved fields are zero.
    if (detected.mime === 'image/bmp') {
      if (head.length < 14 || head.readUInt16LE(6) !== 0 || head.readUInt16LE(8) !== 0) return null
    }
    let resolvedMime = detected.mime
    if (resolvedMime === 'video/mp4' && ext === '.m4a') resolvedMime = 'audio/mp4'
    else if (resolvedMime === 'video/x-m4v' && ext === '.m4v') resolvedMime = 'video/mp4'
    else if (resolvedMime === 'video/webm' && ext === '.mkv') resolvedMime = 'video/x-matroska'
    return resolvedMime === expectedMime ? resolvedMime : null
  }

  // Extension-gated container / audio magic bytes accepted by product media.
  if (ext === '.wav' && head.length >= 12 && head.subarray(0, 4).toString('ascii') === 'RIFF' && head.subarray(8, 12).toString('ascii') === 'WAVE') {
    return expectedMime
  }
  if (ext === '.m4a' && head.length >= 12 && head.subarray(4, 8).toString('ascii') === 'ftyp') {
    const brand = head.subarray(8, 12).toString('ascii').toLowerCase()
    if (['m4a ', 'm4b ', 'isom', 'iso2', 'mp42'].includes(brand)) return expectedMime
  }
  if (ext === '.flac' && head.length >= 8 && head.subarray(0, 4).toString('ascii') === 'fLaC' && (head[4] & 0x7f) === 0) {
    return expectedMime
  }
  if ((ext === '.ogg' || ext === '.opus') && head.length >= 6 && head.subarray(0, 4).toString('ascii') === 'OggS' && head[4] === 0 && (head[5] & 0xf8) === 0) {
    return expectedMime
  }
  if (ext === '.mp3') {
    const isId3v2 = head.length >= 10
      && head.subarray(0, 3).toString('ascii') === 'ID3'
      && head[3] >= 2 && head[3] <= 4
      && head[4] === 0
      && (head[5] & 0x0f) === 0
      && ((head[6] | head[7] | head[8] | head[9]) & 0x80) === 0
    const isMpegFrame = head.length >= 4
      && head[0] === 0xff
      && (head[1] & 0xe0) === 0xe0
      && head[1] !== 0xfe && head[1] !== 0xff
      && ((head[1] >> 3) & 0x03) !== 1
      && ((head[1] >> 1) & 0x03) !== 0
      && ((head[2] >> 4) & 0x0f) !== 0x0f
      && ((head[2] >> 2) & 0x03) !== 0x03
    if (isId3v2 || isMpegFrame) return expectedMime
  }
  if (ext === '.aac') {
    const isAdtsFrame = head.length >= 7
      && head[0] === 0xff
      && (head[1] & 0xf6) === 0xf0
      && ((head[2] >> 2) & 0x0f) !== 0x0f
    if (isAdtsFrame) return expectedMime
  }
  if (ext === '.flv' && head.length >= 9) {
    if (
      head.subarray(0, 3).toString('ascii') === 'FLV'
      && head[3] === 0x01
      && (head[4] & 0xfa) === 0
      && head.readUInt32BE(5) >= 9
    ) {
      return expectedMime
    }
  }
  if (ext === '.aiff' && head.length >= 12) {
    const form = head.subarray(8, 12).toString('ascii')
    if (head.subarray(0, 4).toString('ascii') === 'FORM' && (form === 'AIFF' || form === 'AIFC')) {
      return expectedMime
    }
  }
  return null
}

function hasOsOnlySymlinkRoot(configuredRoot) {
  const { root } = parsePath(configuredRoot)
  const parts = configuredRoot.slice(root.length).split(sep).filter(Boolean)
  let current = root
  for (let i = 0; i < parts.length; i += 1) {
    current = join(current, parts[i])
    const st = lstatSync(current)
    if (st.isSymbolicLink()) {
      if (process.platform === 'darwin' && i === 0 && current !== configuredRoot && DARWIN_OS_ROOT_SYMLINKS.has(current)) {
        if (realpathSync(current) === DARWIN_OS_ROOT_SYMLINKS.get(current)) continue
      }
      return false
    }
    if (!st.isDirectory()) return false
  }
  return true
}

function inspectUninitializedRoot(configuredRoot) {
  const { root } = parsePath(configuredRoot)
  const parts = configuredRoot.slice(root.length).split(sep).filter(Boolean)
  let current = root
  let existingPrefix = root
  let missingStart = parts.length
  for (let i = 0; i < parts.length; i += 1) {
    current = join(current, parts[i])
    let st
    try {
      st = lstatSync(current)
    } catch (error) {
      if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') {
        missingStart = i
        break
      }
      return { ok: false }
    }
    if (st.isSymbolicLink()) {
      if (process.platform === 'darwin' && i === 0 && current !== configuredRoot && DARWIN_OS_ROOT_SYMLINKS.has(current)) {
        if (realpathSync(current) === DARWIN_OS_ROOT_SYMLINKS.get(current)) {
          existingPrefix = current
          continue
        }
      }
      return { ok: false }
    }
    if (!st.isDirectory()) return { ok: false }
    existingPrefix = current
  }
  try {
    const realExisting = realpathSync(existingPrefix)
    const canonicalRoot = missingStart < parts.length
      ? join(realExisting, ...parts.slice(missingStart))
      : realExisting
    return { ok: true, canonicalRoot }
  } catch {
    return { ok: false }
  }
}

export function verifyContainedProductMediaFile(candidate, mediaDir) {
  if (typeof mediaDir !== 'string' || !mediaDir.trim()) {
    return { ok: false, reason: 'path-denied', message: 'product media directory is not configured' }
  }
  if (typeof candidate !== 'string' || !candidate.trim() || CONTROL_CHAR_RE.test(candidate) || !isAbsolute(candidate)) {
    return { ok: false, reason: 'path-denied', message: 'product media path must be an absolute path' }
  }
  const configuredRoot = resolve(mediaDir)
  const normalizedCandidate = resolve(candidate)
  let realRoot
  try {
    realRoot = realpathSync(mediaDir)
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') {
      const uninit = inspectUninitializedRoot(configuredRoot)
      if (!uninit.ok) {
        return { ok: false, reason: 'path-denied', message: 'symlinked product media root is not allowed' }
      }
      let relMissing = relative(configuredRoot, normalizedCandidate)
      if (isOutside(relMissing)) {
        relMissing = relative(uninit.canonicalRoot, normalizedCandidate)
      }
      if (isOutside(relMissing)) {
        return { ok: false, reason: 'not-managed', message: 'product media path is outside managed product directory' }
      }
      const missingParts = relMissing.split(sep).filter(Boolean)
      if (missingParts.length === 0) {
        return { ok: false, reason: 'path-denied', message: 'product media path must point to a file' }
      }
      return { ok: false, reason: 'no-local-media', message: 'product media file was not found' }
    }
    console.warn('[omnimux-products] media directory unavailable:', error?.code ?? 'unknown')
    return { ok: false, reason: 'path-denied', message: 'product media directory unavailable' }
  }
  let rel = relative(configuredRoot, normalizedCandidate)
  if (isOutside(rel)) {
    rel = relative(realRoot, normalizedCandidate)
  }
  if (isOutside(rel)) {
    return { ok: false, reason: 'not-managed', message: 'product media path is outside managed product directory' }
  }
  const parts = rel.split(sep).filter(Boolean)
  if (parts.length === 0) {
    return { ok: false, reason: 'path-denied', message: 'product media path must point to a file' }
  }
  try {
    // Reject symlinked segments inside `realRoot` and verify no non-OS symlink sits above `mediaDir`.
    if (!hasOsOnlySymlinkRoot(configuredRoot)) {
      return { ok: false, reason: 'path-denied', message: 'symlinked product media root is not allowed' }
    }
    let current = realRoot
    for (let i = 0; i < parts.length; i += 1) {
      current = join(current, parts[i])
      const st = lstatSync(current)
      if (st.isSymbolicLink()) {
        return { ok: false, reason: 'path-denied', message: 'symlinked product media path is not allowed' }
      }
      if (i < parts.length - 1 && !st.isDirectory()) {
        return { ok: false, reason: 'path-denied', message: 'product media ancestor is not a directory' }
      }
      if (i === parts.length - 1 && (!st.isFile() || st.size <= 0)) {
        return { ok: false, reason: 'path-denied', message: 'product media path is not a readable regular file' }
      }
    }
    const realTarget = realpathSync(current)
    if (!isStrictlyInside(realRoot, realTarget)) {
      return { ok: false, reason: 'path-denied', message: 'resolved product media path escapes managed directory' }
    }
    return { ok: true, path: realTarget }
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') {
      return { ok: false, reason: 'no-local-media', message: 'product media file was not found' }
    }
    console.warn('[omnimux-products] media path verification failed:', error?.code ?? 'unknown')
    return { ok: false, reason: 'path-denied', message: 'product media path verification failed' }
  }
}

async function readBlock(handle, start, size, signal) {
  const bytes = Buffer.allocUnsafe(Math.min(BLOCK_BYTES, size - start))
  let offset = 0
  while (offset < bytes.length) {
    signal?.throwIfAborted()
    const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, start + offset)
    if (!bytesRead) throw mediaError('media-changed', 'Product media file changed while reading.')
    offset += bytesRead
  }
  signal?.throwIfAborted()
  return bytes
}

const integrityCache = new Map()

async function readFileIntegrity(realPath, signal) {
  signal?.throwIfAborted()
  const info = await stat(realPath, { bigint: true })
  signal?.throwIfAborted()
  if (!info.isFile()) throw mediaError('unsupported-media', 'Product media target is not a regular file.')
  const identity = fileIdentity(info)
  const cached = info.ino ? integrityCache.get(identity) : undefined
  if (cached) return cached

  const flags = fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0)
  const handle = await open(realPath, flags)
  try {
    const opened = await handle.stat({ bigint: true })
    if (!opened.isFile() || fileIdentity(opened) !== identity) {
      throw mediaError('media-changed', 'Product media file changed before digest completed.')
    }
    const size = Number(opened.size)
    const hash = createHash('sha256')
    const blocks = []
    let head = Buffer.alloc(0)
    for (let start = 0; start < size; start += BLOCK_BYTES) {
      const block = await readBlock(handle, start, size, signal)
      if (start === 0) head = Buffer.from(block.subarray(0, 64))
      blocks.push(sha256Hex(block))
      hash.update(block)
    }
    if (fileIdentity(await handle.stat({ bigint: true })) !== identity) {
      throw mediaError('media-changed', 'Product media file changed during digest calculation.')
    }
    const result = { digest: hash.digest('hex'), size, blocks, identity, head }
    if (info.ino) {
      if (integrityCache.size >= INTEGRITY_CACHE_CAPACITY) {
        integrityCache.delete(integrityCache.keys().next().value)
      }
      integrityCache.set(identity, result)
    }
    return result
  } finally {
    await handle.close()
  }
}

async function* streamVerifiedBlocks(realPath, integrity, start, end, signal) {
  const flags = fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0)
  const handle = await open(realPath, flags)
  try {
    const opened = await handle.stat({ bigint: true })
    if (!opened.isFile() || fileIdentity(opened) !== integrity.identity) {
      throw mediaError('media-changed', 'Product media file changed before streaming.')
    }
    if (integrity.size === 0 || start > end) return
    for (let index = Math.floor(start / BLOCK_BYTES); index * BLOCK_BYTES <= end; index += 1) {
      const blockStart = index * BLOCK_BYTES
      const block = await readBlock(handle, blockStart, integrity.size, signal)
      if (sha256Hex(block) !== integrity.blocks[index]) {
        throw mediaError('media-changed', 'Product media file changed mid-stream.')
      }
      yield block.subarray(Math.max(start - blockStart, 0), end - blockStart + 1)
    }
  } finally {
    await handle.close()
  }
}

function getProductRecord(library, idOrHandle) {
  if (!library) return null
  if (typeof library.get === 'function') {
    const direct = library.get(idOrHandle)
    if (direct) return direct
  }
  if (typeof library.getView === 'function') {
    const view = library.getView(idOrHandle)
    if (view) return view
  }
  if (typeof library.list === 'function' && typeof idOrHandle === 'string' && idOrHandle.trim()) {
    const key = idOrHandle.trim()
    const rows = library.list()
    if (Array.isArray(rows)) {
      return rows.find((row) => row && (row.id === key || row.handle === key || row.name === key)) ?? null
    }
  }
  return null
}

function isSupportedMediaEntry(entry) {
  if (!entry || typeof entry !== 'object') return false
  if (typeof entry.real_path !== 'string' || !entry.real_path.trim()) return false
  if (entry.visible === false) return false
  return Object.hasOwn(ALLOWED_MEDIA_MIME_BY_EXT, extOf(entry.real_path))
}

function parseProductVirtualRef(raw) {
  const prefix = VIRTUAL_PREFIXES.find((item) => raw.startsWith(item))
  if (!prefix) return null
  const rest = raw.slice(prefix.length)
  if (!rest || rest.includes('\\') || CONTROL_CHAR_RE.test(rest)) return null
  const segments = rest.split('/')
  if (segments.length > 2 || segments.some((seg) => !seg || seg === '.' || seg === '..')) return null
  return {
    idOrHandle: segments[0],
    mediaId: segments[1],
  }
}

/**
 * Build the `product-media` provider backed by an `omnimux-products` library store.
 * @param {{ library: { get?: Function, getView?: Function }, paths?: { mediaDir?: string, libraryFile?: string } }} deps
 */
export function createProductMediaProvider({ library, paths }) {
  async function inspectTarget(handle, signal) {
    const product = getProductRecord(library, handle.productId)
    if (!product || !Array.isArray(product.media)) {
      return { status: 'not_found', error: mediaError('media-not-found', 'Product media entry was not found.') }
    }
    const entry = product.media.find((item) => item && item.id === handle.mediaId && item.visible !== false)
    if (!entry || typeof entry.real_path !== 'string' || !entry.real_path.trim()) {
      return { status: 'not_found', error: mediaError('media-not-found', 'Product media entry was not found.') }
    }
    const ext = extOf(entry.real_path)
    if (!Object.hasOwn(ALLOWED_MEDIA_MIME_BY_EXT, ext)) {
      return { status: 'unsupported', error: mediaError('unsupported-media', 'Unsupported product media file type.') }
    }
    const mediaDir = mediaDirOf(paths)
    const verified = verifyContainedProductMediaFile(entry.real_path, mediaDir)
    if (!verified.ok) {
      if (verified.reason === 'no-local-media') {
        return { status: 'not_found', error: mediaError('media-not-found', 'Product media file was not found.') }
      }
      return { status: 'access_denied', error: mediaError('access-denied', 'Access to the product media file was denied.') }
    }
    const displayName = String(entry.original_name || basename(verified.path))
    let integrity
    try {
      integrity = await readFileIntegrity(verified.path, signal)
    } catch (error) {
      if (error?.code === 'ENOENT') {
        return { status: 'not_found', error: mediaError('media-not-found', 'Product media file was not found.') }
      }
      if (error?.code === 'ELOOP' || error?.code === 'EACCES' || error?.code === 'EPERM') {
        return { status: 'access_denied', error: mediaError('access-denied', 'Access to the product media file was denied.') }
      }
      throw error
    }
    const verifiedMime = sniffVerifiedProductMime(integrity.head, verified.path)
    if (!verifiedMime) {
      return { status: 'unsupported', error: mediaError('unsupported-media', 'Product media bytes do not match a supported media format.') }
    }
    const canonicalHandle = {
      v: 1,
      scope: 'product-media',
      productId: product.id,
      mediaId: entry.id,
      sha256: integrity.digest,
    }
    if (handle.sha256 && handle.sha256 !== integrity.digest) {
      return {
        status: 'digest_mismatch',
        exists: true,
        canonicalHandle,
        currentSha256: integrity.digest,
        size: integrity.size,
        mimeType: verifiedMime,
        displayName,
        error: mediaError('media-version-mismatch', 'Product media content no longer matches the recorded digest.'),
      }
    }
    return {
      status: 'ok',
      exists: true,
      canonicalHandle,
      currentSha256: integrity.digest,
      size: integrity.size,
      mimeType: verifiedMime,
      displayName,
      realPath: verified.path,
      integrity,
    }
  }

  return {
    scope: 'product-media',
    async stat(handle, _auth, signal) {
      const inspected = await inspectTarget(handle, signal)
      if (inspected.status !== 'ok') {
        return {
          status: inspected.status,
          exists: inspected.exists ?? false,
          ...(inspected.canonicalHandle ? { canonicalHandle: inspected.canonicalHandle } : {}),
          ...(inspected.currentSha256 ? { currentSha256: inspected.currentSha256 } : {}),
          ...(inspected.size !== undefined ? { size: inspected.size } : {}),
          ...(inspected.mimeType ? { mimeType: inspected.mimeType } : {}),
          ...(inspected.displayName ? { displayName: inspected.displayName } : {}),
        }
      }
      return {
        status: 'ok',
        exists: true,
        canonicalHandle: inspected.canonicalHandle,
        currentSha256: inspected.currentSha256,
        size: inspected.size,
        mimeType: inspected.mimeType,
        displayName: inspected.displayName,
      }
    },
    async resolveRef(rawRef) {
      const res = resolveProductManagedMedia({ library, paths }, rawRef)
      if (!res?.ok) return res
      return {
        ok: true,
        handle: { v: 1, scope: 'product-media', productId: res.productId, mediaId: res.mediaId },
        path: res.path,
        displayName: res.displayName,
      }
    },
    async resolvePath(absPath) {
      const res = resolveProductManagedMedia({ library, paths }, absPath)
      if (!res?.ok) return res
      return {
        ok: true,
        handle: { v: 1, scope: 'product-media', productId: res.productId, mediaId: res.mediaId },
        path: res.path,
        displayName: res.displayName,
      }
    },
    async open(handle, _auth, signal) {
      const inspected = await inspectTarget(handle, signal)
      if (inspected.status !== 'ok') {
        throw inspected.error ?? mediaError('media-not-found', 'Product media file could not be opened.')
      }
      const { realPath, integrity, canonicalHandle, currentSha256, size, mimeType, displayName } = inspected
      return {
        canonicalHandle,
        sha256: currentSha256,
        size,
        mimeType,
        displayName,
        openRange(start = 0, end = size - 1, rangeSignal) {
          const safeStart = Math.max(0, Math.min(Number(start), size))
          const safeEnd = Math.max(safeStart - 1, Math.min(Number(end), size - 1))
          const effectiveSignal = rangeSignal && signal
            ? AbortSignal.any([signal, rangeSignal])
            : (rangeSignal ?? signal)
          return streamVerifiedBlocks(realPath, integrity, safeStart, safeEnd, effectiveSignal)
        },
      }
    },
  }
}

/**
 * Resolve a `@product/...`, `@products/...`, `@产品/...` virtual reference or a
 * registered absolute file path inside the product media directory to a canonical
 * `{ productId, mediaId, displayName }` handle identity.
 */
export function resolveProductManagedMedia({ library, paths }, rawRefOrPath) {
  const raw = typeof rawRefOrPath === 'string' ? rawRefOrPath.trim() : ''
  if (!raw || CONTROL_CHAR_RE.test(raw)) {
    return { ok: false, reason: 'invalid-ref', message: 'invalid product media reference' }
  }
  const mediaDir = mediaDirOf(paths)

  if (raw.startsWith('@')) {
    const parsed = parseProductVirtualRef(raw)
    if (!parsed) {
      return { ok: false, reason: 'invalid-ref', message: 'unsupported product media reference' }
    }
    let product = getProductRecord(library, parsed.idOrHandle)
    if (!product && !parsed.mediaId) {
      const ext = extOf(parsed.idOrHandle)
      if (ext && (Object.hasOwn(ALLOWED_MEDIA_MIME_BY_EXT, ext) || METADATA_EXTS.has(ext))) {
        product = getProductRecord(library, parsed.idOrHandle.slice(0, -ext.length))
      }
    }
    if (!product) {
      return { ok: false, reason: 'not-found', message: 'product not found' }
    }
    const mediaList = Array.isArray(product.media) ? product.media : []
    const entry = parsed.mediaId
      ? mediaList.find((item) => item && item.id === parsed.mediaId && isSupportedMediaEntry(item))
      : (mediaList.find((item) => item && item.id === product.cover_media_id && isSupportedMediaEntry(item))
        ?? mediaList.find((item) => item && item.is_primary && isSupportedMediaEntry(item))
        ?? mediaList.find((item) => isSupportedMediaEntry(item)))
    if (!entry) {
      return {
        ok: false,
        reason: 'no-local-media',
        productId: product.id,
        message: 'product has no supported local media',
      }
    }
    const verified = verifyContainedProductMediaFile(entry.real_path, mediaDir)
    if (!verified.ok) return verified
    return {
      ok: true,
      productId: product.id,
      mediaId: entry.id,
      path: verified.path,
      displayName: String(entry.original_name || basename(verified.path)),
    }
  }

  const verifiedTarget = verifyContainedProductMediaFile(raw, mediaDir)
  if (!verifiedTarget.ok) {
    if (verifiedTarget.reason === 'path-denied') return verifiedTarget
    return { ok: false, reason: 'not-managed', message: verifiedTarget.message }
  }
  const realTarget = verifiedTarget.path
  const products = typeof library?.list === 'function' ? library.list() : []
  for (const summary of Array.isArray(products) ? products : []) {
    const product = getProductRecord(library, summary?.id) ?? summary
    for (const entry of Array.isArray(product?.media) ? product.media : []) {
      if (!isSupportedMediaEntry(entry)) continue
      const verifiedEntry = verifyContainedProductMediaFile(entry.real_path, mediaDir)
      if (verifiedEntry.ok && verifiedEntry.path === realTarget) {
        return {
          ok: true,
          productId: product.id,
          mediaId: entry.id,
          path: verifiedEntry.path,
          displayName: String(entry.original_name || basename(verifiedEntry.path)),
        }
      }
    }
  }
  return { ok: false, reason: 'not-managed', message: 'path is not registered in the product library' }
}
