import assert from 'node:assert/strict'
import { test } from 'node:test'
import { evaluateReleasePreflight, hasPackagingManifestChange, planReleasePreflight } from './release-preflight-plan.mjs'

const manifestPath = 'plugins/plugins/omnimux-bots/package.json'
const baseManifest = JSON.stringify({
  name: 'omnimux-bots',
  version: '0.1.0',
  type: 'module',
  main: 'lib/index.js',
  exports: { '.': './lib/index.js' },
  files: ['lib', 'package.json'],
  dependencies: { 'dsh-ui-kit': 'workspace:*' },
  scripts: { test: 'node --test src/*.test.js' },
  devDependencies: { typescript: '5.8.0' },
  description: 'Bots plugin',
})

test('skips release preflight when plugin package.json only edits non-packaging fields', () => {
  const updated = JSON.stringify({
    ...JSON.parse(baseManifest),
    scripts: { test: 'node --test src/*.test.js && node --test src/client/*.test.js', lint: 'eslint .' },
    description: 'Bots plugin updated',
  })
  assert.equal(hasPackagingManifestChange(baseManifest, updated), false)
  const plan = evaluateReleasePreflight(
    [
      { status: 'M', path: manifestPath },
      { status: 'M', path: 'plugins/plugins/omnimux-bots/src/index.js' },
      { status: 'M', path: 'plugins/plugins/omnimux-bots/README.md' },
    ],
    () => baseManifest,
    () => updated,
  )
  assert.equal(plan.run, false)
  assert.match(plan.reason, /non-packaging/)
})

test('runs release preflight when packaging-relevant plugin manifest fields change', () => {
  for (const patch of [
    { version: '0.1.1' },
    { files: ['lib', 'assets', 'package.json'] },
    { dependencies: { 'dsh-ui-kit': 'workspace:*', lodash: '4.17.21' } },
    { devDependencies: { typescript: '5.9.0' } },
    { browser: { './lib/node.js': false } },
    { imports: { '#internal': './lib/internal.js' } },
    { sideEffects: false },
    { exports: { '.': './lib/index.js', './client': './lib/client.js' } },
    { dsh: { bundle: { patch: './cordis.patch.yml' } } },
    { optionalDependencies: { fsevents: '2.3.3' } },
    { main: 'dist/index.js' },
    { scripts: { test: 'node --test src/*.test.js', build: 'node scripts/build.mjs' } },
    { scripts: { test: 'node --test src/*.test.js', prepare: 'node scripts/prepare.mjs' } },
  ]) {
    const updated = JSON.stringify({ ...JSON.parse(baseManifest), ...patch })
    const plan = evaluateReleasePreflight(
      [{ status: 'M', path: manifestPath }],
      () => baseManifest,
      () => updated,
    )
    assert.equal(plan.run, true, JSON.stringify(patch))
  }
})

test('runs release preflight for non-plugin release trigger files', () => {
  for (const path of [
    'app/dsh-desktop-next/package.json',
    'app/config/plugin-tiers.json',
    'pnpm-lock.yaml',
    'scripts/prepare-local-plugins.mjs',
    '.github/workflows/release.yml',
  ]) {
    const plan = evaluateReleasePreflight(
      [{ status: 'M', path }],
      () => baseManifest,
      () => baseManifest,
    )
    assert.equal(plan.run, true, path)
  }
})

test('fails closed on added/deleted manifests, invalid JSON, unreadable blobs, missing bases, and non-PR events', () => {
  assert.equal(evaluateReleasePreflight([{ status: 'A', path: manifestPath }], () => null, () => baseManifest).run, true)
  assert.equal(evaluateReleasePreflight([{ status: 'D', path: manifestPath }], () => baseManifest, () => null).run, true)
  assert.equal(evaluateReleasePreflight([{ status: 'M', path: manifestPath }], () => '{bad', () => baseManifest).run, true)
  assert.equal(evaluateReleasePreflight([{ status: 'M', path: manifestPath }], () => null, () => baseManifest).run, true)
  assert.equal(evaluateReleasePreflight([], () => null, () => null).run, true)
  assert.equal(planReleasePreflight({ event: 'workflow_dispatch' }).run, true)
  assert.equal(planReleasePreflight({ event: 'pull_request' }).run, true)
  assert.equal(planReleasePreflight({ event: 'pull_request', base: '--bad-ref' }).run, true)
})
