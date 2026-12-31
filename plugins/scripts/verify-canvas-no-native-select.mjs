#!/usr/bin/env node
/**
 * scripts/verify-canvas-no-native-select.mjs
 * Zero-net-increase ratchet gate banning newly introduced native `<select>`
 * elements under `plugins/plugins/omnimux-workflow/src/canvas/` (DESIGN.md UI01).
 *
 * Usage:
 *   node scripts/verify-canvas-no-native-select.mjs
 *   node scripts/verify-canvas-no-native-select.mjs --diff --base <ref> [--head <ref>] [--root <dir>] [--json]
 *
 * Exit codes:
 *   inventory mode: 0 (reports legacy debt per file)
 *   --diff mode:    0 (zero net increase), 1 (new native <select> added), 2 (invalid CLI or git error)
 */

import { spawnSync } from 'node:child_process'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const CANVAS_ROOT_REL = 'plugins/plugins/omnimux-workflow/src/canvas'
const CANVAS_TARGET_RE = /^plugins\/plugins\/omnimux-workflow\/src\/canvas\/.*\.(?:tsx|jsx|ts|js)$/
const CANVAS_EXCLUDED_DIR_RE = /(?:^|\/)(?:__tests__|tests|fixtures|test-mocks|lib|dist|dist-harness|node_modules)(?:\/|$)/
const CANVAS_TEST_FILE_RE = /\.(?:test|spec)\.[^/]+$/i
const NATIVE_SELECT_RE = /<select\b/g

function cleanGitEnv() {
  const env = { ...process.env }
  for (const key of Object.keys(env)) {
    if (key.startsWith('GIT_')) delete env[key]
  }
  return env
}

function normalizePath(raw) {
  return String(raw ?? '').replace(/\\/g, '/').replace(/^\.\//, '')
}

export function isCanvasSelectTarget(relPath) {
  const rel = normalizePath(relPath)
  if (!CANVAS_TARGET_RE.test(rel)) return false
  if (CANVAS_EXCLUDED_DIR_RE.test(rel)) return false
  if (CANVAS_TEST_FILE_RE.test(rel)) return false
  return true
}

function stripBlockCommentsPreserveLines(content) {
  return String(content ?? '').replace(/\/\*[\s\S]*?\*\//g, (match) => match.replace(/[^\n]/g, ' '))
}

/**
 * Find native `<select` JSX/HTML tag occurrences while skipping comments and explicit `exempt-ui01` lines.
 * @param {string} content
 * @returns {Array<{ line: number, snippet: string }>}
 */
export function findNativeSelectHits(content) {
  if (!content || typeof content !== 'string') return []
  const cleaned = stripBlockCommentsPreserveLines(content)
  const lines = cleaned.split('\n')
  const rawLines = content.split('\n')
  const hits = []
  for (let i = 0; i < lines.length; i += 1) {
    const lineText = lines[i]
    const rawLine = rawLines[i] ?? lineText
    const trimmed = lineText.trim()
    if (!trimmed || trimmed.startsWith('//') || trimmed.startsWith('*')) continue
    if (rawLine.includes('exempt-ui01')) continue
    NATIVE_SELECT_RE.lastIndex = 0
    while (NATIVE_SELECT_RE.exec(lineText) !== null) {
      hits.push({ line: i + 1, snippet: rawLine.trim() })
    }
  }
  return hits
}

function runGit(root, args) {
  return spawnSync('git', ['-C', root, '-c', 'core.quotepath=false', ...args], {
    encoding: 'utf8',
    env: cleanGitEnv(),
    maxBuffer: 32 * 1024 * 1024,
  })
}

function resolveRepoRoot(startDir) {
  const res = runGit(startDir, ['rev-parse', '--show-toplevel'])
  if (res.error || res.status !== 0) {
    throw new Error(`Unable to resolve git repository root from ${startDir}`)
  }
  return String(res.stdout).trim()
}

function resolveMergeBase(repoRoot, base, head) {
  const res = runGit(repoRoot, ['merge-base', base, head])
  if (res.error || res.status !== 0) {
    const detail = String(res.stderr || res.stdout || res.error?.message || 'git merge-base failed').trim()
    throw new Error(`git merge-base failed for ${base}..${head}: ${detail}`)
  }
  return String(res.stdout).trim()
}

function readBlobAtRef(repoRoot, ref, relPath) {
  const res = runGit(repoRoot, ['show', `${ref}:${relPath}`])
  if (!res.error && res.status === 0) {
    return String(res.stdout)
  }
  const stderr = String(res.stderr || '')
  if (/does not exist in|exists on disk, but not in|path .* not found/i.test(stderr)) {
    return ''
  }
  const detail = String(stderr || res.stdout || res.error?.message || 'git show failed').trim()
  throw new Error(`git show failed for ${ref}:${relPath}: ${detail}`)
}

function walkCanvasFiles(dir, repoRoot, out = []) {
  if (!statSync(dir, { throwIfNoEntry: false })?.isDirectory()) return out
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      if (['node_modules', 'lib', 'dist', 'dist-harness', 'tests', '__tests__', 'fixtures', 'test-mocks', '.git'].includes(entry.name)) {
        continue
      }
      walkCanvasFiles(full, repoRoot, out)
    } else if (entry.isFile()) {
      const rel = normalizePath(relative(repoRoot, full))
      if (isCanvasSelectTarget(rel)) out.push(rel)
    }
  }
  return out
}

