import { execFile, spawnSync } from 'node:child_process'
import { promisify } from 'node:util'
import { existsSync, lstatSync, realpathSync } from 'node:fs'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import { resolveFfmpegBinarySync } from './media-export.js'

const execFileAsync = promisify(execFile)
const SAFE_COVER_SUFFIX_RE = /^[A-Za-z0-9_-]{1,96}$/

/**
 * @param {string} rootReal
 * @param {string} targetReal
 */
function isStrictlyWithinDir(rootReal, targetReal) {
  const rel = relative(rootReal, targetReal)
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)
}

/**
 * Verify a media path is a regular non-symlink file whose realpath stays strictly inside `mediaDir`.
 * @param {unknown} rawPath
 * @param {string | undefined} mediaDir
 * @returns {{ ok: true, realPath: string, size: number } | { ok: false, reason: 'missing' | 'outside' | 'symlink' | 'not-file' }}
 */
export function resolveContainedMediaFile(rawPath, mediaDir) {
  if (typeof rawPath !== 'string' || !rawPath.trim() || rawPath.includes('\0') || !mediaDir) {
    return { ok: false, reason: 'outside' }
  }
  const candidate = resolve(rawPath.trim())
  const resolvedRoot = resolve(mediaDir)
  let rootReal = resolvedRoot
  try {
    rootReal = realpathSync(resolvedRoot)
  } catch (err) {
    console.debug?.('[omnimux-inspiration] mediaDir realpath fallback:', err?.message || err)
    rootReal = resolvedRoot
  }
  let stat
  try {
    stat = lstatSync(candidate)
  } catch (err) {
    if (err?.code !== 'ENOENT') {
      console.debug?.('[omnimux-inspiration] media lstat failed:', err?.message || err)
    }
    if (!isStrictlyWithinDir(resolvedRoot, candidate) && !isStrictlyWithinDir(rootReal, candidate)) {
      return { ok: false, reason: 'outside' }
    }
    return { ok: false, reason: 'missing' }
  }
  if (stat.isSymbolicLink()) return { ok: false, reason: 'symlink' }
  if (!stat.isFile()) return { ok: false, reason: 'not-file' }
  let realPath
  try {
    realPath = realpathSync(candidate)
  } catch (err) {
    console.debug?.('[omnimux-inspiration] media realpath missing:', err?.message || err)
    return { ok: false, reason: 'missing' }
  }
  if (!isStrictlyWithinDir(rootReal, realPath)) {
    return { ok: false, reason: 'outside' }
  }
  return { ok: true, realPath, size: stat.size }
}

/** @param {unknown} itemId @returns {string | null} */
function safeCoverFilename(itemId) {
  const suffix = String(itemId || '').replace(/^insp_/, '')
  if (!SAFE_COVER_SUFFIX_RE.test(suffix)) return null
  return `cover_${suffix}.jpg`
}

function prepareVideoCoverContext(item, store, paths) {
  if (!item || typeof item !== 'object' || item.type !== 'video') return null
  const mediaDir = paths?.mediaDir || store?.paths?.mediaDir
  const coversDir = paths?.coversDir || store?.paths?.coversDir
  if (!mediaDir || !coversDir) return null
  const existingCover = item.cover_url
  const localCover = item.local_paths?.cover
  if (existingCover && (!localCover || resolveContainedMediaFile(localCover, mediaDir).ok)) return null
  const videoCheck = resolveContainedMediaFile(item.local_paths?.video, mediaDir)
  if (!videoCheck.ok) return null
  const coverName = safeCoverFilename(item.id)
  if (!coverName) return null
  const mediaDirReal = existsSync(mediaDir) ? realpathSync(mediaDir) : resolve(mediaDir)
  const coversDirReal = existsSync(coversDir) ? realpathSync(coversDir) : resolve(coversDir)
  if (coversDirReal !== mediaDirReal && !isStrictlyWithinDir(mediaDirReal, coversDirReal)) return null
  const targetCoverPath = resolve(coversDirReal, coverName)
  if (!isStrictlyWithinDir(coversDirReal, targetCoverPath)) return null
  let existingStat = null
  try {
    existingStat = lstatSync(targetCoverPath)
  } catch (err) {
    if (err?.code !== 'ENOENT') {
      console.debug?.('[omnimux-inspiration] cover target lstat failed:', err?.message || err)
      return null
    }
  }
  if (existingStat && (existingStat.isSymbolicLink() || !existingStat.isFile())) return null
  return {
    needsExtract: !existingStat,
    videoPath: videoCheck.realPath,
    targetCoverPath,
    coversDirReal,
    coverName,
  }
}

