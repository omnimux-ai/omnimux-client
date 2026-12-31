/**
 * `inspiration-media` scope provider for the hub `mediaResolver` seam and
 * managed reference/path resolver for `@inspiration/...` and registered files.
 *
 * Mirrors the security guarantees of `omnimux-assets/src/media-provider.js`:
 * strict segment-by-segment non-symlink containment inside `paths.mediaDir`,
 * `O_RDONLY | O_NOFOLLOW` open, SVG/HTML magic sniffing, and 256 KiB block
 * SHA-256 integrity checks. Never exposes raw host paths to callers.
 */
import { createHash } from 'node:crypto'
import { constants as fsConstants, lstatSync, realpathSync } from 'node:fs'
import { open, realpath, stat } from 'node:fs/promises'
import { basename, isAbsolute, join, parse as parsePath, relative, resolve, sep } from 'node:path'
import { sniffManagedMediaMime } from '../lib/host-kit.js'

const DARWIN_OS_ROOT_SYMLINKS = new Map([
  ['/var', '/private/var'],
  ['/tmp', '/private/tmp'],
])

function isOutside(rel) {
  return rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)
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
          console.warn('[omnimux-inspiration] os root alias check failed:', error?.code ?? 'unknown')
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
          console.warn('[omnimux-inspiration] os root alias check failed:', error?.code ?? 'unknown')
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

const BLOCK_BYTES = 256 * 1024
const INTEGRITY_CACHE_CAPACITY = 128
const CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/
const VIDEO_KEY_RE = /^video(?:_\d+)?$/
const RIVAL_PREFIX = 'rival:'

const ALLOWED_MEDIA_MIME_BY_EXT = Object.freeze({
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
  '.avif': 'image/avif',
  '.heic': 'image/heic',
  '.tiff': 'image/tiff',
  '.mp4': 'video/mp4',
  '.mov': 'video/quicktime',
  '.avi': 'video/x-msvideo',
  '.mkv': 'video/x-matroska',
  '.webm': 'video/webm',
  '.m4v': 'video/x-m4v',
  '.flv': 'video/x-flv',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.aac': 'audio/aac',
  '.flac': 'audio/flac',
  '.ogg': 'audio/ogg',
  '.opus': 'audio/opus',
  '.m4a': 'audio/mp4',
  '.aiff': 'audio/aiff',
})

const MEDIA_SUBDIR_KEYS = new Set(['videos', 'covers', 'images'])

function mediaError(code, message) {
  return Object.assign(new Error(message), { code })
}

function extOf(name) {
  const base = basename(String(name || '')).toLowerCase()
  const dot = base.lastIndexOf('.')
  return dot === -1 ? '' : base.slice(dot)
}

function stripMediaExt(segment) {
  const ext = extOf(segment)
  if (!ext || !Object.hasOwn(ALLOWED_MEDIA_MIME_BY_EXT, ext)) return ''
  return segment.slice(0, -ext.length)
}

function sha256Hex(buffer) {
  return createHash('sha256').update(buffer).digest('hex')
}

function fileIdentity(info) {
  return `${info.dev}:${info.ino}:${info.size}:${info.mtimeNs}`
}

function isStrictlyInside(root, target) {
  const rel = relative(root, target)
  return Boolean(rel) && !rel.startsWith('..') && !isAbsolute(rel)
}

function sniffUnsupportedActiveContent(head) {
  if (!head || head.length === 0) return false
  const text = head.subarray(0, Math.min(head.length, 2048)).toString('utf8').trimStart().toLowerCase()
  const withoutComments = text.replace(/^(?:<!--[\s\S]*?-->\s*)+/g, '')
  return withoutComments.startsWith('<svg')
    || (withoutComments.startsWith('<?xml') && withoutComments.includes('<svg'))
    || withoutComments.startsWith('<!doctype html')
    || withoutComments.startsWith('<html')
    || withoutComments.includes('<script')
}

