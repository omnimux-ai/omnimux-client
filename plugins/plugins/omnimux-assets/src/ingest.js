/**
 * Copy a user-local file or folder into the global assets vault.
 * Never unlink / rename / move the user's original. Streaming for files.
 */
import { randomBytes } from 'node:crypto'
import {
  closeSync,
  constants,
  copyFileSync,
  createReadStream,
  createWriteStream,
  existsSync,
  fstatSync,
  fsyncSync,
  linkSync,
  lstatSync,
  mkdirSync,
  open as fsOpen,
  openSync,
  read as fsRead,
  readdirSync,
  readSync,
  realpathSync,
  renameSync,
  statSync,
  unlinkSync,
  write as fsWrite,
  writeSync,
  writev as fsWritev,
} from 'node:fs'
import { statfsSync } from 'node:fs'
import { basename, dirname, extname, isAbsolute, join, parse, relative, resolve, sep } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { openVerifiedSource, storagePath } from './import-sources.js'
import { AssetsError } from './mappings.js'
import { resolveDshHome } from './paths.js'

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
    addDshHome(storagePath(rawDshHome))
    try {
      addDshHome(realpathSync(rawDshHome))
    } catch (error) {
      if (error?.code !== 'ENOENT' && error?.code !== 'ENOTDIR') {
        console.debug?.('[omnimux-assets] DSH_HOME realpath skipped:', error?.code ?? error)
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
 * Reject sensitive credential/system paths on both lexical and resolved targets.
 * Allows regular media under `$DSH_HOME/omnimux/<plugin>/...`.
 * @param {string} sourceAbs
 * @param {Partial<typeof DEFAULT_FS>} [fs]
 */
export function assertSafeIngestSource(sourceAbs, fs = DEFAULT_FS) {
  if (typeof sourceAbs !== 'string' || !sourceAbs.trim() || /[\x00-\x1f\x7f]/.test(sourceAbs)) {
    throw new AssetsError('path-denied', 'invalid ingest source path')
  }
  if (isSensitiveIngestPath(sourceAbs)) {
    throw new AssetsError('path-denied', 'sensitive source path cannot be ingested')
  }
  if (typeof fs?.realpathSync === 'function') {
    let resolvedReal = ''
    try {
      resolvedReal = fs.realpathSync(sourceAbs)
    } catch (error) {
      if (error?.code !== 'ENOENT' && error?.code !== 'ENOTDIR') {
        console.debug?.('[omnimux-assets] realpathSync check skipped:', error?.code ?? error)
      }
      resolvedReal = ''
    }
    if (resolvedReal && isSensitiveIngestPath(resolvedReal)) {
      throw new AssetsError('path-denied', 'sensitive source target cannot be ingested')
    }
  }
}

export const DISK_HEADROOM_BYTES = 500 * 1024 * 1024
export const DISK_SIZE_FACTOR = 1.5

const DEFAULT_FS = {
  closeSync,
  copyFileSync,
  createReadStream,
  createWriteStream,
  existsSync,
  fstatSync,
  fsyncSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readSync,
  realpathSync,
  renameSync,
  statSync,
  unlinkSync,
  writeSync,
  statfsSync,
}

/**
 * Custom fs adapter for streams that borrow a caller-owned fd.
 * Node's `autoClose: false` only skips close on natural end/finish; calling
 * `.destroy()` (directly or via `pipeline()` abort) still dispatches an async
 * `fs.close(fd)` on libuv, racing with synchronous `closeSync` and fd reuse.
 */
const BORROWED_FD_FS = {
  open: fsOpen,
  read: fsRead,
  write: fsWrite,
  writev: fsWritev,
  close(_fd, callback) {
    callback(null)
  },
}

/**
 * @param {string} fileName
 */
function baseAndExt(fileName) {
  const ext = extname(fileName)
  const base = ext ? fileName.slice(0, -ext.length) : fileName
  return { base: base || fileName, ext }
}

/**
 * Bound filename UTF-8 byte length so collision suffixes (` (n)`) and atomic `.tmp-*`
 * suffixes stay well under the POSIX 255-byte `NAME_MAX` limit even for multibyte prompts.
 * @param {string} fileName
 * @param {number} [maxBytes]
 * @returns {string}
 */
function clampFileName(fileName, maxBytes = 180) {
  if (Buffer.byteLength(fileName, 'utf8') <= maxBytes) return fileName
  const parsed = baseAndExt(fileName)
  const ext = parsed.ext && Buffer.byteLength(parsed.ext, 'utf8') <= 32 ? parsed.ext : ''
  const stemSource = ext ? parsed.base : fileName
  const stemBudget = Math.max(1, maxBytes - Buffer.byteLength(ext, 'utf8'))
  let stem = ''
  let usedBytes = 0
  for (const ch of stemSource) {
    const chBytes = Buffer.byteLength(ch, 'utf8')
    if (usedBytes + chBytes > stemBudget) break
    stem += ch
    usedBytes += chBytes
  }
  stem = stem.replace(/[. ]+$/, '').trim()
  if (!stem || stem === '.' || stem === '..') stem = 'file'
  return `${stem}${ext}`
}

/**
 * @param {string} dir
 * @param {string} originalName
 * @param {{ existsSync: typeof existsSync }} fs
 */
export function uniqueName(dir, originalName, fs = DEFAULT_FS) {
  const safe = basename(originalName).replace(/[\u0000]/g, '')
  if (!safe || safe === '.' || safe === '..') {
    throw new AssetsError('invalid-path', 'file name is required')
  }
  const clamped = clampFileName(safe, 180)
  if (!fs.existsSync(join(dir, clamped))) return clamped
  const { base, ext } = baseAndExt(clamped)
  let n = 1
  while (fs.existsSync(join(dir, `${base} (${n})${ext}`))) n += 1
  return `${base} (${n})${ext}`
}

/**
 * @param {string} root
 * @param {number} incomingBytes
 * @param {(path: string) => { bavail: number | bigint, bsize: number | bigint }} [statfs]
 */
export function assertDiskSpace(root, incomingBytes, statfs = statfsSync) {
  let info
  try {
    info = statfs(root)
  } catch {
    throw new AssetsError('disk-space-insufficient', 'unable to inspect free disk space')
  }
  const free = Number(info.bavail) * Number(info.bsize)
  const needed = incomingBytes * DISK_SIZE_FACTOR + DISK_HEADROOM_BYTES
  if (!Number.isFinite(free) || free < needed) {
    throw new AssetsError(
      'disk-space-insufficient',
      `free disk ${String(free)} < required ${String(needed)}`,
    )
  }
}

/**
 * @param {string} target
 * @param {string} root
 */
export function isInsideDir(target, root) {
  const t = resolve(target)
  const r = resolve(root)
  return t === r || t.startsWith(r + sep)
}

/**
 * POSIX path relative to vault root. Absolute / `..` refused.
 * @param {string} vaultRoot
 * @param {string} abs
 */
export function toVaultRelativePath(vaultRoot, abs) {
  const root = resolve(vaultRoot)
  const target = resolve(abs)
  if (!isInsideDir(target, root)) {
    throw new AssetsError('path-denied', 'path is outside assets vault')
  }
  const rel = relative(root, target).split(sep).join('/')
  if (!rel || rel.startsWith('..')) {
    throw new AssetsError('path-denied', 'path is outside assets vault')
  }
  return rel
}

/**
 * @param {string} vaultRoot
 * @param {string} rel
 */
export function resolveVaultRelPath(vaultRoot, rel) {
  if (typeof rel !== 'string' || rel.trim() === '') {
    throw new AssetsError('path-denied', 'relative path is required')
  }
  if (rel.includes('\0') || rel.startsWith('/') || /^[A-Za-z]:[\\/]/.test(rel)) {
    throw new AssetsError('path-denied', 'absolute paths are not allowed as relative_path')
  }
  const posix = rel.replace(/\\/g, '/').replace(/^\/+/, '')
  if (posix.split('/').some((segment) => segment === '..')) {
    throw new AssetsError('path-denied', 'relative path escapes assets vault')
  }
  const root = resolve(vaultRoot)
  const target = resolve(join(root, posix))
  if (!isInsideDir(target, root)) {
    throw new AssetsError('path-denied', 'relative path escapes assets vault')
  }
  return target
}

/**
 * @param {{ statSync: typeof statSync }} fs
 * @param {string} abs
 * @returns {number}
 */
export function measureBytes(abs, fs = DEFAULT_FS) {
  if (typeof fs.lstatSync === 'function') {
    const lst = fs.lstatSync(abs)
    if (lst.isSymbolicLink()) {
      throw new AssetsError('path-denied', 'symbolic links are not allowed during ingest')
    }
  }
  const info = fs.statSync(abs)
  if (info.isFile()) return Number(info.size) || 0
  if (!info.isDirectory()) return 0
  let total = 0
  const names = (fs.readdirSync || readdirSync)(abs)
  for (const name of names) {
    if (name === '.' || name === '..') continue
    total += measureBytes(join(abs, name), fs)
  }
  return total
}

function assertExistingSegmentsNotSymlinks(dirAbs, rootAbs, fs, trustedRoot = '') {
  if (typeof fs.lstatSync !== 'function') return
  const rootLex = resolve(rootAbs)
  const dirLex = resolve(dirAbs)
  const trustedLex = trustedRoot ? resolve(trustedRoot) : ''
  if (trustedLex && !isInsideDir(rootLex, trustedLex)) throw new AssetsError('path-denied', 'vault escapes trusted storage root')
  const physical = storagePath(dirLex)
  const anchorLex = parse(physical).root
  const rel = relative(anchorLex, physical)
  const segs = rel && rel !== '.' ? rel.split(sep).filter(Boolean) : []
  const toCheck = [anchorLex]
  let cur = anchorLex
  for (const seg of segs) {
    cur = join(cur, seg)
    toCheck.push(cur)
  }
  for (const p of toCheck) {
    try {
      const st = fs.lstatSync(p)
      if (st.isSymbolicLink()) {
        throw new AssetsError('path-denied', 'destination traverses a symbolic link outside assets vault')
      }
    } catch (error) {
      if (error instanceof AssetsError) throw error
      if (error?.code !== 'ENOENT') {
        throw new AssetsError('path-denied', 'destination path check failed')
      }
    }
  }
}

function assertRealInsideVault(dirAbs, vaultRoot, fs, trustedRoot = '') {
  if (!vaultRoot) return null
  assertExistingSegmentsNotSymlinks(dirAbs, vaultRoot, fs, trustedRoot)
  if (typeof fs.realpathSync !== 'function') return { dirReal: resolve(dirAbs), dev: null, ino: null }
  const vaultLex = resolve(vaultRoot)
  const trustedLex = trustedRoot ? resolve(trustedRoot) : ''
  const vaultInsideTrusted = Boolean(trustedLex) && isInsideDir(vaultLex, trustedLex)
  let dirReal
  let vaultReal
  let trustedReal = ''
  try {
    dirReal = fs.realpathSync(dirAbs)
    vaultReal = fs.realpathSync(vaultRoot)
    if (vaultInsideTrusted) trustedReal = fs.realpathSync(trustedLex)
  } catch (error) {
    throw new AssetsError('path-denied', error instanceof Error ? `destination escapes assets vault: ${error.message}` : 'destination escapes assets vault')
  }
  if (!isInsideDir(dirReal, vaultReal) || relative(storagePath(dirAbs), dirReal) !== '') {
    throw new AssetsError('path-denied', 'destination escapes assets vault')
  }
  if (vaultInsideTrusted) {
    const expectedVaultReal = vaultLex === trustedLex ? trustedReal : join(trustedReal, relative(trustedLex, vaultLex))
    if (vaultReal !== expectedVaultReal || !isInsideDir(dirReal, trustedReal)) {
      throw new AssetsError('path-denied', 'destination escapes trusted storage root')
    }
  }
  if (typeof fs.lstatSync === 'function') {
    const dirStat = fs.lstatSync(dirReal)
    if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
      throw new AssetsError('path-denied', 'destination is not a safe directory')
    }
    return { dirReal, dev: dirStat.dev, ino: dirStat.ino }
  }
  return { dirReal, dev: null, ino: null }
}

function ensureSegmentDirSync(targetAbs, fs) {
  try {
    const existing = fs.lstatSync(targetAbs)
    if (existing.isSymbolicLink() || !existing.isDirectory()) {
      throw new AssetsError('path-denied', 'destination traverses a symbolic link or non-directory')
    }
    return
  } catch (error) {
    if (error instanceof AssetsError) throw error
    if (error?.code !== 'ENOENT') {
      throw new AssetsError('path-denied', 'destination directory check failed')
    }
  }
  try {
    fs.mkdirSync(targetAbs, { mode: 0o700 })
  } catch (error) {
    if (error?.code !== 'EEXIST') throw error
  }
  const created = fs.lstatSync(targetAbs)
  if (created.isSymbolicLink() || !created.isDirectory()) {
    throw new AssetsError('path-denied', 'destination traverses a symbolic link or non-directory')
  }
}

function ensureSafeDestDirSync(destDir, vaultRoot, fs, trustedRoot = '') {
  const dirLex = resolve(destDir)
  if (vaultRoot && typeof fs.lstatSync === 'function') {
    const rootLex = resolve(vaultRoot)
    const trustedLex = trustedRoot ? resolve(trustedRoot) : ''
    const anchorLex = trustedLex && isInsideDir(rootLex, trustedLex) ? trustedLex : rootLex
    assertExistingSegmentsNotSymlinks(dirLex, rootLex, fs, trustedRoot)
    const rel = relative(anchorLex, dirLex)
    if (rel.startsWith('..') || isAbsolute(rel)) {
      throw new AssetsError('path-denied', 'destination escapes assets vault')
    }
    try {
      fs.lstatSync(anchorLex)
    } catch (error) {
      if (error?.code === 'ENOENT') {
        fs.mkdirSync(anchorLex, { recursive: true, mode: 0o700 })
      } else {
        throw new AssetsError('path-denied', 'destination anchor check failed')
      }
    }
    let cur = anchorLex
    for (const seg of (rel && rel !== '.' ? rel.split(sep).filter(Boolean) : [])) {
      cur = join(cur, seg)
      ensureSegmentDirSync(cur, fs)
    }
    return assertRealInsideVault(dirLex, vaultRoot, fs, trustedRoot)
  }
  fs.mkdirSync(dirLex, { recursive: true, mode: 0o700 })
  if (vaultRoot) {
    return assertRealInsideVault(dirLex, vaultRoot, fs, trustedRoot)
  }
  if (typeof fs.lstatSync === 'function') {
    const dirReal = typeof fs.realpathSync === 'function' ? fs.realpathSync(dirLex) : dirLex
    const st = fs.lstatSync(dirReal)
    return { dirReal, dev: st.dev, ino: st.ino }
  }
  return { dirReal: dirLex, dev: null, ino: null }
}

function verifyDestDirUnchangedSync(destDir, vaultRoot, fs, trustedRoot, expectedIdentity) {
  const current = vaultRoot
    ? assertRealInsideVault(destDir, vaultRoot, fs, trustedRoot)
    : (() => {
        if (typeof fs.lstatSync !== 'function') return null
        const dirReal = typeof fs.realpathSync === 'function' ? fs.realpathSync(destDir) : resolve(destDir)
        const st = fs.lstatSync(dirReal)
        if (st.isSymbolicLink() || !st.isDirectory()) {
          throw new AssetsError('path-denied', 'destination directory is no longer valid')
        }
        return { dirReal, dev: st.dev, ino: st.ino }
      })()
  if (
    (expectedIdentity?.dirReal && current?.dirReal && current.dirReal !== expectedIdentity.dirReal)
    || (
      expectedIdentity?.dev != null
      && expectedIdentity?.ino != null
      && current?.dev != null
      && current?.ino != null
      && (current.dev !== expectedIdentity.dev || current.ino !== expectedIdentity.ino)
    )
  ) {
    throw new AssetsError('path-denied', 'destination directory identity changed during ingest')
  }
}

/**
 * Open a temp file inside the vault exclusively without following symlinks and
 * capture its verified `(dev, ino)` ownership immediately from `fstat`.
 *
 * @param {string} tmpPath
 * @param {typeof DEFAULT_FS} fs
 * @returns {{ fd: number, identity: { dev: number | bigint, ino: number | bigint } }}
 */
function openExclusiveTempFd(tmpPath, fs) {
  const opener = fs.openSync ?? openSync
  const closer = fs.closeSync ?? closeSync
  const fstater = fs.fstatSync ?? fstatSync
  const flags = constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0)
  let fd
  try {
    fd = opener(tmpPath, flags, 0o600)
  } catch (error) {
    if (error?.code === 'EEXIST' || error?.code === 'ELOOP') {
      throw new AssetsError('path-denied', 'temporary vault path already exists or is a symbolic link')
    }
    throw error
  }
  try {
    const info = fstater(fd)
    if (!info?.isFile?.() || info.dev == null || info.ino == null) {
      throw new AssetsError('path-denied', 'temporary vault descriptor is not a regular file')
    }
    return { fd, identity: { dev: info.dev, ino: info.ino } }
  } catch (error) {
    try {
      closer(fd)
    } catch {
      // ignore close failure on rejected temp descriptor
    }
    if (error instanceof AssetsError) throw error
    throw new AssetsError('path-denied', 'temporary vault descriptor validation failed')
  }
}