function finalizeVideoCover(item, store, ctx) {
  const coverCheck = resolveContainedMediaFile(ctx.targetCoverPath, ctx.coversDirReal)
  if (!coverCheck.ok) return item
  const patch = {
    cover_url: `/omnimux/inspiration/local/media/covers/${ctx.coverName}`,
    local_paths: { ...(item.local_paths || {}), cover: coverCheck.realPath },
  }
  try {
    store?.update?.(item.id, patch)
  } catch (err) {
    console.warn?.('[omnimux-inspiration] store cover update warning:', err?.message || err)
  }
  return { ...item, ...patch }
}

/** @param {Record<string, any>} item @param {Record<string, any>} store @param {Record<string, any>} paths */
export function needsVideoCoverExtract(item, store, paths) {
  const ctx = prepareVideoCoverContext(item, store, paths)
  return Boolean(ctx?.needsExtract)
}

/**
 * Ensure a local video item has an extracted cover thumbnail stored cleanly inside `coversDir`.
 * @param {Record<string, any>} item
 * @param {Record<string, any>} store
 * @param {Record<string, any>} paths
 * @param {unknown} [ffmpegResolverOrBin]
 * @returns {Record<string, any>}
 */
export function maybeEnsureVideoCover(item, store, paths, ffmpegResolverOrBin) {
  try {
    const ctx = prepareVideoCoverContext(item, store, paths)
    if (!ctx) return item
    if (ctx.needsExtract) {
      const resolver = typeof ffmpegResolverOrBin === 'function' ? ffmpegResolverOrBin() : ffmpegResolverOrBin
      const ffmpegBin = typeof resolver === 'string'
        ? resolver
        : resolveFfmpegBinarySync({ ffmpegResolver: resolver })
      if (!ffmpegBin) return item
      spawnSync(ffmpegBin, ['-y', '-ss', '00:00:00.500', '-i', ctx.videoPath, '-vframes', '1', '-q:v', '2', ctx.targetCoverPath], {
        stdio: 'ignore',
        timeout: 2500,
        windowsHide: true,
      })
    }
    return finalizeVideoCover(item, store, ctx)
  } catch (err) {
    console.warn?.('[omnimux-inspiration] ensureVideoCover warning:', err?.message || err)
  }
  return item
}

/**
 * Asynchronously ensure a local video item has an extracted cover thumbnail stored cleanly inside `coversDir`.
 * @param {Record<string, any>} item
 * @param {Record<string, any>} store
 * @param {Record<string, any>} paths
 * @param {string | undefined} ffmpegBin
 * @returns {Promise<Record<string, any>>}
 */
export async function maybeEnsureVideoCoverAsync(item, store, paths, ffmpegBin) {
  try {
    const ctx = prepareVideoCoverContext(item, store, paths)
    if (!ctx) return item
    if (ctx.needsExtract && ffmpegBin) {
      try {
        await execFileAsync(ffmpegBin, ['-y', '-ss', '00:00:00.500', '-i', ctx.videoPath, '-vframes', '1', '-q:v', '2', ctx.targetCoverPath], {
          timeout: 2500,
          windowsHide: true,
        })
      } catch (err) {
        console.warn?.('[omnimux-inspiration] async video cover extraction warning:', err?.message || err)
      }
    }
    return finalizeVideoCover(item, store, ctx)
  } catch (err) {
    console.warn?.('[omnimux-inspiration] ensureVideoCoverAsync warning:', err?.message || err)
  }
  return item
}
