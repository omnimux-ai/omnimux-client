import { createHash, randomBytes } from 'node:crypto'
import { constants as fsConstants } from 'node:fs'
import { lstat, mkdir, open, readdir, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, extname, isAbsolute, join, parse as parseFsPath, relative, sep } from 'node:path'
import { SocialError } from '../errors.js'
import { validateUserPath } from '../paths.js'
import { readJsonFile, writeJsonFileAtomic } from '../storage/json-file.js'

const VIDEO_EXTS = new Set(['.mp4', '.mov', '.webm', '.m4v'])
const IMAGE_EXTS = new Set(['.jpg', '.jpeg', '.png', '.webp', '.gif', '.bmp', '.avif', '.heic'])
const MAX_MEDIA_BYTES = 512 * 1024 * 1024
export const MAX_UPLOAD_BYTES = 128 * 1024 * 1024
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const WEBM_SIGNATURE = Buffer.from([0x1a, 0x45, 0xdf, 0xa3])
const NON_VIDEO_ISOBMFF_BRANDS = new Set(['avif', 'avis', 'heic', 'heix', 'hevc', 'hevx', 'mif1', 'msf1', 'm4a ', 'm4b '])
const ALLOWED_VIDEO_ISOBMFF_BRANDS = new Set(['isom', 'iso2', 'iso3', 'iso4', 'iso5', 'iso6', 'avc1', 'mp41', 'mp42', 'mp71', 'm4v ', 'f4v ', 'dash'])
const EVIDENCE_ID_RE = /^ev_[a-z0-9_-]{8,64}\.(jpg|png)$/i
const MAX_EVIDENCE_BYTES = 15 * 1024 * 1024
const MAX_EVIDENCE_FILES = 200
const MAX_EVIDENCE_TOTAL_BYTES = 100 * 1024 * 1024
const indexWriteTails = new Map()
const evidenceWriteTails = new Map()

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
  if (bytes.length >= 6) {
    const hdr6 = bytes.subarray(0, 6).toString('ascii')
    if (hdr6 === 'GIF87a' || hdr6 === 'GIF89a') {
      return { kind: 'image', ext: '.gif', mimeType: 'image/gif' }
    }
  }
  if (bytes.length >= 14 && bytes[0] === 0x42 && bytes[1] === 0x4d && bytes.readUInt16LE(6) === 0 && bytes.readUInt16LE(8) === 0) {
    return { kind: 'image', ext: '.bmp', mimeType: 'image/bmp' }
  }
  if (
    bytes.length >= 12
    && bytes.subarray(0, 4).toString('ascii') === 'RIFF'
    && bytes.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return { kind: 'image', ext: '.webp', mimeType: 'image/webp' }
  }
  if (bytes.length >= 12 && bytes.subarray(4, 8).toString('ascii') === 'ftyp') {
    const majorBrand = bytes.subarray(8, 12).toString('ascii').toLowerCase()
    if (majorBrand === 'm4a ' || majorBrand === 'm4b ') {
      return null
    }
    const brands = [majorBrand]
    const limit = Math.min(bytes.length, 64)
    for (let off = 16; off + 4 <= limit; off += 4) {
      brands.push(bytes.subarray(off, off + 4).toString('ascii').toLowerCase())
    }
    if (brands.some((b) => b === 'avif' || b === 'avis')) {
      return { kind: 'image', ext: '.avif', mimeType: 'image/avif' }
    }
    if (brands.some((b) => b === 'heic' || b === 'heix' || b === 'hevc' || b === 'hevx' || b === 'mif1' || b === 'msf1')) {
      return { kind: 'image', ext: '.heic', mimeType: 'image/heic' }
    }
    if (majorBrand === 'qt  ') {
      return { kind: 'video', ext: '.mov', mimeType: 'video/quicktime' }
    }
    if (NON_VIDEO_ISOBMFF_BRANDS.has(majorBrand)) {
      return null
    }
    if (ALLOWED_VIDEO_ISOBMFF_BRANDS.has(majorBrand) || brands.some((b) => ALLOWED_VIDEO_ISOBMFF_BRANDS.has(b))) {
      return { kind: 'video', ext: '.mp4', mimeType: 'video/mp4' }
    }
    return null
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
    const mimeByExt = {
      '.png': 'image/png',
      '.webp': 'image/webp',
      '.gif': 'image/gif',
      '.bmp': 'image/bmp',
      '.avif': 'image/avif',
      '.heic': 'image/heic',
    }
    return { kind: 'image', mimeType: mimeByExt[ext] ?? 'image/jpeg' }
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
async function assertNoSymlinkAncestors(absPath) {
  const { root } = parseFsPath(absPath)
  let cursor = absPath
  for (;;) {
    const st = await lstat(cursor)
    if (st.isSymbolicLink()) {
      const isMacRootAlias = process.platform === 'darwin'
        && dirname(cursor) === '/'
        && ((cursor === '/tmp' && (await realpath(cursor)) === '/private/tmp')
          || (cursor === '/var' && (await realpath(cursor)) === '/private/var'))
      if (!isMacRootAlias) {
        throw new SocialError('media-invalid', 'Media source must not traverse symbolic links')
      }
    }
    if (cursor === root || dirname(cursor) === cursor) break
    cursor = dirname(cursor)
  }
}

async function readRegularNoFollow(filePath) {
  await assertNoSymlinkAncestors(filePath)
  const flags = fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0)
  const fh = await open(filePath, flags)
  try {
    const st = await fh.stat()
    if (!st.isFile() || st.size <= 0 || st.size > MAX_MEDIA_BYTES) {
      throw new SocialError('media-invalid', `Media file size (${st.size} bytes) exceeds allowed bounds`)
    }
    return await fh.readFile()
  } finally {
    await fh.close()
  }
}

