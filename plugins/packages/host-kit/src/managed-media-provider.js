/**
 * Shared managed-media directory provider primitive for Hub `mediaResolver`.
 *
 * Security invariants:
 * - Every resolved file must remain strictly inside a configured root/bucket.
 * - Every path segment under the root (and above it, except macOS OS root aliases
 *   `/var -> /private/var` and `/tmp -> /private/tmp`) must be a non-symlink.
 * - Leaf reads open with `O_RDONLY | O_NOFOLLOW`, verify regular non-empty file,
 *   and match a strict magic-byte allowlist (blocking SVG, HTML, XML, scripts,
 *   PEM keys, BMP header spoofs, and UTF-16LE BOM MP3 spoofs).
 * - Content integrity uses 256 KiB chunked SHA-256 with a bounded stat-identity
 *   cache; error messages never disclose host filesystem paths.
 */
import { createHash } from 'node:crypto'
import { constants as fsConstants } from 'node:fs'
import { lstat, open, realpath, stat } from 'node:fs/promises'
import { basename, extname, isAbsolute, join, parse as parsePath, relative, resolve, sep } from 'node:path'

const BLOCK_BYTES = 256 * 1024
const INTEGRITY_CACHE_CAPACITY = 128
const CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/u
const DARWIN_OS_ROOT_SYMLINKS = new Map([
  ['/var', '/private/var'],
  ['/tmp', '/private/tmp'],
])

export const ALLOWED_MANAGED_MEDIA_MIME_BY_EXT = Object.freeze({
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.avif': 'image/avif',
  '.bmp': 'image/bmp',
  '.tif': 'image/tiff',
  '.tiff': 'image/tiff',
  '.heic': 'image/heic',
  '.heif': 'image/heif',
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
  return `${info.dev}:${info.ino}:${info.size}:${info.mtimeNs}:${info.ctimeNs ?? 0n}`
}

function extOf(filePath) {
  return extname(String(filePath || '')).toLowerCase()
}

function isOutside(rel) {
  return !rel || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)
}

function isStrictlyInside(root, target) {
  const rel = relative(root, target)
  return !isOutside(rel)
}

function isSafeRelativePosixPath(value) {
  if (typeof value !== 'string' || !value || value.length > 2048) return false
  if (value.startsWith('/') || value.includes('\\') || CONTROL_CHAR_RE.test(value)) return false
  const parts = value.split('/')
  return parts.every((part) => part && part !== '.' && part !== '..' && !part.includes(':'))
}

function toPosixRel(rel) {
  return rel.split(sep).join('/')
}

async function hasOsOnlySymlinkRoot(configuredRoot) {
  const { root } = parsePath(configuredRoot)
  const parts = configuredRoot.slice(root.length).split(sep).filter(Boolean)
  let current = root
  for (let i = 0; i < parts.length; i += 1) {
    current = join(current, parts[i])
    const st = await lstat(current)
    if (st.isSymbolicLink()) {
      if (process.platform === 'darwin' && i === 0 && current !== configuredRoot && DARWIN_OS_ROOT_SYMLINKS.has(current)) {
        if ((await realpath(current)) === DARWIN_OS_ROOT_SYMLINKS.get(current)) continue
      }
      return false
    }
    if (!st.isDirectory()) return false
  }
  return true
}

/**
 * Strictly match magic bytes against the allowed extension's expected MIME type.
 * Rejects SVG, HTML, XML, scripts, PEM keys, spoofed BMP headers, and UTF-16LE BOM MP3.
 *
 * @param {Buffer} head
 * @param {string} fileName
 * @returns {string | null}
 */
