import assert from 'node:assert/strict'
import test from 'node:test'
import { classifyQualityGateChanges, planQualityGate } from './quality-gate-plan.mjs'
import { SHARD_NAMES } from './run-workspace-tests.mjs'

test('merge_group and non-PR events always run the full authoritative matrix', () => {
  for (const eventName of ['merge_group', 'workflow_dispatch', '']) {
    const plan = planQualityGate({ eventName, changedFiles: ['docs/guide.md'] })
    assert.equal(plan.runScriptRegressions, true)
    assert.deepEqual(plan.shards, [...SHARD_NAMES])
    assert.equal(plan.hasShards, true)
  }
})

test('single-plugin PR changes run only their owning shard without script-regressions', () => {
  const products = classifyQualityGateChanges(['plugins/plugins/omnimux-products/src/index.js'])
  assert.equal(products.runScriptRegressions, false)
  assert.deepEqual(products.shards, ['rest'])
  assert.equal(products.hasShards, true)

  const wf = classifyQualityGateChanges(['plugins/plugins/omnimux-workflow/src/canvas/i18n/dict.zh.ts'])
  assert.equal(wf.runScriptRegressions, false)
  assert.deepEqual(wf.shards, ['workflow', 'rest'])
  assert.equal(wf.hasShards, true)

  const bots = classifyQualityGateChanges(['plugins/plugins/omnimux-bots/src/host/index-http.js'])
  assert.equal(bots.runScriptRegressions, false)
  assert.deepEqual(bots.shards, ['hub', 'rest'])
  assert.equal(bots.hasShards, true)

  const market = classifyQualityGateChanges(['plugins/plugins/omnimux-market/src/index.js'])
  assert.equal(market.runScriptRegressions, false)
  assert.deepEqual(market.shards, ['hub', 'workflow', 'market-inspiration'])
  assert.equal(market.hasShards, true)

  const multi = classifyQualityGateChanges([
    'plugins/plugins/omnimux-bots/src/client/locales.js',
    'plugins/plugins/omnimux-workflow/src/shared/imageTools/registry.ts',
  ])
  assert.equal(multi.runScriptRegressions, false)
  assert.deepEqual(multi.shards, ['hub', 'workflow', 'rest'])
  assert.equal(multi.hasShards, true)
})

test('hub plugin source changes fan out to all plugin shards', () => {
  const plan = classifyQualityGateChanges(['plugins/plugins/omnimux/src/index.js'])
  assert.equal(plan.runScriptRegressions, false)
  assert.deepEqual(plan.shards, [...SHARD_NAMES])
  assert.equal(plan.hasShards, true)
})

test('shared packages, root lockfiles, and core runners fail closed to full matrix', () => {
  for (const path of [
    'plugins/packages/dsh-ui-kit/src/index.ts',
    'pnpm-lock.yaml',
    'package.json',
    'plugins/package.json',
    '.github/workflows/quality-gate.yml',
    'plugins/scripts/run-workspace-tests.mjs',
    'plugins/scripts/build-all.mjs',
    'plugins/scripts/style-dom-probe.test.mjs',
    'plugins/scripts/test-fixtures/style-dom-probe.mjs',
    'plugins/scripts/test-fixtures/dsh-primitives.mjs',
    'plugins/scripts/worktree-web-qa.mjs',
    'plugins/scripts/quality-gate-plan.mjs',
  ]) {
    const plan = classifyQualityGateChanges([path])
    assert.equal(plan.runScriptRegressions, true, path)
    assert.deepEqual(plan.shards, [...SHARD_NAMES], path)
    assert.equal(plan.hasShards, true, path)
  }
})

test('script changes trigger script-regressions without unrelated plugin shards', () => {
  for (const path of [
    'plugins/scripts/worktree.sh',
    'scripts/workspace-check.mjs',
    'app/scripts/desktop-e2e-plan.mjs',
    'app/config/plugin-tiers.json',
  ]) {
    const plan = classifyQualityGateChanges([path])
    assert.equal(plan.runScriptRegressions, true, path)
    assert.deepEqual(plan.shards, [], path)
    assert.equal(plan.hasShards, false, path)
  }
})

test('docs-only, specs, and unrelated app changes skip plugin shards and script-regressions', () => {
  const plan = classifyQualityGateChanges([
    'docs/subsystems.md',
    'specs/ci-workflow-efficiency-and-timeouts.spec.md',
    'AGENTS.md',
    'plugins/plugins/omnimux-workflow/README.md',
    'plugins/plugins/omnimux-workflow/docs/architecture.md',
    '.github/workflows/release.yml',
    'app/dsh-desktop-next/src/main/index.ts',
  ])
  assert.equal(plan.runScriptRegressions, false)
  assert.deepEqual(plan.shards, [])
  assert.equal(plan.hasShards, false)
})

test('invalid SHAs, empty diffs, and unrecognized top-level paths fail closed to full matrix', () => {
  const badSha = planQualityGate({ eventName: 'pull_request', baseSha: 'not-a-sha', headSha: 'HEAD' })
  assert.equal(badSha.runScriptRegressions, true)
  assert.deepEqual(badSha.shards, [...SHARD_NAMES])

  const empty = classifyQualityGateChanges([])
  assert.equal(empty.runScriptRegressions, true)
  assert.deepEqual(empty.shards, [...SHARD_NAMES])

  const blank = classifyQualityGateChanges(['   ', ''])
  assert.equal(blank.runScriptRegressions, true)
  assert.deepEqual(blank.shards, [...SHARD_NAMES])

  const unknown = classifyQualityGateChanges(['some-new-root-dir/file.txt'])
  assert.equal(unknown.runScriptRegressions, true)
  assert.deepEqual(unknown.shards, [...SHARD_NAMES])
})
