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
import { sniffAudioMediaType, sniffProductMediaType } from './local-media-ingest.js'
import { isBlockedActiveExt } from './media-types.js'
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
  return rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)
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

  const audioDetected = sniffAudioMediaType(head, ext)
  if (audioDetected) {
    return audioDetected.mime === expectedMime ? audioDetected.mime : null
  }
  return null
}

function inspectRootSegments(configuredRoot) {
  const { root } = parsePath(configuredRoot)
  const parts = configuredRoot.slice(root.length).split(sep).filter(Boolean)
  let current = root
  for (let i = 0; i < parts.length; i += 1) {
    current = join(current, parts[i])
    const st = lstatSync(current)
    if (st.isSymbolicLink()) {
      if (process.platform === 'darwin' && i === 0 && current !== configuredRoot && DARWIN_OS_ROOT_SYMLINKS.has(current)) {
        try {
          if (realpathSync(current) === DARWIN_OS_ROOT_SYMLINKS.get(current)) continue
        } catch (error) {
          console.warn('[omnimux-products] os root alias check failed:', error?.code ?? 'unknown')
          return { ok: false, reason: 'symlink' }
        }
      }
      return { ok: false, reason: 'symlink' }
    }
    if (!st.isDirectory()) return { ok: false, reason: 'not-directory' }
  }
  return { ok: true }
}

function inspectUnavailableRoot(configuredRoot, rootErrorCode) {
  const { root } = parsePath(configuredRoot)
  const parts = configuredRoot.slice(root.length).split(sep).filter(Boolean)
  let current = root
  let existingPrefix = root
  let canonicalPrefix = root
  let stopIndex = parts.length
  let stopKind = rootErrorCode === 'ENOENT' ? 'missing' : 'unavailable'
  for (let i = 0; i < parts.length; i += 1) {
    current = join(current, parts[i])
    let st
    try {
      st = lstatSync(current)
    } catch (error) {
      const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined
      if (code === 'ENOENT') {
        stopIndex = i
        stopKind = 'missing'
        break
      }
      if (code === 'EACCES' || code === 'EPERM' || code === 'ENOTDIR') {
        stopIndex = i
        stopKind = 'unavailable'
        break
      }
      return { ok: false, reason: 'unavailable' }
    }
    if (st.isSymbolicLink()) {
      if (process.platform === 'darwin' && i === 0 && current !== configuredRoot && DARWIN_OS_ROOT_SYMLINKS.has(current)) {
        try {
          const target = realpathSync(current)
          if (target === DARWIN_OS_ROOT_SYMLINKS.get(current)) {
            existingPrefix = current
            canonicalPrefix = target
            continue
          }
        } catch (error) {
          console.warn('[omnimux-products] os root alias check failed:', error?.code ?? 'unknown')
          return { ok: false, reason: 'symlink' }
        }
      }
      return { ok: false, reason: 'symlink' }
    }
    if (!st.isDirectory()) {
      stopIndex = i
      stopKind = 'not-directory'
      break
    }
    existingPrefix = current
    canonicalPrefix = join(canonicalPrefix, parts[i])
  }
  let realExisting = canonicalPrefix
  try {
    realExisting = realpathSync(existingPrefix)
  } catch (error) {
    const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined
    if (code !== 'EACCES' && code !== 'EPERM') {
      return { ok: false, reason: 'unavailable' }
    }
  }
  const canonicalRoot = stopIndex < parts.length
    ? join(realExisting, ...parts.slice(stopIndex))
    : realExisting
  return { ok: true, kind: stopKind, canonicalRoot }
}

