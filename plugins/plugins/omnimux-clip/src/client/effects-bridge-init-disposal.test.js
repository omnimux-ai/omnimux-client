import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test, { after, beforeEach } from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'

const require = createRequire(import.meta.url)
const hubRequire = createRequire(new URL('../../../omnimux/package.json', import.meta.url))
const { JSDOM } = hubRequire('jsdom')
const dom = new JSDOM('<!doctype html><body></body>', { url: 'http://localhost/' })
Object.assign(globalThis, {
  window: dom.window,
  document: dom.window.document,
  Element: dom.window.Element,
  HTMLElement: dom.window.HTMLElement,
  self: dom.window,
  IS_REACT_ACT_ENVIRONMENT: true,
})

const directory = fileURLToPath(new URL('./', import.meta.url))
const vendor = fileURLToPath(new URL('./openreel/', import.meta.url))

const peerStubs = new Map([
  ['../stores/engine-store', `
    let state = { initialized: true, initializing: false, initError: null, initialize: async () => {} };
    export const useEngineStore = Object.assign((selector) => selector(state), {
      getState: () => state,
      setState: (patch) => { state = { ...state, ...patch }; },
      subscribe: () => () => {},
    });
  `],
  ['../stores/project-store', `
    let syncCount = 0;
    let state = {
      project: { settings: { width: 320, height: 180 } },
      syncProjectProcessing: () => { syncCount += 1; },
    };
    export const getSyncCount = () => syncCount;
    export const resetProjectStoreStub = () => { syncCount = 0; };
    export const useProjectStore = Object.assign((selector) => selector(state), {
      getState: () => state,
      setState: (patch) => { state = { ...state, ...patch }; },
    });
  `],
  ['../services/plugin-service', `
    export const initPluginRegistry = async () => {};
  `],
  ['../bridges/playback-bridge', `
    export const initializePlaybackBridge = async () => {};
    export const disposePlaybackBridge = () => {};
  `],
  ['../bridges/media-bridge', `
    export const initializeMediaBridge = async () => {};
    export const disposeMediaBridge = () => {};
  `],
  ['../bridges/render-bridge', `
    export const initializeRenderBridge = async () => {};
    export const disposeRenderBridge = () => {};
  `],
  ['../bridges/transition-bridge', `
    export const initializeTransitionBridge = () => {};
    export const disposeTransitionBridge = () => {};
  `],
])

const built = await build({
  stdin: {
    contents: `
      export { useEditorInitialization } from './openreel/web/hooks/useEditorInitialization';
      export { setEngineModulesForTests } from './openreel/web/services/lazy-engines';
      export * as effectsBridge from './openreel/web/bridges/effects-bridge';
      export { getSyncCount, resetProjectStoreStub } from '../stores/project-store';
    `,
    resolveDir: directory,
    loader: 'ts',
  },
  bundle: true,
  write: false,
  platform: 'node',
  format: 'cjs',
  packages: 'external',
  jsx: 'automatic',
  alias: {
    '@openreel/core': `${vendor}core`,
  },
  define: {
    'import.meta.env': '{}',
    'import.meta.hot': 'undefined',
    'import.meta.url': JSON.stringify(import.meta.url),
  },
  loader: {
    '.wgsl': 'text',
    '.css': 'empty',
    '.svg': 'dataurl',
    '.wasm': 'dataurl',
    '.webp': 'dataurl',
    '.jpg': 'dataurl',
  },
  plugins: [{
    name: 'effects-bridge-init-test-stubs',
    setup(pluginBuild) {
      pluginBuild.onResolve({ filter: /^\.\.\// }, (args) => {
        if (peerStubs.has(args.path)) {
          return { path: args.path, namespace: 'peer-stub' }
        }
        return null
      })
      pluginBuild.onLoad({ filter: /.*/, namespace: 'peer-stub' }, (args) => ({
        contents: peerStubs.get(args.path),
        loader: 'js',
        resolveDir: directory,
      }))
      pluginBuild.onResolve({ filter: /\?worker&url$/ }, () => ({
        path: 'worker',
        namespace: 'worker',
      }))
      pluginBuild.onLoad({ filter: /.*/, namespace: 'worker' }, () => ({
        contents: 'export default "about:blank"',
        loader: 'js',
      }))
    },
  }],
})

