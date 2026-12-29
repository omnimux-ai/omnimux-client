import { constants, existsSync, lstatSync, readdirSync, realpathSync, statSync, unlinkSync } from 'node:fs'
import { open as openFile } from 'node:fs/promises'
import { isIP } from 'node:net'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, parse as parseFsPath, relative, resolve } from 'node:path'
import { isBlockedIp, isPrivateHostname, resolveDshHome } from '../lib/host-kit.js'
import { InfluencerError } from './errors.js'

export const CACHE_MAX_ENTRIES = 100
export const CACHE_MAX_TOTAL_BYTES = 256 * 1024 * 1024

const FORBIDDEN_PATH_SEGMENTS = new Set([
  '.ssh',
  '.aws',
  '.gnupg',
  '.kube',
  '.docker',
  '.npmrc',
  '.netrc',
  '.git-credentials',
])

const FORBIDDEN_EXACT_BASENAMES = new Set([
  '.env',
  '.dsh-viewer-asset-key',
  '.omnimux-video-preview-key',
  '.credentials.yaml',
  'ext-bridge-token',
  '.netrc',
  '.npmrc',
  '.pypirc',
  '.git-credentials',
])

const FORBIDDEN_SYSTEM_ROOTS = ['/etc', '/private/etc', '/proc', '/sys', '/dev']
const ALLOWED_VIDEO_FTYP_BRANDS = new Set(['isom', 'iso2', 'iso3', 'iso4', 'iso5', 'iso6', 'avc1', 'mp41', 'mp42', 'mp71', 'm4v ', 'f4v ', 'dash'])

/**
 * Sniff magic bytes of a raster image or supported video payload.
 * Rejects SVG, HTML, XML, PEM keys, and unrecognized binary formats.
 * @param {Buffer | Uint8Array} buf
 * @returns {{ ext: string, mime: string, kind: 'image' | 'video' } | null}
 */
export function sniffMediaFormat(buf) {
  if (!Buffer.isBuffer(buf) && !(buf instanceof Uint8Array)) return null
  const bytes = Buffer.isBuffer(buf) ? buf : Buffer.from(buf)
  if (bytes.length < 4) return null
  const headRaw = bytes.subarray(0, 64)
  const headText = (headRaw.length >= 3 && headRaw[0] === 0xef && headRaw[1] === 0xbb && headRaw[2] === 0xbf ? headRaw.subarray(3) : headRaw)
    .toString('utf8')
    .trimStart()
    .slice(0, 24)
    .toLowerCase()
  if (
    headText.startsWith('<svg')
    || headText.startsWith('<!doctype')
    || headText.startsWith('<html')
    || headText.startsWith('<?xml')
    || headText.startsWith('-----begin')
  ) {
    return null
  }
  if (
    bytes.length >= 8
    && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47
    && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a
  ) {
    return { ext: '.png', mime: 'image/png', kind: 'image' }
  }
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return { ext: '.jpg', mime: 'image/jpeg', kind: 'image' }
  }
  if (bytes.length >= 14 && bytes[0] === 0x42 && bytes[1] === 0x4d && bytes.readUInt16LE(6) === 0 && bytes.readUInt16LE(8) === 0) {
    return { ext: '.bmp', mime: 'image/bmp', kind: 'image' }
  }
  if (
    (bytes[0] === 0x49 && bytes[1] === 0x49 && bytes[2] === 0x2a && bytes[3] === 0x00)
    || (bytes[0] === 0x4d && bytes[1] === 0x4d && bytes[2] === 0x00 && bytes[3] === 0x2a)
  ) {
    return { ext: '.tif', mime: 'image/tiff', kind: 'image' }
  }
  if (bytes.length >= 6) {
    const hdr6 = bytes.subarray(0, 6).toString('ascii')
    if (hdr6 === 'GIF87a' || hdr6 === 'GIF89a') {
      return { ext: '.gif', mime: 'image/gif', kind: 'image' }
    }
  }
  if (bytes.length >= 12) {
    const riff = bytes.subarray(0, 4).toString('ascii')
    const webp = bytes.subarray(8, 12).toString('ascii')
    if (riff === 'RIFF' && webp === 'WEBP') {
      return { ext: '.webp', mime: 'image/webp', kind: 'image' }
    }
    if (bytes.subarray(4, 8).toString('ascii') === 'ftyp') {
      const majorBrand = bytes.subarray(8, 12).toString('ascii').toLowerCase()
      const compatLimit = Math.min(bytes.length, 64)
      const brands = [majorBrand]
      for (let off = 16; off + 4 <= compatLimit; off += 4) {
        brands.push(bytes.subarray(off, off + 4).toString('ascii').toLowerCase())
      }
      if (brands.some((b) => b === 'avif' || b === 'avis')) {
        return { ext: '.avif', mime: 'image/avif', kind: 'image' }
      }
      if (brands.some((b) => b === 'heic' || b === 'heix' || b === 'hevc' || b === 'hevx')) {
        return { ext: '.heic', mime: 'image/heic', kind: 'image' }
      }
      if (brands.some((b) => b === 'heif' || b === 'mif1' || b === 'msf1')) {
        return { ext: '.heif', mime: 'image/heif', kind: 'image' }
      }
      if (majorBrand === 'm4a ' || majorBrand === 'm4b ') {
        return null
      }
      if (majorBrand === 'qt  ') {
        return { ext: '.mov', mime: 'video/quicktime', kind: 'video' }
      }
      if (ALLOWED_VIDEO_FTYP_BRANDS.has(majorBrand) || brands.some((b) => ALLOWED_VIDEO_FTYP_BRANDS.has(b))) {
        return { ext: '.mp4', mime: 'video/mp4', kind: 'video' }
      }
      return null
    }
  }
  if (bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3) {
    const ebmlText = bytes.subarray(4, Math.min(bytes.length, 64)).toString('latin1').toLowerCase()
    if (ebmlText.includes('matroska') && !ebmlText.includes('webm')) {
      return { ext: '.mkv', mime: 'video/x-matroska', kind: 'video' }
    }
    return { ext: '.webm', mime: 'video/webm', kind: 'video' }
  }
  return null
}

