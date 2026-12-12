import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'

const MODULE_ID = '@deepseek-ai/dsh-client-ui-primitives'
const resolveKit = createRequire(new URL('../../packages/dsh-ui-kit/package.json', import.meta.url))
const resolveFixtures = createRequire(new URL('../../package.json', import.meta.url))

/** Adapt the pinned DSH browser bundle for an isolated esbuild browser or JSDOM test. */
export function dshPrimitivesForTest() {
  return {
    name: 'dsh-primitives-for-test',
    setup(build) {
      build.onResolve({ filter: /^@deepseek-ai\/dsh-client-ui-primitives(?:\/client)?$/ }, (args) => ({
        path: MODULE_ID,
        namespace: 'dsh-test-client',
        pluginData: args.resolveDir,
      }))
      build.onLoad({ filter: /.*/, namespace: 'dsh-test-client' }, ({ pluginData }) => {
        const entry = resolveKit.resolve(MODULE_ID + '/client')
        const source = readFileSync(entry, 'utf8')
        const registrations = source.replaceAll('window.__ModuleLoader__.load(', 'register(')
        if (registrations === source) throw new Error('DSH client bundle has no module registrations: ' + entry)
        const clientStore = resolveFixtures.resolve('@deepseek-ai/dsh-client-store')

        return {
          loader: 'js',
          resolveDir: build.initialOptions.stdin?.resolveDir ?? build.initialOptions.absWorkingDir ?? pluginData,
          contents: `
import * as react from 'react'
import * as reactDOM from 'react-dom'
import * as jsxRuntime from 'react/jsx-runtime'
import * as clientStore from ${JSON.stringify(clientStore)}
const chunks = new Map()
const modules = new Map()
function register({ id, chunk, factory, meta }) {
  const key = chunk ? './' + chunk : id
  if (chunks.has(key)) throw new Error('Duplicate DSH test registration: ' + key)
  chunks.set(key, { factory, meta })
}
${registrations}
function load(id) {
  if (modules.has(id)) return modules.get(id)
  if (id === 'react') return react
  if (id === 'react-dom') return reactDOM
  if (id === 'react/jsx-runtime') return jsxRuntime
  if (id === '@deepseek-ai/dsh-client-store') return clientStore
  const entry = chunks.get(id)
  if (!entry) throw new Error('Unknown DSH test module: ' + id)
  const exports = entry.factory(load)
  modules.set(id, exports)
  return exports
}
load.async = async id => load(id)
load.asset = path => path
const moduleId = ${JSON.stringify(MODULE_ID)}
module.exports = { ...load(moduleId), __$dsh_client_module_manifest: { meta: chunks.get(moduleId).meta } }
`,
        }
      })
    },
  }
}

/** Browser globals used by the pinned primitive menus and focus management in JSDOM. */
export function installPrimitiveDom(window) {
  const saved = new Map()
  // JSDOM has no layout engine. The browser probes exercise real resize callbacks.
  if (!globalThis.ResizeObserver && !window.ResizeObserver) {
    saved.set('ResizeObserver', Object.getOwnPropertyDescriptor(globalThis, 'ResizeObserver'))
    globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }
  }
  for (const name of ['HTMLButtonElement', 'HTMLElement', 'Element', 'Node', 'MutationObserver', 'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame']) {
    if (!window[name]) continue
    saved.set(name, Object.getOwnPropertyDescriptor(globalThis, name))
    const value = /^[a-z]/.test(name) ? window[name].bind(window) : window[name]
    Object.defineProperty(globalThis, name, { value, writable: true, configurable: true })
  }
  return () => {
    for (const [name, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor)
      else delete globalThis[name]
    }
  }
}
