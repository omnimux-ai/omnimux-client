import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  existsSync,
  cpSync,
  copyFileSync,
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { after, before, describe, it } from 'node:test'
import { alphaPluginIds, alphaToolPrefixes } from './plugin-lifecycle.mjs'
import { assertCorepackOnPath, fakeGitPath, copySyncScripts, syncStablePluginIds } from './sync-fixtures.test.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')

// 这些用例为了隔离 git 会把子进程的 HOME 指到临时目录，而 corepack 的缓存目录正好在
// `$HOME/.cache` 下——于是每次同步都得重新下载被 pin 的 pnpm，检查是绿是红取决于网络
// 当时的状态，网络一抖就假红。缓存位置本来与 HOME 无关，在进程级固定住它，所有子进程
// （包括自己拼 env 的那几处）都会继承，corepack 就能命中本地缓存而不再碰网络。
//
// 刻意**不**设 COREPACK_ENABLE_NETWORK=0：那会把「网络抖动时偶发红」换成「缓存不在时
// 必然红」（干净机器上第一次跑就是红的）。保留联网，缺缓存时还能自愈。
process.env.COREPACK_HOME ??= `${process.env.HOME}/.cache/node/corepack`

let syncStable
let gitPath
const BOTS_PLUGIN_ID = 'omnimux-bots'
const FIXTURE_ALPHA_ID = 'omnimux-alpha-fixture'
const FIXTURE_ALPHA_IDS = [FIXTURE_ALPHA_ID]
const FIXTURE_ALPHA_REGISTRY = JSON.stringify({
  'omnimux-alpha-fixture': { stage: 'alpha', toolPrefixes: ['omnimux_alpha_fixture_'] },
}, null, 2) + '\n'
const allPlugins = [...new Set([...syncStablePluginIds(), BOTS_PLUGIN_ID, ...FIXTURE_ALPHA_IDS])]

