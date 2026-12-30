import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, it } from 'node:test'
import {
  compareSemVer,
  evaluateProdOverrideStatus,
  formatProdOverrideReport,
} from './check-prod-override-status.mjs'

const tempDirs = []

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

function buildAsar(entries) {
  const chunks = []
  const nodeModulesFiles = {}
  let offset = 0
  for (const [relPath, text] of Object.entries(entries)) {
    const buf = Buffer.from(text, 'utf8')
    chunks.push(buf)
    const parts = relPath.split('/')
    let cursor = nodeModulesFiles
    for (let i = 0; i < parts.length - 1; i += 1) {
      const part = parts[i]
      cursor[part] ??= { files: {} }
      cursor = cursor[part].files
    }
    cursor[parts[parts.length - 1]] = { size: buf.length, offset: String(offset) }
    offset += buf.length
  }
  const headerJson = Buffer.from(JSON.stringify({ files: nodeModulesFiles }), 'utf8')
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
  buildInfo = { shell: 'dsh-desktop-next', version: '2.0.44', channel: 'release', releaseChannel: 'stable' },
  bundled = {},
  local = {},
  tiers = { infrastructure: [], preview: ['omnimux-browser', 'omnimux-workflow'], beta: ['omnimux-bots'], alpha: [], retired: [] },
  withBrowserExtDist = false,
} = {}) {
  const root = mkdtempSync(join(tmpdir(), 'prod-override-status-'))
  tempDirs.push(root)
  const appPath = join(root, 'OmniMux.app')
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
    mkdirSync(join(profileDir, '.materialize-snapshots', 'plugins', 'omnimux-browser', 'extension', 'dist'), { recursive: true })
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

describe('evaluateProdOverrideStatus', () => {
  it('classifies newer, equal, older, invalid, and unbundled plugins accurately', () => {
    const f = makeFixture({
      bundled: {
        'omnimux-browser': '0.1.0',
        'omnimux-workflow': '1.0.0-rc.11',
        'omnimux-bots': '0.2.0',
      },
      local: {
        'omnimux-browser': '0.1.0',
        'omnimux-workflow': '1.0.0-rc.12',
        'omnimux-bots': '0.1.9',
        'custom-plugin': '1.0.0',
      },
      withBrowserExtDist: true,
    })
    const report = evaluateProdOverrideStatus({
      profileDir: f.profileDir,
      plugins: ['omnimux-browser', 'omnimux-workflow', 'omnimux-bots', 'custom-plugin'],
      appPath: f.appPath,
      tiersPath: f.tiersPath,
    })
    assert.ok(report)
    assert.deepEqual(report.effective.map(i => i.name), ['omnimux-workflow', 'custom-plugin'])
    assert.deepEqual(report.protectedItems.map(i => [i.name, i.reason]), [
      ['omnimux-browser', 'equal-version'],
      ['omnimux-bots', 'older-version'],
    ])
    assert.ok(report.extensionDist?.endsWith('omnimux-browser/extension/dist'))

    const text = formatProdOverrideReport(report)
    assert.match(text, /重启正式版 OmniMux 后直接生效/)
    assert.match(text, /omnimux-workflow: 本地 1\.0\.0-rc\.12 > 内置 1\.0\.0-rc\.11/)
    assert.match(text, /omnimux-browser: 本地 0\.1\.0 = 内置 0\.1\.0/)
    assert.match(text, /OMNIMUX_ALLOW_LOCAL_PLUGIN_OVERRIDE=1 open -a/)
    assert.match(text, /chrome:\/\/extensions/)
    assert.doesNotMatch(text, /·/)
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
