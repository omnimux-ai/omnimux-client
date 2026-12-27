/**
 * Managed local media ingestion for omnimux-products.
 *
 * Reuses media-fs.js atomic exclusive writes and ownership-verified unlink.
 * External user originals are opened read-only with O_NOFOLLOW, verified by
 * (dev, ino) match and magic-byte sniffing, capped at 500 MiB, and copied into
 * the plugin media directory. Deleting a product only removes managed copies
 * inside mediaDir and never touches external originals.
 */
import { constants } from 'node:fs'
import { lstat, open, realpath, statfs } from 'node:fs/promises'
import { basename, extname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { ProductsError } from './errors.js'
import { newRecordId } from './library.js'
import {
  captureOwnedMediaTarget,
  ensureSafeMediaDir,
  removeOwnedMediaFile,
  writeAtomicExclusive,
  writeWithUniqueName,
} from './media-fs.js'

export const MAX_PRODUCT_MEDIA_BYTES = 500 * 1024 * 1024
const DISK_HEADROOM_BYTES = 32 * 1024 * 1024
const SOURCE_OPEN_FLAGS = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0)

/**
 * Check whether `filePath` resides strictly inside `mediaDir`.
 * @param {string} filePath
 * @param {string} mediaDir
 * @returns {boolean}
 */
export function isManagedMediaPath(filePath, mediaDir) {
  if (!filePath || !mediaDir) return false
  const base = resolve(mediaDir)
  const target = resolve(filePath)
  const rel = relative(base, target)
  return rel !== '' && rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel)
}

/**
 * Sniff raster image and video container magic bytes. Rejects SVG, HTML, XML,
 * scripts, and unknown binary payloads.
 * @param {Buffer} buffer
 * @returns {{ ext: string, mime: string } | null}
 */
export function sniffProductMediaType(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.byteLength < 8) return null
  const head = buffer.subarray(0, Math.min(32, buffer.byteLength))
  const textHead = head.toString('utf8').replace(/^\uFEFF/, '').trimStart().toLowerCase()
  if (
    textHead.startsWith('<svg')
    || textHead.startsWith('<?xml')
    || textHead.startsWith('<!doctype')
    || textHead.startsWith('<html')
    || textHead.startsWith('<script')
  ) {
    return null
  }
  if (head.length >= 8 && head.subarray(0, 8).toString('hex') === '89504e470d0a1a0a') {
    return { ext: '.png', mime: 'image/png' }
  }
  if (head.length >= 3 && head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) {
    return { ext: '.jpg', mime: 'image/jpeg' }
  }
  const ascii4 = head.subarray(0, 4).toString('ascii')
  const ascii6 = head.subarray(0, 6).toString('ascii')
  if (ascii6 === 'GIF87a' || ascii6 === 'GIF89a') {
    return { ext: '.gif', mime: 'image/gif' }
  }
  if (head.length >= 12 && ascii4 === 'RIFF') {
    const form = head.subarray(8, 12).toString('ascii')
    if (form === 'WEBP') return { ext: '.webp', mime: 'image/webp' }
    if (form === 'AVI ') return { ext: '.avi', mime: 'video/x-msvideo' }
  }
  if (head.length >= 2 && head[0] === 0x42 && head[1] === 0x4d) {
    return { ext: '.bmp', mime: 'image/bmp' }
  }
  if (head.length >= 12 && head.subarray(4, 8).toString('ascii') === 'ftyp') {
    const brand = head.subarray(8, 12).toString('ascii')
    if (brand === 'avif' || brand === 'avis') return { ext: '.avif', mime: 'image/avif' }
    if (brand === 'heic' || brand === 'heix' || brand === 'hevc' || brand === 'mif1') {
      return { ext: '.heic', mime: 'image/heic' }
    }
    if (brand === 'qt  ') return { ext: '.mov', mime: 'video/quicktime' }
    if (brand === 'M4V ') return { ext: '.m4v', mime: 'video/x-m4v' }
    if (['isom', 'iso2', 'mp41', 'mp42', 'avc1', 'dash'].includes(brand)) {
      return { ext: '.mp4', mime: 'video/mp4' }
    }
  }
  if (head.length >= 4 && head.subarray(0, 4).toString('hex') === '1a45dfa3') {
    return { ext: '.webm', mime: 'video/webm' }
  }
  return null
}

