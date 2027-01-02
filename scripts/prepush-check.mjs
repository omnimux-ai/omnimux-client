#!/usr/bin/env node
/**
 * Local pre-push gate aggregating the fast checks that account for most
 * first-push CI failures (workspace metadata / retired bundle.lock.json, declaration closures,
 * fix-regression entries, diff ratchets, doc drift, static repo gates,
 * and governance inventory).
 *
 * Usage:
 *   node scripts/prepush-check.mjs [--base <ref>] [--head <ref>] [--strict-research] [--fix-lock] [--json]
 */
import { spawnSync } from 'node:child_process'
import { existsSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const REPO_ROOT = fileURLToPath(new URL('..', import.meta.url))

export const STATIC_REPO_GATES = Object.freeze([
  'scripts/verify-plugin-boundaries.mjs',
  'scripts/verify-bilingual-docs.mjs',
  'scripts/verify-dsw-tokens.mjs',
  'scripts/verify-next-shell-selectors.mjs',
  'scripts/verify-message-source-kinds.mjs',
  'scripts/verify-license-consistency.mjs',
  'scripts/verify-local-cli-acp-contract.mjs',
  'scripts/verify-no-cycles.mjs',
  'scripts/i18n-lint.mjs',
  'scripts/check-tracked-artifacts.mjs',
])

export function parseArgs(argv = process.argv.slice(2)) {
  const options = {
    base: 'origin/main',
    head: 'HEAD',
    strictResearch: false,
    fixLock: false,
    json: false,
  }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    const next = () => {
      if (argv[i + 1] === undefined || argv[i + 1].startsWith('--')) {
        throw new Error(`missing value for ${arg}`)
      }
      i += 1
      return argv[i]
    }
    if (arg === '--base') options.base = next()
    else if (arg === '--head') options.head = next()
    else if (arg === '--strict-research') options.strictResearch = true
    else if (arg === '--fix-lock') options.fixLock = true
    else if (arg === '--json') options.json = true
    else throw new Error(`unknown argument: ${arg}`)
  }
  return options
}

export function buildGatePlan({ base = 'origin/main', head = 'HEAD', strictResearch = false } = {}) {
  const decisionArgs = ['scripts/verify-decision-research.mjs', '.', base, '--head', head]
  if (!strictResearch) decisionArgs.push('--warn-only')

  return [
    {
      id: 'git-diff-check',
      cwd: '.',
      command: 'git',
      args: ['diff', '--check', `${base}...${head}`],
      hint: 'Remove trailing whitespace or conflict markers reported by git diff --check.',
    },
    {
      id: 'workspace-check',
      cwd: '.',
      command: process.execPath,
      args: ['scripts/workspace-check.mjs', '--check'],
      hint: 'Fix workspace metadata errors (remove retired root bundle.lock.json, refresh dsh-version.json via `node scripts/dsh-version.mjs`, or fix desktop plugin link specs).',
    },
    {
      id: 'desktop-version-sync',
      cwd: 'app',
      command: process.execPath,
      args: ['scripts/verify-version.mjs'],
      hint: 'Keep app/package.json and app/dsh-desktop-next/package.json versions synchronized.',
    },
    {
      id: 'release-guards',
      cwd: 'app',
      command: process.execPath,
      args: [
        '--test',
        'scripts/plugin-tiers.test.mjs',
        'scripts/r2-publish-plan.test.mjs',
        'scripts/verify-version-advance.test.mjs',
        'scripts/verify-version.test.mjs',
        'scripts/build-release-metadata.test.mjs',
        'scripts/sign-release-manifest.test.mjs',
        'scripts/release-loopback-drill.test.mjs',
        'scripts/release-ctl.test.mjs',
      ],
      hint: 'Fix failing release, tier, update-guard, loopback-drill, or release-ctl tests under app/scripts/.',
    },
    {
      id: 'test-standard-declarations',
      cwd: 'plugins',
      command: process.execPath,
      args: ['scripts/verify-test-standard-declarations.mjs', '.', base],
      hint: 'Add newly introduced declarations in specs/<task>.spec.md under `## 旧标准变更` (or revert weakened assertions).',
    },
    {
      id: 'fix-regression-test',
      cwd: 'plugins',
      command: process.execPath,
      args: ['scripts/verify-fix-regression-test.mjs', '.', base, '--head', head],
      hint: 'Add a regression verification record or explicit waiver in specs/*.md for fix changes.',
    },
    {
      id: 'decision-research',
      cwd: 'plugins',
      command: process.execPath,
      args: decisionArgs,
      hint: 'Complete the `## 开源对标与方案决策` section in specs/<task>.spec.md for L2 changes.',
    },
    {
      id: 'silent-catch-diff',
      cwd: 'plugins',
      command: process.execPath,
      args: ['scripts/verify-silent-catch.mjs', '--diff', '--base', base, '--head', head],
      hint: 'Handle or explicitly justify any newly added empty/comment-only catch blocks.',
    },
    {
      id: 'canvas-no-native-select-diff',
      cwd: 'plugins',
      command: process.execPath,
      args: ['scripts/verify-canvas-no-native-select.mjs', '--diff', '--base', base, '--head', head],
      hint: 'Replace newly added native <select> in omnimux-workflow/src/canvas/ with CustomSelect from src/canvas/ui (DESIGN.md).',
    },
    {
      id: 'tracked-media-diff',
      cwd: 'plugins',
      command: process.execPath,
      args: ['scripts/verify-tracked-media.mjs', '--diff', '--base', base, '--head', head],
      hint: 'Remove newly tracked binary media files; attach evidence via PR comments or CDN instead.',
    },
    {
      id: 'doc-lint',
      cwd: 'plugins',
      command: process.execPath,
      args: ['scripts/doc-lint.mjs', '--base', base, '--head', head],
      hint: 'Fix broken links or frontmatter issues reported by doc-lint.',
    },
    {
      id: 'plugin-agent-tools',
      cwd: 'plugins',
      command: process.execPath,
      args: ['scripts/verify-plugin-agent-tools.mjs', '--base', base, '--head', head],
      hint: 'Keep tool registrations aligned with plugins/docs/contracts/plugin-agent-tools-inventory.md.',
    },
    {
      id: 'agent-tools-schema-lint',
      cwd: 'plugins',
      command: process.execPath,
      args: ['--test', 'scripts/agent-tools-suite/schema-lint.test.mjs'],
      hint: 'Fix JSON Schema / enum contract lint failures in plugins/scripts/agent-tools-suite/schema-lint.test.mjs.',
    },
    ...STATIC_REPO_GATES.map(scriptPath => ({
      id: `static:${scriptPath.replace(/^scripts\/|\.mjs$/g, '')}`,
      cwd: 'plugins',
      command: process.execPath,
      args: [scriptPath],
      hint: `Resolve errors reported by plugins/${scriptPath}.`,
    })),
    {
      id: 'agents-and-governance',
      cwd: 'plugins',
      command: process.execPath,
      args: ['--test', 'scripts/verify-agents-md.test.mjs', 'scripts/verify-governance-registry.test.mjs'],
      hint: 'Keep AGENTS.md within budget/valid links and register scripts accurately in plugins/scripts/governance-manifest.json.',
    },
  ]
}

