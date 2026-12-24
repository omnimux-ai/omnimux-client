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
    planGoldenRun({ event: 'push' }), planGoldenRun({ event: 'workflow_dispatch' })]) {
    assert.deepEqual(plan, full)
  }
})
