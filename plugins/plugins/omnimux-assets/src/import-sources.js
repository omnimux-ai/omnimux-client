import { constants } from 'node:fs'
import { lstat, open, readdir, realpath } from 'node:fs/promises'
import { basename, isAbsolute, join, parse, relative, resolve, sep } from 'node:path'
import { AssetsError } from './mappings.js'

const MAX_SELECTIONS = 256
const SELECTION_TTL = 15 * 60_000

function denied() {
  return new AssetsError('path-denied', 'select the original files or folders again')
}

// System aliases are outside the user's storage tree. No aliases below them are trusted.
export function storagePath(path) {
  const absolute = resolve(path)
  return process.platform === 'darwin' && /^\/(tmp|var)\//.test(absolute) ? '/private' + absolute : absolute
}

async function inspectSource(path, expected) {
  const physical = storagePath(path)
  const root = parse(physical).root
  let cursor = root
  let info
  try {
    for (const part of relative(root, physical).split(sep)) {
      cursor = join(cursor, part)
      info = await lstat(cursor)
      if (info.isSymbolicLink() || (cursor !== physical && !info.isDirectory())) throw denied()
    }
    if (physical === root || relative(physical, await realpath(path)) !== '') throw denied()
  } catch (error) {
    if (error?.code === 'ENOENT') throw new AssetsError('path-not-found', 'source file not found')
    throw denied()
  }
  if (expected && (info.dev !== expected.dev || info.ino !== expected.ino)) throw denied()
  if (!info.isDirectory() && !info.isFile()) throw denied()
  return info
}

/** The caller owns the handle and must use its descriptor for the entire copy. */
export async function openVerifiedSource(path, expected) {
  const info = await inspectSource(path, expected)
  if (!info.isFile()) throw denied()
  const file = await open(storagePath(path), constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
    .catch(() => { throw denied() })
  try {
    const current = await file.stat()
    if (!current.isFile() || info.dev !== current.dev || info.ino !== current.ino) throw denied()
    return file
  } catch (error) {
    await file.close()
    throw error
  }
}

function checkManualPath(path, allowProfile = false) {
  if (typeof path !== 'string' || !isAbsolute(path) || path !== path.trim() || /[\x00-\x1f]/.test(path)
    || path.split(/[\\/]/).includes('..') || /^[/\\]{2}/.test(path)) throw denied()
  const parts = resolve(path).replaceAll('\\', '/').toLowerCase().split('/')
  if (!allowProfile && (parts.includes('.dsh') || parts.includes('.config'))) throw denied()
  if (parts.some(part => /^(?:\.ssh|\.aws|\.gnupg|\.netrc|\.npmrc|\.pypirc|\.git|keychains|\.env(?:\..*)?|id_(?:rsa|ed25519|ecdsa|dsa)(?:\..*)?)$/.test(part)
    || /\.(?:pem|key|p12|pfx)$/.test(part))) throw denied()
  if (/^(?:\/(?:private\/)?(?:etc|dev|sys|proc|var\/run)|[a-z]:\/windows)(?:\/|$)/.test(parts.join('/'))) throw denied()
  return resolve(path)
}

// Snapshot the entire selection before writing. Copy only listed entries, never a fresh directory enumeration.
/**
 * @typedef {{ dev: number, ino: number, size: number, children?: Map<string, SourceTree> }} SourceTree
 * @returns {Promise<SourceTree>}
 */
async function inspectTree(path, expected, requireFile = false) {
  const info = await inspectSource(path, expected)
  const node = { dev: info.dev, ino: info.ino, size: info.size }
  if (info.isFile()) {
    if (info.nlink !== 1) throw denied()
    return node
  }
  if (requireFile) throw denied()
  const children = new Map()
  let size = 0
  const names = await readdir(storagePath(path)).catch(() => { throw denied() })
  for (const name of names) {
    if (name === '.DS_Store') continue
    const child = await inspectTree(checkManualPath(join(path, name)))
    children.set(name, child)
    size += child.size
  }
  return { ...node, children, size }
}

/** The web picker and the native shell attest selections independently of the submitted JSON. */
export function createImportSources({ getService, paths }) {
  const selected = new Set()

  function selectionFor(path, req) {
    if (!req) return
    for (const record of selected) {
      if (record.expires <= performance.now()) selected.delete(record)
      else if (record.path === path && record.owner === req.peer && record.scope === req.selectionScope) return record
    }
  }

  async function remember(files, req) {
    if (files.length > MAX_SELECTIONS) throw denied()
    for (const path of files) {
      const key = checkManualPath(path)
      const info = await lstat(key).catch(() => null)
      if (!info || (!info.isFile() && !info.isDirectory()) || !Number.isSafeInteger(info.ino) || !Number.isSafeInteger(info.dev)) continue
      selected.delete(selectionFor(key, req))
      selected.add({ path: key, dev: info.dev, ino: info.ino, owner: req.peer, scope: req.selectionScope, expires: performance.now() + SELECTION_TTL })
      if (selected.size > MAX_SELECTIONS) selected.delete(selected.values().next().value)
    }
  }

  async function prepare(files, req) {
    if (files == null) return []
    if (!Array.isArray(files) || files.length > MAX_SELECTIONS) throw new AssetsError('files-invalid', 'invalid file selection')
    const requested = new Map()
    for (const item of files) {
      const path = checkManualPath(typeof item === 'string' ? item : item?.real_path ?? item?.path, true)
      if (!requested.has(path)) requested.set(path, typeof item?.original_name === 'string' ? item.original_name : '')
    }
    if (!requested.size) return []
    const approved = new Map()
    const missing = []
    for (const path of requested.keys()) {
      const grant = selectionFor(path, req)
      if (grant) {
        approved.set(path, grant)
      } else {
        missing.push(path)
      }
    }
    const managed = new Set()
    if (missing.length) {
      const workflow = getService?.('workflowAssetSources')
      const originals = new Map(missing.map(path => [storagePath(path), path]))
      for (const row of await workflow?.resolve([...originals.keys()], req?.peer?.signal) ?? []) {
        const path = originals.get(row.path)
        if (!path) continue
        managed.add(path)
        approved.set(path, row)
      }
      const native = missing.filter(path => !managed.has(path))
      if (native.length) {
        for (const row of await req?.takeSelectedFiles?.(native) ?? []) approved.set(row.path, row)
      }
    }
    const results = []
    for (const [path, name] of requested) {
      const grant = approved.get(path)
      if (!grant || req?.peer?.signal?.aborted) throw denied()
      if (!managed.has(path) && paths?.trustedRoot) {
        const home = storagePath(paths.trustedRoot)
        const source = storagePath(path)
        if (source === home || source.startsWith(home + sep) || home.startsWith(source + sep)) throw denied()
      }
      checkManualPath(path, managed.has(path))
      const tree = await inspectTree(path, grant, managed.has(path) || req?.regularFilesOnly)
      results.push({ real_path: path, original_name: name || basename(path), tree })
    }
    // Reserve all web selections together, after validation and without yielding.
    for (const grant of approved.values()) {
      if (grant.expires && (!selected.has(grant) || grant.expires <= performance.now())) throw denied()
    }
    for (const grant of approved.values()) selected.delete(grant)
    return results
  }
  return { remember, prepare }
}
