import { randomBytes } from 'node:crypto'
import { constants } from 'node:fs'
import { chmod, link, lstat, mkdir, open, realpath, rm, unlink } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'

export const MEDIA_DIR_MODE = 0o700
export const MEDIA_FILE_MODE = 0o600

const DIR_OPEN_FLAGS = constants.O_RDONLY | (constants.O_DIRECTORY || 0) | (constants.O_NOFOLLOW || 0)

function isSubpath(parentReal, childReal) {
  return childReal === parentReal || childReal.startsWith(parentReal.endsWith(sep) ? parentReal : parentReal + sep)
}

function chooseAnchorRoot(dirLexical, explicitTrustedRoot) {
  if (typeof explicitTrustedRoot === 'string' && explicitTrustedRoot.trim()) {
    return resolve(explicitTrustedRoot)
  }
  const tmpLexical = resolve(tmpdir())
  const tmpRel = relative(tmpLexical, dirLexical)
  if (tmpRel === '' || (!tmpRel.startsWith('..') && !isAbsolute(tmpRel))) {
    return tmpLexical
  }
  const homeLexical = resolve(homedir())
  const homeRel = relative(homeLexical, dirLexical)
  if (homeRel === '' || (!homeRel.startsWith('..') && !isAbsolute(homeRel))) {
    return homeLexical
  }
  return dirname(dirLexical)
}

function assertSafeRelativeSegments(anchorLexical, dirLexical) {
  const rel = relative(anchorLexical, dirLexical)
  if (rel.startsWith('..') || isAbsolute(rel)) {
    throw new Error('media directory escapes trustedRoot')
  }
  return rel ? rel.split(sep).filter(Boolean) : []
}

async function ensureSegmentDirectory(current) {
  try {
    const st = await lstat(current)
    if (st.isSymbolicLink()) {
      throw new Error('media directory ancestor must not be a symlink')
    }
    if (!st.isDirectory()) {
      throw new Error('media directory ancestor is not a directory')
    }
    return
  } catch (err) {
    if (err?.code !== 'ENOENT') throw err
  }
  try {
    await mkdir(current, { mode: MEDIA_DIR_MODE })
  } catch (err) {
    if (err?.code !== 'EEXIST') throw err
  }
  const createdStat = await lstat(current)
  if (createdStat.isSymbolicLink()) {
    throw new Error('media directory ancestor must not be a symlink')
  }
  if (!createdStat.isDirectory()) {
    throw new Error('media directory ancestor is not a directory')
  }
}

async function checkSegmentsBeforeDir(anchorLexical, dirLexical) {
  const segments = assertSafeRelativeSegments(anchorLexical, dirLexical)
  let current = anchorLexical
  for (let i = 0; i <= segments.length; i += 1) {
    if (i > 0) current = join(current, segments[i - 1])
    const st = await lstat(current)
    if (i > 0 && st.isSymbolicLink()) {
      throw new Error('media directory ancestor must not be a symlink')
    }
    if (i > 0 && !st.isDirectory()) {
      throw new Error('media directory ancestor is not a directory')
    }
  }
}

async function verifyExistingDirSafe(dir, opts = {}) {
  const dirLexical = resolve(String(dir || ''))
  const anchorLexical = chooseAnchorRoot(dirLexical, opts.trustedRoot)
  await checkSegmentsBeforeDir(anchorLexical, dirLexical)

  const [anchorReal, dirReal] = await Promise.all([realpath(anchorLexical), realpath(dirLexical)])
  if (!isSubpath(anchorReal, dirReal)) {
    throw new Error('media directory resolved outside trustedRoot')
  }
  const st = await lstat(dirReal)
  if (st.isSymbolicLink() || !st.isDirectory()) {
    throw new Error('media directory is not a safe directory')
  }
  if (opts.expectedIdentity && (st.dev !== opts.expectedIdentity.dev || st.ino !== opts.expectedIdentity.ino)) {
    throw new Error('media directory identity changed during write')
  }
  return { dirReal, dev: st.dev, ino: st.ino }
}

/**
 * Ensure the media directory exists segment-by-segment at 0o700 without traversing or landing
 * inside symlinks below `trustedRoot` (setting permissions via open dir FD `chmod`).
 *
 * @param {string} dir
 * @param {{ trustedRoot?: string }} [opts]
 * @returns {Promise<{ dirReal: string, dev: number | bigint, ino: number | bigint }>}
 */
