/**
 * Cross-platform atomic file & JSON writers with same-directory staging,
 * optional fsync + POSIX mode hardening, and bounded Windows EBUSY/EPERM retry.
 */
import { randomUUID } from 'node:crypto'
import {
  chmodSync,
  closeSync,
  fsyncSync,
  mkdirSync,
  openSync,
  renameSync,
  rmSync,
  writeSync,
} from 'node:fs'
import {
  chmod,
  mkdir,
  open as openPromise,
  rename as renamePromise,
  rm,
} from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'

const RETRYABLE_RENAME_CODES = new Set(['EBUSY', 'EPERM', 'EACCES'])
const DEFAULT_RETRIES = 5
const DEFAULT_RETRY_DELAY_MS = 15

function sleepSync(ms) {
  if (!(ms > 0)) return
  const buf = new Int32Array(new SharedArrayBuffer(4))
  Atomics.wait(buf, 0, 0, ms)
}

function sleepAsync(ms) {
  if (!(ms > 0)) return Promise.resolve()
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function makeTempPath(filePath) {
  const dir = dirname(filePath)
  const base = basename(filePath)
  return join(dir, `.${base}.${process.pid}-${randomUUID().slice(0, 8)}.tmp`)
}

function renameWithRetrySync(fn, tmpPath, filePath, retries, retryDelayMs) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      fn(tmpPath, filePath)
      return
    } catch (error) {
      if (!RETRYABLE_RENAME_CODES.has(error?.code) || attempt >= retries) throw error
      sleepSync(retryDelayMs * (attempt + 1))
    }
  }
}

async function renameWithRetryAsync(tmpPath, filePath, retries, retryDelayMs) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      await renamePromise(tmpPath, filePath)
      return
    } catch (error) {
      if (!RETRYABLE_RENAME_CODES.has(error?.code) || attempt >= retries) throw error
      await sleepAsync(retryDelayMs * (attempt + 1))
    }
  }
}

function cleanupTempSync(fsApi, tmpPath) {
  try {
    if (typeof fsApi.rmSync === 'function') fsApi.rmSync(tmpPath, { force: true })
    else if (typeof fsApi.unlinkSync === 'function') fsApi.unlinkSync(tmpPath)
  } catch {
    // best-effort temp cleanup
  }
}

/**
 * Atomically write text or binary content to `filePath` synchronously.
 * @param {string} filePath
 * @param {string | Buffer | Uint8Array} content
 * @param {{
 *   mode?: number,
 *   dirMode?: number,
 *   fsync?: boolean,
 *   retries?: number,
 *   retryDelayMs?: number,
 *   fs?: { mkdirSync: Function, writeFileSync: Function, renameSync: Function, rmSync?: Function, unlinkSync?: Function, chmodSync?: Function },
 * }} [opts]
 */
export function atomicWriteFileSync(filePath, content, opts = {}) {
  const dir = dirname(filePath)
  const dirMode = opts.dirMode
  const mode = opts.mode
  const retries = typeof opts.retries === 'number' && opts.retries >= 0 ? opts.retries : DEFAULT_RETRIES
  const retryDelayMs = typeof opts.retryDelayMs === 'number' && opts.retryDelayMs >= 0 ? opts.retryDelayMs : DEFAULT_RETRY_DELAY_MS
  const tmpPath = makeTempPath(filePath)

  if (opts.fs) {
    const customFs = opts.fs
    customFs.mkdirSync(dir, dirMode !== undefined ? { recursive: true, mode: dirMode } : { recursive: true })
    try {
      customFs.writeFileSync(tmpPath, content, mode !== undefined ? { mode } : undefined)
      if (mode !== undefined && typeof customFs.chmodSync === 'function') {
        try { customFs.chmodSync(tmpPath, mode) } catch { /* win32 / mock safe */ }
      }
      renameWithRetrySync(customFs.renameSync.bind(customFs), tmpPath, filePath, retries, retryDelayMs)
    } catch (error) {
      cleanupTempSync(customFs, tmpPath)
      throw error
    }
    return
  }

  mkdirSync(dir, dirMode !== undefined ? { recursive: true, mode: dirMode } : { recursive: true })
  try {
    const fd = openSync(tmpPath, 'w', mode ?? 0o666)
    try {
      const buffer = Buffer.isBuffer(content) || content instanceof Uint8Array
        ? content
        : Buffer.from(String(content), 'utf8')
      let offset = 0
      while (offset < buffer.length) {
        offset += writeSync(fd, buffer, offset, buffer.length - offset)
      }
      if (opts.fsync !== false) fsyncSync(fd)
    } finally {
      closeSync(fd)
    }
    if (mode !== undefined) {
      try { chmodSync(tmpPath, mode) } catch { /* ignore unsupported win32 chmod bits */ }
    }
    renameWithRetrySync(renameSync, tmpPath, filePath, retries, retryDelayMs)
  } catch (error) {
    try { rmSync(tmpPath, { force: true }) } catch { /* best-effort cleanup */ }
    throw error
  }
}

