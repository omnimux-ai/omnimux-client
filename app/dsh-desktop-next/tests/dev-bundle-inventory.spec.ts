import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import {
  boot, initProfile, loadProfileDirectory, PluginPackages, ProfileRuntimeResolution, readProfilePatches, recomposeProfile,
  type ProfileContext,
} from '@deepseek-ai/dsh-app-boot'
import PluginManager from '@deepseek-ai/dsh-plugin-manager'
import { afterEach, expect, it } from 'vitest'
import { applyProfileLocalBundleOverrides, NEXT_PACKAGE, nextProfileRuntime } from '../src/profiles.ts'

const roots: string[] = []
const name = 'omnimux-clip'
afterEach(() => {
  for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function bundle(root: string, version: string, label: string) {
  const folder = join(root, 'node_modules', name)
  mkdirSync(folder, { recursive: true })
  writeFileSync(join(folder, 'package.json'), JSON.stringify({
    name, version, description: label, exports: { '.': './index.js', './locale/*.json': './locale/*.json' },
    dsh: { bundle: { patch: label + '.yml' } },
  }))
  writeFileSync(join(folder, 'index.js'), 'export function apply() {}')
  mkdirSync(join(folder, 'locale'), { recursive: true })
  writeFileSync(join(folder, 'locale', 'en.json'), JSON.stringify({ meta: { title: label, description: label + ' text' } }))
  writeFileSync(join(folder, label + '.yml'), JSON.stringify([{ insert: [{ id: label, name }] }]))
  writeFileSync(join(folder, 'README.md'), '# ' + label)
  return folder
}

async function exercise(channel: 'stable' | 'development', version: string, enabled: boolean, change?: 'disable' | 'replace') {
  const home = mkdtempSync(join(tmpdir(), 'inventory-'))
  roots.push(home)
  const dir = join(home, 'profiles', 'desktop')
  const app = join(home, 'app.asar')
  const installAnchor = join(app, 'package.json')
  const shipped = bundle(app, '0.1.11', 'shipped')
  writeFileSync(installAnchor, JSON.stringify({ dependencies: { [name]: '0.1.11' }, dsh: { optionalBundles: [name] } }))
  initProfile(dir, enabled ? [name] : [])
  const local = bundle(dir, version, 'local')
  const profile = loadProfileDirectory('dsh', dir, installAnchor)
  applyProfileLocalBundleOverrides(profile, dir, installAnchor, channel)
  const runtime = nextProfileRuntime(profile, home, [], channel)
  const selected = enabled && channel === 'development'
  expect(profile.layers.find(layer => layer.packageName === name)?.packageDir).toBe(enabled ? selected ? local : shipped : undefined)
  const ctx = new Context()
  try {
    await ctx.plugin(Loader)
    const context: ProfileContext = {
      name: 'desktop', dir, home, cwd: home, installAnchor, patchPath: profile.patchPath,
      startedBundles: profile.layers.map(layer => layer.packageName), overlayPaths: [], telemetryDisabledEnv: undefined,
      ...(runtime.inventoryBundleDir ? { inventoryBundleDir: runtime.inventoryBundleDir } : {}),
    }
    ctx.provide('profileContext', context)
    await ctx.plugin(PluginPackages, {})
    await ctx.plugin(PluginManager, {})
    const expected = selected ? 'local' : 'shipped'
    const [row] = await ctx.pluginManager.listBundles({ names: [name] })
    expect(row?.error).toBeUndefined()
    expect(row?.version).toBe(selected ? version : '0.1.11')
    expect(row).toMatchObject({
      description: expected, meta: { description: { en: expected + ' text' } }, enabled, optional: true, removable: false, availability: 'installation',
      rows: [{ rowId: expected, moduleName: name }],
    })
    expect((await ctx.pluginManager.listBundles()).find(item => item.name === name)).toEqual(row)
    expect(await ctx.pluginManager.readBundleDetail(name, 'en')).toMatchObject({ status: 'found', markdown: '# ' + expected })
    if (change === 'replace') {
      bundle(dir, '0.1.13', 'replacement')
      expect((await ctx.pluginManager.listBundles({ names: [name] }))[0]).toMatchObject({
        version: '0.1.13', description: 'replacement', meta: { description: { en: 'replacement text' } },
        rows: [{ rowId: 'replacement' }],
      })
      expect(await ctx.pluginManager.readBundleDetail(name, 'en')).toMatchObject({ status: 'found', markdown: '# replacement' })
    }
    if (change === 'disable') {
      // Persisting a toggle precedes activation. It cannot change the selected directory by itself.
      writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'desktop', dsh: { profile: { bundles: [] } } }))
      expect((await ctx.pluginManager.listBundles({ names: [name] }))[0]).toMatchObject({
        enabled: false, version, description: 'local', rows: [{ rowId: 'local' }],
      })
      expect(await ctx.pluginManager.readBundleDetail(name, 'en')).toMatchObject({ status: 'found', markdown: '# local' })
    }
  } finally {
    await ctx.fiber.dispose()
  }
}

it.each(['0.1.10', '0.1.11', '0.1.12'])('reads the selected Dev bundle at %s without transferring ownership', async version => {
  await exercise('development', version, true)
})
it('refreshes translated metadata with the selected package files', () => exercise('development', '0.1.12', true, 'replace'))
it('ignores the local copy of a disabled Dev bundle', () => exercise('development', '0.1.12', false))
it('keeps the applied bundle when a pending disable has only changed the manifest', () => exercise('development', '0.1.12', true, 'disable'))
it('keeps the packaged stable bundle when an older local copy exists', () => exercise('stable', '0.1.10', true))