function verifyContainedMediaFile(candidate, mediaDir) {
  if (typeof candidate !== 'string' || !candidate.trim() || CONTROL_CHAR_RE.test(candidate) || !isAbsolute(candidate)) {
    return { ok: false, reason: 'path-denied', message: 'inspiration media path must be an absolute path' }
  }
  if (typeof mediaDir !== 'string' || !mediaDir.trim()) {
    return { ok: false, reason: 'not-managed', message: 'inspiration media directory is not configured' }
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
        return { ok: false, reason: 'path-denied', message: 'symlinked inspiration media root is not allowed' }
      }
      console.warn('[omnimux-inspiration] media directory unavailable:', errorCode ?? 'unknown')
      return { ok: false, reason: 'path-denied', message: 'inspiration media directory unavailable' }
    }
    let relUnavailable = relative(configuredRoot, normalizedCandidate)
    if (isOutside(relUnavailable)) {
      relUnavailable = relative(inspected.canonicalRoot, normalizedCandidate)
    }
    if (isOutside(relUnavailable)) {
      return { ok: false, reason: 'not-managed', message: 'inspiration media path is outside managed media directory' }
    }
    if (inspected.kind === 'missing') {
      const missingParts = relUnavailable.split(sep).filter(Boolean)
      if (missingParts.length === 0) {
        return { ok: false, reason: 'path-denied', message: 'inspiration media path must point to a file' }
      }
      return { ok: false, reason: 'no-local-media', message: 'inspiration media file was not found' }
    }
    console.warn('[omnimux-inspiration] media directory unavailable:', errorCode ?? 'unknown')
    return { ok: false, reason: 'path-denied', message: 'inspiration media directory unavailable' }
  }

  let rel = relative(configuredRoot, normalizedCandidate)
  if (isOutside(rel)) {
    rel = relative(realRoot, normalizedCandidate)
  }
  if (isOutside(rel)) {
    return { ok: false, reason: 'not-managed', message: 'inspiration media path is outside managed media directory' }
  }

  const parts = rel.split(sep).filter(Boolean)

  try {
    const rootCheck = inspectRootSegments(configuredRoot)
    if (!rootCheck.ok) {
      if (rootCheck.reason === 'not-directory') {
        return { ok: false, reason: 'path-denied', message: 'inspiration media directory unavailable' }
      }
      return { ok: false, reason: 'path-denied', message: 'symlinked inspiration media root is not allowed' }
    }
    if (parts.length === 0) {
      return { ok: false, reason: 'path-denied', message: 'inspiration media path must point to a file' }
    }
    let current = realRoot
    for (let i = 0; i < parts.length; i += 1) {
      current = join(current, parts[i])
      const st = lstatSync(current)
      if (st.isSymbolicLink()) {
        return { ok: false, reason: 'path-denied', message: 'symlinked inspiration media path is not allowed' }
      }
      if (i < parts.length - 1 && !st.isDirectory()) {
        return { ok: false, reason: 'path-denied', message: 'inspiration media ancestor is not a directory' }
      }
      if (i === parts.length - 1 && (!st.isFile() || st.size <= 0)) {
        return { ok: false, reason: 'path-denied', message: 'inspiration media path is not a readable regular file' }
      }
    }
    const realTarget = realpathSync(current)
    if (!isStrictlyInside(realRoot, realTarget)) {
      return { ok: false, reason: 'path-denied', message: 'resolved inspiration media escapes managed media directory' }
    }
    return { ok: true, path: realTarget }
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') {
      return { ok: false, reason: 'no-local-media', message: 'inspiration media file was not found' }
    }
    console.warn('[omnimux-inspiration] media path verification failed:', error?.code ?? 'unknown')
    return { ok: false, reason: 'path-denied', message: 'inspiration media path verification failed' }
  }
}

