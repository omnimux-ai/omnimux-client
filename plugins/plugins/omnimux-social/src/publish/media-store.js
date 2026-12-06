import { createHash } from 'node:crypto'
import { lstat, mkdir, open, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { basename, extname, isAbsolute, join, relative } from 'node:path'
import { SocialError } from '../errors.js'
import { validateUserPath } from '../paths.js'
import { readJsonFile, writeJsonFileAtomic } from '../storage/json-file.js'

const VIDEO_EXTS = new Set(['.mp4', '.mov', '.webm', '.m4v'])
const IMAGE_EXTS = new Set(['.jpg', '.jpeg', '.png', '.webp'])
const MAX_MEDIA_BYTES = 512 * 1024 * 1024
export const MAX_UPLOAD_BYTES = 128 * 1024 * 1024
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const WEBM_SIGNATURE = Buffer.from([0x1a, 0x45, 0xdf, 0xa3])
const NON_VIDEO_ISOBMFF_BRANDS = new Set(['avif', 'avis', 'heic', 'heix', 'hevc', 'hevx', 'mif1', 'msf1'])
const indexWriteTails = new Map()

/**
 * Sniff real file magic bytes to allow only safe raster image or video containers.
 * Rejects SVG, HTML, scripts, and unrecognized payloads.
 * @param {Buffer} bytes
 */
export function sniffSafeMedia(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 4) return null
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return { kind: 'image', ext: '.jpg', mimeType: 'image/jpeg' }
  }
  if (bytes.length >= 8 && bytes.subarray(0, 8).equals(PNG_SIGNATURE)) {
    return { kind: 'image', ext: '.png', mimeType: 'image/png' }
  }
  if (
    bytes.length >= 12
    && bytes.subarray(0, 4).toString('ascii') === 'RIFF'
    && bytes.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return { kind: 'image', ext: '.webp', mimeType: 'image/webp' }
  }
  if (bytes.length >= 12 && bytes.subarray(4, 8).toString('ascii') === 'ftyp') {
    const brand = bytes.subarray(8, 12).toString('ascii')
    if (NON_VIDEO_ISOBMFF_BRANDS.has(brand.toLowerCase())) return null
    if (brand === 'qt  ') {
      return { kind: 'video', ext: '.mov', mimeType: 'video/quicktime' }
    }
    return { kind: 'video', ext: '.mp4', mimeType: 'video/mp4' }
  }
  if (bytes.length >= 4 && bytes.subarray(0, 4).equals(WEBM_SIGNATURE)) {
    return { kind: 'video', ext: '.webm', mimeType: 'video/webm' }
  }
  return null
}

function sanitizeMediaFileName(rawName, ext, sha256) {
  const cleaned = basename(String(rawName || ''))
    .replace(/[\0\r\n/\\]+/g, '_')
    .trim()
    .slice(0, 120)
  return cleaned || `${sha256.slice(0, 10)}${ext}`
}

function inferKindAndMime(ext) {
  if (VIDEO_EXTS.has(ext)) {
    const mime = ext === '.mov' ? 'video/quicktime' : ext === '.webm' ? 'video/webm' : 'video/mp4'
    return { kind: 'video', mimeType: mime }
  }
  if (IMAGE_EXTS.has(ext)) {
    const mime = ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : 'image/jpeg'
    return { kind: 'image', mimeType: mime }
  }
  return null
}

function assertInsideRoot(rootReal, candidateReal) {
  const rel = relative(rootReal, candidateReal)
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) {
    throw new SocialError('invalid-path', 'Resolved media object escapes sandboxed media directory')
  }
}

async function statIfExists(filePath) {
  try {
    return await lstat(filePath)
  } catch (err) {
    if (err && typeof err === 'object' && 'code' in err && err.code === 'ENOENT') {
      return null
    }
    throw err
  }
}

/**
 * Content-addressed SHA-256 media staging store under `$DSH_HOME/omnimux/social/media/`.
 * Rejects path traversal / symlinks and writes the hashed bytes atomically without TOCTOU re-reads.
 *
 * @param {{ paths: { mediaDir: string } }} opts
 */