/**
 * Atomically serialize `value` as formatted JSON and write synchronously.
 * @param {string} filePath
 * @param {unknown} value
 * @param {{ spaces?: number, trailingNewline?: boolean, mode?: number, dirMode?: number, fsync?: boolean, retries?: number, retryDelayMs?: number, fs?: any }} [opts]
 */
export function atomicWriteJsonSync(filePath, value, opts = {}) {
  const spaces = opts.spaces === undefined ? 2 : opts.spaces
  const suffix = opts.trailingNewline === false ? '' : '\n'
  const text = `${JSON.stringify(value, null, spaces)}${suffix}`
  atomicWriteFileSync(filePath, text, opts)
}

/**
 * Atomically write text or binary content to `filePath` asynchronously.
 * @param {string} filePath
 * @param {string | Buffer | Uint8Array} content
 * @param {{ mode?: number, dirMode?: number, fsync?: boolean, retries?: number, retryDelayMs?: number }} [opts]
 */
export async function atomicWriteFile(filePath, content, opts = {}) {
  const dir = dirname(filePath)
  const dirMode = opts.dirMode
  const mode = opts.mode
  const retries = typeof opts.retries === 'number' && opts.retries >= 0 ? opts.retries : DEFAULT_RETRIES
  const retryDelayMs = typeof opts.retryDelayMs === 'number' && opts.retryDelayMs >= 0 ? opts.retryDelayMs : DEFAULT_RETRY_DELAY_MS
  const tmpPath = makeTempPath(filePath)

  await mkdir(dir, dirMode !== undefined ? { recursive: true, mode: dirMode } : { recursive: true })
  try {
    const handle = await openPromise(tmpPath, 'w', mode ?? 0o666)
    try {
      const buffer = Buffer.isBuffer(content) || content instanceof Uint8Array
        ? content
        : Buffer.from(String(content), 'utf8')
      await handle.writeFile(buffer)
      if (opts.fsync !== false) await handle.sync()
    } finally {
      await handle.close()
    }
    if (mode !== undefined) {
      try { await chmod(tmpPath, mode) } catch { /* ignore unsupported win32 chmod bits */ }
    }
    await renameWithRetryAsync(tmpPath, filePath, retries, retryDelayMs)
  } catch (error) {
    try { await rm(tmpPath, { force: true }) } catch { /* best-effort cleanup */ }
    throw error
  }
}

/**
 * Atomically serialize `value` as formatted JSON and write asynchronously.
 * @param {string} filePath
 * @param {unknown} value
 * @param {{ spaces?: number, trailingNewline?: boolean, mode?: number, dirMode?: number, fsync?: boolean, retries?: number, retryDelayMs?: number }} [opts]
 */
export async function atomicWriteJson(filePath, value, opts = {}) {
  const spaces = opts.spaces === undefined ? 2 : opts.spaces
  const suffix = opts.trailingNewline === false ? '' : '\n'
  const text = `${JSON.stringify(value, null, spaces)}${suffix}`
  await atomicWriteFile(filePath, text, opts)
}
