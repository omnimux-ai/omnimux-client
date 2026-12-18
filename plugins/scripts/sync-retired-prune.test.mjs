import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { alphaPluginIds } from './plugin-lifecycle.mjs'
import { assertCorepackOnPath, copySyncScripts, fakeGitPath, syncStablePluginIds } from './sync-fixtures.test.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const repoRoot = join(here, '..', '..')

process.env.COREPACK_HOME ??= `${process.env.HOME}/.cache/node/corepack`

const RETIRED_PLUGINS = ['omnimux-pibrowse', 'omnimux-accounts', 'omnimux-publish']
const allPlugins = [...new Set([...syncStablePluginIds(), ...alphaPluginIds])]

function writeStubPackage(dir, name) {
  mkdirSync(dir, { recursive: true })
  const manifest = {
    name,
    version: '1.0.0',
    main: 'index.js',
    dsh: { bundle: { patch: './cordis.patch.yml' } },
  }
  if (name === 'omnimux' || name === 'omnimux-market') {
    manifest.scripts = { build: 'node -e ""' }
  }
  writeFileSync(join(dir, 'package.json'), JSON.stringify(manifest, null, 2) + '\n')
  writeFileSync(join(dir, 'index.js'), `module.exports = ${JSON.stringify(name)}\n`)
  writeFileSync(join(dir, 'cordis.patch.yml'), '[]\n')
  if (name === 'omnimux-social' || name === 'omnimux-tiktok-selection' || name === 'omnimux-influencer') {
    mkdirSync(join(dir, 'scripts'), { recursive: true })
    writeFileSync(
      join(dir, 'scripts/build-client.mjs'),
      `import { mkdirSync, writeFileSync } from 'node:fs'\nmkdirSync('lib', { recursive: true })\nwriteFileSync('lib/client.js', 'export const built = ${JSON.stringify(name)};\\n')\n`,
    )
  }
  if (name === 'omnimux-workflow') {
    mkdirSync(join(dir, 'scripts'), { recursive: true })
    for (const part of ['host', 'client', 'canvas', 'director']) {
      writeFileSync(join(dir, `scripts/build-${part}.mjs`), '')
    }
  }
  if (name === 'omnimux') {
    mkdirSync(join(dir, 'src'), { recursive: true })
    writeFileSync(join(dir, 'src/release-channel.json'), '{\n  "channel": "development"\n}\n')
  }
}

function createRetiredProfile(t, retiredPlugins, bundleCopies) {
  assertCorepackOnPath()
  const fixtureRoot = mkdtempSync(join(tmpdir(), 'omnimux-sync-retired-prune-'))
  t.after(() => rmSync(fixtureRoot, { recursive: true, force: true }))
  copySyncScripts(fixtureRoot)
  mkdirSync(join(fixtureRoot, 'app/config'), { recursive: true })
  const tiers = JSON.parse(readFileSync(join(repoRoot, 'app/config/plugin-tiers.json'), 'utf8'))
  tiers.tiers.retired = retiredPlugins
  writeFileSync(join(fixtureRoot, 'app/config/plugin-tiers.json'), JSON.stringify(tiers))
  for (const name of allPlugins) {
    writeStubPackage(join(fixtureRoot, 'plugins', name), name)
  }

  const devProfile = join(fixtureRoot, '.omnimux-dev/profiles/omnimux')
  const managedDir = join(devProfile, '.materialize-snapshots/plugins')
  const dependencies = new Map()
  const bundles = []
  mkdirSync(join(devProfile, 'node_modules/.pnpm'), { recursive: true })
  writeFileSync(join(devProfile, 'pnpm-workspace.yaml'), 'packages:\n  - .\n')

  for (const name of [...allPlugins, ...retiredPlugins]) {
    writeStubPackage(join(managedDir, name), name)
    writeStubPackage(join(devProfile, 'node_modules', name), name)
    mkdirSync(join(devProfile, 'node_modules/.pnpm', `${name.replace('/', '+')}@file+legacy`), { recursive: true })
    dependencies.set(name, `file:.materialize-snapshots/plugins/${name}`)
    const copies = retiredPlugins.includes(name) ? bundleCopies : 1
    for (let copy = 0; copy < copies; copy += 1) bundles.push(name)
  }

  writeFileSync(
    join(devProfile, 'package.json'),
    JSON.stringify({
      name: 'omnimux-dev-profile-fixture',
      packageManager: 'pnpm@11.7.0',
      private: true,
      dependencies: Object.fromEntries(dependencies),
      dsh: { profile: { bundles } },
    }, null, 2) + '\n',
  )

  return fixtureRoot
}