async function readBlock(handle, start, size, signal) {
  const bytes = Buffer.allocUnsafe(Math.min(BLOCK_BYTES, size - start))
  let offset = 0
  while (offset < bytes.length) {
    signal?.throwIfAborted()
    const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, start + offset)
    if (!bytesRead) throw mediaError('media-changed', 'Inspiration media file changed while reading.')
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
  if (!info.isFile()) throw mediaError('unsupported-media', 'Inspiration media target is not a regular file.')
  const identity = fileIdentity(info)
  const cached = info.ino ? integrityCache.get(identity) : undefined
  if (cached) return cached

  const flags = fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0)
  const handle = await open(realPath, flags)
  try {
    const opened = await handle.stat({ bigint: true })
    if (!opened.isFile() || fileIdentity(opened) !== identity) {
      throw mediaError('media-changed', 'Inspiration media file changed before digest completed.')
    }
    const size = Number(opened.size)
    const hash = createHash('sha256')
    const blocks = []
    let unsupported = false
    for (let start = 0; start < size; start += BLOCK_BYTES) {
      const block = await readBlock(handle, start, size, signal)
      if (start === 0) unsupported = sniffUnsupportedActiveContent(block) || sniffManagedMediaMime(block, realPath) === null
      blocks.push(sha256Hex(block))
      hash.update(block)
    }
    if (fileIdentity(await handle.stat({ bigint: true })) !== identity) {
      throw mediaError('media-changed', 'Inspiration media file changed during digest calculation.')
    }
    const result = { digest: hash.digest('hex'), size, blocks, identity, unsupported }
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
      throw mediaError('media-changed', 'Inspiration media file changed before streaming.')
    }
    if (integrity.size === 0 || start > end) return
    for (let index = Math.floor(start / BLOCK_BYTES); index * BLOCK_BYTES <= end; index += 1) {
      const blockStart = index * BLOCK_BYTES
      const block = await readBlock(handle, blockStart, integrity.size, signal)
      if (sha256Hex(block) !== integrity.blocks[index]) {
        throw mediaError('media-changed', 'Inspiration media file changed mid-stream.')
      }
      yield block.subarray(Math.max(start - blockStart, 0), end - blockStart + 1)
    }
  } finally {
    await handle.close()
  }
}

function parseRivalInspirationId(inspirationId) {
  if (typeof inspirationId !== 'string' || !inspirationId.startsWith(RIVAL_PREFIX)) return null
  const rest = inspirationId.slice(RIVAL_PREFIX.length)
  const sepIdx = rest.indexOf(':')
  if (sepIdx <= 0 || sepIdx === rest.length - 1) return null
  const accountId = rest.slice(0, sepIdx)
  const postId = rest.slice(sepIdx + 1)
  if (!/^[A-Za-z0-9_-]+$/.test(accountId) || !/^[A-Za-z0-9._-]+$/.test(postId) || postId.includes('..')) return null
  return { accountId, postId }
}

function pickInspirationLocalMedia(item, mediaKey = 'video') {
  const localPaths = item?.local_paths
  if (!localPaths || typeof localPaths !== 'object') return null
  const direct = localPaths[mediaKey]
  if (typeof direct === 'string' && direct.trim()) {
    return { mediaKey, path: direct.trim() }
  }
  if (mediaKey === 'video') {
    for (const [key, value] of Object.entries(localPaths)) {
      if (VIDEO_KEY_RE.test(key) && typeof value === 'string' && value.trim()) {
        return { mediaKey: key, path: value.trim() }
      }
    }
  }
  return null
}

function pickDefaultInspirationMedia(item) {
  return pickInspirationLocalMedia(item, 'video')
    ?? pickInspirationLocalMedia(item, 'cover')
    ?? (() => {
      const localPaths = item?.local_paths
      if (!localPaths || typeof localPaths !== 'object') return null
      for (const [key, value] of Object.entries(localPaths)) {
        if (typeof value === 'string' && value.trim() && Object.hasOwn(ALLOWED_MEDIA_MIME_BY_EXT, extOf(value))) {
          return { mediaKey: key, path: value.trim() }
        }
      }
      return null
    })()
}

