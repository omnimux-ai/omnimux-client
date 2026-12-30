import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, it } from 'node:test'
import {
  compareSemVer,
  createAsarReader,
  evaluateProdOverrideStatus,
  formatProdOverrideReport,
  readAppBundledVersion,
  readBundledProductBundles,
  resolveProdApp,
} from './check-prod-override-status.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const cliPath = join(here, 'check-prod-override-status.mjs')
const tempDirs = []

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

function buildAsar(entries, options = {}) {
  const chunks = []
  const rootFiles = {}
  let offset = 0
  for (const [relPath, entryValue] of Object.entries(entries)) {
    const isUnpacked = typeof entryValue === 'object' && entryValue !== null && entryValue.unpacked === true
    const text = isUnpacked ? entryValue.text : entryValue
    const buf = Buffer.from(text, 'utf8')
    const parts = relPath.split('/')
    let cursor = rootFiles
    for (let i = 0; i < parts.length - 1; i += 1) {
      const part = parts[i]
      cursor[part] ??= { files: {} }
      cursor = cursor[part].files
    }
    if (isUnpacked) {
      cursor[parts[parts.length - 1]] = { size: buf.length, unpacked: true }
    } else {
      chunks.push(buf)
      const declaredOffset = options.overrideOffset?.[relPath] ?? String(offset)
      const declaredSize = options.overrideSize?.[relPath] ?? buf.length
      cursor[parts[parts.length - 1]] = { size: declaredSize, offset: declaredOffset }
      offset += buf.length
    }
  }
  const headerJson = Buffer.from(JSON.stringify({ files: rootFiles }), 'utf8')
  const aligned = Math.ceil(headerJson.length / 4) * 4
  const padded = Buffer.concat([headerJson, Buffer.alloc(aligned - headerJson.length)])
  const pickle = Buffer.alloc(16)
  pickle.writeUInt32LE(4, 0)
  pickle.writeUInt32LE(aligned + 8, 4)
  pickle.writeUInt32LE(aligned + 4, 8)
  pickle.writeUInt32LE(headerJson.length, 12)
  return Buffer.concat([pickle, padded, ...chunks])
}

function makeFixture({
  appName = 'OmniMux.app',
  buildInfo = { shell: 'dsh-desktop-next', version: '2.0.44', channel: 'release', releaseChannel: 'stable' },
  bundled = {},
  local = {},
  tiers = { infrastructure: [], preview: ['omnimux-browser', 'omnimux-workflow'], beta: ['omnimux-bots'], alpha: [], retired: [] },
  withBrowserExtDist = false,
  symlinkBrowserExtDist = false,
} = {}) {
  const root = mkdtempSync(join(tmpdir(), 'prod-override-status-'))
  tempDirs.push(root)
  const appPath = join(root, appName)
  const resources = join(appPath, 'Contents', 'Resources')
  const profileDir = join(root, '.omnimux', 'profiles', 'desktop')
  const tiersPath = join(root, 'plugin-tiers.json')
  mkdirSync(resources, { recursive: true })
  mkdirSync(profileDir, { recursive: true })
  writeFileSync(join(resources, 'build-info.json'), JSON.stringify(buildInfo))
  writeFileSync(tiersPath, JSON.stringify({ tiers }))

  const asarEntries = {
    'package.json': JSON.stringify({
      name: 'dsh-desktop-next',
      dependencies: Object.fromEntries(Object.keys(bundled).map(name => [name, 'link:...'])),
    }),
  }
  for (const [name, version] of Object.entries(bundled)) {
    asarEntries[`node_modules/${name}/package.json`] = JSON.stringify({ name, version })
  }
  writeFileSync(join(resources, 'app.asar'), buildAsar(asarEntries))

  for (const [name, version] of Object.entries(local)) {
    const installed = join(profileDir, 'node_modules', name)
    mkdirSync(installed, { recursive: true })
    writeFileSync(join(installed, 'package.json'), JSON.stringify({ name, version }))
  }
  if (withBrowserExtDist) {
    const extParent = join(profileDir, '.materialize-snapshots', 'plugins', 'omnimux-browser', 'extension')
    mkdirSync(extParent, { recursive: true })
    if (symlinkBrowserExtDist) {
      const target = join(root, 'outside-dist')
      mkdirSync(target, { recursive: true })
      symlinkSync(target, join(extParent, 'dist'), 'dir')
    } else {
      mkdirSync(join(extParent, 'dist'), { recursive: true })
    }
  }
  return { root, appPath, profileDir, tiersPath }
}

