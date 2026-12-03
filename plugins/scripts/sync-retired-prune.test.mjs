import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  copyFileSync,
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
import { after, before, describe, it } from 'node:test'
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

describe('Full sync-stable.sh run prunes tiers.retired plugins from Dev profiles', { concurrency: false }, () => {
  let fixtureRoot

  before(() => {
    assertCorepackOnPath()
    fixtureRoot = mkdtempSync(join(tmpdir(), 'omnimux-sync-retired-prune-'))
    copySyncScripts(fixtureRoot)
    mkdirSync(join(fixtureRoot, 'app/config'), { recursive: true })
    copyFileSync(
      join(repoRoot, 'app/config/plugin-tiers.json'),
      join(fixtureRoot, 'app/config/plugin-tiers.json'),
    )
    for (const name of allPlugins) {
      writeStubPackage(join(fixtureRoot, 'plugins', name), name)
    }

    const devProfile = join(fixtureRoot, '.omnimux-dev/profiles/omnimux')
    const managedDir = join(devProfile, '.materialize-snapshots/plugins')
    const dependencies = {}
    const bundles = []
    mkdirSync(join(devProfile, 'node_modules/.pnpm'), { recursive: true })
    writeFileSync(join(devProfile, 'pnpm-workspace.yaml'), 'packages:\n  - .\n')

    for (const name of [...allPlugins, ...RETIRED_PLUGINS]) {
      writeStubPackage(join(managedDir, name), name)
      writeStubPackage(join(devProfile, 'node_modules', name), name)
      mkdirSync(join(devProfile, 'node_modules/.pnpm', `${name}@file+legacy`), { recursive: true })
      dependencies[name] = `file:.materialize-snapshots/plugins/${name}`
      bundles.push(name)
    }

    writeFileSync(
      join(devProfile, 'package.json'),
      JSON.stringify({
        name: 'omnimux-dev-profile-fixture',
        packageManager: 'pnpm@11.7.0',
        private: true,
        dependencies,
        dsh: { profile: { bundles } },
      }, null, 2) + '\n',
    )
  })

  after(() => {
    if (fixtureRoot) rmSync(fixtureRoot, { recursive: true, force: true })
  })

  it('prunes omnimux-pibrowse, omnimux-accounts, and omnimux-publish while preserving omnimux-social', () => {
    const script = join(fixtureRoot, 'scripts/sync-stable.sh')
    const env = {
      ...process.env,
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
    for (const key of Object.keys(env)) {
      if (key.startsWith('GIT_') && !['GIT_CONFIG_NOSYSTEM', 'GIT_CONFIG_GLOBAL'].includes(key)) delete env[key]
      if (key.startsWith('OMNIMUX_ALLOW_UNMERGED_')) delete env[key]
    }
    const res = spawnSync('bash', [script, '--dev', '--skip-build'], { env, encoding: 'utf8' })
    assert.equal(res.status, 0, `sync-stable.sh failed:\n${res.stdout}\n${res.stderr}`)

    const devProfile = join(fixtureRoot, '.omnimux-dev/profiles/omnimux')
    const manifest = JSON.parse(readFileSync(join(devProfile, 'package.json'), 'utf8'))
    const virtualEntries = readdirSync(join(devProfile, 'node_modules/.pnpm'))

    for (const retired of RETIRED_PLUGINS) {
      assert.equal(Object.hasOwn(manifest.dependencies, retired), false, `${retired} dependency must be removed`)
      assert.equal(manifest.dsh.profile.bundles.includes(retired), false, `${retired} bundle must be removed`)
      assert.equal(existsSync(join(devProfile, '.materialize-snapshots/plugins', retired)), false, `${retired} snapshot dir must be removed`)
      assert.equal(existsSync(join(devProfile, 'node_modules', retired)), false, `${retired} node_modules dir must be removed`)
      assert.equal(
        virtualEntries.some((entry) => entry === retired || entry.startsWith(`${retired}@`)),
        false,
        `${retired} virtual store entry must be removed`,
      )
    }

    assert.equal(manifest.dsh.profile.bundles.includes('omnimux-social'), true)
    assert.equal(Object.hasOwn(manifest.dependencies, 'omnimux-social'), true)
  })
})
