#!/usr/bin/env node
import { execFileSync } from 'node:child_process'
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync, rmSync, rmdirSync } from 'node:fs'
import { basename, dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const DAY_MS = 86_400_000
const PROTECTED_TMP_NAMES = new Set(['AGENTS.md', '.gitkeep'])
const DIST_CHILD_CONTAINERS = new Set(['mac-release', 'release-runs', 'release-download'])
const DIST_ARCH_CONTAINER = 'release-assets'

/**
 * Parse CLI arguments for clean-tmp.mjs while keeping zero-arg invocation
 * backward compatible with immediate `<cwd>/.tmp` cleanup.
 * @param {readonly string[]} argv
 */
export function parseCleanTmpArgs(argv) {
  let stale = false
  let dryRun = false
  let includeDist = false
  let includeCurrentVersion = false
  let json = false
  let help = false
  let maxAgeDays = null
  let repoRoot = null

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--stale') {
      stale = true
      includeDist = true
    } else if (arg === '--dry-run') {
      dryRun = true
    } else if (arg === '--include-dist') {
      includeDist = true
    } else if (arg === '--include-current-version') {
      includeCurrentVersion = true
    } else if (arg === '--json') {
      json = true
    } else if (arg === '-h' || arg === '--help') {
      help = true
    } else if (arg === '--max-age-days') {
      i += 1
      if (i >= argv.length) throw new Error('missing value for --max-age-days')
      maxAgeDays = parseNonNegativeNumber(argv[i], '--max-age-days')
    } else if (arg.startsWith('--max-age-days=')) {
      maxAgeDays = parseNonNegativeNumber(arg.slice('--max-age-days='.length), '--max-age-days')
    } else if (arg === '--repo-root') {
      i += 1
      if (i >= argv.length || !argv[i]) throw new Error('missing value for --repo-root')
      repoRoot = argv[i]
    } else if (arg.startsWith('--repo-root=')) {
      const value = arg.slice('--repo-root='.length)
      if (!value) throw new Error('missing value for --repo-root')
      repoRoot = value
    } else {
      throw new Error(`unknown flag: ${arg}`)
    }
  }

  const effectiveMaxAgeDays = maxAgeDays !== null ? maxAgeDays : (stale || includeDist ? 7 : 0)
  return {
    legacy: argv.length === 0,
    stale,
    dryRun,
    includeDist,
    includeCurrentVersion,
    json,
    help,
    maxAgeDays: effectiveMaxAgeDays,
    repoRoot,
  }
}

function parseNonNegativeNumber(raw, flag) {
  if (raw === '' || raw.trim() === '') throw new Error(`invalid number for ${flag}: ${raw}`)
  const value = Number(raw)
  if (!Number.isFinite(value) || value < 0) {
    throw new Error(`${flag} must be a non-negative finite number, received: ${raw}`)
  }
  return value
}

/**
 * Locate the nearest ancestor containing `.git`. Returns null when outside a Git repo.
 * @param {string} startDir
 */
export function findRepoRoot(startDir) {
  let current = resolve(startDir)
  while (true) {
    if (existsSync(join(current, '.git'))) return current
    const parent = dirname(current)
    if (parent === current) return null
    current = parent
  }
}

/**
 * Recursively find the newest lstat mtime (in ms) without following symbolic links.
 * @param {string} targetPath
 * @returns {number}
 */
export function getRecursiveNewestMtimeMs(targetPath) {
  const st = lstatSync(targetPath)
  if (st.isSymbolicLink() || !st.isDirectory()) return st.mtimeMs
  let newest = st.mtimeMs
  for (const name of readdirSync(targetPath)) {
    const childMs = getRecursiveNewestMtimeMs(join(targetPath, name))
    if (childMs > newest) newest = childMs
  }
  return newest
}

/**
 * Compute entry byte size recursively using lstatSync without following symbolic links.
 * @param {string} targetPath
 * @returns {number}
 */
export function getEntryBytes(targetPath) {
  try {
    const st = lstatSync(targetPath)
    if (st.isSymbolicLink() || !st.isDirectory()) return st.size
    let total = 0
    for (const name of readdirSync(targetPath)) {
      total += getEntryBytes(join(targetPath, name))
    }
    return total
  } catch {
    return 0
  }
}

/**
 * Read current desktop version from `app/dsh-desktop-next/package.json` when available.
 * @param {string} root
 */
