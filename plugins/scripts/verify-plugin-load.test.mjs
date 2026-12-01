import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  checkPackage,
  collectLocaleDuplicates,
  discoverPlugins,
  evalClientBundle,
  normalizeInject,
  pluginEntries,
  repoRoot,
} from './verify-plugin-load.mjs'

const here = resolve(fileURLToPath(import.meta.url), '..')
const FIXTURES = join(repoRoot, 'scripts', 'test-fixtures', 'plugin-load', 'plugins')

function fixturePkg(name) {
  const dir = join(FIXTURES, name)
  return { name, dir, hostEntry: join(dir, 'src', 'index.js'), clientEntry: undefined }
}

function clientFixturePkg(name) {
  const dir = join(FIXTURES, name)
  const manifest = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
  const { clientEntry, clientDeclared } = pluginEntries(dir, manifest)
  return { name, dir, hostEntry: undefined, clientEntry, clientDeclared }
}

test('fixture plugin reading an undeclared service fails with inject error', async () => {
  const failures = await checkPackage(fixturePkg('fixture-missing-inject'))
  assert.equal(failures.length, 1)
  assert.match(failures[0], /without inject|undeclared service/i)
  assert.match(failures[0], /tools/)
})

test('fixture plugin with declared inject passes', async () => {
  const failures = await checkPackage(fixturePkg('fixture-good'))
  assert.deepEqual(failures, [])
})

test('the Bot host entry can load with a storage global and the Agent registry', async () => {
  const pkg = discoverPlugins().find(entry => entry.name === 'omnimux-bots')
  assert.ok(pkg?.hostEntry, 'the Bot host entry must be available')
  const failures = await checkPackage({ ...pkg, clientEntry: undefined, clientDeclared: false })
  assert.deepEqual(failures, [])
})

test('normalizeInject handles array and object forms', () => {
  assert.deepEqual(normalizeInject(['a', 'b']), ['a', 'b'])
  assert.deepEqual(normalizeInject({ a: null, b: { required: false } }), ['a', 'b'])
  assert.deepEqual(normalizeInject(undefined), [])
})

// Regression for #2956/#2950: client bundles ship as window.__ModuleLoader__.load(...)
// wrappers. Before the fix the eval returned {} and the apply check never ran, so a
// free-identifier crash inside apply() passed the gate.
test('ModuleLoader-format client bundle with unbound call in apply fails', async () => {
  const pkg = clientFixturePkg('fixture-client-loader-bad')
  assert.ok(pkg.clientEntry && existsSync(pkg.clientEntry), 'fixture bundle should exist')
  const failures = await checkPackage(pkg)
  assert.equal(failures.length, 1)
  assert.match(failures[0], /neverDefinedSymbol|not defined|client/i)
})

test('ModuleLoader-format client bundle with clean apply passes', async () => {
  const pkg = clientFixturePkg('fixture-client-loader-good')
  const failures = await checkPackage(pkg)
  assert.deepEqual(failures, [])
})

test('declared-but-missing client bundle fails unless skipped', async () => {
  const pkg = clientFixturePkg('fixture-client-missing-bundle')
  assert.equal(pkg.clientDeclared, true)
  assert.equal(pkg.clientEntry, undefined)
  const failures = await checkPackage(pkg)
  assert.equal(failures.length, 1)
  assert.match(failures[0], /bundle is missing/)
  const skipped = await checkPackage(pkg, { skipMissingClient: true })
  assert.deepEqual(skipped, [])
})

// Regression for #2970: same locale namespace registered twice on one side must be
// caught — cordis throws "already has locale" at runtime and crashes the whole
// plugin load page; the per-package isolation used to hide it.
test('same-package duplicate locale namespace registers twice and is collected', async () => {
  const localeRegistry = new Map()
  const pkg = clientFixturePkg('fixture-client-locale-dup-self')
  await checkPackage(pkg, { localeRegistry })
  const dups = collectLocaleDuplicates(localeRegistry)
  assert.equal(dups.length, 1)
  assert.equal(dups[0].side, 'client')
  assert.equal(dups[0].namespace, 'omnimux-dup-ns')
  assert.deepEqual(dups[0].entries.map((e) => e.package), ['fixture-client-locale-dup-self', 'fixture-client-locale-dup-self'])
})

test('cross-package duplicate locale namespace reports both registrants', async () => {
  const localeRegistry = new Map()
  const pkgA = clientFixturePkg('fixture-client-locale-dup-a')
  const pkgB = clientFixturePkg('fixture-client-locale-dup-b')
  await checkPackage(pkgA, { localeRegistry })
  await checkPackage(pkgB, { localeRegistry })
  const dups = collectLocaleDuplicates(localeRegistry)
  assert.equal(dups.length, 1)
  assert.equal(dups[0].side, 'client')
  assert.equal(dups[0].namespace, 'omnimux-shared-ns')
  const pkgs = dups[0].entries.map((e) => e.package).sort()
  assert.deepEqual(pkgs, ['fixture-client-locale-dup-a', 'fixture-client-locale-dup-b'])
})

test('evalClientBundle preserves Symbol properties on globalThis/window (style-mod / CodeMirror)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'verify-load-sym-'))
  const file = join(dir, 'client.js')
  try {
    writeFileSync(file, `
      const KEY = Symbol.for('style-mod-test-counter');
      const cur = globalThis[KEY] || 1;
      globalThis[KEY] = cur + 1;
      module.exports = { first: cur, second: globalThis[KEY] };
    `, 'utf8')
    const out = evalClientBundle(file)
    assert.equal(out.first, 1)
    assert.equal(out.second, 2)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