async function assertDiskHeadroom(mediaDir, requiredBytes) {
  let stats
  try {
    stats = await statfs(mediaDir)
  } catch (err) {
    if (err?.code === 'ENOSYS' || err?.code === 'ENOTSUP') return
    throw err
  }
  const available = Number(stats.bavail) * Number(stats.bsize)
  if (Number.isFinite(available) && available < requiredBytes + DISK_HEADROOM_BYTES) {
    throw new ProductsError('disk-space-insufficient', 'insufficient disk space to store product media')
  }
}

/**
 * Verify and copy one local file into `mediaDir` without altering the source.
 * @param {string} sourcePath
 * @param {{
 *   mediaDir: string,
 *   trustedRoot?: string,
 *   originalName?: string,
 *   id?: string,
 *   expectedIdentity?: { dev: number | bigint, ino: number | bigint },
 * }} opts
 */
export async function ingestLocalMediaFile(sourcePath, opts) {
  const { mediaDir, trustedRoot } = opts
  if (typeof sourcePath !== 'string' || !sourcePath.trim() || !isAbsolute(sourcePath) || sourcePath.includes('\0')) {
    throw new ProductsError('media-path-invalid', 'media path must be absolute and contain no null bytes')
  }
  if (!mediaDir) {
    throw new ProductsError('media-path-invalid', 'product media directory is not configured')
  }

  let preStat
  try {
    preStat = await lstat(sourcePath)
  } catch {
    throw new ProductsError('media-path-unavailable', 'media path is missing or unreadable')
  }
  if (preStat.isSymbolicLink()) {
    throw new ProductsError('media-path-invalid', 'media source must not be a symlink')
  }
  if (!preStat.isFile()) {
    throw new ProductsError('media-path-unavailable', 'media source must be a regular file')
  }
  if (opts.expectedIdentity && (preStat.dev !== opts.expectedIdentity.dev || preStat.ino !== opts.expectedIdentity.ino)) {
    throw new ProductsError('path-denied', 'selected file changed before import')
  }
  if (preStat.size > MAX_PRODUCT_MEDIA_BYTES) {
    throw new ProductsError('media-too-large', `media file exceeds ${MAX_PRODUCT_MEDIA_BYTES} bytes`)
  }

  let handle = null
  let buffer
  try {
    handle = await open(sourcePath, SOURCE_OPEN_FLAGS)
    const fdStat = await handle.stat()
    if (!fdStat.isFile() || fdStat.dev !== preStat.dev || fdStat.ino !== preStat.ino) {
      throw new ProductsError('path-denied', 'media source identity changed while reading')
    }
    if (fdStat.size > MAX_PRODUCT_MEDIA_BYTES) {
      throw new ProductsError('media-too-large', `media file exceeds ${MAX_PRODUCT_MEDIA_BYTES} bytes`)
    }
    buffer = await handle.readFile()
  } catch (err) {
    if (err instanceof ProductsError) throw err
    if (err?.code === 'ELOOP') {
      throw new ProductsError('media-path-invalid', 'media source must not be a symlink')
    }
    throw new ProductsError('media-path-unavailable', 'could not read media source file')
  } finally {
    if (handle) {
      await handle.close().catch((closeErr) => {
        console.warn('[omnimux-products] source fd close failed:', closeErr?.message || closeErr)
      })
    }
  }

  if (buffer.byteLength > MAX_PRODUCT_MEDIA_BYTES) {
    throw new ProductsError('media-too-large', `media file exceeds ${MAX_PRODUCT_MEDIA_BYTES} bytes`)
  }

  const detected = sniffProductMediaType(buffer)
  if (!detected) {
    throw new ProductsError('unsupported-media-type', 'unsupported media type; only raster images and videos are allowed')
  }

  const verifiedDir = await ensureSafeMediaDir(mediaDir, { trustedRoot })
  const canonicalTrustedRoot = trustedRoot ? await realpath(trustedRoot) : undefined
  await assertDiskHeadroom(verifiedDir.dirReal, buffer.byteLength)

  const mediaId = typeof opts.id === 'string' && /^med_[0-9a-f]{8}$/.test(opts.id)
    ? opts.id
    : newRecordId('med')
  const rawName = typeof opts.originalName === 'string' && opts.originalName.trim()
    ? basename(opts.originalName.trim())
    : basename(sourcePath)
  const originalName = rawName && extname(rawName) ? rawName : `${rawName || mediaId}${detected.ext}`

  const written = await writeWithUniqueName(
    () => {
      const candidateId = newRecordId('med')
      const fileName = `${candidateId}${detected.ext}`
      return {
        name: fileName,
        realPath: join(mediaDir, fileName),
        canonicalPath: join(verifiedDir.dirReal, fileName),
      }
    },
    (targetPath) => writeAtomicExclusive(targetPath, buffer, {
      trustedRoot: canonicalTrustedRoot,
      expectedDirIdentity: verifiedDir,
    }),
  )

  return {
    id: mediaId,
    real_path: written.receipt.path,
    original_name: originalName,
    mime: detected.mime,
    size: buffer.byteLength,
    dev: written.receipt.dev,
    ino: written.receipt.ino,
    managed: true,
  }
}

