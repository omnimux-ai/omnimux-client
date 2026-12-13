import { atomicWriteFileSync as hostKitAtomicWriteFileSync } from '../../lib/host-kit.js'

/**
 * Atomically writes content to a file.
 * Creates parent directory with mode 0700.
 * Writes to a temporary file in the same directory, fsyncs, chmods to 0600, then renames to target.
 *
 * @param {string} filePath - Absolute or resolved path to target file
 * @param {string | Buffer} content - Text or binary content
 * @param {{ mode?: number, dirMode?: number }} [opts]
 */
export function atomicWriteFileSync(filePath, content, opts = {}) {
  hostKitAtomicWriteFileSync(filePath, content, {
    ...opts,
    dirMode: opts.dirMode ?? 0o700,
    mode: opts.mode ?? 0o600,
    fsync: true,
  })
}