export function parseArgs(argv = process.argv.slice(2)) {
  const options = {
    diff: false,
    base: '',
    head: 'HEAD',
    root: process.cwd(),
    json: false,
  }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    const next = () => {
      if (argv[i + 1] === undefined || argv[i + 1].startsWith('--')) {
        throw new Error(`Missing value for ${arg}`)
      }
      i += 1
      return argv[i]
    }
    if (arg === '--diff') options.diff = true
    else if (arg === '--base') options.base = next()
    else if (arg === '--head') options.head = next()
    else if (arg === '--root') options.root = resolve(next())
    else if (arg === '--json') options.json = true
    else throw new Error(`Unknown argument: ${arg}`)
  }
  if (options.diff && !options.base) {
    throw new Error('--diff requires --base <ref>')
  }
  return options
}

export function runInventory(repoRoot) {
  const canvasDir = join(repoRoot, CANVAS_ROOT_REL)
  const files = walkCanvasFiles(canvasDir, repoRoot).sort()
  const entries = []
  let totalHits = 0
  for (const rel of files) {
    const content = readFileSync(join(repoRoot, rel), 'utf8')
    const hits = findNativeSelectHits(content)
    if (hits.length > 0) {
      entries.push({ path: rel, count: hits.length, lines: hits.map((h) => h.line) })
      totalHits += hits.length
    }
  }
  return { mode: 'inventory', scannedFiles: files.length, totalHits, files: entries }
}

export function runDiffCheck(repoRoot, { base, head = 'HEAD' }) {
  const effectiveBase = resolveMergeBase(repoRoot, base, head)
  const diffRes = runGit(repoRoot, ['diff', '--name-only', '--diff-filter=ACMR', `${effectiveBase}..${head}`])
  if (diffRes.error || diffRes.status !== 0) {
    const detail = String(diffRes.stderr || diffRes.stdout || diffRes.error?.message || 'git diff failed').trim()
    throw new Error(`git diff failed: ${detail}`)
  }
  const touchedFiles = String(diffRes.stdout)
    .split('\n')
    .map(normalizePath)
    .filter(isCanvasSelectTarget)
    .sort()

  const violations = []
  let beforeTotal = 0
  let afterTotal = 0
  for (const rel of touchedFiles) {
    const beforeHits = findNativeSelectHits(readBlobAtRef(repoRoot, effectiveBase, rel))
    const afterHits = findNativeSelectHits(readBlobAtRef(repoRoot, head, rel))
    beforeTotal += beforeHits.length
    afterTotal += afterHits.length
    if (afterHits.length > beforeHits.length) {
      const addedCount = afterHits.length - beforeHits.length
      const reportedHits = afterHits.slice(-addedCount)
      for (const hit of reportedHits) {
        violations.push({
          ruleCode: 'UI01-CANVAS-SELECT',
          path: rel,
          line: hit.line,
          snippet: hit.snippet,
          beforeCount: beforeHits.length,
          afterCount: afterHits.length,
          message:
            `[UI01-CANVAS-SELECT] ${rel}:${hit.line} — Native <select> is forbidden in canvas UI (DESIGN.md §6.2/§6.3). Use CustomSelect from src/canvas/ui instead.`,
        })
      }
    }
  }

  return {
    mode: 'diff',
    base,
    head,
    scannedFiles: touchedFiles.length,
    beforeTotal,
    afterTotal,
    violations,
    ok: violations.length === 0,
  }
}

export function main(argv = process.argv.slice(2)) {
  let options
  try {
    options = parseArgs(argv)
  } catch (err) {
    console.error(`[verify-canvas-no-native-select] ${err.message}`)
    return 2
  }

  let repoRoot
  try {
    repoRoot = resolveRepoRoot(options.root)
  } catch (err) {
    console.error(`[verify-canvas-no-native-select] ${err.message}`)
    return 2
  }

  if (!options.diff) {
    const report = runInventory(repoRoot)
    if (options.json) {
      console.log(JSON.stringify(report, null, 2))
    } else {
      console.log(`verify-canvas-no-native-select (inventory): ${report.totalHits} legacy <select> hit(s) across ${report.files.length}/${report.scannedFiles} file(s).`)
      for (const entry of report.files) {
        console.log(`  ${entry.path} (${entry.count}): lines ${entry.lines.join(', ')}`)
      }
    }
    return 0
  }

  let report
  try {
    report = runDiffCheck(repoRoot, options)
  } catch (err) {
    console.error(`[verify-canvas-no-native-select] ${err.message}`)
    return 2
  }

  if (options.json) {
    console.log(JSON.stringify(report, null, 2))
  } else if (report.ok) {
    console.log(
      `PASS verify-canvas-no-native-select: ${report.scannedFiles} canvas file(s) checked, 0 newly added native <select> (${report.beforeTotal} -> ${report.afterTotal}).`,
    )
  } else {
    console.error(`FAIL verify-canvas-no-native-select: ${report.violations.length} newly added native <select> violation(s):`)
    for (const v of report.violations) {
      console.error(`  ${v.message}`)
      console.error(`    ${v.snippet}`)
    }
    console.error('Fix: Replace native <select> with CustomSelect from plugins/plugins/omnimux-workflow/src/canvas/ui (DESIGN.md).')
  }
  return report.ok ? 0 : 1
}

const isMain = Boolean(process.argv[1]) && import.meta.url === pathToFileURL(resolve(process.argv[1])).href
if (isMain) {
  process.exit(main())
}
