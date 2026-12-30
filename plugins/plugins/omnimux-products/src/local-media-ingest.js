/**
 * Managed local media ingestion for omnimux-products.
 *
 * Reuses media-fs.js atomic exclusive writes and ownership-verified cleanup.
 * External user originals are opened read-only with O_NOFOLLOW, verified by
 * (dev, ino) match, sensitive-path checks, and format/magic-byte validation,
 * capped at 500 MiB, and copied into the plugin media directory.
 * Asset-library reference-index entries (`source: 'asset-ref'`) pass through
 * untouched and are never copied or deleted.
 * Deleting a product only removes managed copies inside mediaDir and never
 * touches external originals or asset library items.
 */
import { constants, realpathSync } from 'node:fs'
import { lstat, open, readdir, realpath, statfs } from 'node:fs/promises'
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { resolveDshHome } from '../lib/host-kit.js'
import { ProductsError } from './errors.js'
import { newRecordId } from './library.js'
import {
  captureOwnedMediaTarget,
  ensureSafeMediaDir,
  removeOwnedMediaFile,
  writeAtomicExclusive,
  writeWithUniqueName,
} from './media-fs.js'
import {
  AUDIO_EXT,
  IMAGE_EXT,
  TEXT_EXT,
  TEXT_FILE_MAX_BYTES,
  VIDEO_EXT,
  extOf,
  isBlockedActiveExt,
} from './media-types.js'

export const MAX_PRODUCT_MEDIA_BYTES = 500 * 1024 * 1024
export const MAX_FOLDER_ENTRIES = 2000
export const MAX_FOLDER_DEPTH = 16
const DISK_HEADROOM_BYTES = 32 * 1024 * 1024
const SOURCE_OPEN_FLAGS = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0)
const utf8FatalDecoder = new TextDecoder('utf-8', { fatal: true })
const WMA_ASF_GUID_HEX = '3026b2758e66cf11a6d900aa0062ce6c'

const SENSITIVE_INGEST_SEGMENTS = new Set([
  '.ssh',
  '.aws',
  '.gnupg',
  '.kube',
  '.pypirc',
  '.netrc',
  '.npmrc',
  '.git-credentials',
  'keychains',
])
const SAFE_ENV_SUFFIXES = new Set([
  '.env.example',
  '.env.sample',
  '.env.template',
  '.env.dist',
  '.env.schema',
  '.env.defaults',
])
const SENSITIVE_INGEST_EXTS = [
  '.pem',
  '.p12',
  '.pfx',
  '.p8',
  '.jks',
  '.keystore',
  '.ppk',
  '.kdbx',
  '.key',
  '.keychain',
  '.keychain-db',
]
const SAFE_KEY_SUFFIXES = ['.key.example', '.key.sample', '.key.template']
const PRIVATE_KEY_NAMES = new Set([
  'id_rsa',
  'id_ed25519',
  'id_ed25519_sk',
  'id_ecdsa',
  'id_ecdsa_sk',
  'id_dsa',
])
const DSH_SENSITIVE_DIRS = new Set(['credentials', 'tokens', 'cookies', 'secrets'])
const DSH_SENSITIVE_FILE_RE = /^(tokens\.json|auth\.json|token\.json|credentials(\..+)?|cookies(\..+)?|session[-_]?secret(\..+)?|oauth.*\.json|api[-_]?key.*|secrets?\..+|.*\.pat|\.dsh-viewer-asset-key|\.omnimux-video-preview-key|ext-bridge-token|\.credentials\.yaml)$/iu
const SENSITIVE_POSIX_PREFIXES = ['/etc', '/private/etc', '/system', '/proc', '/sys', '/dev', '/boot', '/root']