export function createMediaStore(opts) {
  const mediaDir = opts.paths.mediaDir
  const objectsDir = join(mediaDir, 'objects')
  const indexFile = join(mediaDir, 'index.json')

  async function readIndex() {
    const raw = await readJsonFile(indexFile, { version: 1, items: {} })
    return raw && typeof raw === 'object' && raw.items && typeof raw.items === 'object'
      ? raw
      : { version: 1, items: {} }
  }

  async function upsertIndexItem(sha256, record) {
    const write = (indexWriteTails.get(indexFile) ?? Promise.resolve()).then(async () => {
      const index = await readIndex()
      index.items[sha256] = record
      await writeJsonFileAtomic(indexFile, index, 0o600)
    })
    const tail = write.then(() => undefined, () => undefined)
    indexWriteTails.set(indexFile, tail)
    try {
      await write
    } finally {
      if (indexWriteTails.get(indexFile) === tail) indexWriteTails.delete(indexFile)
    }
  }

  async function stageMedia({ sourcePath, mimeType, kind } = {}) {
    const validatedInput = validateUserPath(sourcePath, { label: 'sourcePath', requireAbsolute: true })
    const stat = await statIfExists(validatedInput)
    if (!stat) {
      throw new SocialError('media-invalid', `Media file does not exist: ${validatedInput}`)
    }
    if (stat.isSymbolicLink() || !stat.isFile()) {
      throw new SocialError('media-invalid', 'Media source must be a regular non-symlink file')
    }
    if (stat.size <= 0 || stat.size > MAX_MEDIA_BYTES) {
      throw new SocialError('media-invalid', `Media file size (${stat.size} bytes) exceeds allowed bounds`)
    }

    const ext = extname(validatedInput).toLowerCase()
    const inferred = inferKindAndMime(ext)
    if (!inferred) {
      throw new SocialError('media-invalid', `Unsupported media extension "${ext}"`)
    }

    // Single atomic read -> hash -> temp write -> rename avoids hash-then-copy source-swap TOCTOU.
    const bytes = await readFile(validatedInput)
    if (bytes.length <= 0 || bytes.length > MAX_MEDIA_BYTES) {
      throw new SocialError('media-invalid', `Media file size (${bytes.length} bytes) exceeds allowed bounds`)
    }
    const sha256 = createHash('sha256').update(bytes).digest('hex')
    await mkdir(objectsDir, { recursive: true, mode: 0o700 })
    const dirStat = await lstat(objectsDir)
    if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
      throw new SocialError('invalid-path', 'Media objects directory must not be a symlink')
    }
    const rootReal = await realpath(mediaDir)
    const targetPath = join(objectsDir, `${sha256}${ext}`)

    const existing = await statIfExists(targetPath)
    if (!existing) {
      const tmpTarget = `${targetPath}.tmp.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2, 8)}`
      try {
        await writeFile(tmpTarget, bytes, { mode: 0o600 })
        await rename(tmpTarget, targetPath)
      } catch (err) {
        try {
          await rm(tmpTarget, { force: true })
        } catch (rmErr) {
          if (!(rmErr && typeof rmErr === 'object' && 'code' in rmErr && rmErr.code === 'ENOENT')) {
            throw rmErr
          }
        }
        throw err
      }
    } else if (existing.isSymbolicLink() || !existing.isFile()) {
      throw new SocialError('invalid-path', 'Existing media slot is not a regular file')
    }
    const targetReal = await realpath(targetPath)
    assertInsideRoot(rootReal, targetReal)

    const record = {
      sha256,
      ext,
      kind: kind === 'video' || kind === 'image' ? kind : inferred.kind,
      mimeType: typeof mimeType === 'string' && mimeType.trim() ? mimeType.trim() : inferred.mimeType,
      fileName: sanitizeMediaFileName(validatedInput, ext, sha256),
      bytes: bytes.length,
      objectPath: targetPath,
      stagedAt: new Date().toISOString(),
    }

    await upsertIndexItem(sha256, record)
    return record
  }

  /**
   * Stage uploaded raw media bytes after verifying size bounds and binary magic-byte header.
   * @param {{ bytes: Buffer, fileName?: string }} input
   */
  async function stageMediaBytes({ bytes, fileName } = {}) {
    if (!Buffer.isBuffer(bytes) || bytes.length <= 0) {
      throw new SocialError('media-invalid', 'Uploaded media payload is empty')
    }
    if (bytes.length > MAX_UPLOAD_BYTES) {
      throw new SocialError('payload-too-large', `Uploaded media exceeds ${MAX_UPLOAD_BYTES} bytes limit`)
    }
    const sniffed = sniffSafeMedia(bytes)
    if (!sniffed) {
      throw new SocialError(
        'media-unsupported',
        'Unsupported or unsafe media content; only JPEG, PNG, WebP, MP4, MOV, and WebM are allowed',
      )
    }

    const sha256 = createHash('sha256').update(bytes).digest('hex')
    await mkdir(objectsDir, { recursive: true, mode: 0o700 })
    const dirStat = await lstat(objectsDir)
    if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
      throw new SocialError('invalid-path', 'Media objects directory must not be a symlink')
    }
    const rootReal = await realpath(mediaDir)
    const targetPath = join(objectsDir, `${sha256}${sniffed.ext}`)

    const existing = await statIfExists(targetPath)
    if (!existing) {
      const tmpTarget = `${targetPath}.tmp.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2, 8)}`
      try {
        await writeFile(tmpTarget, bytes, { mode: 0o600 })
        await rename(tmpTarget, targetPath)
      } catch (err) {
        try {
          await rm(tmpTarget, { force: true })
        } catch (rmErr) {
          if (!(rmErr && typeof rmErr === 'object' && 'code' in rmErr && rmErr.code === 'ENOENT')) {
            throw rmErr
          }
        }
        throw err
      }
    } else if (existing.isSymbolicLink() || !existing.isFile()) {
      throw new SocialError('invalid-path', 'Existing media slot is not a regular file')
    }
    const targetReal = await realpath(targetPath)
    assertInsideRoot(rootReal, targetReal)

    const record = {
      sha256,
      ext: sniffed.ext,
      kind: sniffed.kind,
      mimeType: sniffed.mimeType,
      fileName: sanitizeMediaFileName(fileName, sniffed.ext, sha256),
      bytes: bytes.length,
      objectPath: targetPath,
      stagedAt: new Date().toISOString(),
    }

    await upsertIndexItem(sha256, record)
    return record
  }

  /**
   * Resolve a read-only preview stream descriptor for a staged SHA-256 media object.
   * Re-sniffs magic bytes so non-media slots degrade cleanly to attachment downloads.
   * @param {string} sha256
   */
  async function openMediaPreview(sha256) {
    const entry = await inspectMedia(sha256)
    const dirStat = await statIfExists(objectsDir)
    if (!dirStat || dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
      throw new SocialError('invalid-path', 'Media objects directory is invalid')
    }
    const objStat = await statIfExists(entry.objectPath)
    if (!objStat) {
      throw new SocialError('not-found', `Media object file for "${entry.sha256}" not found`)
    }
    if (objStat.isSymbolicLink() || !objStat.isFile()) {
      throw new SocialError('invalid-path', 'Staged media object must not be a symlink')
    }
    const objectsReal = await realpath(objectsDir)
    const targetReal = await realpath(entry.objectPath)
    assertInsideRoot(objectsReal, targetReal)

    const head = Buffer.alloc(32)
    let bytesRead = 0
    const handle = await open(targetReal, 'r')
    try {
      const readRes = await handle.read(head, 0, head.length, 0)
      bytesRead = readRes.bytesRead
    } finally {
      await handle.close()
    }
    const sniffed = sniffSafeMedia(head.subarray(0, bytesRead))
    return {
      sha256: entry.sha256,
      absolutePath: targetReal,
      size: objStat.size,
      mimeType: sniffed ? sniffed.mimeType : 'application/octet-stream',
      safeInline: Boolean(sniffed),
      fileName: sanitizeMediaFileName(entry.fileName, entry.ext || '.bin', entry.sha256),
    }
  }

  async function inspectMedia(sha256) {
    if (typeof sha256 !== 'string' || !/^[a-f0-9]{64}$/i.test(sha256.trim())) {
      throw new SocialError('media-invalid', 'Invalid SHA-256 media digest')
    }
    const digest = sha256.trim().toLowerCase()
    const index = await readIndex()
    const entry = index.items[digest] || null
    if (!entry) throw new SocialError('not-found', `Staged media "${digest}" not found`)
    return entry
  }

  async function resolveMediaItems({ mediaHashes = [], mediaPaths = [] } = {}) {
    const out = []
    const seen = new Set()
    for (const p of Array.isArray(mediaPaths) ? mediaPaths : []) {
      const staged = await stageMedia({ sourcePath: p })
      if (!seen.has(staged.sha256)) {
        seen.add(staged.sha256)
        out.push(staged)
      }
    }
    for (const hash of Array.isArray(mediaHashes) ? mediaHashes : []) {
      const entry = await inspectMedia(hash)
      if (!seen.has(entry.sha256)) {
        seen.add(entry.sha256)
        out.push(entry)
      }
    }
    return out
  }

  async function listMedia() {
    const index = await readIndex()
    return Object.values(index.items)
  }

  return {
    stageMedia,
    stageMediaBytes,
    openMediaPreview,
    inspectMedia,
    resolveMediaItems,
    listMedia,
  }
}