describe('compareSemVer', () => {
  it('compares stable, prerelease, and overflow-safe numeric segments accurately', () => {
    assert.equal(compareSemVer('1.0.0-rc.12', '1.0.0-rc.11'), 1)
    assert.equal(compareSemVer('1.0.0', '1.0.0-rc.11'), 1)
    assert.equal(compareSemVer('0.1.0', '0.1.0'), 0)
    assert.equal(compareSemVer('0.1.8', '0.1.9'), -1)
    assert.equal(compareSemVer('9007199254740993.0.0', '9007199254740992.0.0'), 1)
    assert.equal(compareSemVer('not-a-semver', '1.0.0'), null)
  })
})

describe('createAsarReader and version resolution safety', () => {
  it('rejects corrupt, truncated, out-of-bounds, and unpacked ASAR entries and honors app.asar.unpacked', () => {
    const root = mkdtempSync(join(tmpdir(), 'asar-safety-'))
    tempDirs.push(root)

    const truncated = join(root, 'truncated.asar')
    writeFileSync(truncated, Buffer.alloc(10))
    assert.equal(createAsarReader(truncated), null)

    const badPickle = join(root, 'bad-pickle.asar')
    writeFileSync(badPickle, Buffer.alloc(32))
    assert.equal(createAsarReader(badPickle), null)

    const boundsAsar = join(root, 'bounds.asar')
    writeFileSync(boundsAsar, buildAsar({
      'node_modules/oob/package.json': '{"name":"oob","version":"1.0.0"}',
      'node_modules/neg/package.json': '{"name":"neg","version":"1.0.0"}',
      'node_modules/unp/package.json': { unpacked: true, text: '{"name":"unp","version":"2.0.0"}' },
    }, {
      overrideOffset: {
        'node_modules/oob/package.json': '999999',
        'node_modules/neg/package.json': '-5',
      },
    }))
    const reader = createAsarReader(boundsAsar)
    assert.ok(reader)
    try {
      assert.equal(reader.readText('node_modules/oob/package.json'), null)
      assert.equal(reader.readText('node_modules/neg/package.json'), null)
      assert.equal(reader.readText('node_modules/unp/package.json'), null)
      assert.equal(reader.readText('node_modules/__proto__/package.json'), null)
      assert.equal(reader.readText('node_modules/toString/package.json'), null)
    } finally {
      reader.close()
    }

    const appPath = join(root, 'OmniMux.app')
    const resources = join(appPath, 'Contents', 'Resources')
    mkdirSync(join(resources, 'app.asar.unpacked', 'node_modules', 'omnimux-unp'), { recursive: true })
    writeFileSync(join(resources, 'app.asar'), buildAsar({
      'package.json': JSON.stringify({ name: 'dsh-desktop-next', dependencies: { 'omnimux-unp': 'link:...', 'omnimux-a': 'link:...' } }),
      'node_modules/omnimux-unp/package.json': JSON.stringify({ name: 'omnimux-unp', version: '1.0.0' }),
    }))
    writeFileSync(
      join(resources, 'app.asar.unpacked', 'node_modules', 'omnimux-unp', 'package.json'),
      JSON.stringify({ name: 'omnimux-unp', version: '2.0.0' }),
    )
    assert.equal(readAppBundledVersion(appPath, 'omnimux-unp'), '2.0.0')
    assert.equal(readAppBundledVersion(appPath, '../escape'), null)
    assert.equal(readAppBundledVersion(appPath, 'a/../b'), null)
    assert.deepEqual([...readBundledProductBundles(appPath, join(root, 'missing-tiers.json'))].sort(), ['omnimux-a', 'omnimux-unp'])
  })

  it('resolves symlinked home aliases to /Applications/OmniMux.app', () => {
    const prevEnv = process.env.OMNIMUX_PREFLIGHT_TARGET_APP
    delete process.env.OMNIMUX_PREFLIGHT_TARGET_APP
    try {
      const root = mkdtempSync(join(tmpdir(), 'prod-alias-'))
      tempDirs.push(root)
      const realHome = join(root, '.omnimux')
      mkdirSync(join(realHome, 'profiles', 'desktop'), { recursive: true })
      const alias = join(root, 'prod-alias')
      symlinkSync(realHome, alias, 'dir')
      assert.equal(resolveProdApp(join(alias, 'profiles', 'desktop')), '/Applications/OmniMux.app')
    } finally {
      if (prevEnv !== undefined) process.env.OMNIMUX_PREFLIGHT_TARGET_APP = prevEnv
    }
  })
})

