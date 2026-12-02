import { lstatSync, realpathSync } from 'node:fs'
import { basename, isAbsolute, join, relative } from 'node:path'

const VIDEO_EXTS = new Set(['.mp4', '.m4v', '.webm', '.mov'])
const CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/

function videoExtOf(name) {
  const base = basename(String(name || '')).toLowerCase()
  const dot = base.lastIndexOf('.')
  if (dot === -1) return ''
  const ext = base.slice(dot)
  return VIDEO_EXTS.has(ext) ? ext : ''
}

function isStrictlyInside(root, target) {
  const rel = relative(root, target)
  return Boolean(rel) && !rel.startsWith('..') && !isAbsolute(rel)
}

function parseAssetRef(rawRef) {
  if (typeof rawRef !== 'string') {
    return { ok: false, reason: 'invalid-ref', message: 'asset virtual reference must be a string' }
  }
  const trimmed = rawRef.trim()
  if (!trimmed) {
    return { ok: false, reason: 'invalid-ref', message: 'asset virtual reference is required' }
  }
  let body = trimmed
  if (body.startsWith('@assets/')) {
    body = body.slice('@assets/'.length)
  } else if (body.startsWith('@asset/')) {
    body = body.slice('@asset/'.length)
  } else if (body.startsWith('@')) {
    return { ok: false, reason: 'invalid-ref', message: `invalid asset virtual reference: ${rawRef}` }
  }
  if (body.startsWith('imported/')) {
    body = body.slice('imported/'.length)
  }
  if (!body || body.startsWith('/') || body.includes('\\') || body.includes(':') || CONTROL_CHAR_RE.test(body)) {
    return { ok: false, reason: 'invalid-ref', message: `invalid asset virtual reference: ${rawRef}` }
  }
  const segments = body.split('/')
  if (segments.length > 2 || segments.some((seg) => !seg || seg === '.' || seg === '..')) {
    return { ok: false, reason: 'invalid-ref', message: `unsupported asset virtual reference shape: ${rawRef}` }
  }
  return {
    ok: true,
    idOrHandle: segments[0],
    requestedName: segments.length === 2 ? segments[1] : '',
  }
}

function pickVideoFile(files, requestedName) {
  if (!Array.isArray(files) || files.length === 0) return null
  if (requestedName) {
    return files.find((file) => {
      if (!file || typeof file.real_path !== 'string') return false
      const matchedName = file.original_name === requestedName || basename(file.real_path) === requestedName
      if (!matchedName) return false
      return file.kind === 'video' || Boolean(videoExtOf(file.real_path)) || Boolean(videoExtOf(file.original_name))
    }) || null
  }
  return files.find((file) => (
    file
    && typeof file.real_path === 'string'
    && (file.kind === 'video' || Boolean(videoExtOf(file.real_path)) || Boolean(videoExtOf(file.original_name)))
  )) || null
}

function verifyAssetVideoFile(file, paths) {
  const filePath = typeof file?.real_path === 'string' ? file.real_path.trim() : ''
  if (!isAbsolute(filePath)) {
    return { ok: false, reason: 'path-denied', message: 'asset local video path must be absolute' }
  }
  if (!videoExtOf(filePath)) {
    return { ok: false, reason: 'no-local-video', message: `asset file is not a supported local video format: ${basename(filePath)}` }
  }

  let fileStat
  try {
    fileStat = lstatSync(filePath)
  } catch (error) {
    return {
      ok: false,
      reason: 'path-denied',
      message: `asset video file unavailable: ${error instanceof Error ? error.message : String(error)}`,
    }
  }
  if (fileStat.isSymbolicLink() || !fileStat.isFile()) {
    return { ok: false, reason: 'path-denied', message: 'symlinked or non-regular asset video file is not allowed' }
  }

  let realTarget
  try {
    realTarget = realpathSync(filePath)
  } catch (error) {
    return {
      ok: false,
      reason: 'path-denied',
      message: `asset video realpath failed: ${error instanceof Error ? error.message : String(error)}`,
    }
  }

  const relPath = typeof file.relative_path === 'string' ? file.relative_path.trim() : ''
  if (relPath && typeof paths?.dir === 'string' && paths.dir.trim()) {
    if (relPath.startsWith('/') || relPath.includes('\\') || relPath.includes(':') || CONTROL_CHAR_RE.test(relPath)) {
      return { ok: false, reason: 'path-denied', message: 'invalid relative path on asset video file' }
    }
    const relParts = relPath.split('/')
    if (relParts.some((seg) => !seg || seg === '.' || seg === '..')) {
      return { ok: false, reason: 'path-denied', message: 'asset relative path attempts directory traversal' }
    }
    try {
      const realVault = realpathSync(paths.dir)
      let current = realVault
      for (let i = 0; i < relParts.length; i += 1) {
        current = join(current, relParts[i])
        const st = lstatSync(current)
        if (st.isSymbolicLink()) {
          return { ok: false, reason: 'path-denied', message: 'symlinked asset vault segment is not allowed' }
        }
        if (i === relParts.length - 1 && !st.isFile()) {
          return { ok: false, reason: 'path-denied', message: 'asset vault target is not a regular file' }
        }
      }
      if (!isStrictlyInside(realVault, realTarget) || realTarget !== realpathSync(current)) {
        return { ok: false, reason: 'path-denied', message: 'asset video escapes managed assets vault' }
      }
    } catch (error) {
      return {
        ok: false,
        reason: 'path-denied',
        message: `asset vault verification failed: ${error instanceof Error ? error.message : String(error)}`,
      }
    }
  }

  return { ok: true, path: realTarget }
}

/**
 * Resolve an `@asset/...` or `@assets/...` virtual reference to a verified canonical local video path.
 *
 * @param {{ library: { getView: Function }, paths?: { dir?: string } }} deps
 * @param {string} rawRef
 */
export function resolveAssetLocalVideo({ library, paths }, rawRef) {
  const parsed = parseAssetRef(rawRef)
  if (!parsed.ok) return parsed

  let asset = library.getView(parsed.idOrHandle)
  if (!asset && !parsed.requestedName) {
    const ext = videoExtOf(parsed.idOrHandle)
    if (ext) {
      asset = library.getView(parsed.idOrHandle.slice(0, -ext.length))
    }
  }
  if (!asset) {
    return {
      ok: false,
      reason: 'not-found',
      message: `asset not found for virtual reference: ${rawRef}`,
    }
  }

  const file = pickVideoFile(asset.files, parsed.requestedName)
  if (!file) {
    return {
      ok: false,
      reason: 'no-local-video',
      assetId: asset.id,
      message: `asset ${asset.id} has no local video file`,
    }
  }

  const verified = verifyAssetVideoFile(file, paths)
  if (!verified.ok) return verified
  return { ok: true, path: verified.path, assetId: asset.id }
}