export function readCurrentDesktopVersion(root) {
  const pkgPath = join(root, 'app', 'dsh-desktop-next', 'package.json')
  if (!existsSync(pkgPath)) return null
  let pkg
  try {
    pkg = JSON.parse(readFileSync(pkgPath, 'utf8'))
  } catch (error) {
    throw new Error(`cannot parse desktop version from ${pkgPath}: ${error instanceof Error ? error.message : String(error)}`, { cause: error })
  }
  if (!pkg || typeof pkg.version !== 'string' || !pkg.version.trim()) {
    throw new Error(`missing valid version in ${pkgPath}; refusing dist cleanup`)
  }
  return pkg.version.trim()
}

/**
 * Boundary-aware check whether an artifact name contains the active desktop version.
 * @param {string} entryName
 * @param {string | null} currentVersion
 */
export function isCurrentVersionEntry(entryName, currentVersion) {
  if (!currentVersion) return false
  const escaped = currentVersion.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const re = new RegExp(`(?:^|[^0-9])${escaped}(?:$|[^0-9])`)
  return re.test(entryName)
}

function collectTrackedRepoPaths(root) {
  let inside = false
  try {
    const out = execFileSync('git', ['-C', root, 'rev-parse', '--is-inside-work-tree'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim()
    inside = out === 'true'
  } catch {
    return { trackedSet: new Set(), trackedPrefixes: new Set() }
  }
  if (!inside) return { trackedSet: new Set(), trackedPrefixes: new Set() }

  // Fail closed if git confirms a repo exists but tracked files cannot be enumerated.
  const raw = execFileSync('git', ['-C', root, 'ls-files', '-z'], {
    encoding: 'buffer',
    maxBuffer: 32 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  const trackedSet = new Set()
  const trackedPrefixes = new Set()
  for (const item of raw.toString('utf8').split('\0')) {
    if (!item) continue
    const normalized = item.split('/').filter(Boolean).join('/')
    trackedSet.add(normalized)
    let dir = normalized
    while (dir.includes('/')) {
      dir = dir.slice(0, dir.lastIndexOf('/'))
      trackedPrefixes.add(dir)
    }
  }
  return { trackedSet, trackedPrefixes }
}

function isTrackedRelativePath(relPosix, tracked) {
  return tracked.trackedSet.has(relPosix) || tracked.trackedPrefixes.has(relPosix)
}

function formatBytesHuman(bytes) {
  if (bytes < 1024) return `${bytes}B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)}K`
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)}M`
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)}G`
}

function evaluateAndRemoveCandidate({
  targetPath,
  relPath,
  category,
  maxAgeDays,
  cutoffMs,
  dryRun,
  currentVersion,
  includeCurrentVersion,
  tracked,
  removed,
  skipped,
}) {
  const name = basename(targetPath)
  if (PROTECTED_TMP_NAMES.has(name)) {
    skipped.push({ path: targetPath, relPath, category, reason: 'protected-name' })
    return
  }
  if (relPath && isTrackedRelativePath(relPath, tracked)) {
    skipped.push({ path: targetPath, relPath, category, reason: 'tracked-git-entry' })
    return
  }
  if (category === 'dist' && !includeCurrentVersion && isCurrentVersionEntry(name, currentVersion)) {
    skipped.push({ path: targetPath, relPath, category, reason: 'current-version' })
    return
  }

  let newestMtimeMs
  try {
    newestMtimeMs = getRecursiveNewestMtimeMs(targetPath)
  } catch {
    skipped.push({ path: targetPath, relPath, category, reason: 'unreadable' })
    return
  }
  if (maxAgeDays > 0 && newestMtimeMs >= cutoffMs) {
    skipped.push({
      path: targetPath,
      relPath,
      category,
      reason: 'within-max-age',
      newestMtimeIso: new Date(newestMtimeMs).toISOString(),
    })
    return
  }

  const bytes = getEntryBytes(targetPath)
  if (!dryRun) {
    rmSync(targetPath, { recursive: true, force: true })
  }
  removed.push({
    path: targetPath,
    relPath,
    category,
    bytes,
    newestMtimeIso: new Date(newestMtimeMs).toISOString(),
  })
}

function removeDirIfEmpty(dirPath, dryRun, maxAgeDays = 0, origMtimeMs = 0, cutoffMs = Number.POSITIVE_INFINITY) {
  if (dryRun) return
  if (maxAgeDays > 0 && origMtimeMs >= cutoffMs) return
  try {
    const st = lstatSync(dirPath)
    if (!st.isSymbolicLink() && st.isDirectory() && readdirSync(dirPath).length === 0) {
      rmdirSync(dirPath)
    }
  } catch {
    // Ignore transient removal errors on empty container dirs.
  }
}

/**
 * Run stale/legacy artifact cleanup on `.tmp` and optionally `app/dsh-desktop-next/dist`.
 * @param {{
 *   cwd?: string,
 *   repoRoot?: string | null,
 *   stale?: boolean,
 *   dryRun?: boolean,
 *   includeDist?: boolean,
 *   includeCurrentVersion?: boolean,
 *   maxAgeDays?: number,
 *   nowMs?: number,
 * }} [options]
 */
export function cleanArtifacts(options = {}) {
  const cwd = resolve(options.cwd ?? process.cwd())
  const stale = options.stale === true
  const includeDist = options.includeDist === true || stale
  const maxAgeDays = options.maxAgeDays ?? (stale || includeDist ? 7 : 0)
  const dryRun = options.dryRun === true
  const includeCurrentVersion = options.includeCurrentVersion === true
  const nowMs = options.nowMs ?? Date.now()
  const cutoffMs = maxAgeDays > 0 ? nowMs - maxAgeDays * DAY_MS : Number.POSITIVE_INFINITY

  const multiDirMode = Boolean(options.repoRoot || stale || includeDist)
  const resolvedRoot = options.repoRoot
    ? resolve(options.repoRoot)
    : (multiDirMode ? (findRepoRoot(cwd) ?? cwd) : cwd)
  const rootCanonical = existsSync(resolvedRoot) ? realpathSync(resolvedRoot) : resolvedRoot

  const tmpCandidates = multiDirMode
    ? [join(resolvedRoot, '.tmp'), join(resolvedRoot, 'plugins', '.tmp')]
    : [join(cwd, '.tmp')]

  const seenTmp = new Set()
  const tmpDirs = []
  for (const dir of tmpCandidates) {
    if (!existsSync(dir)) continue
    let st
    try {
      st = lstatSync(dir)
    } catch {
      continue
    }
    if (st.isSymbolicLink() || !st.isDirectory()) continue
    const canon = realpathSync(dir)
    if (seenTmp.has(canon)) continue
    seenTmp.add(canon)
    tmpDirs.push(canon)
  }

  const tracked = collectTrackedRepoPaths(rootCanonical)
  const currentVersion = includeDist ? readCurrentDesktopVersion(rootCanonical) : null
  const removed = []
  const skipped = []

  const toRel = (absPath) => {
    const canonTarget = existsSync(dirname(absPath)) ? join(realpathSync(dirname(absPath)), basename(absPath)) : absPath
    const rel = relative(rootCanonical, canonTarget)
    if (!rel || rel.startsWith('..')) return null
    return rel.split(sep).join('/')
  }

  for (const tmpDir of tmpDirs) {
    for (const entry of readdirSync(tmpDir)) {
      const targetPath = join(tmpDir, entry)
      evaluateAndRemoveCandidate({
        targetPath,
        relPath: toRel(targetPath),
        category: 'tmp',
        maxAgeDays,
        cutoffMs,
        dryRun,
        currentVersion,
        includeCurrentVersion,
        tracked,
        removed,
        skipped,
      })
    }
  }

  if (includeDist) {
    const distDir = join(rootCanonical, 'app', 'dsh-desktop-next', 'dist')
    let distEntries = null
    try {
      const distSt = lstatSync(distDir)
      if (!distSt.isSymbolicLink() && distSt.isDirectory()) {
        distEntries = readdirSync(distDir)
      }
    } catch (error) {
      if (!error || error.code !== 'ENOENT') throw error
    }
    if (distEntries !== null) {
      for (const entry of distEntries) {
        const entryPath = join(distDir, entry)
        let st
        try {
          st = lstatSync(entryPath)
        } catch (error) {
          if (error && error.code === 'ENOENT') continue
          throw error
        }
        if (!st.isSymbolicLink() && st.isDirectory() && DIST_CHILD_CONTAINERS.has(entry)) {
          let children
          try {
            children = readdirSync(entryPath)
          } catch (error) {
            if (error && error.code === 'ENOENT') continue
            throw error
          }
          for (const child of children) {
            const childPath = join(entryPath, child)
            evaluateAndRemoveCandidate({
              targetPath: childPath,
              relPath: toRel(childPath),
              category: 'dist',
              maxAgeDays,
              cutoffMs,
              dryRun,
              currentVersion,
              includeCurrentVersion,
              tracked,
              removed,
              skipped,
            })
          }
          removeDirIfEmpty(entryPath, dryRun, maxAgeDays, st.mtimeMs, cutoffMs)
        } else if (!st.isSymbolicLink() && st.isDirectory() && entry === DIST_ARCH_CONTAINER) {
          let archEntries
          try {
            archEntries = readdirSync(entryPath)
          } catch (error) {
            if (error && error.code === 'ENOENT') continue
            throw error
          }
          for (const archEntry of archEntries) {
            const archPath = join(entryPath, archEntry)
            let archSt
            try {
              archSt = lstatSync(archPath)
            } catch (error) {
              if (error && error.code === 'ENOENT') continue
              throw error
            }
            if (!archSt.isSymbolicLink() && archSt.isDirectory()) {
              let children
              try {
                children = readdirSync(archPath)
              } catch (error) {
                if (error && error.code === 'ENOENT') continue
                throw error
              }
              for (const child of children) {
                const childPath = join(archPath, child)
                evaluateAndRemoveCandidate({
                  targetPath: childPath,
                  relPath: toRel(childPath),
                  category: 'dist',
                  maxAgeDays,
                  cutoffMs,
                  dryRun,
                  currentVersion,
                  includeCurrentVersion,
                  tracked,
                  removed,
                  skipped,
                })
              }
              removeDirIfEmpty(archPath, dryRun, maxAgeDays, archSt.mtimeMs, cutoffMs)
            } else {
              evaluateAndRemoveCandidate({
                targetPath: archPath,
                relPath: toRel(archPath),
                category: 'dist',
                maxAgeDays,
                cutoffMs,
                dryRun,
                currentVersion,
                includeCurrentVersion,
                tracked,
                removed,
                skipped,
              })
            }
          }
          removeDirIfEmpty(entryPath, dryRun, maxAgeDays, st.mtimeMs, cutoffMs)
        } else {
          evaluateAndRemoveCandidate({
            targetPath: entryPath,
            relPath: toRel(entryPath),
            category: 'dist',
            maxAgeDays,
            cutoffMs,
            dryRun,
            currentVersion,
            includeCurrentVersion,
            tracked,
            removed,
            skipped,
          })
        }
      }
    }
  }

  const bytesFreed = removed.reduce((sum, item) => sum + item.bytes, 0)
  return {
    dryRun,
    maxAgeDays,
    repoRoot: rootCanonical,
    currentVersion,
    removed,
    skipped,
    bytesFreed,
  }
}

function printHelp() {
  process.stdout.write(`Usage: node plugins/scripts/clean-tmp.mjs [options]

Without options, removes all ephemeral entries under <cwd>/.tmp (preserving AGENTS.md).

Options:
  --stale                    Clean >7-day entries in .tmp/, plugins/.tmp/, and old app/dsh-desktop-next/dist/
  --max-age-days <N>         Minimum age in days before removal (default: 7 for --stale/--include-dist, else 0)
  --include-dist             Include old app/dsh-desktop-next/dist/ build artifacts
  --include-current-version  Allow pruning dist/ artifacts matching current desktop package.json version when stale
  --repo-root <path>         Explicit repository root path
  --dry-run                  Report matching entries without deleting anything
  --json                     Print structured JSON summary
`)
}

const invokedPath = process.argv[1]
if (invokedPath !== undefined && resolve(invokedPath) === fileURLToPath(import.meta.url)) {
  const argv = process.argv.slice(2)
  let opts
  try {
    opts = parseCleanTmpArgs(argv)
  } catch (error) {
    process.stderr.write(`clean-tmp.mjs: ${error instanceof Error ? error.message : String(error)}\n`)
    process.exit(1)
  }

  if (opts.help) {
    printHelp()
    process.exit(0)
  }

  let summary
  try {
    summary = cleanArtifacts({
      cwd: process.cwd(),
      repoRoot: opts.repoRoot,
      stale: opts.stale,
      dryRun: opts.dryRun,
      includeDist: opts.includeDist,
      includeCurrentVersion: opts.includeCurrentVersion,
      maxAgeDays: opts.maxAgeDays,
    })
  } catch (error) {
    process.stderr.write(`clean-tmp.mjs: ${error instanceof Error ? error.message : String(error)}\n`)
    process.exit(1)
  }

  if (!opts.legacy) {
    if (opts.json) {
      process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`)
    } else {
      const actionLabel = summary.dryRun ? '[dry-run] Would remove' : 'Removed'
      process.stdout.write(
        `${actionLabel} ${summary.removed.length} artifact(s) (${formatBytesHuman(summary.bytesFreed)}), ` +
        `skipped ${summary.skipped.length} protected/recent entry(s) (maxAgeDays=${summary.maxAgeDays}` +
        `${summary.currentVersion ? `, currentVersion=${summary.currentVersion}` : ''}).\n`,
      )
      for (const item of summary.removed) {
        process.stdout.write(`  - [${item.category}] ${item.relPath ?? item.path} (${formatBytesHuman(item.bytes)})\n`)
      }
    }
  }
}
