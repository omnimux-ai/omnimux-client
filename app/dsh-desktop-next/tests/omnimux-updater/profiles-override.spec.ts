import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { composeEntries, type Profile } from '@deepseek-ai/dsh-app-boot'
import { applyProfileLocalBundleOverrides, installPackagedHubResolution, OMNIMUX_PRODUCT_BUNDLES } from '../../src/profiles.ts'

const roots: string[] = []
afterEach(() => {
  vi.unstubAllEnvs()
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function writeBundle(dir: string, name: string, version: string, description?: string): void {
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'package.json'), JSON.stringify({
    name,
    version,
    description,
    dsh: { bundle: { patch: 'cordis.patch.yml' } },
  }))
  writeFileSync(join(dir, 'cordis.patch.yml'), '[]\n')
}

it('prevents stale Profile-local OmniMux plugins from shadowing upgraded packaged app.asar bundles', () => {
  const root = mkdtempSync(join(tmpdir(), 'omnimux-profile-override-')); roots.push(root)
  const productPkg = 'omnimux'
  const bundledDir = join(root, 'app.asar', 'node_modules', ...productPkg.split('/'))
  const profileDir = join(root, 'profile')
  const localDir = join(profileDir, 'node_modules', ...productPkg.split('/'))
  const archivedAnchor = join(root, 'app.asar', 'package.json')

  writeBundle(bundledDir, productPkg, '1.2.0')
  writeBundle(localDir, productPkg, '1.1.0')

  const profile: Profile = {
    name: 'desktop',
    dir: profileDir,
    patchPath: join(profileDir, 'cordis.patch.yml'),
    patches: [],
    skippedBundles: [],
    layers: [{ packageName: productPkg, packageDir: bundledDir, patchPaths: [], patches: [] }],
  } as unknown as Profile

  applyProfileLocalBundleOverrides(profile, profileDir, archivedAnchor)
  expect(profile.layers[0]!.packageDir).toBe(bundledDir)

  // Equal version also stays on the bundled copy.
  writeBundle(localDir, productPkg, '1.2.0')
  applyProfileLocalBundleOverrides(profile, profileDir, archivedAnchor)
  expect(profile.layers[0]!.packageDir).toBe(bundledDir)

  // Newer local hotfix version is still honored.
  writeBundle(localDir, productPkg, '1.3.0')
  applyProfileLocalBundleOverrides(profile, profileDir, archivedAnchor)
  expect(profile.layers[0]!.packageDir).toBe(localDir)
  expect(installPackagedHubResolution(profile, archivedAnchor, 'stable')).toBeUndefined()

  // Missing or non-SemVer local package.json version fails closed to the bundled copy.
  profile.layers[0]!.packageDir = bundledDir
  writeBundle(localDir, productPkg, 'not-a-semver')
  applyProfileLocalBundleOverrides(profile, profileDir, archivedAnchor)
  expect(profile.layers[0]!.packageDir).toBe(bundledDir)

  writeFileSync(join(localDir, 'package.json'), JSON.stringify({
    name: productPkg,
    dsh: { bundle: { patch: 'cordis.patch.yml' } },
  }))
  applyProfileLocalBundleOverrides(profile, profileDir, archivedAnchor)
  expect(profile.layers[0]!.packageDir).toBe(bundledDir)
})

it('preserves local Profile overrides in packaged OmniMux Dev.app, unarchived Dev mode, or with OMNIMUX_ALLOW_LOCAL_PLUGIN_OVERRIDE=1', () => {
  const root = mkdtempSync(join(tmpdir(), 'omnimux-profile-dev-')); roots.push(root)
  const productPkg = OMNIMUX_PRODUCT_BUNDLES[0]!
  const bundledDir = join(root, 'app.asar', 'node_modules', ...productPkg.split('/'))
  const profileDir = join(root, 'profile')
  const localDir = join(profileDir, 'node_modules', ...productPkg.split('/'))

  writeBundle(bundledDir, productPkg, '1.2.0')
  writeBundle(localDir, productPkg, '1.1.0')

  const makeProfile = (): Profile => ({
    name: 'desktop',
    dir: profileDir,
    patchPath: join(profileDir, 'cordis.patch.yml'),
    patches: [],
    skippedBundles: [],
    layers: [{ packageName: productPkg, packageDir: bundledDir, patchPaths: [], patches: [] }],
  } as unknown as Profile)

  // Unarchived (source) allows local override regardless of version.
  const sourceProfile = makeProfile()
  applyProfileLocalBundleOverrides(sourceProfile, profileDir, join(root, 'unpacked', 'package.json'))
  expect(sourceProfile.layers[0]!.packageDir).toBe(localDir)

  // Packaged OmniMux Dev.app allows local override via explicit releaseChannel='development'.
  const devChannelProfile = makeProfile()
  applyProfileLocalBundleOverrides(devChannelProfile, profileDir, join(root, 'app.asar', 'package.json'), 'development')
  expect(devChannelProfile.layers[0]!.packageDir).toBe(localDir)

  // Packaged OmniMux Dev.app also allows local override when Resources/build-info.json beside app.asar marks development.
  writeFileSync(join(root, 'build-info.json'), JSON.stringify({ channel: 'package-dev', releaseChannel: 'development' }))
  const devBuildInfoProfile = makeProfile()
  applyProfileLocalBundleOverrides(devBuildInfoProfile, profileDir, join(root, 'app.asar', 'package.json'))
  expect(devBuildInfoProfile.layers[0]!.packageDir).toBe(localDir)
  rmSync(join(root, 'build-info.json'))

  // Archived with explicit env opt-in also allows local override.
  vi.stubEnv('OMNIMUX_ALLOW_LOCAL_PLUGIN_OVERRIDE', '1')
  const optedProfile = makeProfile()
  applyProfileLocalBundleOverrides(optedProfile, profileDir, join(root, 'app.asar', 'package.json'))
  expect(optedProfile.layers[0]!.packageDir).toBe(localDir)
})