function isUnderDir(candidatePath, baseDir) {
  const rel = relative(baseDir.toLowerCase(), candidatePath.toLowerCase())
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}

function assertNotSensitivePath(targetPath) {
  const normalized = targetPath.replace(/\\/g, '/')
  const parts = normalized.split('/').filter(Boolean).map((p) => p.toLowerCase())
  for (let i = 0; i < parts.length; i += 1) {
    const part = parts[i]
    if (FORBIDDEN_PATH_SEGMENTS.has(part)) {
      throw new InfluencerError('forbidden-path', 'Local file targets a protected directory', 403)
    }
    if (part === '.config' && parts[i + 1] === 'gh') {
      throw new InfluencerError('forbidden-path', 'Local file targets a protected directory', 403)
    }
    if (part === 'library' && parts[i + 1] === 'keychains') {
      throw new InfluencerError('forbidden-path', 'Local file targets a protected directory', 403)
    }
  }
  const baseLower = basename(normalized).toLowerCase()
  if (
    FORBIDDEN_EXACT_BASENAMES.has(baseLower)
    || baseLower.startsWith('.env.')
    || baseLower.endsWith('.pem')
    || baseLower.endsWith('.key')
    || baseLower.endsWith('.p12')
    || baseLower.endsWith('.pfx')
    || /^id_(?:rsa|ed25519|ecdsa|dsa)(?:\.pub)?$/i.test(baseLower)
  ) {
    throw new InfluencerError('forbidden-path', 'Local file targets a protected credential file', 403)
  }
  const lowerAbs = normalized.toLowerCase()
  for (const root of FORBIDDEN_SYSTEM_ROOTS) {
    if (lowerAbs === root || lowerAbs.startsWith(`${root}/`)) {
      throw new InfluencerError('forbidden-path', 'Local file targets a protected system directory', 403)
    }
  }
  if (/^[a-z]:\/windows(?:\/|$)/i.test(lowerAbs)) {
    throw new InfluencerError('forbidden-path', 'Local file targets a protected system directory', 403)
  }
  try {
    const rawDshHome = resolveDshHome()
    const dshHomes = new Set([resolve(rawDshHome)])
    const userHome = homedir()
    if (userHome) {
      dshHomes.add(resolve(userHome, '.dsh'))
      dshHomes.add(resolve(userHome, '.omnimux'))
    }
    for (const candidate of [...dshHomes]) {
      try {
        dshHomes.add(realpathSync(candidate))
      } catch (err) {
        if (err?.code !== 'ENOENT') {
          console.debug('[omnimux-influencer] dshHome realpath failed:', err?.code ?? 'unknown')
        }
      }
    }
    if (process.platform === 'darwin') {
      for (const h of [...dshHomes]) {
        if (h.startsWith('/private/var/') || h.startsWith('/private/tmp/')) dshHomes.add(h.slice('/private'.length))
        else if (h.startsWith('/var/') || h.startsWith('/tmp/')) dshHomes.add(`/private${h}`)
      }
    }
    const matchingHome = [...dshHomes].find((h) => isUnderDir(targetPath, h))
    if (matchingHome) {
      const allowedSubpaths = [
        ['omnimux', 'assets', 'data', 'files'],
        ['omnimux', 'assets', 'artifacts'],
        ['omnimux', 'inspirations', 'media'],
        ['omnimux', 'products', 'media'],
        ['omnimux', 'clip', 'exports'],
        ['omnimux', 'clip', 'snapshots'],
        ['omnimux', 'workflow', 'media'],
        ['omnimux', 'influencer', 'cache'],
        ['omnimux', 'influencer', 'uploads'],
        ['omnimux', 'influencer', 'outputs'],
        ['omnimux', 'tiktok-selection', 'assets'],
        ['omnimux', 'social', 'media', 'objects'],
        ['omnimux', 'social', 'media', 'evidence'],
        ['omnimux', 'generations'],
      ]
      const allowedMediaRoots = allowedSubpaths.map((parts) => resolve(matchingHome, ...parts))
      if (!allowedMediaRoots.some((root) => isUnderDir(targetPath, root))) {
        throw new InfluencerError('forbidden-path', 'Files inside DSH home must reside in managed media storage', 403)
      }
    } else if (parts.some((p) => p === '.dsh' || p.startsWith('.omnimux'))) {
      throw new InfluencerError('forbidden-path', 'Files inside DSH home must reside in managed media storage', 403)
    }
  } catch (err) {
    if (err instanceof InfluencerError) throw err
    console.warn('[omnimux-influencer] DSH home verification failed:', err?.code ?? err?.message ?? 'unknown')
    throw new InfluencerError('forbidden-path', 'Unable to verify managed media root policy', 403)
  }
}