export function sniffManagedMediaMime(head, fileName) {
  if (!Buffer.isBuffer(head) || head.length < 4) return null
  const ext = extOf(fileName)
  if (!Object.hasOwn(ALLOWED_MANAGED_MEDIA_MIME_BY_EXT, ext)) return null
  const expectedMime = ALLOWED_MANAGED_MEDIA_MIME_BY_EXT[ext]

  const headText = head.subarray(0, 64).toString('utf8').replace(/^\uFEFF/, '').trimStart().toLowerCase()
  if (
    headText.startsWith('<svg')
    || headText.startsWith('<?xml')
    || headText.startsWith('<!doctype')
    || headText.startsWith('<html')
    || headText.startsWith('<script')
    || headText.startsWith('-----begin')
  ) {
    return null
  }

  let detected = null
  if (
    head.length >= 8
    && head[0] === 0x89 && head[1] === 0x50 && head[2] === 0x4e && head[3] === 0x47
    && head[4] === 0x0d && head[5] === 0x0a && head[6] === 0x1a && head[7] === 0x0a
  ) {
    detected = 'image/png'
  } else if (head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) {
    detected = 'image/jpeg'
  } else if (head.length >= 6) {
    const ascii6 = head.subarray(0, 6).toString('ascii')
    if (ascii6 === 'GIF87a' || ascii6 === 'GIF89a') {
      detected = 'image/gif'
    }
  }
  if (!detected && head.length >= 12) {
    const ascii4 = head.subarray(0, 4).toString('ascii')
    const form = head.subarray(8, 12).toString('ascii')
    if (ascii4 === 'RIFF' && form === 'WEBP') detected = 'image/webp'
    else if (ascii4 === 'RIFF' && form === 'AVI ') detected = 'video/x-msvideo'
    else if (ascii4 === 'RIFF' && form === 'WAVE') detected = 'audio/wav'
    else if (head.subarray(4, 8).toString('ascii') === 'ftyp') {
      const majorBrand = form.toLowerCase()
      const brands = [majorBrand]
      const limit = Math.min(head.length, 64)
      for (let off = 16; off + 4 <= limit; off += 4) {
        brands.push(head.subarray(off, off + 4).toString('ascii').toLowerCase())
      }
      if (brands.some((b) => b === 'avif' || b === 'avis')) {
        detected = 'image/avif'
      } else if (brands.some((b) => b === 'heic' || b === 'heix' || b === 'hevc' || b === 'hevx')) {
        detected = 'image/heic'
      } else if (brands.some((b) => b === 'heif' || b === 'mif1' || b === 'msf1')) {
        detected = ext === '.heic' ? 'image/heic' : 'image/heif'
      } else if (majorBrand === 'qt  ') {
        detected = 'video/quicktime'
      } else if (majorBrand === 'm4v ') {
        detected = 'video/mp4'
      } else if (ext === '.m4a' && ['m4a ', 'm4b ', 'isom', 'iso2', 'mp42'].includes(majorBrand)) {
        detected = 'audio/mp4'
      } else if (['isom', 'iso2', 'mp41', 'mp42', 'avc1', 'dash', 'mp4v', 'f4v '].includes(majorBrand)) {
        detected = ext === '.m4a' ? 'audio/mp4' : 'video/mp4'
      }
    }
  }
  if (!detected) {
    if (
      (head[0] === 0x49 && head[1] === 0x49 && head[2] === 0x2a && head[3] === 0x00)
      || (head[0] === 0x4d && head[1] === 0x4d && head[2] === 0x00 && head[3] === 0x2a)
    ) {
      detected = 'image/tiff'
    } else if (head.length >= 14 && head[0] === 0x42 && head[1] === 0x4d) {
      if (head.readUInt16LE(6) === 0 && head.readUInt16LE(8) === 0) {
        detected = 'image/bmp'
      }
    } else if (head[0] === 0x1a && head[1] === 0x45 && head[2] === 0xdf && head[3] === 0xa3) {
      detected = ext === '.mkv' ? 'video/x-matroska' : 'video/webm'
    } else if (ext === '.flac' && head.length >= 8 && head.subarray(0, 4).toString('ascii') === 'fLaC' && (head[4] & 0x7f) === 0) {
      detected = 'audio/flac'
    } else if ((ext === '.ogg' || ext === '.opus') && head.length >= 6 && head.subarray(0, 4).toString('ascii') === 'OggS' && head[4] === 0 && (head[5] & 0xf8) === 0) {
      detected = 'audio/ogg'
    } else if (ext === '.mp3') {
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
      if (isId3v2 || isMpegFrame) detected = 'audio/mpeg'
    } else if (ext === '.aac') {
      const isAdts = head.length >= 7
        && head[0] === 0xff
        && (head[1] & 0xf6) === 0xf0
        && ((head[2] >> 2) & 0x0f) !== 0x0f
      if (isAdts) detected = 'audio/aac'
    } else if (ext === '.flv' && head.length >= 9) {
      if (
        head.subarray(0, 3).toString('ascii') === 'FLV'
        && head[3] === 0x01
        && (head[4] & 0xfa) === 0
        && head.readUInt32BE(5) >= 9
      ) {
        detected = 'video/x-flv'
      }
    } else if (ext === '.aiff' && head.length >= 12) {
      const form = head.subarray(8, 12).toString('ascii')
      if (head.subarray(0, 4).toString('ascii') === 'FORM' && (form === 'AIFF' || form === 'AIFC')) {
        detected = 'audio/aiff'
      }
    }
  }

  return detected === expectedMime ? detected : null
}