function defaultExec(command, args, { cwd }) {
  const result = spawnSync(command, args, {
    cwd,
    env: { ...process.env },
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
  })
  return {
    status: result.error ? 1 : (result.status ?? 1),
    stdout: String(result.stdout || ''),
    stderr: String(result.stderr || (result.error ? result.error.message : '')),
  }
}

function checkDirtyWorktree(root, execCommand) {
  const status = execCommand('git', ['status', '--porcelain'], { cwd: root })
  return status.status === 0 && status.stdout.trim().length > 0
}

function tail(text, limit = 800) {
  const trimmed = String(text || '').trim()
  if (trimmed.length <= limit) return trimmed
  return trimmed.slice(-limit)
}

export function runPrepushChecks(options = {}, deps = {}) {
  const root = deps.root || REPO_ROOT
  const execCommand = deps.execCommand || defaultExec
  const now = deps.now || (() => Date.now())
  const startedAt = now()
  const plan = buildGatePlan(options)
  const dirty = checkDirtyWorktree(root, execCommand)
  const results = []
  let fixedLock = false

  for (const gate of plan) {
    const gateStart = now()
    const cwd = resolve(root, gate.cwd)
    let res = execCommand(gate.command, gate.args, { cwd })
    if (
      gate.id === 'workspace-check'
      && options.fixLock
      && res.status !== 0
    ) {
      const combined = `${res.stdout}\n${res.stderr}`
      let touched = false
      if (/bundle\.lock\.json is retired/i.test(combined)) {
        const retiredLock = join(root, 'bundle.lock.json')
        if (existsSync(retiredLock)) {
          rmSync(retiredLock, { force: true })
          touched = true
        }
      }
      if (/dsh-version/i.test(combined)) {
        const fixDsh = execCommand(process.execPath, ['scripts/dsh-version.mjs'], { cwd: root })
        if (fixDsh.status === 0) touched = true
      }
      if (touched) {
        fixedLock = true
        res = execCommand(gate.command, gate.args, { cwd })
      }
    }
    const passed = res.status === 0
    results.push({
      id: gate.id,
      passed,
      status: res.status,
      durationMs: now() - gateStart,
      hint: passed ? '' : gate.hint,
      outputTail: passed ? '' : tail(`${res.stdout}\n${res.stderr}`),
    })
  }

  const failed = results.filter(item => !item.passed)
  return {
    ok: failed.length === 0,
    base: options.base || 'origin/main',
    head: options.head || 'HEAD',
    strictResearch: Boolean(options.strictResearch),
    dirtyWorktree: dirty,
    fixedLock,
    totalDurationMs: now() - startedAt,
    passedCount: results.length - failed.length,
    failedCount: failed.length,
    results,
  }
}

export function formatSummary(summary) {
  const lines = []
  if (summary.dirtyWorktree) {
    lines.push('WARN: Working tree has uncommitted changes; committed-range gates inspect HEAD.')
  }
  if (summary.fixedLock) {
    lines.push('INFO: Cleaned retired root bundle.lock.json or refreshed dsh-version.json via --fix-lock; stage the changes before pushing.')
  }
  for (const item of summary.results) {
    const sec = (item.durationMs / 1000).toFixed(1)
    lines.push(`${item.passed ? 'PASS' : 'FAIL'} ${item.id} (${sec}s)`)
    if (!item.passed) {
      if (item.outputTail) {
        for (const line of item.outputTail.split('\n')) lines.push(`  | ${line}`)
      }
      if (item.hint) lines.push(`  -> ${item.hint}`)
    }
  }
  const totalSec = (summary.totalDurationMs / 1000).toFixed(1)
  lines.push(
    `\nprepush-check: ${summary.passedCount}/${summary.results.length} passed (${summary.failedCount} failed, ${totalSec}s)`,
  )
  return lines.join('\n')
}

export function main(argv = process.argv.slice(2), deps = {}) {
  let options
  try {
    options = parseArgs(argv)
  } catch (error) {
    process.stderr.write(`prepush-check: ${error.message}\n`)
    return 2
  }
  const summary = runPrepushChecks(options, deps)
  if (options.json) process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`)
  else process.stdout.write(`${formatSummary(summary)}\n`)
  return summary.ok ? 0 : 1
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  process.exitCode = main()
}