const EXPLORE_UPLOAD_PREFIX = 'explore-upload:'
const EXPLORE_UPLOAD_NAME_RE = /^[A-Za-z0-9._-]{1,160}$/

function parseExploreUploadId(inspirationId) {
  if (typeof inspirationId !== 'string' || !inspirationId.startsWith(EXPLORE_UPLOAD_PREFIX)) return null
  const filename = inspirationId.slice(EXPLORE_UPLOAD_PREFIX.length)
  if (!filename || !EXPLORE_UPLOAD_NAME_RE.test(filename) || filename.includes('..')) return null
  return filename
}

function lookupRecordMedia({ store, getRivalStore, mediaDir }, inspirationId, mediaKey = 'video') {
  const exploreFile = parseExploreUploadId(inspirationId)
  if (exploreFile) {
    if (!mediaDir) return { status: 'not_found' }
    return {
      status: 'ok',
      path: join(mediaDir, 'explore-uploads', exploreFile),
      displayName: exploreFile,
    }
  }
  const rivalRef = parseRivalInspirationId(inspirationId)
  if (rivalRef) {
    const rivalStore = getRivalStore?.()
    if (!rivalStore || typeof rivalStore.readPosts !== 'function') {
      return { status: 'not_found' }
    }
    const posts = rivalStore.readPosts(rivalRef.accountId)
    const post = Array.isArray(posts) ? posts.find((row) => row && String(row.id) === rivalRef.postId) : null
    if (!post) return { status: 'not_found' }
    const field = mediaKey === 'cover' ? 'cover_local_path' : mediaKey === 'video' ? 'video_local_path' : ''
    const path = field && typeof post[field] === 'string' ? post[field].trim() : ''
    if (!path) return { status: 'not_found' }
    return {
      status: 'ok',
      path,
      displayName: String(post.title || post.id || basename(path)),
    }
  }

  const item = store?.get?.(inspirationId)
  if (!item) return { status: 'not_found' }
  const picked = pickInspirationLocalMedia(item, mediaKey)
  if (!picked) return { status: 'not_found' }
  return {
    status: 'ok',
    path: picked.path,
    displayName: String(item.title || basename(picked.path)),
  }
}

function readAllItems(store) {
  if (typeof store?.readAll === 'function') {
    const items = store.readAll()
    return Array.isArray(items) ? items : []
  }
  if (typeof store?.list === 'function') {
    const res = store.list({ page: 1, page_size: 100 })
    return Array.isArray(res?.items) ? res.items : []
  }
  return []
}

function resolveMediaDir(paths, rivalPaths) {
  if (typeof paths?.mediaDir === 'string' && paths.mediaDir.trim()) return paths.mediaDir
  if (typeof rivalPaths?.mediaDir === 'string' && rivalPaths.mediaDir.trim()) return rivalPaths.mediaDir
  return ''
}

