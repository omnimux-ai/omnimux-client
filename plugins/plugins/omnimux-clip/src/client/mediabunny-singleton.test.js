import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'
import * as esbuild from 'esbuild'
import {
  MEDIABUNNY_REGISTRY_KEY,
  createMediabunnySingletonPlugin,
} from '../../scripts/mediabunny-singleton.mjs'

const clipRoot = fileURLToPath(new URL('../../', import.meta.url))
const require = createRequire(new URL('../../package.json', import.meta.url))
const mediabunnyPkg = JSON.parse(readFileSync(require.resolve('mediabunny').replace(/dist[\\/].*$/, 'package.json'), 'utf8'))
const expectedVersion = mediabunnyPkg.version

async function buildLoaderBundle({ withSingletonPlugin }) {
  const result = await esbuild.build({
    absWorkingDir: clipRoot,
    stdin: {
      contents: [
        'export async function loadMediaBunny() {',
        '  return import("mediabunny")',
        '}',
      ].join('\n'),
      resolveDir: clipRoot,
      loader: 'js',
    },
    bundle: true,
    write: false,
    platform: 'browser',
    format: 'cjs',
    target: 'es2022',
    nodePaths: [
      `${clipRoot}node_modules`,
      `${clipRoot}../../node_modules`,
    ],
    plugins: withSingletonPlugin ? [createMediabunnySingletonPlugin()] : [],
  })
  return result.outputFiles.at(0).text
}

function createSandbox() {
  const errors = []
  const context = {
    console: {
      error: (first, second) => errors.push([first, second].filter((item) => item !== undefined).join(' ')),
      warn: () => {},
      info: () => {},
      log: () => {},
    },
    Blob,
    TextEncoder,
    TextDecoder,
    URL,
    Uint8Array,
    ArrayBuffer,
    DataView,
    Promise,
    Symbol,
    Reflect,
    Map,
    Set,
    WeakMap,
    WeakSet,
    Error,
    TypeError,
    RangeError,
    Object,
    Array,
    Math,
    Number,
    String,
    Boolean,
    JSON,
    RegExp,
    Date,
    setTimeout,
    clearTimeout,
    queueMicrotask,
  }
  context.globalThis = context
  context.self = context
  vm.createContext(context)
  return { context, errors }
}

function getGlobalSymbol(context, key) {
  return vm.runInContext(`Reflect.get(globalThis, Symbol.for(${JSON.stringify(key)}))`, context)
}

function evaluateCjsBundle(code, context) {
  const mod = { exports: {} }
  const runner = vm.runInContext(
    `(function(module, exports) {\n${code}\n})`,
    context,
  )
  runner(mod, mod.exports)
  return mod.exports
}

test('built client.studio.js routes mediabunny through the single versioned global registry', () => {
  const bundle = readFileSync(new URL('../../lib/client.studio.js', import.meta.url), 'utf8')
  const loadedSymbolMatches = bundle.match(/Symbol\.for\("mediabunny loaded"\)/g) ?? []
  assert.equal(loadedSymbolMatches.length, 1, 'Expected exactly one bundled Mediabunny copy in client.studio.js')

  const registryNeedle = `Symbol.for("${MEDIABUNNY_REGISTRY_KEY}")`
  assert.ok(bundle.includes(registryNeedle), `Expected client.studio.js to guard Mediabunny with ${registryNeedle}`)

  const symbolOffset = bundle.indexOf('Symbol.for("mediabunny loaded")')
  const esmStart = bundle.lastIndexOf('=__esm(', symbolOffset)
  assert.ok(esmStart > 0, 'Expected Mediabunny initializer inside an esbuild __esm wrapper')
  const headerSlice = bundle.slice(Math.max(0, esmStart - 80), esmStart)
  const nameMatch = headerSlice.match(/([A-Za-z_$][\w$]*)$/)
  assert.ok(nameMatch, 'Expected identifiable Mediabunny __esm initializer name')
  const initFnName = nameMatch.at(1)
  const initCallPattern = new RegExp(`\\b${initFnName}\\(\\)`, 'g')
  const initCalls = bundle.match(initCallPattern) ?? []
  assert.equal(initCalls.length, 1, `Expected only the singleton wrapper to invoke ${initFnName}(), found ${initCalls.length}`)

  const escapedRoot = clipRoot.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  assert.doesNotMatch(bundle, new RegExp(escapedRoot), 'Bundle must not embed host absolute paths')
})

test('reloading separate bundles in one globalThis reuses Mediabunny without duplicate-load errors', async () => {
  const bundleCode = await buildLoaderBundle({ withSingletonPlugin: true })
  const { context, errors } = createSandbox()

  const firstMod = await evaluateCjsBundle(bundleCode, context).loadMediaBunny()
  const secondMod = await evaluateCjsBundle(bundleCode, context).loadMediaBunny()

  assert.equal(errors.length, 0, `Expected zero console.error logs across reload, got: ${errors.join('; ')}`)
  assert.equal(getGlobalSymbol(context, 'mediabunny loaded'), true)
  assert.equal(firstMod.Input, secondMod.Input)
  assert.equal(firstMod.Source, secondMod.Source)
  assert.equal(firstMod.BufferSource, secondMod.BufferSource)
  assert.ok(new firstMod.BufferSource(new Uint8Array(4)) instanceof secondMod.Source)

  const registry = getGlobalSymbol(context, MEDIABUNNY_REGISTRY_KEY)
  assert.equal(registry.version, expectedVersion)
  assert.equal(registry.module.Input, firstMod.Input)
})

test('unwrapped sibling bundles in one globalThis reproduce the duplicate-load warning', async () => {
  const unwrappedCode = await buildLoaderBundle({ withSingletonPlugin: false })
  const { context, errors } = createSandbox()

  await evaluateCjsBundle(unwrappedCode, context).loadMediaBunny()
  await evaluateCjsBundle(unwrappedCode, context).loadMediaBunny()

  assert.equal(errors.length, 1)
  assert.match(errors.at(0), /Mediabunny was loaded twice/)
})

test('version mismatch and unregistered external loads do not mask Mediabunny warnings', async () => {
  const bundleCode = await buildLoaderBundle({ withSingletonPlugin: true })

  const versionMismatch = createSandbox()
  const fakeModule = { Input: function FakeInput() {} }
  Reflect.set(versionMismatch.context, Symbol.for('mediabunny loaded'), true)
  Reflect.set(versionMismatch.context, Symbol.for(MEDIABUNNY_REGISTRY_KEY), {
    version: '0.0.0-other',
    module: fakeModule,
  })
  const reloaded = await evaluateCjsBundle(bundleCode, versionMismatch.context).loadMediaBunny()
  assert.notEqual(reloaded.Input, fakeModule.Input)
  assert.equal(versionMismatch.errors.length, 1)
  assert.match(versionMismatch.errors.at(0), /Mediabunny was loaded twice/)
  assert.equal(
    getGlobalSymbol(versionMismatch.context, MEDIABUNNY_REGISTRY_KEY).version,
    expectedVersion,
  )

  const unregisteredExternal = createSandbox()
  Reflect.set(unregisteredExternal.context, Symbol.for('mediabunny loaded'), true)
  await evaluateCjsBundle(bundleCode, unregisteredExternal.context).loadMediaBunny()
  assert.equal(unregisteredExternal.errors.length, 1)
  assert.match(unregisteredExternal.errors.at(0), /Mediabunny was loaded twice/)
})