function assertOwnedTempPathSync(tmpPath, tmpIdentity, fs) {
  if (!tmpIdentity || tmpIdentity.dev == null || tmpIdentity.ino == null || typeof fs.lstatSync !== 'function') {
    throw new AssetsError('path-denied', 'temporary vault file ownership could not be verified')
  }
  let st
  try {
    st = fs.lstatSync(tmpPath)
  } catch (error) {
    if (error?.code === 'ENOENT') {
      throw new AssetsError('path-denied', 'temporary vault file disappeared during ingest')
    }
    throw new AssetsError('path-denied', 'temporary vault file check failed')
  }
  if (st.isSymbolicLink() || !st.isFile() || st.dev !== tmpIdentity.dev || st.ino !== tmpIdentity.ino) {
    throw new AssetsError('path-denied', 'temporary vault file identity changed during ingest')
  }
}

function safeUnlinkOwnedTempSync(tmpPath, tmpIdentity, destDir, vaultRoot, fs, trustedRoot, destDirIdentity) {
  if (!tmpIdentity || tmpIdentity.dev == null || tmpIdentity.ino == null) return
  try {
    verifyDestDirUnchangedSync(destDir, vaultRoot, fs, trustedRoot, destDirIdentity)
    if (typeof fs.lstatSync !== 'function') return
    const st = fs.lstatSync(tmpPath)
    if (st.isSymbolicLink() || !st.isFile() || st.dev !== tmpIdentity.dev || st.ino !== tmpIdentity.ino) return
    ;(fs.unlinkSync ?? unlinkSync)(tmpPath)
  } catch (err) {
    if (err?.code !== 'ENOENT' && !(err instanceof AssetsError)) {
      console.warn('[omnimux-assets] temp cleanup skipped or failed:', err?.code || err?.message || err)
    }
  }
}