function parseInspirationMediaRef(rawRef) {
  if (typeof rawRef !== 'string') {
    return { ok: false, reason: 'invalid-ref', message: 'inspiration virtual reference must be a string' }
  }
  let trimmed = rawRef.trim()
  if (trimmed.startsWith('@materials/trending/')) {
    trimmed = `@inspiration/${trimmed.slice('@materials/trending/'.length)}`
  } else if (trimmed.startsWith('rival:')) {
    trimmed = `@inspiration/${trimmed}`
  }
  if (!trimmed.startsWith('@inspiration/')) {
    return { ok: false, reason: 'invalid-ref', message: `invalid inspiration virtual reference: ${rawRef}` }
  }
  const body = trimmed.slice('@inspiration/'.length)
  if (!body || body.startsWith('/') || body.includes('\\') || CONTROL_CHAR_RE.test(body)) {
    return { ok: false, reason: 'invalid-ref', message: `invalid inspiration virtual reference: ${rawRef}` }
  }
  const segments = body.split('/')
  if (segments.some((seg) => !seg || seg === '.' || seg === '..')) {
    return { ok: false, reason: 'invalid-ref', message: `invalid inspiration virtual reference path: ${rawRef}` }
  }
  if (segments[0].startsWith(RIVAL_PREFIX)) {
    if (!parseRivalInspirationId(segments[0])) {
      return { ok: false, reason: 'invalid-ref', message: `invalid rival inspiration reference: ${rawRef}` }
    }
    if (segments.length === 1) {
      return { ok: true, kind: 'rival', inspirationId: segments[0], mediaKey: 'video' }
    }
    if (segments.length === 2 && (segments[1] === 'video' || segments[1] === 'cover')) {
      return { ok: true, kind: 'rival', inspirationId: segments[0], mediaKey: segments[1] }
    }
    return { ok: false, reason: 'invalid-ref', message: `unsupported rival inspiration reference shape: ${rawRef}` }
  }
  if (body.includes(':')) {
    return { ok: false, reason: 'invalid-ref', message: `invalid inspiration virtual reference: ${rawRef}` }
  }
  if (segments.length === 1) {
    return { ok: true, kind: 'single', key: segments[0] }
  }
  if (segments.length === 2 && MEDIA_SUBDIR_KEYS.has(segments[0])) {
    return { ok: true, kind: 'filename', subdir: segments[0], filename: segments[1] }
  }
  if (segments.length === 2) {
    return { ok: true, kind: 'id-media-key', inspirationId: segments[0], mediaKey: segments[1] }
  }
  return { ok: false, reason: 'invalid-ref', message: `unsupported inspiration virtual reference shape: ${rawRef}` }
}

function findByFilenameInItems(store, filename, subdir) {
  const items = readAllItems(store)
  for (const item of items) {
    const localPaths = item?.local_paths
    if (!localPaths || typeof localPaths !== 'object') continue
    for (const [key, val] of Object.entries(localPaths)) {
      if (typeof val !== 'string' || !val.trim()) continue
      if (subdir === 'videos' && !VIDEO_KEY_RE.test(key)) continue
      if (subdir === 'covers' && key !== 'cover') continue
      if (subdir === 'images' && key !== 'cover' && !/^image(?:_\d+)?$/.test(key)) continue
      if (basename(val) === filename) {
        return { item, mediaKey: key, path: val.trim() }
      }
    }
  }
  return null
}

/**
 * Resolve an `@inspiration/...` virtual reference or a registered absolute path
 * strictly contained inside `paths.mediaDir` to a canonical inspiration-media handle identity.
 *
 * @param {{
 *   store: { get: Function, readAll?: Function, list?: Function },
 *   paths: { mediaDir?: string },
 *   rivalStore?: { listAccounts?: Function, readPosts?: Function },
 *   getRivalStore?: () => ({ listAccounts?: Function, readPosts?: Function } | undefined),
 *   rivalPaths?: { mediaDir?: string },
 * }} deps
 * @param {string} rawRefOrPath
 */
