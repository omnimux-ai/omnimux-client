import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { fakeGitPath, copySyncScripts } from './sync-fixtures.test.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')

/** Create an offline profile with its own workspace and package store. */
function createFixture(t, linker) {
  const home = mkdtempSync(join(tmpdir(), `sync-repeat-${linker}-`))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  copySyncScripts(home)
  const syncScript = join(home, 'scripts/sync-stable.sh')
  const profile = join(home, '.omnimux-dev/profiles/omnimux')
  const plugins = join(home, 'plugins')
  const snapshots = join(profile, '.materialize-snapshots/plugins')
  const name = 'omnimux-repeat-fixture'
  const optional = 'fixture-other-platform'
  const entry = "module.exports = { revision: 'stable' }\n"
  for (const directory of [join(plugins, name), join(snapshots, name)]) {
    mkdirSync(directory, { recursive: true })
    writeFileSync(join(directory, 'package.json'), JSON.stringify({
      name, version: '1.0.0', main: 'index.js',
      optionalDependencies: { [optional]: `file:../${optional}` },
    }) + '\n')
    writeFileSync(join(directory, 'index.js'), entry)
  }
  mkdirSync(join(snapshots, optional), { recursive: true })
  writeFileSync(join(snapshots, optional, 'package.json'), JSON.stringify({
    name: optional, version: '1.0.0', main: 'index.js',
    os: [process.platform === 'win32' ? 'darwin' : 'win32'],
  }) + '\n')
  writeFileSync(join(snapshots, optional, 'index.js'), "throw new Error('incompatible platform')\n")
  writeFileSync(join(profile, 'package.json'), JSON.stringify({
    name: 'repeat-install-profile', private: true, packageManager: 'pnpm@11.7.0',
    dependencies: { [name]: `file:.materialize-snapshots/plugins/${name}` },
    dsh: { profile: { bundles: [] } },
  }) + '\n')
  writeFileSync(join(profile, 'pnpm-workspace.yaml'), `packages:\n  - .\nnodeLinker: ${linker}\n`)
  const env = {
    ...process.env, HOME: home, OMNIMUX_SYNC_VIA: 'internal', OMNIMUX_PLUGINS_DIR: plugins,
    PATH: fakeGitPath(home, home),
    COREPACK_ENABLE_AUTO_PIN: '0', COREPACK_DEFAULT_TO_LATEST: '0',
    // 隔离的 HOME 里没有 pnpm tarball，所以把 corepack 指到开发者缓存。
    //
    // 刻意**不**设 COREPACK_ENABLE_NETWORK=0：关掉联网后，这条回落路径一旦落空
    // （缓存不在、或 corepack 认的是别的 XDG_CACHE_HOME），用例就变成「缓存不在时
    // 必然红」——干净机器上第一次跑就是红的，而它验的是「重复 install 幂等」，红得
    // 与要验的东西无关。保留联网，缺缓存时能自己补回来。
    COREPACK_HOME: process.env.COREPACK_HOME ?? `${process.env.HOME}/.cache/node/corepack`,
    npm_config_offline: 'true', npm_config_ignore_scripts: 'true', npm_config_ignore_pnpmfile: 'true',
    npm_config_verify_deps_before_run: 'false', npm_config_manage_package_manager_versions: 'false',
    npm_config_store_dir: join(home, 'store'), npm_config_cache: join(home, 'cache'),
    npm_config_userconfig: join(home, 'user.npmrc'), npm_config_globalconfig: join(home, 'global.npmrc'),
    npm_config_package_import_method: 'copy', CI: 'true',
  }
  for (const key of Object.keys(env)) {
    if (/optimistic_repeat_install|frozen_lockfile|force$/i.test(key) || key === 'OMNIMUX_SYNC_TARGETS') delete env[key]
  }
  writeFileSync(env.npm_config_userconfig, '')
  writeFileSync(env.npm_config_globalconfig, '')
  const run = (command, args, extra = {}) => {
    const result = spawnSync(command, args, {
      cwd: profile, env: { ...env, ...extra }, encoding: 'utf8', timeout: 60_000,
    })
    assert.equal(result.status, 0, `${result.error || ''}\n${result.stdout}\n${result.stderr}`)
    return result
  }
  assert.equal(run('corepack', ['pnpm', '--version']).stdout.trim(), '11.7.0')
  run('corepack', ['pnpm', 'install', '--offline', '--ignore-scripts'])
  const lock = readFileSync(join(profile, 'pnpm-lock.yaml'), 'utf8')
  const installed = join(profile, 'node_modules', name)
  const verify = () => {
    assert.equal(readFileSync(join(installed, 'index.js'), 'utf8'), entry)
    assert.equal(readFileSync(join(profile, 'pnpm-lock.yaml'), 'utf8'), lock)
    assert.equal(existsSync(join(profile, 'node_modules', optional)), false)
    const resolution = spawnSync(process.execPath, ['-e',
      "try { require.resolve(process.argv[1], { paths: [process.argv[2]] }); process.exit(1) } catch (error) { if (error.code !== 'MODULE_NOT_FOUND') throw error }",
      optional, installed], { cwd: profile, encoding: 'utf8' })
    assert.equal(resolution.status, 0, resolution.stderr)
  }
  verify()
  return { home, installed, run, verify, syncScript }
}

