import { existsSync, linkSync, lstatSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { afterEach, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import type {} from '@deepseek-ai/dsh-cua'
import { composeEntries, getDshRuntimeVersion, loadOverlayPatches, loadProfileDirectory, mountRootInclude, readProfilePatches, type ProfileContext, type ProfilePnpmInvocation } from '@deepseek-ai/dsh-app-boot'
import ConfigEditor from '@deepseek-ai/dsh-config-editor'
import { ON_DEMAND_BUNDLES, OPTIONAL_BUNDLES, PROFILE_TEMPLATES } from '../src/upstream-family.ts'
import { AA_PACKAGE, COMMUNITY_MARKET_PACKAGE, DSH_MARKET_PACKAGE, loadNextProfile, NEXT_PACKAGE, NextProfiles, OFFICIAL_MARKET_PACKAGE, profileName, readNextProfilePatches, WEB_BUNDLES } from '../src/profiles.ts'
import { DEFAULT_OFFICIAL_MARKET_INDEX_URL, OMNIMUX_MARKET_INDEX_URL } from '../src/profile-plugin-market.ts'
import * as privateFiles from '../src/private-files.ts'
import * as linkProjections from '../src/link-projections.ts'

const roots: string[] = []
function profiles() { const home = mkdtempSync(join(tmpdir(), 'dsh-next-profiles-')); roots.push(home); return new NextProfiles(home) }
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })

it.each(['../outside', 'a/b', 'a\\b', 'node_modules', 'CON', '', 'a'.repeat(65)])('rejects invalid profile name %s', name => {
  expect(() => profileName(name, 'zh')).toThrow('1–64 个英文字母')
  expect(() => profileName(name, 'en')).toThrow('1–64 letters, numbers, underscores, or hyphens')
})
it('starts fresh homes with desktop and preserves an explicitly selected legacy Profile', () => {
  const manager = profiles()
  expect(manager.active).toBe('desktop')
  const legacy = manager.ensure('default')
  const original = readFileSync(join(legacy, 'package.json'), 'utf8')
  manager.ensure(manager.active)
  expect(manager.features('desktop')).toEqual({ remoteControl: false, market: false })
  expect(JSON.parse(readFileSync(join(manager.directory('desktop'), 'package.json'), 'utf8')).dsh.profile.bundles)
    .not.toContain(COMMUNITY_MARKET_PACKAGE)
  expect(manager.list()).toEqual(['default', 'desktop'])
  expect(readFileSync(join(legacy, 'package.json'), 'utf8')).toBe(original)
  manager.select('default')
  expect(new NextProfiles(manager.home).active).toBe('default')
  expect(manager.selectable('desktop')).toBe(true)
})
it('opens an existing Web Profile without recording a Next bundle for other launchers', () => {
  const manager = profiles()
  const dir = manager.create('work')
  const path = join(dir, 'package.json')
  const original = JSON.parse(readFileSync(path, 'utf8'))
  original.dsh.profile.bundles = original.dsh.profile.bundles.filter((name: string) =>
    name !== 'dsh-desktop-next' && name !== COMMUNITY_MARKET_PACKAGE)
  delete original.dsh.desktopNextPlugins
  delete original.dsh.desktopNextScheduleBundle
  original.custom = 'stable-setting'
  const bytes = JSON.stringify(original)
  writeFileSync(path, bytes)
  expect(manager.selectable('work')).toBe(true)
  expect(manager.features('work')).toEqual({ remoteControl: false, market: false })
  manager.select('work')
  expect(readFileSync(path, 'utf8')).toBe(bytes)

  const profile = loadNextProfile(dir, manager.home)
  expect(profile.layers.map(layer => layer.packageName)).toContain('dsh-desktop-next')
  expect(loadProfileDirectory('stable', dir, NEXT_PACKAGE).layers.map(layer => layer.packageName))
    .not.toContain('dsh-desktop-next')
  const adopted = JSON.parse(readFileSync(path, 'utf8'))
  expect(adopted.custom).toBe('stable-setting')
  expect(adopted.dsh.profile.bundles).toEqual(original.dsh.profile.bundles)
  expect(manager.features('work')).toEqual({ remoteControl: false, market: false })
  expect(readdirSync(manager.home)).not.toContain('recovery')
  // The only Next write is its one-time Scheduled Tasks migration marker.
  const { desktopNextScheduleBundle, ...shared } = adopted.dsh
  expect(desktopNextScheduleBundle).toBe(2)
  expect(shared).toEqual(original.dsh)
  const marked = readFileSync(path, 'utf8')
  manager.ensure('work')
  expect(readFileSync(path, 'utf8')).toBe(marked)
})
it('isolates profile configuration and preserves existing files on ensure', () => {
  const manager = profiles()
  const first = manager.ensure('desktop')
  manager.create('work')
  expect(manager.features('work')).toEqual({ remoteControl: false, market: false })
  writeFileSync(join(first, 'cordis.patch.yml'), '# user patch\n[]\n')
  manager.ensure('desktop')
  manager.setFeatures('work', { remoteControl: true, market: false })
  manager.select('work')
  expect(new NextProfiles(manager.home).active).toBe('work')
  expect(manager.features('desktop')).toEqual({ remoteControl: false, market: false })
  expect(manager.features('work')).toEqual({ remoteControl: true, market: false })
  expect(readFileSync(join(first, 'cordis.patch.yml'), 'utf8')).toBe('# user patch\n[]\n')
  expect(() => manager.create('work')).toThrow()
})

it('records onboarding per Profile together with its plugin choices and retains unrelated configuration', () => {
  const manager = profiles()
  const dir = manager.ensure('desktop')
  manager.create('work')
  const file = join(dir, 'package.json')
  const manifest = JSON.parse(readFileSync(file, 'utf8'))
  manifest.dsh.profile.bundles.push('my-plugin')
  manifest.dependencies = { 'my-plugin': '1.0.0' }
  manifest.custom = 'keep'
  writeFileSync(file, JSON.stringify(manifest))
  // OmniMux owns first-run guidance: ensure() already seeded a 'skipped' record,
  // so the native wizard is never pending for a new Profile.
  expect(manager.onboardingRequired('desktop')).toBe(false)
  manager.finishOnboarding('desktop', { features: { market: false, dshMarket: true, remoteControl: true }, computerUse: true })
  const reread = new NextProfiles(manager.home)
  reread.ensure('desktop')
  expect(reread.onboardingRequired('desktop')).toBe(false)
  expect(reread.accountSetupPending('desktop')).toBe(true)
  expect(reread.accountSetupPending('work')).toBe(false)
  reread.dismissAccountSetup('desktop')
  expect(new NextProfiles(manager.home).accountSetupPending('desktop')).toBe(false)
  // create() also seeds 'skipped' — a fresh Profile never runs the native wizard.
  expect(reread.onboardingRequired('work')).toBe(false)
  expect(reread.features('desktop')).toEqual({ market: false, dshMarket: true, remoteControl: true })
  expect(reread.computerUseEnabled('desktop')).toBe(true)
  expect(reread.computerUseEnabled('work')).toBe(false)
  expect(JSON.parse(readFileSync(file, 'utf8'))).toMatchObject({
    custom: 'keep', dependencies: manifest.dependencies,
    dsh: { desktopNextOnboarding: { version: 1, outcome: 'completed' }, profile: { bundles: expect.arrayContaining(['my-plugin']) } },
  })
  manager.select('work'); manager.select('desktop')
  expect(manager.onboardingRequired('desktop')).toBe(false)
})

it('enables the official custom plugin market bundle and preconfigures the built-in dsh-market index source on onboarding', () => {
  const manager = profiles()
  const dir = manager.ensure('desktop')
  const patchPath = join(dir, 'cordis.patch.yml')
  writeFileSync(patchPath, `# keep comment\n- id: plugin-market\n  name: '@deepseek-ai/dsh-plugin-market'\n  config:\n    indexes:\n      - https://example.com/custom-index.json\n`)
  manager.finishOnboarding('desktop', { features: { market: false, officialMarket: true, remoteControl: false }, computerUse: false })
  expect(manager.features('desktop')).toEqual({ market: false, officialMarket: true, remoteControl: false })
  const manifest = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
  expect(manifest.dsh.profile.bundles).toContain(OFFICIAL_MARKET_PACKAGE)
  expect(manifest.dsh.profile.bundles).not.toContain(COMMUNITY_MARKET_PACKAGE)
  expect(manifest.dsh.profile.bundles).not.toContain(DSH_MARKET_PACKAGE)
  const saved = readFileSync(patchPath, 'utf8')
  expect(saved).toContain('# keep comment')
  const profile = loadNextProfile(dir, manager.home)
  const rows = composeEntries([...profile.layers.map(layer => layer.patches), profile.patches])
  expect(rows.find(row => row.id === 'plugin-market')?.config).toEqual({
    indexes: [OMNIMUX_MARKET_INDEX_URL, DEFAULT_OFFICIAL_MARKET_INDEX_URL, 'https://example.com/custom-index.json'],
  })
  manager.finishOnboarding('desktop', { features: { market: false, dshMarket: true, officialMarket: true, remoteControl: false }, computerUse: false })
  expect(manager.features('desktop')).toEqual({ market: false, dshMarket: true, officialMarket: true, remoteControl: false })
})