function assertFullSyncPrunesRetired(t, retiredPlugins, bundleCopies = 1) {
  const fixtureRoot = createRetiredProfile(t, retiredPlugins, bundleCopies)
  const script = join(fixtureRoot, 'scripts/sync-stable.sh')
  const inherited = Object.fromEntries(Object.entries(process.env)
    .filter(([key]) => !key.startsWith('GIT_') && !key.startsWith('OMNIMUX_ALLOW_UNMERGED_')))
  const env = {
    ...inherited,
    HOME: fixtureRoot,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null',
    CI: 'true',
    npm_config_offline: 'true',
    PATH: fakeGitPath(fixtureRoot, fixtureRoot),
    OMNIMUX_PLUGINS_DIR: join(fixtureRoot, 'plugins'),
    OMNIMUX_SYNC_VIA: 'internal',
    OMNIMUX_SYNC_TARGETS: '',
  }
  const res = spawnSync('bash', [script, '--dev', '--skip-build'], { cwd: fixtureRoot, env, encoding: 'utf8' })
  assert.equal(res.status, 0, `sync-stable.sh failed:\n${res.stdout}\n${res.stderr}`)

  const devProfile = join(fixtureRoot, '.omnimux-dev/profiles/omnimux')
  const manifest = JSON.parse(readFileSync(join(devProfile, 'package.json'), 'utf8'))
  const virtualEntries = readdirSync(join(devProfile, 'node_modules/.pnpm'))

  for (const retired of retiredPlugins) {
    assert.equal(Object.hasOwn(manifest.dependencies, retired), false, `${retired} dependency must be removed`)
    assert.equal(manifest.dsh.profile.bundles.includes(retired), false, `${retired} bundle must be removed`)
    assert.equal(existsSync(join(devProfile, '.materialize-snapshots/plugins', retired)), false, `${retired} snapshot dir must be removed`)
    assert.equal(existsSync(join(devProfile, 'node_modules', retired)), false, `${retired} node_modules dir must be removed`)
    const pnpmPrefix = retired.replace('/', '+')
    assert.equal(
      virtualEntries.some((entry) => entry === pnpmPrefix || entry.startsWith(`${pnpmPrefix}@`)),
      false,
      `${retired} virtual store entry must be removed`,
    )
  }

  assert.equal(manifest.dsh.profile.bundles.includes('omnimux-social'), true)
  assert.equal(Object.hasOwn(manifest.dependencies, 'omnimux-social'), true)
}

describe('Full sync-stable.sh run prunes tiers.retired plugins from Dev profiles', () => {
  it('prunes omnimux-pibrowse, omnimux-accounts, and omnimux-publish while preserving omnimux-social', t => {
    assertFullSyncPrunesRetired(t, RETIRED_PLUGINS)
  })

  it('property #602: every configured retired package is removed from full sync, including duplicated bundle rows', t => {
    const names = ['pibrowse', 'accounts', 'publish']
      .flatMap(kind => [`fixture-retired-${kind}`, `@fixture/retired-${kind}`])
    assertFullSyncPrunesRetired(t, [...RETIRED_PLUGINS, ...names], 2)
  })

  it('prunes retired omnimux-device from Dev profiles while preserving omnimux-social', t => {
    assertFullSyncPrunesRetired(t, ['omnimux-device'])
  })
})
