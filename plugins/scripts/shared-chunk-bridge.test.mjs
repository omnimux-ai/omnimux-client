import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'
import * as esbuild from 'esbuild'
import { buildSplitClientBundles, wrapChunkFactory, wrapEntryFactory } from './shared-chunk-bridge.mjs'

const pluginsDir = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'plugins')

function executeModuleLoaderBundle(code, requireFn) {
  const registrations = []
  runInNewContext(code, {
    window: {
      __ModuleLoader__: {
        load(reg) {
          registrations.push(reg)
        },
      },
    },
    Error,
    Object,
    Map,
    Set,
    WeakMap,
    WeakSet,
    Promise,
    console,
  })
  assert.equal(registrations.length, 1, 'bundle must register exactly one __ModuleLoader__.load call')
  return registrations[0].factory(requireFn)
}

function loadWithModuleCache(entryCode, chunkCodes, ownerId) {
  const cache = new Map()
  const makeRequire = () => (spec) => {
    if (spec === ownerId) {
      assert.ok(cache.has(ownerId), `expected owner ${ownerId} to be materialized before chunk requires it`)
      return cache.get(ownerId)
    }
    throw new Error(`unexpected require(${JSON.stringify(spec)})`)
  }
  const entryExports = executeModuleLoaderBundle(entryCode, makeRequire())
  cache.set(ownerId, entryExports)
  const chunks = {}
  for (const [name, code] of Object.entries(chunkCodes)) {
    chunks[name] = executeModuleLoaderBundle(code, makeRequire())
  }
  return { entryExports, chunks }
}

test('buildSplitClientBundles shares mutable stores, live bindings, and default exports without leaking __dshShared', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-shared-bridge-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  mkdirSync(join(dir, 'src'), { recursive: true })

  writeFileSync(join(dir, 'src/store.js'), `
    let phase = 'closed'
    const listeners = new Set()
    export let counter = 0
    export function getPhase() { return phase }
    export function setPhase(next) {
      phase = next
      counter += 1
      for (const fn of [...listeners]) fn(phase)
    }
    export function subscribe(fn) {
      listeners.add(fn)
      return () => listeners.delete(fn)
    }
    export default function readTag() { return 'shared-default:' + phase }
  `)
  writeFileSync(join(dir, 'src/entry.js'), `
    import readTag, { counter, getPhase, subscribe } from './store.js'
    const seen = []
    subscribe((next) => seen.push(next))
    export function inspect() { return { phase: getPhase(), counter, seen: [...seen], tag: readTag() } }
  `)
  writeFileSync(join(dir, 'src/chunk-a.js'), `
    import { setPhase } from './store.js'
    export function open() { setPhase('open') }
  `)
  writeFileSync(join(dir, 'src/chunk-b.js'), `
    import readTag, { counter, getPhase } from './store.js'
    export function read() { return { phase: getPhase(), counter, tag: readTag() } }
  `)

  const split = await buildSplitClientBundles({
    esbuild,
    pluginId: 'demo-plugin',
    root: dir,
    sharedOptions: { format: 'cjs', platform: 'browser', legalComments: 'none' },
    entry: { entryPoint: 'src/entry.js' },
    chunks: [
      { name: 'client.a.js', entryPoint: 'src/chunk-a.js' },
      { name: 'client.b.js', entryPoint: 'src/chunk-b.js' },
    ],
  })

  assert.deepEqual(split.sharedKeys, ['src/store.js'])
  const entryCode = wrapEntryFactory({ pluginId: 'demo-plugin', code: split.entry.code })
  const chunkACode = wrapChunkFactory({ pluginId: 'demo-plugin', chunk: 'client.a.js', code: split.chunks[0].code })
  const chunkBCode = wrapChunkFactory({ pluginId: 'demo-plugin', chunk: 'client.b.js', code: split.chunks[1].code })

  const { entryExports, chunks } = loadWithModuleCache(
    entryCode,
    { a: chunkACode, b: chunkBCode },
    'demo-plugin',
  )

  assert.equal(Object.keys(entryExports).includes('__dshShared'), false)
  assert.equal(Object.prototype.propertyIsEnumerable.call(entryExports, '__dshShared'), false)
  assert.equal(entryExports.__dshShared['src/store.js'] !== undefined, true)
  assert.deepEqual(JSON.parse(JSON.stringify(entryExports.inspect())), { phase: 'closed', counter: 0, seen: [], tag: 'shared-default:closed' })

  chunks.a.open()
  assert.deepEqual(JSON.parse(JSON.stringify(entryExports.inspect())), { phase: 'open', counter: 1, seen: ['open'], tag: 'shared-default:open' })
  assert.deepEqual(JSON.parse(JSON.stringify(chunks.b.read())), { phase: 'open', counter: 1, tag: 'shared-default:open' })
})