export function verifyContainedProductMediaFile(candidate, mediaDir) {
  if (typeof candidate !== 'string' || !candidate.trim() || CONTROL_CHAR_RE.test(candidate) || !isAbsolute(candidate)) {
    return { ok: false, reason: 'path-denied', message: 'product media path must be an absolute path' }
  }
  if (typeof mediaDir !== 'string' || !mediaDir.trim()) {
    return { ok: false, reason: 'not-managed', message: 'product media directory is not configured' }
  }
  const configuredRoot = resolve(mediaDir)
  const normalizedCandidate = resolve(candidate)
  let realRoot
  try {
    realRoot = realpathSync(configuredRoot)
  } catch (error) {
    const errorCode = error && typeof error === 'object' && 'code' in error ? error.code : undefined
    const inspected = inspectUnavailableRoot(configuredRoot, errorCode)
    if (!inspected.ok) {
      if (inspected.reason === 'symlink') {
        return { ok: false, reason: 'path-denied', message: 'symlinked product media root is not allowed' }
      }
      console.warn('[omnimux-products] media directory unavailable:', errorCode ?? 'unknown')
      return { ok: false, reason: 'path-denied', message: 'product media directory unavailable' }
    }
    let relUnavailable = relative(configuredRoot, normalizedCandidate)
    if (isOutside(relUnavailable)) {
      relUnavailable = relative(inspected.canonicalRoot, normalizedCandidate)
    }
    if (isOutside(relUnavailable)) {
      return { ok: false, reason: 'not-managed', message: 'product media path is outside managed product directory' }
    }
    if (inspected.kind === 'missing') {
      const missingParts = relUnavailable.split(sep).filter(Boolean)
      if (missingParts.length === 0) {
        return { ok: false, reason: 'path-denied', message: 'product media path must point to a file' }
      }
      return { ok: false, reason: 'no-local-media', message: 'product media file was not found' }
    }
    console.warn('[omnimux-products] media directory unavailable:', errorCode ?? 'unknown')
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
  try {
    // Reject symlinked segments inside `realRoot` and verify no non-OS symlink sits above `mediaDir`.
    const rootCheck = inspectRootSegments(configuredRoot)
    if (!rootCheck.ok) {
      if (rootCheck.reason === 'not-directory') {
        return { ok: false, reason: 'path-denied', message: 'product media directory unavailable' }
      }
      return { ok: false, reason: 'path-denied', message: 'symlinked product media root is not allowed' }
    }
    if (parts.length === 0) {
      return { ok: false, reason: 'path-denied', message: 'product media path must point to a file' }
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

function resolveLinkedAssetTarget(entry, getAssetLibrary) {
  if (!entry || entry.source !== 'asset-ref' || !entry.asset_ref?.asset_id) return null
  const assetLib = typeof getAssetLibrary === 'function' ? getAssetLibrary() : null
  if (!assetLib || typeof assetLib.getAsset !== 'function') {
    return { status: 'unavailable' }
  }
  const ref = entry.asset_ref
  let asset
  try {
    asset = assetLib.getAsset(ref.asset_id)
  } catch {
    return { status: 'not_found' }
  }
  if (!asset) return { status: 'not_found' }
  const files = Array.isArray(asset.files) ? asset.files : []
  const fileId = ref.file_id || (files.length === 1 ? files[0]?.id : '')
  if (!fileId) return { status: 'unsupported' }
  const targetFile = files.find((f) => f && f.id === fileId)
  if (!targetFile) return { status: 'not_found' }
  const subPath = ref.sub_path || ''
  if (typeof assetLib.resolveEntryPath !== 'function') return { status: 'unavailable' }
  let resolved
  try {
    resolved = assetLib.resolveEntryPath(asset.id, fileId, subPath)
  } catch (err) {
    if (err?.code === 'path-denied') return { status: 'access_denied' }
    return { status: 'not_found' }
  }
  if (!resolved || resolved.isDirectory) return { status: 'unsupported' }
  const displayName = subPath ? basename(subPath) : String(targetFile.original_name || basename(resolved.absolutePath))
  if (isBlockedActiveExt(extOf(displayName)) || !Object.hasOwn(ALLOWED_MEDIA_MIME_BY_EXT, extOf(resolved.absolutePath))) {
    return { status: 'unsupported' }
  }
  return {
    status: 'ok',
    libraryAssetId: asset.id,
    fileId,
    ...(subPath ? { subPath } : {}),
    path: resolved.absolutePath,
    displayName,
  }
}

function isSupportedMediaEntry(entry) {
  if (!entry || typeof entry !== 'object') return false
  if (entry.visible === false || entry.is_dir === true || entry.kind === 'directory') return false
  if (entry.source === 'asset-ref') {
    if (!entry.asset_ref?.asset_id) return false
    const name = entry.original_name || entry.real_path || ''
    if (!name) return true
    return Object.hasOwn(ALLOWED_MEDIA_MIME_BY_EXT, extOf(name))
  }
  if (typeof entry.real_path !== 'string' || !entry.real_path.trim()) return false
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
 * Linked `asset-ref` entries delegate containment and streaming strictly through
 * the Hub `mediaResolver` `library-file` provider.
 * @param {{
 *   library: { get?: Function, getView?: Function },
 *   paths?: { mediaDir?: string, libraryFile?: string },
 *   getAssetLibrary?: () => any,
 *   getMediaResolver?: () => any,
 * }} deps
 */
export function createProductMediaProvider({ library, paths, getAssetLibrary, getMediaResolver }) {
  async function inspectTarget(handle, signal, auth) {
    const product = getProductRecord(library, handle.productId)
    if (!product || !Array.isArray(product.media)) {
      return { status: 'not_found', error: mediaError('media-not-found', 'Product media entry was not found.') }
    }
    const entry = product.media.find((item) => item && item.id === handle.mediaId && item.visible !== false)
    if (!entry) {
      return { status: 'not_found', error: mediaError('media-not-found', 'Product media entry was not found.') }
    }
    if (entry.source === 'asset-ref') {
      const linked = resolveLinkedAssetTarget(entry, getAssetLibrary)
      if (!linked || linked.status === 'not_found') {
        return { status: 'not_found', error: mediaError('media-not-found', 'Linked asset media was not found.') }
      }
      if (linked.status === 'access_denied') {
        return { status: 'access_denied', error: mediaError('access-denied', 'Access to linked asset media was denied.') }
      }
      if (linked.status === 'unavailable' || linked.status === 'unsupported') {
        return { status: 'unsupported', error: mediaError('unsupported-media', 'Linked asset entry is not supported media.') }
      }
      const resolver = typeof getMediaResolver === 'function' ? getMediaResolver() : null
      if (!resolver || typeof resolver.stat !== 'function') {
        return { status: 'unsupported', error: mediaError('unsupported-media', 'mediaResolver is unavailable for linked asset delegation.') }
      }
      const libHandle = {
        v: 1,
        scope: 'library-file',
        libraryAssetId: linked.libraryAssetId,
        fileId: linked.fileId,
        ...(linked.subPath ? { subPath: linked.subPath } : {}),
        ...(handle.sha256 ? { sha256: handle.sha256 } : {}),
      }
      const delegated = await resolver.stat(libHandle, auth, signal)
      const canonicalHandle = {
        v: 1,
        scope: 'product-media',
        productId: product.id,
        mediaId: entry.id,
        ...(delegated.currentSha256 ? { sha256: delegated.currentSha256 } : {}),
      }
      const delegatedError = delegated.status === 'ok'
        ? undefined
        : delegated.status === 'digest_mismatch'
          ? mediaError('media-version-mismatch', 'Product media content no longer matches the recorded digest.')
          : delegated.status === 'access_denied'
            ? mediaError('access-denied', 'Access to linked asset media was denied.')
            : delegated.status === 'unsupported'
              ? mediaError('unsupported-media', 'Linked asset entry is not supported media.')
              : mediaError('media-not-found', 'Linked asset media was not found.')
      return {
        delegated: true,
        libHandle,
        status: delegated.status,
        exists: delegated.exists ?? false,
        canonicalHandle,
        currentSha256: delegated.currentSha256,
        size: delegated.size,
        mimeType: delegated.mimeType,
        displayName: linked.displayName || delegated.displayName,
        ...(delegatedError ? { error: delegatedError } : {}),
      }
    }
    if (typeof entry.real_path !== 'string' || !entry.real_path.trim()) {
      return { status: 'not_found', error: mediaError('media-not-found', 'Product media entry was not found.') }
    }
    if (entry.is_dir === true || entry.kind === 'directory') {
      return { status: 'unsupported', error: mediaError('unsupported-media', 'Product directories cannot be opened as media.') }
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
    async stat(handle, auth, signal) {
      const inspected = await inspectTarget(handle, signal, auth)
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
      const res = resolveProductManagedMedia({ library, paths, getAssetLibrary }, rawRef)
      if (!res?.ok) return res
      return {
        ok: true,
        handle: { v: 1, scope: 'product-media', productId: res.productId, mediaId: res.mediaId },
        path: res.path,
        displayName: res.displayName,
      }
    },
    async resolvePath(absPath) {
      const res = resolveProductManagedMedia({ library, paths, getAssetLibrary }, absPath)
      if (!res?.ok) return res
      return {
        ok: true,
        handle: { v: 1, scope: 'product-media', productId: res.productId, mediaId: res.mediaId },
        path: res.path,
        displayName: res.displayName,
      }
    },
    async open(handle, auth, signal) {
      const inspected = await inspectTarget(handle, signal, auth)
      if (inspected.status !== 'ok') {
        throw inspected.error ?? mediaError('media-not-found', 'Product media file could not be opened.')
      }
      if (inspected.delegated && inspected.libHandle) {
        const resolver = typeof getMediaResolver === 'function' ? getMediaResolver() : null
        if (!resolver || typeof resolver.open !== 'function') {
          throw mediaError('unsupported-media', 'mediaResolver is unavailable for linked asset delegation.')
        }
        const opened = await resolver.open(inspected.libHandle, auth, signal)
        return {
          ...opened,
          canonicalHandle: inspected.canonicalHandle,
          displayName: inspected.displayName || opened.displayName,
        }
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
export function resolveProductManagedMedia({ library, paths, getAssetLibrary }, rawRefOrPath) {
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
    if (entry.source === 'asset-ref') {
      const linked = resolveLinkedAssetTarget(entry, getAssetLibrary)
      if (!linked || linked.status !== 'ok') {
        return {
          ok: false,
          reason: linked?.status === 'access_denied' ? 'path-denied' : 'no-local-media',
          productId: product.id,
          message: 'linked asset media is unavailable',
        }
      }
      return {
        ok: true,
        productId: product.id,
        mediaId: entry.id,
        path: linked.path,
        displayName: linked.displayName,
      }
    }
    const verified = verifyContainedProductMediaFile(entry.real_path, mediaDir)
    if (!verified.ok) {
      if (verified.reason === 'not-managed') {
        return { ok: false, reason: 'path-denied', message: verified.message }
      }
      return verified
    }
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