export function resolveInspirationManagedMedia(deps, rawRefOrPath) {
  const store = deps?.store
  const mediaDir = resolveMediaDir(deps?.paths, deps?.rivalPaths)
  const getRivalStore = deps?.getRivalStore ?? (() => deps?.rivalStore)
  if (typeof rawRefOrPath !== 'string' || !rawRefOrPath.trim() || CONTROL_CHAR_RE.test(rawRefOrPath)) {
    return { ok: false, reason: 'invalid-ref', message: 'inspiration media reference is required' }
  }
  const raw = rawRefOrPath.trim()

  if (raw.startsWith('@') || raw.startsWith('rival:')) {
    const parsed = parseInspirationMediaRef(raw)
    if (!parsed.ok) return parsed

    let inspirationId = ''
    let mediaKey = 'video'
    let candidate = ''
    let displayName = ''

    if (parsed.kind === 'rival') {
      const lookedUp = lookupRecordMedia({ store, getRivalStore, mediaDir }, parsed.inspirationId, parsed.mediaKey)
      if (lookedUp.status !== 'ok') {
        return { ok: false, reason: 'not-found', message: `rival inspiration media not found: ${parsed.inspirationId}` }
      }
      inspirationId = parsed.inspirationId
      mediaKey = parsed.mediaKey
      candidate = lookedUp.path
      displayName = lookedUp.displayName
    } else if (parsed.kind === 'single') {
      let item = store.get(parsed.key)
      if (!item) {
        const stem = stripMediaExt(parsed.key)
        if (stem) item = store.get(stem)
      }
      if (item) {
        const picked = pickDefaultInspirationMedia(item)
        if (!picked) {
          return { ok: false, reason: 'no-local-media', id: item.id, message: `inspiration ${item.id} has no local media file` }
        }
        inspirationId = item.id
        mediaKey = picked.mediaKey
        candidate = picked.path
        displayName = String(item.title || basename(candidate))
      } else {
        const byName = findByFilenameInItems(store, parsed.key, '')
        if (!byName) {
          return { ok: false, reason: 'not-found', message: `inspiration not found for virtual reference: ${raw}` }
        }
        inspirationId = byName.item.id
        mediaKey = byName.mediaKey
        candidate = byName.path
        displayName = String(byName.item.title || basename(candidate))
      }
    } else if (parsed.kind === 'filename') {
      const byName = findByFilenameInItems(store, parsed.filename, parsed.subdir)
      if (!byName) {
        return { ok: false, reason: 'not-found', message: `inspiration media not found for virtual reference: ${raw}` }
      }
      inspirationId = byName.item.id
      mediaKey = byName.mediaKey
      candidate = byName.path
      displayName = String(byName.item.title || basename(candidate))
    } else {
      const item = store.get(parsed.inspirationId)
      if (!item) {
        return { ok: false, reason: 'not-found', message: `inspiration not found: ${parsed.inspirationId}` }
      }
      const picked = pickInspirationLocalMedia(item, parsed.mediaKey)
      if (!picked) {
        return { ok: false, reason: 'no-local-media', id: item.id, message: `inspiration ${item.id} has no local media for key "${parsed.mediaKey}"` }
      }
      inspirationId = item.id
      mediaKey = picked.mediaKey
      candidate = picked.path
      displayName = String(item.title || basename(candidate))
    }

    const verified = verifyContainedMediaFile(candidate, mediaDir)
    if (!verified.ok) {
      if (verified.reason === 'not-managed') {
        return { ok: false, reason: 'path-denied', message: verified.message }
      }
      return verified
    }
    if (!Object.hasOwn(ALLOWED_MEDIA_MIME_BY_EXT, extOf(verified.path))) {
      return { ok: false, reason: 'unsupported-media', message: 'inspiration media file format is unsupported' }
    }
    return { ok: true, inspirationId, mediaKey, path: verified.path, displayName }
  }

  if (!isAbsolute(raw)) {
    return { ok: false, reason: 'not-managed', message: 'path is not an absolute inspiration media path' }
  }

  const verifiedTarget = verifyContainedMediaFile(raw, mediaDir)
  if (!verifiedTarget.ok) {
    if (verifiedTarget.reason === 'path-denied') return verifiedTarget
    return { ok: false, reason: 'not-managed', message: verifiedTarget.message }
  }
  if (!Object.hasOwn(ALLOWED_MEDIA_MIME_BY_EXT, extOf(verifiedTarget.path))) {
    return { ok: false, reason: 'not-managed', message: 'inspiration media file format is unsupported' }
  }

  for (const item of readAllItems(store)) {
    const localPaths = item?.local_paths
    if (!localPaths || typeof localPaths !== 'object') continue
    for (const [key, value] of Object.entries(localPaths)) {
      if (typeof value !== 'string' || !value.trim()) continue
      const verifiedCandidate = verifyContainedMediaFile(value.trim(), mediaDir)
      if (verifiedCandidate.ok && verifiedCandidate.path === verifiedTarget.path) {
        return {
          ok: true,
          inspirationId: item.id,
          mediaKey: key,
          path: verifiedTarget.path,
          displayName: String(item.title || basename(verifiedTarget.path)),
        }
      }
    }
  }

  const rivalStore = getRivalStore?.()
  if (rivalStore && typeof rivalStore.listAccounts === 'function' && typeof rivalStore.readPosts === 'function') {
    for (const account of rivalStore.listAccounts()) {
      if (!account?.id) continue
      const posts = rivalStore.readPosts(account.id)
      if (!Array.isArray(posts)) continue
      for (const post of posts) {
        if (!post?.id) continue
        for (const [mediaKey, candidate] of [['video', post.video_local_path], ['cover', post.cover_local_path]]) {
          if (typeof candidate !== 'string' || !candidate.trim()) continue
          const verifiedCandidate = verifyContainedMediaFile(candidate.trim(), mediaDir)
          if (verifiedCandidate.ok && verifiedCandidate.path === verifiedTarget.path) {
            return {
              ok: true,
              inspirationId: `${RIVAL_PREFIX}${account.id}:${post.id}`,
              mediaKey,
              path: verifiedTarget.path,
              displayName: String(post.title || post.id || basename(verifiedTarget.path)),
            }
          }
        }
      }
    }
  }

  if (mediaDir) {
    const exploreDir = join(mediaDir, 'explore-uploads')
    const verifiedExplore = verifyContainedMediaFile(verifiedTarget.path, exploreDir)
    if (verifiedExplore.ok) {
      const fileName = basename(verifiedExplore.path)
      if (EXPLORE_UPLOAD_NAME_RE.test(fileName) && !fileName.includes('..')) {
        return {
          ok: true,
          inspirationId: `${EXPLORE_UPLOAD_PREFIX}${fileName}`,
          mediaKey: 'media',
          path: verifiedExplore.path,
          displayName: fileName,
        }
      }
    }
  }

  return { ok: false, reason: 'not-managed', message: 'file is not registered in the inspiration library' }
}

