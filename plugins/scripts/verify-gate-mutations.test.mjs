import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DEFAULT_MUTANTS, runMutationSuite } from './verify-gate-mutations.mjs'

test('runMutationSuite kills all 5 core gate semantic mutants with zero survivors', async () => {
  const report = await runMutationSuite(DEFAULT_MUTANTS)
  assert.equal(report.total, 5)
  assert.equal(report.killed, 5, JSON.stringify(report.results))
  assert.equal(report.survived, 0)
  assert.equal(report.errors, 0)
  assert.equal(report.ok, true)
  assert.equal(report.killRate, 1)
})

test('runMutationSuite fails closed when a weak probe lets a mutant survive', async () => {
  const tempRoot = mkdtempSync(join(tmpdir(), 'gate-mutant-weak-'))
  try {
    writeFileSync(join(tempRoot, 'sample.mjs'), 'export function guard() { return true }\n', 'utf8')
    const report = await runMutationSuite([
      {
        id: 'weak-probe-mutant',
        target: 'sample.mjs',
        find: 'return true',
        replace: 'return false',
        rewriteImports: [],
        async probe() {
          return true
        },
      },
    ], { rootDir: tempRoot })
    assert.equal(report.ok, false)
    assert.equal(report.survived, 1)
    assert.equal(report.killed, 0)
  } finally {
    rmSync(tempRoot, { recursive: true, force: true })
  }
})