for (const linker of ['hoisted', 'isolated']) {
  test(`${linker}: sync restores staged entries on consecutive normal refreshes without changing lock or platform optionals`, t => {
    const fixture = createFixture(t, linker)
    for (let attempt = 0; attempt < 2; attempt++) {
      fixture.run('bash', [fixture.syncScript, 'omnimux-repeat-fixture'])
      fixture.verify()
    }
  })

  test(`${linker}: non-optimistic frozen install restores missing entry without resolving or installing incompatible optionals`, t => {
    const fixture = createFixture(t, linker)
    renameSync(fixture.installed, join(fixture.home, 'staged-entry'))
    const result = fixture.run('corepack', ['pnpm', 'install', '--offline', '--frozen-lockfile'], {
      pnpm_config_optimistic_repeat_install: 'false',
    })
    assert.match(result.stdout, /resolution step is skipped/)
    fixture.verify()
  })
}

function findExecutableOnPath(command, pathValue = process.env.PATH || '') {
  for (const directory of pathValue.split(delimiter)) {
    if (!directory) continue
    const candidate = join(directory, command)
    if (existsSync(candidate)) return candidate
  }
  return null
}

test('sync repairs bare packages:[] workspace to hoisted with autoInstallPeers=false and skips host peers', t => {
  const realCorepack = findExecutableOnPath('corepack')
  assert.ok(realCorepack, 'corepack must exist on PATH')

  const home = mkdtempSync(join(tmpdir(), 'sync-bare-workspace-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  copySyncScripts(home)

  const syncScript = join(home, 'scripts/sync-stable.sh')
  const profile = join(home, '.omnimux-dev/profiles/omnimux')
  const plugins = join(home, 'plugins')
  const snapshots = join(profile, '.materialize-snapshots/plugins')
  const kitName = 'dsh-ui-kit'
  const pluginName = 'omnimux-repeat-fixture'

  mkdirSync(join(snapshots, kitName), { recursive: true })
  writeFileSync(join(snapshots, kitName, 'package.json'), JSON.stringify({
    name: kitName, version: '0.1.0', main: 'index.js',
  }) + '\n')
  writeFileSync(join(snapshots, kitName, 'index.js'), 'module.exports = { kit: true }\n')

  writeFileSync(join(profile, 'package.json'), JSON.stringify({
    name: 'bare-workspace-profile',
    private: true,
    packageManager: 'pnpm@11.7.0',
    dependencies: { 'dsh-ui-kit': 'file:.materialize-snapshots/plugins/dsh-ui-kit' },
    dsh: { profile: { bundles: [] } },
  }) + '\n')
  writeFileSync(join(profile, 'pnpm-workspace.yaml'), 'packages: []\n')

  const envCapture = join(home, 'corepack-env.log')
  const wrapperBin = join(home, 'wrapper-bin')
  mkdirSync(wrapperBin, { recursive: true })
  const wrapperCorepack = join(wrapperBin, 'corepack')
  writeFileSync(wrapperCorepack, `#!/bin/bash
set -eu
if [ "\${1:-}" = "pnpm" ] && [ "\${2:-}" = "install" ]; then
  printf 'min_age=%s purge=%s\\n' "\${pnpm_config_minimum_release_age-unset}" "\${pnpm_config_confirm_modules_purge-unset}" >> ${JSON.stringify(envCapture)}
fi
exec ${JSON.stringify(realCorepack)} "$@"
`)
  chmodSync(wrapperCorepack, 0o755)

  const cleanProcessEnv = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !/optimistic_repeat_install|frozen_lockfile|force$/i.test(key) && key !== 'OMNIMUX_SYNC_TARGETS'),
  )
  const env = {
    ...cleanProcessEnv,
    HOME: home,
    OMNIMUX_SYNC_VIA: 'internal',
    OMNIMUX_PLUGINS_DIR: plugins,
    PATH: `${wrapperBin}:${fakeGitPath(home, home)}`,
    COREPACK_ENABLE_AUTO_PIN: '0',
    COREPACK_DEFAULT_TO_LATEST: '0',
    COREPACK_HOME: process.env.COREPACK_HOME ?? `${process.env.HOME}/.cache/node/corepack`,
    npm_config_offline: 'true',
    npm_config_ignore_scripts: 'true',
    npm_config_ignore_pnpmfile: 'true',
    npm_config_verify_deps_before_run: 'false',
    npm_config_manage_package_manager_versions: 'false',
    npm_config_store_dir: join(home, 'store'),
    npm_config_cache: join(home, 'cache'),
    npm_config_userconfig: join(home, 'user.npmrc'),
    npm_config_globalconfig: join(home, 'global.npmrc'),
    npm_config_package_import_method: 'copy',
    CI: 'true',
  }
  writeFileSync(env.npm_config_userconfig, '')
  writeFileSync(env.npm_config_globalconfig, '')

  // Seed initial isolated node_modules + lockfile just like pre-fix upgrade-dev produced.
  const initialInstall = spawnSync('corepack', ['pnpm', 'install', '--offline', '--ignore-scripts'], {
    cwd: profile, env, encoding: 'utf8', timeout: 60_000,
  })
  assert.equal(initialInstall.status, 0, `${initialInstall.stdout}\n${initialInstall.stderr}`)

  // Materialize a plugin carrying a host peerDependency not present in the offline store.
  mkdirSync(join(plugins, pluginName), { recursive: true })
  writeFileSync(join(plugins, pluginName, 'package.json'), JSON.stringify({
    name: pluginName,
    version: '1.0.0',
    main: 'index.js',
    peerDependencies: { '@deepseek-ai/dsh-tools': '>=0.2.3-alpha.2 <0.3.0-0' },
  }) + '\n')
  writeFileSync(join(plugins, pluginName, 'index.js'), "module.exports = { revision: 'repaired' }\n")

  const syncResult = spawnSync('bash', [syncScript, pluginName], {
    cwd: profile, env, encoding: 'utf8', timeout: 60_000,
  })
  assert.equal(syncResult.status, 0, `${syncResult.stdout}\n${syncResult.stderr}`)

  assert.equal(
    readFileSync(join(profile, 'pnpm-workspace.yaml'), 'utf8'),
    'packages:\n  - .\n\nnodeLinker: hoisted\nautoInstallPeers: false\n',
  )
  const lockfile = readFileSync(join(profile, 'pnpm-lock.yaml'), 'utf8')
  assert.match(lockfile, /autoInstallPeers:\s*false/)
  assert.doesNotMatch(lockfile, /@deepseek-ai\/dsh-tools@/)
  assert.equal(existsSync(join(profile, 'node_modules', '@deepseek-ai')), false)

  const installedStat = lstatSync(join(profile, 'node_modules', pluginName))
  assert.equal(installedStat.isSymbolicLink(), false)
  assert.equal(installedStat.isDirectory(), true)

  const captured = readFileSync(envCapture, 'utf8')
  assert.match(captured, /min_age=0 purge=false/)
})