it('skips onboarding without changing current choices, while a recreated Profile starts fresh', () => {
  const manager = profiles()
  const dir = manager.create('work')
  manager.setFeatures('work', { market: false, dshMarket: true, remoteControl: true })
  const patch = '# existing choice\n- id: computer-use-cua-driver-native\n  disabled: false\n'
  writeFileSync(join(dir, 'cordis.patch.yml'), patch)
  manager.finishOnboarding('work')
  expect(manager.accountSetupPending('work')).toBe(false)
  expect(manager.onboardingRequired('work')).toBe(false)
  expect(manager.features('work')).toEqual({ market: false, dshMarket: true, remoteControl: true })
  expect(readFileSync(join(dir, 'cordis.patch.yml'), 'utf8')).toBe(patch)
  expect(JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')).dsh.desktopNextOnboarding.outcome).toBe('skipped')
  rmSync(dir, { recursive: true })
  manager.create('work')
  // A recreated Profile starts with fresh choices but is still auto-skipped,
  // not left with the native wizard pending.
  expect(manager.onboardingRequired('work')).toBe(false)
  expect(manager.computerUseEnabled('work')).toBe(false)
})

it.each([
  { market: true, dshMarket: true, remoteControl: false },
  { market: true, remoteControl: 'yes' },
  { market: false, remoteControl: false, extra: true },
])('rejects invalid choices without changing configuration while the Profile keeps its seeded skip %j', value => {
  const manager = profiles()
  const file = join(manager.ensure('desktop'), 'package.json')
  const original = readFileSync(file, 'utf8')
  expect(() => manager.finishOnboarding('desktop', { features: value, computerUse: false })).toThrow()
  expect(readFileSync(file, 'utf8')).toBe(original)
  // The profile was already finished (skipped) by ensure(); a rejected choice
  // must not rewrite that record or write anything else.
  expect(manager.onboardingRequired('desktop')).toBe(false)
})

it.each([true, false])('saves Computer Use=%s in the official row without losing comments, expressions or other overrides', enabled => {
  const manager = profiles()
  const dir = manager.ensure('desktop')
  const patchPath = join(dir, 'cordis.patch.yml')
  writeFileSync(patchPath, `# My Profile\n- id: agent\n  config:\n    label: !!js "'keep'"\n- id: computer-use-cua-driver-native\n  disabled: false # first override\n- id: computer-use-cua-driver-native\n  name: '@deepseek-ai/dsh-experimental-computer-use-cua-driver-native'\n  disabled: true # final override\n`)
  expect(manager.computerUseEnabled('desktop')).toBe(false)
  manager.finishOnboarding('desktop', { features: { market: false, remoteControl: false }, computerUse: enabled })
  const saved = readFileSync(patchPath, 'utf8')
  expect(saved).toContain('# My Profile')
  expect(saved).toContain('!!js')
  expect(saved).toContain('# first override')
  expect(saved).toContain('# final override')
  const profile = loadNextProfile(dir, manager.home)
  const rows = composeEntries([...profile.layers.map(layer => layer.patches), profile.patches])
  expect(rows.find(row => row.id === 'computer-use-cua-driver-native')?.disabled).toBe(!enabled)
  expect(manager.computerUseEnabled('desktop')).toBe(enabled)
  // Subsequent official manager edits own the row; completion never forces it back on.
  writeFileSync(patchPath, '- id: computer-use-cua-driver-native\n  disabled: true\n')
  manager.ensure('desktop')
  expect(manager.computerUseEnabled('desktop')).toBe(false)
  expect(manager.onboardingRequired('desktop')).toBe(false)
})

it.each([undefined, 'yes', 1, null])('rejects an invalid Computer Use choice %j before writing either file', computerUse => {
  const manager = profiles()
  const dir = manager.ensure('desktop')
  const manifest = readFileSync(join(dir, 'package.json'), 'utf8')
  const patch = readFileSync(join(dir, 'cordis.patch.yml'), 'utf8')
  expect(() => manager.finishOnboarding('desktop', { features: { market: false, remoteControl: false }, computerUse })).toThrow('Computer Use')
  expect(readFileSync(join(dir, 'package.json'), 'utf8')).toBe(manifest)
  expect(readFileSync(join(dir, 'cordis.patch.yml'), 'utf8')).toBe(patch)
})

it('reads the saved enablement through later configuration-only and name-mismatched overrides', () => {
  const manager = profiles()
  const dir = manager.ensure('desktop')
  writeFileSync(join(dir, 'cordis.patch.yml'), '- id: computer-use-cua-driver-native\n  disabled: false\n- id: computer-use-cua-driver-native\n  config: {}\n- id: computer-use-cua-driver-native\n  name: another-plugin\n  disabled: true\n')
  expect(manager.computerUseEnabled('desktop')).toBe(true)
})

it.each([': broken: [yaml', 'disabled: false\n'])('does not overwrite an invalid patch while the seeded skip record stays put: %s', patch => {
  const manager = profiles()
  const dir = manager.ensure('desktop')
  const manifest = readFileSync(join(dir, 'package.json'), 'utf8')
  writeFileSync(join(dir, 'cordis.patch.yml'), patch)
  expect(() => manager.finishOnboarding('desktop', { features: { market: false, remoteControl: false }, computerUse: true })).toThrow()
  expect(readFileSync(join(dir, 'package.json'), 'utf8')).toBe(manifest)
  expect(readFileSync(join(dir, 'cordis.patch.yml'), 'utf8')).toBe(patch)
  // ensure() already marked onboarding skipped; the failed completion leaves that intact.
  expect(manager.onboardingRequired('desktop')).toBe(false)
})

it('restores the original patch and keeps the seeded skip when completion cannot be saved', () => {
  const manager = profiles()
  const dir = manager.ensure('desktop')
  const patch = readFileSync(join(dir, 'cordis.patch.yml'), 'utf8')
  const write = vi.spyOn(privateFiles, 'atomicJson').mockImplementationOnce(() => { throw new Error('Cannot save manifest') })
  try {
    expect(() => manager.finishOnboarding('desktop', { features: { market: false, remoteControl: true }, computerUse: true })).toThrow('Cannot save manifest')
    expect(readFileSync(join(dir, 'cordis.patch.yml'), 'utf8')).toBe(patch)
    // ensure() already finished onboarding (skipped); a failed later completion
    // neither reopens the wizard nor changes the recorded features.
    expect(manager.onboardingRequired('desktop')).toBe(false)
    expect(manager.features('desktop')).toEqual({ market: false, remoteControl: false })
  } finally { write.mockRestore() }
})
it('refuses a symlinked profile before writing outside Next home', () => {
  const manager = profiles()
  const outside = profiles()
  mkdirSync(join(manager.home, 'profiles'))
  symlinkSync(outside.home, join(manager.home, 'profiles', 'escape'), process.platform === 'win32' ? 'junction' : 'dir')
  expect(() => manager.ensure('escape')).toThrow('real directory')
})
it('recovers like upstream without parsing broken patches or deleting plugin packages and home patches, then runs Desktop setup again', async () => {
  const manager = profiles()
  const dir = manager.ensure('desktop')
  const manifest = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
  manifest.dsh.profile.bundles.push('missing-third-party-plugin')
  manifest.dependencies = { 'missing-third-party-plugin': '1.0.0' }
  manifest.dsh.desktopNextPlugins = 1
  writeFileSync(join(dir, 'package.json'), JSON.stringify(manifest))
  const broken = ': invalid: [yaml'
  writeFileSync(join(dir, 'cordis.patch.yml'), broken)
  writeFileSync(join(manager.home, 'cordis.patch.yml'), '# keep home patch\n[]\n')
  mkdirSync(join(dir, 'node_modules', 'missing-third-party-plugin'), { recursive: true })
  writeFileSync(join(dir, 'node_modules', 'missing-third-party-plugin', 'keep'), 'plugin')
  manager.setFeatures('desktop', { remoteControl: true, market: true })
  manager.finishOnboarding('desktop')
  const original = readFileSync(join(dir, 'package.json'), 'utf8')
  const backup = await manager.recover('desktop')
  expect(readFileSync(join(backup, 'package.json'), 'utf8')).toBe(original)
  expect(readFileSync(join(backup, 'cordis.patch.yml'), 'utf8')).toBe(broken)
  // Upstream's repair moves the patch beside itself; the Profile continues from an empty one.
  expect(readdirSync(dir).filter(name => name.startsWith('cordis.patch.yml.bak-')).map(name => readFileSync(join(dir, name), 'utf8'))).toEqual([broken])
  expect(readFileSync(join(dir, 'cordis.patch.yml'), 'utf8')).toBe('[]\n')
  const repaired = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
  expect(repaired.dsh.profile.bundles).toEqual(WEB_BUNDLES)
  expect(repaired.dependencies).toEqual({ 'missing-third-party-plugin': '1.0.0' })
  expect(repaired.dsh.desktopNextPlugins).toBe(1)
  expect(manager.features('desktop')).toEqual({ remoteControl: false, market: false })
  expect(manager.onboardingRequired('desktop')).toBe(true)
  expect(readFileSync(join(dir, 'node_modules', 'missing-third-party-plugin', 'keep'), 'utf8')).toBe('plugin')
  expect(readFileSync(join(manager.home, 'cordis.patch.yml'), 'utf8')).toContain('keep home patch')
})

it.each([
  ['managed snapshot', 'file:.materialize-snapshots/plugins/dsh-better-sidebar'],
  ['managed node_modules self-ref', 'file:./node_modules/dsh-better-sidebar'],
  ['managed vendored tarball', 'file:../vendor/better-sidebar/dsh-better-sidebar-0.34.0-alpha.4.tgz'],
])('retires desktop-managed dsh-better-sidebar (%s) from profile manifest and dependencies', (_label, depSpec) => {
  const manager = profiles()
  const dir = manager.ensure('desktop')
  const manifestPath = join(dir, 'package.json')
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
  manifest.dependencies = { ...(manifest.dependencies ?? {}), 'dsh-better-sidebar': depSpec }
  manifest.dsh.profile.bundles = [...manifest.dsh.profile.bundles, 'dsh-better-sidebar']
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2))
  manager.ensure('desktop')
  const updated = JSON.parse(readFileSync(manifestPath, 'utf8'))
  expect(updated.dsh.profile.bundles).not.toContain('dsh-better-sidebar')
  expect(updated.dependencies?.['dsh-better-sidebar']).toBeUndefined()
})

it('prunes a legacy dsh-better-sidebar bundle entry when no dependency entry exists', () => {
  const manager = profiles()
  const dir = manager.ensure('desktop')
  const manifestPath = join(dir, 'package.json')
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
  delete manifest.dependencies?.['dsh-better-sidebar']
  manifest.dsh.profile.bundles = [...manifest.dsh.profile.bundles, 'dsh-better-sidebar']
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2))
  manager.ensure('desktop')
  const updated = JSON.parse(readFileSync(manifestPath, 'utf8'))
  expect(updated.dsh.profile.bundles).not.toContain('dsh-better-sidebar')
})

it('preserves a user-installed npm registry dsh-better-sidebar dependency during profile upgrade', () => {
  const manager = profiles()
  const dir = manager.ensure('desktop')
  const manifestPath = join(dir, 'package.json')
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
  manifest.dependencies = { ...(manifest.dependencies ?? {}), 'dsh-better-sidebar': '0.34.0-alpha.4' }
  manifest.dsh.profile.bundles = [...manifest.dsh.profile.bundles, 'dsh-better-sidebar']
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2))
  manager.ensure('desktop')
  const updated = JSON.parse(readFileSync(manifestPath, 'utf8'))
  expect(updated.dependencies?.['dsh-better-sidebar']).toBe('0.34.0-alpha.4')
  expect(updated.dsh.profile.bundles).toContain('dsh-better-sidebar')
})
it.each([
  ['an unreadable manifest', '{ broken JSON', {}],
  ['a manifest whose dsh section is not an object', JSON.stringify({ name: 'desktop', dependencies: { kept: '1.0.0' }, dsh: 'broken' }), { dependencies: { kept: '1.0.0' } }],
  ['a missing manifest', undefined, {}],
])('replaces %s before the upstream repair', async (_case, text, kept) => {
  const manager = profiles()
  const dir = manager.ensure('desktop')
  if (text === undefined) rmSync(join(dir, 'package.json'))
  else writeFileSync(join(dir, 'package.json'), text)
  const backup = await manager.recover('desktop')
  expect(existsSync(join(backup, 'package.json'))).toBe(text !== undefined)
  expect(JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))).toMatchObject({ ...kept, dsh: { profile: { bundles: WEB_BUNDLES } } })
  expect(manager.selectable('desktop')).toBe(true)
  expect(manager.onboardingRequired('desktop')).toBe(true)
})
it('drops one leading BOM from a configuration read', () => {
  const path = join(profiles().home, 'configuration.json')
  writeFileSync(path, '\uFEFF\uFEFF{"value":"a\uFEFFb"}')
  expect(privateFiles.readPrivateFile(path)).toBe('\uFEFF{"value":"a\uFEFFb"}')
})
it('removes a BOM from an opened Profile manifest because the upstream Host read rejects one', () => {
  const manager = profiles()
  const dir = manager.ensure('desktop')
  const path = join(dir, 'package.json')
  const original = readFileSync(path, 'utf8')
  writeFileSync(path, `\uFEFF${original}`)
  manager.ensure('desktop')
  expect(readFileSync(path, 'utf8')).toBe(original)
  const removed = lstatSync(path).mtimeMs
  manager.ensure('desktop')
  expect(lstatSync(path).mtimeMs).toBe(removed)
  writeFileSync(path, `\uFEFF${original}`)
  expect(() => loadNextProfile(dir, manager.home)).not.toThrow()
  expect(readFileSync(path, 'utf8')).toBe(original)
})
it('reads a Profile with a BOM for the selector without rewriting it', () => {
  const manager = profiles()
  const path = join(manager.ensure('work'), 'package.json')
  writeFileSync(path, `\uFEFF${readFileSync(path, 'utf8')}`)
  expect(manager.selectable('work')).toBe(true)
  expect(manager.features('work')).toEqual({ remoteControl: false, market: false })
  expect(readFileSync(path, 'utf8').startsWith('\uFEFF')).toBe(true)
})
it('reads a Profile selection with a BOM', () => {
  const manager = profiles()
  manager.ensure('work')
  manager.select('work')
  const path = join(manager.home, 'desktop-next.json')
  writeFileSync(path, `\uFEFF${readFileSync(path, 'utf8')}`)
  expect(new NextProfiles(manager.home).active).toBe('work')
})
it('keeps a manifest with a BOM through the upstream repair', async () => {
  const manager = profiles()
  const dir = manager.ensure('desktop')
  const path = join(dir, 'package.json')
  const manifest = JSON.parse(readFileSync(path, 'utf8'))
  writeFileSync(path, `\uFEFF${JSON.stringify({ ...manifest, dependencies: { kept: '1.0.0' } })}`)
  const backup = await manager.recover('desktop')
  expect(JSON.parse(readFileSync(path, 'utf8'))).toMatchObject({ name: manifest.name, dependencies: { kept: '1.0.0' }, dsh: { profile: { bundles: WEB_BUNDLES } } })
  expect(JSON.parse(readFileSync(join(backup, 'package.json'), 'utf8')).dependencies).toEqual({ kept: '1.0.0' })
})
it.each(['desktop', 'work', 'default'])('offers the Browser in %s without enabling optional bundles or overriding user choices', name => {
  const manager = profiles()
  const dir = manager.ensure(name)
  const manifest = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
  for (const bundle of OPTIONAL_BUNDLES) expect(manifest.dsh.profile.bundles).not.toContain(bundle)
  const profile = loadNextProfile(dir, manager.home)
  const layers = profile.layers.map(layer => layer.patches)
  const browser = (patches = loadOverlayPatches('next', profile.patchPath)) =>
    composeEntries([...layers, patches]).find(row => row.id === 'ui-sidebar-browser')
  expect(browser()).toMatchObject({ name: '@deepseek-ai/dsh-client-ui-sidebar-browser', disabled: false })
  for (const disabled of [true, false]) {
    writeFileSync(profile.patchPath, `- id: ui-sidebar-browser\n  disabled: ${disabled}\n`)
    expect(browser()?.disabled).toBe(disabled)
  }
})