function isSensitiveIngestPath(candidate) {
  const normalizedPosix = resolve(String(candidate ?? '')).replace(/\\/g, '/').toLowerCase()
  const segments = normalizedPosix.split('/').filter(Boolean)
  const base = segments.at(-1) ?? ''
  for (const seg of segments) {
    if (SENSITIVE_INGEST_SEGMENTS.has(seg)) return true
  }
  if (normalizedPosix.endsWith('/.docker/config.json')) return true
  if (normalizedPosix.includes('/library/keychains')) return true
  if (base === '.env' || (base.startsWith('.env.') && !SAFE_ENV_SUFFIXES.has(base))) return true
  if (PRIVATE_KEY_NAMES.has(base)) return true
  for (const ext of SENSITIVE_INGEST_EXTS) {
    if (base.endsWith(ext)) {
      if (ext === '.key' && SAFE_KEY_SUFFIXES.some((safe) => base.endsWith(safe))) continue
      return true
    }
  }
  for (const prefix of SENSITIVE_POSIX_PREFIXES) {
    if (normalizedPosix === prefix || normalizedPosix.startsWith(`${prefix}/`)) return true
  }
  if (/^[a-z]:\/windows(?:\/|$)/i.test(normalizedPosix)) return true
  if (/^[a-z]:\/programdata\/microsoft\/crypto(?:\/|$)/i.test(normalizedPosix)) return true

  const rawDshHome = resolveDshHome()
  const dshHomes = new Set()
  const addDshHome = (value) => {
    const clean = String(value ?? '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
    if (clean) dshHomes.add(clean)
  }
  addDshHome(rawDshHome)
  if (rawDshHome) {
    try {
      addDshHome(realpathSync(rawDshHome))
    } catch (err) {
      if (err?.code !== 'ENOENT') {
        console.warn('[omnimux-products] failed to resolve DSH_HOME realpath:', err?.code ?? 'unknown')
      }
    }
  }
  let dshSubpath = null
  for (const home of dshHomes) {
    if (normalizedPosix === home || normalizedPosix.startsWith(`${home}/`)) {
      dshSubpath = normalizedPosix.slice(home.length).replace(/^\/+/, '')
      break
    }
  }
  if (dshSubpath === null) {
    const markerIdx = normalizedPosix.indexOf('/.dsh/')
    if (markerIdx !== -1) dshSubpath = normalizedPosix.slice(markerIdx + '/.dsh/'.length)
  }
  if (dshSubpath !== null) {
    const dshSegs = dshSubpath.split('/').filter(Boolean)
    const dshBase = dshSegs.at(-1) ?? ''
    if (dshSegs.some((seg) => DSH_SENSITIVE_DIRS.has(seg))) return true
    if (dshBase && DSH_SENSITIVE_FILE_RE.test(dshBase)) return true
  }
  return false
}

/**
 * Reject sensitive credential or system paths on both lexical and canonical targets.
 * @param {string} sourceAbs
 */
export function assertSafeIngestSource(sourceAbs) {
  if (typeof sourceAbs !== 'string' || !sourceAbs.trim() || /[\x00-\x1f\x7f]/.test(sourceAbs)) {
    throw new ProductsError('path-denied', 'invalid ingest source path')
  }
  if (isSensitiveIngestPath(sourceAbs)) {
    throw new ProductsError('path-denied', 'sensitive source path cannot be ingested')
  }
  try {
    const resolvedReal = realpathSync(sourceAbs)
    if (resolvedReal && isSensitiveIngestPath(resolvedReal)) {
      throw new ProductsError('path-denied', 'sensitive source target cannot be ingested')
    }
  } catch (error) {
    if (error instanceof ProductsError) throw error
    // ENOENT / ENOTDIR will be surfaced by caller lstat
  }
}

/**
 * Check whether an entry descriptor is an asset-library reference index rather
 * than a local file path.
 * @param {unknown} item
 * @returns {boolean}
 */
export function isAssetRefItem(item) {
  if (!item || typeof item !== 'object') return false
  return item.source === 'asset-ref'
    || (item.asset_ref !== undefined && item.asset_ref !== null && typeof item.asset_ref === 'object')
    || (typeof item.asset_id === 'string' && item.asset_id.trim() !== '')
}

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

function hasActiveWebMarkupLead(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.byteLength === 0) return false
  const sample = buffer.subarray(0, Math.min(512, buffer.byteLength))
  // Check UTF-16LE / UTF-16BE BOM-encoded active markup (e.g. `<svg`, `<html`, `<script`).
  let decoded = ''
  if (sample.length >= 4 && sample[0] === 0xff && sample[1] === 0xfe) {
    decoded = sample.subarray(2).toString('utf16le')
  } else if (sample.length >= 4 && sample[0] === 0xfe && sample[1] === 0xff) {
    const bodyLen = (sample.length - 2) & ~1
    const swapped = Buffer.from(sample.subarray(2, 2 + bodyLen))
    swapped.swap16()
    decoded = swapped.toString('utf16le')
  } else {
    decoded = sample.toString('utf8')
  }
  const lead = decoded.replace(/^\uFEFF/, '').trimStart().toLowerCase()
  return (
    lead.startsWith('<svg')
    || lead.startsWith('<!doctype')
    || lead.startsWith('<html')
    || lead.startsWith('<script')
    || lead.startsWith('<iframe')
    || (lead.startsWith('<?xml') && (lead.includes('<svg') || lead.includes('<script') || lead.includes('<html')))
    || (lead.startsWith('<!--') && (lead.includes('<html') || lead.includes('<script') || lead.includes('<svg') || lead.includes('<iframe')))
  )
}

