/**
 * Persist captured first screens into the products media directory.
 *
 * Screenshots stay in memory until the draft has passed `isUsableImport`, so a
 * rejected import leaves zero orphan files behind. Once writing starts, each
 * frame follows the same discipline as `library.js`'s own writes: `.tmp` →
 * `fsync` → `rename`, with the directory at `0o700` and the files at `0o600`
 * set explicitly rather than left to the process umask.
 *
 * Any failure rolls back what this call already wrote and answers an empty
 * list — a disk problem degrades the screenshot chain, it never fails the
 * import (spec §2.2, §7).
 */
import { join } from 'node:path'
import { newRecordId } from './library.js'
import { captureOwnedMediaTarget, ensureSafeMediaDir, removeOwnedMediaFile, writeAtomicExclusive, writeWithUniqueName } from './media-fs.js'
import { mediaDirOf } from './paths.js'
import {
  buildScreenshotName,
} from './screenshot-contract.js'

/**
 * @typedef {{ id: string, real_path: string, original_name: string }} MediaEntry
 */

/**
 * @param {{
 *   outcomes?: ReadonlyArray<object>,
 *   mediaDir?: string,
 *   paths?: { mediaDir?: string, libraryFile?: string },
 *   url?: string,
 *   host?: string,
 *   signal?: AbortSignal,
 *   deps?: {
 *     write?: (file: string, buffer: Buffer) => Promise<void>,
 *     open?: typeof open,
 *     chmod?: typeof chmod,
 *     rename?: typeof rename,
 *     rm?: typeof rm,
 *   },
 * }} [args]
 * @returns {Promise<MediaEntry[]>} the persisted rows, in capture order; `[]` on any failure
 */
export async function persistSiteScreenshots(args = {}) {
  if (args.signal?.aborted) return []
  const outcomes = (Array.isArray(args.outcomes) ? args.outcomes : [])
    // A zero-byte frame is not a screenshot; writing one would only mislead.
    .filter((row) => row?.ok === true && Number(row?.buffer?.length ?? 0) > 0)
  if (outcomes.length === 0) return []

  const dir = args.mediaDir ?? mediaDirOf(args.paths)
  if (!dir) return []

  const host = args.host ?? hostOf(args.url)
  const trustedRoot = args.trustedRoot ?? args.paths?.trustedRoot
  const hasCustomWrite = typeof args.deps?.write === 'function'
  /** @type {MediaEntry[]} */
  const entries = []
  /** @type {Array<{ real_path: string }>} */
  const cleanupTargets = []

  try {
    const verifiedDir = await ensureSafeMediaDir(dir, { trustedRoot })
    const write = hasCustomWrite
      ? args.deps.write
      : (file, buffer) => writeAtomic(file, buffer, {
          ...args.deps,
          trustedRoot,
          expectedDirIdentity: { dev: verifiedDir.dev, ino: verifiedDir.ino },
        })
    for (const outcome of outcomes) {
      if (args.signal?.aborted) {
        await rollback(cleanupTargets)
        return []
      }
      const { name, realPath, receipt } = await writeWithUniqueName(
        () => {
          const candidateName = buildScreenshotName(host, outcome.kind)
          return {
            name: candidateName,
            realPath: join(dir, candidateName),
            canonicalPath: join(verifiedDir.dirReal, candidateName),
          }
        },
        async (_candidateTarget, candidate) => {
          if (args.signal?.aborted) {
            const abortErr = new Error('aborted')
            abortErr.name = 'AbortError'
            throw abortErr
          }
          return write(candidate.realPath, outcome.buffer)
        },
      )
      const ownedTarget = !hasCustomWrite && receipt?.dev != null && receipt?.ino != null
        ? {
            real_path: receipt.path,
            dev: receipt.dev,
            ino: receipt.ino,
            dirPath: receipt.dirPath ?? dir,
            dirIdentity: receipt.dirIdentity,
            trustedRoot,
          }
        : await captureOwnedMediaTarget(realPath, {
            dirPath: dir,
            expectedDirIdentity: { dev: verifiedDir.dev, ino: verifiedDir.ino },
            trustedRoot,
          })
      if (ownedTarget) cleanupTargets.push(ownedTarget)
      if (args.signal?.aborted) {
        await rollback(cleanupTargets)
        return []
      }
      entries.push({ id: newRecordId('med'), real_path: realPath, original_name: name })
    }
    return entries
  } catch (error) {
    console.warn('[omnimux-products] screenshot persistence aborted or failed:', error?.message || error)
    await rollback(cleanupTargets)
    return []
  }
}

/**
 * Best-effort removal of owned files this call already wrote.
 *
 * @param {ReadonlyArray<{ real_path?: string, dev?: number | bigint, ino?: number | bigint, dirPath?: string, dirIdentity?: { dev: number | bigint, ino: number | bigint }, trustedRoot?: string }>} entries
 * @returns {Promise<void>}
 */
export async function rollback(entries) {
  for (const entry of Array.isArray(entries) ? entries : []) {
    await removeOwnedMediaFile(entry)
  }
}

/**
 * Write one buffer atomically: temp file, fsync, close, explicit mode, rename.
 *
 * @param {string} file
 * @param {Buffer} buffer
 * @param {{ open?: typeof open, chmod?: typeof chmod, rename?: typeof rename, rm?: typeof rm }} [deps]
 * @returns {Promise<void>}
 */
export async function writeAtomic(file, buffer, deps = {}) {
  return writeAtomicExclusive(file, buffer, deps)
}

/**
 * @param {unknown} url
 * @returns {string}
 */
function hostOf(url) {
  try {
    return new URL(String(url ?? '')).hostname
  } catch {
    return 'site'
  }
}