test('sync rolls back bare packages:[] repair without wiping node_modules when backed-up list is empty', t => {
  const home = mkdtempSync(join(tmpdir(), 'sync-bare-empty-backup-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  copySyncScripts(home)

  const syncScript = join(home, 'scripts/sync-stable.sh')
  const profile = join(home, '.omnimux-dev/profiles/omnimux')
  const plugins = join(home, 'plugins')
  const snapshots = join(profile, '.materialize-snapshots/plugins')
  const pluginName = 'omnimux-repeat-fixture'

  mkdirSync(join(snapshots, 'dsh-ui-kit'), { recursive: true })
  writeFileSync(join(snapshots, 'dsh-ui-kit', 'package.json'), JSON.stringify({
    name: 'dsh-ui-kit', version: '0.1.0', main: 'index.js',
  }) + '\n')
  writeFileSync(join(snapshots, 'dsh-ui-kit', 'index.js'), 'module.exports = { kit: true }\n')

  writeFileSync(join(profile, 'package.json'), JSON.stringify({
    name: 'bare-rollback-profile',
    private: true,
    packageManager: 'pnpm@11.7.0',
    dependencies: { 'dsh-ui-kit': 'file:.materialize-snapshots/plugins/dsh-ui-kit' },
    dsh: { profile: { bundles: [] } },
  }) + '\n')
  writeFileSync(join(profile, 'pnpm-workspace.yaml'), 'packages: []\n')

  const cleanProcessEnv = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !/optimistic_repeat_install|frozen_lockfile|force$/i.test(key) && key !== 'OMNIMUX_SYNC_TARGETS'),
  )
  const env = {
    ...cleanProcessEnv,
    HOME: home,
    OMNIMUX_SYNC_VIA: 'internal',
    OMNIMUX_PLUGINS_DIR: plugins,
    PATH: fakeGitPath(home, home),
    COREPACK_ENABLE_AUTO_PIN: '0',
    COREPACK_DEFAULT_TO_LATEST: '0',
    COREPACK_HOME: process.env.COREPACK_HOME ?? `${process.env.HOME}/.cache/node/corepack`,
    npm_config_offline: 'true',
    npm_config_ignore_scripts: 'true',
    npm_config_ignore_pnpmfile: 'true',
    npm_config_verify_deps_before_run: 'false',
    npm_config_manage_package_manager_versions: 'false',
    npm_config_store_dir: join(home, 'store'),
    npm_config_cache: join(home, 'cache'),
    npm_config_userconfig: join(home, 'user.npmrc'),
    npm_config_globalconfig: join(home, 'global.npmrc'),
    npm_config_package_import_method: 'copy',
    CI: 'true',
  }
  writeFileSync(env.npm_config_userconfig, '')
  writeFileSync(env.npm_config_globalconfig, '')

  const initialInstall = spawnSync('corepack', ['pnpm', 'install', '--offline', '--ignore-scripts'], {
    cwd: profile, env, encoding: 'utf8', timeout: 60_000,
  })
  assert.equal(initialInstall.status, 0, `${initialInstall.stdout}\n${initialInstall.stderr}`)

  // New plugin not yet installed in node_modules (REFRESH_BACKED_UP stays empty),
  // declaring an unresolvable offline dependency so pnpm install fails after workspace repair.
  mkdirSync(join(plugins, pluginName), { recursive: true })
  writeFileSync(join(plugins, pluginName, 'package.json'), JSON.stringify({
    name: pluginName,
    version: '1.0.0',
    main: 'index.js',
    dependencies: { 'nonexistent-offline-pkg': '1.0.0' },
  }) + '\n')
  writeFileSync(join(plugins, pluginName, 'index.js'), 'module.exports = {}\n')

  const syncResult = spawnSync('bash', [syncScript, pluginName], {
    cwd: profile, env, encoding: 'utf8', timeout: 60_000,
  })
  assert.notEqual(syncResult.status, 0)
  assert.equal(existsSync(join(profile, 'node_modules/dsh-ui-kit/index.js')), true)
  assert.equal(readFileSync(join(profile, 'pnpm-workspace.yaml'), 'utf8'), 'packages: []\n')
  assert.equal(readdirSync(profile).some(entry => entry.startsWith('.pnpm-file-refresh.')), false)
})