async function verifyContainedFile(candidate, rootDir) {
  if (typeof rootDir !== 'string' || !rootDir.trim()) {
    return { ok: false, reason: 'path-denied', message: 'managed media directory is not configured' }
  }
  if (typeof candidate !== 'string' || !candidate.trim() || CONTROL_CHAR_RE.test(candidate) || !isAbsolute(candidate)) {
    return { ok: false, reason: 'path-denied', message: 'managed media path must be absolute' }
  }
  const configuredRoot = resolve(rootDir)
  let realRoot
  try {
    realRoot = await realpath(configuredRoot)
  } catch (error) {
    if (error?.code !== 'ENOENT') {
      console.debug('[host-kit] managed media root realpath failed:', error?.code ?? 'unknown')
    }
    return { ok: false, reason: 'not-found', message: 'managed media directory unavailable' }
  }
  const normalizedCandidate = resolve(candidate)
  let rel = relative(configuredRoot, normalizedCandidate)
  if (isOutside(rel)) {
    rel = relative(realRoot, normalizedCandidate)
  }
  if (isOutside(rel)) {
    return { ok: false, reason: 'not-managed', message: 'path is outside managed media directory' }
  }
  const parts = rel.split(sep).filter(Boolean)
  if (parts.length === 0) {
    return { ok: false, reason: 'path-denied', message: 'managed media path must point to a file' }
  }
  try {
    if (!(await hasOsOnlySymlinkRoot(configuredRoot))) {
      return { ok: false, reason: 'path-denied', message: 'symlinked managed media root is not allowed' }
    }
    let current = realRoot
    for (let i = 0; i < parts.length; i += 1) {
      current = join(current, parts[i])
      const st = await lstat(current)
      if (st.isSymbolicLink()) {
        return { ok: false, reason: 'path-denied', message: 'symlinked managed media path is not allowed' }
      }
      if (i < parts.length - 1 && !st.isDirectory()) {
        return { ok: false, reason: 'path-denied', message: 'managed media ancestor is not a directory' }
      }
      if (i === parts.length - 1 && (!st.isFile() || st.size <= 0)) {
        return { ok: false, reason: 'path-denied', message: 'managed media target is not a readable regular file' }
      }
    }
    const realTarget = await realpath(current)
    if (!isStrictlyInside(realRoot, realTarget)) {
      return { ok: false, reason: 'path-denied', message: 'resolved managed media path escapes root' }
    }
    return { ok: true, path: realTarget, rel: toPosixRel(parts.join(sep)) }
  } catch (error) {
    if (error?.code === 'ENOENT') {
      return { ok: false, reason: 'not-found', message: 'managed media file was not found' }
    }
    console.debug('[host-kit] managed media path verification failed:', error?.code ?? 'unknown')
    return { ok: false, reason: 'path-denied', message: 'managed media path verification failed' }
  }
}

async function readBlock(handle, start, size, signal) {
  const bytes = Buffer.allocUnsafe(Math.min(BLOCK_BYTES, size - start))
  let offset = 0
  while (offset < bytes.length) {
    signal?.throwIfAborted()
    const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, start + offset)
    if (!bytesRead) throw mediaError('media-changed', 'Managed media file changed while reading.')
    offset += bytesRead
  }
  signal?.throwIfAborted()
  return bytes
}