const testModule = { exports: {} }
new Function('require', 'module', 'exports', built.outputFiles[0].text)(
  require,
  testModule,
  testModule.exports,
)
const {
  useEditorInitialization,
  setEngineModulesForTests,
  effectsBridge,
  getSyncCount,
  resetProjectStoreStub,
} = testModule.exports

const flushAsync = async (turns = 8) => {
  for (let i = 0; i < turns; i += 1) {
    await Promise.resolve()
  }
}

function createFakeEngines() {
  const events = []
  let activeDeferred = null
  let instanceCounter = 0

  class FakeVideoEffectsEngine {
    constructor() {
      instanceCounter += 1
      this.instanceId = instanceCounter
      this.deferred = Promise.withResolvers()
      activeDeferred = this.deferred
    }
    initialize() {
      events.push(`video:init:${this.instanceId}`)
      return this.deferred.promise
    }
    dispose() {
      events.push(`video:dispose:${this.instanceId}`)
    }
  }

  class FakeColorGradingEngine {
    constructor() {
      events.push('color:create')
    }
    dispose() {
      events.push('color:dispose')
    }
  }

  return {
    events,
    modules: {
      VideoEffectsEngine: FakeVideoEffectsEngine,
      ColorGradingEngine: FakeColorGradingEngine,
      isWebGPUSupported: () => false,
    },
    getActiveDeferred: () => activeDeferred,
  }
}

function captureConsoleErrors(t) {
  const calls = []
  const original = console.error
  console.error = (...args) => {
    calls.push(args)
  }
  t.after(() => {
    console.error = original
  })
  return calls
}

function createHookHarness(t) {
  let latest = null
  function Harness() {
    latest = useEditorInitialization()
    return null
  }
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  let unmounted = false
  const unmount = async () => {
    if (unmounted) return
    unmounted = true
    await act(async () => {
      root.unmount()
    })
  }
  t.after(async () => {
    await unmount()
    container.remove()
  })
  return {
    async mount() {
      await act(async () => {
        root.render(React.createElement(Harness))
      })
    },
    unmount,
    getSnapshot: () => latest,
  }
}

beforeEach(() => {
  effectsBridge.disposeEffectsBridge()
  resetProjectStoreStub()
  setEngineModulesForTests(null)
})

after(() => {
  effectsBridge.disposeEffectsBridge()
  dom.window.close()
})

test('unmounting during EffectsBridge initialization cancels quietly without logging a failure error', async (t) => {
  const fake = createFakeEngines()
  setEngineModulesForTests(fake.modules)
  const errors = captureConsoleErrors(t)
  const harness = createHookHarness(t)

  await harness.mount()
  await act(async () => {
    await flushAsync()
  })
  assert.ok(fake.events.includes('video:init:1'))

  // Simulate React StrictMode teardown or closing the editor tab mid-init.
  await harness.unmount()
  fake.getActiveDeferred().resolve(true)
  await flushAsync()

  assert.equal(errors.length, 0, `unexpected console.error: ${errors.map((entry) => String(entry[0])).join('; ')}`)
  assert.ok(fake.events.includes('video:dispose:1'))
  assert.equal(getSyncCount(), 0)
})

test('engine rejection arriving after dispose during initialization is treated as disposal cancellation', async (t) => {
  const fake = createFakeEngines()
  setEngineModulesForTests(fake.modules)
  const errors = captureConsoleErrors(t)
  const harness = createHookHarness(t)

  await harness.mount()
  await act(async () => {
    await flushAsync()
  })
  assert.ok(fake.events.includes('video:init:1'))

  await harness.unmount()
  fake.getActiveDeferred().reject(new Error('context lost during teardown'))
  await flushAsync()

  assert.equal(errors.length, 0, `unexpected console.error: ${errors.map((entry) => String(entry[0])).join('; ')}`)
})