function assertNoSymlinks(absPath) {
  let targetStat
  try {
    targetStat = lstatSync(absPath)
  } catch (err) {
    if (err?.code === 'ENOENT') {
      throw new InfluencerError('not-found', 'Local file not found', 404)
    }
    throw new InfluencerError('invalid-input', 'Unable to inspect local file', 400)
  }
  if (targetStat.isSymbolicLink()) {
    throw new InfluencerError('forbidden-path', 'Symbolic links are not permitted', 403)
  }
  if (!targetStat.isFile()) {
    throw new InfluencerError('invalid-input', 'Local path must be a regular file', 400)
  }
  const root = parseFsPath(absPath).root
  let cursor = absPath
  for (;;) {
    const st = lstatSync(cursor)
    if (st.isSymbolicLink()) {
      const parentDir = dirname(cursor)
      const isMacRootAlias = process.platform === 'darwin'
        && parentDir === '/'
        && (cursor === '/tmp' || cursor === '/var' || cursor === '/etc')
      if (!isMacRootAlias) {
        throw new InfluencerError('forbidden-path', 'Symbolic link ancestors are not permitted', 403)
      }
    }
    if (cursor === root || dirname(cursor) === cursor) break
    cursor = dirname(cursor)
  }
}

export async function assertSafeLocalMediaPath(rawPath, kind = 'image') {
  const trimmed = typeof rawPath === 'string' ? rawPath.trim() : ''
  if (!trimmed || trimmed.includes('\0') || !isAbsolute(trimmed)) {
    throw new InfluencerError('invalid-input', 'Local media path must be absolute', 400)
  }
  if (trimmed.split(/[\\/]+/).includes('..')) {
    throw new InfluencerError('invalid-input', 'Path traversal segments are not permitted', 400)
  }
  const absPath = resolve(trimmed)
  assertNotSensitivePath(absPath)
  assertNoSymlinks(absPath)
  const physicalPath = realpathSync(absPath)
  assertNotSensitivePath(physicalPath)

  const head = Buffer.alloc(64)
  let bytesRead = 0
  const fh = await openFile(physicalPath, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
  try {
    const st = await fh.stat()
    if (!st.isFile()) {
      throw new InfluencerError('invalid-input', 'Local path must be a regular file', 400)
    }
    const res = await fh.read(head, 0, head.length, 0)
    bytesRead = res.bytesRead
  } finally {
    await fh.close()
  }
  const sniffed = sniffMediaFormat(head.subarray(0, bytesRead))
  if (!sniffed) {
    throw new InfluencerError('unsupported-media-type', 'Unsupported local media signature', 415)
  }
  if (kind === 'video' && sniffed.kind !== 'video') {
    throw new InfluencerError('unsupported-media-type', 'Local file is not a supported video signature', 415)
  }
  if (kind === 'image' && sniffed.kind !== 'image') {
    throw new InfluencerError('unsupported-media-type', 'Local file is not a supported image signature', 415)
  }
  return { physicalPath, sniffed }
}

export function assertPublicOrSiteMediaUrl(rawUrl, siteOrigin = '') {
  let parsed
  try {
    parsed = new URL(rawUrl)
  } catch {
    throw new InfluencerError('invalid-input', `Invalid media URL: ${rawUrl}`, 400)
  }
  if (parsed.username || parsed.password) {
    throw new InfluencerError('ssrf-blocked', 'Media URL must not contain credentials', 400)
  }
  if (siteOrigin && parsed.origin === siteOrigin) {
    return parsed.href
  }
  if (parsed.protocol !== 'https:') {
    throw new InfluencerError('ssrf-blocked', 'Remote media URL must use HTTPS', 400)
  }
  if (parsed.port && parsed.port !== '443') {
    throw new InfluencerError('ssrf-blocked', 'Remote media URL must use standard HTTPS port 443', 400)
  }
  const cleanHost = parsed.hostname.replace(/^\[/, '').replace(/\]$/, '')
  if (isPrivateHostname(parsed.hostname)) {
    throw new InfluencerError('ssrf-blocked', 'Private or local remote media host is rejected', 400)
  }
  const ipVer = isIP(cleanHost)
  if (ipVer !== 0 && isBlockedIp(cleanHost)) {
    throw new InfluencerError('ssrf-blocked', 'Private or local remote media IP is rejected', 400)
  }
  if (ipVer === 0 && !cleanHost.includes('.')) {
    throw new InfluencerError('ssrf-blocked', 'Remote media host must be a public domain', 400)
  }
  return parsed.href
}

export async function sniffFileHeader(filePath) {
  const head = Buffer.alloc(64)
  let bytesRead = 0
  const fh = await openFile(filePath, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
  try {
    const st = await fh.stat()
    if (!st.isFile()) return null
    const res = await fh.read(head, 0, head.length, 0)
    bytesRead = res.bytesRead
  } finally {
    await fh.close()
  }
  return sniffMediaFormat(head.subarray(0, bytesRead))
}

export function pruneCacheDir(cacheDir, { maxEntries = CACHE_MAX_ENTRIES, maxTotalBytes = CACHE_MAX_TOTAL_BYTES, logger = null } = {}) {
  if (!existsSync(cacheDir)) return
  const entries = []
  let totalBytes = 0
  for (const name of readdirSync(cacheDir)) {
    const abs = join(cacheDir, name)
    try {
      const st = statSync(abs)
      if (!st.isFile()) continue
      entries.push({ abs, size: st.size, mtimeMs: st.mtimeMs })
      totalBytes += st.size
    } catch (err) {
      if (err?.code !== 'ENOENT') {
        logger?.warn?.('omnimux-influencer: cache stat failed during prune', { path: abs, error: err?.message })
      }
    }
  }
  if (entries.length <= maxEntries && totalBytes <= maxTotalBytes) return
  entries.sort((a, b) => a.mtimeMs - b.mtimeMs)
  let remaining = entries.length
  for (const item of entries) {
    if (remaining <= maxEntries && totalBytes <= maxTotalBytes) break
    try {
      unlinkSync(item.abs)
      totalBytes -= item.size
      remaining -= 1
    } catch (err) {
      if (err?.code !== 'ENOENT') {
        logger?.warn?.('omnimux-influencer: cache unlink failed during prune', { path: item.abs, error: err?.message })
      }
    }
  }
}