describe('Alpha release materialization policy', { concurrency: false }, () => {
  let fixtureRoot
  let fixturePlugins

  const profileDir = (home, target) => join(home, target, 'profiles', 'omnimux')
  const manifestPath = (home, target) => join(profileDir(home, target), 'package.json')
  const readManifest = (home, target) => JSON.parse(readFileSync(manifestPath(home, target), 'utf8'))
  const markerPath = (home, target) => join(profileDir(home, target), '.materialize-snapshots/plugins/omnimux/src/release-channel.json')
  const readChannel = (home, target) => JSON.parse(readFileSync(markerPath(home, target), 'utf8')).channel

  function assertPluginAbsent(home, target, name) {
    const profile = profileDir(home, target)
    const manifest = readManifest(home, target)
    const virtualEntries = readdirSync(join(profile, 'node_modules/.pnpm'))
    assert.equal(Object.hasOwn(manifest.dependencies, name), false, `${name} dependency in ${target}`)
    assert.equal(manifest.dsh.profile.bundles.includes(name), false, `${name} bundle in ${target}`)
    assert.equal(readdirSync(join(profile, '.materialize-snapshots/plugins')).includes(name), false, `${name} snapshot in ${target}`)
    assert.equal(readdirSync(join(profile, 'node_modules')).includes(name), false, `${name} installation in ${target}`)
    assert.equal(virtualEntries.some(entry => entry === name || entry.startsWith(`${name}@`)), false, `${name} virtual store entry in ${target}`)
  }

  function writePackage(dir, name) {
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
        `import { mkdirSync, writeFileSync } from 'node:fs'\nmkdirSync('lib', { recursive: true })\nwriteFileSync('lib/client.js', 'export const built = ${name};\\n')\n`,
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

  function seedProfile(home, target, excludedPlugins = new Set()) {
    const profile = profileDir(home, target)
    const managed = join(profile, '.materialize-snapshots/plugins')
    const effectiveExcluded = new Set(excludedPlugins)
    // Keep Bots absent from Dev before sync even if the script's default list regresses.
    if (target === '.omnimux-dev') effectiveExcluded.add(BOTS_PLUGIN_ID)
    const dependencies = {}
    const bundles = []
    mkdirSync(join(profile, 'node_modules/.pnpm'), { recursive: true })
    writeFileSync(join(profile, 'pnpm-workspace.yaml'), 'packages:\n  - .\n')
    for (const name of allPlugins) {
      if (effectiveExcluded.has(name)) continue
      writePackage(join(managed, name), name)
      dependencies[name] = `file:.materialize-snapshots/plugins/${name}`
      bundles.push(name)
    }
    for (const name of FIXTURE_ALPHA_IDS) {
      if (effectiveExcluded.has(name)) continue
      writePackage(join(profile, 'node_modules', name), name)
      mkdirSync(join(profile, 'node_modules/.pnpm', `${name}@file+fixture`), { recursive: true })
    }
    writeFileSync(join(profile, 'package.json'), JSON.stringify({
      name: 'omnimux-profile-fixture',
      packageManager: 'pnpm@11.7.0',
      private: true,
      dependencies,
      dsh: { profile: { bundles } },
    }, null, 2) + '\n')
  }

  function gitEnvironment(home) {
    const env = {
      ...process.env,
      HOME: home,
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: '/dev/null',
      OMNIMUX_SYNC_TARGETS: '',
    }
    for (const key of Object.keys(env)) {
      if (key.startsWith('GIT_') && !['GIT_CONFIG_NOSYSTEM', 'GIT_CONFIG_GLOBAL'].includes(key)) delete env[key]
      if (key.startsWith('OMNIMUX_ALLOW_UNMERGED_')) delete env[key]
    }
    return env
  }

  function fixtureGit(runner, ...args) {
    const result = spawnSync('git', args, { cwd: runner, env: gitEnvironment(fixtureRoot), encoding: 'utf8' })
    assert.equal(result.status, 0, result.stderr || result.stdout)
    return result.stdout.trim()
  }

  function initRunner(runner) {
    fixtureGit(runner, 'init', '-b', 'main')
    fixtureGit(runner, 'config', 'user.name', 'Fixture')
    fixtureGit(runner, 'config', 'user.email', 'fixture@example.invalid')
    fixtureGit(runner, 'config', 'core.hooksPath', '/dev/null')
    fixtureGit(runner, 'add', '.')
    fixtureGit(runner, '-c', 'commit.gpgsign=false', 'commit', '-m', 'Fixture baseline')
    // A local tracking ref at a real commit; no network or fabricated Git output.
    fixtureGit(runner, 'init', '--bare', join(runner, '.git', 'fixture-origin.git'))
    fixtureGit(runner, 'remote', 'add', 'origin', join(runner, '.git', 'fixture-origin.git'))
    fixtureGit(runner, 'push', 'origin', 'main')
    assert.equal(realpathSync(fixtureGit(runner, 'rev-parse', '--show-toplevel')), realpathSync(runner))
    assert.equal(fixtureGit(runner, 'branch', '--show-current'), 'main')
    assert.equal(fixtureGit(runner, 'status', '--porcelain'), '')
    assert.equal(fixtureGit(runner, 'rev-parse', 'HEAD'), fixtureGit(runner, 'rev-parse', 'origin/main'))
  }

  function run(home, args = []) {
    return spawnSync('bash', [syncStable, ...args], {
      cwd: root,
      encoding: 'utf8',
      env: {
        ...gitEnvironment(home),
        PATH: gitPath,
        CI: 'true',
        npm_config_offline: 'true',
        OMNIMUX_SYNC_VIA: 'internal',
        OMNIMUX_PLUGINS_DIR: fixturePlugins,
      },
    })
  }

  before(() => {
    assertCorepackOnPath()
    fixtureRoot = mkdtempSync(join(tmpdir(), 'omnimux-alpha-release-'))
    fixturePlugins = join(fixtureRoot, 'plugins')
    copySyncScripts(fixtureRoot)
    writeFileSync(join(fixtureRoot, 'plugins/omnimux/src/plugin-lifecycle.json'), FIXTURE_ALPHA_REGISTRY)
    syncStable = join(fixtureRoot, 'scripts/sync-stable.sh')
    gitPath = fakeGitPath(fixtureRoot, fixtureRoot)
    for (const name of allPlugins) writePackage(join(fixturePlugins, name), name)
    for (const target of ['.omnimux-dev', '.omnimux', '.dsh']) seedProfile(fixtureRoot, target)
  })

  after(() => rmSync(fixtureRoot, { recursive: true, force: true }))

  it('keeps the real lifecycle registry empty in sync with plugin-tiers alpha: []', () => {
    assert.deepEqual(alphaPluginIds, [])
    assert.deepEqual(alphaToolPrefixes, [])
  })

  it('keeps profile dependency discovery inside its own workspace boundary', () => {
    const ancestor = join(fixtureRoot, 'workspace-ancestor')
    const home = join(ancestor, 'home')
    mkdirSync(ancestor, { recursive: true })
    writeFileSync(join(ancestor, 'pnpm-workspace.yaml'), 'packages:\n  - unrelated/*\n')
    seedProfile(home, '.omnimux-dev')
    const profile = profileDir(home, '.omnimux-dev')
    const result = spawnSync('corepack', ['pnpm', 'root', '--workspace-root'], {
      cwd: profile,
      encoding: 'utf8',
      env: { ...process.env, HOME: home },
    })
    assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`)
    assert.equal(realpathSync(result.stdout.trim()), realpathSync(join(profile, 'node_modules')))
  })

  it('leaves Bots absent during default Dev sync and keeps the other Alpha plugins', () => {
    const cleanHome = join(fixtureRoot, 'clean-default-dev-home')
    const cleanRunner = join(fixtureRoot, 'clean-default-dev-runner')
    copySyncScripts(cleanRunner)
    copyFileSync(join(root, 'scripts', 'sync-agent-presets.sh'), join(cleanRunner, 'scripts', 'sync-agent-presets.sh'))
    chmodSync(join(cleanRunner, 'scripts', 'sync-agent-presets.sh'), 0o755)
    cpSync(join(root, 'presets'), join(cleanRunner, 'presets'), { recursive: true })
    cpSync(fixturePlugins, join(cleanRunner, 'plugins'), { recursive: true })
    mkdirSync(join(cleanRunner, 'packages/dsh-ui-kit/lib'), { recursive: true })
    writeFileSync(join(cleanRunner, 'packages/dsh-ui-kit/package.json'), '{"name":"dsh-ui-kit","version":"0.1.0"}\n')
    writeFileSync(join(cleanRunner, 'packages/dsh-ui-kit/lib/index.js'), 'export {}\n')
    cpSync(join(root, 'packages/host-kit'), join(cleanRunner, 'packages/host-kit'), { recursive: true })
    cpSync(join(root, 'packages/generation-capabilities'), join(cleanRunner, 'packages/generation-capabilities'), { recursive: true })
    const managedKitDir = join(cleanHome, '.omnimux-dev/profiles/omnimux/.materialize-snapshots/plugins/dsh-ui-kit/lib')
    mkdirSync(managedKitDir, { recursive: true })
    writeFileSync(join(cleanHome, '.omnimux-dev/profiles/omnimux/.materialize-snapshots/plugins/dsh-ui-kit/package.json'), '{"name":"dsh-ui-kit","version":"0.1.0"}\n')
    writeFileSync(join(managedKitDir, 'index.js'), 'export {}\n')

    const devOnlySet = new Set(['omnimux-social', 'omnimux-tiktok-selection', 'omnimux-influencer'])
    for (const name of devOnlySet) {
      const targetDir = join(cleanRunner, 'plugins', name)
      const sourceDir = join(root, 'plugins', name)
      rmSync(join(targetDir, 'lib'), { recursive: true, force: true })
      rmSync(join(targetDir, 'scripts'), { recursive: true, force: true })
      rmSync(join(targetDir, 'src'), { recursive: true, force: true })
      mkdirSync(join(targetDir, 'scripts'), { recursive: true })
      mkdirSync(join(targetDir, 'src'), { recursive: true })
      copyFileSync(join(sourceDir, 'scripts/build-client.mjs'), join(targetDir, 'scripts/build-client.mjs'))
      cpSync(join(sourceDir, 'src/client'), join(targetDir, 'src/client'), { recursive: true })
      if (existsSync(join(sourceDir, 'src/shared'))) {
        cpSync(join(sourceDir, 'src/shared'), join(targetDir, 'src/shared'), { recursive: true })
      }
      if (existsSync(join(sourceDir, 'src/engine/proxy-parser.js'))) {
        mkdirSync(join(targetDir, 'src/engine'), { recursive: true })
        copyFileSync(join(sourceDir, 'src/engine/proxy-parser.js'), join(targetDir, 'src/engine/proxy-parser.js'))
      }
      if (existsSync(join(sourceDir, 'locale'))) {
        cpSync(join(sourceDir, 'locale'), join(targetDir, 'locale'), { recursive: true })
      }
      symlinkSync(join(sourceDir, 'node_modules'), join(targetDir, 'node_modules'))
    }
    seedProfile(cleanHome, '.omnimux-dev', devOnlySet)
    assertPluginAbsent(cleanHome, '.omnimux-dev', BOTS_PLUGIN_ID)
    const manifestBefore = readManifest(cleanHome, '.omnimux-dev')
    for (const name of devOnlySet) {
      assert.equal(Object.hasOwn(manifestBefore.dependencies, name), false)
      assert.equal(manifestBefore.dsh.profile.bundles.includes(name), false)
      assert.equal(existsSync(join(cleanRunner, 'plugins', name, 'lib', 'client.js')), false)
    }

    writeFileSync(join(cleanRunner, '.gitignore'), 'lib/\nnode_modules/\n')
    initRunner(cleanRunner)
    const result = spawnSync('bash', [join(cleanRunner, 'scripts/sync-to-app.sh')], {
      cwd: cleanRunner,
      encoding: 'utf8',
      env: {
        ...gitEnvironment(cleanHome),
        CI: 'true',
        npm_config_offline: 'true',
        OMNIMUX_SKIP_KIT_BUILD: '1',
        OMNIMUX_PLUGINS_DIR: join(cleanRunner, 'plugins'),
      },
    })
    assert.equal(result.status, 0, result.stderr || result.stdout)
    assertPluginAbsent(cleanHome, '.omnimux-dev', BOTS_PLUGIN_ID)
    const manifest = readManifest(cleanHome, '.omnimux-dev')
    const depMap = new Map(Object.entries(manifest.dependencies))
    for (const name of [...FIXTURE_ALPHA_IDS, ...devOnlySet]) {
      assert.equal(depMap.get(name), `file:.materialize-snapshots/plugins/${name}`)
      assert.ok(manifest.dsh.profile.bundles.includes(name))
      assert.ok(existsSync(join(profileDir(cleanHome, '.omnimux-dev'), '.materialize-snapshots/plugins', name)))
      assert.ok(existsSync(join(profileDir(cleanHome, '.omnimux-dev'), 'node_modules', name)))
    }
    for (const name of devOnlySet) {
      const builtClientPath = join(cleanRunner, 'plugins', name, 'lib', 'client.js')
      const materializedClientPath = join(profileDir(cleanHome, '.omnimux-dev'), '.materialize-snapshots/plugins', name, 'lib', 'client.js')
      assert.ok(existsSync(builtClientPath), `${name} real build-client.mjs must produce lib/client.js`)
      assert.ok(existsSync(materializedClientPath), `${name} built lib/client.js must materialize into Dev profile`)
      const bundleText = readFileSync(materializedClientPath, 'utf8')
      assert.ok(bundleText.includes(`id: "${name}"`), `${materializedClientPath} must wrap ${name}`)
      assert.ok(bundleText.includes(`${name}-entry`), `${materializedClientPath} must include updated entryId`)
    }
    assert.equal(readChannel(cleanHome, '.omnimux-dev'), 'development')
  })

  it('installs and enables Bots when explicitly selected for Dev sync', () => {
    const home = join(fixtureRoot, 'bots-opt-in-home')
    seedProfile(home, '.omnimux-dev')
    assertPluginAbsent(home, '.omnimux-dev', BOTS_PLUGIN_ID)
    const result = run(home, [BOTS_PLUGIN_ID])
    assert.equal(result.status, 0, result.stderr || result.stdout)

    const manifest = readManifest(home, '.omnimux-dev')
    assert.equal(manifest.dependencies['omnimux-bots'], 'file:.materialize-snapshots/plugins/omnimux-bots')
    assert.deepEqual(manifest.dsh.profile.bundles.filter(name => name === BOTS_PLUGIN_ID), [BOTS_PLUGIN_ID])
    const profile = profileDir(home, '.omnimux-dev')
    for (const directory of ['.materialize-snapshots/plugins', 'node_modules']) {
      const installed = JSON.parse(readFileSync(join(profile, directory, BOTS_PLUGIN_ID, 'package.json'), 'utf8'))
      assert.equal(installed.name, BOTS_PLUGIN_ID)
    }
  })

  it('filters Alpha remnants from Prod and keeps opt-in Beta plugins off by default unless explicitly requested', () => {
    const devManifestBefore = readFileSync(manifestPath(fixtureRoot, '.omnimux-dev'), 'utf8')
    const devMarkerBefore = readFileSync(markerPath(fixtureRoot, '.omnimux-dev'), 'utf8')
    const betaOptInPlugins = ['omnimux-bots', 'omnimux-influencer', 'omnimux-social', 'omnimux-tiktok-selection']

    const freshProdHome = join(fixtureRoot, 'fresh-prod-default-home')
    seedProfile(freshProdHome, '.omnimux', new Set([...FIXTURE_ALPHA_IDS, ...betaOptInPlugins]))
    const defaultProdResult = run(freshProdHome, ['--prod'])
    assert.equal(defaultProdResult.status, 0, defaultProdResult.stderr || defaultProdResult.stdout)
    for (const name of [...FIXTURE_ALPHA_IDS, ...betaOptInPlugins]) {
      assertPluginAbsent(freshProdHome, '.omnimux', name)
    }
    assert.ok(readManifest(freshProdHome, '.omnimux').dsh.profile.bundles.includes('omnimux-workflow'))

    const optInResult = run(freshProdHome, ['--prod', 'omnimux-bots'])
    assert.equal(optInResult.status, 0, optInResult.stderr || optInResult.stdout)
    assert.equal(readManifest(freshProdHome, '.omnimux').dependencies['omnimux-bots'], 'file:.materialize-snapshots/plugins/omnimux-bots')
    assert.ok(readManifest(freshProdHome, '.omnimux').dsh.profile.bundles.includes('omnimux-bots'))

    const result = run(fixtureRoot, ['--prod', FIXTURE_ALPHA_ID])
    assert.equal(result.status, 0, result.stderr || result.stdout)

    const profile = profileDir(fixtureRoot, '.omnimux')
    const manifest = readManifest(fixtureRoot, '.omnimux')
    const virtualEntries = readdirSync(join(profile, 'node_modules/.pnpm'))
    const prodDepMap = new Map(Object.entries(manifest.dependencies))
    for (const name of FIXTURE_ALPHA_IDS) {
      assert.equal(prodDepMap.get(name), undefined)
      assert.equal(manifest.dsh.profile.bundles.includes(name), false)
      assert.equal(existsSync(join(profile, '.materialize-snapshots/plugins', name)), false)
      assert.equal(existsSync(join(profile, 'node_modules', name)), false)
      assert.equal(virtualEntries.some(entry => entry === name || entry.startsWith(`${name}@`)), false)
    }
    assert.ok(manifest.dependencies['omnimux-workflow'])
    assert.ok(manifest.dsh.profile.bundles.includes('omnimux-workflow'))
    assert.ok(existsSync(join(profile, '.materialize-snapshots/plugins/omnimux-workflow')))
    assert.ok(existsSync(join(profile, 'node_modules/omnimux-workflow')))
    assert.equal(readChannel(fixtureRoot, '.omnimux'), 'production')
    assert.equal(readFileSync(manifestPath(fixtureRoot, '.omnimux-dev'), 'utf8'), devManifestBefore)
    assert.equal(readFileSync(markerPath(fixtureRoot, '.omnimux-dev'), 'utf8'), devMarkerBefore)
  })

  it('materializes the Host and compiled More menu for the same production channel', () => {
    const home = join(fixtureRoot, 'production-client-home')
    seedProfile(home, '.omnimux')
    const source = join(root, 'plugins/omnimux')
    const fixtureHub = join(fixturePlugins, 'omnimux')
    const client = 'lib/client.js'
    const builder = 'scripts/build-client.mjs'
    mkdirSync(join(fixtureHub, 'lib'), { recursive: true })
    mkdirSync(join(fixtureHub, 'scripts'), { recursive: true })
    copyFileSync(join(source, client), join(fixtureHub, client))
    writeFileSync(join(fixtureHub, builder), `await import(${JSON.stringify(pathToFileURL(join(source, builder)).href)})\n`)
    try {
      const result = run(home, ['--prod', 'omnimux'])
      assert.equal(result.status, 0, result.stderr || result.stdout)
      const staged = join(dirname(dirname(markerPath(home, '.omnimux'))), client)
      assert.equal(readChannel(home, '.omnimux'), 'production')
      const inlineChannel = readFileSync(staged, 'utf8').match(
        /^\/\/ src\/release-channel\.json\n[^\n]*\{\n\s*channel: "(\w+)"/m,
      )?.[1]
      assert.equal(inlineChannel, 'production')
      assert.equal(readFileSync(join(fixtureHub, client), 'utf8'), readFileSync(join(source, client), 'utf8'))
    } finally {
      rmSync(join(fixtureHub, client))
      rmSync(join(fixtureHub, builder))
    }
  })

  it('keeps Alpha in non-production profiles during a mixed-target sync and excludes retired ~/.dsh', () => {
    const dshManifestBefore = readFileSync(manifestPath(fixtureRoot, '.dsh'), 'utf8')
    const dshMarkerBefore = readFileSync(markerPath(fixtureRoot, '.dsh'), 'utf8')
    const result = run(fixtureRoot, ['--all', FIXTURE_ALPHA_ID])
    assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`)
    const devManifest = readManifest(fixtureRoot, '.omnimux-dev')
    assert.ok(devManifest.dependencies['omnimux-alpha-fixture'])
    assert.ok(devManifest.dsh.profile.bundles.includes(FIXTURE_ALPHA_ID))
    const prodManifest = readManifest(fixtureRoot, '.omnimux')
    assert.equal(prodManifest.dependencies['omnimux-alpha-fixture'], undefined)
    assert.equal(readChannel(fixtureRoot, '.omnimux'), 'production')
    assert.equal(readChannel(fixtureRoot, '.omnimux-dev'), 'development')
    assert.doesNotMatch(result.stdout, /\.dsh\/profiles\/omnimux/)
    assert.equal(readFileSync(manifestPath(fixtureRoot, '.dsh'), 'utf8'), dshManifestBefore)
    assert.equal(readFileSync(markerPath(fixtureRoot, '.dsh'), 'utf8'), dshMarkerBefore)
  })

  it('applies production policy to equivalent paths through both sync entrypoints', () => {
    const runner = join(fixtureRoot, 'alias-runner')
    mkdirSync(join(runner, 'scripts'), { recursive: true })
    mkdirSync(join(runner, 'plugins/omnimux/src'), { recursive: true })
    for (const name of ['sync-stable.sh', 'sync-to-app.sh', 'resolve-omnimux-profile.sh', 'sync-main.sh', 'plugin-lifecycle.mjs', 'profile-lock-archive.py', 'verify-profile-preflight.mjs', 'verify-profile-dependency-snapshots.mjs']) {
      copyFileSync(join(root, 'scripts', name), join(runner, 'scripts', name))
    }
    cpSync(fixturePlugins, join(runner, 'plugins'), { recursive: true })
    writeFileSync(join(runner, 'plugins/omnimux/src/plugin-lifecycle.json'), FIXTURE_ALPHA_REGISTRY)
    initRunner(runner)
    for (const entrypoint of ['sync-stable.sh', 'sync-to-app.sh']) {
      for (const alias of ['trailing-slash', 'dot', 'symlink']) {
        const home = join(fixtureRoot, `${entrypoint}-${alias}`)
        seedProfile(home, '.omnimux')
        const target = alias === 'trailing-slash' ? `${home}/.omnimux/`
          : alias === 'dot' ? `${home}/./.omnimux` : join(home, 'production-alias')
        if (alias === 'symlink') symlinkSync(join(home, '.omnimux'), target, 'dir')
        const result = spawnSync('bash', [join(runner, 'scripts', entrypoint), `--target=${target}`, '--skip-build', FIXTURE_ALPHA_ID], {
          cwd: runner,
          encoding: 'utf8',
          env: { ...gitEnvironment(home), CI: 'true', npm_config_offline: 'true', OMNIMUX_SYNC_VIA: 'internal', OMNIMUX_PLUGINS_DIR: join(runner, 'plugins') },
        })
        assert.equal(result.status, 0, `${entrypoint}/${alias}: ${result.stderr || result.stdout}`)
        assert.equal(readChannel(home, '.omnimux'), 'production')
        const manifest = readManifest(home, '.omnimux')
        const aliasDepMap = new Map(Object.entries(manifest.dependencies))
        for (const name of FIXTURE_ALPHA_IDS) {
          assert.equal(aliasDepMap.get(name), undefined)
          assert.equal(manifest.dsh.profile.bundles.includes(name), false)
          assert.equal(existsSync(join(profileDir(home, '.omnimux'), 'node_modules', name)), false)
        }
        assert.ok(manifest.dsh.profile.bundles.includes('omnimux-workflow'))
      }
    }
  })

  it('preserves the named plugin scope when sync-to-app targets Dev and Prod together', () => {
    const isolatedRoot = join(fixtureRoot, 'mixed-wrapper-runner')
    const isolatedScripts = join(isolatedRoot, 'scripts')
    const isolatedRegistry = join(isolatedRoot, 'plugins/omnimux/src')
    const isolatedPlugins = join(isolatedRoot, 'plugins')
    const isolatedHome = join(fixtureRoot, 'mixed-wrapper-home')
    const argsFile = join(isolatedRoot, 'stable-args.txt')
    mkdirSync(isolatedScripts, { recursive: true })
    mkdirSync(isolatedRegistry, { recursive: true })
    mkdirSync(join(isolatedHome, '.omnimux-dev'), { recursive: true })
    mkdirSync(join(isolatedHome, '.omnimux'), { recursive: true })
    writePackage(join(isolatedPlugins, 'omnimux-analytics'), 'omnimux-analytics')
    writePackage(join(isolatedPlugins, 'omnimux'), 'omnimux')
    for (const name of ['sync-to-app.sh', 'resolve-omnimux-profile.sh', 'sync-main.sh', 'plugin-lifecycle.mjs', 'profile-lock-archive.py']) {
      copyFileSync(join(root, 'scripts', name), join(isolatedScripts, name))
    }
    copyFileSync(join(root, 'plugins/omnimux/src/plugin-lifecycle.json'), join(isolatedRegistry, 'plugin-lifecycle.json'))
    writeFileSync(join(isolatedScripts, 'sync-stable.sh'), '#!/bin/bash\nprintf "%s\\n" "$@" > "$ARGS_FILE"\n')
    chmodSync(join(isolatedScripts, 'sync-stable.sh'), 0o755)
    initRunner(isolatedRoot)

    const result = spawnSync('bash', [
      join(isolatedScripts, 'sync-to-app.sh'),
      '--target=dev,prod',
      '--skip-build',
      'omnimux-analytics',
    ], {
      cwd: isolatedRoot,
      encoding: 'utf8',
      env: {
        ...gitEnvironment(isolatedHome),
        ARGS_FILE: argsFile,
        OMNIMUX_PLUGINS_DIR: isolatedPlugins,
      },
    })
    assert.equal(result.status, 0, result.stderr || result.stdout)
    assert.deepEqual(readFileSync(argsFile, 'utf8').trim().split('\n'), [
      '--target=dev,prod',
      'omnimux-analytics',
    ])
  })

  for (const [state, diagnostic] of [
    ['dirty', /已跟踪文件的未提交改动/],
    ['feature', /当前分支是 \[feature\/fixture\]/],
    ['ahead', /不等于最新 origin\/main/],
  ]) {
    it(`rejects a real ${state} repository before Dev or Prod writes`, () => {
      const runner = join(fixtureRoot, `rejected-${state}`)
      const home = join(fixtureRoot, `rejected-home-${state}`)
      copySyncScripts(runner)
      cpSync(fixturePlugins, join(runner, 'plugins'), { recursive: true })
      // dirty 必须是「已跟踪文件被改动」：先把它提交进基线，再在门禁前改回脏内容。
      if (state === 'dirty') writeFileSync(join(runner, 'uncommitted.txt'), 'committed baseline\n')
      initRunner(runner)
      if (state === 'dirty') writeFileSync(join(runner, 'uncommitted.txt'), 'dirty\n')
      if (state === 'feature') fixtureGit(runner, 'checkout', '-b', 'feature/fixture')
      if (state === 'ahead') fixtureGit(runner, '-c', 'commit.gpgsign=false', 'commit', '--allow-empty', '-m', 'Unaligned fixture')
      mkdirSync(home)
      const result = spawnSync('bash', [join(runner, 'scripts/sync-to-app.sh'), '--target=dev,prod', '--skip-build', 'omnimux-accounts'], {
        cwd: runner, encoding: 'utf8', env: { ...gitEnvironment(home), OMNIMUX_PLUGINS_DIR: join(runner, 'plugins') },
      })
      assert.equal(result.status, 1, result.stdout + result.stderr)
      assert.match(result.stderr, diagnostic)
      assert.deepEqual(readdirSync(home), [], 'rejection must precede profile creation')
    })
  }

  it('fails before writing when a selected production source is missing', () => {
    const before = readFileSync(manifestPath(fixtureRoot, '.omnimux'), 'utf8')
    const result = run(fixtureRoot, ['--prod', 'missing-plugin'])
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /源码缺失/)
    assert.equal(readFileSync(manifestPath(fixtureRoot, '.omnimux'), 'utf8'), before)
    assert.equal(readChannel(fixtureRoot, '.omnimux'), 'production')
  })

  it('rejects a malformed lifecycle registry before touching a target', () => {
    const isolatedRoot = join(fixtureRoot, 'malformed-registry-runner')
    const isolatedScripts = join(isolatedRoot, 'scripts')
    const isolatedRegistry = join(isolatedRoot, 'plugins/omnimux/src')
    const isolatedHome = join(fixtureRoot, 'malformed-registry-home')
    const isolatedProfile = profileDir(isolatedHome, '.omnimux')
    mkdirSync(isolatedScripts, { recursive: true })
    mkdirSync(isolatedRegistry, { recursive: true })
    mkdirSync(isolatedProfile, { recursive: true })
    for (const name of ['sync-stable.sh', 'sync-to-app.sh', 'resolve-omnimux-profile.sh', 'sync-main.sh', 'plugin-lifecycle.mjs', 'profile-lock-archive.py']) {
      copyFileSync(join(root, 'scripts', name), join(isolatedScripts, name))
    }
    writeFileSync(join(isolatedRegistry, 'plugin-lifecycle.json'), '{ malformed\n')
    const sentinel = '{"sentinel":"unchanged"}\n'
    writeFileSync(join(isolatedProfile, 'package.json'), sentinel)

    const result = spawnSync('bash', [join(isolatedScripts, 'sync-stable.sh'), '--prod'], {
      cwd: isolatedRoot,
      encoding: 'utf8',
      env: { ...gitEnvironment(isolatedHome), OMNIMUX_SYNC_VIA: 'internal' },
    })
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /无法读取 Alpha 插件生命周期注册表/)
    assert.equal(readFileSync(join(isolatedProfile, 'package.json'), 'utf8'), sentinel)

    initRunner(isolatedRoot)
    const wrapperResult = spawnSync('bash', [join(isolatedScripts, 'sync-to-app.sh'), '--prod', '--skip-build'], {
      cwd: isolatedRoot,
      encoding: 'utf8',
      env: { ...gitEnvironment(isolatedHome) },
    })
    assert.notEqual(wrapperResult.status, 0)
    assert.match(wrapperResult.stderr, /无法读取 Alpha 插件生命周期注册表/)
    assert.equal(readFileSync(join(isolatedProfile, 'package.json'), 'utf8'), sentinel)
  })
})
