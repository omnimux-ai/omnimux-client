import assert from 'node:assert/strict'
import { test } from 'node:test'
import { planGoldenRun, routeGoldenChanges } from './desktop-e2e-plan.mjs'

const golden = 'app/dsh-desktop-next/e2e/golden'
const onboarding = '01-fresh-onboarding-login.spec.ts'
const crash = '09-host-crash-restart.spec.ts'
const known = [onboarding, crash, 'non-executable-name (example).spec.ts']
const full = { lane: 'full', specs: [] }

test('skips recognized docs, specs, demos, non-desktop workflows, governance scripts, and plugin unit tests', () => {
  assert.deepEqual(routeGoldenChanges([
    'README.md',
    'AGENTS.md',
    'LESSONS.md',
    'docs/guides/desktop.md',
    'specs/issue-521.spec.md',
    'app/docs/desktop-acceptance.md',
    'plugins/docs/contracts/example.md',
    'plugins/plugins/omnimux/README.md',
    'ui-demo/preview.html',
    '.github/workflows/quality-gate.yml',
    'scripts/prepush-check.mjs',
    'plugins/scripts/pr-wait.mjs',
    'plugins/scripts/governance-manifest.json',
    'plugins/scripts/lib/git-changed-files.mjs',
    'plugins/plugins/omnimux/src/client/sample.test.js',
  ], known), { lane: 'skip', specs: [] })
  for (const path of [
    'docs/example.yml',
    'plugins/plugins/omnimux/skills/example/SKILL.md',
    'scripts/prepare-local-plugins.mjs',
    'scripts/verify-plugin-builds.mjs',
    'scripts/desktop-plugin-specs.mjs',
    'plugins/scripts/build-all.mjs',
    'plugins/scripts/omnimux.mjs',
  ]) {
    assert.deepEqual(routeGoldenChanges(['README.md', path], known), full, path)
  }
})

test('routes exact current Golden specs, deduplicates them and sorts the selectors', () => {
  assert.deepEqual(routeGoldenChanges([
    `${golden}/${crash}`, 'README.zh-CN.md', `${golden}/${onboarding}`, `${golden}/${crash}`,
  ], known), {
    lane: 'specs',
    specs: [`e2e/golden/${onboarding}`, `e2e/golden/${crash}`],
  })
})

test('uses the full suite for assembly inputs, shared helpers, deleted specs and unrecognized paths', () => {
  for (const path of [
    'app/yarn.lock',
    'pnpm-lock.yaml',
    'app/deepseek-harness',
    'app/config/plugin-tiers.json',
    'scripts/prepare-local-plugins.mjs',
    'plugins/plugins/omnimux/src/index.js',
    'app/dsh-desktop-next/e2e/support/scripted-gateway.ts',
    `${golden}/deleted-old-name.spec.ts`,
    `${golden}/non-executable-name (example).spec.ts`,
    'unrecognized-input',
  ]) {
    assert.deepEqual(routeGoldenChanges([`${golden}/${onboarding}`, path], known), full, path)
  }
})

test('missing or unsafe comparison bases and non-PR events select the full suite', () => {
  for (const plan of [routeGoldenChanges([], known), routeGoldenChanges(null, known),
    planGoldenRun({ event: 'pull_request' }), planGoldenRun({ event: 'pull_request', base: '--not-a-ref' }),
    planGoldenRun({ event: 'push' }), planGoldenRun({ event: 'workflow_dispatch' }),
    planGoldenRun({ event: 'schedule' })]) {
    assert.deepEqual(plan, full)
  }
})