it('keeps the built-in Computer Use platform guards and hides unsupported App Cast on boot and reload', () => {
  expect(ON_DEMAND_BUNDLES).not.toContain('@deepseek-ai/dsh-cua-bundle')
  const manager = profiles()
  const dir = manager.ensure('desktop')
  const profile = loadNextProfile(dir, manager.home)
  const web = profile.layers.find(layer => layer.packageName === '@deepseek-ai/dsh-web-app')
  expect(web, JSON.stringify(profile.skippedBundles)).toBeDefined()
  const runtimeRows = (rows: ReturnType<typeof composeEntries>) => {
    const group = rows.find(row => row.id === 'cua-runtime')
    expect(group).toMatchObject({ group: true, name: '@deepseek-ai/dsh-cua/runtime-group' })
    expect(Array.isArray(group?.config)).toBe(true)
    return group!.config as ReturnType<typeof composeEntries>
  }
  const upstreamRows = composeEntries([web!.patches])
  const upstream = runtimeRows(upstreamRows)
  const platformGuard = upstreamRows.find(row => row.id === 'ui-cua')?.disabled
  expect(platformGuard).toEqual({ __jsExpr: "process.platform !== 'darwin' && process.platform !== 'win32'" })
  const initial = composeEntries([readNextProfilePatches(dir, manager.home, [], profile.patches)])
  const reloaded = composeEntries([readNextProfilePatches(dir, manager.home, [])])
  for (const rows of [initial, reloaded]) {
    const ui = rows.find(row => row.id === 'ui-cua')
    expect(ui).toMatchObject({ name: '@deepseek-ai/dsh-cua', disabled: platformGuard })
    expect((ui?.config as { enabled?: boolean } | undefined)?.enabled).not.toBe(true)
    const children = runtimeRows(rows)
    expect(children.find(row => row.id === 'app-cast')).toMatchObject({ name: '@deepseek-ai/dsh-app-cast', disabled: true })
    for (const id of ['cua-provider-registry', 'cua-macos', 'cua-windows', 'cua-animations', 'frame-forwarding']) {
      const original = upstream.find(row => row.id === id)
      expect(original).toMatchObject({ inject: ['cuaEnabled'] })
      expect(children.find(row => row.id === id)).toEqual(original)
    }
  }
})

it.each(['profile', 'home', 'launch'])('keeps App Cast disabled after applying %s overrides', layer => {
  const manager = profiles()
  const dir = manager.ensure('desktop')
  const patch = '- id: app-cast\n  disabled: false\n- id: ui-cua\n  config: {enabled: true}\n'
  const path = layer === 'profile' ? join(dir, 'cordis.patch.yml')
    : join(manager.home, layer === 'home' ? 'cordis.patch.yml' : 'launch.patch.yml')
  writeFileSync(path, patch)
  const profile = loadNextProfile(dir, manager.home)
  const overlays = layer === 'launch' ? [path] : []
  for (const pending of [profile.patches, undefined]) {
    const rows = composeEntries([readNextProfilePatches(dir, manager.home, overlays, pending)])
    const runtime = rows.find(row => row.id === 'cua-runtime')
    expect(Array.isArray(runtime?.config)).toBe(true)
    expect(runtime!.config.find((row: { id: string }) => row.id === 'app-cast')?.disabled).toBe(true)
    expect(rows.find(row => row.id === 'ui-cua')?.config).toMatchObject({ enabled: true })
  }
  expect(readFileSync(path, 'utf8')).toBe(patch)
})

it.each([
  { selected: true, explicitOff: false, enabled: true },
  { selected: true, explicitOff: true, enabled: false },
  { selected: false, explicitOff: false, enabled: undefined },
])('migrates the old Computer Use selection once without overriding user settings %j', ({ selected, explicitOff, enabled }) => {
  const manager = profiles()
  const dir = manager.ensure('desktop')
  const old = '@deepseek-ai/dsh-cua-bundle'
  const path = join(dir, 'package.json')
  const manifest = JSON.parse(readFileSync(path, 'utf8'))
  if (selected) manifest.dsh.profile.bundles.push(old)
  manifest.dependencies = { ...manifest.dependencies, [old]: '0.3.0-alpha.1' }
  writeFileSync(path, JSON.stringify(manifest))
  const patch = join(dir, 'cordis.patch.yml')
  writeFileSync(patch, JSON.stringify([{ id: 'ui-cua', config: { blockPreview: true, ...explicitOff ? { enabled: false } : {} } }]))
  const profile = loadNextProfile(dir, manager.home)
  const saved = readFileSync(patch, 'utf8')
  const after = JSON.parse(readFileSync(path, 'utf8'))
  expect(after.dsh.profile.bundles).not.toContain(old)
  expect(after.dependencies?.[old]).toBeUndefined()
  const rows = composeEntries([...profile.layers.map(layer => layer.patches), profile.patches])
  const reloaded = composeEntries([readNextProfilePatches(dir, manager.home, [])])
  for (const entries of [rows, reloaded]) {
    const config = entries.find(row => row.id === 'ui-cua')?.config as { enabled?: boolean; blockPreview?: boolean }
    expect(config.blockPreview).toBe(true)
    expect(config.enabled).toBe(enabled)
  }
  expect(readFileSync(patch, 'utf8')).toBe(saved)
})

const legacyCuaBundle = '@deepseek-ai/dsh-cua-bundle'
const cuaPatchFile = 'cordis.patch.yml'

function seedLegacyComputerUse(dir: string, patch: string, selected = true): string {
  const manifestPath = join(dir, 'package.json')
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
  if (selected) manifest.dsh.profile.bundles.push(legacyCuaBundle)
  manifest.dependencies = { ...manifest.dependencies, [legacyCuaBundle]: '0.3.0-alpha.1' }
  writeFileSync(manifestPath, JSON.stringify(manifest))
  const patchPath = join(dir, cuaPatchFile)
  writeFileSync(patchPath, patch)
  return patchPath
}

function effectiveComputerUse(patches: Parameters<typeof composeEntries>[0]) {
  return composeEntries(patches).find(row => row.id === 'ui-cua')?.config
}

it.each([
  { scenario: 'fresh Profile', selected: false, preview: false, optOut: false, enabled: false },
  { scenario: 'shared preview preference only', selected: false, preview: true, optOut: false, enabled: false },
  { scenario: 'legacy selection with shared preview preference', selected: true, preview: true, optOut: false, enabled: true },
  { scenario: 'legacy selection with explicit launch opt-out', selected: true, preview: true, optOut: true, enabled: false },
])('mounts the real Computer Use preferences with $scenario', async ({ selected, preview, optOut, enabled }) => {
  const manager = profiles()
  const dir = manager.ensure('desktop')
  if (selected) seedLegacyComputerUse(dir, '[]\n')
  const homePatch = join(manager.home, cuaPatchFile)
  const homeText = '- id: ui-cua\n  config: {blockPreview: true}\n'
  if (preview) writeFileSync(homePatch, homeText)
  const overlay = join(dir, 'launch.patch.yml')
  const overlayText = '- id: ui-cua\n  config: {enabled: false, blockPreview: true}\n'
  if (optOut) writeFileSync(overlay, overlayText)
  const profile = loadNextProfile(dir, manager.home)
  const web = profile.layers.find(layer => layer.packageName === '@deepseek-ai/dsh-web-app')
  expect(web).toBeDefined()
  const root = join(dir, 'cordis.yml')
  writeFileSync(root, '[]\n')

  for (const pending of [profile.patches, undefined]) {
    const patches = readNextProfilePatches(dir, manager.home, optOut ? [overlay] : [], pending)
    const settings = composeEntries([patches]).find(row => row.id === 'ui-cua')
    expect(settings).toMatchObject({ name: '@deepseek-ai/dsh-cua' })
    // Mount only the platform-independent settings entry so no native provider starts on CI.
    const ctx = new Context()
    const activate = vi.fn()
    try {
      await ctx.plugin(Loader)
      const consumer = ctx.inject(['cuaEnabled'], activate)
      await mountRootInclude(ctx, root, [{ insert: [{ ...settings!, disabled: false }] }], pathToFileURL(join(web!.packageDir, 'package.json')).href)
      await ctx.loader.await()
      await consumer
      expect(activate).toHaveBeenCalledTimes(enabled ? 1 : 0)
      expect(ctx.get('cuaInputPreference')?.blocked.get()).toBe(true)
      expect(ctx.get('cuaPreviewPreference')?.blocked.get()).toBe(preview)
    } finally {
      await ctx.fiber.dispose()
    }
  }

  if (preview) expect(readFileSync(homePatch, 'utf8')).toBe(homeText)
  if (optOut) expect(readFileSync(overlay, 'utf8')).toBe(overlayText)
})