test('sync cleans dangling isolated symlink when bare workspace migration rolls back after purge so retry succeeds', t => {
  const realCorepack = findExecutableOnPath('corepack')
  assert.ok(realCorepack, 'corepack must exist on PATH')

  const home = mkdtempSync(join(tmpdir(), 'sync-bare-dangling-rollback-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  copySyncScripts(home)

  const syncScript = join(home, 'scripts/sync-stable.sh')
  const profile = join(home, '.omnimux-dev/profiles/omnimux')
  const plugins = join(home, 'plugins')
  const snapshots = join(profile, '.materialize-snapshots/plugins')
  const pluginName = 'omnimux-repeat-fixture'

  mkdirSync(join(snapshots, 'dsh-ui-kit'), { recursive: true })
  writeFileSync(join(snapshots, 'dsh-ui-kit', 'package.json'), JSON.stringify({
    name: 'dsh-ui-kit', version: '0.1.0', main: 'index.js',
  }) + '\n')
  writeFileSync(join(snapshots, 'dsh-ui-kit', 'index.js'), 'module.exports = { kit: true }\n')

  for (const directory of [join(plugins, pluginName), join(snapshots, pluginName)]) {
    mkdirSync(directory, { recursive: true })
    writeFileSync(join(directory, 'package.json'), JSON.stringify({
      name: pluginName, version: '1.0.0', main: 'index.js',
    }) + '\n')
    writeFileSync(join(directory, 'index.js'), "module.exports = { revision: 'v1' }\n")
  }

  writeFileSync(join(profile, 'package.json'), JSON.stringify({
    name: 'dangling-rollback-profile',
    private: true,
    packageManager: 'pnpm@11.7.0',
    dependencies: {
      'dsh-ui-kit': 'file:.materialize-snapshots/plugins/dsh-ui-kit',
      'omnimux-repeat-fixture': 'file:.materialize-snapshots/plugins/omnimux-repeat-fixture',
    },
    dsh: { profile: { bundles: [] } },
  }) + '\n')
  writeFileSync(join(profile, 'pnpm-workspace.yaml'), 'packages: []\n')

  const failPurgeFlag = join(home, 'fail-purge')
  const wrapperBin = join(home, 'wrapper-bin')
  mkdirSync(wrapperBin, { recursive: true })
  const wrapperCorepack = join(wrapperBin, 'corepack')
  writeFileSync(wrapperCorepack, `#!/bin/bash
set -eu
if [ -f ${JSON.stringify(failPurgeFlag)} ] && [ "\${1:-}" = "pnpm" ] && [ "\${2:-}" = "install" ]; then
  rm -rf "$PWD/node_modules/.pnpm"
  echo "simulated mid-purge failure" >&2
  exit 1
fi
exec ${JSON.stringify(realCorepack)} "$@"
`)
  chmodSync(wrapperCorepack, 0o755)

  const cleanProcessEnv = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !/optimistic_repeat_install|frozen_lockfile|force$/i.test(key) && key !== 'OMNIMUX_SYNC_TARGETS'),
  )
  const env = {
    ...cleanProcessEnv,
    HOME: home,
    OMNIMUX_SYNC_VIA: 'internal',
    OMNIMUX_PLUGINS_DIR: plugins,
    PATH: `${wrapperBin}:${fakeGitPath(home, home)}`,
    COREPACK_ENABLE_AUTO_PIN: '0',
    COREPACK_DEFAULT_TO_LATEST: '0',
    COREPACK_HOME: process.env.COREPACK_HOME ?? `${process.env.HOME}/.cache/node/corepack`,
    npm_config_offline: 'true',
    npm_config_ignore_scripts: 'true',
    npm_config_ignore_pnpmfile: 'true',
    npm_config_verify_deps_before_run: 'false',
    npm_config_manage_package_manager_versions: 'false',
    npm_config_store_dir: join(home, 'store'),
    npm_config_cache: join(home, 'cache'),
    npm_config_userconfig: join(home, 'user.npmrc'),
    npm_config_globalconfig: join(home, 'global.npmrc'),
    npm_config_package_import_method: 'copy',
    CI: 'true',
  }
  writeFileSync(env.npm_config_userconfig, '')
  writeFileSync(env.npm_config_globalconfig, '')

  const initialInstall = spawnSync('corepack', ['pnpm', 'install', '--offline', '--ignore-scripts'], {
    cwd: profile, env, encoding: 'utf8', timeout: 60_000,
  })
  assert.equal(initialInstall.status, 0, `${initialInstall.stdout}\n${initialInstall.stderr}`)
  assert.equal(lstatSync(join(profile, 'node_modules', pluginName)).isSymbolicLink(), true)
  assert.equal(lstatSync(join(profile, 'node_modules/dsh-ui-kit')).isSymbolicLink(), true)
  const initialLock = readFileSync(join(profile, 'pnpm-lock.yaml'), 'utf8')

  // Simulate mid-purge failure during isolated -> hoisted migration after .pnpm/ is removed.
  writeFileSync(join(plugins, pluginName, 'index.js'), "module.exports = { revision: 'v2-recovered' }\n")
  writeFileSync(failPurgeFlag, '1')
  const failedSync = spawnSync('bash', [syncScript, pluginName], {
    cwd: profile, env, encoding: 'utf8', timeout: 60_000,
  })
  assert.notEqual(failedSync.status, 0)
  assert.equal(readFileSync(join(profile, 'pnpm-workspace.yaml'), 'utf8'), 'packages: []\n')
  assert.equal(readFileSync(join(profile, 'pnpm-lock.yaml'), 'utf8'), initialLock)
  assert.equal(lstatSync(join(profile, 'node_modules', pluginName), { throwIfNoEntry: false }), undefined)
  assert.equal(lstatSync(join(profile, 'node_modules/dsh-ui-kit'), { throwIfNoEntry: false }), undefined)

  // Retry without the injected failure; must recover cleanly instead of wedging on realpathSync.
  rmSync(failPurgeFlag)
  const retrySync = spawnSync('bash', [syncScript, pluginName], {
    cwd: profile, env, encoding: 'utf8', timeout: 60_000,
  })
  assert.equal(retrySync.status, 0, `${retrySync.stdout}\n${retrySync.stderr}`)
  assert.match(readFileSync(join(profile, 'node_modules', pluginName, 'index.js'), 'utf8'), /revision: 'v2-recovered'/)
  assert.equal(lstatSync(join(profile, 'node_modules', pluginName)).isSymbolicLink(), false)
  assert.equal(lstatSync(join(profile, 'node_modules', pluginName)).isDirectory(), true)
  assert.equal(
    readFileSync(join(profile, 'pnpm-workspace.yaml'), 'utf8'),
    'packages:\n  - .\n\nnodeLinker: hoisted\nautoInstallPeers: false\n',
  )
})

