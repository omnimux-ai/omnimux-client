import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { parseSmokeArguments, smokePackage } from './release-smoke.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const repoRoot = resolve(here, '../..')

function makeTempPkg(t, files) {
  const root = mkdtempSync(join(tmpdir(), 'release-smoke-fixture-'))
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }))
  const pkgDir = 'plugins/plugins/sample-pkg'
  const absPkgDir = join(root, pkgDir)
  mkdirSync(absPkgDir, { recursive: true })
  for (const [rel, content] of Object.entries(files)) {
    const abs = join(absPkgDir, rel)
    mkdirSync(dirname(abs), { recursive: true })
    writeFileSync(abs, content)
  }
  return { root, pkgDir, absPkgDir }
}

test('parseSmokeArguments handles default, package names, --all, --root, and --remote-url', () => {
  assert.deepEqual(parseSmokeArguments([]), { mode: 'single', packageDir: 'plugins/plugins/omnimux', repoRoot: null, remoteUrl: '' })
  assert.deepEqual(parseSmokeArguments(['dsh-ui-kit']), { mode: 'single', packageDir: 'plugins/packages/dsh-ui-kit', repoRoot: null, remoteUrl: '' })
  assert.deepEqual(parseSmokeArguments(['--all', '--root', '/tmp/example', '--remote-url', 'https://github.com/omnimux-ai/omnimux-client.git']), { mode: 'all', packageDir: null, repoRoot: resolve('/tmp/example'), remoteUrl: 'https://github.com/omnimux-ai/omnimux-client.git' })
  assert.throws(() => parseSmokeArguments(['--all', 'omnimux']), /不接受包参数/)
  assert.throws(() => parseSmokeArguments(['--unknown']), /未知参数/)
})

test('smokePackage passes on a valid self-contained package and fails on missing main, syntax errors, forbidden files, and secrets', (t) => {
  const validManifest = {
    name: 'omnimux-sample',
    version: '0.1.0',
    type: 'module',
    main: 'lib/index.js',
    exports: { '.': './lib/index.js', './client': { default: './lib/client.js' } },
    dsh: { bundle: { patch: './cordis.patch.yml' } },
    files: ['lib', 'cordis.patch.yml', 'LICENSE'],
    repository: {
      type: 'git',
      url: 'git+https://github.com/omnimux-ai/omnimux-client.git',
      directory: 'plugins/plugins/sample-pkg',
    },
  }

  const good = makeTempPkg(t, {
    'package.json': JSON.stringify(validManifest, null, 2),
    LICENSE: 'AGPL-3.0\n',
    'cordis.patch.yml': 'plugins: {}\n',
    'lib/index.js': 'export const ok = true;\n',
    'lib/client.js': 'export const clientOk = true;\n',
  })
  const goodRes = smokePackage({
    packageDir: good.pkgDir,
    repoRoot: good.root,
    remoteUrl: 'https://github.com/omnimux-ai/omnimux-client.git',
  })
  assert.equal(goodRes.ok, true, goodRes.problems.join('\n'))
  assert.equal(goodRes.checkedScripts, 2)

  // Missing built entrypoint (client.js)
  const missingEntry = makeTempPkg(t, {
    'package.json': JSON.stringify(validManifest, null, 2),
    LICENSE: 'AGPL-3.0\n',
    'cordis.patch.yml': 'plugins: {}\n',
    'lib/index.js': 'export const ok = true;\n',
  })
  const missingRes = smokePackage({ packageDir: missingEntry.pkgDir, repoRoot: missingEntry.root })
  assert.equal(missingRes.ok, false)
  assert.ok(missingRes.problems.some(msg => msg.includes('lib/client.js')))

  // Broken syntax in unpacked entrypoint
  const badSyntax = makeTempPkg(t, {
    'package.json': JSON.stringify(validManifest, null, 2),
    LICENSE: 'AGPL-3.0\n',
    'cordis.patch.yml': 'plugins: {}\n',
    'lib/index.js': 'export const broken = (\n',
    'lib/client.js': 'export const clientOk = true;\n',
  })
  const syntaxRes = smokePackage({ packageDir: badSyntax.pkgDir, repoRoot: badSyntax.root })
  assert.equal(syntaxRes.ok, false)
  assert.ok(syntaxRes.problems.some(msg => msg.includes('语法检查失败')))

  // Forbidden local cache + nested .env.production + nested .npmrc + secret inside tarball
  const dirtyManifest = {
    ...validManifest,
    files: ['lib', 'src', 'cordis.patch.yml', 'LICENSE'],
  }
  const fakeNpm = ['npm_', 'z'.repeat(36)].join('')
  const dirtyPkg = makeTempPkg(t, {
    'package.json': JSON.stringify(dirtyManifest, null, 2),
    LICENSE: 'AGPL-3.0\n',
    'cordis.patch.yml': 'plugins: {}\n',
    'src/.env.production': 'SECRET=123\n',
    'src/client/.esbuild-cache/entry.mjs': 'export const cached = 1;\n',
    'lib/index.js': `export const token = "${fakeNpm}";\n`,
    'lib/client.js': 'export const clientOk = true;\n',
  })
  const dirtyRes = smokePackage({ packageDir: dirtyPkg.pkgDir, repoRoot: dirtyPkg.root })
  assert.equal(dirtyRes.ok, false)
  assert.ok(dirtyRes.problems.some(msg => msg.includes('.env.production')))
  assert.ok(dirtyRes.problems.some(msg => msg.includes('.esbuild-cache')))
  assert.ok(dirtyRes.problems.some(msg => msg.includes('npm token')))
  assert.ok(dirtyRes.problems.every(msg => !msg.includes(fakeNpm)))
})

test('smokePackage runs cleanly against real workspace shared package dsh-ui-kit', () => {
  const res = smokePackage({
    packageDir: 'plugins/packages/dsh-ui-kit',
    repoRoot,
    remoteUrl: 'https://github.com/omnimux-ai/omnimux-client.git',
  })
  assert.equal(res.ok, true, res.problems.join('\n'))
})