function syncTempFdBestEffort(fd, fs) {
  try {
    ;(fs.fsyncSync ?? fsyncSync)(fd)
  } catch (error) {
    if (!['EINVAL', 'EROFS', 'ENOTSUP'].includes(error?.code)) {
      throw error
    }
  }
}

function publishOwnedTempSync(
  tmpPath,
  canonicalDestAbs,
  tmpIdentity,
  destDir,
  vaultRoot,
  fs,
  trustedRoot,
  destDirIdentity,
  useCustomRename,
) {
  verifyDestDirUnchangedSync(destDir, vaultRoot, fs, trustedRoot, destDirIdentity)
  if (typeof fs.lstatSync === 'function') {
    let existing = null
    try {
      existing = fs.lstatSync(canonicalDestAbs)
    } catch (error) {
      if (error?.code !== 'ENOENT') {
        throw new AssetsError('path-denied', 'destination file check failed')
      }
    }
    if (existing !== null) {
      throw new AssetsError('path-denied', 'destination file already exists or is a symbolic link')
    }
  }
  assertOwnedTempPathSync(tmpPath, tmpIdentity, fs)
  if (useCustomRename) {
    fs.renameSync(tmpPath, canonicalDestAbs)
  } else {
    try {
      ;(fs.linkSync ?? linkSync)(tmpPath, canonicalDestAbs)
    } catch (error) {
      if (error?.code === 'EEXIST' || error?.code === 'ELOOP') {
        throw new AssetsError('path-denied', 'destination file already exists or is a symbolic link')
      }
      throw error
    }
    safeUnlinkOwnedTempSync(tmpPath, tmpIdentity, destDir, vaultRoot, fs, trustedRoot, destDirIdentity)
  }
  if (!useCustomRename && typeof fs.lstatSync === 'function') {
    verifyDestDirUnchangedSync(destDir, vaultRoot, fs, trustedRoot, destDirIdentity)
    const finalStat = fs.lstatSync(canonicalDestAbs)
    if (finalStat.isSymbolicLink() || !finalStat.isFile() || finalStat.dev !== tmpIdentity.dev || finalStat.ino !== tmpIdentity.ino) {
      throw new AssetsError('path-denied', 'destination file identity mismatch after publish')
    }
  }
}

