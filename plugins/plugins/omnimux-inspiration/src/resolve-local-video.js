import { lstatSync, realpathSync } from 'node:fs'
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path'

const VIDEO_EXTS = new Set(['.mp4', '.m4v', '.webm', '.mov'])
const VIDEO_KEY_RE = /^video(?:_\d+)?$/
const CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/

function stripVideoExt(segment) {
  const lower = segment.toLowerCase()
  for (const ext of VIDEO_EXTS) {
    if (lower.endsWith(ext)) return segment.slice(0, -ext.length)
  }
  return ''
}

function isStrictlyInside(root, target) {
  const rel = relative(root, target)
  return Boolean(rel) && !rel.startsWith('..') && !isAbsolute(rel)
}

function pickLocalVideoPath(item) {
  const localPaths = item?.local_paths
  if (!localPaths || typeof localPaths !== 'object') return ''
  if (typeof localPaths.video === 'string' && localPaths.video.trim()) {
    return localPaths.video.trim()
  }
  for (const [key, value] of Object.entries(localPaths)) {
    if (VIDEO_KEY_RE.test(key) && typeof value === 'string' && value.trim()) {
      return value.trim()
    }
  }
  return ''
}

function parseInspirationRef(rawRef) {
  if (typeof rawRef !== 'string') {
    return { ok: false, reason: 'invalid-ref', message: 'inspiration virtual reference must be a string' }
  }
  const trimmed = rawRef.trim()
  if (!trimmed) {
    return { ok: false, reason: 'invalid-ref', message: 'inspiration virtual reference is required' }
  }
  let body = trimmed
  if (body.startsWith('@')) {
    if (!body.startsWith('@inspiration/')) {
      return { ok: false, reason: 'invalid-ref', message: `invalid inspiration virtual reference: ${rawRef}` }
    }
    body = body.slice('@inspiration/'.length)
  }
  if (body.startsWith('rival:')) {
    const rest = body.slice('rival:'.length)
    const sepIdx = rest.indexOf(':')
    const slashIdx = rest.indexOf('/')
    const postPart = slashIdx === -1 ? rest.slice(sepIdx + 1) : rest.slice(sepIdx + 1, slashIdx)
    const mediaPart = slashIdx === -1 ? 'video' : rest.slice(slashIdx + 1)
    const accountId = sepIdx > 0 ? rest.slice(0, sepIdx) : ''
    if (!accountId || !postPart || !/^[A-Za-z0-9_-]+$/.test(accountId) || !/^[A-Za-z0-9._-]+$/.test(postPart) || postPart.includes('..') || mediaPart !== 'video') {
      return { ok: false, reason: 'invalid-ref', message: `invalid rival video reference: ${rawRef}` }
    }
    return { ok: true, kind: 'rival', accountId, postId: postPart }
  }
  if (!body || body.startsWith('/') || body.includes('\\') || body.includes(':') || CONTROL_CHAR_RE.test(body)) {
    return { ok: false, reason: 'invalid-ref', message: `invalid inspiration virtual reference: ${rawRef}` }
  }
  const segments = body.split('/')
  if (segments.some((seg) => !seg || seg === '.' || seg === '..')) {
    return { ok: false, reason: 'invalid-ref', message: `invalid inspiration virtual reference path: ${rawRef}` }
  }
  if (segments.length === 1) {
    return { ok: true, kind: 'single', key: segments[0] }
  }
  if (segments.length === 2 && segments[0] === 'videos') {
    return { ok: true, kind: 'filename', filename: segments[1] }
  }
  return { ok: false, reason: 'invalid-ref', message: `unsupported inspiration virtual reference shape: ${rawRef}` }
}

