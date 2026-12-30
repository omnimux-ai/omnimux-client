import { lstat, open, readdir, readlink, realpath, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { expandHome, isGuardedDataDir, realBeyond, within } from './folders.js'
import { BotError } from './state.js'

export const NOISY_DIR_BLOCKLIST = Object.freeze(new Set([
  '.git',
  '.jj',
  '.svn',
  '.hg',
  'node_modules',
  '.cache',
  '.next',
  '.nuxt',
  '.pnpm-store',
]))

const DEFAULT_MAX_DEPTH = 8
const MAX_DEPTH_CAP = 16
const DEFAULT_MAX_RESULTS = 50
const MAX_RESULTS_CAP = 200
const DEFAULT_MAX_DIRS = 2000
const MAX_DIRS_CAP = 5000
const DEFAULT_MAX_FILE_BYTES = 262_144
const MAX_FILE_BYTES_CAP = 1_048_576
const MIN_FILE_BYTES = 1024
const DEFAULT_TIMEOUT_MS = 4000
const MAX_TIMEOUT_MS = 10_000
const MIN_TIMEOUT_MS = 100
const MAX_QUERY_LEN = 256
const MAX_GLOB_LEN = 128
const BINARY_PROBE_BYTES = 8192
const SNIPPET_MAX_CHARS = 240
const CASE_INSENSITIVE_FS = process.platform === 'win32' || process.platform === 'darwin'

const foldKey = p => (CASE_INSENSITIVE_FS ? p.toLowerCase() : p)

function clampInt(raw, fallback, min, max) {
  if (raw === undefined || raw === null || raw === '') return fallback
  const n = Number(raw)
  if (!Number.isFinite(n)) return fallback
  return Math.max(min, Math.min(max, Math.trunc(n)))
}

/**
 * Deterministic O(n*m) glob matcher supporting `*` and `?` without user-controlled RegExp (ReDoS-proof).
 */
export function matchWildcard(text, pattern, caseSensitive = false) {
  const s = caseSensitive ? String(text ?? '') : String(text ?? '').toLowerCase()
  const p = caseSensitive ? String(pattern ?? '') : String(pattern ?? '').toLowerCase()
  let si = 0
  let pi = 0
  let starIdx = -1
  let matchIdx = 0
  while (si < s.length) {
    if (pi < p.length && (p[pi] === '?' || p[pi] === s[si])) {
      si += 1
      pi += 1
    } else if (pi < p.length && p[pi] === '*') {
      starIdx = pi
      matchIdx = si
      pi += 1
    } else if (starIdx !== -1) {
      pi = starIdx + 1
      matchIdx += 1
      si = matchIdx
    } else {
      return false
    }
  }
  while (pi < p.length && p[pi] === '*') pi += 1
  return pi === p.length
}

function hasWildcard(pattern) {
  return pattern.includes('*') || pattern.includes('?')
}

function matchFileQuery(relPath, baseName, query, caseSensitive) {
  if (hasWildcard(query)) {
    const target = (query.includes('/') || query.includes('\\')) ? relPath : baseName
    return matchWildcard(target.replace(/\\/g, '/'), query.replace(/\\/g, '/'), caseSensitive)
  }
  const haystack = caseSensitive ? relPath : relPath.toLowerCase()
  const needle = caseSensitive ? query : query.toLowerCase()
  return haystack.includes(needle)
}

function matchFileGlob(relPath, baseName, fileGlob, caseSensitive) {
  if (!fileGlob) return true
  const target = (fileGlob.includes('/') || fileGlob.includes('\\')) ? relPath : baseName
  return matchWildcard(target.replace(/\\/g, '/'), fileGlob.replace(/\\/g, '/'), caseSensitive)
}

function clipSnippet(line) {
  const clean = String(line ?? '').trim()
  if (clean.length <= SNIPPET_MAX_CHARS) return clean
  return `${clean.slice(0, SNIPPET_MAX_CHARS - 3)}...`
}

async function collectProtectedPrivateRoots({ bots = {}, privateArchives = [], excludeBotId, resolveWorkspacePath }) {
  const roots = []
  for (const bot of Object.values(bots ?? {})) {
    if (!bot || bot.private !== true) continue
    if (excludeBotId && bot.id === excludeBotId) continue
    const wsDir = !bot.workDir && bot.workspaceId && typeof resolveWorkspacePath === 'function'
      ? resolveWorkspacePath(bot.workspaceId)
      : undefined
    for (const rawDir of [bot.workDir, wsDir, ...(bot.extraDirs ?? [])].filter(Boolean)) {
      roots.push(await realBeyond(rawDir))
    }
  }
  for (const archive of Array.isArray(privateArchives) ? privateArchives : []) {
    if (!archive) continue
    for (const rawDir of [archive.workDir, archive.archivePath, ...(archive.extraDirs ?? [])].filter(Boolean)) {
      roots.push(await realBeyond(rawDir))
    }
  }
  return roots
}

async function isInsideProtectedScope(candidatePath, { dataRoots, teamDir, protectedPrivateRoots, containWithinRoot, canonicalHome }) {
  if (containWithinRoot && !within(candidatePath, containWithinRoot)) return true
  if (dirname(candidatePath) === candidatePath || (canonicalHome && within(canonicalHome, candidatePath))) return true
  if (await isGuardedDataDir(candidatePath, { dataRoots, teamDir })) return true
  for (const protectedRoot of protectedPrivateRoots) {
    if (within(candidatePath, protectedRoot)) return true
  }
  return false
}

async function isBrokenLinkProtected(entryPath, baseDir, guard) {
  let current = entryPath
  let currentBase = baseDir ?? dirname(entryPath)
  const seen = new Set()
  for (let hop = 0; hop < 8; hop += 1) {
    const key = foldKey(current)
    if (seen.has(key)) return false
    seen.add(key)
    const rawTarget = await readlink(current).catch(() => undefined)
    if (!rawTarget) break
    const nextPath = resolve(currentBase, rawTarget)
    const canonicalNext = await realBeyond(nextPath)
    if (await isInsideProtectedScope(canonicalNext, guard)) return true
    current = canonicalNext
    currentBase = dirname(canonicalNext)
  }
  return false
}

async function searchFileContent(realFile, query, { caseSensitive, maxFileBytes, remaining }) {
  let handle
  try {
    handle = await open(realFile, 'r')
    const fileStat = await handle.stat()
    if (!fileStat.isFile()) return { skipped: true, hits: [] }
    const readLen = Math.min(fileStat.size, maxFileBytes)
    if (readLen === 0) return { skipped: false, hits: [] }
    const buf = Buffer.allocUnsafe(readLen)
    let offset = 0
    while (offset < readLen) {
      const { bytesRead } = await handle.read(buf, offset, readLen - offset, offset)
      if (bytesRead === 0) break
      offset += bytesRead
    }
    const slice = offset === readLen ? buf : buf.subarray(0, offset)
    const probeLen = Math.min(slice.length, BINARY_PROBE_BYTES)
    if (slice.subarray(0, probeLen).includes(0)) {
      return { skipped: true, hits: [] }
    }
    const text = slice.toString('utf8')
    const lines = text.split(/\r?\n/)
    const needle = caseSensitive ? query : query.toLowerCase()
    const hits = []
    for (let i = 0; i < lines.length && hits.length < remaining; i += 1) {
      const line = lines[i]
      const hay = caseSensitive ? line : line.toLowerCase()
      if (hay.includes(needle)) {
        hits.push({ line: i + 1, snippet: clipSnippet(line) })
      }
    }
    return { skipped: false, hits }
  } catch {
    return { skipped: true, hits: [] }
  } finally {
    await handle?.close?.().catch(() => {})
  }
}

/**
 * Controlled async workspace file and content search covering hidden config folders
 * (`.agents`, `.dsh`, `.venv`, `.config`) and valid symlinks while pruning noisy metadata dirs
 * and enforcing strict root + per-entry `realpath` privacy and guarded-root isolation.
 */
export async function searchWorkspace(params = {}, {
  dataRoots = [],
  teamDir,
  bots = {},
  privateArchives = [],
  excludeBotId,
  containWithinRoot,
  resolveWorkspacePath,
  signal,
} = {}) {
  const mode = params.mode === 'content' ? 'content' : (params.mode === undefined || params.mode === 'files' ? 'files' : null)
  if (!mode) {
    throw new BotError('invalid', `Unsupported search mode "${String(params.mode)}". Use "files" or "content".`)
  }
  const rawQuery = typeof params.query === 'string' && params.query.length > 0
    ? params.query
    : (typeof params.pattern === 'string' ? params.pattern : '')
  const query = rawQuery.trim()
  if (!query) throw new BotError('invalid', 'query is required.')
  if (query.length > MAX_QUERY_LEN) {
    throw new BotError('invalid', `query exceeds ${MAX_QUERY_LEN} characters.`)
  }
  const fileGlob = typeof params.fileGlob === 'string'
    ? params.fileGlob.trim()
    : (typeof params.file_glob === 'string' ? params.file_glob.trim() : '')
  if (fileGlob.length > MAX_GLOB_LEN) {
    throw new BotError('invalid', `fileGlob exceeds ${MAX_GLOB_LEN} characters.`)
  }

  const rawRoot = typeof params.rootPath === 'string' && params.rootPath.trim()
    ? params.rootPath.trim()
    : (typeof params.path === 'string' ? params.path.trim() : '')
  if (!rawRoot) throw new BotError('invalid', 'root path is required.')
  const expandedRoot = expandHome(rawRoot)
  if (!isAbsolute(expandedRoot)) {
    throw new BotError('invalid', 'Search root path must be absolute.')
  }

  const caseSensitive = params.caseSensitive === true || params.case_sensitive === true
  const includeHidden = params.includeHidden !== false && params.include_hidden !== false
  const followSymlinks = params.followSymlinks !== false && params.follow_symlinks !== false
  const maxDepth = clampInt(params.maxDepth ?? params.max_depth, DEFAULT_MAX_DEPTH, 1, MAX_DEPTH_CAP)
  const maxResults = clampInt(params.maxResults ?? params.max_results, DEFAULT_MAX_RESULTS, 1, MAX_RESULTS_CAP)
  const maxDirsVisited = clampInt(params.maxDirsVisited ?? params.max_dirs, DEFAULT_MAX_DIRS, 1, MAX_DIRS_CAP)
  const maxFileBytes = clampInt(params.maxFileBytes ?? params.max_file_bytes, DEFAULT_MAX_FILE_BYTES, MIN_FILE_BYTES, MAX_FILE_BYTES_CAP)
  const timeoutMs = clampInt(params.timeoutMs ?? params.timeout_ms, DEFAULT_TIMEOUT_MS, MIN_TIMEOUT_MS, MAX_TIMEOUT_MS)

  const protectedPrivateRoots = await collectProtectedPrivateRoots({
    bots,
    privateArchives,
    excludeBotId,
    resolveWorkspacePath,
  })
  const canonicalContainRoot = containWithinRoot ? await realBeyond(containWithinRoot) : undefined
  const canonicalHome = await realBeyond(homedir())
  const guard = { dataRoots, teamDir, protectedPrivateRoots, containWithinRoot: canonicalContainRoot, canonicalHome }

  const canonicalRootCandidate = await realBeyond(expandedRoot)
  if (dirname(canonicalRootCandidate) === canonicalRootCandidate || within(canonicalHome, canonicalRootCandidate)) {
    throw new BotError('forbidden', 'Access to root or home directory refused.')
  }
  if (await isInsideProtectedScope(canonicalRootCandidate, guard)) {
    throw new BotError('forbidden', 'Access to protected directory refused.')
  }
  const rootLinkInfo = await lstat(expandedRoot).catch(() => undefined)
  if (!rootLinkInfo) {
    throw new BotError('not-found', 'Search root directory was not found.')
  }
  if (rootLinkInfo.isSymbolicLink() && await isBrokenLinkProtected(expandedRoot, await realBeyond(dirname(expandedRoot)), guard)) {
    throw new BotError('forbidden', 'Access to protected directory refused.')
  }
  const canonicalRoot = await realpath(expandedRoot).catch(() => undefined)
  if (!canonicalRoot) {
    throw new BotError('not-found', 'Search root directory could not be resolved.')
  }
  if (dirname(canonicalRoot) === canonicalRoot || within(canonicalHome, canonicalRoot)) {
    throw new BotError('forbidden', 'Access to root or home directory refused.')
  }
  if (await isInsideProtectedScope(canonicalRoot, guard)) {
    throw new BotError('forbidden', 'Access to protected directory refused.')
  }
  const rootStat = await stat(canonicalRoot).catch(() => undefined)
  if (!rootStat?.isDirectory()) {
    throw new BotError('invalid', 'Search root path is not a directory.')
  }

  const deadline = Date.now() + timeoutMs
  const matches = []
  const stats = {
    dirsVisited: 0,
    filesScanned: 0,
    skippedProtected: 0,
    symlinkCycles: 0,
    brokenSymlinks: 0,
  }
  let truncated = false
  let depthTruncated = false
  let truncationReason = null
  const visitedDirs = new Map()
  const seenMatchKeys = new Set()

  const shouldStop = () => {
    if (truncated) return true
    if (signal?.aborted) {
      truncated = true
      truncationReason = 'aborted'
      return true
    }
    if (Date.now() >= deadline) {
      truncated = true
      truncationReason = 'timeout'
      return true
    }
    if (matches.length >= maxResults) {
      truncated = true
      truncationReason = 'max-results'
      return true
    }
    return false
  }

  async function walk(dirPath, realDir, depth, viaSymlink, ancestorRealPaths) {
    if (shouldStop()) return
    const dirKey = foldKey(realDir)
    const prevMinDepth = visitedDirs.get(dirKey)
    if (prevMinDepth !== undefined && depth >= prevMinDepth) return
    if (prevMinDepth === undefined) {
      if (stats.dirsVisited >= maxDirsVisited) {
        truncated = true
        truncationReason = 'max-dirs'
        return
      }
      stats.dirsVisited += 1
    }
    visitedDirs.set(dirKey, depth)
    ancestorRealPaths.add(dirKey)

    try {
      const entries = await readdir(dirPath, { withFileTypes: true }).catch(() => [])
      entries.sort((a, b) => a.name.localeCompare(b.name))

      for (const entry of entries) {
        if (shouldStop()) break
        const name = entry.name
        if (NOISY_DIR_BLOCKLIST.has(name)) continue
        if (!includeHidden && name.startsWith('.')) continue

        const childPath = join(dirPath, name)
        let isSymlink = entry.isSymbolicLink()
        let entryIsDir = entry.isDirectory()
        let entryIsFile = entry.isFile()
        // Filesystems returning DT_UNKNOWN set all Dirent type helpers false; inspect via lstat
        // so symlinks can never slip through a stat()-following fallback.
        if (!isSymlink && !entryIsDir && !entryIsFile) {
          const linkInfo = await lstat(childPath).catch(() => undefined)
          if (!linkInfo) continue
          isSymlink = linkInfo.isSymbolicLink()
          entryIsDir = linkInfo.isDirectory()
          entryIsFile = linkInfo.isFile()
        }
        if (isSymlink && !followSymlinks) continue

        let realChild
        let childStat
        let childViaSymlink = viaSymlink || isSymlink
        if (isSymlink) {
          const resolved = await realpath(childPath).catch(() => undefined)
          if (!resolved) {
            // Always report broken symlinks uniformly so counters never act as a protected-target oracle.
            stats.brokenSymlinks += 1
            continue
          }
          if (await isInsideProtectedScope(resolved, guard)) {
            stats.skippedProtected += 1
            continue
          }
          childStat = await stat(resolved).catch(() => undefined)
          if (!childStat) {
            stats.brokenSymlinks += 1
            continue
          }
          realChild = resolved
        } else {
          const directReal = join(realDir, name)
          if (await isInsideProtectedScope(directReal, guard)) {
            stats.skippedProtected += 1
            continue
          }
          realChild = directReal
          childStat = entryIsDir
            ? { isDirectory: () => true, isFile: () => false }
            : (entryIsFile ? { isDirectory: () => false, isFile: () => true } : undefined)
          if (!childStat) continue
        }

        const relPath = relative(canonicalRoot, childPath).replace(/\\/g, '/')
        if (childStat.isDirectory()) {
          const childKey = foldKey(realChild)
          if (ancestorRealPaths.has(childKey) || within(realDir, realChild)) {
            if (isSymlink) stats.symlinkCycles += 1
            continue
          }
          if (depth < maxDepth) {
            await walk(childPath, realChild, depth + 1, childViaSymlink, ancestorRealPaths)
          } else {
            // Do not set global `truncated` here, or shouldStop() would abort shallower siblings.
            depthTruncated = true
          }
          continue
        }

        if (!childStat.isFile()) continue
        stats.filesScanned += 1

        if (mode === 'files') {
          if (!matchFileQuery(relPath, name, query, caseSensitive)) continue
          const matchKey = `f:${foldKey(childPath)}`
          if (seenMatchKeys.has(matchKey)) continue
          seenMatchKeys.add(matchKey)
          matches.push({
            path: childPath,
            relativePath: relPath,
            ...(childViaSymlink ? { symlinked: true, resolvedPath: realChild } : {}),
          })
          if (matches.length >= maxResults) {
            truncated = true
            truncationReason = 'max-results'
            break
          }
          continue
        }

        if (!matchFileGlob(relPath, name, fileGlob, caseSensitive)) continue
        const remaining = maxResults - matches.length
        const contentRes = await searchFileContent(realChild, query, {
          caseSensitive,
          maxFileBytes,
          remaining,
        })
        if (contentRes.skipped || contentRes.hits.length === 0) continue
        for (const hit of contentRes.hits) {
          const matchKey = `c:${foldKey(childPath)}:${hit.line}`
          if (seenMatchKeys.has(matchKey)) continue
          seenMatchKeys.add(matchKey)
          matches.push({
            path: childPath,
            relativePath: relPath,
            line: hit.line,
            snippet: hit.snippet,
            ...(childViaSymlink ? { symlinked: true, resolvedPath: realChild } : {}),
          })
          if (matches.length >= maxResults) {
            truncated = true
            truncationReason = 'max-results'
            break
          }
        }
      }
    } finally {
      ancestorRealPaths.delete(dirKey)
    }
  }

  await walk(canonicalRoot, canonicalRoot, 0, false, new Set())
  if (!truncated && depthTruncated) {
    truncated = true
    truncationReason = 'max-depth'
  }

  return {
    root: canonicalRoot,
    mode,
    query,
    matches,
    stats,
    truncated,
    truncationReason,
  }
}