/**
 * Build the `inspiration-media` scope provider backed by `omnimux-inspiration`.
 *
 * @param {{
 *   store: { get: Function },
 *   paths: { mediaDir?: string },
 *   rivalStore?: { readPosts?: Function },
 *   getRivalStore?: () => ({ readPosts?: Function } | undefined),
 *   rivalPaths?: { mediaDir?: string },
 * }} deps
 */
export function createInspirationMediaProvider(deps) {
  const store = deps?.store
  const mediaDir = resolveMediaDir(deps?.paths, deps?.rivalPaths)
  const getRivalStore = deps?.getRivalStore ?? (() => deps?.rivalStore)

  async function inspectTarget(handle, signal) {
    const mediaKey = handle.mediaKey ?? 'video'
    const lookedUp = lookupRecordMedia({ store, getRivalStore, mediaDir }, handle.inspirationId, mediaKey)
    if (lookedUp.status !== 'ok') {
      return { status: 'not_found', error: mediaError('media-not-found', 'Inspiration media file was not found.') }
    }
    const verified = verifyContainedMediaFile(lookedUp.path, mediaDir)
    if (!verified.ok) {
      if (verified.reason === 'no-local-media') {
        return { status: 'not_found', error: mediaError('media-not-found', 'Inspiration media file was not found.') }
      }
      return { status: 'access_denied', error: mediaError('access-denied', 'Access to the inspiration media file was denied.') }
    }
    const realPath = await realpath(verified.path)
    signal?.throwIfAborted()
    const mimeType = ALLOWED_MEDIA_MIME_BY_EXT[extOf(realPath)]
    if (!mimeType) {
      return { status: 'unsupported', error: mediaError('unsupported-media', 'Inspiration media file type is not supported raster image, audio, or video media.') }
    }
    const integrity = await readFileIntegrity(realPath, signal)
    if (integrity.unsupported || integrity.size <= 0) {
      return { status: 'unsupported', error: mediaError('unsupported-media', 'Inspiration media file is empty or an unsupported active payload.') }
    }
    const canonicalHandle = {
      v: 1,
      scope: 'inspiration-media',
      inspirationId: handle.inspirationId,
      mediaKey,
      sha256: integrity.digest,
    }
    const displayName = basename(realPath)
    if (handle.sha256 && handle.sha256 !== integrity.digest) {
      return {
        status: 'digest_mismatch',
        realPath,
        mimeType,
        displayName,
        integrity,
        canonicalHandle,
        error: mediaError('media-version-mismatch', 'Inspiration media content digest no longer matches the requested version.'),
      }
    }
    return { status: 'ok', realPath, mimeType, displayName, integrity, canonicalHandle }
  }

  return {
    scope: 'inspiration-media',

    async stat(handle, _auth = {}, signal) {
      const target = await inspectTarget(handle, signal)
      if (target.status === 'ok' || target.status === 'digest_mismatch') {
        return {
          status: target.status,
          exists: true,
          canonicalHandle: target.canonicalHandle,
          currentSha256: target.integrity.digest,
          size: target.integrity.size,
          mimeType: target.mimeType,
          displayName: target.displayName,
          immutable: false,
        }
      }
      return { status: target.status, exists: false }
    },

    async resolveRef(rawRef) {
      const res = resolveInspirationManagedMedia({ store, paths: deps?.paths, getRivalStore, rivalPaths: deps?.rivalPaths }, rawRef)
      if (!res?.ok) return res
      return {
        ok: true,
        handle: { v: 1, scope: 'inspiration-media', inspirationId: res.inspirationId, mediaKey: res.mediaKey ?? 'video' },
        path: res.path,
        displayName: res.displayName,
      }
    },

    async resolvePath(absPath) {
      const res = resolveInspirationManagedMedia({ store, paths: deps?.paths, getRivalStore, rivalPaths: deps?.rivalPaths }, absPath)
      if (!res?.ok) return res
      return {
        ok: true,
        handle: { v: 1, scope: 'inspiration-media', inspirationId: res.inspirationId, mediaKey: res.mediaKey ?? 'video' },
        path: res.path,
        displayName: res.displayName,
      }
    },

    async open(handle, _auth = {}, signal) {
      const target = await inspectTarget(handle, signal)
      if (target.status !== 'ok') {
        if (target.status === 'not_found') throw mediaError('media-not-found', 'Inspiration media file was not found.')
        if (target.status === 'access_denied') throw mediaError('access-denied', 'Access to the inspiration media file was denied.')
        if (target.status === 'digest_mismatch') throw target.error
        throw target.error ?? mediaError('unsupported-media', 'Inspiration media file is unsupported.')
      }
      const { realPath, mimeType, displayName, integrity, canonicalHandle } = target
      return {
        canonicalHandle,
        sha256: integrity.digest,
        size: integrity.size,
        mimeType,
        displayName,
        openRange(start = 0, end = integrity.size - 1, rangeSignal) {
          const clampedStart = Math.max(0, Math.min(start, Math.max(0, integrity.size - 1)))
          const clampedEnd = Math.max(clampedStart, Math.min(end, Math.max(0, integrity.size - 1)))
          return streamVerifiedBlocks(realPath, integrity, clampedStart, clampedEnd, rangeSignal)
        },
      }
    },
  }
}
