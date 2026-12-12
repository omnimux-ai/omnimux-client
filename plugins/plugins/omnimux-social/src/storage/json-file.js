import { readFile } from 'node:fs/promises'
import { atomicWriteJson } from '../../lib/host-kit.js'

/**
 * @template T
 * @param {string} filePath
 * @param {T} fallback
 * @returns {Promise<T>}
 */
export async function readJsonFile(filePath, fallback) {
  try {
    const raw = await readFile(filePath, 'utf8')
    const parsed = JSON.parse(raw)
    return parsed ?? fallback
  } catch (err) {
    if (err && typeof err === 'object' && 'code' in err && err.code === 'ENOENT') {
      return fallback
    }
    throw err
  }
}

/**
 * Atomically persist JSON data with private owner-only file permissions (0o600).
 * @param {string} filePath
 * @param {unknown} data
 * @param {number} [mode]
 */
export async function writeJsonFileAtomic(filePath, data, mode = 0o600) {
  await atomicWriteJson(filePath, data, { mode, dirMode: 0o700, fsync: false })
}