test('routes general desktop changes to core specs and bots flow edits to affected parity specs', () => {
  const coreSpecs = [
    '01-fresh-onboarding-login.spec.ts',
    '02-first-chat-and-persistence.spec.ts',
    '03-nav-rail-fullscreen-and-drag.spec.ts',
    'core-preview-stages.spec.ts',
    'host-crash-recovery.spec.ts',
    'internal-plugin-records.spec.ts',
    'legacy-profile-upgrade.spec.ts',
    'market-lifecycle.spec.ts',
    'product-media-tools.spec.ts',
  ]
  const botsSpecs = [
    '04-bots-m1-parity.spec.ts',
    '05-bots-m2-parity.spec.ts',
    '06-bots-m3-parity.spec.ts',
    '07-bots-m4-parity.spec.ts',
    '08-bots-m5-parity.spec.ts',
    '09-bots-m6-parity.spec.ts',
  ]
  const allKnown = [...coreSpecs, ...botsSpecs]
  const coreExpected = { lane: 'specs', specs: coreSpecs.map(s => `e2e/golden/${s}`).sort() }

  for (const path of [
    'app/dsh-desktop-next/src/main.ts',
    'app/yarn.lock',
    'app/patches/foo.patch',
    'pnpm-lock.yaml',
    'scripts/prepare-local-plugins.mjs',
    '.github/workflows/desktop-e2e.yml',
    'plugins/plugins/omnimux/src/index.js',
  ]) {
    assert.deepEqual(routeGoldenChanges([path], allKnown), coreExpected, path)
  }

  assert.deepEqual(
    routeGoldenChanges(['app/dsh-desktop-next/e2e/support/bots-m2-flow.ts'], allKnown),
    { lane: 'specs', specs: ['e2e/golden/05-bots-m2-parity.spec.ts', 'e2e/golden/06-bots-m3-parity.spec.ts', 'e2e/golden/07-bots-m4-parity.spec.ts'] },
  )
  assert.deepEqual(
    routeGoldenChanges(['app/dsh-desktop-next/e2e/support/bots-m3-flow.ts'], allKnown),
    { lane: 'specs', specs: ['e2e/golden/06-bots-m3-parity.spec.ts'] },
  )
  assert.deepEqual(
    routeGoldenChanges(['app/dsh-desktop-next/e2e/support/bots-m4-flow.ts'], allKnown),
    { lane: 'specs', specs: ['e2e/golden/07-bots-m4-parity.spec.ts', 'e2e/golden/08-bots-m5-parity.spec.ts', 'e2e/golden/09-bots-m6-parity.spec.ts'] },
  )
  assert.deepEqual(
    routeGoldenChanges(['app/dsh-desktop-next/e2e/support/bots-m5-flow.ts'], allKnown),
    { lane: 'specs', specs: ['e2e/golden/08-bots-m5-parity.spec.ts'] },
  )
  assert.deepEqual(
    routeGoldenChanges(['app/dsh-desktop-next/e2e/support/bots-m6-flow.ts'], allKnown),
    { lane: 'specs', specs: ['e2e/golden/09-bots-m6-parity.spec.ts'] },
  )
  assert.deepEqual(
    routeGoldenChanges(['app/dsh-desktop-next/src/main.ts', 'app/dsh-desktop-next/e2e/support/bots-m6-flow.ts'], allKnown),
    { lane: 'specs', specs: [...coreSpecs, '09-bots-m6-parity.spec.ts'].map(s => `e2e/golden/${s}`).sort() },
  )
  assert.deepEqual(
    routeGoldenChanges(['app/dsh-desktop-next/src/main.ts', 'app/dsh-desktop-next/e2e/support/run-packaged-bots-acceptance.ts'], allKnown),
    full,
  )

  for (const path of [
    'app/config/plugin-tiers.json',
    'plugins/plugins/omnimux-bots/src/index.js',
    'plugins/packages/dsh-ui-kit/src/index.ts',
    'plugins/packages/host-kit/scripts/build.mjs',
    'app/dsh-desktop-next/e2e/support/bots-m1-flow.ts',
    'app/dsh-desktop-next/e2e/support/electron-harness.ts',
    'app/dsh-desktop-next/e2e/support/scripted-gateway.ts',
    'app/dsh-desktop-next/e2e/vitest.golden.config.ts',
    'app/scripts/verify-desktop-golden-policy.mjs',
    'app/scripts/desktop-e2e-plan.mjs',
    'unrecognized-input',
  ]) {
    assert.deepEqual(routeGoldenChanges([path], allKnown), full, path)
  }
})