test('EffectsBridge.initialize converts a late engine rejection after dispose into EffectsBridgeDisposedError', async () => {
  const fake = createFakeEngines()
  setEngineModulesForTests(fake.modules)

  const bridge = new effectsBridge.EffectsBridge()
  const initPromise = bridge.initialize(320, 180)
  bridge.dispose()
  fake.getActiveDeferred().reject(new Error('context lost during teardown'))

  await assert.rejects(initPromise, (error) => {
    assert.equal(error.message, 'EffectsBridge was disposed during initialization')
    assert.equal(typeof effectsBridge.EffectsBridgeDisposedError, 'function')
    assert.equal(error instanceof effectsBridge.EffectsBridgeDisposedError, true)
    return true
  })
  assert.ok(fake.events.includes('video:dispose:1'))
})

test('StrictMode-style unmount and immediate remount isolates stale init from replacement init', async (t) => {
  const fake = createFakeEngines()
  setEngineModulesForTests(fake.modules)
  const errors = captureConsoleErrors(t)
  const first = createHookHarness(t)
  const second = createHookHarness(t)

  await first.mount()
  await act(async () => {
    await flushAsync()
  })
  const firstDeferred = fake.getActiveDeferred()
  assert.ok(fake.events.includes('video:init:1'))

  await first.unmount()
  await second.mount()
  await act(async () => {
    await flushAsync()
  })
  const secondDeferred = fake.getActiveDeferred()
  assert.ok(fake.events.includes('video:init:2'))

  await act(async () => {
    firstDeferred.resolve(true)
    secondDeferred.resolve(true)
    await flushAsync()
  })

  assert.equal(errors.length, 0, `unexpected console.error: ${errors.map((entry) => String(entry[0])).join('; ')}`)
  assert.equal(second.getSnapshot().initialized, true)
  assert.ok(fake.events.includes('video:dispose:1'))
  assert.equal(fake.events.includes('video:dispose:2'), false)
  assert.equal(getSyncCount(), 1)
})

test('external disposeEffectsBridge while editor stays mounted suppresses disposal error and still finishes init', async (t) => {
  const fake = createFakeEngines()
  setEngineModulesForTests(fake.modules)
  const errors = captureConsoleErrors(t)
  const harness = createHookHarness(t)

  await harness.mount()
  await act(async () => {
    await flushAsync()
  })
  assert.ok(fake.events.includes('video:init:1'))

  effectsBridge.disposeEffectsBridge()
  await act(async () => {
    fake.getActiveDeferred().resolve(true)
    await flushAsync()
  })

  assert.equal(errors.length, 0, `unexpected console.error: ${errors.map((entry) => String(entry[0])).join('; ')}`)
  assert.equal(harness.getSnapshot().initialized, true)
  assert.equal(getSyncCount(), 1)
})

test('genuine EffectsBridge initialization failure while mounted still logs console.error', async (t) => {
  const fake = createFakeEngines()
  setEngineModulesForTests(fake.modules)
  const errors = captureConsoleErrors(t)
  const harness = createHookHarness(t)

  await harness.mount()
  await act(async () => {
    await flushAsync()
  })
  assert.ok(fake.events.includes('video:init:1'))

  await act(async () => {
    fake.getActiveDeferred().reject(new Error('shader compile failed'))
    await flushAsync()
  })

  assert.equal(errors.length, 1)
  assert.equal(errors[0][0], '[EditorInterface] EffectsBridge initialization failed:')
  assert.match(String(errors[0][1]), /shader compile failed/)
  assert.equal(harness.getSnapshot().initialized, true)
})