describe('evaluateProdOverrideStatus', () => {
  it('classifies newer, equal, older, invalid, missing-local, core-skipped, and unbundled plugins accurately', () => {
    const f = makeFixture({
      appName: "OmniMux's $App.app",
      bundled: {
        'omnimux-browser': '0.1.0',
        'omnimux-workflow': '1.0.0-rc.11',
        'omnimux-bots': '0.2.0',
        'omnimux-bad': '1.0.0',
        'omnimux-missing': '1.0.0',
        '@deepseek-ai/dsh-base': '0.4.0-rc.1',
        'dsh-desktop-next': '2.0.44',
      },
      local: {
        'omnimux-browser': '0.1.0',
        'omnimux-workflow': '1.0.0-rc.12',
        'omnimux-bots': '0.1.9',
        'omnimux-bad': 'not-a-semver',
        'custom-plugin': '1.0.0',
        '@deepseek-ai/dsh-base': '0.4.0-rc.1',
        'dsh-desktop-next': '2.0.44',
      },
      tiers: {
        infrastructure: [],
        preview: ['omnimux-browser', 'omnimux-workflow', 'omnimux-bad', 'omnimux-missing'],
        beta: ['omnimux-bots'],
        alpha: [],
        retired: [],
      },
      withBrowserExtDist: true,
    })
    // Ensure snapshot fallback is NOT used when node_modules copy is missing.
    const snapOnly = join(f.profileDir, '.materialize-snapshots', 'plugins', 'omnimux-missing')
    mkdirSync(snapOnly, { recursive: true })
    writeFileSync(join(snapOnly, 'package.json'), JSON.stringify({ name: 'omnimux-missing', version: '9.9.9' }))

    const report = evaluateProdOverrideStatus({
      profileDir: f.profileDir,
      plugins: [
        'omnimux-browser',
        'omnimux-workflow',
        'omnimux-bots',
        'omnimux-bad',
        'omnimux-missing',
        'custom-plugin',
        '../traversal',
        '@deepseek-ai/dsh-base',
        'dsh-desktop-next',
      ],
      appPath: f.appPath,
      tiersPath: f.tiersPath,
    })
    assert.ok(report)
    assert.deepEqual(report.effective.map(i => i.name), ['omnimux-workflow', 'custom-plugin'])
    assert.deepEqual(report.protectedItems.map(i => [i.name, i.reason]), [
      ['omnimux-browser', 'equal-version'],
      ['omnimux-bots', 'older-version'],
      ['omnimux-bad', 'invalid-version'],
      ['omnimux-missing', 'invalid-version'],
    ])
    assert.ok(report.extensionDist?.endsWith('omnimux-browser/extension/dist'))

    const text = formatProdOverrideReport(report)
    assert.match(text, /重启正式版 OmniMux 后直接生效/)
    assert.match(text, /omnimux-workflow: 本地 1\.0\.0-rc\.12 > 内置 1\.0\.0-rc\.11/)
    assert.match(text, /omnimux-browser: 本地 0\.1\.0 = 内置 0\.1\.0/)
    assert.match(text, /OMNIMUX_ALLOW_LOCAL_PLUGIN_OVERRIDE=1 open -a '.*OmniMux'\\''s \$App\.app'/)
    assert.match(text, /chrome:\/\/extensions/)
    assert.doesNotMatch(text, /·/)
  })

  it('ignores symlinked extension/dist and rejects invalid CLI arguments', () => {
    const f = makeFixture({
      bundled: { 'omnimux-browser': '0.1.0' },
      local: { 'omnimux-browser': '0.1.0' },
      withBrowserExtDist: true,
      symlinkBrowserExtDist: true,
    })
    const report = evaluateProdOverrideStatus({
      profileDir: f.profileDir,
      plugins: ['omnimux-browser'],
      appPath: f.appPath,
      tiersPath: f.tiersPath,
    })
    assert.equal(report?.extensionDist, null)

    const emptyApp = spawnSync('node', [cliPath, f.profileDir, 'omnimux-browser', '--app='], { encoding: 'utf8' })
    assert.equal(emptyApp.status, 2)
    assert.match(emptyApp.stderr, /不能为空/)

    const unknown = spawnSync('node', [cliPath, f.profileDir, 'omnimux-browser', '--bogus'], { encoding: 'utf8' })
    assert.equal(unknown.status, 2)
  })

  it('skips development builds and missing apps cleanly', () => {
    const dev = makeFixture({
      buildInfo: { shell: 'dsh-desktop-next', version: '2.0.44', channel: 'package-dev', releaseChannel: 'development' },
      bundled: { 'omnimux-browser': '0.1.0' },
      local: { 'omnimux-browser': '0.1.0' },
    })
    assert.equal(evaluateProdOverrideStatus({
      profileDir: dev.profileDir,
      plugins: ['omnimux-browser'],
      appPath: dev.appPath,
      tiersPath: dev.tiersPath,
    }), null)
    assert.equal(evaluateProdOverrideStatus({
      profileDir: dev.profileDir,
      plugins: ['omnimux-browser'],
      appPath: join(dev.root, 'missing.app'),
      tiersPath: dev.tiersPath,
    }), null)
  })
})