async function readFileIntegrity(realPath, cache, signal) {
  signal?.throwIfAborted()
  const info = await stat(realPath, { bigint: true })
  signal?.throwIfAborted()
  if (!info.isFile()) throw mediaError('unsupported-media', 'Managed media target is not a regular file.')
  const identity = fileIdentity(info)
  const cached = info.ino ? cache.get(identity) : undefined
  if (cached) return cached

  const flags = fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0)
  const fh = await open(realPath, flags)
  try {
    const opened = await fh.stat({ bigint: true })
    if (!opened.isFile() || fileIdentity(opened) !== identity) {
      throw mediaError('media-changed', 'Managed media file changed before digest completed.')
    }
    const size = Number(opened.size)
    const hash = createHash('sha256')
    const blocks = []
    let head = Buffer.alloc(0)
    for (let start = 0; start < size; start += BLOCK_BYTES) {
      const block = await readBlock(fh, start, size, signal)
      if (start === 0) head = Buffer.from(block.subarray(0, 64))
      blocks.push(sha256Hex(block))
      hash.update(block)
    }
    if (fileIdentity(await fh.stat({ bigint: true })) !== identity) {
      throw mediaError('media-changed', 'Managed media file changed during digest calculation.')
    }
    const result = { digest: hash.digest('hex'), size, blocks, identity, head }
    if (info.ino) {
      if (cache.size >= INTEGRITY_CACHE_CAPACITY) {
        cache.delete(cache.keys().next().value)
      }
      cache.set(identity, result)
    }
    return result
  } finally {
    await fh.close()
  }
}

async function* streamVerifiedBlocks(realPath, integrity, start, end, signal) {
  const flags = fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0)
  const fh = await open(realPath, flags)
  try {
    const opened = await fh.stat({ bigint: true })
    if (!opened.isFile() || fileIdentity(opened) !== integrity.identity) {
      throw mediaError('media-changed', 'Managed media file changed before streaming.')
    }
    if (integrity.size === 0 || start > end) return
    for (let index = Math.floor(start / BLOCK_BYTES); index * BLOCK_BYTES <= end; index += 1) {
      const blockStart = index * BLOCK_BYTES
      const block = await readBlock(fh, blockStart, integrity.size, signal)
      if (sha256Hex(block) !== integrity.blocks[index]) {
        throw mediaError('media-changed', 'Managed media file changed mid-stream.')
      }
      yield block.subarray(Math.max(start - blockStart, 0), end - blockStart + 1)
    }
  } finally {
    await fh.close()
  }
}

function normalizeBucketMap(roots, buckets) {
  if (buckets && typeof buckets === 'object' && !Array.isArray(buckets)) {
    const entries = Object.entries(buckets).filter(([, dir]) => typeof dir === 'string' && dir.trim())
    if (entries.length > 0) return Object.fromEntries(entries)
  }
  if (typeof roots === 'string' && roots.trim()) {
    return { default: roots }
  }
  if (roots && typeof roots === 'object' && !Array.isArray(roots)) {
    const entries = Object.entries(roots).filter(([, dir]) => typeof dir === 'string' && dir.trim())
    if (entries.length > 0) return Object.fromEntries(entries)
  }
  throw new TypeError('createManagedMediaDirProvider requires roots or buckets')
}

function extractUrlRel(candidate, urlPrefix) {
  if (!urlPrefix || typeof candidate !== 'string') return null
  const trimmed = candidate.trim()
  let rest = ''
  if (trimmed.startsWith(urlPrefix)) {
    rest = trimmed.slice(urlPrefix.length)
  } else if (/^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?\//i.test(trimmed)) {
    try {
      const parsed = new URL(trimmed)
      const pathAndSearch = `${parsed.pathname}${parsed.search}`
      if (pathAndSearch.startsWith(urlPrefix)) {
        rest = pathAndSearch.slice(urlPrefix.length)
      } else {
        return null
      }
    } catch {
      return null
    }
  } else {
    return null
  }
  const ampIdx = rest.indexOf('&')
  if (ampIdx !== -1) rest = rest.slice(0, ampIdx)
  const hashIdx = rest.indexOf('#')
  if (hashIdx !== -1) rest = rest.slice(0, hashIdx)
  let decoded
  try {
    decoded = decodeURIComponent(rest)
  } catch {
    return { invalid: true }
  }
  if (!isSafeRelativePosixPath(decoded)) {
    return { invalid: true }
  }
  return { rel: decoded }
}