it.each(['0.1.8', '0.1.7'])('keeps named Hub settings when a managed installation of %s remains', version => {
  const root = mkdtempSync(join(tmpdir(), 'omnimux-stale-hub-')); roots.push(root)
  const archive = join(root, 'app.asar')
  const bundledDir = join(archive, 'node_modules', 'omnimux')
  const profileDir = join(root, 'profile')
  const localDir = join(profileDir, 'node_modules', 'omnimux')
  writeBundle(bundledDir, 'omnimux', '0.1.8', 'bundled')
  writeFileSync(join(bundledDir, 'index.js'), 'module.exports = "bundled"\n')
  writeBundle(localDir, 'omnimux', version, 'local')
  writeFileSync(join(localDir, 'index.js'), 'module.exports = "local"\n')
  const entry = { id: 'omnimux', name: 'omnimux' }
  const profile: Profile = {
    name: 'desktop',
    dir: profileDir,
    patchPath: join(profileDir, 'cordis.patch.yml'),
    patches: [{ id: 'omnimux', name: 'omnimux', config: { gate: { enabled: false } } }],
    skippedBundles: [],
    layers: [{ packageName: 'omnimux', packageDir: bundledDir, patchPaths: [], patches: [{ insert: [entry] }] }],
  } as unknown as Profile

  const installAnchor = join(archive, 'package.json')
  applyProfileLocalBundleOverrides(profile, profileDir, installAnchor, 'stable')

  expect(composeEntries([profile.layers[0]!.patches, profile.patches])[0]).toMatchObject({
    id: 'omnimux', name: 'omnimux', config: { gate: { enabled: false } },
  })
  expect(profile.layers[0]!.packageDir).toBe(bundledDir)

  const profileRequire = createRequire(join(profileDir, 'entry.cjs'))
  expect(profileRequire.resolve('omnimux')).toBe(realpathSync(join(localDir, 'index.js')))
  const resolver = installPackagedHubResolution(profile, installAnchor, 'stable')
  expect(resolver).toBeDefined()
  try {
    expect(profileRequire('omnimux')).toBe('bundled')
    expect(profileRequire('omnimux/package.json')).toMatchObject({ description: 'bundled' })
  } finally {
    resolver?.deregister()
  }
})

it('protects bundled opt-in beta plugins from stale Profile-local overrides', () => {
  const root = mkdtempSync(join(tmpdir(), 'omnimux-beta-override-')); roots.push(root)
  const betaPkg = 'omnimux-bots'
  const bundledDir = join(root, 'app.asar', 'node_modules', betaPkg)
  const profileDir = join(root, 'profile')
  const localDir = join(profileDir, 'node_modules', betaPkg)
  const archivedAnchor = join(root, 'app.asar', 'package.json')

  writeBundle(bundledDir, betaPkg, '0.2.0')
  writeBundle(localDir, betaPkg, '0.1.0')

  const profile: Profile = {
    name: 'desktop',
    dir: profileDir,
    patchPath: join(profileDir, 'cordis.patch.yml'),
    patches: [],
    skippedBundles: [],
    layers: [{ packageName: betaPkg, packageDir: bundledDir, patchPaths: [], patches: [] }],
  } as unknown as Profile

  applyProfileLocalBundleOverrides(profile, profileDir, archivedAnchor, 'stable')
  expect(profile.layers[0]!.packageDir).toBe(bundledDir)
})
