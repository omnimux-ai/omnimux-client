import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import { initProfile, loadProfileDirectory, type ProfileContext } from '@deepseek-ai/dsh-app-boot'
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
    name, version, description: label, dsh: { bundle: { patch: label + '.yml' } },
  }))
  writeFileSync(join(folder, label + '.yml'), JSON.stringify([{ insert: [{ id: label, name }] }]))
  writeFileSync(join(folder, 'README.md'), '# ' + label)
  return folder
}

async function exercise(channel: 'stable' | 'development', version: string, enabled: boolean) {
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
    await ctx.plugin(PluginManager, {})
    const expected = selected ? 'local' : 'shipped'
    const [row] = await ctx.pluginManager.listBundles({ names: [name] })
    expect(row?.error).toBeUndefined()
    expect(row?.version).toBe(selected ? version : '0.1.11')
    expect(row).toMatchObject({
      description: expected, enabled, optional: true, removable: false, availability: 'installation',
      rows: [{ rowId: expected, moduleName: name }],
    })
    expect((await ctx.pluginManager.listBundles()).find(item => item.name === name)).toEqual(row)
    expect(await ctx.pluginManager.readBundleDetail(name, 'en')).toMatchObject({ status: 'found', markdown: '# ' + expected })
  } finally {
    await ctx.fiber.dispose()
  }
}

it.each(['0.1.10', '0.1.11', '0.1.12'])('reads the selected Dev bundle at %s without transferring ownership', async version => {
  await exercise('development', version, true)
})
it('ignores the local copy of a disabled Dev bundle', () => exercise('development', '0.1.12', false))
it('keeps the packaged stable bundle when an older local copy exists', () => exercise('stable', '0.1.10', true))

it('updates the selected directory on recomposition, never on a speculative edit or from an unrelated package', () => {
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
  expect(runtime.inventoryBundleDir!(name)).toBeUndefined()
  select([name])
  runtime.readPatches!([])
  expect(runtime.inventoryBundleDir!(name)).toBeUndefined()
  runtime.readPatches!()
  expect(runtime.inventoryBundleDir!(name)).toBe(local)
  expect(runtime.inventoryBundleDir!('@deepseek-ai/dsh-base')).toBeUndefined()
  const second = nextProfileRuntime(profile, home, [], 'development')
  second.readPatches!()
  expect(second.inventoryBundleDir!(name)).toBe(local)
  select([])
  runtime.readPatches!()
  expect(runtime.inventoryBundleDir!(name)).toBeUndefined()
  expect(second.inventoryBundleDir!(name)).toBe(local)
})