export async function ensureSafeMediaDir(dir, opts = {}) {
  const dirLexical = resolve(String(dir || ''))
  const anchorLexical = chooseAnchorRoot(dirLexical, opts.trustedRoot)
  const segments = assertSafeRelativeSegments(anchorLexical, dirLexical)

  try {
    await lstat(anchorLexical)
  } catch (err) {
    if (err?.code === 'ENOENT') {
      await mkdir(anchorLexical, { recursive: true, mode: MEDIA_DIR_MODE })
    } else {
      throw err
    }
  }

  let current = anchorLexical
  for (const segment of segments) {
    current = join(current, segment)
    await ensureSegmentDirectory(current)
  }

  let dirHandle = null
  try {
    dirHandle = await open(dirLexical, DIR_OPEN_FLAGS)
    const fdStat = await dirHandle.stat()
    if (!fdStat.isDirectory()) {
      throw new Error('media directory is not a safe directory')
    }
    const [anchorReal, dirReal] = await Promise.all([realpath(anchorLexical), realpath(dirLexical)])
    if (!isSubpath(anchorReal, dirReal)) {
      throw new Error('media directory resolved outside trustedRoot')
    }
    const realStat = await lstat(dirReal)
    if (realStat.isSymbolicLink() || !realStat.isDirectory() || realStat.dev !== fdStat.dev || realStat.ino !== fdStat.ino) {
      throw new Error('media directory identity changed during setup')
    }
    if (typeof dirHandle.chmod === 'function') {
      await dirHandle.chmod(MEDIA_DIR_MODE)
    } else {
      await chmod(dirReal, MEDIA_DIR_MODE)
    }
    return { dirReal, dev: fdStat.dev, ino: fdStat.ino }
  } finally {
    if (dirHandle) {
      try {
        await dirHandle.close()
      } catch (closeErr) {
        console.warn('[omnimux-products] media dir handle close failed:', closeErr?.message || closeErr)
      }
    }
  }
}

/**
 * Write one buffer atomically while holding the verified directory handle,
 * capturing temp file ownership immediately after open, re-verifying directory
 * containment & identity before writing, before publishing, and after publishing
 * (refusing without deleting unowned targets on mismatch), and only cleaning up
 * verified owned `.tmp` files.
 *
 * @param {string} file
 * @param {Buffer} buffer
 * @param {{ open?: typeof open, chmod?: typeof chmod, rename?: Function, link?: typeof link, rm?: typeof rm, trustedRoot?: string, expectedDirIdentity?: { dev: number | bigint, ino: number | bigint } }} [deps]
 * @returns {Promise<{ path: string, dev: number | bigint, ino: number | bigint, dirPath: string, dirIdentity: { dev: number | bigint, ino: number | bigint }, trustedRoot?: string }>}
 */