function assertOfflineManagedKitSync(t, spec) {
  const realCorepack = findExecutableOnPath('corepack')
  assert.ok(realCorepack, 'corepack must exist on PATH')

  const home = mkdtempSync(join(tmpdir(), 'sync-semver-kit-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  copySyncScripts(home)

  const syncScript = join(home, 'scripts/sync-stable.sh')
  const profile = join(home, '.omnimux-dev/profiles/omnimux')
  const plugins = join(home, 'plugins')
  const snapshots = join(profile, '.materialize-snapshots/plugins')
  const pluginName = 'omnimux-semver-kit-fixture'

  mkdirSync(join(snapshots, 'dsh-ui-kit', 'lib'), { recursive: true })
  mkdirSync(join(snapshots, 'dsh-ui-kit', 'src'), { recursive: true })
  writeFileSync(join(snapshots, 'dsh-ui-kit', 'package.json'), JSON.stringify({
    name: 'dsh-ui-kit',
    version: '0.1.0',
    main: './lib/index.js',
    exports: {
      '.': './lib/index.js',
      './release-channel': './src/release-channel.js',
      './package.json': './package.json',
    },
  }, null, 2) + '\n')
  writeFileSync(join(snapshots, 'dsh-ui-kit', 'lib', 'index.js'), 'export const kit = true\n')
  writeFileSync(join(snapshots, 'dsh-ui-kit', 'src', 'release-channel.js'), 'export const channel = "development"\n')

  mkdirSync(join(plugins, pluginName), { recursive: true })
  writeFileSync(join(plugins, pluginName, 'package.json'), JSON.stringify({
    name: pluginName,
    version: '0.1.0',
    private: true,
    type: 'module',
    main: './index.js',
    dependencies: { 'dsh-ui-kit': spec },
  }, null, 2) + '\n')
  writeFileSync(join(plugins, pluginName, 'index.js'), 'import { channel } from "dsh-ui-kit/release-channel"; export default channel;\n')

  writeFileSync(join(profile, 'package.json'), JSON.stringify({
    name: 'semver-kit-profile',
    private: true,
    packageManager: 'pnpm@11.7.0',
    dependencies: { 'dsh-ui-kit': 'file:.materialize-snapshots/plugins/dsh-ui-kit' },
    dsh: { profile: { bundles: [] } },
  }, null, 2) + '\n')
  writeFileSync(join(profile, 'pnpm-workspace.yaml'), 'packages:\n  - .\n\nnodeLinker: hoisted\nautoInstallPeers: false\n')

  const cleanProcessEnv = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !/optimistic_repeat_install|frozen_lockfile|force$/i.test(key) && key !== 'OMNIMUX_SYNC_TARGETS'),
  )
  const env = {
    ...cleanProcessEnv,
    HOME: home,
    OMNIMUX_SYNC_VIA: 'internal',
    OMNIMUX_PLUGINS_DIR: plugins,
    PATH: fakeGitPath(home, home),
    COREPACK_ENABLE_AUTO_PIN: '0',
    COREPACK_DEFAULT_TO_LATEST: '0',
    COREPACK_HOME: process.env.COREPACK_HOME ?? `${process.env.HOME}/.cache/node/corepack`,
    npm_config_offline: 'true',
    npm_config_ignore_scripts: 'true',
    npm_config_ignore_pnpmfile: 'true',
    npm_config_verify_deps_before_run: 'false',
    npm_config_manage_package_manager_versions: 'false',
    npm_config_store_dir: join(home, 'store'),
    npm_config_cache: join(home, 'cache'),
    npm_config_userconfig: join(home, 'user.npmrc'),
    npm_config_globalconfig: join(home, 'global.npmrc'),
    npm_config_package_import_method: 'copy',
    CI: 'true',
  }
  writeFileSync(env.npm_config_userconfig, '')
  writeFileSync(env.npm_config_globalconfig, '')

  const syncResult = spawnSync('bash', [syncScript, pluginName], {
    cwd: profile,
    env,
    encoding: 'utf8',
    timeout: 60_000,
  })
  assert.equal(syncResult.status, 0, `${syncResult.stdout}\n${syncResult.stderr}`)

  const materializedPkg = JSON.parse(readFileSync(join(snapshots, pluginName, 'package.json'), 'utf8'))
  assert.equal(materializedPkg.dependencies['dsh-ui-kit'], 'file:../dsh-ui-kit')

  const installedPlugin = join(profile, 'node_modules', pluginName)
  const importRes = spawnSync(
    process.execPath,
    ['-e', 'import(process.argv[1]).then((m) => { if (m.default !== "development") process.exit(2) })', join(installedPlugin, 'index.js')],
    { cwd: profile, encoding: 'utf8' },
  )
  assert.equal(importRes.status, 0, `${importRes.stdout}\n${importRes.stderr}`)
}

test('sync rewrites semver dsh-ui-kit dependencies to managed snapshot and resolves subpath exports offline', t => {
  assertOfflineManagedKitSync(t, '^0.1.0')
})

test('property #528: supported version declarations resolve the same managed dsh-ui-kit subpath offline', async t => {
  for (const range of ['^0.1.0', '~0.1.0', '0.1.0', '>=0.1.0 <0.2.0']) {
    await t.test(range, caseTest => assertOfflineManagedKitSync(caseTest, range))
  }
})
