import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'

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
  await mkdir(dirname(filePath), { recursive: true, mode: 0o700 })
  const tmpPath = `${filePath}.tmp.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2, 8)}`
  try {
    await writeFile(tmpPath, `${JSON.stringify(data, null, 2)}\n`, { encoding: 'utf8', mode })
    await rename(tmpPath, filePath)
  } catch (err) {
    try {
      await rm(tmpPath, { force: true })
    } catch (rmErr) {
      if (!(rmErr && typeof rmErr === 'object' && 'code' in rmErr && rmErr.code === 'ENOENT')) {
        throw rmErr
      }
    }
    throw err
  }
}