test('buildSplitClientBundles rejects stateful sibling-chunk-only modules', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-shared-bridge-sibling-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  mkdirSync(join(dir, 'src'), { recursive: true })

  writeFileSync(join(dir, 'src/sibling-state.js'), 'let count = 0\nexport function bump() { return ++count }\n')
  writeFileSync(join(dir, 'src/entry.js'), 'export const name = "demo"\n')
  writeFileSync(join(dir, 'src/chunk-a.js'), "import { bump } from './sibling-state.js'; export const a = bump\n")
  writeFileSync(join(dir, 'src/chunk-b.js'), "import { bump } from './sibling-state.js'; export const b = bump\n")

  await assert.rejects(
    buildSplitClientBundles({
      esbuild,
      pluginId: 'demo-plugin',
      root: dir,
      sharedOptions: { format: 'cjs', platform: 'browser' },
      entry: { entryPoint: 'src/entry.js' },
      chunks: [
        { name: 'client.a.js', entryPoint: 'src/chunk-a.js' },
        { name: 'client.b.js', entryPoint: 'src/chunk-b.js' },
      ],
    }),
    /sibling chunks share stateful module/,
  )
})

function readSharedKeysFromBundle(entryFile) {
  const source = readFileSync(entryFile, 'utf8')
  assert.equal((source.match(/window\.__ModuleLoader__\.load\(/g) ?? []).length, 1, `${entryFile} must register once`)
  assert.match(source, /Object\.defineProperty\(module\.exports,\s*"__dshShared"/)
  const matches = [...source.matchAll(/"([^"]+\.(?:js|jsx|ts|tsx))":\s*__dshWrapShared\(/g)].map((m) => m[1])
  return new Set(matches)
}

test('built split plugins share critical stateful modules through entry __dshShared', () => {
  const checks = [
    {
      plugin: 'omnimux',
      chunks: ['lib/client.settings.js', 'lib/client.pickers.js'],
      requiredShared: ['src/client/auth-gate.js', 'src/client/quota-gate.js'],
    },
    {
      plugin: 'omnimux-bots',
      chunks: ['lib/client.stage.js'],
      requiredShared: ['src/client/RoomMentionTrigger.jsx'],
    },
    {
      plugin: 'omnimux-clip',
      chunks: ['lib/client.studio.js'],
      requiredShared: ['src/client/stage-store.js'],
    },
    {
      plugin: 'omnimux-inspiration',
      chunks: ['lib/client.stage.js'],
      requiredShared: ['src/client/new-session-click.js'],
    },
    {
      plugin: 'omnimux-market',
      chunks: ['lib/client.stage.js'],
      requiredShared: ['src/client/runtime-state.js', 'src/client/i18n.js'],
    },
    {
      plugin: 'omnimux-workflow',
      chunks: ['lib/client.stage.js'],
      requiredShared: ['src/client/projects/projectCanvas.js', 'src/shared/validation/lineConstraints.ts'],
    },
  ]

  for (const item of checks) {
    const entryPath = join(pluginsDir, item.plugin, 'lib/client.js')
    const sharedKeys = readSharedKeysFromBundle(entryPath)
    for (const key of item.requiredShared) {
      assert.ok(sharedKeys.has(key), `${item.plugin} entry must expose shared module ${key}`)
    }
    const reqRe = new RegExp(`require\\(["']${item.plugin}["']\\)`)
    for (const chunkRel of item.chunks) {
      const chunkSource = readFileSync(join(pluginsDir, item.plugin, chunkRel), 'utf8')
      assert.match(chunkSource, reqRe, `${item.plugin}/${chunkRel} must load shared modules via require("${item.plugin}")`)
      assert.match(chunkSource, /__dshShared/, `${item.plugin}/${chunkRel} must read __dshShared from entry`)
    }
  }

  // Ensure omnimux-market's stage chunk keeps the full catalog instead of reusing the slimmed entry copy.
  const marketEntryShared = readSharedKeysFromBundle(join(pluginsDir, 'omnimux-market', 'lib/client.js'))
  assert.equal(marketEntryShared.has('src/client/skill-picker-logic.js'), false)
  assert.equal(marketEntryShared.has('src/client/plaza/plazaUtils.js'), false)
  const marketStage = readFileSync(join(pluginsDir, 'omnimux-market', 'lib/client.stage.js'), 'utf8')
  assert.match(marketStage, /ad-creative-strategist/, 'omnimux-market stage chunk must retain non-bundled catalog items')
  assert.match(marketStage, /skillScenarios/, 'omnimux-market stage chunk must retain scenario metadata')
  assert.ok((marketStage.match(/kind:"skill"/g) ?? []).length >= 100, 'omnimux-market stage chunk must ship the full skill catalog')
})

test('buildSplitClientBundles rejects default-exporting CJS entries with resolved path', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-shared-bridge-default-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  mkdirSync(join(dir, 'src'), { recursive: true })
  writeFileSync(join(dir, 'src/entry.js'), 'export default function main() { return 1 }\n')
  writeFileSync(join(dir, 'src/chunk.js'), 'export const value = 2\n')

  await assert.rejects(
    buildSplitClientBundles({
      esbuild,
      pluginId: 'demo-plugin',
      root: dir,
      sharedOptions: { format: 'cjs', platform: 'browser' },
      entry: { entryPoints: ['src/entry.js'] },
      chunks: [{ name: 'client.chunk.js', entryPoint: 'src/chunk.js' }],
    }),
    /entry src\/entry\.js has a default export/,
  )
})