/**
 * Create a Hub `mediaResolver` provider backed by one or more managed local directories.
 *
 * @param {{
 *   scope: string,
 *   roots?: string | Record<string, string>,
 *   buckets?: Record<string, string>,
 *   bucketField?: string,
 *   urlPrefix?: string,
 *   displayNameOf?: (rel: string, realPath: string, bucketName: string) => string,
 * }} options
 */
export function createManagedMediaDirProvider(options) {
  if (!options || typeof options !== 'object' || typeof options.scope !== 'string' || !options.scope.trim()) {
    throw new TypeError('createManagedMediaDirProvider requires a non-empty scope')
  }
  const scope = options.scope.trim()
  const bucketMap = normalizeBucketMap(options.roots, options.buckets)
  const bucketNames = Object.keys(bucketMap)
  const bucketField = typeof options.bucketField === 'string' && options.bucketField.trim()
    ? options.bucketField.trim()
    : null
  const urlPrefix = typeof options.urlPrefix === 'string' && options.urlPrefix.trim()
    ? options.urlPrefix.trim()
    : null
  const displayNameOf = typeof options.displayNameOf === 'function'
    ? options.displayNameOf
    : (_rel, realPath) => basename(realPath)
  const integrityCache = new Map()

  function resolveBucketAndRel(handle) {
    if (!handle || typeof handle !== 'object') return null
    const rel = handle.rel
    if (!isSafeRelativePosixPath(rel)) return null
    const bucketName = bucketField ? handle[bucketField] : bucketNames[0]
    if (typeof bucketName !== 'string' || !Object.hasOwn(bucketMap, bucketName)) return null
    return { bucketName, rootDir: bucketMap[bucketName], rel }
  }

  function buildCanonicalHandle(bucketName, rel, digest) {
    return {
      v: 1,
      scope,
      ...(bucketField ? { [bucketField]: bucketName } : {}),
      rel,
      sha256: digest,
    }
  }

  async function inspectTarget(handle, signal) {
    const target = resolveBucketAndRel(handle)
    if (!target) {
      return { status: 'access_denied', error: mediaError('invalid-media-handle', 'Managed media handle is invalid.') }
    }
    const candidate = join(resolve(target.rootDir), ...target.rel.split('/'))
    const verified = await verifyContainedFile(candidate, target.rootDir)
    if (!verified.ok) {
      if (verified.reason === 'not-found') {
        return { status: 'not_found', error: mediaError('media-not-found', 'Managed media file was not found.') }
      }
      return { status: 'access_denied', error: mediaError('access-denied', 'Access to managed media file was denied.') }
    }
    if (!Object.hasOwn(ALLOWED_MANAGED_MEDIA_MIME_BY_EXT, extOf(verified.path))) {
      return { status: 'unsupported', error: mediaError('unsupported-media', 'Unsupported managed media file type.') }
    }
    const displayName = String(displayNameOf(verified.rel, verified.path, target.bucketName) || basename(verified.path))
    let integrity
    try {
      integrity = await readFileIntegrity(verified.path, integrityCache, signal)
    } catch (error) {
      if (error?.code === 'ENOENT') {
        return { status: 'not_found', error: mediaError('media-not-found', 'Managed media file was not found.') }
      }
      if (error?.code === 'ELOOP' || error?.code === 'EACCES' || error?.code === 'EPERM') {
        return { status: 'access_denied', error: mediaError('access-denied', 'Access to managed media file was denied.') }
      }
      throw error
    }
    const mimeType = sniffManagedMediaMime(integrity.head, verified.path)
    if (!mimeType) {
      return { status: 'unsupported', error: mediaError('unsupported-media', 'Managed media bytes do not match a supported format.') }
    }
    const canonicalHandle = buildCanonicalHandle(target.bucketName, verified.rel, integrity.digest)
    if (handle.sha256 && handle.sha256 !== integrity.digest) {
      return {
        status: 'digest_mismatch',
        exists: true,
        canonicalHandle,
        currentSha256: integrity.digest,
        size: integrity.size,
        mimeType,
        displayName,
        error: mediaError('media-version-mismatch', 'Managed media content no longer matches the recorded digest.'),
      }
    }
    return {
      status: 'ok',
      exists: true,
      canonicalHandle,
      currentSha256: integrity.digest,
      size: integrity.size,
      mimeType,
      displayName,
      realPath: verified.path,
      integrity,
    }
  }

  return {
    scope,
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
    async open(handle, _auth, signal) {
      const inspected = await inspectTarget(handle, signal)
      if (inspected.status !== 'ok') {
        throw inspected.error ?? mediaError('media-not-found', 'Managed media file could not be opened.')
      }
      const { realPath, integrity, canonicalHandle, currentSha256, size, mimeType, displayName } = inspected
      return {
        canonicalHandle,
        sha256: currentSha256,
        size,
        mimeType,
        displayName,
        openRange(start = 0, end = size - 1, rangeSignal) {
          const rawStart = Number(start)
          const rawEnd = Number(end)
          const safeStart = Number.isFinite(rawStart) ? Math.max(0, Math.min(rawStart, size)) : 0
          const safeEnd = Number.isFinite(rawEnd) ? Math.max(safeStart - 1, Math.min(rawEnd, size - 1)) : size - 1
          const effectiveSignal = rangeSignal && signal
            ? AbortSignal.any([signal, rangeSignal])
            : (rangeSignal ?? signal)
          return streamVerifiedBlocks(realPath, integrity, safeStart, safeEnd, effectiveSignal)
        },
      }
    },
    async resolvePath(absPathOrUrl, _auth, signal) {
      const raw = typeof absPathOrUrl === 'string' ? absPathOrUrl.trim() : ''
      if (!raw || CONTROL_CHAR_RE.test(raw)) {
        return { ok: false, reason: 'invalid-ref', message: 'managed media reference is invalid' }
      }
      const matchedUrl = extractUrlRel(raw, urlPrefix)
      if (matchedUrl?.invalid) {
        return { ok: false, reason: 'path-denied', message: 'managed media URL path is invalid' }
      }
      const candidates = matchedUrl?.rel
        ? bucketNames.map((bucketName) => ({
            bucketName,
            rootDir: bucketMap[bucketName],
            absPath: join(resolve(bucketMap[bucketName]), ...matchedUrl.rel.split('/')),
          }))
        : isAbsolute(raw)
          ? bucketNames.map((bucketName) => ({
              bucketName,
              rootDir: bucketMap[bucketName],
              absPath: raw,
            }))
          : []
      if (candidates.length === 0) {
        return { ok: false, reason: 'not-managed', message: 'path is not managed by this provider' }
      }
      let denial = null
      for (const item of candidates) {
        const verified = await verifyContainedFile(item.absPath, item.rootDir)
        if (!verified.ok) {
          if (verified.reason === 'path-denied') {
            if (matchedUrl?.rel) return verified
            denial = verified
          }
          continue
        }
        if (!Object.hasOwn(ALLOWED_MANAGED_MEDIA_MIME_BY_EXT, extOf(verified.path))) {
          return { ok: false, reason: 'unsupported-media', message: 'managed media file type is unsupported' }
        }
        const inspected = await inspectTarget({
          v: 1,
          scope,
          ...(bucketField ? { [bucketField]: item.bucketName } : {}),
          rel: verified.rel,
        }, signal)
        if (inspected.status === 'ok') {
          return {
            ok: true,
            scope,
            handle: inspected.canonicalHandle,
            path: inspected.realPath,
            mimeType: inspected.mimeType,
            displayName: inspected.displayName,
          }
        }
        if (inspected.status === 'unsupported') {
          return { ok: false, reason: 'unsupported-media', message: 'managed media bytes do not match a supported format' }
        }
        return { ok: false, reason: 'path-denied', message: 'managed media file is not accessible' }
      }
      return denial ?? { ok: false, reason: 'not-managed', message: 'path is not managed by this provider' }
    },
  }
}
