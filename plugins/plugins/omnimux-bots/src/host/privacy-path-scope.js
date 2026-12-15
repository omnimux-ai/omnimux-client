import { constants } from 'node:fs'
import { access, readdir, realpath, stat } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { ownChatSessions, retiredTaskSessionIds } from '../vendor/threads.js'
import { dshHomeOf, expandHome, realBeyond, within } from './folders.js'
import { sanitizeFolderId } from './memory-store.js'

export const foldPath = p => (process.platform === 'linux' ? String(p ?? '') : String(p ?? '').toLowerCase())

export const DRIVE_PATH_RE = /^([a-zA-Z]):[\\/](.*)$/

export const MSYS_DRIVE_RE = /^\/([a-zA-Z])\/(.*)$/

export const MAX_CANDIDATE_BASES = 32

export const PROTECTED_BASENAMES = new Set([
  'coordination.sqlite', 'coordination.sqlite-wal', 'coordination.sqlite-shm',
  'chat-index.sqlite', 'chat-index.sqlite-wal', 'chat-index.sqlite-shm',
  'usage.sqlite', 'usage.sqlite-wal', 'usage.sqlite-shm',
  'host.lock', 'journal.jsonl', 'pending.json', 'mcp.json', 'telemetry.json',
])

export function normalizeSlashAndDrive(token) {
  const raw = String(token ?? '').trim().replace(/^file:\/\//i, '')
  if (!raw) return []
  const out = new Set([raw])
  const fwd = raw.replace(/\\/g, '/')
  out.add(fwd)
  const drive = DRIVE_PATH_RE.exec(fwd)
  if (drive) {
    out.add(`/${drive[1].toLowerCase()}/${drive[2]}`)
  } else {
    const msys = MSYS_DRIVE_RE.exec(fwd)
    if (msys) out.add(`${msys[1].toUpperCase()}:/${msys[2]}`)
  }
  return [...out]
}

export async function safeRealpath(targetPath, warn) {
  try {
    return await realpath(targetPath)
  } catch (err) {
    if (err?.code !== 'ENOENT' && err?.code !== 'ENOTDIR' && err?.code !== 'ELOOP') {
      warn?.('omnimux-bots: realpath failed in privacy guard', err)
    }
    return undefined
  }
}

export async function safeStatDir(targetPath, warn) {
  try {
    const st = await stat(targetPath)
    return st.isDirectory()
  } catch (err) {
    if (err?.code !== 'ENOENT' && err?.code !== 'ENOTDIR' && err?.code !== 'ELOOP') {
      warn?.('omnimux-bots: stat failed in privacy guard', err)
    }
    return false
  }
}

export async function safeAccessibleDir(targetPath, warn) {
  try {
    const st = await stat(targetPath)
    if (!st.isDirectory()) return false
    await access(targetPath, constants.X_OK)
    return true
  } catch (err) {
    if (
      err?.code !== 'ENOENT'
      && err?.code !== 'ENOTDIR'
      && err?.code !== 'ELOOP'
      && err?.code !== 'EACCES'
      && err?.code !== 'EPERM'
    ) {
      warn?.('omnimux-bots: stat/access failed in privacy guard', err)
    }
    return false
  }
}

export async function resolveKernelOrder(rawExpanded, base, warn) {
  const drive = DRIVE_PATH_RE.exec(rawExpanded)
  let cur
  let segs
  if (isAbsolute(rawExpanded) || drive) {
    const norm = rawExpanded.replace(/\\/g, '/')
    if (drive) {
      cur = `${drive[1]}:/`
      segs = drive[2].split('/').filter(Boolean)
    } else {
      cur = '/'
      segs = norm.split('/').filter(Boolean)
    }
  } else {
    cur = await realBeyond(base ?? '.')
    segs = rawExpanded.split(/[\\/]+/).filter(Boolean)
  }
  for (const seg of segs) {
    if (seg === '.' || seg === '') continue
    if (seg === '..') {
      const realCur = (await safeRealpath(cur, warn)) ?? (await realBeyond(cur))
      cur = dirname(realCur)
    } else {
      cur = join(cur, seg)
    }
  }
  return realBeyond(cur)
}

export function createPrivacyPathScope({
  getState,
  getDataRoots,
  dshHomeSvc,
  getCoordDb,
  warn,
} = {}) {
  function rootsList() {
    const provided = typeof getDataRoots === 'function' ? getDataRoots() : undefined
    if (Array.isArray(provided) && provided.length > 0) return provided.filter(Boolean)
    return [dshHomeSvc?.() ?? dshHomeOf(process.env.DSH_HOME)]
  }

  function isPrivate(botId) {
    if (!botId) return false
    return getState?.()?.bots?.[botId]?.private === true
  }

  function protectedBots() {
    const state = getState?.() ?? {}
    const active = Object.values(state.bots ?? {}).filter(b => b?.private === true)
    const archived = Array.isArray(state.privateArchives) ? state.privateArchives.filter(Boolean) : []
    return [...active, ...archived]
  }

  function hasOtherProtectedBots(self) {
    return protectedBots().some(entry => entry && (!self || entry.id !== self))
  }

  function sharedProtectedSpecs(self) {
    const allProtected = protectedBots()
    if (allProtected.length === 0) return undefined
    const otherProtected = allProtected.filter(entry => !self || entry.id !== self)
    if (otherProtected.length === 0 && !isPrivate(self)) return undefined
    const state = getState?.() ?? {}
    const archiveActive = (Array.isArray(state.privateArchives) && state.privateArchives.length > 0)
      || allProtected.some(entry => entry?.archiving === true)
    const owner = otherProtected[0] ?? { id: '__host__', name: 'Host Persistence' }
    const sqlitePrefixes = []
    const exactOrDirPaths = []
    const dshRoots = []
    for (const root of rootsList()) {
      const botsHome = join(root, 'omnimux', 'bots')
      dshRoots.push(root)
      sqlitePrefixes.push(
        join(botsHome, 'coordination.sqlite'),
        join(botsHome, 'chat-index.sqlite'),
        join(botsHome, 'usage.sqlite'),
      )
      exactOrDirPaths.push(
        join(botsHome, 'host.lock'),
        join(botsHome, 'task-reports'),
        join(botsHome, 'handoff-results'),
        join(botsHome, 'memory', 'journal.jsonl'),
        join(botsHome, 'memory', 'pending.json'),
        join(botsHome, 'memory', 'summaries'),
        join(botsHome, 'memory', 'snapshots'),
        join(root, 'mcp.json'),
        join(root, 'telemetry.json'),
        join(root, 'sessions'),
        join(root, 'workspaces'),
        join(root, 'storage'),
      )
      if (archiveActive || otherProtected.length > 0) {
        exactOrDirPaths.push(join(botsHome, 'memory', 'archive'))
      }
    }
    return { owner, sqlitePrefixes, exactOrDirPaths, dshRoots }
  }

  function regionsOf(entry) {
    if (!entry?.id) return []
    const dirs = [entry.workDir, entry.archivePath, ...(entry.extraDirs ?? [])].filter(
      v => typeof v === 'string' && v.trim() !== '',
    )
    const folderId = sanitizeFolderId(entry.id)
    for (const root of rootsList()) {
      const botsHome = join(root, 'omnimux', 'bots')
      dirs.push(
        join(botsHome, 'memory', 'bots', folderId),
        join(root, 'browser-profiles', entry.id),
        join(root, 'browser-downloads', entry.id),
        join(root, 'side', `${entry.id}.json`),
        join(root, 'btw', entry.id),
      )
    }
    return [...new Set(dirs)]
  }

  function sessionsOf(entry) {
    if (!entry?.id) return []
    const ids = new Set([entry.id])
    if (Array.isArray(entry.sessionIds)) {
      for (const sid of entry.sessionIds) {
        if (typeof sid === 'string' && sid) ids.add(sid)
      }
    }
    if (entry.sessionId) {
      for (const sid of ownChatSessions(entry)) ids.add(sid)
      for (const sid of retiredTaskSessionIds(entry)) ids.add(sid)
      const state = getState?.() ?? {}
      for (const room of Object.values(state.rooms ?? {})) {
        if (room?.sessions?.[entry.id]) ids.add(room.sessions[entry.id])
        for (const seg of room?.segments?.[entry.id] ?? []) {
          if (seg?.sessionId) ids.add(seg.sessionId)
        }
      }
      const coordDb = getCoordDb?.()
      if (coordDb && !coordDb.isClosed?.()) {
        for (const work of coordDb.listWorks?.({ botId: entry.id, limit: 1000 }) ?? []) {
          if (work?.sessionId) ids.add(work.sessionId)
        }
      }
    }
    return [...ids]
  }

  async function canonicalVariants(rawPath, { base, memo } = {}) {
    if (typeof rawPath !== 'string' || rawPath.trim() === '') return []
    const trimmed = rawPath.trim()
    const forms = trimmed.includes('\\')
      ? [...new Set([trimmed, trimmed.replace(/\\/g, '/')])]
      : [trimmed]
    const out = new Set()
    for (const form of forms) {
      const expanded = expandHome(form)
      const hasDotDot = expanded === '..' || /(?:^|[\\/])\.\.(?:$|[\\/])/.test(expanded)
      const resolved = base ? resolve(base, expanded) : resolve(expanded)
      const key = hasDotDot
        ? `kernel:${foldPath(base ?? '')}:${foldPath(expanded)}`
        : foldPath(resolved)
      let variants
      if (memo?.has(key)) {
        variants = await memo.get(key)
      } else {
        const compute = (async () => {
          const canonical = await realBeyond(resolved)
          const list = [resolved, canonical]
          if (hasDotDot) {
            list.push(await resolveKernelOrder(expanded, base, warn))
          }
          return [...new Set(list)]
        })()
        if (memo) {
          memo.set(key, compute)
          compute.then(undefined, () => {
            memo.delete(key)
          })
        }
        variants = await compute
      }
      for (const v of variants) out.add(v)
    }
    return [...out]
  }

  async function ownerOfPath(targetPath, { self, search = false, base, memo } = {}) {
    const candidates = await canonicalVariants(targetPath, { base, memo })
    if (candidates.length === 0) return undefined

    for (const entry of protectedBots()) {
      if (!entry || (self && entry.id === self)) continue
      for (const region of regionsOf(entry)) {
        const regionVariants = await canonicalVariants(region, { memo })
        for (const candidate of candidates) {
          for (const rv of regionVariants) {
            if (within(candidate, rv) || (search && within(rv, candidate))) {
              return { owner: entry, kind: 'region', matched: region }
            }
          }
        }
      }
      for (const sid of sessionsOf(entry)) {
        if (!sid || sid === entry.id) continue
        const needle = foldPath(sid)
        for (const candidate of candidates) {
          const folded = foldPath(candidate)
          if (folded.includes(needle)) {
            return { owner: entry, kind: 'session', matched: sid }
          }
        }
      }
    }

    const shared = sharedProtectedSpecs(self)
    if (shared) {
      for (const dbPrefix of shared.sqlitePrefixes) {
        const dbVariants = await canonicalVariants(dbPrefix, { memo })
        const foldedPrefixes = dbVariants.map(foldPath)
        for (const candidate of candidates) {
          const fc = foldPath(candidate)
          for (let idx = 0; idx < dbVariants.length; idx += 1) {
            const dv = dbVariants[idx]
            if (fc.startsWith(foldedPrefixes[idx]) || within(candidate, dv) || (search && within(dv, candidate))) {
              return { owner: shared.owner, kind: 'shared', matched: dbPrefix }
            }
          }
        }
      }
      for (const item of shared.exactOrDirPaths) {
        const itemVariants = await canonicalVariants(item, { memo })
        for (const candidate of candidates) {
          for (const iv of itemVariants) {
            if (within(candidate, iv) || (search && within(iv, candidate))) {
              return { owner: shared.owner, kind: 'shared', matched: item }
            }
          }
        }
      }
      for (const root of shared.dshRoots) {
        const rootVariants = await canonicalVariants(root, { memo })
        for (const candidate of candidates) {
          for (const rv of rootVariants) {
            if (within(candidate, rv)) {
              const rel = foldPath(relative(rv, candidate)).replace(/\\/g, '/')
              if (rel.startsWith('api-')) {
                return { owner: shared.owner, kind: 'shared', matched: join(root, 'api-*') }
              }
            }
          }
        }
      }
    }
    return undefined
  }

  async function symlinkMapInBase(dir, memo) {
    if (!dir) return new Map()
    const key = `symlinks:${foldPath(dir)}`
    if (memo?.has(key)) return memo.get(key)
    const promise = (async () => {
      const names = new Map()
      try {
        const entries = await readdir(dir, { withFileTypes: true })
        for (const entry of entries) {
          if (entry.isSymbolicLink()) names.set(foldPath(entry.name), entry.name)
        }
      } catch (err) {
        if (err?.code !== 'ENOENT' && err?.code !== 'ENOTDIR') {
          warn?.('omnimux-bots: readdir failed in symlink check', err)
        }
      }
      return names
    })()
    if (memo) {
      memo.set(key, promise)
      promise.catch(() => memo.delete(key))
    }
    return promise
  }

  async function symlinksInBase(dir, memo) {
    const map = await symlinkMapInBase(dir, memo)
    return new Set(map.keys())
  }

  async function symlinkNamesInBase(dir, memo) {
    const map = await symlinkMapInBase(dir, memo)
    return [...map.values()]
  }

  async function collectNestedSymlinks(rootDir, { maxDepth = 16, maxDirs = 4096, memo } = {}) {
    if (!rootDir) return []
    const key = `nestedSymlinks:${foldPath(rootDir)}:${maxDepth}:${maxDirs}`
    if (memo?.has(key)) return memo.get(key)
    const promise = (async () => {
      const symlinks = []
      const rootReal = await realBeyond(rootDir)
      const queue = [{ dir: rootDir, depth: 0 }]
      const visitedRealDirs = new Set([foldPath(rootReal)])
      let dirsVisited = 0
      while (queue.length > 0 && dirsVisited < maxDirs) {
        const { dir, depth } = queue.shift()
        dirsVisited += 1
        let entries
        try {
          entries = await readdir(dir, { withFileTypes: true })
        } catch (err) {
          if (err?.code !== 'ENOENT' && err?.code !== 'ENOTDIR') {
            warn?.('omnimux-bots: readdir failed in nested symlink check', err)
          }
          continue
        }
        for (const entry of entries) {
          const fullPath = join(dir, entry.name)
          if (entry.isSymbolicLink()) {
            symlinks.push({
              name: entry.name,
              foldedName: foldPath(entry.name),
              fullPath,
              relPath: relative(rootDir, fullPath).replace(/\\/g, '/'),
            })
            if (depth + 1 < maxDepth && await safeStatDir(fullPath, warn)) {
              const canonDir = await realBeyond(fullPath)
              const foldedCanon = foldPath(canonDir)
              if (!visitedRealDirs.has(foldedCanon)) {
                visitedRealDirs.add(foldedCanon)
                queue.push({ dir: fullPath, depth: depth + 1 })
              }
            }
          } else if (entry.isDirectory() && depth + 1 < maxDepth) {
            const canonDir = await realBeyond(fullPath)
            const foldedCanon = foldPath(canonDir)
            if (!visitedRealDirs.has(foldedCanon)) {
              visitedRealDirs.add(foldedCanon)
              queue.push({ dir: fullPath, depth: depth + 1 })
            }
          }
        }
      }
      return symlinks
    })()
    if (memo) {
      memo.set(key, promise)
      promise.then(undefined, () => {
        memo.delete(key)
      })
    }
    return promise
  }

  async function privateClash(targetPath, { excludeBotId, base, memo } = {}) {
    return ownerOfPath(targetPath, { self: excludeBotId, search: true, base, memo })
  }

  return {
    rootsList,
    isPrivate,
    protectedBots,
    hasOtherProtectedBots,
    sharedProtectedSpecs,
    regionsOf,
    sessionsOf,
    canonicalVariants,
    ownerOfPath,
    symlinkMapInBase,
    symlinksInBase,
    symlinkNamesInBase,
    collectNestedSymlinks,
    privateClash,
  }
}
