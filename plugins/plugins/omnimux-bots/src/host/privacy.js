import { constants } from 'node:fs'
import { access, readdir, realpath, stat } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { ownChatSessions, retiredTaskSessionIds } from '../vendor/threads.js'
import { checkDirectoryOverlap, dshHomeOf, expandHome, realBeyond, within } from './folders.js'
import { sanitizeFolderId } from './memory-store.js'
import { BotError } from './state.js'
import {
  SHELL_ASSIGN_RE,
  SHELL_VAR_NAME_RE,
  assertSafeShellInputText,
  expandParamString,
  extractAttachedOptionPathTails,
  extractCommandSubstitutionScripts,
  hasDirectHostModuleAccess,
  unexpandedBracesToRegex,
} from './privacy-shell-expand.js'
import {
  applySegmentAssignmentsToVars,
  expandCellBraces,
  expandShellTilde,
  isAssignPartUnquotedTilde,
  isFormUnquotedTilde,
  splitPosixCellsWithIfs,
} from './privacy-shell-vars.js'
import { SAFE_CORE_COMMANDS, extractDiffOperandTokens } from './privacy-shell-specs.js'
import {
  extractCdActionFromSegment,
  extractSubshellScriptsFromSegment,
  getSegmentAttachedPathArgSpecs,
  isCdCommandName,
  skipCommandPrefixes,
} from './privacy-shell-gate.js'
import { parseShellSegments } from './privacy-shell-parser.js'

export {
  assertSafeShellInputText,
  expandBraceAlternations,
  expandBraceAlternationsWithMeta,
  expandParamString,
  extractAttachedOptionPathTails,
  extractCommandSubstitutionScripts,
  findInteractiveHistexpandReason,
  hasDirectHostModuleAccess,
  normalizeCodeExpressions,
  parseSequenceBody,
} from './privacy-shell-expand.js'

export {
  applySegmentAssignmentsToVars,
  expandShellTilde,
  isAssignPartUnquotedTilde,
  isFormUnquotedTilde,
  splitPosixCellsWithIfs,
} from './privacy-shell-vars.js'

export {
  extractCdActionFromSegment,
  extractCdTargetFromSegment,
  extractSubshellScriptsFromSegment,
  getSegmentAttachedArgShortFlags,
  getSegmentAttachedPathArgSpecs,
  isCdCommandName,
} from './privacy-shell-gate.js'

export { parseShellSegments } from './privacy-shell-parser.js'

const foldPath = p => (process.platform === 'linux' ? String(p ?? '') : String(p ?? '').toLowerCase())

const DRIVE_PATH_RE = /^([a-zA-Z]):[\\/](.*)$/

const MSYS_DRIVE_RE = /^\/([a-zA-Z])\/(.*)$/

const MAX_CANDIDATE_BASES = 32

const PROTECTED_BASENAMES = new Set([
  'coordination.sqlite', 'coordination.sqlite-wal', 'coordination.sqlite-shm',
  'chat-index.sqlite', 'chat-index.sqlite-wal', 'chat-index.sqlite-shm',
  'usage.sqlite', 'usage.sqlite-wal', 'usage.sqlite-shm',
  'host.lock', 'journal.jsonl', 'pending.json', 'mcp.json', 'telemetry.json',
])

