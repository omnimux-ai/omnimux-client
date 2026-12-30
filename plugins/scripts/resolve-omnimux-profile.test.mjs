import { afterEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const resolver = join(root, 'scripts', 'resolve-omnimux-profile.sh')
const temporaryRoots = []

afterEach(() => {
  for (const directory of temporaryRoots.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

function fixture() {
  const home = mkdtempSync(join(tmpdir(), 'omnimux-profile-resolver-'))
  temporaryRoots.push(home)
  return home
}

function runHelper(home, fnName, target) {
  return spawnSync('bash', ['-c', `source "$1"; ${fnName} "$2"`, 'resolver', resolver, target], {
    encoding: 'utf8',
    env: { ...process.env, HOME: home },
  })
}

function resolve(home, target) {
  return runHelper(home, 'resolve_omnimux_profile_dir', target)
}

function channel(home, target) {
  return runHelper(home, 'resolve_omnimux_release_channel', target)
}

describe('resolve_omnimux_profile_dir', () => {
  it('only normalizes symbolic aliases and preserves case-sensitive absolute paths with spaces', () => {
    const home = fixture()
    const target = join(home, 'Case Sensitive Target', 'Custom Profile')
    const result = spawnSync('bash', ['-c', [
      'source "$1"',
      'normalize_omnimux_sync_target "$2"',
      'expand_omnimux_sync_target_home "$2"',
      'normalize_omnimux_sync_target "DEV"',
    ].join('\n'), 'resolver', resolver, target], {
      encoding: 'utf8',
      env: { ...process.env, HOME: home },
    })

    assert.equal(result.status, 0, result.stderr)
    assert.deepEqual(result.stdout.trim().split('\n'), [target, target, 'dev'])
  })

  it('expands only a leading ~/ without eval', () => {
    const home = fixture()
    const result = spawnSync('bash', ['-c', 'source "$1"; expand_omnimux_sync_target_home "~/Case Sensitive Target"', 'resolver', resolver], {
      encoding: 'utf8',
      env: { ...process.env, HOME: home },
    })

    assert.equal(result.status, 0, result.stderr)
    assert.equal(result.stdout.trim(), join(home, 'Case Sensitive Target'))
  })

  it('preserves a case-sensitive ~/ target through normalization and expansion', () => {
    const home = fixture()
    const result = spawnSync('bash', ['-c', [
      'source "$1"',
      'target=$(normalize_omnimux_sync_target "$2")',
      'expand_omnimux_sync_target_home "$target"',
    ].join('\n'), 'resolver', resolver, '~/Case Sensitive/Task'], {
      encoding: 'utf8',
      env: { ...process.env, HOME: home },
    })

    assert.equal(result.status, 0, result.stderr)
    assert.equal(result.stdout.trim(), join(home, 'Case Sensitive', 'Task'))
  })

  it('uses the conventional profile for regular target homes', () => {
    const home = fixture()
    const target = join(home, '.omnimux-dev')
    const result = resolve(home, target)

    assert.equal(result.status, 0, result.stderr)
    assert.equal(result.stdout.trim(), join(target, 'profiles', 'omnimux'))
  })

  it('uses the standard profile even for a legacy task-shaped target', () => {
    const home = fixture()
    const target = join(home, '.dsh-dev', 'tasks', 'client-action')
    mkdirSync(join(target, 'profiles', 'omnimux-dev-client-action'), { recursive: true })
    mkdirSync(join(target, 'profiles', 'omnimux'), { recursive: true })
    const result = resolve(home, target)

    assert.equal(result.status, 0, result.stderr)
    assert.equal(result.stdout.trim(), join(target, 'profiles', 'omnimux'))
  })

  it('does not derive a profile name from nested custom target paths', () => {
    const home = fixture()
    const target = join(home, 'Custom Targets', 'nested', 'Target')
    const result = resolve(home, target)
    assert.equal(result.status, 0, result.stderr)
    assert.equal(result.stdout.trim(), join(target, 'profiles', 'omnimux'))
  })

  it('resolves Desktop Next profiles/desktop when legacy profiles/omnimux is absent', () => {
    const home = fixture()
    const target = join(home, '.omnimux')
    mkdirSync(join(target, 'profiles', 'desktop'), { recursive: true })
    writeFileSync(join(target, 'profiles', 'desktop', 'package.json'), '{"name":"dsh-profile-desktop"}\n')
    const result = resolve(home, target)
    assert.equal(result.status, 0, result.stderr)
    assert.equal(result.stdout.trim(), join(target, 'profiles', 'desktop'))
  })

  it('prefers legacy profiles/omnimux over profiles/desktop when desktop-next.json is absent', () => {
    const home = fixture()
    const target = join(home, '.omnimux')
    mkdirSync(join(target, 'profiles', 'omnimux'), { recursive: true })
    mkdirSync(join(target, 'profiles', 'desktop'), { recursive: true })
    writeFileSync(join(target, 'profiles', 'omnimux', 'package.json'), JSON.stringify({
      name: 'legacy',
      dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app'] } },
    }) + '\n')
    writeFileSync(join(target, 'profiles', 'desktop', 'package.json'), '{"name":"desktop"}\n')
    const result = resolve(home, target)
    assert.equal(result.status, 0, result.stderr)
    assert.equal(result.stdout.trim(), join(target, 'profiles', 'omnimux'))
  })

  it('skips non-selectable legacy profiles/omnimux and chooses profiles/desktop when desktop-next.json is absent', () => {
    for (const [label, content] of [
      ['missing web bundles', JSON.stringify({ name: 'legacy', dsh: { profile: { bundles: ['@deepseek-ai/dsh-base'] } } })],
      ['invalid json', '{ broken'],
    ]) {
      const home = fixture()
      const target = join(home, '.omnimux')
      mkdirSync(join(target, 'profiles', 'omnimux'), { recursive: true })
      mkdirSync(join(target, 'profiles', 'desktop'), { recursive: true })
      writeFileSync(join(target, 'profiles', 'omnimux', 'package.json'), content)
      writeFileSync(join(target, 'profiles', 'desktop', 'package.json'), '{"name":"desktop"}\n')
      const result = resolve(home, target)
      assert.equal(result.status, 0, `${label}: ${result.stderr}`)
      assert.equal(result.stdout.trim(), join(target, 'profiles', 'desktop'), label)
    }
  })

  it('honors desktop-next.json active profile selection with optional UTF-8 BOM', () => {
    const home = fixture()
    const target = join(home, '.omnimux')
    mkdirSync(join(target, 'profiles', 'omnimux'), { recursive: true })
    mkdirSync(join(target, 'profiles', 'work_01'), { recursive: true })
    writeFileSync(join(target, 'profiles', 'omnimux', 'package.json'), JSON.stringify({
      name: 'legacy',
      dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app'] } },
    }) + '\n')
    writeFileSync(join(target, 'desktop-next.json'), `\uFEFF${JSON.stringify({ version: 1, active: 'work_01' })}`)
    const result = resolve(home, target)
    assert.equal(result.status, 0, result.stderr)
    assert.equal(result.stdout.trim(), join(target, 'profiles', 'work_01'))
  })

  it('rejects symlinked profiles/ directory and symlinked profiles/<active> directory fail-closed', () => {
    const home = fixture()
    const devProfiles = join(home, '.omnimux-dev', 'profiles')
    mkdirSync(join(devProfiles, 'omnimux'), { recursive: true })
    const prodHome1 = join(home, '.omnimux')
    mkdirSync(prodHome1, { recursive: true })
    symlinkSync(devProfiles, join(prodHome1, 'profiles'), 'dir')
    const res1 = resolve(home, prodHome1)
    assert.notEqual(res1.status, 0)
    assert.match(res1.stderr, /profiles 目录 必须是真实目录且不得为软链/)

    const home2 = fixture()
    const outsideProfile = join(home2, '.omnimux-dev', 'profiles', 'omnimux')
    mkdirSync(outsideProfile, { recursive: true })
    const prodHome2 = join(home2, '.omnimux')
    mkdirSync(join(prodHome2, 'profiles'), { recursive: true })
    symlinkSync(outsideProfile, join(prodHome2, 'profiles', 'desktop'), 'dir')
    writeFileSync(join(prodHome2, 'desktop-next.json'), JSON.stringify({ version: 1, active: 'desktop' }))
    const res2 = resolve(home2, prodHome2)
    assert.notEqual(res2.status, 0)
    assert.match(res2.stderr, /目标 Profile 目录 必须是真实目录且不得为软链/)
  })

  it('causes dev-doctor.sh to exit nonzero immediately on invalid desktop-next.json', () => {
    const home = fixture()
    const devHome = join(home, '.omnimux-dev')
    mkdirSync(devHome, { recursive: true })
    writeFileSync(join(devHome, 'desktop-next.json'), '{ invalid')
    const res = spawnSync('bash', [join(root, 'scripts', 'dev-doctor.sh')], {
      encoding: 'utf8',
      env: { ...process.env, HOME: home, OMNIMUX_DOCTOR_HOME: devHome },
    })
    assert.notEqual(res.status, 0)
    assert.match(res.stderr, /desktop-next\.json/)
    assert.doesNotMatch(res.stdout, /== 1\./)
  })

  it('fails closed on invalid, reserved, traversal, malformed, or symlinked desktop-next.json', () => {
    for (const [label, setup] of [
      ['malformed JSON', (dir) => writeFileSync(join(dir, 'desktop-next.json'), '{ bad')],
      ['path traversal', (dir) => writeFileSync(join(dir, 'desktop-next.json'), JSON.stringify({ version: 1, active: '../evil' }))],
      ['reserved name', (dir) => writeFileSync(join(dir, 'desktop-next.json'), JSON.stringify({ version: 1, active: 'node_modules' }))],
      ['missing active', (dir) => writeFileSync(join(dir, 'desktop-next.json'), JSON.stringify({ version: 1 }))],
      ['symlink', (dir) => {
        const real = join(dir, 'real.json')
        writeFileSync(real, JSON.stringify({ version: 1, active: 'desktop' }))
        symlinkSync(real, join(dir, 'desktop-next.json'))
      }],
    ]) {
      const home = fixture()
      const target = join(home, '.omnimux')
      mkdirSync(target, { recursive: true })
      setup(target)
      const result = resolve(home, target)
      assert.notEqual(result.status, 0, `${label} must fail closed`)
      assert.match(result.stderr, /desktop-next\.json/, `${label} must mention desktop-next.json`)
    }
  })
})

describe('resolve_omnimux_release_channel', () => {
  it('treats any canonical path equal to or inside ~/.omnimux as production', () => {
    const home = fixture()
    const prodHome = join(home, '.omnimux')
    mkdirSync(join(prodHome, 'profiles', 'desktop'), { recursive: true })
    mkdirSync(join(prodHome, 'profiles', 'custom'), { recursive: true })
    const alias = join(home, 'prod-alias')
    symlinkSync(prodHome, alias, 'dir')

    for (const candidate of [
      prodHome,
      join(prodHome, 'profiles', 'omnimux'),
      join(prodHome, 'profiles', 'desktop'),
      join(prodHome, 'profiles', 'custom'),
      `${alias}/profiles/desktop`,
      `${home}/./.omnimux/profiles/desktop/`,
    ]) {
      const result = channel(home, candidate)
      assert.equal(result.status, 0, result.stderr)
      assert.equal(result.stdout.trim(), 'production', candidate)
    }

    for (const devCandidate of [
      join(home, '.omnimux-dev', 'profiles', 'desktop'),
      join(home, '.omnimux-dev', 'profiles', 'omnimux'),
      join(home, '.omnimux-other', 'profiles', 'desktop'),
      join(home, 'custom', 'profiles', 'desktop'),
    ]) {
      const result = channel(home, devCandidate)
      assert.equal(result.status, 0, result.stderr)
      assert.equal(result.stdout.trim(), 'development', devCandidate)
    }
  })
})

describe('Desktop Next clean profile and hub detection helpers', () => {
  it('detects clean Desktop Next profiles strictly', () => {
    const home = fixture()
    const clean = join(home, 'clean')
    mkdirSync(clean, { recursive: true })
    writeFileSync(join(clean, 'package.json'), JSON.stringify({
      name: 'dsh-profile-desktop',
      dependencies: {},
      dsh: { desktopNextPlugins: 1, profile: { bundles: ['omnimux'] } },
    }))
    assert.equal(runHelper(home, 'is_desktop_next_clean_profile', clean).status, 0)

    const legacy = join(home, 'legacy')
    mkdirSync(legacy, { recursive: true })
    writeFileSync(join(legacy, 'package.json'), JSON.stringify({ name: 'legacy', dependencies: {}, dsh: { profile: { bundles: [] } } }))
    assert.notEqual(runHelper(home, 'is_desktop_next_clean_profile', legacy).status, 0)

    const withKitSnap = join(home, 'with-kit-snap')
    mkdirSync(join(withKitSnap, '.materialize-snapshots', 'plugins', 'dsh-ui-kit'), { recursive: true })
    writeFileSync(join(withKitSnap, 'package.json'), JSON.stringify({
      name: 'dsh-profile-desktop',
      dependencies: {},
      dsh: { desktopNextPlugins: 1, profile: { bundles: [] } },
    }))
    assert.notEqual(runHelper(home, 'is_desktop_next_clean_profile', withKitSnap).status, 0)

    const withKitDep = join(home, 'with-kit-dep')
    mkdirSync(withKitDep, { recursive: true })
    writeFileSync(join(withKitDep, 'package.json'), JSON.stringify({
      name: 'dsh-profile-desktop',
      dependencies: { 'dsh-ui-kit': 'file:.materialize-snapshots/plugins/dsh-ui-kit' },
      dsh: { desktopNextPlugins: 1, profile: { bundles: [] } },
    }))
    assert.notEqual(runHelper(home, 'is_desktop_next_clean_profile', withKitDep).status, 0)

    const withSymlinkSnap = join(home, 'with-symlink-snap')
    const outsideSnap = join(home, 'outside-snap')
    mkdirSync(outsideSnap, { recursive: true })
    mkdirSync(withSymlinkSnap, { recursive: true })
    symlinkSync(outsideSnap, join(withSymlinkSnap, '.materialize-snapshots'), 'dir')
    writeFileSync(join(withSymlinkSnap, 'package.json'), JSON.stringify({
      name: 'dsh-profile-desktop',
      dependencies: {},
      dsh: { desktopNextPlugins: 1, profile: { bundles: [] } },
    }))
    assert.notEqual(runHelper(home, 'is_desktop_next_clean_profile', withSymlinkSnap).status, 0)

    const withSymlinkPlugins = join(home, 'with-symlink-plugins')
    const outsidePlugins = join(home, 'outside-plugins')
    mkdirSync(outsidePlugins, { recursive: true })
    mkdirSync(join(withSymlinkPlugins, '.materialize-snapshots'), { recursive: true })
    symlinkSync(outsidePlugins, join(withSymlinkPlugins, '.materialize-snapshots', 'plugins'), 'dir')
    writeFileSync(join(withSymlinkPlugins, 'package.json'), JSON.stringify({
      name: 'dsh-profile-desktop',
      dependencies: {},
      dsh: { desktopNextPlugins: 1, profile: { bundles: [] } },
    }))
    assert.notEqual(runHelper(home, 'is_desktop_next_clean_profile', withSymlinkPlugins).status, 0)
  })

  it('distinguishes bundled Desktop Next Hub from materialized or legacy Hub', () => {
    const home = fixture()
    const nextBundled = join(home, 'next-bundled')
    mkdirSync(nextBundled, { recursive: true })
    writeFileSync(join(nextBundled, 'package.json'), JSON.stringify({
      name: 'dsh-profile-desktop',
      dependencies: {},
      dsh: { desktopNextPlugins: 1, profile: { bundles: ['omnimux'] } },
    }))
    assert.notEqual(runHelper(home, 'profile_has_materialized_hub', nextBundled).status, 0)

    const nextMaterialized = join(home, 'next-materialized')
    mkdirSync(join(nextMaterialized, '.materialize-snapshots', 'plugins', 'omnimux'), { recursive: true })
    writeFileSync(join(nextMaterialized, '.materialize-snapshots', 'plugins', 'omnimux', 'package.json'), '{"name":"omnimux"}\n')
    writeFileSync(join(nextMaterialized, 'package.json'), JSON.stringify({
      name: 'dsh-profile-desktop',
      dependencies: {},
      dsh: { desktopNextPlugins: 1, profile: { bundles: ['omnimux'] } },
    }))
    assert.equal(runHelper(home, 'profile_has_materialized_hub', nextMaterialized).status, 0)

    const legacyBundled = join(home, 'legacy-bundled')
    mkdirSync(legacyBundled, { recursive: true })
    writeFileSync(join(legacyBundled, 'package.json'), JSON.stringify({
      name: 'legacy',
      dependencies: {},
      dsh: { profile: { bundles: ['omnimux'] } },
    }))
    assert.equal(runHelper(home, 'profile_has_materialized_hub', legacyBundled).status, 0)
  })
})