function verifyContainedVideoFile(candidate, videosDir) {
  if (typeof videosDir !== 'string' || !videosDir.trim()) {
    return { ok: false, reason: 'path-denied', message: 'inspiration videos directory is not configured' }
  }
  if (!isAbsolute(candidate)) {
    return { ok: false, reason: 'path-denied', message: 'inspiration local video path must be absolute' }
  }

  let realRoot
  try {
    realRoot = realpathSync(videosDir)
  } catch (error) {
    return {
      ok: false,
      reason: 'path-denied',
      message: `inspiration videos directory unavailable: ${error instanceof Error ? error.message : String(error)}`,
    }
  }

  const normalizedCandidate = resolve(candidate)
  const configuredRoot = resolve(videosDir)
  let rel = relative(configuredRoot, normalizedCandidate)
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) {
    rel = relative(realRoot, normalizedCandidate)
  }
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) {
    return { ok: false, reason: 'path-denied', message: 'inspiration video path escapes managed videos directory' }
  }

  const parts = rel.split(sep).filter(Boolean)
  if (parts.length === 0) {
    return { ok: false, reason: 'path-denied', message: 'inspiration video path must point to a file' }
  }

  try {
    let current = realRoot
    for (let i = 0; i < parts.length; i += 1) {
      current = join(current, parts[i])
      const st = lstatSync(current)
      if (st.isSymbolicLink()) {
        return { ok: false, reason: 'path-denied', message: 'symlinked inspiration video path is not allowed' }
      }
      if (i === parts.length - 1 && !st.isFile()) {
        return { ok: false, reason: 'path-denied', message: 'inspiration video path is not a regular file' }
      }
    }
    const realTarget = realpathSync(current)
    if (!isStrictlyInside(realRoot, realTarget)) {
      return { ok: false, reason: 'path-denied', message: 'resolved inspiration video escapes managed videos directory' }
    }
    return { ok: true, path: realTarget }
  } catch (error) {
    return {
      ok: false,
      reason: 'path-denied',
      message: `inspiration video path verification failed: ${error instanceof Error ? error.message : String(error)}`,
    }
  }
}

/**
 * Resolve an `@inspiration/...` virtual reference (including `rival:<accountId>:<postId>`)
 * to a verified canonical local video file path inside managed inspiration media storage.
 *
 * @param {{
 *   store: { get: Function, findByVideoFilename: Function },
 *   paths: { videosDir?: string, mediaDir?: string },
 *   rivalStore?: { readPosts?: Function },
 *   getRivalStore?: () => ({ readPosts?: Function } | undefined),
 *   rivalPaths?: { mediaDir?: string },
 * }} deps
 * @param {string} rawRef
 */
export function resolveInspirationLocalVideo(deps, rawRef) {
  const { store, paths } = deps
  const getRivalStore = deps?.getRivalStore ?? (() => deps?.rivalStore)
  const trimmed = typeof rawRef === 'string' && rawRef.trim().startsWith('@materials/trending/')
    ? `@inspiration/${rawRef.trim().slice('@materials/trending/'.length)}`
    : rawRef
  const parsed = parseInspirationRef(trimmed)
  if (!parsed.ok) return parsed

  if (parsed.kind === 'rival') {
    const rivalStore = getRivalStore?.()
    const posts = rivalStore && typeof rivalStore.readPosts === 'function' ? rivalStore.readPosts(parsed.accountId) : null
    const post = Array.isArray(posts) ? posts.find((row) => row && String(row.id) === parsed.postId) : null
    const candidatePath = typeof post?.video_local_path === 'string' ? post.video_local_path.trim() : ''
    if (!post || !candidatePath) {
      return { ok: false, reason: 'no-local-video', message: `rival post ${parsed.accountId}:${parsed.postId} has no downloaded local video file` }
    }
    const containedRoot = paths?.mediaDir || deps?.rivalPaths?.mediaDir
    const verified = verifyContainedVideoFile(candidatePath, containedRoot)
    if (!verified.ok) return verified
    return { ok: true, path: verified.path, id: `rival:${parsed.accountId}:${parsed.postId}` }
  }

  let item = null
  let candidate = ''

  if (parsed.kind === 'single') {
    item = store.get(parsed.key)
    if (!item) {
      const stem = stripVideoExt(parsed.key)
      if (stem) item = store.get(stem)
    }
    if (item) {
      candidate = pickLocalVideoPath(item)
      if (!candidate) {
        return {
          ok: false,
          reason: 'no-local-video',
          id: item.id,
          message: `inspiration ${item.id} has no downloaded local video file`,
        }
      }
    } else {
      const byName = store.findByVideoFilename?.(parsed.key)
      if (byName?.item) {
        item = byName.item
        candidate = byName.path
      }
    }
  } else {
    const byName = store.findByVideoFilename?.(parsed.filename)
    if (byName?.item) {
      item = byName.item
      candidate = byName.path
    }
  }

  if (!item) {
    return {
      ok: false,
      reason: 'not-found',
      message: `inspiration not found for virtual reference: ${rawRef}`,
    }
  }
  if (!candidate) {
    return {
      ok: false,
      reason: 'no-local-video',
      id: item.id,
      message: `inspiration ${item.id} has no downloaded local video file`,
    }
  }

  const verified = verifyContainedVideoFile(candidate, paths?.videosDir)
  if (!verified.ok) return verified
  return { ok: true, path: verified.path, id: item.id }
}