/**
 * @param {string} sourceAbs
 * @param {string} destAbs
 * @param {typeof DEFAULT_FS} fs
 * @param {{ sourceFd?: number, vaultRoot?: string, trustedRoot?: string, useCustomWriteStream?: boolean }} [opts]
 */
async function copyOneFile(sourceAbs, destAbs, fs, opts = {}) {
  const destDir = dirname(destAbs)
  const verifiedDestDir = ensureSafeDestDirSync(destDir, opts.vaultRoot, fs, opts.trustedRoot)
  const canonicalDestAbs = verifiedDestDir?.dirReal ? join(verifiedDestDir.dirReal, basename(destAbs)) : destAbs
  if (typeof fs.lstatSync === 'function') {
    try {
      if (fs.lstatSync(canonicalDestAbs).isSymbolicLink()) {
        throw new AssetsError('path-denied', 'destination file cannot be a symbolic link')
      }
    } catch (error) {
      if (error instanceof AssetsError) throw error
      if (error?.code !== 'ENOENT') {
        throw new AssetsError('path-denied', 'destination file check failed')
      }
    }
  }
  const closer = fs.closeSync ?? closeSync
  const useCustomRename = fs.renameSync !== renameSync
  const tmp = `${canonicalDestAbs}.tmp-${process.pid}-${Date.now()}-${randomBytes(6).toString('hex')}`
  let tmpFd = null
  let tmpIdentity = null
  let ownedSrcFd = null
  let read = null
  let write = null
  try {
    if (opts.useCustomWriteStream) {
      write = fs.createWriteStream(tmp)
    } else {
      const opened = openExclusiveTempFd(tmp, fs)
      tmpFd = opened.fd
      tmpIdentity = opened.identity
      verifyDestDirUnchangedSync(destDir, opts.vaultRoot, fs, opts.trustedRoot, verifiedDestDir)
      assertOwnedTempPathSync(tmp, tmpIdentity, fs)
      write = (fs.createWriteStream ?? createWriteStream)('', { fd: tmpFd, autoClose: false, fs: BORROWED_FD_FS })
    }
    const useVerifiedFd = typeof opts.sourceFd === 'number'
    if (useVerifiedFd) {
      read = createReadStream('', { fd: opts.sourceFd, autoClose: false, start: 0, fs: BORROWED_FD_FS })
    } else if (fs.createReadStream && fs.createReadStream !== createReadStream) {
      read = fs.createReadStream(sourceAbs)
    } else {
      const opener = fs.openSync ?? openSync
      try {
        ownedSrcFd = opener(sourceAbs, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
      } catch (openErr) {
        if (openErr?.code === 'ELOOP') {
          throw new AssetsError('path-denied', 'symbolic links are not allowed during ingest')
        }
        throw openErr
      }
      const srcInfo = (fs.fstatSync ?? fstatSync)(ownedSrcFd)
      if (!srcInfo.isFile()) {
        throw new AssetsError('not-a-file', 'source is not a regular file')
      }
      read = createReadStream('', { fd: ownedSrcFd, autoClose: false, start: 0, fs: BORROWED_FD_FS })
    }
    await pipeline(read, write)
    if (ownedSrcFd !== null) {
      const fdToClose = ownedSrcFd
      ownedSrcFd = null
      closer(fdToClose)
    }
    if (tmpFd !== null) {
      syncTempFdBestEffort(tmpFd, fs)
      const fdToClose = tmpFd
      tmpFd = null
      closer(fdToClose)
    }
    if (opts.useCustomWriteStream) {
      if (typeof fs.lstatSync === 'function') {
        const st = fs.lstatSync(tmp)
        if (!st.isSymbolicLink() && st.isFile() && st.dev != null && st.ino != null) {
          tmpIdentity = { dev: st.dev, ino: st.ino }
        }
      }
      verifyDestDirUnchangedSync(destDir, opts.vaultRoot, fs, opts.trustedRoot, verifiedDestDir)
      fs.renameSync(tmp, canonicalDestAbs)
    } else {
      publishOwnedTempSync(
        tmp,
        canonicalDestAbs,
        tmpIdentity,
        destDir,
        opts.vaultRoot,
        fs,
        opts.trustedRoot,
        verifiedDestDir,
        useCustomRename,
      )
    }
  } catch (error) {
    try {
      read?.destroy?.()
    } catch {
      // ignore stream cleanup
    }
    try {
      write?.destroy?.()
    } catch {
      // ignore write stream cleanup
    }
    if (ownedSrcFd !== null) {
      try {
        closer(ownedSrcFd)
      } catch (closeErr) {
        console.debug?.('[omnimux-assets] async source fd close skipped:', closeErr?.code ?? closeErr)
      }
      ownedSrcFd = null
    }
    if (tmpFd !== null) {
      try {
        closer(tmpFd)
      } catch {
        // ignore close failure on cleanup
      }
      tmpFd = null
    }
    safeUnlinkOwnedTempSync(tmp, tmpIdentity, destDir, opts.vaultRoot, fs, opts.trustedRoot, verifiedDestDir)
    if (error instanceof AssetsError) throw error
    throw new AssetsError('internal', error instanceof Error ? error.message : 'copy failed')
  }
}

/**
 * @param {string} sourceAbs
 * @param {string} destAbs
 * @param {typeof DEFAULT_FS} fs
 * @param {{ sourceFd?: number, tree?: import('./import-sources.js').SourceTree, vaultRoot?: string, trustedRoot?: string, useCustomWriteStream?: boolean }} [opts]
 */
async function copyTree(sourceAbs, destAbs, fs, opts = {}) {
  if (typeof opts.sourceFd === 'number') {
    const fdInfo = (fs.fstatSync ?? fstatSync)(opts.sourceFd)
    if (!fdInfo.isFile()) {
      throw new AssetsError('not-a-file', 'verified source descriptor is not a regular file')
    }
    await copyOneFile(sourceAbs, destAbs, fs, opts)
    return
  }
  if (opts.tree && !opts.tree.children) {
    const file = await openVerifiedSource(sourceAbs, opts.tree)
    try {
      await copyOneFile(sourceAbs, destAbs, fs, { ...opts, sourceFd: file.fd })
    } finally {
      await file.close()
    }
    return
  }
  if (typeof fs.lstatSync === 'function') {
    const lst = fs.lstatSync(sourceAbs)
    if (lst.isSymbolicLink()) {
      throw new AssetsError('path-denied', 'symbolic links are not allowed during ingest')
    }
  }
  assertSafeIngestSource(sourceAbs, fs)
  const info = fs.statSync(sourceAbs)
  if (opts.tree && (!info.isDirectory() || opts.tree.dev !== info.dev || opts.tree.ino !== info.ino)) {
    throw new AssetsError('path-denied', 'source directory changed')
  }
  if (info.isFile()) {
    await copyOneFile(sourceAbs, destAbs, fs, opts)
    return
  }
  if (!info.isDirectory()) {
    throw new AssetsError('not-a-file', 'path is not a file or directory')
  }
  if (opts.vaultRoot) assertExistingSegmentsNotSymlinks(destAbs, opts.vaultRoot, fs, opts.trustedRoot)
  fs.mkdirSync(destAbs, { recursive: true, mode: 0o700 })
  if (opts.vaultRoot) assertRealInsideVault(destAbs, opts.vaultRoot, fs, opts.trustedRoot)
  const names = opts.tree ? opts.tree.children.keys() : (fs.readdirSync || readdirSync)(sourceAbs)
  for (const name of names) {
    if (name === '.' || name === '..' || name === '.DS_Store') continue
    await copyTree(join(sourceAbs, name), join(destAbs, name), fs, { ...opts, tree: opts.tree?.children.get(name) })
  }
}

/**
 * Copy sourceAbs into destDir (created if needed). Returns dest absolute path.
 * @param {{
 *   sourceAbs: string,
 *   destDir: string,
 *   vaultRoot: string,
 *   originalName?: string,
 *   sourceFd?: number,
 *   tree?: import('./import-sources.js').SourceTree,
 *   fs?: Partial<typeof DEFAULT_FS>,
 *   statfs?: typeof statfsSync,
 * }} opts
 */
export async function copyIntoVault(opts) {
  const fs = { ...DEFAULT_FS, ...(opts.fs ?? {}) }
  const useVerifiedFd = typeof opts.sourceFd === 'number'
  const sourceAbs = String(opts.sourceAbs || '').trim()
  if (!sourceAbs && !useVerifiedFd) throw new AssetsError('invalid-path', 'source path is required')
  if (sourceAbs.includes('\0') || sourceAbs.startsWith('blob:')) {
    throw new AssetsError(sourceAbs.startsWith('blob:') ? 'blob-url-forbidden' : 'invalid-path', 'source path is invalid')
  }
  if (!useVerifiedFd || sourceAbs) {
    assertSafeIngestSource(sourceAbs, fs)
  }
  let info
  try {
    if (!useVerifiedFd && typeof fs.lstatSync === 'function') {
      const lst = fs.lstatSync(sourceAbs)
      if (lst.isSymbolicLink()) {
        throw new AssetsError('path-denied', 'symbolic links are not allowed during ingest')
      }
    }
    info = useVerifiedFd ? (fs.fstatSync ?? fstatSync)(opts.sourceFd) : fs.statSync(sourceAbs)
  } catch (err) {
    if (err instanceof AssetsError) throw err
    throw new AssetsError('path-not-found', `path not found: ${sourceAbs}`)
  }
  if (!info.isFile() && !info.isDirectory()) {
    throw new AssetsError('not-a-file', 'path is not a file or directory')
  }
  if (useVerifiedFd && !info.isFile()) {
    throw new AssetsError('not-a-file', 'verified source descriptor is not a regular file')
  }
  if (!isInsideDir(opts.destDir, opts.vaultRoot)) {
    throw new AssetsError('path-denied', 'destination escapes assets vault')
  }
  assertExistingSegmentsNotSymlinks(opts.destDir, opts.vaultRoot, fs, opts.trustedRoot)
  fs.mkdirSync(opts.destDir, { recursive: true, mode: 0o700 })
  assertRealInsideVault(opts.destDir, opts.vaultRoot, fs, opts.trustedRoot)
  const incoming = opts.tree ? opts.tree.size : useVerifiedFd ? (Number(info.size) || 0) : measureBytes(sourceAbs, fs)
  assertDiskSpace(opts.vaultRoot, incoming, opts.statfs ?? fs.statfsSync ?? statfsSync)
  const name = uniqueName(opts.destDir, opts.originalName || basename(sourceAbs.replace(/\/+$/, '')), fs)
  const destAbs = join(opts.destDir, name)
  if (!isInsideDir(destAbs, opts.vaultRoot)) {
    throw new AssetsError('path-denied', 'destination escapes assets vault')
  }
  await copyTree(sourceAbs, destAbs, fs, {
    tree: opts.tree,
    ...(useVerifiedFd ? { sourceFd: opts.sourceFd } : {}),
    vaultRoot: opts.vaultRoot,
    trustedRoot: opts.trustedRoot,
    useCustomWriteStream: Boolean(opts.fs?.createWriteStream && !opts.fs?.openSync),
  })
  return {
    destAbs,
    relativePath: toVaultRelativePath(opts.vaultRoot, destAbs),
    size: info.isFile() ? Number(info.size) || 0 : incoming,
    name,
    kind: info.isDirectory() ? 'directory' : 'file',
  }
}

/**
 * Synchronous copy for lazy ledger migration (list/get must stay sync).
 * @param {{ sourceAbs: string, destDir: string, vaultRoot: string, originalName?: string, fs?: Partial<typeof DEFAULT_FS>, statfs?: typeof statfsSync }} opts
 */
export function copyIntoVaultSync(opts) {
  const fs = { ...DEFAULT_FS, ...(opts.fs ?? {}) }
  const sourceAbs = String(opts.sourceAbs || '').trim()
  if (!sourceAbs) throw new AssetsError('invalid-path', 'source path is required')
  assertSafeIngestSource(sourceAbs, fs)
  let info
  try {
    if (typeof fs.lstatSync === 'function') {
      const lst = fs.lstatSync(sourceAbs)
      if (lst.isSymbolicLink()) {
        throw new AssetsError('path-denied', 'symbolic links are not allowed during ingest')
      }
    }
    info = fs.statSync(sourceAbs)
  } catch (err) {
    if (err instanceof AssetsError) throw err
    throw new AssetsError('path-not-found', `path not found: ${sourceAbs}`)
  }
  if (!info.isFile() && !info.isDirectory()) {
    throw new AssetsError('not-a-file', 'path is not a file or directory')
  }
  if (!isInsideDir(opts.destDir, opts.vaultRoot)) {
    throw new AssetsError('path-denied', 'destination escapes assets vault')
  }
  if (opts.vaultRoot) assertExistingSegmentsNotSymlinks(opts.destDir, opts.vaultRoot, fs, opts.trustedRoot)
  fs.mkdirSync(opts.destDir, { recursive: true, mode: 0o700 })
  if (opts.vaultRoot) assertRealInsideVault(opts.destDir, opts.vaultRoot, fs, opts.trustedRoot)
  const incoming = measureBytes(sourceAbs, fs)
  assertDiskSpace(opts.vaultRoot, incoming, opts.statfs ?? fs.statfsSync ?? statfsSync)
  const name = uniqueName(opts.destDir, opts.originalName || basename(sourceAbs.replace(/\/+$/, '')), fs)
  const destAbs = join(opts.destDir, name)
  if (!isInsideDir(destAbs, opts.vaultRoot)) {
    throw new AssetsError('path-denied', 'destination escapes assets vault')
  }
  copyTreeSync(sourceAbs, destAbs, fs, { vaultRoot: opts.vaultRoot, trustedRoot: opts.trustedRoot })
  return {
    destAbs,
    relativePath: toVaultRelativePath(opts.vaultRoot, destAbs),
    size: info.isFile() ? Number(info.size) || 0 : incoming,
    name,
    kind: info.isDirectory() ? 'directory' : 'file',
  }
}

/**
 * @param {string} sourceAbs
 * @param {string} destAbs
 * @param {typeof DEFAULT_FS} fs
 * @param {{ vaultRoot?: string, trustedRoot?: string }} [opts]
 */
function copyTreeSync(sourceAbs, destAbs, fs, opts = {}) {
  if (typeof fs.lstatSync === 'function') {
    const lst = fs.lstatSync(sourceAbs)
    if (lst.isSymbolicLink()) {
      throw new AssetsError('path-denied', 'symbolic links are not allowed during ingest')
    }
  }
  assertSafeIngestSource(sourceAbs, fs)
  const info = fs.statSync(sourceAbs)
  if (info.isFile()) {
    const destDir = dirname(destAbs)
    const verifiedDestDir = ensureSafeDestDirSync(destDir, opts.vaultRoot, fs, opts.trustedRoot)
    const canonicalDestAbs = verifiedDestDir?.dirReal ? join(verifiedDestDir.dirReal, basename(destAbs)) : destAbs
    const tmp = `${canonicalDestAbs}.tmp-${process.pid}-${Date.now()}-${randomBytes(6).toString('hex')}`
    const opener = fs.openSync ?? openSync
    const closer = fs.closeSync ?? closeSync
    const reader = fs.readSync ?? readSync
    const writer = fs.writeSync ?? writeSync
    const useCustomCopyFile = fs.copyFileSync !== copyFileSync
    const useCustomRename = fs.renameSync !== renameSync
    let tmpFd = null
    let tmpIdentity = null
    let srcFd = null
    try {
      if (useCustomCopyFile) {
        fs.copyFileSync(sourceAbs, tmp, constants.COPYFILE_EXCL)
        if (typeof fs.lstatSync === 'function') {
          const st = fs.lstatSync(tmp)
          if (st.isSymbolicLink() || !st.isFile() || st.dev == null || st.ino == null) {
            throw new AssetsError('path-denied', 'temporary vault file ownership could not be verified')
          }
          tmpIdentity = { dev: st.dev, ino: st.ino }
        }
      } else {
        const opened = openExclusiveTempFd(tmp, fs)
        tmpFd = opened.fd
        tmpIdentity = opened.identity
        verifyDestDirUnchangedSync(destDir, opts.vaultRoot, fs, opts.trustedRoot, verifiedDestDir)
        assertOwnedTempPathSync(tmp, tmpIdentity, fs)
        srcFd = opener(sourceAbs, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
        const buf = Buffer.allocUnsafe(64 * 1024)
        for (;;) {
          const bytesRead = reader(srcFd, buf, 0, buf.length, null)
          if (bytesRead <= 0) break
          let written = 0
          while (written < bytesRead) {
            written += writer(tmpFd, buf, written, bytesRead - written, null)
          }
        }
        syncTempFdBestEffort(tmpFd, fs)
        const fdToClose = tmpFd
        tmpFd = null
        closer(fdToClose)
      }
      publishOwnedTempSync(
        tmp,
        canonicalDestAbs,
        tmpIdentity,
        destDir,
        opts.vaultRoot,
        fs,
        opts.trustedRoot,
        verifiedDestDir,
        useCustomRename,
      )
    } catch (error) {
      if (srcFd !== null) {
        try {
          closer(srcFd)
        } catch {
          // ignore close failure on sync source fd
        }
        srcFd = null
      }
      if (tmpFd !== null) {
        try {
          closer(tmpFd)
        } catch {
          // ignore close failure on sync temp fd
        }
        tmpFd = null
      }
      safeUnlinkOwnedTempSync(tmp, tmpIdentity, destDir, opts.vaultRoot, fs, opts.trustedRoot, verifiedDestDir)
      if (error?.code === 'EEXIST' || error?.code === 'ELOOP') {
        throw new AssetsError('path-denied', 'temporary vault path already exists or is a symbolic link')
      }
      throw error
    } finally {
      if (srcFd !== null) {
        try {
          closer(srcFd)
        } catch (error) {
          console.debug?.('[omnimux-assets] sync source fd close skipped:', error?.code ?? error)
        }
      }
    }
    return
  }
  if (!info.isDirectory()) throw new AssetsError('not-a-file', 'path is not a file or directory')
  ensureSafeDestDirSync(destAbs, opts.vaultRoot, fs, opts.trustedRoot)
  const names = (fs.readdirSync || readdirSync)(sourceAbs)
  for (const name of names) {
    if (name === '.' || name === '..' || name === '.DS_Store') continue
    copyTreeSync(join(sourceAbs, name), join(destAbs, name), fs, opts)
  }
}