it.each([
  { input: 'an alias to a shared mapping', text: '- id: unrelated\n  config: &prefs {blockPreview: true}\n- id: ui-cua\n  config: *prefs\n', expected: { blockPreview: true, enabled: true } },
  { input: 'an aliased explicit opt-out', text: '- id: unrelated\n  config: &prefs {blockPreview: true, enabled: false}\n- id: ui-cua\n  config: *prefs\n', expected: { blockPreview: true, enabled: false } },
  { input: 'a prior explicit opt-out', text: '- id: ui-cua\n  config: {enabled: false}\n- id: ui-cua\n  config: {blockPreview: true}\n', expected: { blockPreview: true, enabled: false } },
  { input: 'legacy preference expressions', text: "- id: ui-cua\n  config: {blockPreview: !!js 'true', blockSystemInput: !!js 'false'}\n", expected: { blockPreview: { __jsExpr: 'true' }, blockSystemInput: { __jsExpr: 'false' }, enabled: true } },
  { input: 'a null default', text: '- id: ui-cua\n  config: null\n', expected: { enabled: true } },
])('migrates a legacy Computer Use config with $input', ({ text, expected }) => {
  const manager = profiles()
  const dir = manager.ensure('desktop')
  const patch = seedLegacyComputerUse(dir, text)
  const first = loadNextProfile(dir, manager.home)
  const saved = readFileSync(patch, 'utf8')
  expect(first.patches.findLast(row => row.id === 'ui-cua')?.config).toEqual(expected)
  expect(effectiveComputerUse([...first.layers.map(layer => layer.patches), first.patches])).toEqual(expected)
  expect(effectiveComputerUse([readNextProfilePatches(dir, manager.home, [])])).toEqual(expected)
  expect(readFileSync(patch, 'utf8')).toBe(saved)
  if (text.includes('&prefs')) {
    const existing = first.patches.find(row => row.id === 'unrelated')
    expect(existing?.config).toEqual({ blockPreview: true, ...expected.enabled ? {} : { enabled: false } })
  }
})

