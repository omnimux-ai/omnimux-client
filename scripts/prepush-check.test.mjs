import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { buildGatePlan, formatSummary, main, parseArgs, runPrepushChecks } from './prepush-check.mjs'

const REPO_ROOT = fileURLToPath(new URL('..', import.meta.url))

test('parseArgs handles defaults, supported flags, and rejects unknown or incomplete options', () => {
  assert.deepEqual(parseArgs([]), {
    base: 'origin/main',
    head: 'HEAD',
    strictResearch: false,
    fixLock: false,
    json: false,
  })
  assert.deepEqual(
    parseArgs(['--base', 'abc123', '--head', 'def456', '--strict-research', '--fix-lock', '--json']),
    { base: 'abc123', head: 'def456', strictResearch: true, fixLock: true, json: true },
  )
  assert.throws(() => parseArgs(['--base']), /missing value/)
  assert.throws(() => parseArgs(['--head', '--json']), /missing value/)
  assert.throws(() => parseArgs(['--nope']), /unknown argument/)
})

test('buildGatePlan covers every fast pre-push gate and references existing scripts', () => {
  const plan = buildGatePlan({ base: 'origin/main', head: 'HEAD', strictResearch: false })
  const ids = plan.map(item => item.id)
  for (const required of [
    'git-diff-check',
    'workspace-check',
    'desktop-version-sync',
    'release-guards',
    'test-standard-declarations',
    'fix-regression-test',
    'decision-research',
    'silent-catch-diff',
    'canvas-no-native-select-diff',
    'tracked-media-diff',
    'doc-lint',
    'plugin-agent-tools',
    'agent-tools-schema-lint',
    'static:verify-local-cli-acp-contract',
    'agents-and-governance',
  ]) {
    assert.ok(ids.includes(required), `missing required gate: ${required}`)
  }
  const research = plan.find(item => item.id === 'decision-research')
  assert.ok(research.args.includes('--warn-only'))
  const strictResearch = buildGatePlan({ strictResearch: true }).find(item => item.id === 'decision-research')
  assert.equal(strictResearch.args.includes('--warn-only'), false)

  for (const gate of plan) {
    if (gate.command !== process.execPath) continue
    for (const arg of gate.args) {
      if (arg.endsWith('.mjs')) {
        assert.ok(existsSync(resolve(REPO_ROOT, gate.cwd, arg)), `missing script for ${gate.id}: ${gate.cwd}/${arg}`)
      }
    }
  }
})

test('runPrepushChecks collects all failures without short-circuiting and warns on dirty worktree', () => {
  let tick = 0
  const calls = []
  const summary = runPrepushChecks(
    { base: 'origin/main', head: 'HEAD' },
    {
      root: REPO_ROOT,
      now: () => { tick += 100; return tick },
      execCommand: (command, args) => {
        if (command === 'git' && args[0] === 'status') {
          return { status: 0, stdout: ' M AGENTS.md\n', stderr: '' }
        }
        calls.push(args.join(' '))
        if (args.includes('scripts/workspace-check.mjs')) {
          return { status: 1, stdout: '', stderr: 'bundle-lock: bundle.lock.json is retired and must not exist at repository root; delete it' }
        }
        if (args.includes('scripts/doc-lint.mjs')) {
          return { status: 1, stdout: 'broken link', stderr: '' }
        }
        return { status: 0, stdout: 'ok', stderr: '' }
      },
    },
  )
  assert.equal(summary.ok, false)
  assert.equal(summary.dirtyWorktree, true)
  assert.equal(summary.failedCount, 2)
  assert.equal(calls.length, buildGatePlan().length)
  const text = formatSummary(summary)
  assert.match(text, /WARN: Working tree has uncommitted changes/)
  assert.match(text, /FAIL workspace-check/)
  assert.match(text, /FAIL doc-lint/)
  assert.match(text, /remove retired root bundle\.lock\.json/)
})

test('runPrepushChecks --fix-lock refreshes stale dsh-version.json and re-checks', () => {
  let checks = 0
  let regenerated = false
  const summary = runPrepushChecks(
    { base: 'origin/main', head: 'HEAD', fixLock: true },
    {
      root: REPO_ROOT,
      execCommand: (command, args) => {
        if (command === 'git' && args[0] === 'status') return { status: 0, stdout: '', stderr: '' }
        if (args.includes('scripts/dsh-version.mjs')) {
          regenerated = true
          return { status: 0, stdout: 'wrote dsh-version.json', stderr: '' }
        }
        if (args.includes('scripts/workspace-check.mjs')) {
          checks += 1
          return checks === 1
            ? { status: 1, stdout: '', stderr: 'dsh-version: dsh-version.json is stale' }
            : { status: 0, stdout: 'OK', stderr: '' }
        }
        return { status: 0, stdout: 'ok', stderr: '' }
      },
    },
  )
  assert.equal(regenerated, true)
  assert.equal(checks, 2)
  assert.equal(summary.fixedLock, true)
  assert.equal(summary.ok, true)
})

test('main maps pass, fail, and bad CLI flags to exit codes 0, 1, and 2', () => {
  const chunks = []
  const origWrite = process.stdout.write
  process.stdout.write = chunk => { chunks.push(String(chunk)); return true }
  try {
    const pass = main(['--json'], {
      root: REPO_ROOT,
      execCommand: (command, args) => (
        command === 'git' && args[0] === 'status'
          ? { status: 0, stdout: '', stderr: '' }
          : { status: 0, stdout: 'ok', stderr: '' }
      ),
    })
    assert.equal(pass, 0)
    assert.equal(JSON.parse(chunks.join('')).ok, true)

    chunks.length = 0
    const fail = main(['--json'], {
      root: REPO_ROOT,
      execCommand: (command, args) => (
        command === 'git' && args[0] === 'status'
          ? { status: 0, stdout: '', stderr: '' }
          : args.includes('scripts/doc-lint.mjs')
            ? { status: 1, stdout: '', stderr: 'bad doc' }
            : { status: 0, stdout: 'ok', stderr: '' }
      ),
    })
    assert.equal(fail, 1)
    assert.equal(JSON.parse(chunks.join('')).failedCount, 1)
  } finally {
    process.stdout.write = origWrite
  }
  assert.equal(main(['--unknown']), 2)
})