function normalizeSlashAndDrive(token) {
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

function sessionRefOf(execOrAgent) {
  const agent = execOrAgent?.agent ?? execOrAgent
  return agent?.id ?? agent?.session?.id
}

function safeResolvePreset(presets, name, warn) {
  if (!name || typeof presets?.resolve !== 'function') return undefined
  try {
    return presets.resolve(name)
  } catch (err) {
    warn?.(`omnimux-bots: could not resolve permission preset "${name}"`, err)
    return undefined
  }
}

async function safeRealpath(targetPath, warn) {
  try {
    return await realpath(targetPath)
  } catch (err) {
    if (err?.code !== 'ENOENT' && err?.code !== 'ENOTDIR' && err?.code !== 'ELOOP') {
      warn?.('omnimux-bots: realpath failed in privacy guard', err)
    }
    return undefined
  }
}

async function safeStatDir(targetPath, warn) {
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

async function resolveKernelOrder(rawExpanded, base, warn) {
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

export function createPrivacyService(ctx, {
  getState,
  updateState,
  ownerOf,
  isMain,
  getTeamDir,
  getDataRoots,
  resolveWorkspacePath,
  getCoordDb,
  getWorkForSession,
  warn = (msg, err) => ctx.logger?.warn?.(msg, err),
} = {}) {
  let crossBoundaryGuard = null
  let closed = false
  const approvedOutboundExecs = new WeakSet()
  const scopedPolicySnapshots = new Map()

  const approvalSvc = () => ctx.get?.('approval')
  const presetsSvc = () => ctx.get?.('permissionPresets')
  const sandboxSvc = () => ctx.get?.('sandboxPolicy')
  const dshHomeSvc = () => ctx.get?.('dshHome')

  function rootsList() {
    const provided = typeof getDataRoots === 'function' ? getDataRoots() : undefined
    if (Array.isArray(provided) && provided.length > 0) return provided.filter(Boolean)
    return [dshHomeSvc() ?? dshHomeOf(process.env.DSH_HOME)]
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

  async function ownerInText(text, {
    self,
    base,
    extraBases,
    prevBases: initialPrevBases,
    memo,
    dialect = 'posix',
    depth = 0,
    strictShell = false,
    checkGlobPattern,
    initialVars,
    initialNesting,
    initialDirStack,
  } = {}) {
    if (typeof text !== 'string' || text.trim() === '' || depth > 4) return undefined
    const list = protectedBots()
    if (list.length === 0) return undefined

    const foldedText = foldPath(text)
    for (const entry of list) {
      if (!entry || (self && entry.id === self)) continue
      for (const sid of sessionsOf(entry)) {
        if (!sid || sid === entry.id) continue
        if (foldedText.includes(foldPath(sid))) {
          return { owner: entry, kind: 'session', matched: sid }
        }
      }
    }

    const strict = Boolean(strictShell) && hasOtherProtectedBots(self)
    if (strict) {
      assertSafeShellInputText(text, { interactivePty: false })
    }
    const roots = rootsList()
    const homeVal = homedir()
    const dshVal = roots[0] ?? dshHomeOf(process.env.DSH_HOME)
    const segments = parseShellSegments(text, {
      dialect,
      env: {
        HOME: homeVal,
        DSH_HOME: dshVal,
        PWD: base ?? '',
        ...(Array.isArray(initialPrevBases) && initialPrevBases[0] ? { OLDPWD: initialPrevBases[0] } : {}),
        TMPDIR: tmpdir(),
      },
      strictShell: strict,
      initialVars,
      initialNesting,
    })
    if (strict && segments.unresolvableReason) {
      throw new BotError('forbidden', segments.unresolvableReason)
    }

    const protectedEntries = list.filter(entry => entry && (!self || entry.id !== self))
    const driveRegions = protectedEntries.flatMap(entry =>
      regionsOf(entry).flatMap(r => normalizeSlashAndDrive(r).map(v => ({ entry, region: r, norm: foldPath(v) }))),
    )

    const matchProtectedCandidate = async (variant, checkBase, symSet, baseHasProtectedChild, forceCheck = false) => {
      const lower = variant.toLowerCase()
      const firstSeg = foldPath(variant.split(/[\\/]/)[0] ?? '')
      const looksLikePath = forceCheck
        || variant.includes('/') || variant.includes('\\')
        || variant.startsWith('~') || variant.startsWith('.')
        || DRIVE_PATH_RE.test(variant)
        || PROTECTED_BASENAMES.has(lower)
        || symSet.has(foldPath(variant))
        || (firstSeg !== '' && symSet.has(firstSeg))
      if (!looksLikePath && !baseHasProtectedChild) return undefined

      for (const dr of driveRegions) {
        const fn = foldPath(variant)
        if (fn === dr.norm || fn.startsWith(`${dr.norm.replace(/\/+$/, '')}/`)) {
          return { owner: dr.entry, kind: 'region', matched: dr.region }
        }
      }
      return ownerOfPath(variant, { self, search: true, base: checkBase, memo })
    }

    const baseInfoCache = new Map()
    const getBaseInfo = async (checkBase) => {
      const key = checkBase ? foldPath(checkBase) : '__none__'
      if (baseInfoCache.has(key)) return baseInfoCache.get(key)
      const baseResolved = checkBase ? await realBeyond(checkBase) : undefined
      const symMap = checkBase ? await symlinkMapInBase(checkBase, memo) : new Map()
      const symSet = new Set(symMap.keys())
      const symNames = [...symMap.values()]
      const protectedFirstSegs = new Set()
      let baseHasProtectedChild = false
      if (baseResolved) {
        for (const entry of protectedEntries) {
          for (const r of regionsOf(entry)) {
            const rCanon = await realBeyond(r)
            for (const reg of rCanon && rCanon !== r ? [r, rCanon] : [r]) {
              if (within(reg, baseResolved)) {
                baseHasProtectedChild = true
                const relSeg = relative(baseResolved, reg).split(/[\\/]+/).filter(Boolean)[0]
                if (relSeg) protectedFirstSegs.add(foldPath(relSeg))
              }
            }
          }
        }
      }
      const info = { symSet, symNames, baseHasProtectedChild, protectedFirstSegs }
      baseInfoCache.set(key, info)
      return info
    }

    const dedupeBases = (listItems, { strictCap = false } = {}) => {
      const seen = new Set()
      const out = []
      for (const item of listItems) {
        if (!item) continue
        const key = foldPath(item)
        if (!seen.has(key)) {
          if (out.length >= MAX_CANDIDATE_BASES) {
            if (strict && strictCap) {
              throw new BotError('forbidden', 'Too many directory changes near protected scope.')
            }
            break
          }
          seen.add(key)
          out.push(item)
        }
      }
      return out
    }

    let curBases = dedupeBases([...(Array.isArray(extraBases) ? extraBases : []), base])
    let prevBases = Array.isArray(initialPrevBases) && initialPrevBases.length > 0
      ? dedupeBases(initialPrevBases)
      : []
    let oldPwdMayBeUnset = !Array.isArray(initialPrevBases) || initialPrevBases.length === 0
    let pwdTracked = curBases.length > 1
    let hasCustomDynVars = initialVars instanceof Map && initialVars.size > 0
    let dirStack = Array.isArray(initialDirStack) ? initialDirStack.map(entry => [...entry]) : []
    let dynVars = new Map()
    if (initialVars instanceof Map) {
      for (const [k, v] of initialVars.entries()) {
        if (SHELL_VAR_NAME_RE.test(k) && v instanceof Set) {
          dynVars.set(k, new Set(v))
        }
      }
    }
    const cloneDynVarsMap = (src) => {
      const copy = new Map()
      for (const [k, v] of src.entries()) {
        copy.set(k, new Set(v))
      }
      return copy
    }
    const addDynVar = (name, val) => {
      if (!SHELL_VAR_NAME_RE.test(name) || val === undefined || val === null) return
      let set = dynVars.get(name)
      if (!set) {
        if (dynVars.size >= 64) return
        set = new Set()
        dynVars.set(name, set)
      }
      if (set.size < 16) set.add(String(val).slice(0, 4096))
      hasCustomDynVars = true
    }
    const syncDynPwd = () => {
      if (curBases.length > 0) dynVars.set('PWD', new Set(curBases.slice(0, 16)))
      if (prevBases.length > 0) {
        const oldVals = prevBases.slice(0, 16)
        if (oldPwdMayBeUnset && !oldVals.includes('')) oldVals.push('')
        dynVars.set('OLDPWD', new Set(oldVals))
      }
    }
    const frameStack = []
    const pushFrame = () => {
      frameStack.push({
        curBases: [...curBases],
        prevBases: [...prevBases],
        oldPwdMayBeUnset,
        pwdTracked,
        dirStack: dirStack.map(entry => [...entry]),
        dynVars: cloneDynVarsMap(dynVars),
      })
    }
    const popFrame = () => {
      const restored = frameStack.pop()
      if (!restored) return
      curBases = restored.curBases
      prevBases = restored.prevBases
      oldPwdMayBeUnset = restored.oldPwdMayBeUnset
      pwdTracked = restored.pwdTracked
      dirStack = restored.dirStack
      dynVars = restored.dynVars
    }

    if (!strict) {
      const hasCmdSubst = (dialect === 'posix' || dialect === 'pwsh') && (text.includes('$(') || text.includes('`'))
      if (hasCmdSubst) {
        for (const subScript of extractCommandSubstitutionScripts(text)) {
          const hit = await ownerInText(subScript, { self, base, memo, dialect, depth: depth + 1 })
          if (hit) return hit
        }
      }
    }

    for (const seg of segments) {
      const enterCount = Number(seg.subshellEnterCount ?? 0) || 0
      for (let eIdx = 0; eIdx < enterCount; eIdx += 1) {
        pushFrame()
      }
      const mergedBases = dedupeBases([...curBases, ...(Array.isArray(extraBases) ? extraBases : []), base])
      const checkBases = mergedBases.length > 0 ? mergedBases : [undefined]

      if (!strict) {
        for (const subScript of extractSubshellScriptsFromSegment(seg, dialect)) {
          for (const checkBase of checkBases) {
            const hit = await ownerInText(subScript, { self, base: checkBase, memo, dialect, depth: depth + 1 })
            if (hit) return hit
          }
        }
      }

      const expandDynamicToken = (tok) => {
        if ((!pwdTracked && !hasCustomDynVars) || !tok?.rawDequoted || !(tok.expandableDollars?.size > 0)) {
          return {
            forms: [],
            ifsWords: [],
            ifsWordLists: [],
            hasIfsMultiWord: false,
            unquotedTildeForms: new Set(),
            unquotedAssignParts: new Set(),
          }
        }
        const forms = new Set()
        const ifsSet = new Set()
        const ifsWordLists = []
        let hasIfsMultiWord = false
        const unquotedTildeForms = new Set()
        const unquotedAssignParts = new Set()
        const cands = [
          tok.rawDequoted,
          ...(tok.rawBraceBranches ?? []),
          ...(tok.braceBranches ?? []),
        ].filter(Boolean)
        for (const b of new Set(cands)) {
          if (!b || !b.includes('$')) continue
          const bAllowTilde = isFormUnquotedTilde(tok, b)
          const res = expandParamString(b, { vars: dynVars, addVar: addDynVar, dialect, updateVars: false })
          for (const v of res.variants) {
            forms.add(v)
            if (bAllowTilde && typeof v === 'string' && v.startsWith('~')) {
              unquotedTildeForms.add(v)
            }
          }
          const bAssign = SHELL_ASSIGN_RE.exec(b)
          if (bAssign) {
            for (const part of bAssign[2].split(':')) {
              if (!part || !part.includes('$')) continue
              if (isAssignPartUnquotedTilde(tok, part)) {
                const pRes = expandParamString(part, { vars: dynVars, addVar: addDynVar, dialect, updateVars: false })
                for (const pv of pRes.variants) {
                  if (typeof pv === 'string' && pv.startsWith('~')) {
                    unquotedAssignParts.add(pv)
                  }
                }
              }
            }
          }
        }
        if (dialect === 'posix' && tok.hasUnquotedDollar && Array.isArray(tok.cells)) {
          const cellRes = (tok.unquotedBraces?.size > 0)
            ? expandCellBraces(tok.cells, { maxBranches: 64, maxSpans: 64, maxDepth: 6, requireComma: true, allowSequence: true })
            : { branches: [tok.cells] }
          let dynIfsTruncated = false
          for (const cb of cellRes.branches) {
            const ifsRes = splitPosixCellsWithIfs(cb, { vars: dynVars, addVar: addDynVar, dialect, maxWords: 8192 })
            if (ifsRes.hasIfsMultiWord) hasIfsMultiWord = true
            if (ifsRes.truncated) dynIfsTruncated = true
            for (const wl of ifsRes.wordLists) {
              if (ifsWordLists.length < 64) ifsWordLists.push(wl)
              else dynIfsTruncated = true
            }
            for (const w of ifsRes.words) {
              if (ifsSet.has(w)) continue
              if (ifsSet.size < 8192) ifsSet.add(w)
              else dynIfsTruncated = true
            }
          }
          if (strict && dynIfsTruncated) {
            throw new BotError('forbidden', 'Shell $IFS word-splitting limit exceeded near protected scope.')
          }
        }
        return {
          forms: [...forms],
          ifsWords: [...ifsSet],
          ifsWordLists,
          hasIfsMultiWord,
          unquotedTildeForms,
          unquotedAssignParts,
        }
      }

      applySegmentAssignmentsToVars(seg, {
        vars: dynVars,
        addVar: addDynVar,
        dialect,
        home: homeVal,
        curDirs: curBases,
        prevDirs: prevBases,
        dirStack,
      })

      const cdAction = extractCdActionFromSegment(seg, dialect)
      if (cdAction) {
        const dynCdRes = cdAction.targetTok
          ? expandDynamicToken(cdAction.targetTok)
          : {
            forms: [],
            ifsWords: [],
            ifsWordLists: [],
            hasIfsMultiWord: false,
            unquotedTildeForms: new Set(),
            unquotedAssignParts: new Set(),
          }
        const tokIfsWords = dialect === 'posix' && cdAction.targetTok?.hasUnquotedDollar
          ? (cdAction.targetTok.ifsWords ?? [])
          : []
        const cdBranches = cdAction.targetTok
          ? [...new Set([...cdAction.branches, ...dynCdRes.forms, ...tokIfsWords, ...dynCdRes.ifsWords])]
          : []
        const isUnquotedHomeFallbackBranch = (branch) => (
          dialect === 'posix'
          && cdAction.kind === 'cd'
          && (branch === '' || /^\s+$/.test(branch))
          && (cdAction.targetTok?.hasUnquotedDollar || !cdAction.targetTok?.hasQuotesOrEscapes)
        )
        const cdBranchCandidates = cdAction.targetTok
          ? [...new Set([...cdBranches, ...(cdAction.targetTok.braceBranches ?? [])])]
          : []
        const hasEmptyIfsWordList = dialect === 'posix'
          && cdAction.kind === 'cd'
          && cdAction.targetTok?.hasUnquotedDollar
          && (
            (cdAction.targetTok.ifsWordLists ?? []).some(wl => wl.length === 0)
            || (dynCdRes.ifsWordLists ?? []).some(wl => wl.length === 0)
          )
        const hasHomeFallbackBranch = hasEmptyIfsWordList || cdBranchCandidates.some(isUnquotedHomeFallbackBranch)
        const rawTargets = cdAction.isDash
          ? (prevBases.length > 0 ? prevBases : curBases)
          : (cdAction.kind === 'popd'
            ? (dirStack.at(-1) ?? [])
            : [
              ...cdBranches,
              cdAction.targetTok?.dequoted,
              cdAction.targetTok?.rawPreserved,
              ...(hasHomeFallbackBranch ? [homeVal] : []),
            ].filter(Boolean))
        for (const rawT of [...new Set(rawTargets)]) {
          const allowCdTilde = !cdAction.isDash && cdAction.kind !== 'popd' && (
            isFormUnquotedTilde(cdAction.targetTok, rawT) || dynCdRes.unquotedTildeForms.has(rawT)
          )
          const expandedCdTargets = allowCdTilde
            ? expandShellTilde(rawT, {
              allowTilde: true,
              home: homeVal,
              curDirs: curBases,
              prevDirs: prevBases,
              dirStack,
            })
            : [(!cdAction.isDash && cdAction.kind !== 'popd' && rawT.startsWith('~')) ? `./${rawT}` : rawT]
          for (const targetVal of expandedCdTargets) {
            for (const variant of normalizeSlashAndDrive(targetVal)) {
              for (const checkBase of checkBases) {
                const { symSet, symNames, baseHasProtectedChild } = await getBaseInfo(checkBase)
                const hit = await matchProtectedCandidate(variant, checkBase, symSet, baseHasProtectedChild, true)
                if (hit) return hit
                if (variant.includes('{') && variant.includes('}')) {
                  const rx = unexpandedBracesToRegex(variant)
                  if (rx) {
                    for (const symName of symNames) {
                      if (rx.test(symName)) {
                        const symHit = await ownerOfPath(checkBase ? join(checkBase, symName) : symName, {
                          self,
                          search: true,
                          base: checkBase,
                          memo,
                        })
                        if (symHit) return symHit
                      }
                    }
                  }
                }
              }
            }
          }
        }

        const canUpdateDir = cdAction.isBuiltinOrBare && !cdAction.hasInvalidFlag && !cdAction.hasExtraArgs
        if (canUpdateDir) {
          const isUncondCd = !seg.precededByCondOp
            && !seg.precededByPipe
            && !seg.followedByPipe
            && !seg.followedByBackground
            && (seg.subshellDepth ?? 0) === 0
            && (seg.controlDepth ?? 0) === 0
            && !(Array.isArray(seg.redirects) && seg.redirects.length > 0)
          if (cdAction.kind === 'popd') {
            if (cdAction.isStackOp && dirStack.length > 0) {
              const stackEntries = dirStack.flat()
              prevBases = dedupeBases([...prevBases, ...curBases], { strictCap: true })
              curBases = dedupeBases([...curBases, ...stackEntries], { strictCap: true })
              pwdTracked = true
              syncDynPwd()
            } else if (!cdAction.noCdFlag && !cdAction.isStackOp && dirStack.length > 0) {
              const popped = dirStack.pop()
              prevBases = dedupeBases([...prevBases, ...curBases], { strictCap: true })
              curBases = dedupeBases([...curBases, ...popped], { strictCap: true })
              pwdTracked = true
              syncDynPwd()
            }
          } else if (cdAction.isDash) {
            if (cdAction.noCdFlag) {
              if (cdAction.kind === 'pushd') {
                dirStack.push([...prevBases])
              }
            } else if (prevBases.length > 0) {
              if (cdAction.kind === 'pushd') {
                dirStack.push([...curBases])
              }
              const nextUnion = dedupeBases([...curBases, ...prevBases], { strictCap: true })
              prevBases = dedupeBases([...prevBases, ...curBases], { strictCap: true })
              curBases = nextUnion
              if (isUncondCd) oldPwdMayBeUnset = false
              pwdTracked = true
              syncDynPwd()
            }
          } else if (cdAction.isSwap && dirStack.length > 0) {
            const top = dirStack.pop()
            dirStack.push([...curBases])
            prevBases = dedupeBases([...prevBases, ...curBases], { strictCap: true })
            curBases = dedupeBases([...curBases, ...top], { strictCap: true })
            if (isUncondCd) oldPwdMayBeUnset = false
            pwdTracked = true
            syncDynPwd()
          } else if (cdAction.isStackOp && dirStack.length > 0) {
            const stackEntries = dirStack.flat()
            prevBases = dedupeBases([...prevBases, ...curBases], { strictCap: true })
            curBases = dedupeBases([...curBases, ...stackEntries], { strictCap: true })
            if (isUncondCd) oldPwdMayBeUnset = false
            pwdTracked = true
            syncDynPwd()
          } else if (!cdAction.isStackOp && !cdAction.isSwap) {
            const nextBases = []
            const activeCur = curBases.length > 0 ? curBases : [undefined]
            const cdPathEntries = dialect === 'posix' && typeof process.env.CDPATH === 'string' && process.env.CDPATH !== ''
              ? process.env.CDPATH.split(':')
              : []
            for (const branch of cdBranchCandidates) {
              const isHomeFallback = isUnquotedHomeFallbackBranch(branch)
              if (!branch && !isHomeFallback) continue
              const allowBranchTilde = !isHomeFallback && (
                isFormUnquotedTilde(cdAction.targetTok, branch)
                || dynCdRes.unquotedTildeForms.has(branch)
              )
              const expandedBranchTargets = isHomeFallback
                ? [homeVal]
                : expandShellTilde(branch, {
                  allowTilde: allowBranchTilde,
                  home: homeVal,
                  curDirs: curBases,
                  prevDirs: prevBases,
                  dirStack,
                })
              for (const expandedTarget of expandedBranchTargets) {
                const isBareRel = !isHomeFallback
                  && dialect === 'posix'
                  && !isAbsolute(expandedTarget)
                  && !expandedTarget.startsWith('./')
                  && !expandedTarget.startsWith('../')
                  && expandedTarget !== '.'
                  && expandedTarget !== '..'
                  && (!allowBranchTilde || !branch.startsWith('~'))
                for (const curB of activeCur) {
                  const candidateDirs = []
                  if (isBareRel && cdPathEntries.length > 0) {
                    for (const cp of cdPathEntries) {
                      const cpBase = cp === '' ? curB : (curB ? resolve(curB, expandHome(cp)) : resolve(expandHome(cp)))
                      candidateDirs.push(cpBase ? resolve(cpBase, expandedTarget) : resolve(expandedTarget))
                    }
                  }
                  candidateDirs.push(curB ? resolve(curB, expandedTarget) : resolve(expandedTarget))
                  for (const nextDir of candidateDirs) {
                    if (!(await safeAccessibleDir(nextDir, warn))) continue
                    const nextCanon = await realBeyond(nextDir)
                    nextBases.push(nextCanon)
                    if (foldPath(nextDir) !== foldPath(nextCanon)) {
                      nextBases.push(nextDir)
                    }
                    if (nextBases.length >= MAX_CANDIDATE_BASES) break
                  }
                  if (nextBases.length >= MAX_CANDIDATE_BASES) break
                }
                if (nextBases.length >= MAX_CANDIDATE_BASES) break
              }
              if (nextBases.length >= MAX_CANDIDATE_BASES) break
            }
            if (nextBases.length > 0) {
              if (cdAction.noCdFlag && cdAction.kind === 'pushd') {
                dirStack.push(dedupeBases(nextBases, { strictCap: true }))
              } else if (!cdAction.noCdFlag) {
                if (cdAction.kind === 'pushd') {
                  dirStack.push([...curBases])
                }
                prevBases = dedupeBases([...prevBases, ...curBases], { strictCap: true })
                curBases = dedupeBases([...curBases, ...nextBases], { strictCap: true })
                if (isUncondCd && curBases.length === 1) oldPwdMayBeUnset = false
                pwdTracked = true
                syncDynPwd()
              }
            }
          }
        }
      }

      const candSet = new Set()
      const segCmdInfo = skipCommandPrefixes(seg.tokens, dialect, { strictShell: false })
      const segCmdName = segCmdInfo.cmdIndex < seg.tokens.length
        ? (seg.tokens[segCmdInfo.cmdIndex].dequoted.split(/[\\/]/).pop()?.toLowerCase() ?? '')
        : ''
      const segAttachedSpecs = getSegmentAttachedPathArgSpecs(seg, dialect)

      if (strict && typeof checkGlobPattern === 'function') {
        for (const tok of [...seg.tokens, ...seg.redirects]) {
          const dynG = expandDynamicToken(tok)
          const globForms = [...new Set([
            ...(tok.braceBranches ?? []),
            ...(dialect === 'posix' && tok.hasUnquotedDollar ? (tok.ifsWords ?? []) : []),
            tok.dequoted,
            ...dynG.forms,
            ...dynG.ifsWords,
          ].filter(Boolean))]
          for (const gf of globForms) {
            if (!(tok.hasUnquotedGlob || (tok.hasUnquotedDollar && /[*?[]/.test(gf)))) continue
            for (const checkBase of checkBases) {
              await checkGlobPattern(gf, checkBase, { self, memo })
            }
          }
        }
      }

      if (strict && dialect === 'posix' && segCmdName) {
        for (const tok of seg.tokens.slice(segCmdInfo.cmdIndex + 1)) {
          if (!tok.hasUnquotedDollar) continue
          const dynCheck = expandDynamicToken(tok)
          if (segCmdName === 'find' && (dynCheck.hasIfsMultiWord || dynCheck.ifsWords.some(c => c.startsWith('-') || c === ';' || c === '(' || c === ')' || c === '!' || c === '+'))) {
            throw new BotError('forbidden', `Dynamic option, action, or multi-word expansion "${tok.dequoted}" in "find" is blocked near protected scope.`)
          }
          if (SAFE_CORE_COMMANDS.has(segCmdName) && segCmdName !== 'echo' && dynCheck.ifsWords.some(c => c.startsWith('-') && c !== '-')) {
            throw new BotError('forbidden', `Dynamic flag "${tok.dequoted}" in "${segCmdName}" is blocked near protected scope.`)
          }
          if (isCdCommandName(segCmdName, dialect) && dynCheck.hasIfsMultiWord) {
            throw new BotError('forbidden', `Empty or multi-word unquoted expansion in "${segCmdName}" is blocked near protected scope.`)
          }
        }
      }

      if (segCmdName === 'diff') {
        const diffArgs = seg.tokens.slice(segCmdInfo.cmdIndex + 1)
        const { operandTokens, extraArgStrings, hasNoDereference, hasRecursive } = extractDiffOperandTokens(diffArgs)
        const diffOps = []
        for (const opTok of operandTokens) {
          const dynOp = expandDynamicToken(opTok)
          const forms = [...new Set([
            opTok.dequoted,
            ...(opTok.braceBranches ?? []),
            ...(dialect === 'posix' && opTok.hasUnquotedDollar ? (opTok.ifsWords ?? []) : []),
            ...dynOp.forms,
            ...dynOp.ifsWords,
          ].filter(Boolean))]
          for (const form of forms) {
            const allowTilde = isFormUnquotedTilde(opTok, form) || dynOp.unquotedTildeForms.has(form)
            if (allowTilde && form.startsWith('~')) {
              for (const exp of expandShellTilde(form, {
                allowTilde: true,
                home: homeVal,
                curDirs: curBases,
                prevDirs: prevBases,
                dirStack,
              })) {
                diffOps.push(exp)
              }
            } else if (!allowTilde && form.startsWith('~')) {
              diffOps.push(`./${form}`)
            } else {
              diffOps.push(form)
            }
          }
        }
        for (const extraStr of extraArgStrings) {
          if (extraStr) diffOps.push(extraStr)
        }
        for (const rawOp of diffOps) {
          for (const checkBase of checkBases) {
            const expandedOp = expandHome(rawOp)
            const resolvedOp = checkBase ? resolve(checkBase, expandedOp) : resolve(expandedOp)
            if (await safeStatDir(resolvedOp, warn)) {
              if (strict) {
                throw new BotError('forbidden', 'Directory diff is blocked near protected scope.')
              }
              if (!hasNoDereference || hasRecursive) {
                const syms = hasRecursive
                  ? (await collectNestedSymlinks(resolvedOp, { maxDepth: 16, maxDirs: 4096, memo })).map(s => s.fullPath)
                  : (await symlinkNamesInBase(resolvedOp, memo)).map(name => join(resolvedOp, name))
                for (const symFullPath of syms) {
                  const symHit = await ownerOfPath(symFullPath, { self, search: true, base: checkBase, memo })
                  if (symHit) return symHit
                }
              }
            }
          }
        }
      }

      if (segCmdName === 'find') {
        for (let k = segCmdInfo.cmdIndex + 1; k < seg.tokens.length; k += 1) {
          const ft = seg.tokens[k]
          const ftCands = [
            ft.dequoted,
            ...(ft.braceBranches ?? []),
            ...(dialect === 'posix' && ft.hasUnquotedDollar ? (ft.ifsWords ?? []) : []),
          ].filter(Boolean)
          for (const fc of ftCands) {
            const fm = /^-[EHLPXdsx]*f(.+)$/.exec(fc)
            if (fm && fm[1]) candSet.add(fm[1])
          }
        }
      }
      const allSegTokens = [...seg.tokens, ...seg.redirects]
      for (let tokIdx = 0; tokIdx < allSegTokens.length; tokIdx += 1) {
        const tok = allSegTokens[tokIdx]
        const isCmdTok = tokIdx < seg.tokens.length
        const tokArgShort = isCmdTok && segAttachedSpecs
          ? (tokIdx < segAttachedSpecs.cmdIndex
            ? (segAttachedSpecs.wrapperArgShorts.get(tokIdx) ?? null)
            : (tokIdx > segAttachedSpecs.cmdIndex ? segAttachedSpecs.cmdArgShort : null))
          : null
        const tokPathArgShort = isCmdTok && segAttachedSpecs
          ? (tokIdx < segAttachedSpecs.cmdIndex
            ? (segAttachedSpecs.wrapperPathArgShorts.get(tokIdx) ?? null)
            : (tokIdx > segAttachedSpecs.cmdIndex ? segAttachedSpecs.cmdPathArgShort : null))
          : null
        const dynTokenRes = expandDynamicToken(tok)
        const forms = [...new Set([
          ...(tok.braceBranches ?? []),
          ...(dialect === 'posix' && tok.hasUnquotedDollar ? (tok.ifsWords ?? []) : []),
          tok.dequoted,
          tok.rawPreserved,
          ...dynTokenRes.forms,
          ...dynTokenRes.ifsWords,
        ])]
        for (const form of forms) {
          if (!form) continue
          if (!strict && (dialect === 'posix' || dialect === 'pwsh') && (form.includes('$(') || form.includes('`'))) {
            for (const subScript of extractCommandSubstitutionScripts(form)) {
              for (const checkBase of checkBases) {
                const hit = await ownerInText(subScript, { self, base: checkBase, memo, dialect, depth: depth + 1 })
                if (hit) return hit
              }
            }
          }
          const allowFormTilde = isFormUnquotedTilde(tok, form) || dynTokenRes.unquotedTildeForms.has(form)
          const addExpandedForm = (rawForm, allowTildeFlag) => {
            if (!rawForm) return
            if (allowTildeFlag && rawForm.startsWith('~')) {
              for (const exp of expandShellTilde(rawForm, {
                allowTilde: true,
                home: homeVal,
                curDirs: curBases,
                prevDirs: prevBases,
                dirStack,
              })) {
                candSet.add(exp)
              }
            } else if (!allowTildeFlag && rawForm.startsWith('~')) {
              candSet.add(`./${rawForm}`)
            } else {
              candSet.add(rawForm)
            }
          }
          addExpandedForm(form, allowFormTilde)
          const stripped = form.replace(/^["'`]+|["'`,;)}\]]+$/g, '').trim()
          if (stripped) addExpandedForm(stripped, allowFormTilde)
          for (const optSource of stripped && stripped !== form ? [form, stripped] : [form]) {
            for (const optTail of extractAttachedOptionPathTails(optSource, {
              argShortFlags: tokArgShort,
              pathArgShortFlags: tokPathArgShort,
            })) {
              addExpandedForm(optTail, false)
            }
          }
          if (/[ \t\n]/.test(form) && (tok.hasUnquotedDollar || dynTokenRes.forms.length > 0 || form !== tok.dequoted || stripped.includes('='))) {
            for (const wsPart of form.split(/[ \t\n]+/)) {
              if (!wsPart || wsPart === form) continue
              addExpandedForm(wsPart, false)
              const wsStripped = wsPart.replace(/^["'`]+|["'`,;)}\]]+$/g, '').trim()
              if (wsStripped && wsStripped !== wsPart) addExpandedForm(wsStripped, false)
            }
          }
          const eq = stripped.indexOf('=')
          if (eq > 0 && eq < stripped.length - 1) {
            const rhs = stripped.slice(eq + 1).replace(/^["'`]+|["'`]+$/g, '')
            if (rhs) {
              for (const part of rhs.split(':')) {
                if (part) {
                  addExpandedForm(part, isAssignPartUnquotedTilde(tok, part) || dynTokenRes.unquotedAssignParts.has(part))
                }
              }
              addExpandedForm(rhs, isAssignPartUnquotedTilde(tok, rhs) || dynTokenRes.unquotedAssignParts.has(rhs))
              if (/[ \t\n]/.test(rhs)) {
                for (const wsPart of rhs.split(/[ \t\n]+/)) {
                  if (wsPart && wsPart !== rhs) addExpandedForm(wsPart, false)
                }
              }
            }
          }
          for (const sub of form.matchAll(/(?:~[+-]?\d*|\.{1,2}|[A-Za-z]:)?(?:[\\/][^\s'"`;|&><(),{}\[\]]+)+/g)) {
            if (sub[0]) {
              if (sub[0].startsWith('~') && sub.index === 0) {
                addExpandedForm(sub[0], allowFormTilde)
              } else if (!sub[0].startsWith('~')) {
                candSet.add(sub[0])
              }
            }
          }
        }
      }

      for (const cand of candSet) {
        const unescaped = cand.trim()
        if (!unescaped) continue
        const hasUnexpandedBraces = unescaped.includes('{') && unescaped.includes('}')
        for (const variant of normalizeSlashAndDrive(unescaped)) {
          for (const checkBase of checkBases) {
            const { symSet, symNames, baseHasProtectedChild, protectedFirstSegs } = await getBaseInfo(checkBase)
            const hit = await matchProtectedCandidate(variant, checkBase, symSet, baseHasProtectedChild, false)
            if (hit) return hit
            if (variant.startsWith('-') && !variant.startsWith('--') && variant.length > 2) {
              for (let k = 1; k < variant.length; k += 1) {
                const tail = variant.slice(k)
                const foldedTail = foldPath(tail)
                if (
                  symSet.has(foldedTail)
                  || protectedFirstSegs.has(foldedTail)
                  || PROTECTED_BASENAMES.has(tail.toLowerCase())
                  || tail === '..'
                ) {
                  const tailHit = await matchProtectedCandidate(tail, checkBase, symSet, baseHasProtectedChild, false)
                  if (tailHit) return tailHit
                }
              }
            }
            if (!strict && hasUnexpandedBraces) {
              const firstBrace = variant.indexOf('{')
              const lastBrace = variant.lastIndexOf('}')
              const pre = firstBrace > 0 ? variant.slice(0, firstBrace) : ''
              const suf = lastBrace !== -1 && lastBrace + 1 < variant.length ? variant.slice(lastBrace + 1) : ''
              const extraParts = [
                pre,
                ...extractAttachedOptionPathTails(pre, {
                  argShortFlags: segAttachedSpecs?.cmdArgShort ?? null,
                  pathArgShortFlags: segAttachedSpecs?.cmdPathArgShort ?? null,
                }),
                suf.replace(/^[\\/]+/, ''),
                ...variant.split(/[{} ,]+/),
              ].filter(Boolean)
              for (const piece of extraParts) {
                const pieceHit = await matchProtectedCandidate(piece, checkBase, symSet, baseHasProtectedChild, false)
                if (pieceHit) return pieceHit
              }
              const nestedSyms = checkBase
                ? await collectNestedSymlinks(checkBase, { maxDepth: 16, maxDirs: 4096, memo })
                : []
              const segParts = variant.split(/[\\/]+/).filter(Boolean)
              for (let sIdx = 0; sIdx < segParts.length; sIdx += 1) {
                const sp = segParts[sIdx]
                if (!sp.includes('{') || !sp.includes('}')) continue
                const rx = unexpandedBracesToRegex(sp)
                if (!rx) continue
                const prefixDir = sIdx > 0 && checkBase && !segParts.slice(0, sIdx).some(p => p.includes('{'))
                  ? resolve(checkBase, ...segParts.slice(0, sIdx))
                  : checkBase
                const dirSymNames = prefixDir
                  ? (prefixDir === checkBase ? symNames : await symlinkNamesInBase(prefixDir, memo))
                  : []
                for (const symName of dirSymNames) {
                  if (rx.test(symName)) {
                    const symHit = await ownerOfPath(prefixDir ? join(prefixDir, symName) : symName, {
                      self,
                      search: true,
                      base: checkBase,
                      memo,
                    })
                    if (symHit) return symHit
                  }
                }
                for (const nested of nestedSyms) {
                  if (rx.test(nested.name)) {
                    const symHit = await ownerOfPath(nested.fullPath, { self, search: true, base: checkBase, memo })
                    if (symHit) return symHit
                  }
                }
              }
            }
          }
        }
      }

      const exitCount = Number(seg.subshellExitCount ?? 0) || 0
      for (let xIdx = 0; xIdx < exitCount; xIdx += 1) {
        popFrame()
      }
    }

    const finalBases = dedupeBases([...curBases, ...(Array.isArray(extraBases) ? extraBases : []), base])
    const checkFinalBases = finalBases.length > 0 ? finalBases : [undefined]
    for (const match of text.matchAll(/(?:~|\.{1,2}|[A-Za-z]:)?(?:[\\/][^\s'"`;|&><(),{}\[\]]+)+/g)) {
      if (!match[0]) continue
      for (const variant of normalizeSlashAndDrive(match[0])) {
        for (const checkBase of checkFinalBases) {
          const { symSet, baseHasProtectedChild } = await getBaseInfo(checkBase)
          const hit = await matchProtectedCandidate(variant, checkBase, symSet, baseHasProtectedChild, false)
          if (hit) return hit
        }
      }
    }
    return undefined
  }

  async function privateClash(targetPath, { excludeBotId, base, memo } = {}) {
    return ownerOfPath(targetPath, { self: excludeBotId, search: true, base, memo })
  }

  async function resolveLiveSession(sessionId) {
    const liveAgent = ctx.agents?.get?.(sessionId)
    if (liveAgent?.session) return { agent: liveAgent, session: liveAgent.session }
    const directSession = ctx.sessions?.get?.(sessionId)
    if (directSession) return { agent: liveAgent, session: directSession }
    if (typeof ctx.sessionController?.resolveAgent === 'function') {
      try {
        const res = await ctx.sessionController.resolveAgent(sessionId)
        const agent = res?.agent ?? res
        if (agent?.session) return { agent, session: agent.session }
      } catch (err) {
        warn('omnimux-bots: failed to resolve agent session in privacy guard', err)
      }
    }
    return { agent: liveAgent, session: undefined }
  }

  async function callerOf(exec) {
    let curAgent = exec?.agent
    const initialSid = sessionRefOf(exec)
    let sid = initialSid
    if (!sid) return undefined
    const seen = new Set()

    while (sid && !seen.has(sid)) {
      seen.add(sid)
      const owner = ownerOf?.(sid)
      if (owner?.bot && !owner.blocked) {
        const work = typeof getWorkForSession === 'function'
          ? (getWorkForSession(initialSid, owner) ?? (initialSid !== sid ? getWorkForSession(sid, owner) : undefined))
          : undefined
        return {
          bot: owner.bot,
          botId: owner.bot.id,
          owner,
          sessionId: sid,
          ...(work ? { work } : {}),
          privacyScoped: Boolean(owner.bot?.private === true || work?.privacyScoped === true),
        }
      }
      let session = curAgent?.session
      if (!session || (session.id !== undefined && session.id !== sid)) {
        const resolved = await resolveLiveSession(sid)
        session = resolved.session
      }
      const parentId = session?.header?.parentSession
      if (typeof parentId !== 'string' || !parentId || seen.has(parentId)) break
      sid = parentId
      curAgent = ctx.agents?.get?.(parentId)
    }
    return undefined
  }

  async function callerBotIdOf(exec) {
    return (await callerOf(exec))?.botId
  }

  async function ownerOfSession(sessionId, { selfBotId } = {}) {
    if (typeof sessionId !== 'string' || !sessionId) return undefined
    const list = protectedBots()
    if (list.length === 0) return undefined

    let sid = sessionId
    const seen = new Set()
    while (sid && !seen.has(sid)) {
      seen.add(sid)
      const directOwner = ownerOf?.(sid)
      const directBotId = directOwner?.bot?.id ?? directOwner?.privateArchive?.id
      if (directBotId && directBotId !== selfBotId) {
        const matched = list.find(entry => entry.id === directBotId)
        if (matched) return matched
      }
      for (const entry of list) {
        if (selfBotId && entry.id === selfBotId) continue
        if (sessionsOf(entry).includes(sid)) return entry
      }
      const { session } = await resolveLiveSession(sid)
      const parentId = session?.header?.parentSession
      if (typeof parentId !== 'string' || !parentId || seen.has(parentId)) break
      sid = parentId
    }
    return undefined
  }

  async function resolveTargetAgent(agentOrSessionId) {
    if (agentOrSessionId && typeof agentOrSessionId === 'object' && agentOrSessionId.session) {
      return agentOrSessionId
    }
    const sid = typeof agentOrSessionId === 'string' ? agentOrSessionId : sessionRefOf(agentOrSessionId)
    if (!sid) return undefined
    const resolved = await resolveLiveSession(sid)
    return resolved.agent ?? (resolved.session ? { id: sid, session: resolved.session, inject() {} } : undefined)
  }

  async function enforceNonNeverPolicy(agentOrSessionId, resolvedCaller) {
    const agent = await resolveTargetAgent(agentOrSessionId)
    if (!agent?.session) return false
    const caller = resolvedCaller ?? await callerOf({ agent })
    if (!caller?.bot || (caller.bot.private !== true && caller.privacyScoped !== true)) return false

    const sid = agent.session.id
    const approval = approvalSvc()
    const presets = presetsSvc()
    const sandbox = sandboxSvc()

    const override = typeof approval?.overrideOf === 'function' ? approval.overrideOf(agent.session) : undefined
    const cfgPolicy = approval?.config?.policy
    const effective = typeof approval?.effectivePolicy === 'function'
      ? approval.effectivePolicy(agent.session)
      : (override ?? cfgPolicy)
    const currentPreset = typeof presets?.current === 'function' ? presets.current(agent.session) : undefined
    const presetSpec = currentPreset ? safeResolvePreset(presets, currentPreset, warn) : undefined
    const isNever = effective === 'never'
      || override === 'never'
      || (override === undefined && cfgPolicy === 'never')
      || presetSpec?.approval === 'never'
      || currentPreset === 'danger-full-access'

    const currentSandbox = typeof sandbox?.modeOf === 'function'
      ? sandbox.modeOf(agent.session)
      : sandbox?.resolve?.({ session: agent.session })?.mode
    const isDangerSandbox = currentPreset === 'danger-full-access' || currentSandbox === 'danger-full-access'

    if (caller.bot.private === true) {
      if (sid) scopedPolicySnapshots.delete(sid)
    } else if (sid && !scopedPolicySnapshots.has(sid) && (isNever || isDangerSandbox)) {
      scopedPolicySnapshots.set(sid, {
        botId: caller.bot.id,
        preset: currentPreset,
        sandboxMode: currentSandbox,
        approvalPolicy: effective ?? override ?? cfgPolicy ?? 'never',
        usedPresetFallback: isDangerSandbox && typeof sandbox?.setMode !== 'function',
      })
    }

    if (!isNever && !isDangerSandbox) return false

    let changed = false
    if (isDangerSandbox) {
      if (typeof sandbox?.setMode === 'function') {
        sandbox.setMode(agent.session, 'workspace-write')
        changed = true
      } else if (typeof presets?.set === 'function' && Array.isArray(presets.names) && presets.names.includes('workspace-write')) {
        presets.set(agent.session, 'workspace-write')
        changed = true
      }
    }
    if (isNever && typeof approval?.setPolicy === 'function') {
      approval.setPolicy(agent, 'ask')
      changed = true
    }
    return changed
  }

  async function restoreNonPrivatePolicy(agentOrSessionId, resolvedCaller) {
    const sid = typeof agentOrSessionId === 'string' ? agentOrSessionId : sessionRefOf(agentOrSessionId)
    if (!sid) return false
    const snap = scopedPolicySnapshots.get(sid)
    if (!snap) return false

    const agent = await resolveTargetAgent(agentOrSessionId)
    if (!agent?.session) return false
    const caller = resolvedCaller ?? await callerOf({ agent })
    if (caller?.bot?.private === true || caller?.privacyScoped === true) return false

    scopedPolicySnapshots.delete(sid)
    if (!caller?.bot || caller.bot.id !== snap.botId) return false

    const approval = approvalSvc()
    const presets = presetsSvc()
    const sandbox = sandboxSvc()
    let restored = false

    if (snap.usedPresetFallback && snap.preset && snap.preset !== 'custom' && typeof presets?.set === 'function') {
      presets.set(agent.session, snap.preset)
      restored = true
    } else {
      if (snap.sandboxMode && typeof sandbox?.setMode === 'function') {
        sandbox.setMode(agent.session, snap.sandboxMode)
        restored = true
      }
      if (snap.approvalPolicy && typeof approval?.setPolicy === 'function') {
        approval.setPolicy(agent, snap.approvalPolicy)
        restored = true
      }
    }
    return restored
  }

  function clearScopedPolicySnapshot(sessionId) {
    if (typeof sessionId === 'string' && sessionId) {
      scopedPolicySnapshots.delete(sessionId)
    }
  }

  async function onWorkSettled(settled) {
    if (closed) return false
    const sid = settled?.work?.sessionId ?? (settled?.workId ? getCoordDb?.()?.getWork?.(settled.workId)?.sessionId : undefined)
    if (!sid || !scopedPolicySnapshots.has(sid)) return false
    return restoreNonPrivatePolicy(sid)
  }

  async function checkPrivacyChange(botOrCandidate, { nextPrivate, workDir, extraDirs, excludeBotId } = {}) {
    const state = getState?.() ?? {}
    const botId = excludeBotId ?? botOrCandidate?.id
    const targetPrivate = nextPrivate === undefined ? botOrCandidate?.private === true : nextPrivate === true
    const candidateExtras = extraDirs !== undefined ? extraDirs : (botOrCandidate?.extraDirs ?? [])
    const teamDir = getTeamDir?.()

    if (targetPrivate) {
      if (botId && isMain?.(botId)) {
        throw new BotError('forbidden', 'A Main Bot cannot be made private; demote it first.')
      }
      if (botId && Object.values(state.rooms ?? {}).some(room => Array.isArray(room?.members) && room.members.includes(botId))) {
        throw new BotError('forbidden', 'A Bot in a group chat cannot be made private; remove it from all groups first.')
      }
      if (Array.isArray(candidateExtras) && candidateExtras.length > 0) {
        throw new BotError('forbidden', 'Private Bots cannot have extra folders.')
      }
      if (typeof workDir !== 'string' || workDir.trim() === '') {
        throw new BotError('forbidden', 'Private Bots require a dedicated working folder separate from the team workspace.')
      }
      await checkDirectoryOverlap({
        dir: workDir,
        isPrivate: true,
        teamDir,
        bots: state.bots ?? {},
        rooms: state.rooms ?? {},
        privateArchives: state.privateArchives ?? [],
        excludeBotId: botId,
        resolveWorkspacePath,
      })
      return
    }

    const dirs = [workDir, ...(Array.isArray(candidateExtras) ? candidateExtras : [])].filter(
      v => typeof v === 'string' && v.trim() !== '',
    )
    for (const dir of dirs) {
      await checkDirectoryOverlap({
        dir,
        isPrivate: false,
        teamDir,
        bots: state.bots ?? {},
        rooms: state.rooms ?? {},
        privateArchives: state.privateArchives ?? [],
        excludeBotId: botId,
        resolveWorkspacePath,
      })
    }
  }

  function checkNoPrivate(botIds = []) {
    const state = getState?.() ?? {}
    for (const id of botIds ?? []) {
      const bot = state.bots?.[id]
      if (bot?.private === true) {
        throw new BotError('forbidden', `Private Bot "${bot.name}" cannot join a group chat.`)
      }
    }
  }

  function assertNotPrivateClone(bot) {
    if (bot?.private === true) {
      throw new BotError('forbidden', `Private Bot "${bot.name}" cannot be cloned or copied.`)
    }
  }

  function archivesView() {
    const list = getState?.()?.privateArchives
    if (!Array.isArray(list)) return []
    return list.filter(Boolean).map(entry => ({
      id: entry.id,
      name: entry.name,
      ...(entry.workDir ? { workDir: entry.workDir } : {}),
      ...(entry.archivedAt !== undefined ? { archivedAt: entry.archivedAt } : {}),
      ...(entry.archiving ? { archiving: true } : {}),
    }))
  }

  async function releaseArchive(archiveId, { confirmed = false, mutator } = {}) {
    if (confirmed !== true) {
      throw new BotError('forbidden', 'Releasing a protected private archive requires explicit confirmation.')
    }
    const cleanId = String(archiveId ?? '').trim()
    if (!cleanId) throw new BotError('invalid', 'Archive id is required.')
    const applyUpdate = typeof mutator === 'function' ? mutator : updateState
    if (typeof applyUpdate !== 'function') {
      throw new BotError('unavailable', 'Archive release is unavailable without state mutator.')
    }
    return applyUpdate((draft) => {
      const archives = Array.isArray(draft.privateArchives) ? draft.privateArchives : []
      const idx = archives.findIndex(entry => entry?.id === cleanId)
      if (idx === -1) {
        throw new BotError('not-found', `Private archive "${cleanId}" not found.`)
      }
      const [removed] = archives.splice(idx, 1)
      draft.privateArchives = archives
      return {
        releasedId: cleanId,
        archive: {
          id: removed.id,
          name: removed.name,
          ...(removed.workDir ? { workDir: removed.workDir } : {}),
        },
      }
    })
  }

  function markOutboundApproved(exec) {
    if (exec && (typeof exec === 'object' || typeof exec === 'function')) {
      approvedOutboundExecs.add(exec)
    }
  }

  function isOutboundApproved(exec) {
    return Boolean(exec && approvedOutboundExecs.has(exec))
  }

  function setCrossBoundaryGuard(fn) {
    crossBoundaryGuard = typeof fn === 'function' ? fn : null
  }

  const offAgentCreated = typeof ctx.on === 'function'
    ? ctx.on('agent/created', ({ agent }) => {
      if (!agent?.session) return
      void enforceNonNeverPolicy(agent).catch(err => warn('omnimux-bots: failed to enforce privacy policy on agent/created', err))
    })
    : () => {}

  const offPreStep = typeof ctx.on === 'function'
    ? ctx.on('agent/pre-step', async ({ agent }, next) => {
      if (!closed && agent?.session) {
        const caller = await callerOf({ agent })
        if (caller?.bot?.private === true || caller?.privacyScoped === true) {
          await enforceNonNeverPolicy(agent, caller)
        } else if (scopedPolicySnapshots.has(agent.session.id)) {
          await restoreNonPrivatePolicy(agent, caller)
        }
      }
      return next()
    })
    : () => {}

  const offPreExecute = typeof ctx.on === 'function'
    ? ctx.on('tools/pre-execute', async (exec, next) => {
      if (!closed) {
        const caller = await callerOf(exec)
        if (caller?.bot?.private === true || caller?.privacyScoped === true) {
          await enforceNonNeverPolicy(exec?.agent, caller)
        } else if (exec?.agent?.session && scopedPolicySnapshots.has(exec.agent.session.id)) {
          await restoreNonPrivatePolicy(exec.agent, caller)
        }
      }
      return next()
    }, { prepend: true })
    : () => {}

  const offToolsExecute = typeof ctx.on === 'function'
    ? ctx.on('tools/execute', async (exec, next) => {
      let guardResult
      if (!closed) {
        const caller = await callerOf(exec)
        if (caller?.bot?.private === true || caller?.privacyScoped === true) {
          await enforceNonNeverPolicy(exec?.agent, caller)
        } else if (exec?.agent?.session && scopedPolicySnapshots.has(exec.agent.session.id)) {
          await restoreNonPrivatePolicy(exec.agent, caller)
        }
        if (crossBoundaryGuard) {
          guardResult = await crossBoundaryGuard(exec, caller)
        }
      }
      const result = await next()
      if (!closed && typeof guardResult?.after === 'function') {
        return guardResult.after(result)
      }
      return result
    }, { prepend: true })
    : () => {}

  return Object.freeze({
    isPrivate,
    protectedBots,
    hasOtherProtectedBots,
    regionsOf,
    sessionsOf,
    callerOf,
    callerBotIdOf,
    ownerOfPath,
    ownerOfSession,
    ownerInText,
    symlinksInBase,
    symlinkNamesInBase,
    collectNestedSymlinks,
    hasDirectHostModuleAccess,
    privateClash,
    enforceNonNeverPolicy,
    restoreNonPrivatePolicy,
    clearScopedPolicySnapshot,
    onWorkSettled,
    checkPrivacyChange,
    checkNoPrivate,
    assertNotPrivateClone,
    archivesView,
    releaseArchive,
    markOutboundApproved,
    isOutboundApproved,
    setCrossBoundaryGuard,
    close() {
      closed = true
      crossBoundaryGuard = null
      scopedPolicySnapshots.clear()
      offToolsExecute()
      offPreExecute()
      offPreStep()
      offAgentCreated()
    },
  })
}
