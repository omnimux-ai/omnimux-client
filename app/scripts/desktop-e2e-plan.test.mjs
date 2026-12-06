import assert from 'node:assert/strict'
import { test } from 'node:test'
import { planGoldenRun, routeGoldenChanges } from './desktop-e2e-plan.mjs'

const golden = 'app/dsh-desktop-next/e2e/golden'
const onboarding = '01-fresh-onboarding-login.spec.ts'
const crash = '09-host-crash-restart.spec.ts'
const known = [onboarding, crash, 'non-executable-name (example).spec.ts']
const full = { lane: 'full', specs: [] }

test('skips only recognized documentation-only changes', () => {
  assert.deepEqual(routeGoldenChanges(['README.md', 'docs/guides/desktop.md'], known), { lane: 'skip', specs: [] })
  for (const path of ['docs/example.yml', 'specs/issue-521.spec.md', 'plugins/plugins/omnimux/skills/example/SKILL.md']) {
    assert.deepEqual(routeGoldenChanges(['README.md', path], known), full)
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
    planGoldenRun({ event: 'push' }), planGoldenRun({ event: 'workflow_dispatch' })]) {
    assert.deepEqual(plan, full)
  }
})