export async function writeAtomicExclusive(file, buffer, deps = {}) {
  const openFile = deps.open ?? open
  const chmodFile = deps.chmod ?? chmod
  const rmFile = deps.rm ?? rm
  const linkFile = deps.link ?? link

  const parentDir = dirname(file)
  const verifiedDir = await verifyExistingDirSafe(parentDir, {
    trustedRoot: deps.trustedRoot,
    expectedIdentity: deps.expectedDirIdentity,
  })
  const canonicalTarget = join(verifiedDir.dirReal, basename(file))
  const tmp = `${canonicalTarget}.${process.pid}.${randomBytes(8).toString('hex')}.tmp`
  const flags = constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW

  let dirHandle = null
  let handle = null
  let closed = false
  let tmpStat = null

  async function safeRemoveOwnedTmp() {
    if (tmpStat === null) return
    try {
      await verifyExistingDirSafe(parentDir, {
        trustedRoot: deps.trustedRoot,
        expectedIdentity: verifiedDir,
      })
      if (!dirHandle) return
      const currentDirStat = await dirHandle.stat()
      if (!currentDirStat.isDirectory() || currentDirStat.dev !== verifiedDir.dev || currentDirStat.ino !== verifiedDir.ino) return
      const st = await lstat(tmp)
      if (st.isSymbolicLink() || !st.isFile() || st.dev !== tmpStat.dev || st.ino !== tmpStat.ino) return
      if (typeof deps.rm === 'function') {
        await rmFile(tmp, { force: true })
      } else {
        await unlink(tmp)
      }
    } catch (rmErr) {
      if (rmErr?.code !== 'ENOENT') {
        console.warn('[omnimux-products] media temp cleanup skipped or failed:', rmErr?.code || rmErr?.message || rmErr)
      }
    }
  }

  try {
    dirHandle = await open(verifiedDir.dirReal, DIR_OPEN_FLAGS)
    const openedDirStat = await dirHandle.stat()
    if (!openedDirStat.isDirectory() || openedDirStat.dev !== verifiedDir.dev || openedDirStat.ino !== verifiedDir.ino) {
      throw new Error('media directory identity changed during write')
    }

    handle = await openFile(tmp, flags, MEDIA_FILE_MODE)
    if (typeof handle?.stat !== 'function') {
      throw new Error('media temp file ownership could not be verified')
    }
    const openedStat = await handle.stat()
    if (!openedStat?.isFile?.() || openedStat.dev == null || openedStat.ino == null) {
      throw new Error('media temp file ownership could not be verified')
    }
    tmpStat = { dev: openedStat.dev, ino: openedStat.ino }

    await verifyExistingDirSafe(parentDir, {
      trustedRoot: deps.trustedRoot,
      expectedIdentity: verifiedDir,
    })
    const postOpenDirStat = await dirHandle.stat()
    if (!postOpenDirStat.isDirectory() || postOpenDirStat.dev !== verifiedDir.dev || postOpenDirStat.ino !== verifiedDir.ino) {
      throw new Error('media directory identity changed after opening temp file')
    }
    const preWriteTmpStat = await lstat(tmp)
    if (
      preWriteTmpStat.isSymbolicLink()
      || !preWriteTmpStat.isFile()
      || preWriteTmpStat.dev !== tmpStat.dev
      || preWriteTmpStat.ino !== tmpStat.ino
    ) {
      throw new Error('media temp file identity changed before write')
    }

    await handle.writeFile(buffer)
    await handle.sync()
    if (!deps.chmod && typeof handle.chmod === 'function') {
      await handle.chmod(MEDIA_FILE_MODE)
    }
    await handle.close()
    closed = true
    if (deps.chmod || typeof handle.chmod !== 'function') {
      await chmodFile(tmp, MEDIA_FILE_MODE)
    }

    await verifyExistingDirSafe(parentDir, {
      trustedRoot: deps.trustedRoot,
      expectedIdentity: verifiedDir,
    })
    const prePublishDirStat = await dirHandle.stat()
    if (!prePublishDirStat.isDirectory() || prePublishDirStat.dev !== verifiedDir.dev || prePublishDirStat.ino !== verifiedDir.ino) {
      throw new Error('media directory identity changed before publish')
    }
    const prePublishTmpStat = await lstat(tmp)
    if (
      prePublishTmpStat.isSymbolicLink()
      || !prePublishTmpStat.isFile()
      || prePublishTmpStat.dev !== tmpStat.dev
      || prePublishTmpStat.ino !== tmpStat.ino
    ) {
      throw new Error('media temp file identity changed before publish')
    }

    if (typeof deps.rename === 'function') {
      await deps.rename(tmp, canonicalTarget)
    } else {
      await linkFile(tmp, canonicalTarget)
      await safeRemoveOwnedTmp()
    }

    if (!deps.link && !deps.rename) {
      await verifyExistingDirSafe(parentDir, {
        trustedRoot: deps.trustedRoot,
        expectedIdentity: verifiedDir,
      })
      const postDirStat = await dirHandle.stat()
      if (!postDirStat.isDirectory() || postDirStat.dev !== verifiedDir.dev || postDirStat.ino !== verifiedDir.ino) {
        throw new Error('media directory identity changed during publish')
      }
      const finalStat = await lstat(canonicalTarget)
      if (finalStat.isSymbolicLink() || !finalStat.isFile() || finalStat.dev !== tmpStat.dev || finalStat.ino !== tmpStat.ino) {
        throw new Error('media file identity verification failed after publish')
      }
    }

    return {
      path: canonicalTarget,
      dev: tmpStat.dev,
      ino: tmpStat.ino,
      dirPath: parentDir,
      dirIdentity: { dev: verifiedDir.dev, ino: verifiedDir.ino },
      trustedRoot: deps.trustedRoot,
    }
  } catch (error) {
    if (handle && !closed) {
      try {
        await handle.close()
      } catch (closeErr) {
        console.warn('[omnimux-products] media temp close failed:', closeErr?.message || closeErr)
      }
    }
    await safeRemoveOwnedTmp()
    throw error
  } finally {
    if (dirHandle) {
      try {
        await dirHandle.close()
      } catch (dirCloseErr) {
        console.warn('[omnimux-products] media dir handle close failed:', dirCloseErr?.message || dirCloseErr)
      }
    }
  }
}

/**
 * Capture ownership metadata (`dev`, `ino`, verified parent directory identity)
 * for an already-written media file before recording it as a rollback target.
 *
 * @param {string} filePath
 * @param {{ dirPath?: string, expectedDirIdentity?: { dev: number | bigint, ino: number | bigint }, trustedRoot?: string }} [opts]
 * @returns {Promise<{ real_path: string, dev: number | bigint, ino: number | bigint, dirPath: string, dirIdentity: { dev: number | bigint, ino: number | bigint }, trustedRoot?: string } | null>}
 */