it.each(['config: []', 'config: "unexpected"', 'config: *missing'])('rejects invalid Computer Use %s before consuming the old selection', value => {
  const manager = profiles()
  const dir = manager.ensure('desktop')
  const input = '- id: ui-cua\n  ' + value + '\n'
  const patch = seedLegacyComputerUse(dir, input)
  expect(() => loadNextProfile(dir, manager.home)).toThrow(/expected a mapping|unresolved alias/iu)
  expect(readFileSync(patch, 'utf8')).toBe(input)
  expect(JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')).dsh.profile.bundles).toContain(legacyCuaBundle)
})

it.each(['enabled: "false"', 'blockPreview: 1', 'blockSystemInput: []', 'blockAnimations: null', "enabled: !!js 'true'", "blockAnimations: !!js 'false'", 'blockPreview: "true"'])(
  'rejects non-boolean Computer Use fields before consuming the old selection (%s)', field => {
    const manager = profiles()
    const dir = manager.ensure('desktop')
    const input = `- id: ui-cua\n  config: {${field}}\n`
    const patch = seedLegacyComputerUse(dir, input)
    const manifest = join(dir, 'package.json')
    const before = readFileSync(manifest, 'utf8')
    expect(() => loadNextProfile(dir, manager.home)).toThrow(/expected a boolean/iu)
    expect(readFileSync(patch, 'utf8')).toBe(input)
    expect(readFileSync(manifest, 'utf8')).toBe(before)
  },
)

it.skipIf(process.platform === 'win32').each([true, false])('rejects a linked legacy Computer Use patch before consuming the old selection (target exists: %s)', targetExists => {
  const manager = profiles()
  const dir = manager.ensure('desktop')
  const input = '- id: ui-cua\n  config: {blockPreview: true}\n'
  const patch = seedLegacyComputerUse(dir, input)
  const manifest = join(dir, 'package.json')
  const manifestBefore = readFileSync(manifest, 'utf8')
  const globalPatch = join(manager.home, cuaPatchFile)
  if (targetExists) writeFileSync(globalPatch, input)
  rmSync(patch)
  symlinkSync(globalPatch, patch, 'file')
  expect(() => loadNextProfile(dir, manager.home)).toThrow(/migration requires a regular profile file/iu)
  expect(readFileSync(manifest, 'utf8')).toBe(manifestBefore)
  expect(lstatSync(patch).isSymbolicLink()).toBe(true)
  expect(existsSync(globalPatch)).toBe(targetExists)
  if (targetExists) expect(readFileSync(globalPatch, 'utf8')).toBe(input)
})

it('migrates a regular legacy patch without rewriting another hard link to it', () => {
  const manager = profiles()
  const dir = manager.ensure('desktop')
  const input = '- id: ui-cua\n  config: {blockPreview: true}\n'
  const patch = seedLegacyComputerUse(dir, input)
  const globalPatch = join(manager.home, cuaPatchFile)
  linkSync(patch, globalPatch)
  loadNextProfile(dir, manager.home)
  expect(effectiveComputerUse([readNextProfilePatches(dir, manager.home, [])])).toEqual({ blockPreview: true, enabled: true })
  expect(readFileSync(globalPatch, 'utf8')).toBe(input)
  expect(lstatSync(patch).nlink).toBe(1)
})

it.each([
  { profileConfig: {}, homeConfig: { blockPreview: true }, overlayConfig: undefined, enabled: true },
  { profileConfig: { enabled: false }, homeConfig: { blockPreview: true }, overlayConfig: undefined, enabled: false },
  { profileConfig: {}, homeConfig: { enabled: false }, overlayConfig: { blockPreview: true }, enabled: false },
  { profileConfig: {}, homeConfig: { blockPreview: true }, overlayConfig: { enabled: false }, enabled: false },
])('preserves legacy Computer Use through global and launch overrides %j', ({ profileConfig, homeConfig, overlayConfig, enabled }) => {
  const manager = profiles()
  const dir = manager.ensure('desktop')
  const patch = (config: { enabled?: boolean; blockPreview?: boolean }) => JSON.stringify([{ id: 'ui-cua', config }])
  seedLegacyComputerUse(dir, patch(profileConfig))
  const homePath = join(manager.home, cuaPatchFile)
  const overlayPath = join(manager.home, 'launch.patch.yml')
  writeFileSync(homePath, patch(homeConfig))
  const overlays = overlayConfig === undefined ? [] : [overlayPath]
  if (overlayConfig !== undefined) writeFileSync(overlayPath, patch(overlayConfig))

  const first = loadNextProfile(dir, manager.home)
  const expected = { ...(overlayConfig ?? homeConfig), enabled }
  expect(effectiveComputerUse([readNextProfilePatches(dir, manager.home, overlays, first.patches)])).toEqual(expected)
  expect(effectiveComputerUse([readNextProfilePatches(dir, manager.home, overlays)])).toEqual(expected)
  expect(readFileSync(homePath, 'utf8')).toBe(patch(homeConfig))
  if (overlayConfig !== undefined) expect(readFileSync(overlayPath, 'utf8')).toBe(patch(overlayConfig))

  const another = manager.ensure('another')
  seedLegacyComputerUse(another, patch({}), false)
  expect(effectiveComputerUse([readNextProfilePatches(another, manager.home, overlays)])).toEqual(overlayConfig ?? homeConfig)
})

it.each([
  { selected: true, optOut: 'none' },
  { selected: true, optOut: 'home' },
  { selected: true, optOut: 'launch' },
  { selected: false, optOut: 'none' },
  { selected: false, optOut: 'home' },
  { selected: false, optOut: 'launch' },
  { selected: false, optOut: 'none', local: 'config: {blockPreview: false}\n- id: ui-cua\n  disabled: false' },
  { selected: false, optOut: 'none', local: "config: {blockPreview: !!js 'false'}" },
  { selected: false, optOut: 'none', anchor: 'config: &prefs {blockPreview: true}', reference: 'config: *prefs' },
  { selected: false, optOut: 'none', anchor: 'config: {blockPreview: &flag true}', reference: 'config: {blockPreview: *flag}' },
])('edits Computer Use through ConfigEditor %j', async testCase => {
  const { selected, optOut } = testCase
  const original = 'anchor' in testCase
    ? `- id: ui-cua\n  ${testCase.anchor}\n- id: unrelated\n  ${testCase.reference}\n`
    : testCase.local !== undefined ? `- id: ui-cua\n  ${testCase.local}\n` : '[]\n'
  const manager = profiles()
  const legacy = manager.ensure('desktop')
  const unselected = manager.ensure('another')
  const legacyPath = seedLegacyComputerUse(legacy, '[]\n')
  const unselectedPath = join(unselected, cuaPatchFile)
  writeFileSync(unselectedPath, original)
  const dir = selected ? legacy : unselected
  const patchPath = selected ? legacyPath : unselectedPath
  const otherPath = selected ? unselectedPath : legacyPath
  const homePatch = join(manager.home, cuaPatchFile)
  const homeText = JSON.stringify([{ id: 'ui-cua', config: { blockPreview: true, ...(optOut === 'home' && { enabled: false }) } }])
  writeFileSync(homePatch, homeText)
  if (!selected) loadNextProfile(legacy, manager.home)
  const profile = loadNextProfile(dir, manager.home)
  const before = readFileSync(patchPath, 'utf8')
  if (!selected) expect(before).toBe(original)
  const otherBefore = readFileSync(otherPath, 'utf8')
  const overlay = join(dir, 'fixture.patch.json')
  const rows = composeEntries([readNextProfilePatches(dir, manager.home, [])])
  // Keep the real patch stack and Loader. Mount only a no-op fixture for
  // ui-cua so this test never starts a device provider or a network service.
  const cuaProbe = join(dir, 'node_modules', '@deepseek-ai', 'dsh-cua')
  mkdirSync(cuaProbe, { recursive: true })
  writeFileSync(join(cuaProbe, 'package.json'), JSON.stringify({ name: '@deepseek-ai/dsh-cua', exports: './index.mjs' }))
  writeFileSync(join(cuaProbe, 'index.mjs'), 'export default { name: "cua-config-probe", apply() {} }\n')
  const overlayText = JSON.stringify([
    ...rows.filter(row => row.id !== 'ui-cua').map(row => ({ id: row.id, disabled: true })),
    { id: 'ui-cua', disabled: false, ...(optOut === 'launch' && { config: { blockPreview: true, enabled: false } }) },
  ])
  writeFileSync(overlay, overlayText)
  const root = join(dir, 'cordis.yml')
  writeFileSync(root, '[]\n')
  const ctx = new Context()
  ctx.baseUrl = pathToFileURL(dir + '/').href
  const context: ProfileContext = {
    name: profile.name, dir, home: manager.home, cwd: dir, patchPath, installAnchor: NEXT_PACKAGE,
    startedBundles: profile.layers.map(layer => layer.packageName), overlayPaths: [overlay],
    telemetryDisabledEnv: undefined,
    readPatches: pending => readNextProfilePatches(dir, manager.home, [overlay], pending),
  }
  ctx.provide('profileContext', context)
  try {
    await ctx.plugin(Loader)
    await ctx.plugin(ConfigEditor)
    await mountRootInclude(ctx, root, readProfilePatches('dsh', context, profile))
    await ctx.loader.await()
    const editor = ctx.configEditor
    const entry = editor.entries().find(item => item.options.id === 'ui-cua')!
    expect(entry.options.config).toEqual(!selected && optOut === 'none'
      ? { blockPreview: true }
      : { blockPreview: true, enabled: selected && optOut === 'none' })
    const reread = () => effectiveComputerUse([readNextProfilePatches(dir, manager.home, [overlay])])
    if (optOut === 'none') {
      if (!selected) {
        await editor.edit(entry, current => ({ ...current, enabled: true }))
        expect(readFileSync(patchPath, 'utf8')).not.toBe(before)
        expect(entry.options.config).toEqual({ blockPreview: true, enabled: true })
        expect(reread()).toEqual({ blockPreview: true, enabled: true })
      }
      await editor.edit(entry, current => ({ ...current, enabled: false }))
      if (selected) expect(readFileSync(patchPath, 'utf8')).not.toBe(before)
      expect(entry.options.config).toEqual({ blockPreview: true, enabled: false })
    } else {
      await expect(editor.edit(entry, current => ({ ...current, enabled: true })))
        .rejects.toThrow('Configuration for "ui-cua" is overridden')
      expect(readFileSync(patchPath, 'utf8')).toBe(before)
    }
    if ('anchor' in testCase) {
      const stored = loadOverlayPatches('next', patchPath)
      expect(stored.find(row => row.id === 'unrelated')?.config).toEqual({ blockPreview: true })
      expect(stored.filter(row => row.id === 'ui-cua')).toHaveLength(2)
    }
    expect(reread()).toEqual({ blockPreview: true, enabled: false })
    expect(readFileSync(homePatch, 'utf8')).toBe(homeText)
    expect(readFileSync(otherPath, 'utf8')).toBe(otherBefore)
    expect(readFileSync(overlay, 'utf8')).toBe(overlayText)
    if (optOut === 'none') {
      // Removing a shared preference must reveal only the Profile's own settings.
      writeFileSync(homePatch, '[]\n')
      const local = testCase.local !== undefined
        ? { blockPreview: testCase.local.includes('!!js') ? { __jsExpr: 'false' } : false }
        : 'anchor' in testCase ? { blockPreview: true } : {}
      expect(reread()).toEqual({ ...local, enabled: false })
    }
  } finally {
    await ctx.fiber.dispose()
  }
})

it('composes optional AA and Market while retaining the official Web layout', () => {
  const manager = profiles()
  const dir = manager.ensure('desktop')
  manager.setFeatures('desktop', { remoteControl: true, market: true, dshMarket: true })
  const profile = loadNextProfile(dir, manager.home)
  const rows = composeEntries([...profile.layers.map(layer => layer.patches), loadOverlayPatches('next', join(dir, 'desktop-next.cordis.patch.json'))])
  expect(rows.some(row => row.name === AA_PACKAGE && !row.disabled)).toBe(true)
  expect(rows.some(row => row.name === COMMUNITY_MARKET_PACKAGE && !row.disabled)).toBe(true)
  expect(rows.some(row => row.name === DSH_MARKET_PACKAGE && !row.disabled)).toBe(true)
  expect(rows.some(row => row.id === 'ui-layout' && !row.disabled)).toBe(true)
  expect(rows.some(row => row.name === '@deepseek-ai/dsh-computer-use' && !row.disabled)).toBe(true)
  expect(rows.some(row => row.name === '@deepseek-ai/dsh-experimental-computer-use-cua-driver-native' && row.disabled)).toBe(true)
  // Client module discovery requires a package root, not the previous /extensions subpath.
  expect(rows.find(row => row.id === 'desktop-next-capabilities')?.name).toBe('dsh-desktop-next')
  const overlayPath = join(dir, 'desktop-next.cordis.patch.json')
  const overlays = [fileURLToPath(new URL('../host.cordis.patch.yml', import.meta.url)), overlayPath]
  const reread = readNextProfilePatches(dir, manager.home, overlays)
  const reconciled = composeEntries([reread])
  expect(reconciled.some(row => row.name === 'dsh-community-market' && !row.disabled)).toBe(true)
  expect(reconciled.find(row => row.id === 'webserver')?.disabled).toBe(true)
  expect(reconciled.some(row => row.name === 'dsh-desktop-next/webserver' && !row.disabled)).toBe(true)
  writeFileSync(profile.patchPath, '- id: ui-sidebar-browser\n  disabled: true\n- id: computer-use-cua-driver-native\n  disabled: false\n')
  const updated = composeEntries([readNextProfilePatches(dir, manager.home, overlays)])
  expect(updated.find(row => row.id === 'ui-sidebar-browser')?.disabled).toBe(true)
  expect(updated.find(row => row.id === 'computer-use-cua-driver-native')?.disabled).toBe(false)
  const pending = composeEntries([readNextProfilePatches(dir, manager.home, overlays,
    [{ id: 'ui-sidebar-browser', disabled: false }])])
  expect(pending.find(row => row.id === 'ui-sidebar-browser')?.disabled).toBe(false)
  manager.setFeatures('desktop', { remoteControl: false, market: false })
  const disabled = composeEntries([readNextProfilePatches(dir, manager.home, overlays)])
  expect(disabled.some(row => !row.disabled && (row.name === AA_PACKAGE || row.name === 'dsh-community-market'))).toBe(false)
  expect(loadOverlayPatches('next', overlayPath)).toEqual([])
  manager.setFeatures('desktop', { remoteControl: true, market: false })
  const reenabled = composeEntries([readNextProfilePatches(dir, manager.home, overlays)])
  expect(reenabled.find(row => row.name === AA_PACKAGE)?.config).toEqual({ dshHome: manager.home })
})

it('shares AA defaults across Profiles and replaces legacy generated state overrides', () => {
  const manager = profiles()
  for (const name of ['desktop', 'work']) {
    const dir = manager.ensure(name)
    manager.setFeatures(name, { remoteControl: true, market: false })
    const legacyRoot = join(manager.home, 'agents-anywhere', name)
    mkdirSync(legacyRoot, { recursive: true })
    const legacyState = join(legacyRoot, 'settings.json')
    writeFileSync(legacyState, '{"fixture":"preserve"}')
    const overlayPath = join(dir, 'desktop-next.cordis.patch.json')
    writeFileSync(overlayPath, JSON.stringify([{ id: 'agents-anywhere-bridge-next', config: {
      dshHome: manager.home, stateRoot: legacyRoot,
    } }]))
    loadNextProfile(dir, manager.home)
    const rows = composeEntries([readNextProfilePatches(dir, manager.home, [overlayPath])])
    const aa = rows.find(row => row.id === 'agents-anywhere-bridge-next')
    expect(aa?.disabled).not.toBe(true)
    expect(aa?.config).toEqual({ dshHome: manager.home })
    expect(JSON.parse(readFileSync(overlayPath, 'utf8'))[0].config).toEqual({ dshHome: manager.home })
    expect(readFileSync(legacyState, 'utf8')).toBe('{"fixture":"preserve"}')
  }
})

it('refuses to overwrite an unmanaged bundle fallback', () => {
  const manager = profiles()
  const dir = manager.ensure('desktop')
  mkdirSync(join(manager.home, 'profiles', 'node_modules', 'dsh-desktop-next'), { recursive: true })
  expect(() => loadNextProfile(dir, manager.home)).toThrow('unmanaged package')
})

it('marks broken or non-Next Profiles unavailable without modifying or loading them', () => {
  const manager = profiles()
  manager.ensure('desktop')
  const broken = manager.create('broken')
  writeFileSync(join(broken, 'package.json'), '{broken')
  const foreign = manager.create('foreign')
  writeFileSync(join(foreign, 'package.json'), JSON.stringify({ dsh: { profile: { bundles: ['third-party'] } } }))
  expect(manager.list()).toEqual(['broken', 'desktop', 'foreign'])
  expect(manager.selectable('desktop')).toBe(true)
  expect(manager.selectable('broken')).toBe(false)
  expect(manager.selectable('foreign')).toBe(false)
  expect(() => manager.select('broken')).toThrow('unavailable')
  expect(manager.active).toBe('desktop')
  expect(readFileSync(join(broken, 'package.json'), 'utf8')).toBe('{broken')
})


it('migrates legacy switches once and preserves later official plugin selections across restarts', () => {
  const manager = profiles()
  const dir = manager.ensure('desktop')
  const file = join(dir, 'package.json')
  const manifest = JSON.parse(readFileSync(file, 'utf8'))
  delete manifest.dsh.desktopNextPlugins
  manifest.dsh.profile.bundles = [...WEB_BUNDLES, 'dsh-desktop-next', DSH_MARKET_PACKAGE]
  manifest.dependencies = { 'my-plugin': '1.0.0' }
  manifest.custom = 'keep'
  writeFileSync(file, JSON.stringify(manifest))
  writeFileSync(join(dir, 'desktop-next.features.json'), JSON.stringify({ market: false, remoteControl: true }))
  manager.ensure('desktop')
  expect(manager.features('desktop')).toEqual({ market: false, remoteControl: true, dshMarket: true })
  const migrated = JSON.parse(readFileSync(file, 'utf8'))
  expect(migrated).toMatchObject({ dependencies: manifest.dependencies, custom: 'keep' })
  expect(migrated.dsh.profile.bundles).not.toContain('dsh-desktop-next')
  expect(loadProfileDirectory('stable', dir, NEXT_PACKAGE).layers.map(layer => layer.packageName))
    .not.toContain('dsh-desktop-next')
  expect(readdirSync(join(manager.home, 'recovery'))).toHaveLength(1)
  // The official manager writes the bundle list, with no shell feature flag write.
  loadNextProfile(dir, manager.home)
  migrated.dsh.profile.bundles = [...WEB_BUNDLES, COMMUNITY_MARKET_PACKAGE, DSH_MARKET_PACKAGE]
  writeFileSync(file, JSON.stringify(migrated))
  manager.ensure('desktop')
  loadNextProfile(dir, manager.home)
  expect(manager.features('desktop')).toEqual({ market: true, remoteControl: false, dshMarket: true })
  const overlay = JSON.parse(readFileSync(join(dir, 'desktop-next.cordis.patch.json'), 'utf8'))
  expect(overlay).toEqual([])
  manager.create('work')
  expect(manager.features('work')).toEqual({ market: false, remoteControl: false })
})

it('never reselects a disabled dependency across a feature change', () => {
  const manager = profiles()
  const dir = manager.ensure('desktop')
  const file = join(dir, 'package.json')
  const manifest = JSON.parse(readFileSync(file, 'utf8'))
  manifest.dependencies = { 'my-plugin': '1.0.0' }
  writeFileSync(file, JSON.stringify(manifest))

  manager.finishOnboarding('desktop', { features: { market: false, dshMarket: true, remoteControl: true }, computerUse: false })

  const after = JSON.parse(readFileSync(file, 'utf8'))
  expect(after.dsh.profile.bundles).not.toContain('my-plugin')
  expect(after.dependencies['my-plugin']).toBe('1.0.0')
  expect(after.dsh.profile.bundles).toContain(DSH_MARKET_PACKAGE)
  expect(after.dsh.profile.bundles).toContain(AA_PACKAGE)
  expect(after.dsh.profile.bundles).not.toContain(COMMUNITY_MARKET_PACKAGE)
})

/** A Profile an earlier Next left behind: marker 1 after rc.2 selected the bundle, none before. */
function earlierProfile(patch: string, { marker, bundle = false }: { marker?: number, bundle?: boolean } = {}) {
  const manager = profiles()
  const dir = manager.ensure('desktop')
  const file = join(dir, 'package.json')
  const manifest = JSON.parse(readFileSync(file, 'utf8'))
  if (marker === undefined) delete manifest.dsh.desktopNextScheduleBundle
  else manifest.dsh.desktopNextScheduleBundle = marker
  if (bundle) manifest.dsh.profile.bundles.push(SCHEDULE_BUNDLE)
  writeFileSync(file, JSON.stringify(manifest))
  writeFileSync(join(dir, 'cordis.patch.yml'), patch)
  const read = () => ({
    manifest: JSON.parse(readFileSync(file, 'utf8')) as { dsh: { desktopNextScheduleBundle?: number, profile: { bundles: string[] } } },
    patch: readFileSync(join(dir, 'cordis.patch.yml'), 'utf8'),
  })
  return { manager, dir, file, read }
}
const SCHEDULE_BUNDLE = '@deepseek-ai/dsh-experimental-schedule-bundle'
const SCHEDULE_MODULES = ['@deepseek-ai/dsh-schedule', '@deepseek-ai/dsh-client-ui-schedule']

it('retires the Scheduled Tasks bundle and stale clock overrides while Schedule overrides keep applying', () => {
  const { manager, dir, file, read } = earlierProfile([
    '# keep me',
    '- id: ui-sidebar-browser',
    '  disabled: true',
    '- id: time-context',
    '  disabled: true',
    '- id: schedule',
    '  disabled: false',
    '- id: ui-schedule',
    '  disabled: false',
    '',
  ].join('\n'), { marker: 1, bundle: true })
  const profile = loadNextProfile(dir, manager.home)
  const after = read()
  expect(after.manifest.dsh.profile.bundles).not.toContain(SCHEDULE_BUNDLE)
  expect(after.manifest.dsh.desktopNextScheduleBundle).toBe(2)
  expect(after.patch).toBe('# keep me\n- id: ui-sidebar-browser\n  disabled: true\n- id: schedule\n  disabled: false\n- id: ui-schedule\n  disabled: false\n')
  expect(readdirSync(join(manager.home, 'recovery'))).toHaveLength(1)
  // The Web composition mounts Schedule itself now.
  const rows = composeEntries([...profile.layers.map(layer => layer.patches), profile.patches])
  for (const name of SCHEDULE_MODULES) {
    const row = rows.find(item => item.name === name)
    expect(row, name).toBeDefined()
    expect(row?.disabled, name).toBeFalsy()
  }

  // Once retired, later switches are the user's own and stay untouched.
  writeFileSync(join(dir, 'cordis.patch.yml'), '- id: schedule\n  disabled: true\n- id: time-context\n  disabled: true\n')
  const before = readFileSync(file, 'utf8')
  manager.ensure('desktop')
  expect(readFileSync(file, 'utf8')).toBe(before)
  expect(read().patch).toBe('- id: schedule\n  disabled: true\n- id: time-context\n  disabled: true\n')
})

it('keeps a Schedule switch an earlier release left off and rows that address other modules', () => {
  const { manager, dir, read } = earlierProfile([
    '- id: schedule',
    '  disabled: true',
    '- id: time-context',
    '  name: "@deepseek-ai/dsh-time-context"',
    '  disabled: false',
    '- id: time-context',
    '  name: some-other-clock',
    '  disabled: false',
    '- id: ui-schedule',
    '  config:',
    '    pageSize: 5',
    '',
  ].join('\n'))
  const profile = loadNextProfile(dir, manager.home)
  expect(read().patch).toBe('- id: schedule\n  disabled: true\n- id: time-context\n  name: some-other-clock\n  disabled: false\n- id: ui-schedule\n  config:\n    pageSize: 5\n')
  const rows = composeEntries([...profile.layers.map(layer => layer.patches), profile.patches])
  expect(rows.find(item => item.name === '@deepseek-ai/dsh-schedule')?.disabled).toBe(true)
  expect(rows.find(item => item.name === '@deepseek-ai/dsh-client-ui-schedule')?.disabled).toBeFalsy()
})

it('leaves a malformed patch for recovery and retires the Scheduled Tasks bundle later', () => {
  const { manager, dir, read } = earlierProfile('- id: time-context\n  disabled: [\n', { marker: 1, bundle: true })
  manager.ensure('desktop')
  expect(read().manifest.dsh.desktopNextScheduleBundle).toBe(1)
  expect(read().manifest.dsh.profile.bundles).toContain(SCHEDULE_BUNDLE)
  expect(read().patch).toBe('- id: time-context\n  disabled: [\n')
  writeFileSync(join(dir, 'cordis.patch.yml'), '- id: time-context\n  disabled: true\n')
  manager.ensure('desktop')
  expect(read().manifest.dsh.desktopNextScheduleBundle).toBe(2)
  expect(read().manifest.dsh.profile.bundles).not.toContain(SCHEDULE_BUNDLE)
  expect(read().patch).toBe('[]\n')
})

/** Lay out what a dsh 0.1.5 launcher left in the shared Profile: profile link -> owned link -> its installation. */
function projectLegacyPackages(home: string, dir: string) {
  const directoryLink = process.platform === 'win32' ? 'junction' : 'dir'
  const files: string[] = []
  const links: string[] = []
  for (const packageName of ['@deepseek-ai/dsh-scope', '@deepseek-ai/dsh-persona']) {
    const target = join(home, 'old-desktop', 'node_modules', packageName)
    mkdirSync(target, { recursive: true })
    writeFileSync(join(target, 'index.js'), 'old installation')
    files.push(join(target, 'index.js'))
    const owned = join(dir, '.dsh-module-fallback', 'node_modules', packageName)
    mkdirSync(dirname(owned), { recursive: true })
    symlinkSync(target, owned, directoryLink)
    const link = join(dir, 'node_modules', packageName)
    mkdirSync(dirname(link), { recursive: true })
    symlinkSync(owned, link, directoryLink)
    links.push(link)
  }
  return { files, links }
}

it('retires dsh 0.1.5 link projections before composing the Profile', () => {
  const manager = profiles()
  const dir = manager.ensure('desktop')
  const { files, links } = projectLegacyPackages(manager.home, dir)
  loadNextProfile(dir, manager.home)
  for (const link of links) expect(lstatSync(link, { throwIfNoEntry: false })).toBeUndefined()
  expect(existsSync(join(dir, '.dsh-module-fallback'))).toBe(false)
  for (const file of files) expect(readFileSync(file, 'utf8')).toBe('old installation')
})

it('still loads the Profile when the projection sweep fails', () => {
  const manager = profiles()
  const dir = manager.ensure('desktop')
  const sweep = vi.spyOn(linkProjections, 'removeLinkProjectionsSafely').mockImplementation(() => {
    throw Object.assign(new Error('EBUSY: junction is locked'), { code: 'EBUSY' })
  })
  const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
  try {
    expect(loadNextProfile(dir, manager.home).layers.map(layer => layer.packageName)).toContain('dsh-desktop-next')
    expect(sweep).toHaveBeenCalledWith(dir)
    expect(stderr).toHaveBeenCalledWith(expect.stringContaining('could not remove dsh 0.1.5 link projections'))
  } finally { sweep.mockRestore(); stderr.mockRestore() }
})

/**
 * A pnpm stand-in that records its arguments and, like pnpm's own `remove`, drops the named dependencies.
 * @param root - directory for the script and its record.
 * @param failure - pnpm's error output, to fail with instead.
 * @returns the invocation and the calls it recorded.
 */
function fakePnpm(root: string, failure?: string): { invocation: ProfilePnpmInvocation; calls(): { args: string[]; cwd: string }[] } {
  const script = join(root, 'fake-pnpm.mjs')
  const record = join(root, 'fake-pnpm.jsonl')
  writeFileSync(script, [
    "import { appendFileSync, readFileSync, rmSync, writeFileSync } from 'node:fs'",
    'const args = process.argv.slice(2)',
    "appendFileSync(process.env.FAKE_PNPM_RECORD, JSON.stringify({ args, cwd: process.cwd() }) + '\\n')",
    'if (process.env.FAKE_PNPM_FAILURE) { process.stderr.write(process.env.FAKE_PNPM_FAILURE); process.exit(1) }',
    "const manifest = JSON.parse(readFileSync('package.json', 'utf8'))",
    "for (const name of args.slice(args.indexOf('remove') + 1)) { delete manifest.dependencies[name]; rmSync('node_modules/' + name, { recursive: true, force: true }) }",
    "writeFileSync('package.json', JSON.stringify(manifest, null, 2) + '\\n')",
  ].join('\n'))
  return {
    invocation: { command: process.execPath, args: [script], env: { FAKE_PNPM_RECORD: record, ...failure === undefined ? {} : { FAKE_PNPM_FAILURE: failure } } },
    calls: () => existsSync(record) ? readFileSync(record, 'utf8').trim().split('\n').map(line => JSON.parse(line) as { args: string[]; cwd: string }) : [],
  }
}

/**
 * Save and select on-demand bundles in a Profile, placing the installed ones as pnpm's hoisted layout does.
 * @param dir - the Profile directory.
 * @param saved - the exact version each dependency was saved with.
 * @param installed - the version of each copy pnpm placed, where it differs from the saved one or the copy is absent.
 */
function saveOnDemand(dir: string, saved: Record<string, string>, installed: Record<string, string | undefined> = {}): void {
  const path = join(dir, 'package.json')
  const manifest = JSON.parse(readFileSync(path, 'utf8'))
  manifest.dependencies = { ...manifest.dependencies, ...saved }
  manifest.dsh.profile.bundles.push(...Object.keys(saved))
  writeFileSync(path, JSON.stringify(manifest, null, 2))
  for (const [name, version] of Object.entries(saved)) {
    const copy = Object.hasOwn(installed, name) ? installed[name] : version
    if (copy === undefined) continue
    mkdirSync(join(dir, 'node_modules', name), { recursive: true })
    writeFileSync(join(dir, 'node_modules', name, 'package.json'), JSON.stringify({ name, version: copy, dsh: { bundle: { patch: './cordis.patch.yml' } } }))
    writeFileSync(join(dir, 'node_modules', name, 'cordis.patch.yml'), '[]\n')
  }
}

it('removes official on-demand bundles installed for another DSH release before resolving the Profile', () => {
  const manager = profiles()
  const dir = manager.ensure('desktop')
  const release = getDshRuntimeVersion()
  const [claude, codex] = ON_DEMAND_BUNDLES as [string, string]
  // Codex pins an older release; the installed bundle was never placed.
  saveOnDemand(dir, { [claude]: release, [codex]: '0.2.2-rc.1' }, { [codex]: undefined })
  const pnpm = fakePnpm(manager.home)
  const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
  try {
    const profile = loadNextProfile(dir, manager.home, NEXT_PACKAGE, pnpm.invocation)
    expect(pnpm.calls()).toEqual([{ args: ['--config.offline=true', 'remove', codex], cwd: realpathSync(dir) }])
    const manifest = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
    expect(manifest.dependencies).toEqual({ [claude]: release })
    expect(manifest.dsh.profile.bundles).toContain(claude)
    expect(manifest.dsh.profile.bundles).not.toContain(codex)
    expect(existsSync(join(dir, 'node_modules', codex))).toBe(false)
    expect(profile.layers.map(layer => layer.packageName)).toContain(claude)
    expect(profile.layers.map(layer => layer.packageName)).not.toContain(codex)
    expect(stderr).toHaveBeenCalledWith(expect.stringContaining(`removed ${codex} from Profile desktop`))
  } finally { stderr.mockRestore() }
})

it('leaves on-demand bundles of this DSH release alone and runs no pnpm', () => {
  const manager = profiles()
  const dir = manager.ensure('desktop')
  const release = getDshRuntimeVersion()
  const [claude, codex] = ON_DEMAND_BUNDLES as [string, string]
  // The installed copy decides, whatever version the manifest saved.
  saveOnDemand(dir, { [claude]: release, [codex]: '0.2.1-rc.5' }, { [codex]: release })
  const before = readFileSync(join(dir, 'package.json'), 'utf8')
  const pnpm = fakePnpm(manager.home)
  loadNextProfile(dir, manager.home, NEXT_PACKAGE, pnpm.invocation)
  expect(pnpm.calls()).toEqual([])
  expect(readFileSync(join(dir, 'package.json'), 'utf8')).toBe(before)
})

it('still loads the Profile when pnpm cannot remove on-demand bundles of another DSH release', () => {
  const manager = profiles()
  const dir = manager.ensure('desktop')
  const [, codex] = ON_DEMAND_BUNDLES as [string, string]
  saveOnDemand(dir, { [codex]: '0.2.1-rc.5' })
  const before = readFileSync(join(dir, 'package.json'), 'utf8')
  const pnpm = fakePnpm(manager.home, 'ERR_PNPM_FAKE no offline metadata')
  const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
  try {
    expect(loadNextProfile(dir, manager.home, NEXT_PACKAGE, pnpm.invocation).layers.map(layer => layer.packageName)).toContain('dsh-desktop-next')
    expect(pnpm.calls()).toHaveLength(1)
    expect(readFileSync(join(dir, 'package.json'), 'utf8')).toBe(before)
    expect(stderr).toHaveBeenCalledWith(expect.stringMatching(/could not remove on-demand bundles of another DSH release from Profile desktop: .*ERR_PNPM_FAKE/u))
  } finally { stderr.mockRestore() }
})

it('leaves no Profile link into an archived installation and points the AA bridge at its unpacked files', () => {
  const manager = profiles()
  const dir = manager.ensure('desktop')
  manager.setFeatures('desktop', { remoteControl: true, market: false })
  const resources = realpathSync(mkdtempSync(join(tmpdir(), 'dsh-next-resources-')))
  roots.push(resources)
  const archive = join(resources, 'app.asar')
  const bridge = join(archive, 'node_modules', '@agents-anywhere', 'dsh-bridge-next')
  const uv = join(archive, 'node_modules', '@dataiku', `uv-${process.platform}-${process.arch}`)
  for (const path of [bridge, uv]) mkdirSync(path, { recursive: true })
  writeFileSync(join(archive, 'package.json'), readFileSync(NEXT_PACKAGE))
  writeFileSync(join(bridge, 'package.json'), JSON.stringify({
    name: AA_PACKAGE, version: '0.0.0', exports: { '.': './index.js', './package.json': './package.json' },
    dsh: { bundle: { patch: './cordis.patch.yml' } },
  }))
  writeFileSync(join(bridge, 'cordis.patch.yml'), `- insert:\n    - id: agents-anywhere-bridge-next\n      name: "${AA_PACKAGE}"\n`)
  writeFileSync(join(bridge, 'index.js'), 'export {}\n')
  writeFileSync(join(uv, 'package.json'), JSON.stringify({ name: `@dataiku/uv-${process.platform}-${process.arch}`, version: '0.0.0' }))
  // A development launch left its link behind; the archived application removes it.
  const modules = join(manager.home, 'profiles', 'node_modules')
  mkdirSync(modules, { recursive: true })
  const link = join(modules, 'dsh-desktop-next')
  symlinkSync(dirname(NEXT_PACKAGE), link, 'junction')
  const profile = loadNextProfile(dir, manager.home, join(archive, 'package.json'))
  expect(profile.layers.map(layer => layer.packageName), JSON.stringify(profile.skippedBundles)).toContain(AA_PACKAGE)
  expect(lstatSync(link, { throwIfNoEntry: false })).toBeUndefined()
  expect(profile.layers.map(layer => layer.packageName)).toContain('dsh-desktop-next')
  const overlay = JSON.parse(readFileSync(join(dir, 'desktop-next.cordis.patch.json'), 'utf8')) as { id: string; config: Record<string, string> }[]
  const unpacked = join(resources, 'app.asar.unpacked', 'node_modules')
  expect(overlay).toEqual([{ id: 'agents-anywhere-bridge-next', config: {
    dshHome: manager.home,
    connectorSourceDir: join(unpacked, '@agents-anywhere', 'dsh-bridge-next', 'lib', 'bundled-connector'),
    uvPath: join(unpacked, '@dataiku', `uv-${process.platform}-${process.arch}`, 'bin', process.platform === 'win32' ? 'uv.exe' : 'uv'),
  } }])
  // A physical installation keeps the managed link and the bridge's own defaults.
  loadNextProfile(dir, manager.home)
  expect(lstatSync(link).isSymbolicLink()).toBe(true)
  expect(JSON.parse(readFileSync(join(dir, 'desktop-next.cordis.patch.json'), 'utf8'))).toEqual([{ id: 'agents-anywhere-bridge-next', config: { dshHome: manager.home } }])
})

it('migrates an earlier Next profile that stored product bundles before the core bundles', () => {
  const manager = profiles()
  const dir = manager.ensure('desktop')
  const file = join(dir, 'package.json')
  const manifest = JSON.parse(readFileSync(file, 'utf8'))
  // Earlier Next builds wrote WEB_BUNDLES product-first; that silently skipped every
  // `omnimux` override because the product patch layer applied before the rows existed.
  manifest.dsh.profile.bundles = [
    ...manifest.dsh.profile.bundles.filter((name: string) => name !== '@deepseek-ai/dsh-base' && name !== '@deepseek-ai/dsh-web-app'),
    '@deepseek-ai/dsh-web-app',
    '@deepseek-ai/dsh-base',
  ]
  writeFileSync(file, JSON.stringify(manifest, null, 2) + '\n')

  manager.ensure('desktop')

  const migrated = JSON.parse(readFileSync(file, 'utf8'))
  expect(migrated.dsh.profile.bundles.slice(0, 2)).toEqual(['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app'])
  expect(migrated.dsh.profile.bundles.indexOf('omnimux')).toBeGreaterThan(migrated.dsh.profile.bundles.indexOf('@deepseek-ai/dsh-web-app'))
  expect(readdirSync(join(manager.home, 'recovery')).length).toBeGreaterThan(0)
  // Re-running is a no-op: no second backup, bytes unchanged.
  const after = readFileSync(file, 'utf8')
  manager.ensure('desktop')
  expect(readFileSync(file, 'utf8')).toBe(after)
})

it('orders core DSH bundles before OmniMux bundles so omni-agent is declared and set as default', () => {
  expect(WEB_BUNDLES.indexOf('@deepseek-ai/dsh-base')).toBeLessThan(WEB_BUNDLES.indexOf('@deepseek-ai/dsh-web-app'))
  expect(WEB_BUNDLES.indexOf('@deepseek-ai/dsh-web-app')).toBeLessThan(WEB_BUNDLES.indexOf('omnimux'))
  const manager = profiles()
  const dir = manager.ensure('desktop')
  const profile = loadNextProfile(dir, manager.home)
  const rows = composeEntries([...profile.layers.map(layer => layer.patches), profile.patches])
  const omniPreset = rows.find(row => row.id === 'omnimux-preset-omni-agent')
  expect(omniPreset?.name).toBe('@deepseek-ai/dsh-agent-preset')
  expect((omniPreset?.config as { id?: string } | undefined)?.id).toBe('omni-agent')
  for (const retiredId of ['preset-standard', 'preset-ptc', 'preset-minimal']) {
    expect(rows.find(row => row.id === retiredId)?.disabled, retiredId).toBe(true)
  }
  expect(rows.find(row => row.id === 'preset-cordis')?.disabled).toBeFalsy()
  expect((rows.find(row => row.id === 'agent-preset-registry')?.config as { default?: string } | undefined)?.default).toBe('omni-agent')
})

it('keeps omnimux ahead of infrastructure bundles and preserves legacy profile bundle order on upgrade', () => {
  expect(WEB_BUNDLES.indexOf('omnimux')).toBeGreaterThan(WEB_BUNDLES.indexOf('@deepseek-ai/dsh-web-app'))
  expect(WEB_BUNDLES.indexOf('omnimux')).toBeLessThan(WEB_BUNDLES.indexOf('omnimux-analytics'))

  const manager = profiles()
  const dir = join(manager.home, 'profiles', 'omnimux')
  mkdirSync(dir, { recursive: true })
  const file = join(dir, 'package.json')
  const retired = ['dsh-better-sidebar', 'omnimux-accounts', 'omnimux-publish']
  const expected = ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', 'omnimux', 'omnimux-assets', 'omnimux-workflow', 'omnimux-analytics']
  writeFileSync(file, JSON.stringify({
    name: 'dsh-profile-omnimux',
    private: true,
    dependencies: Object.fromEntries(retired.map(bundle => [bundle, `file:.materialize-snapshots/plugins/${bundle}`])),
    dsh: {
      profile: {
        bundles: [
          '@deepseek-ai/dsh-base',
          '@deepseek-ai/dsh-web-app',
          'omnimux',
          'omnimux-assets',
          'omnimux-workflow',
          ...retired,
          'omnimux-analytics',
        ],
      },
    },
  }, null, 2) + '\n')

  manager.ensure('omnimux')

  const migrated = JSON.parse(readFileSync(file, 'utf8'))
  expect(migrated.dsh.profile.bundles).toEqual(expected)
  expect(migrated.dependencies).toEqual({})
  const backupDirs = existsSync(join(manager.home, 'recovery')) ? readdirSync(join(manager.home, 'recovery')) : []
  expect(backupDirs.some(entry => entry.includes('before-bundle-order'))).toBe(false)
})

it('retires unshipped optional official bundles from upgraded profiles unless profile-installed', () => {
  const manager = profiles()
  const dir = manager.ensure('desktop')
  const file = join(dir, 'package.json')
  const voiceBundle = '@deepseek-ai/dsh-experimental-voice-input-bundle'
  const packagedRoot = mkdtempSync(join(tmpdir(), 'dsh-next-packaged-anchor-'))
  roots.push(packagedRoot)
  const packagedAnchor = join(packagedRoot, 'package.json')
  const baseAnchor = JSON.parse(readFileSync(NEXT_PACKAGE, 'utf8')) as { dependencies: Record<string, string> }
  const { [voiceBundle]: _omitted, ...shippedDeps } = baseAnchor.dependencies
  writeFileSync(packagedAnchor, JSON.stringify({ ...baseAnchor, dependencies: shippedDeps }, null, 2) + '\n')

  // Case 1: Profile upgraded from an earlier build that selected voice-input without installing it locally;
  // on-demand bundles and third-party selections remain intact.
  const [, codexBundle] = ON_DEMAND_BUNDLES as [string, string]
  const manifest = JSON.parse(readFileSync(file, 'utf8'))
  manifest.dsh.profile.bundles.push(voiceBundle, codexBundle, 'third-party-plugin')
  writeFileSync(file, JSON.stringify(manifest, null, 2) + '\n')
  // Dev-mode default NEXT_PACKAGE still ships voice-input and must leave the selection intact.
  manager.ensure('desktop')
  expect(JSON.parse(readFileSync(file, 'utf8')).dsh.profile.bundles).toContain(voiceBundle)

  const recoveryDir = join(manager.home, 'recovery')
  const backupCountBefore = existsSync(recoveryDir) ? readdirSync(recoveryDir).length : 0

  manager.ensure('desktop', packagedAnchor)
  const migrated = JSON.parse(readFileSync(file, 'utf8'))
  expect(migrated.dsh.profile.bundles).not.toContain(voiceBundle)
  expect(migrated.dsh.profile.bundles).toContain(codexBundle)
  expect(migrated.dsh.profile.bundles).toContain('third-party-plugin')
  expect(readdirSync(recoveryDir).length).toBe(backupCountBefore + 1)
  // Idempotent on subsequent starts.
  const after = readFileSync(file, 'utf8')
  manager.ensure('desktop', packagedAnchor)
  expect(readFileSync(file, 'utf8')).toBe(after)

  // Case 2: Profile explicitly installed the optional bundle in its own dependencies; keep its selection.
  migrated.dependencies = { ...(migrated.dependencies ?? {}), [voiceBundle]: '0.2.2-rc.5' }
  migrated.dsh.profile.bundles.push(voiceBundle)
  writeFileSync(file, JSON.stringify(migrated, null, 2) + '\n')
  manager.ensure('desktop', packagedAnchor)
  expect(JSON.parse(readFileSync(file, 'utf8')).dsh.profile.bundles).toContain(voiceBundle)
})

it('retires retired-tier OmniMux plugins from upgraded profiles unless profile-installed', () => {
  const manager = profiles()
  const dir = manager.ensure('desktop')
  const file = join(dir, 'package.json')
  const manifest = JSON.parse(readFileSync(file, 'utf8')) as {
    dependencies?: Record<string, string>
    dsh: { profile: { bundles: string[] } }
  }
  manifest.dsh.profile.bundles.push('omnimux-forms', 'omnimux-social-harvest', 'third-party-plugin')
  writeFileSync(file, JSON.stringify(manifest, null, 2) + '\n')

  const recoveryDir = join(manager.home, 'recovery')
  const backupCountBefore = existsSync(recoveryDir) ? readdirSync(recoveryDir).length : 0

  manager.ensure('desktop')
  const migrated = JSON.parse(readFileSync(file, 'utf8'))
  expect(migrated.dsh.profile.bundles).not.toContain('omnimux-forms')
  expect(migrated.dsh.profile.bundles).not.toContain('omnimux-social-harvest')
  expect(migrated.dsh.profile.bundles).toContain('third-party-plugin')
  expect(readdirSync(recoveryDir).length).toBe(backupCountBefore + 1)

  const after = readFileSync(file, 'utf8')
  manager.ensure('desktop')
  expect(readFileSync(file, 'utf8')).toBe(after)

  migrated.dependencies = { ...(migrated.dependencies ?? {}), 'omnimux-forms': '0.1.2' }
  migrated.dsh.profile.bundles.push('omnimux-forms')
  writeFileSync(file, JSON.stringify(migrated, null, 2) + '\n')
  manager.ensure('desktop')
  expect(JSON.parse(readFileSync(file, 'utf8')).dsh.profile.bundles).toContain('omnimux-forms')
})

it('retires managed snapshot dependencies of retired-tier plugins when adopting legacy profiles', () => {
  const manager = profiles()
  const legacyDir = join(manager.home, 'profiles', 'omnimux')
  mkdirSync(legacyDir, { recursive: true })
  const legacyManifest = {
    name: 'dsh-profile-omnimux',
    private: true,
    dependencies: {
      'omnimux': 'file:.materialize-snapshots/plugins/omnimux',
      'omnimux-forms': 'file:.materialize-snapshots/plugins/omnimux-forms',
    },
    dsh: {
      profile: {
        bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', 'omnimux', 'omnimux-forms'],
      },
    },
  }
  const file = join(legacyDir, 'package.json')
  writeFileSync(file, JSON.stringify(legacyManifest, null, 2) + '\n')

  manager.ensure('omnimux')
  const updated = JSON.parse(readFileSync(file, 'utf8')) as typeof legacyManifest
  expect(updated.dsh.profile.bundles).not.toContain('omnimux-forms')
  expect(Object.hasOwn(updated.dependencies, 'omnimux-forms')).toBe(false)
  expect(Object.hasOwn(updated.dependencies, 'omnimux')).toBe(true)
})

it('retires legacy omnimux-accounts, omnimux-publish, and omnimux-pibrowse from upgraded and legacy profiles unless profile-installed', () => {
  const manager = profiles()
  const dir = manager.ensure('desktop')
  const file = join(dir, 'package.json')
  const manifest = JSON.parse(readFileSync(file, 'utf8')) as {
    dependencies?: Record<string, string>
    dsh: { profile: { bundles: string[] } }
  }
  manifest.dsh.profile.bundles.push('omnimux-accounts', 'omnimux-publish', 'omnimux-pibrowse', 'third-party-plugin')
  writeFileSync(file, JSON.stringify(manifest, null, 2) + '\n')

  const recoveryDir = join(manager.home, 'recovery')
  const backupCountBefore = existsSync(recoveryDir) ? readdirSync(recoveryDir).length : 0

  manager.ensure('desktop')
  const migrated = JSON.parse(readFileSync(file, 'utf8'))
  expect(migrated.dsh.profile.bundles).not.toContain('omnimux-accounts')
  expect(migrated.dsh.profile.bundles).not.toContain('omnimux-publish')
  expect(migrated.dsh.profile.bundles).not.toContain('omnimux-pibrowse')
  expect(migrated.dsh.profile.bundles).toContain('third-party-plugin')
  expect(readdirSync(recoveryDir).length).toBe(backupCountBefore + 1)

  const after = readFileSync(file, 'utf8')
  manager.ensure('desktop')
  expect(readFileSync(file, 'utf8')).toBe(after)

  const legacyDir = join(manager.home, 'profiles', 'omnimux')
  mkdirSync(legacyDir, { recursive: true })
  const legacyManifest = {
    name: 'dsh-profile-omnimux',
    private: true,
    dependencies: {
      omnimux: 'file:.materialize-snapshots/plugins/omnimux',
      'omnimux-accounts': 'file:.materialize-snapshots/plugins/omnimux-accounts',
      'omnimux-publish': 'file:.materialize-snapshots/plugins/omnimux-publish',
      'omnimux-pibrowse': 'file:.materialize-snapshots/plugins/omnimux-pibrowse',
    },
    dsh: {
      profile: {
        bundles: [
          '@deepseek-ai/dsh-base',
          '@deepseek-ai/dsh-web-app',
          'omnimux',
          'omnimux-accounts',
          'omnimux-publish',
          'omnimux-pibrowse',
        ],
      },
    },
  }
  const legacyFile = join(legacyDir, 'package.json')
  writeFileSync(legacyFile, JSON.stringify(legacyManifest, null, 2) + '\n')

  manager.ensure('omnimux')
  const updatedLegacy = JSON.parse(readFileSync(legacyFile, 'utf8')) as typeof legacyManifest
  expect(updatedLegacy.dsh.profile.bundles).not.toContain('omnimux-accounts')
  expect(updatedLegacy.dsh.profile.bundles).not.toContain('omnimux-publish')
  expect(updatedLegacy.dsh.profile.bundles).not.toContain('omnimux-pibrowse')
  expect(Object.hasOwn(updatedLegacy.dependencies, 'omnimux-accounts')).toBe(false)
  expect(Object.hasOwn(updatedLegacy.dependencies, 'omnimux-publish')).toBe(false)
  expect(Object.hasOwn(updatedLegacy.dependencies, 'omnimux-pibrowse')).toBe(false)
  expect(Object.hasOwn(updatedLegacy.dependencies, 'omnimux')).toBe(true)

  migrated.dependencies = { ...(migrated.dependencies ?? {}), 'omnimux-accounts': '0.1.3' }
  migrated.dsh.profile.bundles.push('omnimux-accounts')
  writeFileSync(file, JSON.stringify(migrated, null, 2) + '\n')
  manager.ensure('desktop')
  expect(JSON.parse(readFileSync(file, 'utf8')).dsh.profile.bundles).toContain('omnimux-accounts')
})

it('retires omnimux-device from upgraded and legacy profiles unless profile-installed', () => {
  const manager = profiles()
  const dir = manager.ensure('desktop')
  const file = join(dir, 'package.json')
  const manifest = JSON.parse(readFileSync(file, 'utf8')) as {
    dependencies?: Record<string, string>
    dsh: { profile: { bundles: string[] } }
  }
  manifest.dsh.profile.bundles.push('omnimux-device', 'omnimux-social', 'third-party-plugin')
  writeFileSync(file, JSON.stringify(manifest, null, 2) + '\n')

  manager.ensure('desktop')
  const migrated = JSON.parse(readFileSync(file, 'utf8'))
  expect(migrated.dsh.profile.bundles).not.toContain('omnimux-device')
  expect(migrated.dsh.profile.bundles).toContain('omnimux-social')
  expect(migrated.dsh.profile.bundles).toContain('third-party-plugin')

  const legacyDir = join(manager.home, 'profiles', 'omnimux')
  mkdirSync(legacyDir, { recursive: true })
  const legacyManifest = {
    name: 'dsh-profile-omnimux',
    private: true,
    dependencies: {
      omnimux: 'file:.materialize-snapshots/plugins/omnimux',
      'omnimux-device': 'file:.materialize-snapshots/plugins/omnimux-device',
      'omnimux-social': 'file:.materialize-snapshots/plugins/omnimux-social',
    },
    dsh: {
      profile: {
        bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', 'omnimux', 'omnimux-device', 'omnimux-social'],
      },
    },
  }
  const legacyFile = join(legacyDir, 'package.json')
  writeFileSync(legacyFile, JSON.stringify(legacyManifest, null, 2) + '\n')

  manager.ensure('omnimux')
  const updatedLegacy = JSON.parse(readFileSync(legacyFile, 'utf8')) as typeof legacyManifest
  expect(updatedLegacy.dsh.profile.bundles).not.toContain('omnimux-device')
  expect(updatedLegacy.dsh.profile.bundles).toContain('omnimux-social')
  expect(Object.hasOwn(updatedLegacy.dependencies, 'omnimux-device')).toBe(false)
  expect(Object.hasOwn(updatedLegacy.dependencies, 'omnimux-social')).toBe(true)

  migrated.dependencies = { ...(migrated.dependencies ?? {}), 'omnimux-device': '0.1.0' }
  migrated.dsh.profile.bundles.push('omnimux-device')
  writeFileSync(file, JSON.stringify(migrated, null, 2) + '\n')
  manager.ensure('desktop')
  expect(JSON.parse(readFileSync(file, 'utf8')).dsh.profile.bundles).toContain('omnimux-device')
})

it('defaults session-log-deepseek enabled to false without disabling the Settings row and preserves explicit user opt-in', () => {
  const manager = profiles()
  const dir = manager.ensure('desktop')
  const profile = loadNextProfile(dir, manager.home)

  const fromLayers = composeEntries([...profile.layers.map(layer => layer.patches), profile.patches])
    .find(row => row.id === 'session-log-deepseek')
  expect(fromLayers?.disabled).not.toBe(true)
  expect(fromLayers?.config).toEqual({ enabled: false })

  const fromNextPatches = composeEntries([readNextProfilePatches(dir, manager.home, [])])
    .find(row => row.id === 'session-log-deepseek')
  expect(fromNextPatches?.disabled).not.toBe(true)
  expect(fromNextPatches?.config).toEqual({ enabled: false })

  // ConfigEditor reads bundle layers via loadProfileDirectory('dsh', ...), which omits dsh-desktop-next;
  // omnimux must carry the same inherited default so toggling back off clears the user override cleanly.
  const editorLoaded = loadProfileDirectory('dsh', dir, NEXT_PACKAGE)
  const fromEditorInherited = composeEntries([...editorLoaded.layers.map(layer => layer.patches), editorLoaded.patches])
    .find(row => row.id === 'session-log-deepseek')
  expect(fromEditorInherited?.disabled).not.toBe(true)
  expect(fromEditorInherited?.config).toEqual({ enabled: false })

  writeFileSync(profile.patchPath, '- id: session-log-deepseek\n  config:\n    enabled: true\n')
  const optedIn = composeEntries([readNextProfilePatches(dir, manager.home, [])])
    .find(row => row.id === 'session-log-deepseek')
  expect(optedIn?.disabled).not.toBe(true)
  expect(optedIn?.config).toEqual({ enabled: true })

  // Even a minimal upstream Web profile without omnimux keeps the desktop-next fallback off by default.
  const minimalDir = manager.create('minimal-web')
  const minimalManifestPath = join(minimalDir, 'package.json')
  const minimalManifest = JSON.parse(readFileSync(minimalManifestPath, 'utf8')) as { dsh: { profile: { bundles: string[] } } }
  minimalManifest.dsh.profile.bundles = [...PROFILE_TEMPLATES.web!.bundles]
  writeFileSync(minimalManifestPath, JSON.stringify(minimalManifest, null, 2) + '\n')

  const minimalProfile = loadNextProfile(minimalDir, manager.home)
  const minimalDefault = composeEntries([readNextProfilePatches(minimalDir, manager.home, [])])
    .find(row => row.id === 'session-log-deepseek')
  expect(minimalDefault?.disabled).not.toBe(true)
  expect(minimalDefault?.config).toEqual({ enabled: false })

  writeFileSync(minimalProfile.patchPath, '- id: session-log-deepseek\n  config:\n    enabled: true\n')
  const minimalOptedIn = composeEntries([readNextProfilePatches(minimalDir, manager.home, [])])
    .find(row => row.id === 'session-log-deepseek')
  expect(minimalOptedIn?.disabled).not.toBe(true)
  expect(minimalOptedIn?.config).toEqual({ enabled: true })
})