/**
 * Ensure all entries in a product `media` array reside inside `mediaDir`.
 * External paths are copied into `mediaDir`; already-managed paths are verified
 * against symlinks and left in place.
 * @param {unknown} media
 * @param {{
 *   mediaDir: string,
 *   trustedRoot?: string,
 *   expectedIdentities?: Map<string, { dev: number | bigint, ino: number | bigint }>,
 * }} opts
 */
export async function copyProductMediaList(media, opts) {
  if (media == null) return media
  if (!Array.isArray(media)) throw new ProductsError('media-invalid', 'media must be an array')
  if (!opts?.mediaDir) return media

  const canonicalMediaDir = await realpath(opts.mediaDir).catch(() => resolve(opts.mediaDir))
  const out = []
  const created = []
  try {
    for (const item of media) {
      const rawPath = typeof item === 'string' ? item.trim() : (typeof item?.real_path === 'string' ? item.real_path.trim() : (typeof item?.path === 'string' ? item.path.trim() : ''))
      if (!rawPath || !isAbsolute(rawPath) || rawPath.includes('\0')) {
        throw new ProductsError('media-path-invalid', 'media path must be absolute and contain no null bytes')
      }
      const id = typeof item === 'object' && item && typeof item.id === 'string' && item.id ? item.id : undefined
      const originalName = typeof item === 'object' && item && typeof item.original_name === 'string' ? item.original_name : ''
      if (isManagedMediaPath(rawPath, opts.mediaDir) || isManagedMediaPath(rawPath, canonicalMediaDir)) {
        let st
        try {
          st = await lstat(rawPath)
        } catch {
          throw new ProductsError('media-path-unavailable', 'media path is missing or unreadable')
        }
        if (st.isSymbolicLink() || !st.isFile()) {
          throw new ProductsError('media-path-invalid', 'managed media path must be a regular file')
        }
        const realFile = await realpath(rawPath)
        if (!isManagedMediaPath(realFile, canonicalMediaDir)) {
          throw new ProductsError('path-denied', 'managed media path escapes media directory')
        }
        out.push({
          ...(id ? { id } : {}),
          real_path: rawPath,
          original_name: originalName || basename(rawPath),
        })
        continue
      }
      const staged = await ingestLocalMediaFile(rawPath, {
        mediaDir: opts.mediaDir,
        trustedRoot: opts.trustedRoot,
        originalName,
        id,
        expectedIdentity: opts.expectedIdentities?.get(rawPath),
      })
      created.push(staged)
      out.push({
        id: staged.id,
        real_path: staged.real_path,
        original_name: staged.original_name,
      })
    }
    return out
  } catch (err) {
    // Roll back any copies created during this failed request.
    await cleanupRemovedManagedMedia(created, { mediaDir: opts.mediaDir, trustedRoot: opts.trustedRoot })
    throw err
  }
}

/**
 * Remove only managed media files strictly inside `mediaDir` using inode-verified
 * ownership checks. Never touches user originals outside `mediaDir`.
 * @param {Array<{ real_path?: string }>} mediaEntries
 * @param {{ mediaDir?: string, trustedRoot?: string }} opts
 */
export async function cleanupRemovedManagedMedia(mediaEntries, opts = {}) {
  const { mediaDir, trustedRoot } = opts
  if (!mediaDir || !Array.isArray(mediaEntries) || mediaEntries.length === 0) return 0
  const canonicalTrustedRoot = trustedRoot ? await realpath(trustedRoot).catch(() => trustedRoot) : undefined
  const canonicalMediaDir = await realpath(mediaDir).catch(() => mediaDir)
  let removed = 0
  for (const entry of mediaEntries) {
    const filePath = typeof entry?.real_path === 'string' ? entry.real_path : ''
    if (!isManagedMediaPath(filePath, mediaDir) && !isManagedMediaPath(filePath, canonicalMediaDir)) continue
    const targetPath = join(canonicalMediaDir, basename(filePath))
    const target = await captureOwnedMediaTarget(targetPath, { dirPath: canonicalMediaDir, trustedRoot: canonicalTrustedRoot })
    if (!target) continue
    if (await removeOwnedMediaFile(target)) removed += 1
  }
  return removed
}