export async function captureOwnedMediaTarget(filePath, opts = {}) {
  try {
    const targetDir = opts.dirPath ?? dirname(filePath)
    const verified = await verifyExistingDirSafe(targetDir, {
      trustedRoot: opts.trustedRoot,
      expectedIdentity: opts.expectedDirIdentity,
    })
    const canonicalTarget = join(verified.dirReal, basename(filePath))
    const st = await lstat(canonicalTarget)
    if (st.isSymbolicLink() || !st.isFile() || st.dev == null || st.ino == null) {
      return null
    }
    return {
      real_path: canonicalTarget,
      dev: st.dev,
      ino: st.ino,
      dirPath: targetDir,
      dirIdentity: { dev: verified.dev, ino: verified.ino },
      trustedRoot: opts.trustedRoot,
    }
  } catch {
    return null
  }
}

/**
 * Remove a previously persisted media file only if both its verified parent
 * directory identity and target file inode still match the recorded ownership.
 * Node.js `node:fs` (and POSIX, which provides no inode-conditional `funlink`)
 * only exposes pathname `unlink`, so under `0o700` owner-only media directories,
 * verifying directory containment/FD identity first and checking `(dev, ino)`
 * immediately before `unlink(canonicalTarget)` is the tightest pure-Node boundary.
 *
 * @param {{ real_path?: string, dev?: number | bigint, ino?: number | bigint, dirPath?: string, dirIdentity?: { dev: number | bigint, ino: number | bigint }, trustedRoot?: string }} entry
 * @returns {Promise<boolean>}
 */
export async function removeOwnedMediaFile(entry) {
  if (!entry?.real_path || entry.dev == null || entry.ino == null || !entry.dirIdentity) {
    return false
  }
  const targetDir = entry.dirPath ?? dirname(entry.real_path)
  let dirHandle = null
  try {
    const verified = await verifyExistingDirSafe(targetDir, {
      trustedRoot: entry.trustedRoot,
      expectedIdentity: entry.dirIdentity,
    })
    const canonicalTarget = join(verified.dirReal, basename(entry.real_path))
    dirHandle = await open(verified.dirReal, DIR_OPEN_FLAGS)
    const dirStat = await dirHandle.stat()
    if (!dirStat.isDirectory() || dirStat.dev !== entry.dirIdentity.dev || dirStat.ino !== entry.dirIdentity.ino) {
      return false
    }
    await verifyExistingDirSafe(targetDir, {
      trustedRoot: entry.trustedRoot,
      expectedIdentity: entry.dirIdentity,
    })
    const recheckedDirStat = await dirHandle.stat()
    if (!recheckedDirStat.isDirectory() || recheckedDirStat.dev !== entry.dirIdentity.dev || recheckedDirStat.ino !== entry.dirIdentity.ino) {
      return false
    }
    const fileStat = await lstat(canonicalTarget)
    if (fileStat.isSymbolicLink() || !fileStat.isFile() || fileStat.dev !== entry.dev || fileStat.ino !== entry.ino) {
      return false
    }
    await unlink(canonicalTarget)
    return true
  } catch (err) {
    if (err?.code !== 'ENOENT') {
      console.warn('[omnimux-products] media rollback skipped or failed:', err?.code || err?.message || err)
    }
    return false
  } finally {
    if (dirHandle) {
      try {
        await dirHandle.close()
      } catch (closeErr) {
        console.warn('[omnimux-products] media rollback dir handle close failed:', closeErr?.message || closeErr)
      }
    }
  }
}

/**
 * Attempt candidate filenames, retrying only on `EEXIST` collisions.
 *
 * @template T
 * @param {() => { name: string, realPath: string, canonicalPath?: string }} makeCandidate
 * @param {(targetPath: string, candidate: { name: string, realPath: string, canonicalPath?: string }) => Promise<T>} writeFn
 * @param {number} [maxAttempts]
 * @returns {Promise<{ name: string, realPath: string, canonicalPath?: string, receipt: T }>}
 */
export async function writeWithUniqueName(makeCandidate, writeFn, maxAttempts = 16) {
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const candidate = makeCandidate()
    try {
      const receipt = await writeFn(candidate.canonicalPath ?? candidate.realPath, candidate)
      return { ...candidate, receipt }
    } catch (error) {
      if (error?.code === 'EEXIST' && attempt + 1 < maxAttempts) continue
      throw error
    }
  }
  throw new Error('exhausted unique filename attempts')
}