export function createMediaStore(opts) {
  const mediaDir = opts.paths.mediaDir
  const objectsDir = join(mediaDir, 'objects')
  const evidenceDir = join(mediaDir, 'evidence')
  const indexFile = join(mediaDir, 'index.json')
  const getMediaResolver = typeof opts.getMediaResolver === 'function' ? opts.getMediaResolver : () => null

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

  async function stageMedia({ sourcePath } = {}) {
    let candidate = typeof sourcePath === 'string' ? sourcePath.trim() : sourcePath
    if (typeof candidate === 'string' && /^(?:@|asset:|rival:|\/omnimux-workflow\/|\/omnimux\/api\/media\/file\?)/i.test(candidate)) {
      const resolver = getMediaResolver?.()
      if (resolver && typeof resolver.resolveReference === 'function') {
        const res = await resolver.resolveReference(candidate)
        if (res?.ok && typeof res.path === 'string' && res.path) {
          candidate = res.path
        } else if (res?.reason === 'not-managed' && typeof res.unwrappedPath === 'string' && res.unwrappedPath) {
          candidate = res.unwrappedPath
        } else {
          throw new SocialError('media-invalid', res?.message || 'Unable to resolve media reference')
        }
      } else if (candidate.startsWith('@')) {
        const rest = candidate.slice(1)
        const quoted = rest.length >= 2 && rest.startsWith('"') && rest.endsWith('"')
        const inner = quoted ? rest.slice(1, -1) : rest
        if (inner.startsWith('~/') || (inner.length >= 2 && inner[0] === '~' && inner.charCodeAt(1) === 92)) {
          candidate = join(homedir(), inner.slice(2))
        } else if (inner.startsWith('/')) {
          candidate = inner
        }
      }
    }
    const validatedInput = validateUserPath(candidate, { label: 'sourcePath', requireAbsolute: true })
    const stat = await statIfExists(validatedInput)
    if (!stat) {
      throw new SocialError('media-invalid', 'Media file does not exist')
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

    // Open with O_NOFOLLOW after verifying no ancestor symlinks, closing hash-then-copy TOCTOU.
    const bytes = await readRegularNoFollow(validatedInput)
    if (bytes.length <= 0 || bytes.length > MAX_MEDIA_BYTES) {
      throw new SocialError('media-invalid', `Media file size (${bytes.length} bytes) exceeds allowed bounds`)
    }
    const sniffed = sniffSafeMedia(bytes)
    if (!sniffed) {
      throw new SocialError(
        'media-unsupported',
        'Unsupported or unsafe media content; only JPEG, PNG, WebP, GIF, BMP, AVIF, HEIC, MP4, MOV, and WebM are allowed',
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
      fileName: sanitizeMediaFileName(validatedInput, sniffed.ext, sha256),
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
    const handle = await open(targetReal, fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0))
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

  async function runEvidenceLock(fn) {
    const run = (evidenceWriteTails.get(evidenceDir) ?? Promise.resolve()).then(fn)
    const tail = run.then(() => undefined, () => undefined)
    evidenceWriteTails.set(evidenceDir, tail)
    try {
      return await run
    } finally {
      if (evidenceWriteTails.get(evidenceDir) === tail) evidenceWriteTails.delete(evidenceDir)
    }
  }

  async function pruneEvidenceLocked(maxFiles = MAX_EVIDENCE_FILES, maxTotalBytes = MAX_EVIDENCE_TOTAL_BYTES) {
    const entries = await readdir(evidenceDir).catch(() => [])
    const stats = []
    for (const name of entries) {
      if (!EVIDENCE_ID_RE.test(name)) continue
      const fullPath = join(evidenceDir, name)
      const st = await statIfExists(fullPath)
      if (!st || st.isSymbolicLink() || !st.isFile()) continue
      stats.push({ name, fullPath, size: st.size, mtimeMs: st.mtimeMs })
    }
    stats.sort((a, b) => a.mtimeMs - b.mtimeMs)
    let totalBytes = stats.reduce((acc, item) => acc + item.size, 0)
    while (stats.length > maxFiles || totalBytes > maxTotalBytes) {
      const oldest = stats.shift()
      if (!oldest) break
      await rm(oldest.fullPath, { force: true }).catch(() => {})
      totalBytes -= oldest.size
    }
  }

  /**
   * Persist a post-publish evidence screenshot (JPEG/PNG only) under a managed
   * `evidence/` directory with magic-byte sniffing, 0o600 atomic write, and LRU eviction.
   */
  async function saveEvidenceImage({ bytes, taskId = 'task', maxFiles = MAX_EVIDENCE_FILES, maxTotalBytes = MAX_EVIDENCE_TOTAL_BYTES } = {}) {
    if (!Buffer.isBuffer(bytes) || bytes.length <= 0) {
      throw new SocialError('media-invalid', 'Evidence screenshot payload is empty')
    }
    if (bytes.length > MAX_EVIDENCE_BYTES) {
      throw new SocialError('payload-too-large', `Evidence screenshot exceeds ${MAX_EVIDENCE_BYTES} bytes limit`)
    }
    const sniffed = sniffSafeMedia(bytes)
    if (!sniffed || (sniffed.mimeType !== 'image/jpeg' && sniffed.mimeType !== 'image/png')) {
      throw new SocialError('media-unsupported', 'Evidence screenshot must be a valid JPEG or PNG image')
    }
    const safeTask = String(taskId || 'task').toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 24) || 'task'
    const nonce = randomBytes(6).toString('hex')
    const id = `ev_${safeTask}_${nonce}${sniffed.ext}`
    if (!EVIDENCE_ID_RE.test(id)) {
      throw new SocialError('invalid-input', 'Generated evidence ID failed safety pattern')
    }

    return runEvidenceLock(async () => {
      await mkdir(evidenceDir, { recursive: true, mode: 0o700 })
      const dirStat = await lstat(evidenceDir)
      if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
        throw new SocialError('invalid-path', 'Evidence directory must not be a symlink')
      }
      const rootReal = await realpath(evidenceDir)
      const targetPath = join(evidenceDir, id)
      const tmpTarget = `${targetPath}.tmp.${process.pid}.${Date.now()}.${randomBytes(4).toString('hex')}`
      try {
        await writeFile(tmpTarget, bytes, { mode: 0o600 })
        await rename(tmpTarget, targetPath)
      } catch (err) {
        await rm(tmpTarget, { force: true }).catch(() => {})
        throw err
      }
      const targetReal = await realpath(targetPath)
      assertInsideRoot(rootReal, targetReal)
      await pruneEvidenceLocked(maxFiles, maxTotalBytes)
      return {
        id,
        mimeType: sniffed.mimeType,
        bytes: bytes.length,
        capturedAt: new Date().toISOString(),
      }
    })
  }

  /**
   * Resolve a read-only preview descriptor for a saved evidence screenshot.
   * Rejects malformed IDs, symlinks, and non-JPEG/PNG payloads.
   */
  async function openEvidencePreview(evidenceId) {
    const id = String(evidenceId || '').trim()
    if (!EVIDENCE_ID_RE.test(id)) {
      throw new SocialError('invalid-input', 'Invalid evidence screenshot ID')
    }
    const dirStat = await statIfExists(evidenceDir)
    if (!dirStat || dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
      throw new SocialError('not-found', `Evidence screenshot "${id}" not found`)
    }
    const candidatePath = join(evidenceDir, id)
    const objStat = await statIfExists(candidatePath)
    if (!objStat) {
      throw new SocialError('not-found', `Evidence screenshot "${id}" not found`)
    }
    if (objStat.isSymbolicLink() || !objStat.isFile()) {
      throw new SocialError('invalid-path', 'Evidence screenshot must not be a symlink')
    }
    const rootReal = await realpath(evidenceDir)
    const targetReal = await realpath(candidatePath)
    assertInsideRoot(rootReal, targetReal)
    const head = Buffer.alloc(16)
    let bytesRead = 0
    const handle = await open(targetReal, fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0))
    try {
      const readRes = await handle.read(head, 0, head.length, 0)
      bytesRead = readRes.bytesRead
    } finally {
      await handle.close()
    }
    const sniffed = sniffSafeMedia(head.subarray(0, bytesRead))
    if (!sniffed || (sniffed.mimeType !== 'image/jpeg' && sniffed.mimeType !== 'image/png')) {
      throw new SocialError('media-unsupported', 'Stored evidence file failed image magic-byte check')
    }
    return {
      id,
      absolutePath: targetReal,
      size: objStat.size,
      mimeType: sniffed.mimeType,
      safeInline: true,
      fileName: id,
    }
  }

  return {
    stageMedia,
    stageMediaBytes,
    openMediaPreview,
    inspectMedia,
    resolveMediaItems,
    listMedia,
    saveEvidenceImage,
    openEvidencePreview,
  }
}
