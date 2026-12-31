import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, cpSync, existsSync, lstatSync, mkdirSync, readFileSync, readlinkSync, readdirSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { assertCorepackOnPath, fakeGitPath, copySyncScripts, syncStablePluginIds } from './sync-fixtures.test.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const syncToAppScript = join(root, 'scripts/sync-to-app.sh')
let syncStableScript
const presetFixture = join(tmpdir(), `sync-presets-fixture-${process.pid}`)
const syncPresetsScript = join(presetFixture, 'scripts/sync-agent-presets.sh')

describe('OmniMux Profile Target Selection Matrix', () => {
  const fakeHome = join(tmpdir(), 'test-fake-home-omnimux-' + Date.now())
  const fixturePlugins = join(fakeHome, 'plugins')
  let gitPath

  function syncEnv(extra = {}) {
    return {
      ...process.env,
      OMNIMUX_SYNC_VIA: 'internal',
      OMNIMUX_PLUGINS_DIR: fixturePlugins,
      HOME: fakeHome,
      // 重定向 HOME 会把 corepack 的缓存目录一起挪走，于是每次同步都得重新下载被 pin 的
      // pnpm：网络当时的状态决定了检查是绿是红。缓存位置本来与 HOME 无关，固定住它即可。
      // 刻意不关 corepack 联网——那会把偶发红换成「缓存不在时必然红」。
      COREPACK_HOME: process.env.COREPACK_HOME ?? `${process.env.HOME}/.cache/node/corepack`,
      COREPACK_DEFAULT_TO_LATEST: '0',
      COREPACK_ENABLE_AUTO_PIN: '0',
      CI: 'true',
      npm_config_offline: 'true',
      ...extra,
      PATH: `${gitPath}:${extra.PATH || process.env.PATH}`,
    }
  }

  function writeFixturePlugin(name, version = '1.0.0', revision = version, extra = {}) {
    const plugin = join(fixturePlugins, name)
    mkdirSync(plugin, { recursive: true })
    writeFileSync(join(plugin, 'package.json'), JSON.stringify({
      name,
      version,
      main: 'index.js',
      dsh: { bundle: { patch: './cordis.patch.yml' } },
      ...extra,
    }, null, 2) + '\n')
    writeFileSync(join(plugin, 'index.js'), `module.exports = { name: ${JSON.stringify(name)}, revision: ${JSON.stringify(revision)} }\n`)
    writeFileSync(join(plugin, 'cordis.patch.yml'), '[]\n')
  }

  before(() => {
    assertCorepackOnPath()
    copySyncScripts(fakeHome)
    syncStableScript = join(fakeHome, 'scripts/sync-stable.sh')
    gitPath = fakeGitPath(fakeHome, fakeHome, '')
    // Keep the real preset implementation, but never address installed Apps.
    mkdirSync(join(presetFixture, 'scripts'), { recursive: true })
    cpSync(join(root, 'presets'), join(presetFixture, 'presets'), { recursive: true })
    cpSync(join(root, 'scripts/resolve-omnimux-profile.sh'), join(presetFixture, 'scripts/resolve-omnimux-profile.sh'))
    writeFileSync(syncPresetsScript, readFileSync(join(root, 'scripts/sync-agent-presets.sh'), 'utf8')
      .replaceAll('/Applications/', `${presetFixture}/Applications/`))
    for (const name of syncStablePluginIds()) writeFixturePlugin(name, '1.0.0')
    writeFixturePlugin('dsh-ui-kit', '1.0.0')
    // 创建包含 profiles/omnimux/package.json 的测试环境
    for (const sub of ['.omnimux-dev', '.omnimux', '.dsh']) {
      const p = join(fakeHome, sub, 'profiles', 'omnimux')
      mkdirSync(p, { recursive: true })
      writeFileSync(join(p, 'pnpm-workspace.yaml'), 'packages:\n  - .\n')
      writeFileSync(join(p, 'package.json'), JSON.stringify({
        name: 'omnimux-profile-mock',
        dependencies: {},
        dsh: { profile: { bundles: [] } }
      }, null, 2))
    }
  })

  after(() => {
    try {
      rmSync(fakeHome, { recursive: true, force: true })
      rmSync(presetFixture, { recursive: true, force: true })
    } catch {}
  })

  it('sync-to-app.sh help shows managed target parameter options without retired --dsh', () => {
    const res = spawnSync('bash', [
      syncToAppScript,
      '--help'
    ], {
      cwd: root,
      encoding: 'utf8',
    })
    assert.equal(res.status, 1)
    assert.match(res.stdout, /默认：构建并同步全部清单插件到 ~\/\.omnimux-dev/)
    assert.match(res.stdout, /--prod/)
    assert.doesNotMatch(res.stdout, /--dsh/)
    assert.match(res.stdout, /--all/)
  })

  it('sync-stable.sh targets only ~/.omnimux-dev by default', () => {
    const res = spawnSync('bash', [
      syncStableScript,
      'omnimux-video'
    ], {
      cwd: root,
      env: syncEnv(),
      encoding: 'utf8',
    })
    assert.equal(res.status, 0, res.stdout + res.stderr)
    assert.match(res.stdout, /\.omnimux-dev\/profiles\/omnimux/)
    assert.doesNotMatch(res.stdout, new RegExp(fakeHome + '/\\.omnimux/profiles'))
    assert.doesNotMatch(res.stdout, new RegExp(fakeHome + '/\\.dsh/profiles'))
  })

  it('sync-stable.sh targets ~/.omnimux when --prod is passed', () => {
    const res = spawnSync('bash', [
      syncStableScript,
      '--prod',
      'omnimux-video'
    ], {
      cwd: root,
      env: syncEnv(),
      encoding: 'utf8',
    })
    assert.equal(res.status, 0)
    assert.match(res.stdout, /\.omnimux\/profiles\/omnimux/)
    assert.doesNotMatch(res.stdout, new RegExp(fakeHome + '/\\.omnimux-dev/profiles'))
    assert.doesNotMatch(res.stdout, new RegExp(fakeHome + '/\\.dsh/profiles'))
  })

  it('sync entrypoints fail loudly when retired --dsh / dsh target is requested', () => {
    const dshManifestPath = join(fakeHome, '.dsh', 'profiles', 'omnimux', 'package.json')
    const dshManifestBefore = readFileSync(dshManifestPath, 'utf8')
    const cases = [
      [syncStableScript, ['--dsh', 'omnimux-video']],
      [syncStableScript, ['--target=dsh', 'omnimux-video']],
      [syncStableScript, ['--target=dsh-desktop', 'omnimux-video']],
      [syncToAppScript, ['--dsh', 'omnimux-video']],
      [syncToAppScript, ['--target=dsh', 'omnimux-video']],
    ]
    for (const [script, args] of cases) {
      const res = spawnSync('bash', [script, ...args], {
        cwd: root,
        env: syncEnv(),
        encoding: 'utf8',
      })
      assert.notEqual(res.status, 0, `expected non-zero exit for ${script} ${args.join(' ')}`)
      assert.match(res.stderr, /已退役/, `expected retirement message for ${script} ${args.join(' ')}: ${res.stderr}`)
    }
    const envRes = spawnSync('bash', [syncStableScript, 'omnimux-video'], {
      cwd: root,
      env: syncEnv({ OMNIMUX_SYNC_TARGETS: 'dsh' }),
      encoding: 'utf8',
    })
    assert.notEqual(envRes.status, 0)
    assert.match(envRes.stderr, /已退役/)
    assert.equal(readFileSync(dshManifestPath, 'utf8'), dshManifestBefore)
  })

  it('sync-stable.sh broadcasts to managed profiles (~/.omnimux-dev and ~/.omnimux) when --all is passed, excluding ~/.dsh', () => {
    const res = spawnSync('bash', [
      syncStableScript,
      '--all',
      'omnimux-video'
    ], {
      cwd: root,
      env: syncEnv(),
      encoding: 'utf8',
    })
    assert.equal(res.status, 0, res.stdout + res.stderr)
    assert.match(res.stdout, /\.omnimux-dev\/profiles\/omnimux/)
    assert.match(res.stdout, /\.omnimux\/profiles\/omnimux/)
    assert.doesNotMatch(res.stdout, new RegExp(fakeHome + '/\\.dsh/profiles'))
  })

  it('sync-stable.sh supports --target=dev,prod multi-selection', () => {
    const res = spawnSync('bash', [
      syncStableScript,
      '--target=dev,prod',
      'omnimux-video'
    ], {
      cwd: root,
      env: syncEnv(),
      encoding: 'utf8',
    })
    assert.equal(res.status, 0, res.stdout + res.stderr)
    assert.match(res.stdout, /\.omnimux-dev\/profiles\/omnimux/)
    assert.match(res.stdout, /\.omnimux\/profiles\/omnimux/)
    assert.doesNotMatch(res.stdout, new RegExp(fakeHome + '/\\.dsh/profiles'))
  })

  it('sync-stable.sh puts @deepseek-ai/dsh-base before omnimux in bundles', () => {
    const profile = join(fakeHome, '.omnimux-dev', 'profiles', 'omnimux')
    rmSync(join(profile, 'node_modules'), { recursive: true, force: true })
    rmSync(join(profile, '.materialize-snapshots'), { recursive: true, force: true })
    rmSync(join(profile, 'pnpm-lock.yaml'), { force: true })
    // Seed the wrong order that produced: patch: entry llm-pi-ai not found
    writeFileSync(join(profile, 'package.json'), JSON.stringify({
      name: 'omnimux-profile-mock',
      dependencies: {},
      dsh: {
        profile: {
          bundles: [
            'omnimux',
            'omnimux-workflow',
            '@deepseek-ai/dsh-base',
            '@deepseek-ai/dsh-web-app',
            'dsh-better-sidebar',
          ],
        },
      },
    }, null, 2) + '\n')
    // Declare dsh.bundle so omnimux stays on the load list after sync.
    mkdirSync(join(profile, 'node_modules', 'omnimux'), { recursive: true })
    writeFileSync(join(profile, 'node_modules', 'omnimux', 'package.json'), JSON.stringify({
      name: 'omnimux',
      dsh: { bundle: { patch: './cordis.patch.yml' } },
    }, null, 2) + '\n')

    const res = spawnSync('bash', [
      syncStableScript,
      'omnimux',
    ], {
      cwd: root,
      env: syncEnv(),
      encoding: 'utf8',
    })
    assert.equal(res.status, 0)
    assert.match(res.stdout, /纠正 bundles 顺序/)

    const next = JSON.parse(readFileSync(join(profile, 'package.json'), 'utf8'))
    const bundles = next.dsh.profile.bundles
    const baseAt = bundles.indexOf('@deepseek-ai/dsh-base')
    const omnimuxAt = bundles.indexOf('omnimux')
    assert.ok(baseAt >= 0, 'dsh-base must remain listed')
    assert.ok(omnimuxAt >= 0, 'omnimux must remain listed')
    assert.ok(baseAt < omnimuxAt, `expected dsh-base before omnimux, got ${JSON.stringify(bundles)}`)
    assert.equal(bundles[0], '@deepseek-ai/dsh-base')
    assert.equal(bundles[1], '@deepseek-ai/dsh-web-app')
  })

  it('requires old self-references to be selected, then keeps all managed entries loadable after a repeated pnpm sync', () => {
    const migrationHome = join(tmpdir(), 'test-managed-materialization-' + Date.now())
    const profile = join(migrationHome, '.omnimux-dev', 'profiles', 'omnimux')
    mkdirSync(profile, { recursive: true })
    writeFileSync(join(profile, 'pnpm-workspace.yaml'), 'packages:\n  - .\nnodeLinker: hoisted\n')
    writeFileSync(join(profile, 'package.json'), JSON.stringify({
      name: 'managed-materialization-profile',
      private: true,
      dependencies: {
        'omnimux-assets': 'file:node_modules/omnimux-assets',
        'dsh-ui-kit': 'file:./node_modules/dsh-ui-kit',
      },
      dsh: { profile: { bundles: [] } },
    }, null, 2) + '\n')
    const managedKit = join(profile, '.materialize-snapshots', 'plugins', 'dsh-ui-kit')
    mkdirSync(managedKit, { recursive: true })
    writeFileSync(join(managedKit, 'package.json'), readFileSync(join(fixturePlugins, 'dsh-ui-kit', 'package.json')))
    writeFileSync(join(managedKit, 'index.js'), "module.exports = { revision: 'managed-kit' }\n")
    writeFileSync(join(managedKit, 'cordis.patch.yml'), readFileSync(join(fixturePlugins, 'dsh-ui-kit', 'cordis.patch.yml')))
    const managedKitEntry = readFileSync(join(managedKit, 'index.js'), 'utf8')
    writeFixturePlugin('omnimux-video', '1.0.0', 'first')
    writeFixturePlugin('omnimux-assets', '1.0.0', 'assets', {
      dependencies: { 'dsh-ui-kit': 'file:../../../../personal/dsh-ui-kit' },
    })

    try {
      const manifestBeforeRejectedSingle = readFileSync(join(profile, 'package.json'), 'utf8')
      const kitBeforeRejectedSingle = readFileSync(join(managedKit, 'index.js'), 'utf8')
      const single = spawnSync('bash', [syncStableScript, 'omnimux-video'], {
        cwd: root,
        env: syncEnv({ HOME: migrationHome }),
        encoding: 'utf8',
      })
      assert.notEqual(single.status, 0)
      assert.match(single.stderr, /未选中的旧物化依赖 omnimux-assets/)
      assert.ok(!existsSync(join(profile, '.materialize-snapshots', 'plugins', 'omnimux-video')))
      assert.equal(readFileSync(join(profile, 'package.json'), 'utf8'), manifestBeforeRejectedSingle)
      assert.equal(readFileSync(join(managedKit, 'index.js'), 'utf8'), kitBeforeRejectedSingle)

      const first = spawnSync('bash', [syncStableScript], {
        cwd: root,
        env: syncEnv({ HOME: migrationHome }),
        encoding: 'utf8',
      })
      assert.equal(first.status, 0, `${first.stdout}\n${first.stderr}`)

      const manifest = JSON.parse(readFileSync(join(profile, 'package.json'), 'utf8'))
      for (const name of ['omnimux-video', 'omnimux-assets']) {
        assert.equal(manifest.dependencies[name], `file:.materialize-snapshots/plugins/${name}`)
        assert.ok(existsSync(join(profile, '.materialize-snapshots', 'plugins', name, 'package.json')))
      }
      assert.equal(manifest.dependencies['dsh-ui-kit'], 'file:.materialize-snapshots/plugins/dsh-ui-kit')
      const stagedAssets = JSON.parse(readFileSync(join(profile, '.materialize-snapshots', 'plugins', 'omnimux-assets', 'package.json'), 'utf8'))
      assert.equal(stagedAssets.dependencies['dsh-ui-kit'], 'file:../dsh-ui-kit')
      assert.ok(existsSync(join(profile, '.materialize-snapshots', 'plugins', 'dsh-ui-kit', 'package.json')))
      assert.equal(
        readFileSync(join(profile, '.materialize-snapshots', 'plugins', 'dsh-ui-kit', 'index.js'), 'utf8'),
        managedKitEntry,
        'sync-stable reads the managed kit source without overwriting it from node_modules',
      )
      const requireFromProfile = createRequire(join(profile, 'package.json'))
      assert.equal(requireFromProfile('omnimux-video').revision, 'first')
      assert.equal(requireFromProfile('omnimux-assets').revision, 'assets')

      const nextVideoEntry = join(fixturePlugins, 'omnimux-video', 'index.js.next')
      writeFileSync(nextVideoEntry, "module.exports = { name: 'omnimux-video', revision: 'second' }\n")
      renameSync(nextVideoEntry, join(fixturePlugins, 'omnimux-video', 'index.js'))
      const second = spawnSync('bash', [syncStableScript, 'omnimux-video'], {
        cwd: root,
        env: syncEnv({ HOME: migrationHome }),
        encoding: 'utf8',
      })
      assert.equal(second.status, 0, second.stderr)
      delete requireFromProfile.cache[requireFromProfile.resolve('omnimux-video')]
      assert.equal(requireFromProfile('omnimux-video').revision, 'second')
      assert.equal(requireFromProfile('omnimux-assets').revision, 'assets')
      assert.match(second.stdout, /刷新本轮受管 file: 入口 \([^)]*omnimux-video[^)]*\)/)
      assert.match(second.stdout, /已核验 omnimux-video@1\.0\.0 index\.js \+ \d+ 个打包文件/)
      assert.match(second.stdout, /已核验 omnimux-assets@1\.0\.0 index\.js \+ \d+ 个打包文件/)
    } finally {
      rmSync(migrationHome, { recursive: true, force: true })
    }
  })

  it('refreshes the managed kit on full sync when its same-version source changes', () => {
    const fullHome = join(tmpdir(), 'test-managed-full-kit-refresh-' + Date.now())
    const profile = join(fullHome, '.omnimux-dev', 'profiles', 'omnimux')
    const snapshotPlugins = join(profile, '.materialize-snapshots', 'plugins')
    const kit = join(snapshotPlugins, 'dsh-ui-kit')
    const installedKit = join(profile, 'node_modules', 'dsh-ui-kit', 'index.js')
    mkdirSync(kit, { recursive: true })
    writeFileSync(join(profile, 'pnpm-workspace.yaml'), 'packages:\n  - .\nnodeLinker: hoisted\n')
    writeFileSync(join(profile, 'package.json'), JSON.stringify({
      name: 'managed-full-kit-refresh', private: true,
      dependencies: Object.fromEntries([
        ...syncStablePluginIds(),
        'dsh-ui-kit',
      ].map(name => [name, `file:.materialize-snapshots/plugins/${name}`])),
      dsh: { profile: { bundles: [] } },
    }, null, 2) + '\n')
    for (const name of [...syncStablePluginIds(), 'dsh-ui-kit']) {
      cpSync(join(fixturePlugins, name), join(snapshotPlugins, name), { recursive: true })
    }
    const assetManifestPath = join(snapshotPlugins, 'omnimux-assets', 'package.json')
    const assetManifest = JSON.parse(readFileSync(assetManifestPath, 'utf8'))
    assetManifest.dependencies = { 'dsh-ui-kit': 'file:../dsh-ui-kit' }
    writeFileSync(assetManifestPath, JSON.stringify(assetManifest, null, 2) + '\n')
    writeFileSync(join(kit, 'index.js'), "module.exports = { revision: 'before' }\n")

    try {
      const initial = spawnSync('corepack', ['pnpm', 'install'], { cwd: profile, env: syncEnv({ HOME: fullHome }), encoding: 'utf8' })
      assert.equal(initial.status, 0, `${initial.stdout}\n${initial.stderr}`)
      assert.match(readFileSync(installedKit, 'utf8'), /before/)
      const nextKitEntry = join(kit, 'index.js.next')
      writeFileSync(nextKitEntry, "module.exports = { revision: 'after' }\n")
      renameSync(nextKitEntry, join(kit, 'index.js'))

      const result = spawnSync('bash', [syncStableScript], { cwd: root, env: syncEnv({ HOME: fullHome }), encoding: 'utf8' })
      assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`)
      assert.match(result.stdout, /刷新本轮受管 file: 入口 .*dsh-ui-kit/)
      assert.match(readFileSync(installedKit, 'utf8'), /after/)
    } finally {
      rmSync(fullHome, { recursive: true, force: true })
    }
  })

  it('restores a selected managed file package when its pnpm install fails', () => {
    const failureHome = join(tmpdir(), 'test-managed-file-refresh-restore-' + Date.now())
    const profile = join(failureHome, '.omnimux-dev', 'profiles', 'omnimux')
    const bin = join(failureHome, 'bin')
    const plugin = join(fixturePlugins, 'omnimux-refresh-restore')
    const installedEntry = join(profile, 'node_modules', 'omnimux-refresh-restore', 'index.js')
    mkdirSync(profile, { recursive: true })
    mkdirSync(bin, { recursive: true })
    writeFileSync(join(profile, 'pnpm-workspace.yaml'), 'packages:\n  - .\nnodeLinker: hoisted\n')
    writeFileSync(join(profile, 'package.json'), JSON.stringify({ name: 'managed-file-refresh-restore', private: true, dependencies: {}, dsh: { profile: { bundles: [] } } }, null, 2) + '\n')
    writeFixturePlugin('omnimux-refresh-restore', '1.0.0', 'before')

    try {
      const initial = spawnSync('bash', [syncStableScript, 'omnimux-refresh-restore'], { cwd: root, env: syncEnv({ HOME: failureHome }), encoding: 'utf8' })
      assert.equal(initial.status, 0, initial.stderr)
      assert.match(readFileSync(installedEntry, 'utf8'), /before/)
      const nextEntry = join(plugin, 'index.js.next')
      writeFileSync(nextEntry, "module.exports = { name: 'omnimux-refresh-restore', revision: 'after' }\n")
      renameSync(nextEntry, join(plugin, 'index.js'))
      const failLog = join(failureHome, 'pnpm.log')
      const realCorepack = join(dirname(process.execPath), 'corepack')
      const fakeCorepack = join(bin, 'corepack')
      writeFileSync(fakeCorepack, `#!/bin/bash\nprintf '%s\\n' "$*" >> ${JSON.stringify(failLog)}\nif [ "$1" = pnpm ] && [ "$2" = install ]; then exit 79; fi\n${JSON.stringify(realCorepack)} "$@"\n`)
      chmodSync(fakeCorepack, 0o755)

      const failed = spawnSync('bash', [syncStableScript, 'omnimux-refresh-restore'], {
        cwd: root,
        env: syncEnv({ HOME: failureHome, PATH: `${bin}:${process.env.PATH}` }),
        encoding: 'utf8',
      })
      assert.equal(failed.status, 1, `${failed.stdout}\n${failed.stderr}`)
      assert.match(failed.stderr, /已恢复本轮暂存的 file: 安装入口/)
      assert.match(readFileSync(installedEntry, 'utf8'), /before/)
      assert.match(readFileSync(failLog, 'utf8'), /^pnpm install$/m)
      assert.equal(readdirSync(profile).filter(name => name.startsWith('.pnpm-file-refresh.')).length, 0)
    } finally {
      rmSync(failureHome, { recursive: true, force: true })
    }
  })

  it('restores a selected managed file package when post-install fingerprint verification fails', () => {
    const failureHome = join(tmpdir(), 'test-managed-file-refresh-fingerprint-restore-' + Date.now())
    const profile = join(failureHome, '.omnimux-dev', 'profiles', 'omnimux')
    const bin = join(failureHome, 'bin')
    const plugin = join(fixturePlugins, 'omnimux-fingerprint-restore')
    const installedEntry = join(profile, 'node_modules', 'omnimux-fingerprint-restore', 'index.js')
    mkdirSync(profile, { recursive: true })
    mkdirSync(bin, { recursive: true })
    writeFileSync(join(profile, 'pnpm-workspace.yaml'), 'packages:\n  - .\nnodeLinker: hoisted\n')
    writeFileSync(join(profile, 'package.json'), JSON.stringify({ name: 'managed-file-refresh-fingerprint-restore', private: true, dependencies: {}, dsh: { profile: { bundles: [] } } }, null, 2) + '\n')
    writeFixturePlugin('omnimux-fingerprint-restore', '1.0.0', 'before')

    try {
      const initial = spawnSync('bash', [syncStableScript, 'omnimux-fingerprint-restore'], { cwd: root, env: syncEnv({ HOME: failureHome }), encoding: 'utf8' })
      assert.equal(initial.status, 0, initial.stderr)
      const nextEntry = join(plugin, 'index.js.next')
      writeFileSync(nextEntry, "module.exports = { name: 'omnimux-fingerprint-restore', revision: 'after' }\n")
      renameSync(nextEntry, join(plugin, 'index.js'))
      const realCorepack = join(dirname(process.execPath), 'corepack')
      const fakeCorepack = join(bin, 'corepack')
      writeFileSync(fakeCorepack, `#!/bin/bash\n${JSON.stringify(realCorepack)} "$@"\nresult=$?\nif [ "$result" -eq 0 ] && [ "$1" = pnpm ] && [ "$2" = install ]; then rm -f ${JSON.stringify(installedEntry)}; fi\nexit "$result"\n`)
      chmodSync(fakeCorepack, 0o755)

      const failed = spawnSync('bash', [syncStableScript, 'omnimux-fingerprint-restore'], {
        cwd: root,
        env: syncEnv({ HOME: failureHome, PATH: `${bin}:${process.env.PATH}` }),
        encoding: 'utf8',
      })
      assert.equal(failed.status, 1, `${failed.stdout}\n${failed.stderr}`)
      assert.match(failed.stderr, /已安装包入口缺失: omnimux-fingerprint-restore → index\.js/)
      assert.match(failed.stderr, /物化核验失败；已恢复本轮暂存的 file: 安装入口/)
      assert.match(readFileSync(installedEntry, 'utf8'), /before/)
      assert.equal(readdirSync(profile).filter(name => name.startsWith('.pnpm-file-refresh.')).length, 0)
    } finally {
      rmSync(failureHome, { recursive: true, force: true })
    }
  })

  it('rejects an external plugin link before install or writes to its source, selected or not', () => {
    const testHome = join(tmpdir(), 'test-external-plugin-link-' + Date.now())
    const target = join(testHome, 'Custom Target')
    const profile = join(target, 'profiles', 'omnimux')
    const snapshots = join(profile, '.materialize-snapshots', 'plugins')
    const linkedWorkflow = join(profile, 'node_modules', 'omnimux-workflow')
    const workflowSource = join(fixturePlugins, 'omnimux-workflow')
    mkdirSync(snapshots, { recursive: true })
    mkdirSync(join(profile, 'node_modules'), { recursive: true })
    writeFileSync(join(profile, 'package.json'), JSON.stringify({
      name: 'external-link-profile', private: true,
      dependencies: { omnimux: 'file:.materialize-snapshots/plugins/omnimux',
        'omnimux-workflow': 'file:.materialize-snapshots/plugins/omnimux-workflow' },
      dsh: { profile: { bundles: [] } },
    }) + '\n')
    cpSync(join(fixturePlugins, 'omnimux'), join(snapshots, 'omnimux'), { recursive: true })
    cpSync(workflowSource, join(snapshots, 'omnimux-workflow'), { recursive: true })
    symlinkSync(workflowSource, linkedWorkflow)
    const manifest = readFileSync(join(profile, 'package.json'))
    const source = readFileSync(join(workflowSource, 'index.js'))
    try {
      for (const selected of ['omnimux', 'omnimux-workflow']) {
        const result = spawnSync('bash', [syncStableScript, `--target=${target}`, selected], {
          cwd: root, env: syncEnv({ HOME: testHome }), encoding: 'utf8',
        })
        assert.equal(result.status, 1, `${result.stdout}\n${result.stderr}`)
        assert.match(result.stderr, /已安装包解析到 profile 外部: omnimux-workflow/)
        assert.ok(lstatSync(linkedWorkflow).isSymbolicLink())
        assert.equal(readlinkSync(linkedWorkflow), workflowSource)
        assert.equal(existsSync(join(workflowSource, 'node_modules')), false)
        assert.deepEqual(readFileSync(join(workflowSource, 'index.js')), source)
        assert.deepEqual(readFileSync(join(profile, 'package.json')), manifest)
        assert.equal(readdirSync(profile).some(name => name.startsWith('.pnpm-file-refresh.')), false)
      }
    } finally {
      rmSync(testHome, { recursive: true, force: true })
    }
  })

  it('fails closed when pnpm leaves a managed package without its declared entry', () => {
    const validationHome = join(tmpdir(), 'test-managed-validation-' + Date.now())
    const profile = join(validationHome, '.omnimux-dev', 'profiles', 'omnimux')
    mkdirSync(profile, { recursive: true })
    if (!existsSync(join(profile, 'pnpm-workspace.yaml'))) {
      writeFileSync(join(profile, 'pnpm-workspace.yaml'), 'packages:\n  - .\n')
    }
    writeFileSync(join(profile, 'package.json'), JSON.stringify({
      name: 'managed-validation-profile', private: true, dependencies: {}, dsh: { profile: { bundles: [] } },
    }, null, 2) + '\n')
    writeFixturePlugin('omnimux-broken', '1.0.0', 'broken', { main: 'missing.js' })

    try {
      const result = spawnSync('bash', [syncStableScript, 'omnimux-broken'], {
        cwd: root,
        env: syncEnv({ HOME: validationHome }),
        encoding: 'utf8',
      })
      assert.notEqual(result.status, 0)
      assert.match(result.stderr, /已安装包入口缺失: omnimux-broken → missing\.js/)
    } finally {
      rmSync(validationHome, { recursive: true, force: true })
    }
  })

  it('requires the managed kit source before writing a selected kit-dependent plugin', () => {
    const kitHome = join(tmpdir(), 'test-managed-kit-source-' + Date.now())
    const profile = join(kitHome, '.omnimux-dev', 'profiles', 'omnimux')
    mkdirSync(join(profile, 'node_modules', 'dsh-ui-kit'), { recursive: true })
    writeFileSync(join(profile, 'package.json'), JSON.stringify({
      name: 'managed-kit-source-profile', private: true, dependencies: {}, dsh: { profile: { bundles: [] } },
    }, null, 2) + '\n')
    writeFileSync(join(profile, 'node_modules', 'dsh-ui-kit', 'package.json'), JSON.stringify({ name: 'dsh-ui-kit', version: '1.0.0', main: 'index.js' }) + '\n')
    writeFileSync(join(profile, 'node_modules', 'dsh-ui-kit', 'index.js'), "module.exports = { revision: 'node-modules-only' }\n")
    writeFixturePlugin('omnimux-assets', '1.0.0', 'assets', {
      dependencies: { 'dsh-ui-kit': 'file:../../../../personal/dsh-ui-kit' },
    })

    try {
      const manifestBefore = readFileSync(join(profile, 'package.json'), 'utf8')
      const installedKitBefore = readFileSync(join(profile, 'node_modules', 'dsh-ui-kit', 'index.js'), 'utf8')
      const result = spawnSync('bash', [syncStableScript], {
        cwd: root,
        env: syncEnv({ HOME: kitHome }),
        encoding: 'utf8',
      })
      assert.notEqual(result.status, 0)
      assert.match(result.stderr, /缺少受管 dsh-ui-kit/)
      assert.equal(readFileSync(join(profile, 'package.json'), 'utf8'), manifestBefore)
      assert.equal(readFileSync(join(profile, 'node_modules', 'dsh-ui-kit', 'index.js'), 'utf8'), installedKitBefore)
      assert.ok(!existsSync(join(profile, '.materialize-snapshots', 'plugins', 'omnimux-assets')))
      assert.ok(!existsSync(join(profile, '.materialize-snapshots', 'plugins', 'omnimux')))
    } finally {
      rmSync(kitHome, { recursive: true, force: true })
    }
  })

  it('requires the managed kit source when a selected plugin declares a semver dsh-ui-kit range', () => {
    const semverHome = join(tmpdir(), 'test-semver-missing-kit-source-' + Date.now())
    const semverPlugins = join(semverHome, 'plugins')
    const profile = join(semverHome, '.omnimux-dev', 'profiles', 'omnimux')
    copySyncScripts(semverHome)
    const semverGitPath = fakeGitPath(semverHome, semverHome, '')
    cpSync(fixturePlugins, semverPlugins, { recursive: true })
    mkdirSync(join(profile, 'node_modules', 'dsh-ui-kit'), { recursive: true })
    writeFileSync(join(profile, 'package.json'), JSON.stringify({
      name: 'semver-missing-kit-source-profile', private: true, dependencies: {}, dsh: { profile: { bundles: [] } },
    }, null, 2) + '\n')
    writeFileSync(join(profile, 'node_modules', 'dsh-ui-kit', 'package.json'), JSON.stringify({ name: 'dsh-ui-kit', version: '1.0.0', main: 'index.js' }) + '\n')
    writeFileSync(join(profile, 'node_modules', 'dsh-ui-kit', 'index.js'), "module.exports = { revision: 'node-modules-only' }\n")
    writeFileSync(join(semverPlugins, 'omnimux-assets', 'package.json'), JSON.stringify({
      name: 'omnimux-assets',
      version: '1.0.0',
      main: 'index.js',
      dsh: { bundle: { patch: './cordis.patch.yml' } },
      dependencies: { 'dsh-ui-kit': '^0.1.0' },
    }, null, 2) + '\n')

    try {
      const manifestBefore = readFileSync(join(profile, 'package.json'), 'utf8')
      const result = spawnSync('bash', [join(semverHome, 'scripts', 'sync-stable.sh'), 'omnimux-assets'], {
        cwd: semverHome,
        env: {
          ...syncEnv({ HOME: semverHome, OMNIMUX_PLUGINS_DIR: semverPlugins }),
          PATH: `${semverGitPath}:${process.env.PATH}`,
        },
        encoding: 'utf8',
      })
      assert.notEqual(result.status, 0)
      assert.match(result.stderr, /缺少受管 dsh-ui-kit/)
      assert.equal(readFileSync(join(profile, 'package.json'), 'utf8'), manifestBefore)
      assert.ok(!existsSync(join(profile, '.materialize-snapshots', 'plugins', 'omnimux-assets')))
    } finally {
      rmSync(semverHome, { recursive: true, force: true })
    }
  })

  it('rewrites semver dsh-ui-kit dependencies to the managed snapshot and resolves new subpath exports', () => {
    const semverHome = join(tmpdir(), 'test-semver-managed-kit-' + Date.now())
    const semverPlugins = join(semverHome, 'plugins')
    const profile = join(semverHome, '.omnimux-dev', 'profiles', 'omnimux')
    const managedKit = join(profile, '.materialize-snapshots', 'plugins', 'dsh-ui-kit')
    const staleNestedKit = join(profile, 'node_modules', 'omnimux-assets', 'node_modules', 'dsh-ui-kit')

    copySyncScripts(semverHome)
    const semverGitPath = fakeGitPath(semverHome, semverHome, '')
    cpSync(fixturePlugins, semverPlugins, { recursive: true })
    mkdirSync(managedKit, { recursive: true })
    mkdirSync(staleNestedKit, { recursive: true })
    writeFileSync(join(profile, 'pnpm-workspace.yaml'), 'packages:\n  - .\n\nnodeLinker: hoisted\nautoInstallPeers: false\n')
    writeFileSync(join(profile, 'package.json'), JSON.stringify({
      name: 'semver-managed-kit-profile',
      private: true,
      dependencies: {
        'dsh-ui-kit': 'file:.materialize-snapshots/plugins/dsh-ui-kit',
      },
      dsh: { profile: { bundles: [] } },
    }, null, 2) + '\n')
    writeFileSync(join(managedKit, 'package.json'), JSON.stringify({
      name: 'dsh-ui-kit',
      version: '0.1.0',
      type: 'module',
      main: './index.js',
      exports: {
        '.': './index.js',
        './release-channel': './release-channel.js',
        './package.json': './package.json',
      },
      files: ['index.js', 'release-channel.js'],
    }, null, 2) + '\n')
    writeFileSync(join(managedKit, 'index.js'), 'export const kit = true\n')
    writeFileSync(join(managedKit, 'release-channel.js'), "export const channelSentinel = 'managed-kit-release-channel'\n")
    writeFileSync(join(staleNestedKit, 'package.json'), JSON.stringify({
      name: 'dsh-ui-kit',
      version: '0.1.0',
      type: 'module',
      main: './index.js',
      exports: { '.': './index.js' },
    }, null, 2) + '\n')
    writeFileSync(join(staleNestedKit, 'index.js'), 'export const kit = false\n')

    writeFileSync(join(semverPlugins, 'omnimux-assets', 'package.json'), JSON.stringify({
      name: 'omnimux-assets',
      version: '1.0.0',
      type: 'module',
      main: 'index.js',
      dsh: { bundle: { patch: './cordis.patch.yml' } },
      dependencies: { 'dsh-ui-kit': '^0.1.0' },
    }, null, 2) + '\n')
    writeFileSync(
      join(semverPlugins, 'omnimux-assets', 'index.js'),
      "import { channelSentinel } from 'dsh-ui-kit/release-channel'\nexport const sentinel = channelSentinel\nexport function apply() {}\n",
    )

    try {
      const result = spawnSync('bash', [join(semverHome, 'scripts', 'sync-stable.sh'), 'omnimux-assets'], {
        cwd: semverHome,
        env: {
          ...syncEnv({ HOME: semverHome, OMNIMUX_PLUGINS_DIR: semverPlugins }),
          PATH: `${semverGitPath}:${process.env.PATH}`,
        },
        encoding: 'utf8',
      })
      assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`)
      const stagedPkg = JSON.parse(readFileSync(join(profile, '.materialize-snapshots', 'plugins', 'omnimux-assets', 'package.json'), 'utf8'))
      assert.equal(stagedPkg.dependencies['dsh-ui-kit'], 'file:../dsh-ui-kit')
      assert.equal(existsSync(staleNestedKit), false)
      const requireFromInstalledPlugin = createRequire(join(profile, 'node_modules', 'omnimux-assets', 'package.json'))
      const resolvedSubpath = requireFromInstalledPlugin.resolve('dsh-ui-kit/release-channel')
      assert.equal(realpathSync(resolvedSubpath).startsWith(realpathSync(join(profile, 'node_modules'))), true)
      const loaded = requireFromInstalledPlugin('./index.js')
      assert.equal(loaded.sentinel, 'managed-kit-release-channel')
    } finally {
      rmSync(semverHome, { recursive: true, force: true })
    }
  })

  // Property #527: invalid selected dependency declarations fail before writing Profile or snapshot files.
  it('fails closed before writing when a selected plugin has malformed dependencies or invalid dsh-ui-kit specs', () => {
    const cases = [
      ...[[], 'dsh-ui-kit', true].map(dependencies => ({
        label: JSON.stringify(dependencies),
        dependencies,
        expectedLine: (manifestFile) => `Error: Invalid dependencies field in ${manifestFile}`,
      })),
      ...['file:', '^not-a-version', '9007199254740992.0.0', 'workspace:*', 'latest'].map(spec => ({
        label: spec,
        dependencies: { 'dsh-ui-kit': spec },
        expectedLine: (manifestFile) => `Error: Invalid dsh-ui-kit dependency spec in ${manifestFile}: ${JSON.stringify(spec)}`,
      })),
    ]
    for (const testCase of cases) {
      const invalidHome = join(tmpdir(), 'test-invalid-kit-spec-' + Date.now() + '-' + Math.random().toString(16).slice(2))
      const invalidPlugins = join(invalidHome, 'plugins')
      const profile = join(invalidHome, '.omnimux-dev', 'profiles', 'omnimux')
      const managedKit = join(profile, '.materialize-snapshots', 'plugins', 'dsh-ui-kit')
      const manifestFile = join(invalidPlugins, 'omnimux-assets', 'package.json')

      copySyncScripts(invalidHome)
      const invalidGitPath = fakeGitPath(invalidHome, invalidHome, '')
      cpSync(fixturePlugins, invalidPlugins, { recursive: true })
      mkdirSync(managedKit, { recursive: true })
      writeFileSync(join(managedKit, 'package.json'), JSON.stringify({ name: 'dsh-ui-kit', version: '0.1.0', main: './index.js' }, null, 2) + '\n')
      writeFileSync(join(managedKit, 'index.js'), 'export const kit = true\n')
      writeFileSync(join(profile, 'package.json'), JSON.stringify({
        name: 'invalid-kit-spec-profile',
        private: true,
        dependencies: { 'dsh-ui-kit': 'file:.materialize-snapshots/plugins/dsh-ui-kit' },
        dsh: { profile: { bundles: [] } },
      }, null, 2) + '\n')
      writeFileSync(manifestFile, JSON.stringify({
        name: 'omnimux-assets',
        version: '1.0.0',
        main: 'index.js',
        dsh: { bundle: { patch: './cordis.patch.yml' } },
        dependencies: testCase.dependencies,
      }, null, 2) + '\n')

      try {
        const manifestBefore = readFileSync(join(profile, 'package.json'), 'utf8')
        const result = spawnSync('bash', [join(invalidHome, 'scripts', 'sync-stable.sh'), 'omnimux-assets'], {
          cwd: invalidHome,
          env: {
            ...syncEnv({ HOME: invalidHome, OMNIMUX_PLUGINS_DIR: invalidPlugins }),
            PATH: `${invalidGitPath}:${process.env.PATH}`,
          },
          encoding: 'utf8',
        })
        const expectedLine = testCase.expectedLine(manifestFile)
        assert.notEqual(result.status, 0, `${testCase.label} must fail closed`)
        assert.ok(
          result.stderr.split(/\r?\n/).includes(expectedLine),
          `${testCase.label} stderr must contain exact line: ${expectedLine}\nActual stderr:\n${result.stderr}`,
        )
        assert.equal(readFileSync(join(profile, 'package.json'), 'utf8'), manifestBefore, `${testCase.label} must not mutate profile`)
        assert.equal(existsSync(join(profile, '.materialize-snapshots', 'plugins', 'omnimux-assets')), false, `${testCase.label} must not write snapshot`)
      } finally {
        rmSync(invalidHome, { recursive: true, force: true })
      }
    }
  })

  it('accepts spaced comparator ranges and heals a broken selected snapshot during sync', () => {
    const healHome = join(tmpdir(), 'test-heal-selected-snapshot-' + Date.now())
    const healPlugins = join(healHome, 'plugins')
    const profile = join(healHome, '.omnimux-dev', 'profiles', 'omnimux')
    const managedKit = join(profile, '.materialize-snapshots', 'plugins', 'dsh-ui-kit')
    const brokenAssetsSnapshot = join(profile, '.materialize-snapshots', 'plugins', 'omnimux-assets')

    copySyncScripts(healHome)
    const healGitPath = fakeGitPath(healHome, healHome, '')
    cpSync(fixturePlugins, healPlugins, { recursive: true })
    mkdirSync(managedKit, { recursive: true })
    mkdirSync(brokenAssetsSnapshot, { recursive: true })
    writeFileSync(join(profile, 'pnpm-workspace.yaml'), 'packages:\n  - .\n\nnodeLinker: hoisted\nautoInstallPeers: false\n')
    writeFileSync(join(profile, 'package.json'), JSON.stringify({
      name: 'heal-selected-snapshot-profile',
      private: true,
      dependencies: {
        'dsh-ui-kit': 'file:.materialize-snapshots/plugins/dsh-ui-kit',
        'omnimux-assets': 'file:.materialize-snapshots/plugins/omnimux-assets',
      },
      dsh: { profile: { bundles: [] } },
    }, null, 2) + '\n')
    writeFileSync(join(managedKit, 'package.json'), JSON.stringify({
      name: 'dsh-ui-kit',
      version: '0.1.0',
      type: 'module',
      main: './index.js',
      exports: {
        '.': './index.js',
        './release-channel': './release-channel.js',
        './package.json': './package.json',
      },
      files: ['index.js', 'release-channel.js'],
    }, null, 2) + '\n')
    writeFileSync(join(managedKit, 'index.js'), 'export const kit = true\n')
    writeFileSync(join(managedKit, 'release-channel.js'), "export const channelSentinel = 'healed-managed-kit'\n")
    writeFileSync(join(brokenAssetsSnapshot, 'package.json'), JSON.stringify({
      name: 'omnimux-assets',
      version: '1.0.0',
      main: 'index.js',
      dependencies: { 'dsh-ui-kit': 'workspace:*' },
    }, null, 2) + '\n')
    writeFileSync(join(brokenAssetsSnapshot, 'index.js'), "module.exports = { stale: true }\n")

    writeFileSync(join(healPlugins, 'omnimux-assets', 'package.json'), JSON.stringify({
      name: 'omnimux-assets',
      version: '1.0.0',
      type: 'module',
      main: 'index.js',
      dsh: { bundle: { patch: './cordis.patch.yml' } },
      dependencies: { 'dsh-ui-kit': '>= 0.1.0 <2.0.0' },
    }, null, 2) + '\n')
    writeFileSync(
      join(healPlugins, 'omnimux-assets', 'index.js'),
      "import { channelSentinel } from 'dsh-ui-kit/release-channel'\nexport const sentinel = channelSentinel\nexport function apply() {}\n",
    )

    try {
      const result = spawnSync('bash', [join(healHome, 'scripts', 'sync-stable.sh'), 'omnimux-assets'], {
        cwd: healHome,
        env: {
          ...syncEnv({ HOME: healHome, OMNIMUX_PLUGINS_DIR: healPlugins }),
          PATH: `${healGitPath}:${process.env.PATH}`,
        },
        encoding: 'utf8',
      })
      assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`)
      const healedPkg = JSON.parse(readFileSync(join(brokenAssetsSnapshot, 'package.json'), 'utf8'))
      assert.equal(healedPkg.dependencies['dsh-ui-kit'], 'file:../dsh-ui-kit')
      const requireFromInstalledPlugin = createRequire(join(profile, 'node_modules', 'omnimux-assets', 'package.json'))
      assert.equal(requireFromInstalledPlugin('./index.js').sentinel, 'healed-managed-kit')
    } finally {
      rmSync(healHome, { recursive: true, force: true })
    }
  })

  // Property #527: named sync rejects every non-canonical retained UI kit range with or without an installed kit.
  it('rejects a named sync that would retain a non-canonical semver dsh-ui-kit snapshot', () => {
    const cases = ['^0.1.0', '~0.1.0', '>=0.1.0 <0.2.0']
      .flatMap(spec => [false, true].map(withManagedKit => ({ spec, withManagedKit })))
    for (const { spec, withManagedKit } of cases) {
      const retainedHome = join(tmpdir(), 'test-retained-semver-kit-' + Date.now() + '-' + Math.random().toString(16).slice(2))
      const retainedPlugins = join(retainedHome, 'plugins')
      const profile = join(retainedHome, '.omnimux-dev', 'profiles', 'omnimux')
      const retainedAssets = join(profile, '.materialize-snapshots', 'plugins', 'omnimux-assets')
      copySyncScripts(retainedHome)
      const retainedGitPath = fakeGitPath(retainedHome, retainedHome, '')
      cpSync(fixturePlugins, retainedPlugins, { recursive: true })
      mkdirSync(retainedAssets, { recursive: true })
      writeFileSync(join(retainedAssets, 'package.json'), JSON.stringify({
        name: 'omnimux-assets',
        version: '1.0.0',
        main: 'index.js',
        dependencies: { 'dsh-ui-kit': spec },
      }, null, 2) + '\n')
      writeFileSync(join(retainedAssets, 'index.js'), "module.exports = { revision: 'retained-semver' }\n")
      if (withManagedKit) {
        const managedKit = join(profile, '.materialize-snapshots', 'plugins', 'dsh-ui-kit')
        mkdirSync(managedKit, { recursive: true })
        writeFileSync(join(managedKit, 'package.json'), JSON.stringify({ name: 'dsh-ui-kit', version: '0.1.0', main: './index.js' }, null, 2) + '\n')
        writeFileSync(join(managedKit, 'index.js'), 'export const kit = true\n')
      }
      writeFileSync(join(profile, 'package.json'), JSON.stringify({
        name: 'retained-semver-profile',
        private: true,
        dependencies: {
          'omnimux-assets': 'file:.materialize-snapshots/plugins/omnimux-assets',
        },
        dsh: { profile: { bundles: [] } },
      }, null, 2) + '\n')

      try {
        const manifestBefore = readFileSync(join(profile, 'package.json'), 'utf8')
        const result = spawnSync('bash', [join(retainedHome, 'scripts', 'sync-stable.sh'), 'omnimux-video'], {
          cwd: retainedHome,
          env: {
            ...syncEnv({ HOME: retainedHome, OMNIMUX_PLUGINS_DIR: retainedPlugins }),
            PATH: `${retainedGitPath}:${process.env.PATH}`,
          },
          encoding: 'utf8',
        })
        assert.notEqual(result.status, 0)
        assert.match(result.stderr, withManagedKit ? /非受管 dsh-ui-kit 依赖/ : /缺少受管 dsh-ui-kit/)
        assert.equal(readFileSync(join(profile, 'package.json'), 'utf8'), manifestBefore)
        assert.equal(existsSync(join(profile, '.materialize-snapshots', 'plugins', 'omnimux-video')), false)
      } finally {
        rmSync(retainedHome, { recursive: true, force: true })
      }
    }
  })

  it('accepts tilde-gt semver ranges in fallback mode without repo semver', () => {
    const fallbackHome = join(tmpdir(), 'test-tilde-gt-fallback-' + Date.now() + '-' + Math.random().toString(16).slice(2))
    const fallbackPlugins = join(fallbackHome, 'plugins')
    const profile = join(fallbackHome, '.omnimux-dev', 'profiles', 'omnimux')
    const managedKit = join(profile, '.materialize-snapshots', 'plugins', 'dsh-ui-kit')

    copySyncScripts(fallbackHome)
    const fallbackGitPath = fakeGitPath(fallbackHome, fallbackHome, '')
    cpSync(fixturePlugins, fallbackPlugins, { recursive: true })
    mkdirSync(managedKit, { recursive: true })
    writeFileSync(join(profile, 'pnpm-workspace.yaml'), 'packages:\n  - .\n\nnodeLinker: hoisted\nautoInstallPeers: false\n')
    writeFileSync(join(profile, 'package.json'), JSON.stringify({
      name: 'tilde-gt-fallback-profile',
      private: true,
      dependencies: {
        'dsh-ui-kit': 'file:.materialize-snapshots/plugins/dsh-ui-kit',
      },
      dsh: { profile: { bundles: [] } },
    }, null, 2) + '\n')
    writeFileSync(join(managedKit, 'package.json'), JSON.stringify({
      name: 'dsh-ui-kit',
      version: '0.1.0',
      type: 'module',
      main: './index.js',
      exports: {
        '.': './index.js',
        './release-channel': './release-channel.js',
        './package.json': './package.json',
      },
      files: ['index.js', 'release-channel.js'],
    }, null, 2) + '\n')
    writeFileSync(join(managedKit, 'index.js'), 'export const kit = true\n')
    writeFileSync(join(managedKit, 'release-channel.js'), "export const channelSentinel = 'tilde-gt-managed-kit'\n")
    writeFileSync(join(fallbackPlugins, 'omnimux-assets', 'package.json'), JSON.stringify({
      name: 'omnimux-assets',
      version: '1.0.0',
      type: 'module',
      main: 'index.js',
      dsh: { bundle: { patch: './cordis.patch.yml' } },
      dependencies: { 'dsh-ui-kit': '~> 0.1.0' },
    }, null, 2) + '\n')
    writeFileSync(
      join(fallbackPlugins, 'omnimux-assets', 'index.js'),
      "import { channelSentinel } from 'dsh-ui-kit/release-channel'\nexport const sentinel = channelSentinel\nexport function apply() {}\n",
    )

    try {
      const result = spawnSync('bash', [join(fallbackHome, 'scripts', 'sync-stable.sh'), 'omnimux-assets'], {
        cwd: fallbackHome,
        env: {
          ...syncEnv({ HOME: fallbackHome, OMNIMUX_PLUGINS_DIR: fallbackPlugins }),
          PATH: `${fallbackGitPath}:${process.env.PATH}`,
        },
        encoding: 'utf8',
      })
      assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`)
      const materializedPkg = JSON.parse(readFileSync(join(profile, '.materialize-snapshots', 'plugins', 'omnimux-assets', 'package.json'), 'utf8'))
      assert.equal(materializedPkg.dependencies['dsh-ui-kit'], 'file:../dsh-ui-kit')
      const requireFromInstalledPlugin = createRequire(join(profile, 'node_modules', 'omnimux-assets', 'package.json'))
      assert.equal(requireFromInstalledPlugin('./index.js').sentinel, 'tilde-gt-managed-kit')
    } finally {
      rmSync(fallbackHome, { recursive: true, force: true })
    }
  })

  it('rejects an unrelated named sync when opt-in omnimux-bots retains a non-canonical dsh-ui-kit snapshot', () => {
    const botsHome = join(tmpdir(), 'test-bots-retained-kit-' + Date.now() + '-' + Math.random().toString(16).slice(2))
    const botsPlugins = join(botsHome, 'plugins')
    const profile = join(botsHome, '.omnimux-dev', 'profiles', 'omnimux')
    const managedKit = join(profile, '.materialize-snapshots', 'plugins', 'dsh-ui-kit')
    const retainedBots = join(profile, '.materialize-snapshots', 'plugins', 'omnimux-bots')

    copySyncScripts(botsHome)
    const botsGitPath = fakeGitPath(botsHome, botsHome, '')
    cpSync(fixturePlugins, botsPlugins, { recursive: true })
    mkdirSync(managedKit, { recursive: true })
    mkdirSync(retainedBots, { recursive: true })
    writeFileSync(join(managedKit, 'package.json'), JSON.stringify({ name: 'dsh-ui-kit', version: '0.1.0', main: './index.js' }, null, 2) + '\n')
    writeFileSync(join(managedKit, 'index.js'), 'export const kit = true\n')
    writeFileSync(join(retainedBots, 'package.json'), JSON.stringify({
      name: 'omnimux-bots',
      version: '0.1.0',
      main: 'index.js',
      dependencies: { 'dsh-ui-kit': '^0.1.0' },
    }, null, 2) + '\n')
    writeFileSync(join(retainedBots, 'index.js'), "module.exports = { revision: 'retained-bots' }\n")
    writeFileSync(join(profile, 'package.json'), JSON.stringify({
      name: 'bots-retained-kit-profile',
      private: true,
      dependencies: {
        'dsh-ui-kit': 'file:.materialize-snapshots/plugins/dsh-ui-kit',
        'omnimux-bots': 'file:.materialize-snapshots/plugins/omnimux-bots',
      },
      dsh: { profile: { bundles: [] } },
    }, null, 2) + '\n')

    try {
      const manifestBefore = readFileSync(join(profile, 'package.json'), 'utf8')
      const result = spawnSync('bash', [join(botsHome, 'scripts', 'sync-stable.sh'), 'omnimux-video'], {
        cwd: botsHome,
        env: {
          ...syncEnv({ HOME: botsHome, OMNIMUX_PLUGINS_DIR: botsPlugins }),
          PATH: `${botsGitPath}:${process.env.PATH}`,
        },
        encoding: 'utf8',
      })
      assert.notEqual(result.status, 0, 'unselected opt-in omnimux-bots with non-canonical kit must fail closed')
      assert.match(result.stderr, /非受管 dsh-ui-kit 依赖/)
      assert.ok(result.stderr.includes('omnimux-bots'), `stderr should name omnimux-bots: ${result.stderr}`)
      assert.ok(result.stderr.includes('^0.1.0'), `stderr should show ^0.1.0: ${result.stderr}`)
      assert.equal(readFileSync(join(profile, 'package.json'), 'utf8'), manifestBefore)
      assert.equal(existsSync(join(profile, '.materialize-snapshots', 'plugins', 'omnimux-video')), false)
    } finally {
      rmSync(botsHome, { recursive: true, force: true })
    }
  })

  it('rejects unselected legacy node_modules self-references for unlisted source plugins and opt-in omnimux-bots', () => {
    const cases = [
      {
        label: 'unlisted source plugin omnimux-viewer',
        pluginName: 'omnimux-viewer',
        dependencies: { 'omnimux-viewer': 'file:node_modules/omnimux-viewer' },
        seedSourcePlugin: true,
        expectedError: /非产品旧自引用 omnimux-viewer/,
      },
      {
        label: 'opt-in plugin omnimux-bots',
        pluginName: 'omnimux-bots',
        dependencies: { 'omnimux-bots': 'file:node_modules/omnimux-bots' },
        seedSourcePlugin: false,
        expectedError: /未选中的旧物化依赖 omnimux-bots/,
      },
    ]
    for (const testCase of cases) {
      const legacyHome = join(tmpdir(), 'test-legacy-selfref-' + Date.now() + '-' + Math.random().toString(16).slice(2))
      const legacyPlugins = join(legacyHome, 'plugins')
      const profile = join(legacyHome, '.omnimux-dev', 'profiles', 'omnimux')
      const legacyModuleDir = join(profile, 'node_modules', testCase.pluginName)

      copySyncScripts(legacyHome)
      const legacyGitPath = fakeGitPath(legacyHome, legacyHome, '')
      cpSync(fixturePlugins, legacyPlugins, { recursive: true })
      mkdirSync(legacyModuleDir, { recursive: true })
      writeFileSync(join(legacyModuleDir, 'package.json'), JSON.stringify({ name: testCase.pluginName, version: '0.1.0', main: 'index.js' }, null, 2) + '\n')
      writeFileSync(join(legacyModuleDir, 'index.js'), 'module.exports = {}\n')
      if (testCase.seedSourcePlugin) {
        const unlistedSrc = join(legacyPlugins, testCase.pluginName)
        mkdirSync(unlistedSrc, { recursive: true })
        writeFileSync(join(unlistedSrc, 'package.json'), JSON.stringify({ name: testCase.pluginName, version: '0.1.0', main: 'index.js' }, null, 2) + '\n')
        writeFileSync(join(unlistedSrc, 'index.js'), 'module.exports = {}\n')
      }
      writeFileSync(join(profile, 'package.json'), JSON.stringify({
        name: 'legacy-selfref-profile',
        private: true,
        dependencies: testCase.dependencies,
        dsh: { profile: { bundles: [] } },
      }, null, 2) + '\n')

      try {
        const manifestBefore = readFileSync(join(profile, 'package.json'), 'utf8')
        const result = spawnSync('bash', [join(legacyHome, 'scripts', 'sync-stable.sh'), 'omnimux-video'], {
          cwd: legacyHome,
          env: {
            ...syncEnv({ HOME: legacyHome, OMNIMUX_PLUGINS_DIR: legacyPlugins }),
            PATH: `${legacyGitPath}:${process.env.PATH}`,
          },
          encoding: 'utf8',
        })
        assert.notEqual(result.status, 0, `${testCase.label} must fail closed`)
        assert.match(result.stderr, testCase.expectedError, `${testCase.label} stderr must explain rejection`)
        assert.equal(readFileSync(join(profile, 'package.json'), 'utf8'), manifestBefore, `${testCase.label} must not mutate profile`)
        assert.equal(existsSync(join(profile, '.materialize-snapshots', 'plugins', 'omnimux-video')), false, `${testCase.label} must not write snapshot`)
      } finally {
        rmSync(legacyHome, { recursive: true, force: true })
      }
    }
  })

  it('requires a missing kit before a named non-kit sync can retain a kit-dependent plugin', () => {
    const retainedHome = join(tmpdir(), 'test-retained-managed-kit-source-' + Date.now())
    const profile = join(retainedHome, '.omnimux-dev', 'profiles', 'omnimux')
    const retainedAssets = join(profile, '.materialize-snapshots', 'plugins', 'omnimux-assets')
    mkdirSync(retainedAssets, { recursive: true })
    writeFileSync(join(retainedAssets, 'package.json'), JSON.stringify({
      name: 'omnimux-assets', version: '1.0.0', main: 'index.js', dependencies: { 'dsh-ui-kit': 'file:../dsh-ui-kit' },
    }, null, 2) + '\n')
    writeFileSync(join(retainedAssets, 'index.js'), "module.exports = { revision: 'retained-assets' }\n")
    writeFileSync(join(profile, 'package.json'), JSON.stringify({
      name: 'retained-managed-kit-profile',
      private: true,
      dependencies: {
        'omnimux-assets': 'file:.materialize-snapshots/plugins/omnimux-assets',
        'dsh-ui-kit': 'file:.materialize-snapshots/plugins/dsh-ui-kit',
      },
      dsh: { profile: { bundles: [] } },
    }, null, 2) + '\n')
    writeFixturePlugin('omnimux-video', '1.0.0', 'named-video')

    try {
      const manifestBefore = readFileSync(join(profile, 'package.json'), 'utf8')
      const retainedBefore = readFileSync(join(retainedAssets, 'index.js'), 'utf8')
      const result = spawnSync('bash', [syncStableScript, 'omnimux-video'], {
        cwd: root,
        env: syncEnv({ HOME: retainedHome }),
        encoding: 'utf8',
      })
      assert.notEqual(result.status, 0)
      assert.match(result.stderr, /缺少受管 dsh-ui-kit/)
      assert.equal(readFileSync(join(profile, 'package.json'), 'utf8'), manifestBefore)
      assert.equal(readFileSync(join(retainedAssets, 'index.js'), 'utf8'), retainedBefore)
      assert.ok(!existsSync(join(profile, '.materialize-snapshots', 'plugins', 'omnimux-video')))
    } finally {
      rmSync(retainedHome, { recursive: true, force: true })
    }
  })

  it('rejects an unowned node_modules self-reference before it can be moved to .ignored', () => {
    const legacyHome = join(tmpdir(), 'test-managed-unowned-self-reference-' + Date.now())
    const profile = join(legacyHome, '.omnimux-dev', 'profiles', 'omnimux')
    const sidebar = join(profile, 'node_modules', 'dsh-better-sidebar')
    mkdirSync(sidebar, { recursive: true })
    const manifest = {
      name: 'managed-unowned-self-reference-profile',
      private: true,
      dependencies: { 'dsh-better-sidebar': 'file:./node_modules/dsh-better-sidebar' },
      dsh: { profile: { bundles: [] } },
    }
    writeFileSync(join(profile, 'package.json'), JSON.stringify(manifest, null, 2) + '\n')
    writeFileSync(join(sidebar, 'package.json'), JSON.stringify({ name: 'dsh-better-sidebar', version: '0.34.0-alpha.4', main: 'index.js' }) + '\n')
    writeFileSync(join(sidebar, 'index.js'), "module.exports = { revision: 'profile-sidebar' }\n")

    try {
      const manifestBefore = readFileSync(join(profile, 'package.json'), 'utf8')
      const sidebarBefore = readFileSync(join(sidebar, 'index.js'), 'utf8')
      const result = spawnSync('bash', [syncStableScript, 'omnimux-video'], {
        cwd: root,
        env: syncEnv({ HOME: legacyHome }),
        encoding: 'utf8',
      })
      assert.notEqual(result.status, 0)
      assert.match(result.stderr, /非产品旧自引用 dsh-better-sidebar = file:\.\/node_modules\/dsh-better-sidebar/)
      assert.equal(readFileSync(join(profile, 'package.json'), 'utf8'), manifestBefore)
      assert.equal(readFileSync(join(sidebar, 'index.js'), 'utf8'), sidebarBefore)
      assert.ok(!existsSync(join(profile, '.materialize-snapshots', 'plugins', 'omnimux-video')))
      assert.ok(!existsSync(join(profile, 'node_modules', '.ignored')))
    } finally {
      rmSync(legacyHome, { recursive: true, force: true })
    }
  })

  it('fails closed when pnpm returns a stale packed helper despite an unchanged main entry', () => {
    const validationHome = join(tmpdir(), 'test-managed-stale-helper-' + Date.now())
    const profile = join(validationHome, '.omnimux-dev', 'profiles', 'omnimux')
    const bin = join(validationHome, 'bin')
    const plugin = join(fixturePlugins, 'omnimux-stale-helper')
    const staleHelper = join(profile, 'node_modules', 'omnimux-stale-helper', 'helper.js')
    mkdirSync(profile, { recursive: true })
    if (!existsSync(join(profile, 'pnpm-workspace.yaml'))) {
      writeFileSync(join(profile, 'pnpm-workspace.yaml'), 'packages:\n  - .\n')
    }
    mkdirSync(bin, { recursive: true })
    writeFileSync(join(profile, 'package.json'), JSON.stringify({
      name: 'managed-stale-helper-profile', private: true, dependencies: {}, dsh: { profile: { bundles: [] } },
    }, null, 2) + '\n')
    writeFixturePlugin('omnimux-stale-helper', '1.0.0', 'stable-main', { files: ['index.js', 'helper.js', 'cordis.patch.yml'] })
    writeFileSync(join(plugin, 'index.js'), "module.exports = require('./helper.js')\n")
    writeFileSync(join(plugin, 'helper.js'), "module.exports = { revision: 'fresh-helper' }\n")
    const realCorepack = join(dirname(process.execPath), 'corepack')
    const corepack = join(bin, 'corepack')
    writeFileSync(corepack, `#!/bin/bash\n${JSON.stringify(realCorepack)} "$@"\nresult=$?\nif [ "$result" -eq 0 ] && [ -n "$OMNIMUX_TEST_STALE_FILE" ]; then\n  printf '%s\\n' "module.exports = { revision: 'stale-helper' }" > "$OMNIMUX_TEST_STALE_FILE.stale"\n  mv "$OMNIMUX_TEST_STALE_FILE.stale" "$OMNIMUX_TEST_STALE_FILE"\nfi\nexit "$result"\n`)
    chmodSync(corepack, 0o755)

    try {
      const result = spawnSync('bash', [syncStableScript, 'omnimux-stale-helper'], {
        cwd: root,
        env: syncEnv({
          HOME: validationHome,
          PATH: `${bin}:${process.env.PATH}`,
          OMNIMUX_TEST_STALE_FILE: staleHelper,
        }),
        encoding: 'utf8',
      })
      assert.notEqual(result.status, 0)
      assert.match(result.stderr, /已安装包打包文件指纹不匹配: omnimux-stale-helper → helper\.js/)
    } finally {
      rmSync(validationHome, { recursive: true, force: true })
    }
  })

  it('fails closed when a matching installed package resolves outside the profile', () => {
    const validationHome = join(tmpdir(), 'test-managed-external-package-' + Date.now())
    const profile = join(validationHome, '.omnimux-dev', 'profiles', 'omnimux')
    const bin = join(validationHome, 'bin')
    const plugin = join(fixturePlugins, 'omnimux-external-package')
    const installedPlugin = join(profile, 'node_modules', 'omnimux-external-package')
    mkdirSync(profile, { recursive: true })
    if (!existsSync(join(profile, 'pnpm-workspace.yaml'))) {
      writeFileSync(join(profile, 'pnpm-workspace.yaml'), 'packages:\n  - .\n')
    }
    mkdirSync(bin, { recursive: true })
    writeFileSync(join(profile, 'package.json'), JSON.stringify({
      name: 'managed-external-package-profile', private: true, dependencies: {}, dsh: { profile: { bundles: [] } },
    }, null, 2) + '\n')
    writeFixturePlugin('omnimux-external-package', '1.0.0', 'same-content')
    const realCorepack = join(dirname(process.execPath), 'corepack')
    const corepack = join(bin, 'corepack')
    writeFileSync(corepack, `#!/bin/bash\n${JSON.stringify(realCorepack)} "$@"\nresult=$?\nif [ "$result" -eq 0 ] && [ -n "$OMNIMUX_TEST_EXTERNAL_PACKAGE" ]; then\n  rm -rf "$OMNIMUX_TEST_INSTALLED_PACKAGE"\n  ln -s "$OMNIMUX_TEST_EXTERNAL_PACKAGE" "$OMNIMUX_TEST_INSTALLED_PACKAGE"\nfi\nexit "$result"\n`)
    chmodSync(corepack, 0o755)

    try {
      const result = spawnSync('bash', [syncStableScript, 'omnimux-external-package'], {
        cwd: root,
        env: syncEnv({
          HOME: validationHome,
          PATH: `${bin}:${process.env.PATH}`,
          OMNIMUX_TEST_INSTALLED_PACKAGE: installedPlugin,
          OMNIMUX_TEST_EXTERNAL_PACKAGE: plugin,
        }),
        encoding: 'utf8',
      })
      assert.notEqual(result.status, 0)
      assert.match(result.stderr, /已安装包解析到 profile 外部: omnimux-external-package/)
    } finally {
      rmSync(validationHome, { recursive: true, force: true })
    }
  })

  it('refreshes without changing the lock or installing platform-incompatible optional dependencies', () => {
    const testHome = join(tmpdir(), `test-refresh-platform-${process.pid}`)
    const excludedOs = process.platform === 'win32' ? 'darwin' : 'win32'
    try {
      for (const linker of ['hoisted', 'isolated']) {
        const profile = join(testHome, linker, '.omnimux-dev/profiles/omnimux')
        const snapshots = join(profile, '.materialize-snapshots/plugins')
        const name = 'omnimux-platform-fixture'
        const optional = 'fixture-other-platform'
        writeFixturePlugin(name, '1.0.0', 'platform-stable', {
          optionalDependencies: { [optional]: 'file:../fixture-other-platform' },
        })
        mkdirSync(snapshots, { recursive: true })
        cpSync(join(fixturePlugins, name), join(snapshots, name), { recursive: true })
        mkdirSync(join(snapshots, optional), { recursive: true })
        writeFileSync(join(snapshots, optional, 'package.json'), JSON.stringify({
          name: optional, version: '1.0.0', os: [excludedOs],
          scripts: { install: 'node -e "require(\'fs\').writeFileSync(\'SCRIPT-RAN\',\'bad\')"' },
        }) + '\n')
        writeFileSync(join(profile, 'package.json'), JSON.stringify({
          name: 'platform-refresh-profile', private: true, packageManager: 'pnpm@11.7.0',
          dependencies: { [name]: `file:.materialize-snapshots/plugins/${name}` },
          dsh: { profile: { bundles: [name] } },
        }) + '\n')
        writeFileSync(join(profile, 'pnpm-workspace.yaml'), `packages:\n  - .\nnodeLinker: ${linker}\nignoredBuiltDependencies:\n  - ${optional}\n`)
        const env = syncEnv({ HOME: join(testHome, linker), npm_config_ignore_scripts: 'true',
          npm_config_store_dir: join(testHome, linker, 'store') })
        const initial = spawnSync('corepack', ['pnpm@11.7.0', 'install', '--offline', '--ignore-scripts', '--ignore-pnpmfile', '--package-import-method=copy'], { cwd: profile, env, encoding: 'utf8' })
        assert.equal(initial.status, 0, initial.stdout + initial.stderr)
        const beforeLock = readFileSync(join(profile, 'pnpm-lock.yaml'), 'utf8')
        for (let attempt = 0; attempt < 2; attempt++) {
          const result = spawnSync('bash', [syncStableScript, name], { cwd: root, env, encoding: 'utf8' })
          assert.equal(result.status, 0, result.stdout + result.stderr)
          assert.equal(readFileSync(join(profile, 'pnpm-lock.yaml'), 'utf8'), beforeLock)
          assert.equal(existsSync(join(profile, 'node_modules', optional)), false)
          assert.equal(existsSync(join(snapshots, optional, 'SCRIPT-RAN')), false)
          assert.match(readFileSync(join(profile, 'node_modules', name, 'index.js'), 'utf8'), /platform-stable/)
        }
      }
    } finally {
      rmSync(testHome, { recursive: true, force: true })
    }
  })

  it('sync-agent-presets.sh targets only ~/.omnimux-dev by default', () => {
    const res = spawnSync('bash', [
      syncPresetsScript,
    ], {
      cwd: root,
      env: {
        ...process.env,
        HOME: fakeHome,
      },
      encoding: 'utf8',
    })
    assert.equal(res.status, 0)
    // rc.3: presets are carried by the package (preset/agent-presets) and the
    // shell declarations; sync-agent-presets.sh no longer writes to disk.
    assert.match(res.stdout, /本脚本不再写盘/)
    assert.doesNotMatch(res.stdout, /OmniMux\.app\/Contents/)
    assert.doesNotMatch(res.stdout, /DSH Desktop\.app/)
    assert.doesNotMatch(res.stdout, /\.agent-presets/)
  })

  it('sync-agent-presets.sh --prod skips disk writes and never retires user presets', () => {
    const userRoot = join(fakeHome, '.dsh', '.agent-presets')
    mkdirSync(join(userRoot, 'dsh-plugin-team'), { recursive: true })
    writeFileSync(join(userRoot, 'dsh-plugin-team', 'preset.yml'), 'name: keep-me\n')
    mkdirSync(join(fakeHome, '.dsh', 'profiles', 'desktop'), { recursive: true })
    mkdirSync(join(fakeHome, '.dsh', 'profiles', 'web'), { recursive: true })

    const res = spawnSync('bash', [
      syncPresetsScript,
      '--prod',
    ], {
      cwd: root,
      env: {
        ...process.env,
        HOME: fakeHome,
      },
      encoding: 'utf8',
    })
    assert.equal(res.status, 0)
    // rc.3: no disk materialization; every --prod/--all path short-circuits here.
    assert.match(res.stdout, /本脚本不再写盘/)
    assert.doesNotMatch(res.stdout, /==> 物化 Agent Presets → .*DSH Desktop/)
    assert.doesNotMatch(res.stdout, /清理旧用户预设/)
    assert.doesNotMatch(res.stdout, /- retired /)
    assert.ok(existsSync(join(userRoot, 'dsh-plugin-team', 'preset.yml')))
    assert.equal(
      readFileSync(join(userRoot, 'dsh-plugin-team', 'preset.yml'), 'utf8'),
      'name: keep-me\n',
    )
  })

  it('sync-agent-presets.sh --all never writes DSH Desktop.app or user preset root', () => {
    const userRoot = join(fakeHome, '.dsh', '.agent-presets', 'software-company')
    mkdirSync(userRoot, { recursive: true })
    writeFileSync(join(userRoot, 'preset.yml'), 'name: software\n')

    const res = spawnSync('bash', [
      syncPresetsScript,
      '--all',
    ], {
      cwd: root,
      env: {
        ...process.env,
        HOME: fakeHome,
      },
      encoding: 'utf8',
    })
    assert.equal(res.status, 0)
    // rc.3: no disk materialization; nothing is written to DSH Desktop or the
    // user preset root.
    assert.match(res.stdout, /本脚本不再写盘/)
    assert.doesNotMatch(res.stdout, /==> 物化 Agent Presets → .*DSH Desktop/)
    assert.doesNotMatch(res.stdout, /清理旧用户预设/)
    assert.doesNotMatch(res.stdout, /- retired /)
    assert.ok(existsSync(join(userRoot, 'preset.yml')))
  })

  it('adapts Desktop Next profiles/desktop and desktop-next.json production sync cleanly', () => {
    const nextHome = join(tmpdir(), 'test-desktop-next-prod-' + Date.now())
    const nextRunner = join(nextHome, 'runner')
    const nextPlugins = join(nextRunner, 'plugins')
    const nextKit = join(nextRunner, 'packages', 'dsh-ui-kit')
    const desktopProfile = join(nextHome, '.omnimux', 'profiles', 'desktop')

    copySyncScripts(nextRunner)
    cpSync(join(root, 'scripts', 'sync-agent-presets.sh'), join(nextRunner, 'scripts', 'sync-agent-presets.sh'))
    chmodSync(join(nextRunner, 'scripts', 'sync-agent-presets.sh'), 0o755)
    cpSync(join(root, 'presets'), join(nextRunner, 'presets'), { recursive: true })
    mkdirSync(join(nextKit, 'lib'), { recursive: true })
    writeFileSync(join(nextKit, 'package.json'), JSON.stringify({ name: 'dsh-ui-kit', version: '0.1.6' }, null, 2) + '\n')
    writeFileSync(join(nextKit, 'lib', 'index.js'), 'export const kit = "next"\n')
    for (const name of syncStablePluginIds()) {
      const dir = join(nextPlugins, name)
      mkdirSync(dir, { recursive: true })
      const extra = name === 'omnimux-workflow'
        ? { dependencies: { 'dsh-ui-kit': '^0.1.6' } }
        : {}
      writeFileSync(join(dir, 'package.json'), JSON.stringify({
        name,
        version: '1.0.0',
        main: 'index.js',
        dsh: { bundle: { patch: './cordis.patch.yml' } },
        ...extra,
      }, null, 2) + '\n')
      writeFileSync(join(dir, 'index.js'), `module.exports = { name: ${JSON.stringify(name)} }\n`)
      writeFileSync(join(dir, 'cordis.patch.yml'), '[]\n')
    }
    const browserDir = join(nextPlugins, 'omnimux-browser')
    mkdirSync(browserDir, { recursive: true })
    writeFileSync(join(browserDir, 'package.json'), JSON.stringify({
      name: 'omnimux-browser',
      version: '0.1.0',
      main: 'index.js',
      dsh: { bundle: { patch: './cordis.patch.yml' } },
    }, null, 2) + '\n')
    writeFileSync(join(browserDir, 'index.js'), 'module.exports = { name: "omnimux-browser" }\n')
    writeFileSync(join(browserDir, 'cordis.patch.yml'), '[]\n')

    mkdirSync(desktopProfile, { recursive: true })
    writeFileSync(join(desktopProfile, 'pnpm-workspace.yaml'), 'packages:\n  - .\n\nnodeLinker: hoisted\nautoInstallPeers: false\n')
    writeFileSync(join(desktopProfile, 'package.json'), JSON.stringify({
      name: 'dsh-profile-desktop',
      private: true,
      dependencies: {},
      dsh: {
        desktopNextPlugins: 1,
        profile: { bundles: ['@deepseek-ai/dsh-base', 'omnimux', 'omnimux-browser', 'omnimux-workflow'] },
      },
    }, null, 2) + '\n')

    const nextGitPath = fakeGitPath(nextRunner, nextRunner, process.env.PATH)
    const runNext = (args, extraEnv = {}) => spawnSync('bash', [join(nextRunner, 'scripts', 'sync-to-app.sh'), ...args], {
      cwd: nextRunner,
      encoding: 'utf8',
      env: {
        ...syncEnv({ HOME: nextHome, OMNIMUX_PLUGINS_DIR: nextPlugins, OMNIMUX_SKIP_KIT_BUILD: '1', OMNIMUX_DSH_UI_KIT_DIR: nextKit }),
        PATH: nextGitPath,
        OMNIMUX_SYNC_VIA: '',
        ...extraEnv,
      },
    })

    try {
      // 1. Standalone plugin on clean Desktop Next prod profile: no profiles/omnimux, no Hub, no kit bootstrap.
      const standalone = runNext(['--prod', '--skip-build', 'omnimux-browser'])
      assert.equal(standalone.status, 0, standalone.stdout + standalone.stderr)
      assert.equal(existsSync(join(nextHome, '.omnimux', 'profiles', 'omnimux')), false)
      assert.equal(existsSync(join(desktopProfile, '.materialize-snapshots', 'plugins', 'omnimux-browser')), true)
      assert.equal(existsSync(join(desktopProfile, '.materialize-snapshots', 'plugins', 'omnimux')), false)
      assert.equal(existsSync(join(desktopProfile, '.materialize-snapshots', 'plugins', 'dsh-ui-kit')), false)

      // 2. Kit-dependent named plugin bootstraps dsh-ui-kit on first run, and rejects subsequent drift.
      const withKit = runNext(['--prod', '--skip-build', 'omnimux-workflow'])
      assert.equal(withKit.status, 0, withKit.stdout + withKit.stderr)
      assert.match(withKit.stdout, /已初始化受管 dsh-ui-kit/)
      assert.equal(existsSync(join(desktopProfile, '.materialize-snapshots', 'plugins', 'dsh-ui-kit', 'lib', 'index.js')), true)
      assert.equal(existsSync(join(desktopProfile, '.materialize-snapshots', 'plugins', 'omnimux-workflow')), true)
      assert.equal(existsSync(join(desktopProfile, '.materialize-snapshots', 'plugins', 'omnimux')), false)

      writeFileSync(join(desktopProfile, '.materialize-snapshots', 'plugins', 'dsh-ui-kit', 'lib', 'index.js'), 'export const kit = "drifted"\n')
      const drifted = runNext(['--prod', '--skip-build', 'omnimux-workflow'])
      assert.notEqual(drifted.status, 0)
      assert.match(drifted.stderr, /dsh-ui-kit 漂移/)

      // 3. Full --prod sync restores kit, enforces production channel, keeps infrastructure preinstalled, keeps Beta off.
      const full = runNext(['--prod', '--skip-build'])
      assert.equal(full.status, 0, full.stdout + full.stderr)
      const fullManifest = JSON.parse(readFileSync(join(desktopProfile, 'package.json'), 'utf8'))
      assert.ok(fullManifest.dependencies['omnimux-analytics'], 'promoted infrastructure omnimux-analytics stays preinstalled on --prod')
      assert.equal(fullManifest.dependencies['omnimux-bots'], undefined)
      assert.equal(fullManifest.dependencies['omnimux-social'], undefined)
      assert.equal(JSON.parse(readFileSync(join(desktopProfile, '.materialize-snapshots', 'plugins', 'omnimux', 'src', 'release-channel.json'), 'utf8')).channel, 'production')

      // 4. Custom active profile in desktop-next.json under ~/.omnimux stays in production channel.
      const customProfile = join(nextHome, '.omnimux', 'profiles', 'work_01')
      mkdirSync(customProfile, { recursive: true })
      writeFileSync(join(nextHome, '.omnimux', 'desktop-next.json'), JSON.stringify({ version: 1, active: 'work_01' }))
      writeFileSync(join(customProfile, 'pnpm-workspace.yaml'), 'packages:\n  - .\n\nnodeLinker: hoisted\nautoInstallPeers: false\n')
      writeFileSync(join(customProfile, 'package.json'), JSON.stringify({
        name: 'dsh-profile-work',
        private: true,
        dependencies: {},
        dsh: { desktopNextPlugins: 1, profile: { bundles: ['@deepseek-ai/dsh-base'] } },
      }, null, 2) + '\n')
      const customRun = runNext(['--prod', '--skip-build', 'omnimux-analytics'])
      assert.equal(customRun.status, 0, customRun.stdout + customRun.stderr)
      const customManifest = JSON.parse(readFileSync(join(customProfile, 'package.json'), 'utf8'))
      assert.ok(customManifest.dependencies['omnimux-analytics'], 'promoted infrastructure omnimux-analytics installs in production channel')
      assert.equal(existsSync(join(customProfile, '.materialize-snapshots', 'plugins', 'omnimux-analytics')), true)

      // 5. Missing package.json fails with actionable Chinese message rather than raw ENOENT (both non-kit and kit-dependent).
      const emptyProfile = join(nextHome, '.omnimux', 'profiles', 'empty_01')
      mkdirSync(emptyProfile, { recursive: true })
      writeFileSync(join(nextHome, '.omnimux', 'desktop-next.json'), JSON.stringify({ version: 1, active: 'empty_01' }))
      const missingManifest = runNext(['--prod', '--skip-build', 'omnimux-browser'])
      assert.notEqual(missingManifest.status, 0)
      assert.match(missingManifest.stderr, /目标 Profile 缺少 package\.json/)
      const missingManifestKit = runNext(['--prod', '--skip-build', 'omnimux-workflow'])
      assert.notEqual(missingManifestKit.status, 0)
      assert.match(missingManifestKit.stderr, /目标 Profile 缺少 package\.json/)

      // 6. Direct sync-stable.sh on a clean Desktop Next profile stays fail-closed (no bootstrap in sync-stable).
      const directProfile = join(nextHome, '.omnimux', 'profiles', 'direct_01')
      mkdirSync(directProfile, { recursive: true })
      writeFileSync(join(nextHome, '.omnimux', 'desktop-next.json'), JSON.stringify({ version: 1, active: 'direct_01' }))
      writeFileSync(join(directProfile, 'pnpm-workspace.yaml'), 'packages:\n  - .\n\nnodeLinker: hoisted\nautoInstallPeers: false\n')
      writeFileSync(join(directProfile, 'package.json'), JSON.stringify({
        name: 'dsh-profile-direct',
        private: true,
        dependencies: {},
        dsh: { desktopNextPlugins: 1, profile: { bundles: ['@deepseek-ai/dsh-base'] } },
      }, null, 2) + '\n')
      const directRes = spawnSync('bash', [join(nextRunner, 'scripts', 'sync-stable.sh'), '--prod', 'omnimux-workflow'], {
        cwd: nextRunner,
        encoding: 'utf8',
        env: {
          ...syncEnv({ HOME: nextHome, OMNIMUX_PLUGINS_DIR: nextPlugins, OMNIMUX_SYNC_VIA: 'internal' }),
          PATH: nextGitPath,
        },
      })
      assert.notEqual(directRes.status, 0)
      assert.match(directRes.stderr, /缺少受管 dsh-ui-kit/)

      // 7. Symlinked .materialize-snapshots/plugins under a clean Desktop Next profile is rejected before writing outside.
      const symProfile = join(nextHome, '.omnimux', 'profiles', 'sym_01')
      const outsideTarget = join(nextHome, 'outside-snapshots')
      mkdirSync(outsideTarget, { recursive: true })
      mkdirSync(join(symProfile, '.materialize-snapshots'), { recursive: true })
      symlinkSync(outsideTarget, join(symProfile, '.materialize-snapshots', 'plugins'), 'dir')
      writeFileSync(join(nextHome, '.omnimux', 'desktop-next.json'), JSON.stringify({ version: 1, active: 'sym_01' }))
      writeFileSync(join(symProfile, 'package.json'), JSON.stringify({
        name: 'dsh-profile-sym',
        private: true,
        dependencies: {},
        dsh: { desktopNextPlugins: 1, profile: { bundles: ['@deepseek-ai/dsh-base'] } },
      }, null, 2) + '\n')
      const symRes = runNext(['--prod', '--skip-build', 'omnimux-workflow'])
      assert.notEqual(symRes.status, 0)
      assert.match(symRes.stderr, /缺少受管 dsh-ui-kit|不得为软链/)
      assert.equal(existsSync(join(outsideTarget, 'dsh-ui-kit')), false)
    } finally {
      rmSync(nextHome, { recursive: true, force: true })
    }
  })
})
