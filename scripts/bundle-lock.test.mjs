import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { buildBundleManifest, verifyDesktopPluginLinks } from './bundle-lock.mjs'
import { verifyPackagedPlugins } from './verify-packaged-plugins.mjs'

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')

function makeFixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'omnimux-bundle-lock-test-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const pluginDir = join(root, 'plugins', 'plugins', 'omnimux-sample')
  const desktopDir = join(root, 'app', 'dsh-desktop-next')
  mkdirSync(join(pluginDir, 'lib'), { recursive: true })
  mkdirSync(join(pluginDir, 'src'), { recursive: true })
  mkdirSync(desktopDir, { recursive: true })
  writeFileSync(
    join(pluginDir, 'package.json'),
    JSON.stringify({
      name: 'omnimux-sample',
      version: '1.2.3',
      main: 'lib/index.js',
      files: ['lib', 'package.json', '!src/secret.test.js'],
    }),
  )
  writeFileSync(join(pluginDir, 'lib', 'index.js'), 'export const ok = true\n')
  writeFileSync(join(pluginDir, 'src', 'secret.test.js'), 'test-only\n')
  const specs = [['omnimux-sample', 'link:../../plugins/plugins/omnimux-sample']]
  writeFileSync(
    join(desktopDir, 'package.json'),
    JSON.stringify({
      name: 'dsh-desktop-next',
      dependencies: Object.fromEntries(specs),
    }),
  )
  return { root, pluginDir, desktopDir, specs }
}

function copyValidPayload(fixture) {
  const payloadRoot = join(fixture.root, 'payload')
  const packagedPlugin = join(payloadRoot, 'node_modules', 'omnimux-sample')
  mkdirSync(join(packagedPlugin, 'lib'), { recursive: true })
  writeFileSync(
    join(packagedPlugin, 'package.json'),
    JSON.stringify({ name: 'omnimux-sample', version: '1.2.3', main: 'lib/index.js' }),
  )
  writeFileSync(join(packagedPlugin, 'lib', 'index.js'), 'export const ok = true\n')
  return { payloadRoot, packagedPlugin }
}

test('live bundle-lock --check passes on this repository without root bundle.lock.json', () => {
  const out = execFileSync(process.execPath, [join(REPO_ROOT, 'scripts', 'bundle-lock.mjs'), '--check'], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
  })
  assert.match(out, /bundle-lock: OK — \d+ desktop plugins verified live/)
})

test('verifyDesktopPluginLinks rejects a reintroduced root bundle.lock.json or dangling symlink', (t) => {
  const fixture = makeFixture(t)
  const lockPath = join(fixture.root, 'bundle.lock.json')
  writeFileSync(lockPath, '{}\n')
  assert.throws(
    () => verifyDesktopPluginLinks(fixture.root, { specs: fixture.specs }),
    /retired/,
  )
  rmSync(lockPath)
  symlinkSync(join(fixture.root, 'does-not-exist.json'), lockPath)
  assert.throws(
    () => verifyDesktopPluginLinks(fixture.root, { specs: fixture.specs }),
    /retired/,
  )
})

test('verifyDesktopPluginLinks rejects non-local specs and paths escaping plugins/plugins', (t) => {
  const fixture = makeFixture(t)
  assert.throws(
    () => verifyDesktopPluginLinks(fixture.root, { specs: [['omnimux-sample', '1.2.3']] }),
    /local link:\/file:/,
  )
  assert.throws(
    () => verifyDesktopPluginLinks(fixture.root, { specs: [['omnimux-sample', 'link:../../../outside']] }),
    /outside plugins\/plugins/,
  )
})

test('bundle-lock --write refuses to write retired root bundle.lock.json', () => {
  assert.throws(
    () => execFileSync(process.execPath, [join(REPO_ROOT, 'scripts', 'bundle-lock.mjs'), '--write', 'bundle.lock.json'], {
      cwd: REPO_ROOT,
      stdio: 'pipe',
    }),
    (err) => /refusing to write retired root bundle\.lock\.json/.test(String(err.stderr)),
  )
})