it('follows the applied Loader tree across reads, partial activation and rejected resolutions', async () => {
  const home = mkdtempSync(join(tmpdir(), 'inventory-reload-'))
  roots.push(home)
  const dir = join(home, 'profiles', 'desktop')
  initProfile(dir, [])
  const profile = loadProfileDirectory('dsh', dir, NEXT_PACKAGE)
  const runtime = nextProfileRuntime(profile, home, [], 'development')
  const local = bundle(dir, '0.1.12', 'local')
  const select = (bundles: string[]) => writeFileSync(join(dir, 'package.json'), JSON.stringify({
    name: 'desktop', dsh: { profile: { bundles } },
  }))
  const tree = join(dir, 'cordis.yml')
  writeFileSync(tree, '[]')
  writeFileSync(join(local, 'local.mjs'), 'export function apply() {}')
  writeFileSync(join(local, 'local.yml'), JSON.stringify([{ insert: [{ id: 'local', name: './local.mjs' }] }]))
  function contextFor(instance: typeof runtime): ProfileContext {
    return {
      name: 'desktop', dir, home, cwd: home, installAnchor: NEXT_PACKAGE, patchPath: profile.patchPath,
      startedBundles: [], overlayPaths: [], telemetryDisabledEnv: undefined,
      inventoryBundleDir: instance.inventoryBundleDir,
      // Mount just the fixture's entry in this real root Include, without launching unrelated desktop services.
      readPatches: (staged, onApplied) => instance.readPatches!(staged, onApplied)
        .filter(patch => patch.insert?.some(row => row.id === 'local')),
    }
  }
  const first = contextFor(runtime)
  const second = contextFor(nextProfileRuntime(profile, home, [], 'development'))
  const launch = (context: ProfileContext) => boot('dsh', tree, [], ctx => { ctx.provide('profileContext', context) })
  const ctx = await launch(first)
  const other = await launch(second)
  try {
    expect(first.inventoryBundleDir!(name)).toBeUndefined()
    select([name])
    readProfilePatches('dsh', first, profile)
    expect(first.inventoryBundleDir!(name)).toBeUndefined()
    const pending = readProfilePatches('dsh', first)
    expect(first.inventoryBundleDir!(name)).toBeUndefined()
    const cached = readProfilePatches('dsh', second)
    expect(second.inventoryBundleDir!(name)).toBeUndefined()
    const unmounted = new Context()
    try {
      await expect(recomposeProfile(unmounted, readProfilePatches('dsh', first), 'dsh')).rejects.toThrow('root Include')
      expect(first.inventoryBundleDir!(name)).toBeUndefined()
    } finally {
      await unmounted.fiber.dispose()
    }
    const failed = readProfilePatches('dsh', first)
    failed.push({ insert: [{ id: 'bad-group', name: 'cordis:group', group: true }] })
    await expect(recomposeProfile(ctx, failed, 'dsh')).rejects.toThrow('bad-group')
    const activeLocal = () => [...ctx.loader.entries()].find(item => item.options.id === 'local')?.fiber?.state
    expect(activeLocal()).toBe(ctx.fiber.state)
    expect(first.inventoryBundleDir!(name)).toBe(local)

    select([])
    await recomposeProfile(ctx, readProfilePatches('dsh', first), 'dsh')
    expect(first.inventoryBundleDir!(name)).toBeUndefined()
    select([name])
    writeFileSync(join(dir, 'broken.mjs'), 'export function apply() { throw new Error("sibling failed") }')
    const partial = readProfilePatches('dsh', first)
    partial.push({ insert: [{ id: 'broken', name: './broken.mjs' }] })
    await expect(recomposeProfile(ctx, partial, 'dsh')).rejects.toThrow('sibling failed')
    expect(activeLocal()).toBe(ctx.fiber.state)
    expect(first.inventoryBundleDir!(name)).toBe(local)

    select([])
    const drop = readProfilePatches('dsh', first)
    await recomposeProfile(ctx, readProfilePatches('dsh', first), 'dsh')
    expect(first.inventoryBundleDir!(name)).toBeUndefined()
    await recomposeProfile(ctx, pending, 'dsh')
    expect([...ctx.loader.entries()].some(entry => entry.options.id === 'local')).toBe(true)
    expect(first.inventoryBundleDir!(name)).toBe(local)
    expect(first.inventoryBundleDir!('@deepseek-ai/dsh-base')).toBeUndefined()
    expect(second.inventoryBundleDir!(name)).toBeUndefined()
    await recomposeProfile(other, cached, 'dsh')
    expect(second.inventoryBundleDir!(name)).toBe(local)
    await recomposeProfile(ctx, drop, 'dsh')
    expect(first.inventoryBundleDir!(name)).toBeUndefined()
    expect(second.inventoryBundleDir!(name)).toBe(local)

    const source = { installAnchor: NEXT_PACKAGE, home, profileDir: dir }
    const table = (packageDir: string) => ({
      profilesDir: join(home, 'profiles'), profileDir: dir, localPackageNames: [], linkedRoots: [],
      entries: [{ name, packageDir, version: '0.1.12', declarer: join(packageDir, 'package.json'), scope: 'profile' as const }],
    })
    const moved = bundle(join(home, 'other'), '0.1.12', 'other')
    class MovingResolution extends ProfileRuntimeResolution {
      override async computeLatestResolution() { return new ProfileRuntimeResolution(source, table(moved)) }
    }
    await other.plugin(PluginPackages, { resolution: new MovingResolution(source, table(local)) })
    expect(await recomposeProfile(other, readProfilePatches('dsh', second), 'dsh')).toMatchObject({ restartReason: 'package-moved' })
    expect(second.inventoryBundleDir!(name)).toBe(local)
  } finally {
    await other.fiber.dispose()
    await ctx.fiber.dispose()
  }
})