/**
 * Sniff raster image and video container magic bytes. Rejects SVG, HTML, XML,
 * scripts, and unknown binary payloads.
 * @param {Buffer} buffer
 * @returns {{ ext: string, mime: string } | null}
 */
export function sniffProductMediaType(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.byteLength < 8) return null
  if (hasActiveWebMarkupLead(buffer)) return null
  const head = buffer.subarray(0, Math.min(32, buffer.byteLength))
  const textHead = head.toString('utf8').replace(/^\uFEFF/, '').trimStart().toLowerCase()
  if (textHead.startsWith('<?xml')) {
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
  if (head.length >= 14 && head[0] === 0x42 && head[1] === 0x4d && head.readUInt16LE(6) === 0 && head.readUInt16LE(8) === 0) {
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
  if (head.length >= 9 && head.subarray(0, 3).toString('ascii') === 'FLV' && head[3] === 0x01 && (head[4] & 0xfa) === 0 && head.readUInt32BE(5) >= 9) {
    return { ext: '.flv', mime: 'video/x-flv' }
  }
  if (head.length >= 4 && head.subarray(0, 4).toString('ascii') === 'II*\0') {
    return { ext: '.tiff', mime: 'image/tiff' }
  }
  if (head.length >= 4 && head.subarray(0, 4).toString('ascii') === 'MM\0*') {
    return { ext: '.tiff', mime: 'image/tiff' }
  }
  if (head.length >= 4 && head[0] === 0x00 && head[1] === 0x00 && head[2] === 0x01 && head[3] === 0x00) {
    return { ext: '.ico', mime: 'image/x-icon' }
  }
  return null
}

/**
 * Strict magic-byte validation for audio formats accepted in product materials.
 * Rejects weak prefix payloads (e.g. `ID3<script>`) and UTF-16 BOM active markup.
 * @param {Buffer} head
 * @param {string} ext
 * @returns {{ ext: string, mime: string } | null}
 */
export function sniffAudioMediaType(head, ext) {
  if (!Buffer.isBuffer(head) || head.length < 4) return null
  if (hasActiveWebMarkupLead(head)) return null
  const normalizedExt = extOf(ext)
  if (normalizedExt === '.wav') {
    if (head.length >= 12 && head.subarray(0, 4).toString('ascii') === 'RIFF' && head.subarray(8, 12).toString('ascii') === 'WAVE') {
      return { ext: '.wav', mime: 'audio/wav' }
    }
    return null
  }
  if (normalizedExt === '.m4a') {
    if (head.length >= 12 && head.subarray(4, 8).toString('ascii') === 'ftyp') {
      const brand = head.subarray(8, 12).toString('ascii').toLowerCase()
      if (['m4a ', 'm4b ', 'isom', 'iso2', 'mp42'].includes(brand)) {
        return { ext: '.m4a', mime: 'audio/mp4' }
      }
    }
    return null
  }
  if (normalizedExt === '.flac') {
    if (head.length >= 8 && head.subarray(0, 4).toString('ascii') === 'fLaC' && (head[4] & 0x7f) === 0) {
      return { ext: '.flac', mime: 'audio/flac' }
    }
    return null
  }
  if (normalizedExt === '.ogg' || normalizedExt === '.opus') {
    if (head.length >= 6 && head.subarray(0, 4).toString('ascii') === 'OggS' && head[4] === 0 && (head[5] & 0xf8) === 0) {
      return { ext: normalizedExt, mime: 'audio/ogg' }
    }
    return null
  }
  if (normalizedExt === '.mp3') {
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
    if (isId3v2 || isMpegFrame) {
      return { ext: '.mp3', mime: 'audio/mpeg' }
    }
    return null
  }
  if (normalizedExt === '.aac') {
    const isAdtsFrame = head.length >= 7
      && head[0] === 0xff
      && (head[1] & 0xf6) === 0xf0
      && ((head[2] >> 2) & 0x0f) !== 0x0f
    if (isAdtsFrame) {
      return { ext: '.aac', mime: 'audio/aac' }
    }
    return null
  }
  if (normalizedExt === '.aiff') {
    if (head.length >= 12 && head.subarray(0, 4).toString('ascii') === 'FORM') {
      const form = head.subarray(8, 12).toString('ascii')
      if (form === 'AIFF' || form === 'AIFC') {
        return { ext: '.aiff', mime: 'audio/aiff' }
      }
    }
    return null
  }
  if (normalizedExt === '.wma') {
    if (head.length >= 16 && head.subarray(0, 16).toString('hex') === WMA_ASF_GUID_HEX) {
      return { ext: '.wma', mime: 'audio/x-ms-wma' }
    }
    return null
  }
  return null
}

/**
 * Validate bytes against declared file extension and active-payload denylist.
 * Returns `{ ext, mime }` on success or throws `ProductsError('unsupported-media-type', ...)`.
 * @param {Buffer} buffer
 * @param {string} rawExt
 * @returns {{ ext: string, mime: string }}
 */
export function validateIngestFileBytes(buffer, rawExt) {
  const ext = extOf(rawExt)
  if (isBlockedActiveExt(ext)) {
    throw new ProductsError('unsupported-media-type', 'active web and script formats are not allowed')
  }
  if (hasActiveWebMarkupLead(buffer)) {
    throw new ProductsError('unsupported-media-type', 'active HTML/SVG/script payloads are not allowed')
  }
  if (IMAGE_EXT.has(ext) || VIDEO_EXT.has(ext)) {
    const detected = sniffProductMediaType(buffer)
    if (!detected) {
      throw new ProductsError('unsupported-media-type', 'image or video bytes do not match a valid supported format')
    }
    const targetExt = detected.mime === 'video/webm' && ext === '.mkv'
      ? '.mkv'
      : detected.ext
    const targetMime = targetExt === '.mkv' ? 'video/x-matroska' : detected.mime
    return { ext: targetExt, mime: targetMime }
  }
  if (AUDIO_EXT.has(ext)) {
    const detected = sniffAudioMediaType(buffer, ext)
    if (!detected) {
      throw new ProductsError('unsupported-media-type', 'audio bytes do not match a valid supported format')
    }
    return detected
  }
  if (TEXT_EXT.has(ext)) {
    if (buffer.byteLength > TEXT_FILE_MAX_BYTES) {
      throw new ProductsError('media-too-large', `text file exceeds ${TEXT_FILE_MAX_BYTES} bytes`)
    }
    if (buffer.includes(0)) {
      throw new ProductsError('unsupported-media-type', 'binary content cannot be ingested as a text file')
    }
    try {
      utf8FatalDecoder.decode(buffer)
    } catch {
      throw new ProductsError('unsupported-media-type', 'text file must be valid UTF-8')
    }
    return { ext, mime: ext === '.md' || ext === '.markdown' ? 'text/markdown' : 'text/plain' }
  }
  if (ext === '.pdf') {
    if (buffer.byteLength < 5 || buffer.subarray(0, 5).toString('ascii') !== '%PDF-') {
      throw new ProductsError('unsupported-media-type', 'PDF file header is invalid')
    }
    return { ext: '.pdf', mime: 'application/pdf' }
  }
  // Safe non-active document / archive / design files (e.g. .docx, .xlsx, .pptx, .rtf, .zip, .psd).
  return { ext: ext || '', mime: 'application/octet-stream' }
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

async function readRegularSourceFile(sourcePath, expectedIdentity) {
  assertSafeIngestSource(sourcePath)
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
  if (expectedIdentity && (preStat.dev !== expectedIdentity.dev || preStat.ino !== expectedIdentity.ino)) {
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
  return buffer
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

  const buffer = await readRegularSourceFile(sourcePath, opts.expectedIdentity)
  const rawName = typeof opts.originalName === 'string' && opts.originalName.trim()
    ? basename(opts.originalName.trim())
    : basename(sourcePath)
  const declaredExt = extOf(rawName) || extOf(sourcePath)
  const detected = validateIngestFileBytes(buffer, declaredExt)

  const verifiedDir = await ensureSafeMediaDir(mediaDir, { trustedRoot })
  const canonicalTrustedRoot = trustedRoot ? await realpath(trustedRoot) : undefined
  await assertDiskHeadroom(verifiedDir.dirReal, buffer.byteLength)

  const mediaId = typeof opts.id === 'string' && /^med_[0-9a-f]{8}$/.test(opts.id)
    ? opts.id
    : newRecordId('med')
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
    kind: IMAGE_EXT.has(detected.ext)
      ? 'image'
      : VIDEO_EXT.has(detected.ext)
        ? 'video'
        : AUDIO_EXT.has(detected.ext)
          ? 'audio'
          : TEXT_EXT.has(detected.ext)
            ? 'text'
            : (detected.ext === '.pdf' ? 'document' : 'other'),
    is_dir: false,
    dev: written.receipt.dev,
    ino: written.receipt.ino,
    managed: true,
  }
}

async function collectFolderFiles(rootDir, currentDir, relPrefix, depth, state) {
  if (depth > MAX_FOLDER_DEPTH) {
    throw new ProductsError('folder-too-large', `folder nesting exceeds ${MAX_FOLDER_DEPTH} levels`)
  }
  const names = await readdir(currentDir).catch(() => {
    throw new ProductsError('media-path-unavailable', 'folder is unreadable')
  })
  names.sort((a, b) => a.localeCompare(b))
  for (const name of names) {
    if (name === '.DS_Store') continue
    if (state.files.length >= MAX_FOLDER_ENTRIES) {
      throw new ProductsError('folder-too-large', `folder exceeds ${MAX_FOLDER_ENTRIES} files`)
    }
    const childPath = join(currentDir, name)
    const childRel = relPrefix ? `${relPrefix}/${name}` : name
    assertSafeIngestSource(childPath)
    let st
    try {
      st = await lstat(childPath)
    } catch {
      throw new ProductsError('media-path-unavailable', 'folder entry is unreadable')
    }
    if (st.isSymbolicLink()) {
      throw new ProductsError('media-path-invalid', 'symlinks inside folder are not allowed')
    }
    if (st.isDirectory()) {
      state.dirs.push(childRel)
      await collectFolderFiles(rootDir, childPath, childRel, depth + 1, state)
      continue
    }
    if (!st.isFile()) {
      throw new ProductsError('media-path-invalid', 'folder contains an unsupported special file')
    }
    state.totalBytes += Number(st.size) || 0
    if (state.totalBytes > MAX_PRODUCT_MEDIA_BYTES) {
      throw new ProductsError('media-too-large', `folder exceeds ${MAX_PRODUCT_MEDIA_BYTES} bytes`)
    }
    state.files.push({ sourcePath: childPath, relPath: childRel, name, expected: { dev: st.dev, ino: st.ino } })
  }
}

/**
 * Verify and copy one local directory into `mediaDir/<med_id>/` without altering
 * the source folder. Rolls back the entire created directory on any validation or write failure.
 * @param {string} sourcePath
 * @param {{
 *   mediaDir: string,
 *   trustedRoot?: string,
 *   originalName?: string,
 *   id?: string,
 *   expectedIdentity?: { dev: number | bigint, ino: number | bigint },
 * }} opts
 */
export async function ingestLocalMediaFolder(sourcePath, opts) {
  const { mediaDir, trustedRoot } = opts
  if (typeof sourcePath !== 'string' || !sourcePath.trim() || !isAbsolute(sourcePath) || sourcePath.includes('\0')) {
    throw new ProductsError('media-path-invalid', 'media path must be absolute and contain no null bytes')
  }
  if (!mediaDir) {
    throw new ProductsError('media-path-invalid', 'product media directory is not configured')
  }
  assertSafeIngestSource(sourcePath)
  let preStat
  try {
    preStat = await lstat(sourcePath)
  } catch {
    throw new ProductsError('media-path-unavailable', 'media folder is missing or unreadable')
  }
  if (preStat.isSymbolicLink() || !preStat.isDirectory()) {
    throw new ProductsError('media-path-invalid', 'media folder must be a real directory')
  }
  if (opts.expectedIdentity && (preStat.dev !== opts.expectedIdentity.dev || preStat.ino !== opts.expectedIdentity.ino)) {
    throw new ProductsError('path-denied', 'selected folder changed before import')
  }

  const state = { files: [], dirs: [], totalBytes: 0 }
  await collectFolderFiles(sourcePath, sourcePath, '', 0, state)

  const verifiedRoot = await ensureSafeMediaDir(mediaDir, { trustedRoot })
  const canonicalTrustedRoot = trustedRoot ? await realpath(trustedRoot) : undefined
  await assertDiskHeadroom(verifiedRoot.dirReal, state.totalBytes)

  const mediaId = typeof opts.id === 'string' && /^med_[0-9a-f]{8}$/.test(opts.id)
    ? opts.id
    : newRecordId('med')

  let folderName = newRecordId('med')
  let destFolder = join(verifiedRoot.dirReal, folderName)
  for (let i = 0; i < 16; i += 1) {
    const exists = await lstat(destFolder).then(() => true, () => false)
    if (!exists) break
    folderName = newRecordId('med')
    destFolder = join(verifiedRoot.dirReal, folderName)
  }

  await ensureSafeMediaDir(destFolder, { trustedRoot: canonicalTrustedRoot })
  const ownedRoot = await captureOwnedMediaTarget(destFolder, {
    dirPath: verifiedRoot.dirReal,
    expectedDirIdentity: verifiedRoot,
    trustedRoot: canonicalTrustedRoot,
    allowDirectory: true,
  })

  let writtenBytes = 0
  try {
    for (const relDir of state.dirs) {
      const subDir = join(destFolder, ...relDir.split('/'))
      await ensureSafeMediaDir(subDir, { trustedRoot: canonicalTrustedRoot })
    }
    for (const entry of state.files) {
      const buffer = await readRegularSourceFile(entry.sourcePath, entry.expected)
      const declaredExt = extOf(entry.name)
      validateIngestFileBytes(buffer, declaredExt)
      const targetPath = join(destFolder, ...entry.relPath.split('/'))
      const parentDir = dirname(targetPath)
      const verifiedParent = await ensureSafeMediaDir(parentDir, { trustedRoot: canonicalTrustedRoot })
      await writeAtomicExclusive(targetPath, buffer, {
        trustedRoot: canonicalTrustedRoot,
        expectedDirIdentity: verifiedParent,
      })
      writtenBytes += buffer.byteLength
    }
  } catch (err) {
    if (ownedRoot) {
      await removeOwnedMediaFile(ownedRoot)
    }
    throw err
  }

  const originalName = typeof opts.originalName === 'string' && opts.originalName.trim()
    ? basename(opts.originalName.trim())
    : basename(sourcePath.replace(/[\\/]+$/, '')) || mediaId

  return {
    id: mediaId,
    real_path: destFolder,
    original_name: originalName,
    kind: 'directory',
    is_dir: true,
    size: writtenBytes,
    entries_count: state.files.length + state.dirs.length,
    dev: ownedRoot?.dev,
    ino: ownedRoot?.ino,
    managed: true,
  }
}

/**
 * Verify and ingest either a regular file or a directory into `mediaDir`.
 * @param {string} sourcePath
 * @param {{
 *   mediaDir: string,
 *   trustedRoot?: string,
 *   originalName?: string,
 *   id?: string,
 *   expectedIdentity?: { dev: number | bigint, ino: number | bigint },
 * }} opts
 */
export async function ingestLocalMediaEntry(sourcePath, opts) {
  if (typeof sourcePath !== 'string' || !sourcePath.trim() || !isAbsolute(sourcePath) || sourcePath.includes('\0')) {
    throw new ProductsError('media-path-invalid', 'media path must be absolute and contain no null bytes')
  }
  assertSafeIngestSource(sourcePath)
  let st
  try {
    st = await lstat(sourcePath)
  } catch {
    throw new ProductsError('media-path-unavailable', 'media path is missing or unreadable')
  }
  if (st.isSymbolicLink()) {
    throw new ProductsError('media-path-invalid', 'media source must not be a symlink')
  }
  if (st.isDirectory()) {
    return ingestLocalMediaFolder(sourcePath, opts)
  }
  if (st.isFile()) {
    return ingestLocalMediaFile(sourcePath, opts)
  }
  throw new ProductsError('media-path-unavailable', 'media source must be a regular file or directory')
}

/**
 * Ensure all local entries in a product `media` array reside inside `mediaDir`.
 * Asset-library reference-index entries (`source === 'asset-ref'`) pass through
 * untouched without copying. Already-managed files and directories are verified
 * against symlinks and left in place. External paths are ingested into `mediaDir`.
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
      if (isAssetRefItem(item)) {
        out.push(item)
        continue
      }
      const rawPath = typeof item === 'string'
        ? item.trim()
        : (typeof item?.real_path === 'string'
            ? item.real_path.trim()
            : (typeof item?.path === 'string' ? item.path.trim() : ''))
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
        if (st.isSymbolicLink() || (!st.isFile() && !st.isDirectory())) {
          throw new ProductsError('media-path-invalid', 'managed media path must be a regular file or directory')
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
      const staged = await ingestLocalMediaEntry(rawPath, {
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
    await cleanupRemovedManagedMedia(created, { mediaDir: opts.mediaDir, trustedRoot: opts.trustedRoot })
    throw err
  }
}

/**
 * Remove only managed media files or directories strictly inside `mediaDir`
 * using inode-verified ownership checks. Never touches user originals outside
 * `mediaDir` or asset-library reference-index entries.
 * @param {Array<{ source?: string, real_path?: string }>} mediaEntries
 * @param {{ mediaDir?: string, trustedRoot?: string }} opts
 */
export async function cleanupRemovedManagedMedia(mediaEntries, opts = {}) {
  const { mediaDir, trustedRoot } = opts
  if (!mediaDir || !Array.isArray(mediaEntries) || mediaEntries.length === 0) return 0
  const canonicalTrustedRoot = trustedRoot ? await realpath(trustedRoot).catch(() => trustedRoot) : undefined
  const canonicalMediaDir = await realpath(mediaDir).catch(() => mediaDir)
  let removed = 0
  for (const entry of mediaEntries) {
    if (isAssetRefItem(entry)) continue
    const filePath = typeof entry?.real_path === 'string' ? entry.real_path : ''
    if (!isManagedMediaPath(filePath, mediaDir) && !isManagedMediaPath(filePath, canonicalMediaDir)) continue
    const targetPath = join(canonicalMediaDir, basename(filePath))
    const target = await captureOwnedMediaTarget(targetPath, {
      dirPath: canonicalMediaDir,
      trustedRoot: canonicalTrustedRoot,
      allowDirectory: true,
    })
    if (!target) continue
    if (await removeOwnedMediaFile(target)) removed += 1
  }
  return removed
}