test('verifyPackagedPlugins validates payload live without root bundle.lock.json and catches tampering', (t) => {
  const fixture = makeFixture(t)
  const { payloadRoot, packagedPlugin } = copyValidPayload(fixture)

  const pass = verifyPackagedPlugins({ repoRoot: fixture.root, payloadRoot, specs: fixture.specs })
  assert.equal(pass.ok, true)
  assert.equal(pass.verified.length, 1)

  // Tampered main entry bytes
  writeFileSync(join(packagedPlugin, 'lib', 'index.js'), 'export const ok = false\n')
  const tampered = verifyPackagedPlugins({ repoRoot: fixture.root, payloadRoot, specs: fixture.specs })
  assert.equal(tampered.ok, false)
  assert.match(tampered.problems.join('\n'), /does not match the checkout/)

  // Restored entry + leaked excluded file
  writeFileSync(join(packagedPlugin, 'lib', 'index.js'), 'export const ok = true\n')
  mkdirSync(join(packagedPlugin, 'src'), { recursive: true })
  writeFileSync(join(packagedPlugin, 'src', 'secret.test.js'), 'leaked\n')
  const leaked = verifyPackagedPlugins({ repoRoot: fixture.root, payloadRoot, specs: fixture.specs })
  assert.equal(leaked.ok, false)
  assert.match(leaked.problems.join('\n'), /excluded path src\/secret\.test\.js was packaged/)

  // Symlinked payload entry
  rmSync(packagedPlugin, { recursive: true, force: true })
  symlinkSync(fixture.pluginDir, packagedPlugin)
  const linked = verifyPackagedPlugins({ repoRoot: fixture.root, payloadRoot, specs: fixture.specs })
  assert.equal(linked.ok, false)
  assert.match(linked.problems.join('\n'), /symbolic link/)
})

test('verifyPackagedPlugins enforces negated nested extension globs and trailing /** exclusions', (t) => {
  const fixture = makeFixture(t)
  const { payloadRoot, packagedPlugin } = copyValidPayload(fixture)
  writeFileSync(
    join(fixture.pluginDir, 'package.json'),
    JSON.stringify({
      name: 'omnimux-sample',
      version: '1.2.3',
      main: 'lib/index.js',
      files: ['lib', 'src', 'package.json', '!src/**/*.test.js', '!src/host/fixtures/**'],
    }),
  )
  mkdirSync(join(packagedPlugin, 'src', 'nested'), { recursive: true })
  writeFileSync(join(packagedPlugin, 'src', 'nested', 'runtime.js'), 'export const ok = true\n')
  const pass = verifyPackagedPlugins({ repoRoot: fixture.root, payloadRoot, specs: fixture.specs })
  assert.equal(pass.ok, true)

  writeFileSync(join(packagedPlugin, 'src', 'nested', 'leaked.test.js'), 'test\n')
  const extLeak = verifyPackagedPlugins({ repoRoot: fixture.root, payloadRoot, specs: fixture.specs })
  assert.equal(extLeak.ok, false)
  assert.match(extLeak.problems.join('\n'), /excluded pattern src\/\*\*\/\*\.test\.js matched src\/nested\/leaked\.test\.js/)

  rmSync(join(packagedPlugin, 'src', 'nested', 'leaked.test.js'))
  mkdirSync(join(packagedPlugin, 'src', 'host', 'fixtures'), { recursive: true })
  writeFileSync(join(packagedPlugin, 'src', 'host', 'fixtures', 'a.json'), '{}\n')
  const dirLeak = verifyPackagedPlugins({ repoRoot: fixture.root, payloadRoot, specs: fixture.specs })
  assert.equal(dirLeak.ok, false)
  assert.match(dirLeak.problems.join('\n'), /excluded path src\/host\/fixtures\/\*\* was packaged/)
})

test('buildBundleManifest includes live tracked hashes when explicitly requested', () => {
  const manifest = buildBundleManifest(REPO_ROOT)
  assert.equal(manifest.schemaVersion, 1)
  assert.ok(manifest.plugins.length > 0)
  for (const plugin of manifest.plugins) {
    assert.match(plugin.contentHash, /^sha256:[a-f0-9]{64}$/)
  }
})
